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


UK_TO_US = {
    "colour": "color", "colours": "colors", "coloured": "colored", "colouring": "coloring",
    "centre": "center", "centres": "centers", "centred": "centered",
    "programme": "program", "programmes": "programs",
    "theatre": "theater", "theatres": "theaters",
    "metre": "meter", "metres": "meters", "kilometre": "kilometer", "kilometres": "kilometers",
    "litre": "liter", "litres": "liters",
    "favourite": "favorite", "favourites": "favorites",
    "behaviour": "behavior", "behaviours": "behaviors",
    "neighbour": "neighbor", "neighbours": "neighbors", "neighbourhood": "neighborhood",
    "labour": "labor", "harbour": "harbor", "honour": "honor", "humour": "humor",
    "flavour": "flavor", "flavours": "flavors", "rumour": "rumor", "rumours": "rumors",
    "travelling": "traveling", "travelled": "traveled", "traveller": "traveler", "travellers": "travelers",
    "cancelled": "canceled", "cancelling": "canceling",
    "counsellor": "counselor", "counsellors": "counselors",
    "modelling": "modeling", "modelled": "modeled",
    "labelled": "labeled", "labelling": "labeling",
    "catalogue": "catalog", "catalogues": "catalogs",
    "dialogue": "dialog", "dialogues": "dialogs",
    "cheque": "check", "cheques": "checks",
    "grey": "gray", "tyre": "tire", "tyres": "tires",
    "jewellery": "jewelry", "pyjamas": "pajamas", "aluminium": "aluminum",
    "aeroplane": "airplane", "aeroplanes": "airplanes",
    "licence": "license", "licences": "licenses",
    "defence": "defense", "offence": "offense", "practise": "practice", "practised": "practiced",
    "enquire": "inquire", "enquiries": "inquiries", "enquiry": "inquiry",
    "fulfil": "fulfill", "skilful": "skillful", "ageing": "aging",
    "judgement": "judgment", "acknowledgement": "acknowledgment",
    "sceptical": "skeptical", "archaeology": "archeology", "archaeological": "archeological",
    "mediaeval": "medieval", "encyclopaedia": "encyclopedia",
    "organise": "organize", "organised": "organized", "organising": "organizing",
    "organisation": "organization", "organisations": "organizations",
    "recognise": "recognize", "recognised": "recognized", "recognising": "recognizing",
    "realise": "realize", "realised": "realized", "realising": "realizing",
    "specialise": "specialize", "specialised": "specialized", "specialising": "specializing",
    "emphasise": "emphasize", "emphasised": "emphasized",
    "analyse": "analyze", "analysed": "analyzed", "analysing": "analyzing",
    "criticise": "criticize", "criticised": "criticized",
    "apologise": "apologize", "apologised": "apologized",
    "summarise": "summarize", "summarised": "summarized",
    "minimise": "minimize", "maximise": "maximize", "optimise": "optimize",
    "prioritise": "prioritize", "categorise": "categorize", "memorise": "memorize",
    "utilised": "utilized", "utilise": "utilize", "customise": "customize",
    "alright": "allright", "okay": "ok",
}

CONTRACTIONS = {
    "i'm": ["i", "am"], "you're": ["you", "are"], "we're": ["we", "are"], "they're": ["they", "are"],
    "he's": ["he", "is"], "she's": ["she", "is"], "it's": ["it", "is"],
    "that's": ["that", "is"], "there's": ["there", "is"], "here's": ["here", "is"],
    "what's": ["what", "is"], "who's": ["who", "is"], "where's": ["where", "is"], "how's": ["how", "is"],
    "let's": ["let", "us"],
    "i've": ["i", "have"], "you've": ["you", "have"], "we've": ["we", "have"], "they've": ["they", "have"],
    "i'll": ["i", "will"], "you'll": ["you", "will"], "he'll": ["he", "will"], "she'll": ["she", "will"],
    "it'll": ["it", "will"], "we'll": ["we", "will"], "they'll": ["they", "will"], "that'll": ["that", "will"],
    "i'd": ["i", "would"], "you'd": ["you", "would"], "he'd": ["he", "would"], "she'd": ["she", "would"],
    "we'd": ["we", "would"], "they'd": ["they", "would"],
    "don't": ["do", "not"], "doesn't": ["does", "not"], "didn't": ["did", "not"],
    "can't": ["can", "not"], "cannot": ["can", "not"], "couldn't": ["could", "not"],
    "won't": ["will", "not"], "wouldn't": ["would", "not"], "shouldn't": ["should", "not"],
    "isn't": ["is", "not"], "aren't": ["are", "not"], "wasn't": ["was", "not"], "weren't": ["were", "not"],
    "haven't": ["have", "not"], "hasn't": ["has", "not"], "hadn't": ["had", "not"],
    "mustn't": ["must", "not"], "needn't": ["need", "not"], "mightn't": ["might", "not"],
}

NUM_ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
]
NUM_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
ORDINALS = {
    "1st": ["first"], "2nd": ["second"], "3rd": ["third"], "4th": ["fourth"], "5th": ["fifth"],
    "6th": ["sixth"], "7th": ["seventh"], "8th": ["eighth"], "9th": ["ninth"], "10th": ["tenth"],
    "11th": ["eleventh"], "12th": ["twelfth"], "13th": ["thirteenth"], "14th": ["fourteenth"],
    "15th": ["fifteenth"], "16th": ["sixteenth"], "17th": ["seventeenth"], "18th": ["eighteenth"],
    "19th": ["nineteenth"], "20th": ["twentieth"], "21st": ["twenty", "first"],
    "22nd": ["twenty", "second"], "23rd": ["twenty", "third"], "24th": ["twenty", "fourth"],
    "25th": ["twenty", "fifth"], "26th": ["twenty", "sixth"], "27th": ["twenty", "seventh"],
    "28th": ["twenty", "eighth"], "29th": ["twenty", "ninth"], "30th": ["thirtieth"],
    "31st": ["thirty", "first"],
}


def expand_canonical_tokens(raw_word: str):
    """Expand a normalized word into canonical alignment tokens (UK->US, contractions, small numbers)."""
    w = norm_word(raw_word)
    if not w:
        return []
    if w in CONTRACTIONS:
        return list(CONTRACTIONS[w])
    if w in ORDINALS:
        return list(ORDINALS[w])
    if w.isdigit():
        val = int(w)
        if 0 <= val < 20:
            return [NUM_ONES[val]]
        if 20 <= val < 100:
            t, o = divmod(val, 10)
            return [NUM_TENS[t]] if o == 0 else [NUM_TENS[t], NUM_ONES[o]]
        if val == 100:
            return ["hundred"]
        if val == 1000:
            return ["thousand"]
    w = UK_TO_US.get(w, w)
    # Strip trailing possessive 's only if it won't collide with contractions already handled
    if w.endswith("'s") and len(w) > 2:
        return [w[:-2], "s"]
    return [w.replace("'", "")]


def split_paragraph_into_sentences(para: str):
    """
    Split a transcript paragraph into clickable sentence spans (charStart, charEnd)
    excluding leading SPEAKER: prefix (supports both ALL-CAPS and Title Case speakers).
    """
    start_offset = 0
    speaker_m = re.match(r"^([A-Z][A-Za-z0-9 .'\-/]{0,30}:)\s*", para)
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
    High-accuracy two-pass forced alignment:
      1. Canonical token expansion (UK/US spelling, contractions, small numbers, hyphen splitting)
      2. SequenceMatcher global anchors + isolated single-word outlier filtering
      3. Local monotonic fuzzy matching inside unmatched gaps (rescues proper nouns & minor ASR typos)
      4. Monotonic linear interpolation for remaining gaps
    Returns (t_starts, t_ends, coverage).
    """
    n_t = len(target_words)
    if n_t == 0:
        return [], [], 1.0

    # Expand target_words -> canonical stream with back-pointers to orig target index
    t_canon = []
    t_orig_idx = []
    for idx, tw in enumerate(target_words):
        toks = expand_canonical_tokens(tw)
        if not toks:
            toks = [tw]
        for tok in toks:
            t_canon.append(tok)
            t_orig_idx.append(idx)

    # Split hyphenated/slashed ASR words and expand -> canonical stream with proportional timestamps
    a_canon = []
    a_starts = []
    a_ends = []
    sub_re = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)?")
    for w in asr_words:
        raw = w["word"]
        st = float(w["start"])
        en = float(w["end"])
        parts = sub_re.findall(raw) or [raw]
        expanded = []
        for p in parts:
            expanded.extend(expand_canonical_tokens(p))
        if not expanded:
            continue
        total_chars = sum(max(len(tok), 1) for tok in expanded)
        cur = st
        dur = max(en - st, 0.0)
        for tok in expanded:
            frac = max(len(tok), 1) / total_chars
            nxt = cur + dur * frac
            a_canon.append(tok)
            a_starts.append(cur)
            a_ends.append(nxt)
            cur = nxt

    n_tc = len(t_canon)
    n_ac = len(a_canon)
    if n_ac == 0:
        step = total_duration / max(n_t, 1)
        return [i * step for i in range(n_t)], [(i + 1) * step for i in range(n_t)], 0.0

    # Pass 1: Global SequenceMatcher anchors
    matcher = difflib.SequenceMatcher(None, t_canon, a_canon, autojunk=False)
    raw_blocks = [b for b in matcher.get_matching_blocks() if b.size > 0]

    # Filter isolated 1-word outlier matches that jump abnormally in time relative to confident blocks
    confident = [b for b in raw_blocks if b.size >= 2]
    kept_blocks = []
    for b in raw_blocks:
        if b.size >= 2 or not confident:
            kept_blocks.append(b)
            continue
        # Find nearest confident blocks before and after b
        prev_c = None
        next_c = None
        for cb in confident:
            if cb.a + cb.size <= b.a:
                prev_c = cb
            elif cb.a >= b.a + b.size and next_c is None:
                next_c = cb
                break
        b_time = a_starts[b.b]
        keep = True
        if prev_c is None and next_c is not None:
            # Leading isolated single word (e.g. matched into narrator intro far before dialogue)
            next_time = a_starts[next_c.b]
            word_gap = next_c.a - b.a
            if next_time - b_time > max(12.0, word_gap * 1.5 + 4.0):
                keep = False
        elif next_c is None and prev_c is not None:
            # Trailing isolated single word far after dialogue
            prev_time = a_ends[prev_c.b + prev_c.size - 1]
            word_gap = b.a - (prev_c.a + prev_c.size)
            if b_time - prev_time > max(12.0, word_gap * 1.5 + 4.0):
                keep = False
        if keep:
            kept_blocks.append(b)

    tc_match = [-1] * n_tc  # canonical target idx -> canonical asr idx
    for b in kept_blocks:
        for k in range(b.size):
            tc_match[b.a + k] = b.b + k

    # Pass 2: Local monotonic fuzzy matching inside unmatched gaps
    def fuzzy_similar(w1: str, w2: str) -> bool:
        if w1 == w2:
            return True
        if len(w1) < 3 or len(w2) < 3:
            return False
        if abs(len(w1) - len(w2)) > max(2, min(len(w1), len(w2)) // 2):
            return False
        return difflib.SequenceMatcher(None, w1, w2).ratio() >= 0.72

    # Build list of (tc_start, tc_end, ac_start, ac_end) gaps between matched anchors
    anchors = [(-1, -1)]
    for ti, ai in enumerate(tc_match):
        if ai >= 0:
            anchors.append((ti, ai))
    anchors.append((n_tc, n_ac))

    for idx in range(len(anchors) - 1):
        t0_i, a0_i = anchors[idx]
        t1_i, a1_i = anchors[idx + 1]
        ts, te = t0_i + 1, t1_i
        as_, ae = a0_i + 1, a1_i
        t_len = te - ts
        a_len = ae - as_
        if t_len <= 0 or a_len <= 0 or t_len > 60 or a_len > 80:
            continue
        # Monotonic DP (LCS with fuzzy similarity) inside this small gap
        dp = [[0] * (a_len + 1) for _ in range(t_len + 1)]
        for i in range(t_len - 1, -1, -1):
            tw = t_canon[ts + i]
            row = dp[i]
            nxt_row = dp[i + 1]
            for j in range(a_len - 1, -1, -1):
                if fuzzy_similar(tw, a_canon[as_ + j]):
                    row[j] = 1 + nxt_row[j + 1]
                else:
                    v1 = nxt_row[j]
                    v2 = row[j + 1]
                    row[j] = v1 if v1 >= v2 else v2
        # Backtrack
        i, j = 0, 0
        while i < t_len and j < a_len:
            if fuzzy_similar(t_canon[ts + i], a_canon[as_ + j]) and dp[i][j] == 1 + dp[i + 1][j + 1]:
                tc_match[ts + i] = as_ + j
                i += 1
                j += 1
            elif dp[i + 1][j] >= dp[i][j + 1]:
                i += 1
            else:
                j += 1

    # Project canonical matches back to original target_words indices
    t_starts = [None] * n_t
    t_ends = [None] * n_t
    for ti, ai in enumerate(tc_match):
        if ai < 0:
            continue
        orig = t_orig_idx[ti]
        st = a_starts[ai]
        en = a_ends[ai]
        if t_starts[orig] is None or st < t_starts[orig]:
            t_starts[orig] = st
        if t_ends[orig] is None or en > t_ends[orig]:
            t_ends[orig] = en

    matched_count = sum(1 for x in t_starts if x is not None)

    # Interpolate unmatched target words between nearest matched neighbors
    i = 0
    while i < n_t:
        if t_starts[i] is not None:
            i += 1
            continue
        j = i
        while j < n_t and t_starts[j] is None:
            j += 1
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


def parse_books_filter(spec: str):
    """Parse book filter like '1-10' or '1,3,5-8' into a set of ints, or None if empty."""
    if not spec or not spec.strip():
        return None
    books = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            books.update(range(int(a), int(b) + 1))
        else:
            books.add(int(part))
    return books


def align_file(audio_src: Path, model, force: bool = False):
    parsed = parse_passage_id_from_filename(audio_src.name)
    if not parsed:
        print(f"  [SKIP] Không nhận diện được mã bài từ tên file: {audio_src.name}", flush=True)
        return {"status": "skip_unparsed", "file": audio_src.name}

    book, test, part, pid = parsed
    json_path = DATA_DIR / f"cam{book}" / f"{pid}.json"
    if not json_path.exists():
        print(f"  [SKIP] Không tìm thấy JSON tương ứng: {json_path}", flush=True)
        return {"status": "skip_no_json", "pid": pid, "file": audio_src.name}

    with open(json_path, encoding="utf-8") as f:
        data = json.load(f)

    if not force and data.get("audio") and data.get("audio_sync"):
        print(f"  [SKIP] {pid} đã có audio_sync (dùng --force để căn khớp lại).", flush=True)
        return {"status": "skip_exists", "pid": pid}

    paragraphs = data.get("passage_text", [])
    if not paragraphs:
        print(f"  [WARN] {pid} thiếu passage_text!", flush=True)
        return {"status": "empty_text", "pid": pid}

    # Copy audio into project audio/cam<book>/<pid><ext>
    ext = audio_src.suffix.lower()
    dest_dir = AUDIO_DIR / f"cam{book}"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_audio = dest_dir / f"{pid}{ext}"
    if audio_src.resolve() != dest_audio.resolve():
        shutil.copy2(audio_src, dest_audio)

    rel_audio = f"audio/cam{book}/{pid}{ext}"

    t0 = time.time()
    print(f"  [ALIGN] {pid} ({audio_src.name}) -> đang chạy Whisper word-level alignment...", flush=True)

    audio_np = decode_audio_16k(dest_audio)
    segments_gen, info = model.transcribe(
        audio_np,
        language="en",
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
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
    flag = " [LOW!]" if coverage < 0.85 else ""
    print(
        f"  [OK] {pid}: {len(audio_sync)} câu | độ khớp từ {coverage*100:.1f}%{flag} | "
        f"thời lượng {total_duration:.1f}s | mất {elapsed:.1f}s -> {rel_audio}",
        flush=True,
    )

    return {
        "status": "ok",
        "pid": pid,
        "book": book,
        "coverage": coverage,
        "sentences": len(audio_sync),
        "duration": total_duration,
        "elapsed": elapsed,
        "rel_audio": rel_audio,
    }


def main():
    parser = argparse.ArgumentParser(description="Align IELTS Cambridge Listening MP3 with passage_text.")
    parser.add_argument("source", help="File MP3 hoặc thư mục chứa các file MP3")
    parser.add_argument("--model", default="base.en", help="Whisper model (tiny.en, base.en, small.en, medium.en)")
    parser.add_argument("--device", default="auto", help="auto, cpu, hoặc cuda")
    parser.add_argument("--workers", type=int, default=0, help="Số luồng song song (mặc định tự tối ưu theo CPU)")
    parser.add_argument("--books", default="", help="Lọc theo sách, vd: 1-10 hoặc 16,17,18,19")
    parser.add_argument("--from-pid", default="", help="Bắt đầu từ mã bài (vd: cam12-t3-l1), bỏ qua các bài trước đó")
    parser.add_argument("--force", action="store_true", help="Căn khớp lại cả bài đã có audio_sync")
    args = parser.parse_args()

    src = Path(args.source)
    if not src.exists():
        print(f"[ERROR] Không tìm thấy đường dẫn: {src}")
        sys.exit(1)

    books_filter = parse_books_filter(args.books)

    audio_files = []
    if src.is_file():
        audio_files.append(src)
    else:
        for p in sorted(src.rglob("*")):
            if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                if books_filter is not None:
                    parsed = parse_passage_id_from_filename(p.name)
                    if not parsed or parsed[0] not in books_filter:
                        continue
                audio_files.append(p)

    # Sort logically by (book, test, part)
    def sort_key(p: Path):
        parsed = parse_passage_id_from_filename(p.name)
        return (parsed[0], parsed[1], parsed[2]) if parsed else (999, 999, 999)
    audio_files.sort(key=sort_key)

    if args.from_pid.strip():
        start_parsed = parse_passage_id_from_filename(args.from_pid.strip())
        if not start_parsed:
            print(f"[ERROR] Không nhận diện được --from-pid: {args.from_pid}")
            sys.exit(1)
        start_key = (start_parsed[0], start_parsed[1], start_parsed[2])
        audio_files = [p for p in audio_files if sort_key(p) >= start_key]

    if not audio_files:
        print(f"[WARN] Không tìm thấy file audio nào trong {src}")
        sys.exit(0)

    print(f"Tìm thấy {len(audio_files)} file audio. Đang tải model faster-whisper '{args.model}'...", flush=True)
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

    cores = os.cpu_count() or 4
    workers = args.workers if args.workers > 0 else (2 if device == "cpu" and cores >= 6 and len(audio_files) > 1 else 1)
    cpu_threads = max(2, cores // workers) if device == "cpu" else 4

    print(f"Đang chạy trên thiết bị: {device} ({compute_type}) | workers={workers} | cpu_threads={cpu_threads}", flush=True)
    model = WhisperModel(
        args.model,
        device=device,
        compute_type=compute_type,
        cpu_threads=cpu_threads,
        num_workers=workers,
    )

    results = []
    if workers > 1:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(align_file, af, model, args.force) for af in audio_files]
            for fut in as_completed(futs):
                results.append(fut.result())
    else:
        for af in audio_files:
            results.append(align_file(af, model, force=args.force))

    ok_res = [r for r in results if r["status"] == "ok"]
    skipped = [r for r in results if r["status"].startswith("skip")]
    empty_txt = [r for r in results if r["status"] == "empty_text"]
    low_cov = sorted([r for r in ok_res if r["coverage"] < 0.85], key=lambda x: x["coverage"])

    print(f"\n=== TỔNG KẾT CĂN KHỚP ===", flush=True)
    print(f"Hoàn tất mới: {len(ok_res)} | Đã bỏ qua: {len(skipped)} | Thiếu text: {len(empty_txt)} | Tổng: {len(audio_files)}", flush=True)
    if ok_res:
        covs = [r["coverage"] * 100 for r in ok_res]
        print(f"Độ khớp từ (%): TB = {sum(covs)/len(covs):.1f}% | Min = {min(covs):.1f}% | Max = {max(covs):.1f}%", flush=True)
    if low_cov:
        print(f"\n[CẢNH BÁO] {len(low_cov)} bài có độ khớp < 85%:", flush=True)
        for r in low_cov:
            print(f"  - {r['pid']}: {r['coverage']*100:.1f}% ({r['sentences']} câu, {r['duration']:.1f}s)", flush=True)
    else:
        print("✓ 0 bài có độ khớp < 85%!", flush=True)
    if empty_txt:
        print(f"[CẢNH BÁO] Thiếu passage_text: {[r['pid'] for r in empty_txt]}", flush=True)
    print("Hãy chạy `node build.js` để cập nhật db.json!", flush=True)


if __name__ == "__main__":
    main()
