const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const OUTPUT_FILE = path.join(DATA_DIR, 'db.json');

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
  const collocationMap = new Map();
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
    const pCollocations = Array.isArray(p.collocations) ? p.collocations : [];
    const pParaphrases = Array.isArray(p.paraphrases) ? p.paraphrases : [];

    // Process vocab
    for (const item of pVocab) {
      const word = (item.word || '').trim();
      const pos = (item.pos || '').trim();
      if (!word) continue;

      const key = `${word.toLowerCase()}_${pos.toLowerCase()}`;
      const occurrence = {
        ...passageMeta,
        found_in: item.found_in || 'passage',
        context: item.context || '',
      };

      if (!vocabMap.has(key)) {
        vocabMap.set(key, {
          key,
          type: 'vocab',
          word,
          ipa: item.ipa || '',
          pos,
          cefr: (item.cefr || 'B2').toUpperCase(),
          topics: uniqueMerge([], item.topics),
          meaning_vi: item.meaning_vi || '',
          word_family: uniqueMerge([], item.word_family),
          occurrences: [occurrence],
        });
      } else {
        const existing = vocabMap.get(key);
        existing.topics = uniqueMerge(existing.topics, item.topics);
        existing.word_family = uniqueMerge(existing.word_family, item.word_family);
        if (!existing.ipa && item.ipa) existing.ipa = item.ipa;
        if (!existing.meaning_vi && item.meaning_vi) existing.meaning_vi = item.meaning_vi;
        existing.occurrences.push(occurrence);
      }
    }

    // Process collocations
    for (const item of pCollocations) {
      const phrase = (item.phrase || '').trim();
      if (!phrase) continue;

      const key = phrase.toLowerCase();
      const occurrence = {
        ...passageMeta,
        found_in: item.found_in || 'passage',
        context: item.context || '',
      };

      if (!collocationMap.has(key)) {
        collocationMap.set(key, {
          key,
          type: 'collocation',
          phrase,
          cefr: (item.cefr || 'B2').toUpperCase(),
          topics: uniqueMerge([], item.topics),
          meaning_vi: item.meaning_vi || '',
          occurrences: [occurrence],
        });
      } else {
        const existing = collocationMap.get(key);
        existing.topics = uniqueMerge(existing.topics, item.topics);
        if (!existing.meaning_vi && item.meaning_vi) existing.meaning_vi = item.meaning_vi;
        existing.occurrences.push(occurrence);
      }
    }

    // Process paraphrases
    pParaphrases.forEach((item, idx) => {
      paraphrases.push({
        id: `${p.id}_para_${idx + 1}`,
        ...passageMeta,
        question_num: item.question_num || '',
        in_question: item.in_question || '',
        in_passage: item.in_passage || '',
        topics: uniqueMerge([], item.topics),
      });
    });

    // Store passage summary + full data
    passages.push({
      id: p.id,
      book: p.book,
      test: p.test,
      skill: p.skill,
      part: p.part,
      title: p.title,
      topics: uniqueMerge([], p.topics),
      source_url: p.source_url || '',
      passage_text: Array.isArray(p.passage_text)
        ? p.passage_text
        : typeof p.passage_text === 'string' && p.passage_text.trim()
          ? p.passage_text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
          : [],
      glossary: Array.isArray(p.glossary) ? p.glossary : [],
      questions: Array.isArray(p.questions) ? p.questions : [],
      counts: {
        vocab: pVocab.length,
        collocations: pCollocations.length,
        paraphrases: pParaphrases.length,
      },
      vocab: pVocab,
      collocations: pCollocations,
      paraphrases: pParaphrases,
    });
  }

  const vocab = Array.from(vocabMap.values()).sort((a, b) =>
    a.word.localeCompare(b.word, 'en', { sensitivity: 'base' })
  );
  const collocations = Array.from(collocationMap.values()).sort((a, b) =>
    a.phrase.localeCompare(b.phrase, 'en', { sensitivity: 'base' })
  );

  const db = {
    generated_at: new Date().toISOString(),
    stats: {
      total_passages: passages.length,
      total_vocab: vocab.length,
      total_collocations: collocations.length,
      total_paraphrases: paraphrases.length,
    },
    vocab,
    collocations,
    paraphrases,
    passages,
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(db, null, 2), 'utf8');

  console.log('✓ Build thành công: data/db.json');
  console.log(
    `  - Passages: ${db.stats.total_passages} | Vocab (unique): ${db.stats.total_vocab} | Collocations (unique): ${db.stats.total_collocations} | Paraphrases: ${db.stats.total_paraphrases}`
  );
}

buildDatabase();
