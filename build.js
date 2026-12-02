const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const OUTPUT_FILE = path.join(DATA_DIR, 'db.json');
const PARAPHRASES_FILE = path.join(DATA_DIR, 'paraphrases.json');

const TOPIC_LIST = [
  'Environment & Nature',
  'Technology & Innovation',
  'Education & Learning',
  'Health & Medicine',
  'History & Archaeology',
  'Culture, Art & Language',
  'Business & Economy',
  'Work & Career',
  'Society & Demographics',
  'Urbanization & Architecture',
  'Transport & Infrastructure',
  'Science & Space',
  'Agriculture & Food',
  'Media & Communication',
  'Law, Crime & Governance',
  'Travel, Leisure & Sports',
];
const FIXED_TOPICS = new Set(TOPIC_LIST);
const TOPIC_TO_IDX = new Map(TOPIC_LIST.map((t, i) => [t, i]));
const CEFR_LIST = ['B1', 'B2', 'C1', 'C2'];
const CEFR_TO_IDX = new Map(CEFR_LIST.map((c, i) => [c, i]));
const FOUND_IN_CODE = { passage: 0, question: 1, both: 2 };

const VALID_CEFR = new Set(['B1', 'B2', 'C1', 'C2']);

function normalizeQNum(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^\d+(-\d+)?$/.test(s)) return `Q${s}`;
  return s.toUpperCase();
}

function canonicalWordKey(word) {
  return String(word || '').toLowerCase().trim();
}

const POS_MAP = {
  n: 'n.', noun: 'n.',
  v: 'v.', verb: 'v.',
  adj: 'adj.', adjective: 'adj.',
  adv: 'adv.', adverb: 'adv.',
  prep: 'prep.', preposition: 'prep.',
  conj: 'conj.', conjunction: 'conj.',
  pron: 'pron.', pronoun: 'pron.',
  det: 'det.', determiner: 'det.',
  num: 'num.', phrase: 'phr.',
};

function normalizePos(pos) {
  const parts = String(pos || '')
    .toLowerCase()
    .split(/[\/,;]+/)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(Boolean)
    .map((s) => POS_MAP[s] || (s.endsWith('.') ? s : s + '.'));
  return Array.from(new Set(parts)).join('/');
}

function uniqueMerge(arrA = [], arrB = []) {
  const seen = new Set();
  const result = [];
  for (const item of [...arrA, ...arrB]) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const norm = trimmed.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      result.push(trimmed);
    }
  }
  return result;
}

function getCamDirectories(dataDir) {
  if (!fs.existsSync(dataDir)) {
    return [];
  }
  return fs
    .readdirSync(dataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^cam/i.test(entry.name))
    .map((entry) => path.join(dataDir, entry.name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function loadPassageFiles() {
  const camDirs = getCamDirectories(DATA_DIR);
  const passages = [];

  for (const dir of camDirs) {
    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
      .map((entry) => path.join(dir, entry.name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    for (const filePath of files) {
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        parsed._relFile = path.relative(__dirname, filePath).replace(/\\/g, '/');
        passages.push(parsed);
      } catch (err) {
        console.error(`[ERROR] Không thể đọc file ${filePath}:`, err.message);
        process.exitCode = 1;
      }
    }
  }

  // Sort passages logically: book asc, test asc, reading before listening, part asc
  passages.sort((a, b) => {
    if (a.book !== b.book) return (a.book || 0) - (b.book || 0);
    if (a.test !== b.test) return (a.test || 0) - (b.test || 0);
    if (a.skill !== b.skill) {
      if (a.skill === 'reading') return -1;
      if (b.skill === 'reading') return 1;
      return String(a.skill).localeCompare(String(b.skill));
    }
    return String(a.part || '').localeCompare(String(b.part || ''), undefined, {
      numeric: true,
    });
  });

  return passages;
}

function buildDatabase() {
  const rawPassages = loadPassageFiles();

  const vocabMap = new Map();
  const phrasalVerbMap = new Map();
  const paraphrases = [];
  const passages = [];

  for (const p of rawPassages) {
    const passageMeta = {
      passage_id: p.id,
      book: p.book,
      test: p.test,
      skill: p.skill,
      part: p.part,
      title: p.title,
    };

    const pVocab = Array.isArray(p.vocab) ? p.vocab : [];
    const pPhrasalVerbs = Array.isArray(p.phrasal_verbs) ? p.phrasal_verbs : [];
    const pParaphrases = Array.isArray(p.paraphrases) ? p.paraphrases : [];

    // Process vocab
    for (const item of pVocab) {
      const word = (item.word || '').trim();
      const pos = (item.pos || '').trim();
      if (!word) continue;

      // Khóa theo TỪ (lemma) — gộp mọi biến thể pos (n. / n / noun ...) vào 1 thẻ duy nhất
      const key = canonicalWordKey(word);
      const normPos = normalizePos(pos);
      const occurrence = {
        passage_id: p.id,
        found_in: item.found_in || 'passage',
        context: item.context || '',
      };

      if (!vocabMap.has(key)) {
        vocabMap.set(key, {
          key,
          type: 'vocab',
          word,
          ipa: item.ipa || '',
          pos: normPos,
          cefr: (item.cefr || 'B2').toUpperCase(),
          topics: uniqueMerge([], item.topics),
          meaning_vi: item.meaning_vi || '',
          word_family: uniqueMerge([], item.word_family),
          occurrences: [occurrence],
          _meaningByPos: new Map(normPos ? [[normPos, item.meaning_vi || '']] : []),
        });
      } else {
        const existing = vocabMap.get(key);
        existing.topics = uniqueMerge(existing.topics, item.topics);
        existing.word_family = uniqueMerge(existing.word_family, item.word_family);
        if (!existing.ipa && item.ipa) existing.ipa = item.ipa;
        if (!existing.meaning_vi && item.meaning_vi) existing.meaning_vi = item.meaning_vi;
        // Gộp pos khác loại (vd adj. + n.) và nghĩa tương ứng
        if (normPos && !existing._meaningByPos.has(normPos)) {
          existing._meaningByPos.set(normPos, item.meaning_vi || '');
          existing.pos = uniqueMerge(existing.pos.split('/'), [normPos]).join('/');
        }
        // Giữ CEFR thấp nhất (phổ biến nhất) nếu các bài ghi khác nhau
        const order = { B1: 1, B2: 2, C1: 3, C2: 4 };
        const c = (item.cefr || 'B2').toUpperCase();
        if ((order[c] || 9) < (order[existing.cefr] || 9)) existing.cefr = c;
        existing.occurrences.push(occurrence);
      }
    }

    // Process phrasal verbs
    for (const item of pPhrasalVerbs) {
      const phrase = (item.phrase || '').trim();
      if (!phrase) continue;

      const key = phrase.toLowerCase();
      const occurrence = {
        passage_id: p.id,
        found_in: item.found_in || 'passage',
        context: item.context || '',
      };

      if (!phrasalVerbMap.has(key)) {
        phrasalVerbMap.set(key, {
          key,
          type: 'phrasal_verb',
          phrase,
          cefr: (item.cefr || 'B1').toUpperCase(),
          topics: uniqueMerge([], item.topics),
          meaning_vi: item.meaning_vi || '',
          occurrences: [occurrence],
        });
      } else {
        const existing = phrasalVerbMap.get(key);
        existing.topics = uniqueMerge(existing.topics, item.topics);
        if (!existing.meaning_vi && item.meaning_vi) existing.meaning_vi = item.meaning_vi;
        existing.occurrences.push(occurrence);
      }
    }

    // Process paraphrases
    const normalizedParaphrases = pParaphrases.map((item) => ({
      ...item,
      question_num: normalizeQNum(item.question_num),
    }));

    normalizedParaphrases.forEach((item, idx) => {
      paraphrases.push({
        id: `${p.id}_para_${idx + 1}`,
        passage_id: p.id,
        question_num: item.question_num,
        in_question: item.in_question || '',
        in_passage: item.in_passage || '',
        topics: uniqueMerge([], item.topics),
      });
    });

    const normalizedQuestions = Array.isArray(p.questions)
      ? p.questions.map((grp) => ({
          ...grp,
          items: Array.isArray(grp.items)
            ? grp.items.map((qi) => ({
                ...qi,
                num: normalizeQNum(qi.num),
              }))
            : [],
        }))
      : [];

    // Store full passage for quality audit & lightweight summary for fast db.json load
    passages.push({
      id: p.id,
      book: p.book,
      test: p.test,
      skill: p.skill,
      part: p.part,
      title: p.title,
      topics: uniqueMerge([], p.topics),
      source_url: p.source_url || '',
      file: p._relFile || `data/cam${p.book}/${p.id}.json`,
      passage_text: Array.isArray(p.passage_text)
        ? p.passage_text
        : typeof p.passage_text === 'string' && p.passage_text.trim()
          ? p.passage_text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
          : [],
      glossary: Array.isArray(p.glossary) ? p.glossary : [],
      questions: normalizedQuestions,
      counts: {
        vocab: pVocab.length,
        phrasal_verbs: pPhrasalVerbs.length,
        paraphrases: normalizedParaphrases.length,
      },
      vocab: pVocab,
      phrasal_verbs: pPhrasalVerbs,
      paraphrases: normalizedParaphrases,
    });
  }

  const cefrRank = (c) => CEFR_TO_IDX.get(String(c || 'B2').toUpperCase()) ?? 1;
  const sortByCefrThenAlpha = (a, b) => {
    const rA = cefrRank(a.cefr);
    const rB = cefrRank(b.cefr);
    if (rA !== rB) return rA - rB;
    return (a.word || a.phrase || '').localeCompare(b.word || b.phrase || '', 'en', {
      sensitivity: 'base',
    });
  };

  const vocab = Array.from(vocabMap.values())
    .map((v) => {
      delete v._meaningByPos;
      return v;
    })
    .sort(sortByCefrThenAlpha);
  const phrasal_verbs = Array.from(phrasalVerbMap.values()).sort(sortByCefrThenAlpha);

  // Map passage_id -> integer index for compact encoding
  const passageIdToIdx = new Map();
  const encodeTopics = (arr) =>
    (arr || []).map((t) => TOPIC_TO_IDX.get(t)).filter((idx) => idx !== undefined);
  const encodeOccs = (occs) =>
    (occs || []).map((o) => {
      const pIdx = passageIdToIdx.get(o.passage_id);
      const fCode = FOUND_IN_CODE[String(o.found_in || 'passage').toLowerCase()] || 0;
      return fCode === 0 ? pIdx : [pIdx, fCode];
    });

  // Lightweight passage index for db.json; full passage JSON is lazy-loaded on demand from p.file
  const passageSummaries = passages.map((p, idx) => {
    passageIdToIdx.set(p.id, idx);
    return {
      id: p.id,
      book: p.book,
      test: p.test,
      skill: p.skill,
      part: p.part,
      title: p.title,
      topics: encodeTopics(p.topics),
      source_url: p.source_url,
      file: p.file,
      counts: p.counts,
    };
  });

  // Compact tuple format (v2) removes ~65% redundant JSON keys/strings for fast initial load
  const compactVocab = vocab.map((v) => [
    v.word,
    v.ipa,
    v.pos,
    cefrRank(v.cefr),
    encodeTopics(v.topics),
    v.meaning_vi,
    v.word_family,
    encodeOccs(v.occurrences),
  ]);

  const compactPhrasalVerbs = phrasal_verbs.map((pv) => [
    pv.phrase,
    cefrRank(pv.cefr),
    encodeTopics(pv.topics),
    pv.meaning_vi,
    encodeOccs(pv.occurrences),
  ]);

  const compactParaphrases = paraphrases.map((para) => [
    passageIdToIdx.get(para.passage_id),
    para.question_num,
    para.in_question,
    para.in_passage,
    encodeTopics(para.topics),
  ]);

  const stats = {
    total_passages: passageSummaries.length,
    total_vocab: vocab.length,
    total_phrasal_verbs: phrasal_verbs.length,
    total_paraphrases: paraphrases.length,
  };

  const compactDb = {
    v: 2,
    generated_at: new Date().toISOString(),
    topics: TOPIC_LIST,
    stats,
    passages: passageSummaries,
    vocab: compactVocab,
    phrasal_verbs: compactPhrasalVerbs,
  };

  const paraphrasesPayload = {
    v: 2,
    generated_at: compactDb.generated_at,
    items: compactParaphrases,
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(compactDb), 'utf8');
  fs.writeFileSync(PARAPHRASES_FILE, JSON.stringify(paraphrasesPayload), 'utf8');

  const sizeMB = (fs.statSync(OUTPUT_FILE).size / (1024 * 1024)).toFixed(2);
  const paraMB = (fs.statSync(PARAPHRASES_FILE).size / (1024 * 1024)).toFixed(2);
  console.log(
    `✓ Build thành công: data/db.json (${sizeMB} MB) + data/paraphrases.json (${paraMB} MB lazy-load)`
  );
  console.log(
    `  - Passages: ${stats.total_passages} | Vocab (unique): ${stats.total_vocab} | Phrasal Verbs (unique): ${stats.total_phrasal_verbs} | Paraphrases: ${stats.total_paraphrases}`
  );

  runQualityAudit({ stats, vocab, phrasal_verbs, paraphrases, passages });
}

function runQualityAudit(db) {
  let warningCount = 0;
  const warn = (passageId, msg) => {
    warningCount++;
    console.warn(`  [WARN][${passageId}] ${msg}`);
  };

  console.log('\n--- KIỂM ĐỊNH CHẤT LƯỢNG TỰ ĐỘNG ---');

  for (const p of db.passages) {
    const isReading = String(p.skill || '').toLowerCase() === 'reading';
    const fullText = (p.passage_text || []).join(' ');
    const fullTextLower = fullText.toLowerCase();

    // 1. Quantitative KPIs
    if (isReading && p.vocab.length < 40) {
      warn(p.id, `Số từ vựng thấp (${p.vocab.length} < 40). Cần kiểm tra xem có bị rút gọn không.`);
    }
    if (p.passage_text.length === 0) {
      warn(p.id, 'Thiếu nội dung bài đọc (passage_text đang trống).');
    }
    if (!p.questions || p.questions.length === 0) {
      warn(p.id, 'Thiếu bộ câu hỏi (questions đang trống).');
    }

    // 2. Topics & CEFR validation
    const checkTopics = (arr, label) => {
      for (const t of arr || []) {
        if (!FIXED_TOPICS.has(t)) {
          warn(p.id, `Topic không hợp lệ "${t}" trong ${label}`);
        }
      }
    };
    checkTopics(p.topics, 'passage.topics');

    for (const v of p.vocab) {
      checkTopics(v.topics, `vocab:${v.word}`);
      if (!VALID_CEFR.has(String(v.cefr || '').toUpperCase())) {
        warn(p.id, `CEFR không hợp lệ "${v.cefr}" ở từ "${v.word}"`);
      }
      if (!v.ipa || !v.meaning_vi || !v.context) {
        warn(p.id, `Thiếu ipa/meaning_vi/context ở từ "${v.word}"`);
      }
    }

    const isListening = String(p.skill || '').toLowerCase() === 'listening';
    if (isListening && (!Array.isArray(p.phrasal_verbs) || p.phrasal_verbs.length === 0)) {
      warn(p.id, 'Bài Listening thiếu danh sách phrasal_verbs.');
    }
    for (const pv of p.phrasal_verbs || []) {
      checkTopics(pv.topics, `phrasal_verb:${pv.phrase}`);
      if (!VALID_CEFR.has(String(pv.cefr || '').toUpperCase())) {
        warn(p.id, `CEFR không hợp lệ "${pv.cefr}" ở phrasal verb "${pv.phrase}"`);
      }
      if (!pv.meaning_vi || !pv.context) {
        warn(p.id, `Thiếu meaning_vi/context ở phrasal verb "${pv.phrase}"`);
      }
    }

    // 3. Paraphrase verbatim matching check (for "Dóng trong bài")
    if (fullText) {
      for (const para of p.paraphrases) {
        checkTopics(para.topics, `paraphrase:${para.question_num}`);
        const snippet = String(para.in_passage || '').trim().toLowerCase();
        if (snippet && !fullTextLower.includes(snippet)) {
          warn(
            p.id,
            `Paraphrase ${para.question_num} không khớp nguyên văn passage_text: "${para.in_passage}"`
          );
        }
      }
    }
  }

  // 4. Cross-passage shared vocab check
  if (db.passages.length > 1) {
    const missedByPassage = new Map();
    for (const v of db.vocab) {
      const existingPids = new Set(v.occurrences.map((o) => o.passage_id));
      const escaped = v.word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}(?:s|es|ed|ing|d)?\\b`, 'i');

      for (const p of db.passages) {
        if (existingPids.has(p.id)) continue;
        const txt = (p.passage_text || []).join(' ');
        if (txt && regex.test(txt)) {
          if (!missedByPassage.has(p.id)) missedByPassage.set(p.id, []);
          missedByPassage.get(p.id).push(v.word);
        }
      }
    }

    for (const [pid, words] of missedByPassage.entries()) {
      if (words.length > 0) {
        console.log(
          `  [INFO][${pid}] Có ${words.length} từ đã xuất hiện ở bài khác & có mặt trong bài này: ${words.slice(0, 12).join(', ')}${words.length > 12 ? '…' : ''}`
        );
      }
    }
  }

  if (warningCount === 0) {
    console.log('✓ Tất cả các bài đều ĐẠT 100% tiêu chuẩn chất lượng!');
  } else {
    console.log(`! Phát hiện ${warningCount} cảnh báo cần kiểm tra.`);
  }
}

buildDatabase();
