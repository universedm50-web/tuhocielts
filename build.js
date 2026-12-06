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

function primaryPos(pos) {
  const norm = normalizePos(pos);
  return norm.split('/')[0] || '';
}

const VI_STOP = new Set([
  'một', 'cái', 'con', 'của', 'và', 'hoặc', 'hay', 'với', 'cho', 'từ', 'đến', 'tới',
  'vào', 'ra', 'lên', 'xuống', 'lại', 'đi', 'về', 'bị', 'được', 'làm', 'có', 'là',
  'trong', 'ngoài', 'trên', 'dưới', 'như', 'các', 'những', 'này', 'đó', 'ai', 'gì',
  'người', 'vật', 'thứ', 'điều', 'sự', 'việc', 'tính', 'nên', 'thành', 'theo', 'cách',
  'rất', 'nhiều', 'khác', 'nhau', 'mới', 'hơn', 'nhất', 'tự', 'thường', 'dùng', 'cụm',
]);

function normViMeaning(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\btỉ\b/g, 'tỷ')
    .replace(/\bkĩ\b/g, 'kỹ')
    .replace(/\blĩ\b/g, 'lý')
    .replace(/\bmĩ\b/g, 'mỹ')
    .replace(/\bqũy\b/g, 'quỹ')
    .replace(/["""''`]/g, '')
    .trim();
}

function extractMeaningFeatures(meaningVi) {
  const raw = normViMeaning(meaningVi);
  const core = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const clauses = core
    .split(/[,;\/]+/)
    .map((c) => c.trim().replace(/^(sự|việc)\s+/, '').trim())
    .filter((c) => c.length >= 2);

  const tokens = new Set();
  for (const c of clauses) {
    for (const tok of c.split(/\s+/)) {
      const clean = tok.replace(
        /[^a-zàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/g,
        ''
      );
      if (clean.length >= 2 && !VI_STOP.has(clean)) tokens.add(clean);
    }
  }
  return { raw, core, clauses: new Set(clauses), tokens };
}

function isSameSense(featA, featB) {
  if (!featA.core || !featB.core) return true;
  if (featA.core === featB.core) return true;

  // 1. Exact shared synonym clause
  for (const c of featA.clauses) {
    if (featB.clauses.has(c)) return true;
  }

  // 2. Clause containment or leading-verb match (e.g., "chiếm" vs "chiếm tỷ lệ", "đón" vs "đón ai bằng xe")
  for (const ca of featA.clauses) {
    for (const cb of featB.clauses) {
      if (ca.length >= 6 && cb.length >= 6 && (ca.includes(cb) || cb.includes(ca))) {
        return true;
      }
      if (ca.length >= 3 && cb.startsWith(`${ca} `)) return true;
      if (cb.length >= 3 && ca.startsWith(`${cb} `)) return true;
    }
  }

  // 3. Content-word overlap
  if (featA.tokens.size > 0 && featB.tokens.size > 0) {
    let overlap = 0;
    for (const t of featA.tokens) {
      if (featB.tokens.has(t)) overlap++;
    }
    const minSize = Math.min(featA.tokens.size, featB.tokens.size);
    const unionSize = featA.tokens.size + featB.tokens.size - overlap;
    if (overlap >= 2 && overlap / minSize >= 0.5) return true;
    if (overlap >= 1 && minSize <= 2 && overlap / unionSize >= 0.4) return true;
  }

  return false;
}

// Compare against cluster seed (first representative item) to avoid multi-meaning bridge chaining
function clusterItemsBySense(rawItems) {
  const clusters = [];
  for (const entry of rawItems) {
    const feat = extractMeaningFeatures(entry.item.meaning_vi);
    let target = null;
    for (const cl of clusters) {
      if (isSameSense(cl.seedFeat, feat)) {
        target = cl;
        break;
      }
    }
    if (target) {
      target.entries.push(entry);
    } else {
      clusters.push({ seedFeat: feat, entries: [entry] });
    }
  }
  clusters.sort((a, b) => b.entries.length - a.entries.length);
  return clusters;
}

function uniqueMerge(arrA = [], arrB = []) {
  const seen = new Set();
  const result = [];
  const toList = (val) =>
    Array.isArray(val)
      ? val
      : typeof val === 'string' && val.trim()
        ? val.split(/[,;]+(?![^()]*\))/).map((s) => s.trim()).filter(Boolean)
        : [];
  for (const item of [...toList(arrA), ...toList(arrB)]) {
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

  // Group raw occurrences by word/phrase first, then split by POS + distinct Vietnamese meaning
  const rawVocabByWord = new Map();
  const rawPvByPhrase = new Map();
  const paraphrases = [];
  const passages = [];

  for (const p of rawPassages) {
    const pVocab = Array.isArray(p.vocab) ? p.vocab : [];
    const pPhrasalVerbs = Array.isArray(p.phrasal_verbs) ? p.phrasal_verbs : [];
    const pParaphrases = Array.isArray(p.paraphrases) ? p.paraphrases : [];

    for (const item of pVocab) {
      const word = (item.word || '').trim();
      if (!word) continue;
      const baseKey = canonicalWordKey(word);
      if (!rawVocabByWord.has(baseKey)) rawVocabByWord.set(baseKey, []);
      rawVocabByWord.get(baseKey).push({
        passage_id: p.id,
        item,
        normPos: normalizePos(item.pos),
        pPos: primaryPos(item.pos),
      });
    }

    for (const item of pPhrasalVerbs) {
      const phrase = (item.phrase || '').trim();
      if (!phrase) continue;
      const baseKey = phrase.toLowerCase();
      if (!rawPvByPhrase.has(baseKey)) rawPvByPhrase.set(baseKey, []);
      rawPvByPhrase.get(baseKey).push({
        passage_id: p.id,
        item,
      });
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
      has_audio: Boolean(p.audio),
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
    const cmp = (a.word || a.phrase || '').localeCompare(b.word || b.phrase || '', 'en', {
      sensitivity: 'base',
    });
    if (cmp !== 0) return cmp;
    return (b.occurrences ? b.occurrences.length : 0) - (a.occurrences ? a.occurrences.length : 0);
  };

  // Build sense-separated vocab cards: split by primary POS first, then cluster by Vietnamese meaning
  const vocab = [];
  for (const [baseKey, allForWord] of rawVocabByWord.entries()) {
    const byPos = new Map();
    for (const rec of allForWord) {
      const pk = rec.pPos || '';
      if (!byPos.has(pk)) byPos.set(pk, []);
      byPos.get(pk).push(rec);
    }

    const wordCards = [];
    for (const posRecs of byPos.values()) {
      const clusters = clusterItemsBySense(posRecs);
      for (const cl of clusters) {
        const first = cl.entries[0];
        let bestCefr = (first.item.cefr || 'B2').toUpperCase();
        let ipa = first.item.ipa || '';
        let topics = [];
        let wordFamily = [];
        const occurrences = [];

        for (const rec of cl.entries) {
          topics = uniqueMerge(topics, rec.item.topics);
          wordFamily = uniqueMerge(wordFamily, rec.item.word_family);
          if (!ipa && rec.item.ipa) ipa = rec.item.ipa;
          const c = (rec.item.cefr || 'B2').toUpperCase();
          if (cefrRank(c) < cefrRank(bestCefr)) bestCefr = c;
          occurrences.push({
            passage_id: rec.passage_id,
            found_in: rec.item.found_in || 'passage',
            context: rec.item.context || '',
          });
        }

        wordCards.push({
          key: baseKey,
          type: 'vocab',
          word: (first.item.word || '').trim(),
          ipa,
          pos: first.pPos || first.normPos,
          cefr: bestCefr,
          topics,
          meaning_vi: (first.item.meaning_vi || '').trim(),
          word_family: wordFamily,
          occurrences,
        });
      }
    }

    // Most frequent sense keeps classic `baseKey` (preserves user progress); secondary senses get `baseKey#2`, `#3`...
    wordCards.sort((a, b) => b.occurrences.length - a.occurrences.length);
    wordCards.forEach((card, idx) => {
      if (idx > 0) card.key = `${baseKey}#${idx + 1}`;
      vocab.push(card);
    });
  }
  vocab.sort(sortByCefrThenAlpha);

  // Build sense-separated phrasal verb cards: cluster by Vietnamese meaning
  const phrasal_verbs = [];
  for (const [baseKey, allForPhrase] of rawPvByPhrase.entries()) {
    const clusters = clusterItemsBySense(allForPhrase);
    const pvCards = clusters.map((cl) => {
      const first = cl.entries[0];
      let bestCefr = (first.item.cefr || 'B1').toUpperCase();
      let topics = [];
      const occurrences = [];

      for (const rec of cl.entries) {
        topics = uniqueMerge(topics, rec.item.topics);
        const c = (rec.item.cefr || 'B1').toUpperCase();
        if (cefrRank(c) < cefrRank(bestCefr)) bestCefr = c;
        occurrences.push({
          passage_id: rec.passage_id,
          found_in: rec.item.found_in || 'passage',
          context: rec.item.context || '',
        });
      }

      return {
        key: baseKey,
        type: 'phrasal_verb',
        phrase: (first.item.phrase || '').trim(),
        cefr: bestCefr,
        topics,
        meaning_vi: (first.item.meaning_vi || '').trim(),
        occurrences,
      };
    });

    pvCards.sort((a, b) => b.occurrences.length - a.occurrences.length);
    pvCards.forEach((card, idx) => {
      if (idx > 0) card.key = `${baseKey}#${idx + 1}`;
      phrasal_verbs.push(card);
    });
  }
  phrasal_verbs.sort(sortByCefrThenAlpha);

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
    const summary = {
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
    if (p.has_audio) summary.has_audio = 1;
    return summary;
  });

  // Compact tuple format (v2): append optional key only when multi-sense (key !== word.toLowerCase())
  const compactVocab = vocab.map((v) => {
    const row = [
      v.word,
      v.ipa,
      v.pos,
      cefrRank(v.cefr),
      encodeTopics(v.topics),
      v.meaning_vi,
      v.word_family,
      encodeOccs(v.occurrences),
    ];
    if (v.key !== v.word.toLowerCase()) row.push(v.key);
    return row;
  });

  const compactPhrasalVerbs = phrasal_verbs.map((pv) => {
    const row = [
      pv.phrase,
      cefrRank(pv.cefr),
      encodeTopics(pv.topics),
      pv.meaning_vi,
      encodeOccs(pv.occurrences),
    ];
    if (pv.key !== pv.phrase.toLowerCase()) row.push(pv.key);
    return row;
  });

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

  // 4. Cross-passage shared vocab check (pre-indexed for O(1) single-word lookup)
  if (db.passages.length > 1) {
    const missedByPassage = new Map();
    const passageIndex = db.passages.map((p) => {
      const txt = (p.passage_text || []).join(' ').toLowerCase();
      const wordSet = new Set(txt.match(/[a-z0-9]+/g) || []);
      return { id: p.id, txt, wordSet };
    });

    for (const v of db.vocab) {
      const existingPids = new Set(v.occurrences.map((o) => o.passage_id));
      const lowerWord = v.word.toLowerCase();
      const isSimpleWord = /^[a-z0-9]+$/.test(lowerWord);

      if (isSimpleWord) {
        const wForms = [
          lowerWord,
          `${lowerWord}s`,
          `${lowerWord}es`,
          `${lowerWord}ed`,
          `${lowerWord}ing`,
          `${lowerWord}d`,
        ];
        for (let i = 0; i < passageIndex.length; i++) {
          const pi = passageIndex[i];
          if (existingPids.has(pi.id) || !pi.txt) continue;
          let found = false;
          for (let f = 0; f < wForms.length; f++) {
            if (pi.wordSet.has(wForms[f])) {
              found = true;
              break;
            }
          }
          if (found) {
            if (!missedByPassage.has(pi.id)) missedByPassage.set(pi.id, []);
            missedByPassage.get(pi.id).push(v.word);
          }
        }
      } else {
        const escaped = lowerWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\b${escaped}(?:s|es|ed|ing|d)?\\b`);
        for (let i = 0; i < passageIndex.length; i++) {
          const pi = passageIndex[i];
          if (existingPids.has(pi.id) || !pi.txt) continue;
          if (regex.test(pi.txt)) {
            if (!missedByPassage.has(pi.id)) missedByPassage.set(pi.id, []);
            missedByPassage.get(pi.id).push(v.word);
          }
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
