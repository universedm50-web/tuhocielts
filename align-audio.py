#!/usr/bin/env python3
"""
align-audio.py — Tự động căn khớp (Forced Alignment) file MP3 Listening với passage_text trong data/cam*/cam*-l*.json

Cách dùng:
  python align-audio.py "D:\\New folder\\File audio Cam"
  python align-audio.py "D:\\New folder\\File audio Cam\\a21t1l3.mp3"
  python align-audio.py "D:\\New folder\\File audio Cam" --model small.en --force

Hỗ trợ tự nhận diện tên file:
  - a21t1l3.mp3 / g21t1l3.mp3 (JumpInto)
  - cam21-t1-l3.mp3 / cam21_t1_p3.mp3 / C21T1L3.mp3 / 21-1-3.mp3
"""

import argparse
import difflib
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
AUDIO_DIR = ROOT / "audio"

AUDIO_EXTS = {".mp3", ".m4a", ".wav", ".ogg", ".webm"}


def parse_passage_id_from_filename(filename: str):
    """Map common IELTS audio filenames to cam<book>-t<test>-l<part>."""
    stem = Path(filename).stem.lower().strip()
    patterns = [
        # a21t1l3, g16t2l4, cam21-t1-l3, c21_t1_p3
        r"(?:cam|c|a|g)?(\d{1,2})[\-_ ]*t(\d)[\-_ ]*(?:l|p|part|s|sec)(\d)",
        # 21-1-3, 21_1_3
        r"^(\d{1,2})[\-_](\d)[\-_](\d)$",
    ]
    for pat in patterns:
        m = re.search(pat, stem)
        if m:
            book, test, part = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if 1 <= book <= 30 and 1 <= test <= 4 and 1 <= part <= 4:
                return book, test, part, f"cam{book}-t{test}-l{part}"
    return None


def norm_word(w: str) -> str:
    """Normalize a token for alignment matching."""
    w = w.lower().replace("’", "'").replace("`", "'")
    w = re.sub(r"[^a-z0-9']+", "", w)
    return w


def split_paragraph_into_sentences(para: str):
    """
    Split a transcript paragraph into clickable sentence spans (charStart, charEnd)
    excluding leading SPEAKER: prefix.
    """
    start_offset = 0
    speaker_m = re.match(r"^([A-Z][A-Z0-9 .'\-]{0,28}:)\s*", para)
    if speaker_m:
        start_offset = speaker_m.end()

    body = para[start_offset:]
    if not body.strip():
        return []

    # Split at sentence-ending punctuation (. ? ! ...) followed by whitespace or capital letter
    # Avoid splitting common abbreviations (Mr., Mrs., Dr., St., e.g., i.e., a.m., p.m.)
    abbrev = r"(?<!\bMr)(?<!\bMrs)(?<!\bMs)(?<!\bDr)(?<!\bProf)(?<!\bSt)(?<!\bvs)(?<!\be\.g)(?<!\bi\.e)(?<!\bNo)"
    split_re = re.compile(rf"{abbrev}([.!?]+)(?:\s+|(?=[A-Z\"']))")

    spans = []
    pos = 0
    for m in split_re.finditer(body):
        end = m.end(1)
        seg_text = body[pos:end].strip()
        if seg_text:
            # Find exact trimmed bounds inside para
            rel_s = body.find(seg_text, pos)
            abs_s = start_offset + rel_s
            abs_e = abs_s + len(seg_text)
            spans.append((abs_s, abs_e, seg_text))
        pos = m.end()

    # Trailing text
    tail = body[pos:].strip()
    if tail:
        rel_s = body.find(tail, pos)
        abs_s = start_offset + rel_s
        abs_e = abs_s + len(tail)
        spans.append((abs_s, abs_e, tail))

    # Merge very short fragments (< 2 words) into previous sentence if possible
    merged = []
    for s, e, txt in spans:
        words = re.findall(r"[A-Za-z0-9']+", txt)
        if merged and len(words) <= 1 and len(txt) <= 8:
            ps, pe, ptxt = merged[-1]
            merged[-1] = (ps, e, para[ps:e])
        else:
            merged.append((s, e, txt))

    return merged


def build_target_words(paragraphs):
    """
    Extract all sentences and their flattened target word stream.
    Returns:
      sentences: list of dicts {para_idx, char_start, char_end, text, w_start, w_end}
      target_words: list of normalized words
    """
    sentences = []
    target_words = []
    word_re = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)?")

    for p_idx, para in enumerate(paragraphs):
        spans = split_paragraph_into_sentences(para)
        for cs, ce, txt in spans:
            w_start = len(target_words)
            for m in word_re.finditer(txt):
                nw = norm_word(m.group(0))
                if nw:
                    target_words.append(nw)
            w_end = len(target_words)
            sentences.append({
                "para_idx": p_idx,
                "char_start": cs,
                "char_end": ce,
                "text": txt,
                "w_start": w_start,
                "w_end": w_end,
            })
    return sentences, target_words


def align_words(target_words, asr_words, total_duration):
    """
    Align target_words (from passage_text) to asr_words [{word, start, end}]
    using SequenceMatcher anchors + monotonic linear interpolation for gaps.
    Returns list of (start, end) per target word.
    """
    n_t = len(target_words)
    asr_norm = [norm_word(w["word"]) for w in asr_words]

    matcher = difflib.SequenceMatcher(None, target_words, asr_norm, autojunk=False)
    t_starts = [None] * n_t
    t_ends = [None] * n_t
    matched_count = 0

    for block in matcher.get_matching_blocks():
        ti, ai, size = block.a, block.b, block.size
        for k in range(size):
            t_starts[ti + k] = float(asr_words[ai + k]["start"])
            t_ends[ti + k] = float(asr_words[ai + k]["end"])
            matched_count += 1

    # Interpolate unmatched target words between nearest matched neighbors
    i = 0
    while i < n_t:
        if t_starts[i] is not None:
            i += 1
            continue
        j = i
        while j < n_t and t_starts[j] is None:
            j += 1
        # Gap is [i, j)
        left_t = t_ends[i - 1] if i > 0 and t_ends[i - 1] is not None else 0.0
        right_t = t_starts[j] if j < n_t and t_starts[j] is not None else total_duration
        if right_t < left_t:
            right_t = left_t
        gap_len = j - i
        step = (right_t - left_t) / max(gap_len, 1)
        for k in range(gap_len):
            t_starts[i + k] = left_t + k * step
            t_ends[i + k] = left_t + (k + 1) * step
        i = j

    coverage = matched_count / max(n_t, 1)
    return t_starts, t_ends, coverage


def decode_audio_16k(audio_path: Path):
    """Decode audio file to 16kHz mono float32 numpy array using PyAV (compatible with av>=19)."""
    import av
    import numpy as np

    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    chunks = []
    with av.open(str(audio_path)) as container:
        stream = container.streams.audio[0]
        for frame in container.decode(stream):
            for resampled in resampler.resample(frame):
                arr = resampled.to_ndarray()
                chunks.append(arr.reshape(-1))
        for resampled in resampler.resample(None):
            arr = resampled.to_ndarray()
            chunks.append(arr.reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


def align_file(audio_src: Path, model, force: bool = False):
    parsed = parse_passage_id_from_filename(audio_src.name)
    if not parsed:
        print(f"  [SKIP] Không nhận diện được mã bài từ tên file: {audio_src.name}")
        return False

    book, test, part, pid = parsed
    json_path = DATA_DIR / f"cam{book}" / f"{pid}.json"
    if not json_path.exists():
        print(f"  [SKIP] Không tìm thấy JSON tương ứng: {json_path}")
        return False

    with open(json_path, encoding="utf-8") as f:
        data = json.load(f)

    if not force and data.get("audio") and data.get("audio_sync"):
        print(f"  [SKIP] {pid} đã có audio_sync (dùng --force để căn khớp lại).")
        return True

    # Copy audio into project audio/cam<book>/<pid><ext>
    ext = audio_src.suffix.lower()
    dest_dir = AUDIO_DIR / f"cam{book}"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_audio = dest_dir / f"{pid}{ext}"
    if audio_src.resolve() != dest_audio.resolve():
        shutil.copy2(audio_src, dest_audio)

    rel_audio = f"audio/cam{book}/{pid}{ext}"

    t0 = time.time()
    print(f"  [ALIGN] {pid} ({audio_src.name}) -> đang chạy Whisper word-level alignment...")

    audio_np = decode_audio_16k(dest_audio)
    segments_gen, info = model.transcribe(
        audio_np,
        language="en",
        word_timestamps=True,
        vad_filter=True,
        beam_size=5,
    )

    asr_words = []
    for seg in segments_gen:
        if seg.words:
            for w in seg.words:
                if norm_word(w.word):
                    asr_words.append({
                        "word": w.word,
                        "start": w.start,
                        "end": w.end,
                    })

    total_duration = float(info.duration or (asr_words[-1]["end"] if asr_words else 0.0))
    paragraphs = data.get("passage_text", [])
    sentences, target_words = build_target_words(paragraphs)
    t_starts, t_ends, coverage = align_words(target_words, asr_words, total_duration)

    # Compact tuple format: [paraIdx, charStart, charEnd, startSec, endSec]
    audio_sync = []
    prev_end = 0.0
    for s in sentences:
        if s["w_end"] > s["w_start"]:
            st = t_starts[s["w_start"]]
            en = t_ends[s["w_end"] - 1]
        else:
            st = prev_end
            en = prev_end + 0.5
        st = max(0.0, round(st, 2))
        en = max(st + 0.1, round(en, 2))
        prev_end = en
        audio_sync.append([s["para_idx"], s["char_start"], s["char_end"], st, en])

    data["audio"] = rel_audio
    data["audio_duration"] = round(total_duration, 2)
    data["audio_sync"] = audio_sync

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    elapsed = time.time() - t0
    print(
        f"  [OK] {pid}: {len(audio_sync)} câu | độ khớp từ {coverage*100:.1f}% | "
        f"thời lượng {total_duration:.1f}s | mất {elapsed:.1f}s -> {rel_audio}"
    )

    # Preview first 5 synced sentences
    for row in audio_sync[:5]:
        p_idx, cs, ce, st, en = row
        snippet = paragraphs[p_idx][cs:ce]
        print(f"       [{st:6.2f}s - {en:6.2f}s] {snippet[:85]}")
    return True


def main():
    parser = argparse.ArgumentParser(description="Align IELTS Cambridge Listening MP3 with passage_text.")
    parser.add_argument("source", help="File MP3 hoặc thư mục chứa các file MP3")
    parser.add_argument("--model", default="base.en", help="Whisper model (tiny.en, base.en, small.en)")
    parser.add_argument("--device", default="auto", help="auto, cpu, hoặc cuda")
    parser.add_argument("--force", action="store_true", help="Căn khớp lại cả bài đã có audio_sync")
    args = parser.parse_args()

    src = Path(args.source)
    if not src.exists():
        print(f"[ERROR] Không tìm thấy đường dẫn: {src}")
        sys.exit(1)

    audio_files = []
    if src.is_file():
        audio_files.append(src)
    else:
        for p in sorted(src.rglob("*")):
            if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                audio_files.append(p)

    if not audio_files:
        print(f"[WARN] Không tìm thấy file audio nào trong {src}")
        sys.exit(0)

    print(f"Tìm thấy {len(audio_files)} file audio. Đang tải model faster-whisper '{args.model}'...")
    from faster_whisper import WhisperModel

    device = args.device
    compute_type = "int8"
    if device == "auto":
        try:
            import ctranslate2
            device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
            compute_type = "float16" if device == "cuda" else "int8"
        except Exception:
            device = "cpu"
            compute_type = "int8"

    print(f"Đang chạy trên thiết bị: {device} ({compute_type})")
    model = WhisperModel(args.model, device=device, compute_type=compute_type)

    ok = 0
    for af in audio_files:
        if align_file(af, model, force=args.force):
            ok += 1

    print(f"\nHoàn tất: {ok}/{len(audio_files)} file. Hãy chạy `node build.js` để cập nhật db.json!")


if __name__ == "__main__":
    main()
