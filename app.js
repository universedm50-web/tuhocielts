(() => {
  'use strict';

  const FIXED_TOPICS = [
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

  const STORAGE_KEY = 'ielts_cambridge_kb_progress_v1';
  const TOTAL_CAMBRIDGE_BOOKS = 21;
  const PARTS_PER_BOOK = 28; // 4 tests * (3 Reading + 4 Listening)
  const CEFR_RANK = { B1: 1, B2: 2, C1: 3, C2: 4 };

  function compareByCefrThenAlpha(a, b) {
    const rankA = CEFR_RANK[String(a.cefr || 'B2').toUpperCase()] || 99;
    const rankB = CEFR_RANK[String(b.cefr || 'B2').toUpperCase()] || 99;
    if (rankA !== rankB) return rankA - rankB;
    const nameA = a.word || a.phrase || '';
    const nameB = b.word || b.phrase || '';
    return nameA.localeCompare(nameB, 'en', { sensitivity: 'base' });
  }

  const state = {
    db: null,
    allEntries: [], // merged vocab + phrasal verbs for Screen 1
    entriesByKey: new Map(), // O(1) lookup by `${type}|${key}`
    passageEntryKeyMap: new Map(), // O(1) lookup `${type}|${passage_id}|${termLower}` -> sense key
    topicCounts: new Map(), // precomputed once at startup
    passagesById: new Map(),
    passagePromises: new Map(), // lazy-load cache for full passage JSON
    paraphrasesLoaded: false,
    paraphrasesPromise: null,
    searchIndexed: false,
    dirtyScreens: { topics: true, paraphrases: true, cambridge: true },
    vocabRender: { items: [], rendered: 0, observer: null },
    paraRender: { items: [], rendered: 0, observer: null },
    lastReaderKey: '',
    progress: {
      masteredVocab: new Set(),
      masteredCollocations: new Set(),
      masteredPhrasalVerbs: new Set(),
      completedPassages: new Set(),
      flaggedVocab: new Set(),
      flaggedCollocations: new Set(),
      flaggedPhrasalVerbs: new Set(),
      flaggedQuestions: new Set(),
    },
    activeScreen: 'topics', // 'topics' | 'paraphrases' | 'cambridge'
    globalSearch: '',
    // Screen 1 filters
    topicFilter: 'all',
    typeFilter: 'all',
    cefrFilter: 'all',
    camFilter: 'all',
    testFilter: 'all',
    partFilter: 'all',
    statusFilter: 'all',
    freqFilter: 'all',
    // Screen 2 filters
    paraTopicFilter: 'all',
    paraBookFilter: 'all',
    paraQuickSearch: '',
    // Screen 3 navigation
    selectedBook: null,
    selectedTest: 1,
    selectedPassageId: null,
    passageSubTab: 'vocab', // 'vocab' | 'collocations' | 'paraphrases'
    passageCefrFilter: 'all',
    showReaderPane: true,
    studyMode: false,
    highlightReaderVocab: true,
    readerFocusQuery: '',
    showQuestionAnswers: true,
    speechAccent: localStorage.getItem('ielts_kb_accent') || 'en-GB',
    // Listening audio player state
    audio: {
      passageId: null,
      activeSyncIdx: -1,
      loopSentence: false,
      autoScroll: true,
    },
    // Modal state
    modalPassageId: null,
  };

  function debounce(fn, delayMs = 120) {
    let timer = null;
    return function (...args) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn.apply(this, args);
      }, delayMs);
    };
  }

  function normalizeQNumClient(val) {
    const s = String(val ?? '').trim();
    if (!s) return '';
    if (/^\d+(-\d+)?$/.test(s)) return `Q${s}`;
    return s.toUpperCase();
  }

  function ensurePassageLoaded(passageId) {
    const p = state.passagesById.get(passageId);
    if (!p) return Promise.resolve(null);
    if (p._fullLoaded || Array.isArray(p.passage_text)) {
      p._fullLoaded = true;
      return Promise.resolve(p);
    }
    if (state.passagePromises.has(passageId)) {
      return state.passagePromises.get(passageId);
    }
    const url = `./${p.file || `data/cam${p.book}/${p.id}.json`}`;
    const promise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((full) => {
        p.passage_text = Array.isArray(full.passage_text)
          ? full.passage_text
          : typeof full.passage_text === 'string' && full.passage_text.trim()
            ? full.passage_text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
            : [];
        p.glossary = Array.isArray(full.glossary) ? full.glossary : [];
        p.questions = Array.isArray(full.questions)
          ? full.questions.map((grp) => ({
              ...grp,
              items: Array.isArray(grp.items)
                ? grp.items.map((qi) => ({ ...qi, num: normalizeQNumClient(qi.num) }))
                : [],
            }))
          : [];
        p.vocab = Array.isArray(full.vocab) ? full.vocab : [];
        p.phrasal_verbs = Array.isArray(full.phrasal_verbs) ? full.phrasal_verbs : [];
        p.paraphrases = Array.isArray(full.paraphrases)
          ? full.paraphrases.map((item) => ({
              ...item,
              question_num: normalizeQNumClient(item.question_num),
            }))
          : [];
        p.audio = typeof full.audio === 'string' ? full.audio : '';
        p.audio_duration = Number(full.audio_duration) || 0;
        p.audio_sync = Array.isArray(full.audio_sync) ? full.audio_sync : [];
        p._fullLoaded = true;
        return p;
      })
      .catch((err) => {
        state.passagePromises.delete(passageId);
        console.error(`Lỗi tải bài ${passageId}:`, err);
        return p;
      });
    state.passagePromises.set(passageId, promise);
    return promise;
  }

  // =========================================================
  // UTILITIES
  // =========================================================

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
  }

  function ensureSearchIndex() {
    if (state.searchIndexed) return;
    state.searchIndexed = true;
    for (const entry of state.allEntries) {
      const term = entry.word || entry.phrase || '';
      const normTerm = normalizeText(term);
      entry._normTerm = normTerm;
      entry._normTermParts = normTerm.split(/[\s-]+/);
      entry._normMeaning = normalizeText(entry.meaning_vi || '');
      entry._normFamily = Array.isArray(entry.word_family)
        ? entry.word_family.map((wf) => normalizeText(wf))
        : [];
    }
  }

  function scoreEntrySearchMatch(entry, normQuery) {
    if (!normQuery) return 0;

    const t = entry._normTerm;
    if (t === normQuery) return 1;
    if (t.startsWith(normQuery)) return 2;
    const parts = entry._normTermParts;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startsWith(normQuery)) return 3;
    }
    if (t.includes(normQuery)) return 4;
    if (entry._normMeaning.includes(normQuery)) return 5;
    const wf = entry._normFamily;
    for (let i = 0; i < wf.length; i++) {
      if (wf[i].includes(normQuery)) return 6;
    }

    return -1;
  }

  function scoreSearchMatch(term, meaningVi, wordFamily, rawQuery) {
    const q = normalizeText(rawQuery);
    if (!q) return 0;

    const t = normalizeText(term);
    if (t === q) return 1;
    if (t.startsWith(q)) return 2;
    if (t.split(/[\s-]+/).some((part) => part.startsWith(q))) return 3;
    if (t.includes(q)) return 4;

    const m = normalizeText(meaningVi);
    if (m.includes(q)) return 5;

    if (Array.isArray(wordFamily) && wordFamily.some((wf) => normalizeText(wf).includes(q))) {
      return 6;
    }

    return -1;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPartCode(skill, part) {
    const numMatch = String(part || '').match(/\d+/);
    const num = numMatch ? numMatch[0] : '';
    const prefix = String(skill || '').toLowerCase() === 'listening' ? 'L' : 'R';
    return `${prefix}${num}`;
  }

  function formatSourceLabel(occ, questionNum = '') {
    const partCode = formatPartCode(occ.skill, occ.part);
    const base = `Cam ${occ.book} • T${occ.test} • ${partCode}`;
    return questionNum ? `${base} • ${questionNum}` : base;
  }

  function formatFoundInLabel(foundIn) {
    const val = String(foundIn || 'passage').toLowerCase();
    if (val === 'question') return 'Question';
    if (val === 'both') return 'Both';
    return 'Passage';
  }

  const IRREGULAR_VERB_FORMS = {
    be: ['am', 'is', 'are', 'was', 'were', 'been', 'being'],
    become: ['became'],
    begin: ['began', 'begun'],
    bring: ['brought'],
    build: ['built'],
    buy: ['bought'],
    catch: ['caught'],
    come: ['came'],
    cut: ['cutting'],
    do: ['does', 'did', 'done', 'doing'],
    draw: ['drew', 'drawn'],
    drive: ['drove', 'driven', 'driving'],
    eat: ['ate', 'eaten'],
    fall: ['fell', 'fallen'],
    feel: ['felt'],
    find: ['found'],
    get: ['got', 'gotten', 'getting'],
    give: ['gave', 'given', 'giving'],
    go: ['goes', 'went', 'gone', 'going'],
    grow: ['grew', 'grown'],
    have: ['has', 'had', 'having'],
    hold: ['held'],
    keep: ['kept'],
    know: ['knew', 'known'],
    lay: ['laid'],
    lead: ['led'],
    leave: ['left', 'leaving'],
    let: ['letting'],
    lose: ['lost', 'losing'],
    make: ['made', 'making'],
    pay: ['paid'],
    put: ['putting'],
    read: ['reading'],
    ride: ['rode', 'ridden'],
    ring: ['rang', 'rung'],
    rise: ['rose', 'risen'],
    run: ['ran', 'running'],
    say: ['said'],
    see: ['saw', 'seen'],
    sell: ['sold'],
    send: ['sent'],
    set: ['setting'],
    show: ['showed', 'shown'],
    sit: ['sat', 'sitting'],
    speak: ['spoke', 'spoken'],
    spend: ['spent'],
    stand: ['stood'],
    take: ['took', 'taken', 'taking'],
    tell: ['told'],
    think: ['thought'],
    throw: ['threw', 'thrown'],
    understand: ['understood'],
    wake: ['woke', 'woken', 'waking'],
    wear: ['wore', 'worn'],
    win: ['won', 'winning'],
    write: ['wrote', 'written', 'writing'],
  };

  function regexEscape(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Tất cả dạng chia có thể có của động từ gốc (drop -> drops, dropped, dropping...)
  function verbFormsPattern(base) {
    const b = String(base || '').toLowerCase();
    const forms = new Set([b]);
    if (/^[a-z]+$/.test(b)) {
      forms.add(/(s|x|z|ch|sh|o)$/.test(b) ? `${b}es` : /[^aeiou]y$/.test(b) ? `${b.slice(0, -1)}ies` : `${b}s`);
      if (/e$/.test(b)) {
        forms.add(`${b}d`);
        forms.add(`${b.slice(0, -1)}ing`);
      } else if (/[^aeiou]y$/.test(b)) {
        forms.add(`${b.slice(0, -1)}ied`);
        forms.add(`${b}ing`);
      } else {
        forms.add(`${b}ed`);
        forms.add(`${b}ing`);
        if (/[^aeiou][aeiou][^aeiouwxy]$/.test(b)) {
          forms.add(`${b}${b.slice(-1)}ed`);
          forms.add(`${b}${b.slice(-1)}ing`);
        }
      }
    }
    for (const f of IRREGULAR_VERB_FORMS[b] || []) forms.add(f);
    return Array.from(forms)
      .sort((a, c) => c.length - a.length)
      .map(regexEscape)
      .join('|');
  }

  const WORD_TOKEN = "(?:[\\w-]|&#39;|’)+";

  function highlightTermInContext(context, term) {
    const safeContext = escapeHtml(context || '');
    const cleanTerm = String(term || '').trim();
    if (!cleanTerm) return safeContext;

    // 1) Khớp nguyên cụm (kèm biến tố đuôi từ cuối)
    const exact = new RegExp(`(\\b${regexEscape(escapeHtml(cleanTerm))}\\w*)`, 'gi');
    if (exact.test(safeContext)) {
      exact.lastIndex = 0;
      return safeContext.replace(exact, '<mark>$1</mark>');
    }

    // 2) Cụm nhiều từ (phrasal verb / collocation): chia động từ + cho phép chen 0–3 từ
    //    VD "drop off" -> "dropping off", "sort out" -> "sorted it out", "take part in" -> "took part in"
    const words = cleanTerm.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      const first = words[0].replace(/^[(\[]|[)\]]$/g, '');
      const rest = words.slice(1).map((w) => {
        const lw = w.toLowerCase();
        if (lw === "one's" || lw === 'ones') {
          return "(?:my|your|his|her|its|our|their|(?:[\\w-]|&#39;)+(?:&#39;|’)s)";
        }
        if (lw === 'someone' || lw === 'somebody' || lw === 'something' || lw === 'sb' || lw === 'sth') {
          return WORD_TOKEN;
        }
        return regexEscape(escapeHtml(w));
      });
      const firstPattern =
        first.toLowerCase() === 'be'
          ? `(?:${verbFormsPattern('be')})`
          : `(?:${verbFormsPattern(first)})`;
      try {
        const flex = new RegExp(
          `(\\b${firstPattern}(?:\\s+${WORD_TOKEN}){0,3}?\\s+${rest.join('\\s+')}\\b)`,
          'gi'
        );
        if (flex.test(safeContext)) {
          flex.lastIndex = 0;
          return safeContext.replace(flex, '<mark>$1</mark>');
        }
      } catch (_) {
        // ignore regex error
      }
    }

    // 3) Đơn từ bất quy tắc / chia động từ (VD "took" cho "take")
    if (words.length === 1) {
      try {
        const single = new RegExp(`(\\b(?:${verbFormsPattern(cleanTerm)})\\b)`, 'gi');
        if (single.test(safeContext)) {
          single.lastIndex = 0;
          return safeContext.replace(single, '<mark>$1</mark>');
        }
      } catch (_) {
        // ignore
      }
    }

    return safeContext;
  }

  function canonicalVocabKey(word, pos) {
    // Khóa theo từ (lemma) — khớp với build.js, mỗi từ chỉ 1 thẻ bất kể pos
    return String(word || '').toLowerCase().trim();
  }

  // Chuyển khóa cũ "từ_pos" (vd "ability_n.") sang khóa mới "từ"
  function migrateVocabKeys(keys) {
    const out = new Set();
    for (const k of keys || []) {
      const s = String(k || '');
      const i = s.lastIndexOf('_');
      out.add(i > 0 ? s.slice(0, i) : s);
    }
    return out;
  }

  function canonicalCollocKey(phrase) {
    return String(phrase || '').toLowerCase().trim();
  }

  function resolveSenseKey(type, term, passageId) {
    const base = String(term || '').toLowerCase().trim();
    if (!passageId) return base;
    return state.passageEntryKeyMap.get(`${type}|${passageId}|${base}`) || base;
  }

  function isEntryMastered(type, key) {
    if (type === 'collocation') return state.progress.masteredCollocations.has(key);
    if (type === 'phrasal_verb') return state.progress.masteredPhrasalVerbs.has(key);
    return state.progress.masteredVocab.has(key);
  }

  function isEntryFlagged(type, key) {
    if (type === 'collocation') return state.progress.flaggedCollocations.has(key);
    if (type === 'phrasal_verb') return state.progress.flaggedPhrasalVerbs.has(key);
    return state.progress.flaggedVocab.has(key);
  }

  function questionFlagKey(passageId, qNum) {
    return `${passageId}_${String(qNum || '').toUpperCase().trim()}`;
  }

  function isQuestionFlagged(passageId, qNum) {
    return state.progress.flaggedQuestions.has(questionFlagKey(passageId, qNum));
  }

  function showToast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2600);
  }

  // =========================================================
  // SPEECH SYNTHESIS (UK / US PRONUNCIATION)
  // =========================================================

  const SPEAKER_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

  function renderSpeakButton(text, label = 'Nghe phát âm') {
    return `<button type="button" class="speak-btn" data-speak="${escapeHtml(text)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${SPEAKER_SVG}</button>`;
  }

  let cachedVoices = [];
  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    cachedVoices = window.speechSynthesis.getVoices() || [];
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function pickEnglishVoice(accent) {
    if (!cachedVoices.length) loadVoices();
    const target = accent.toLowerCase();
    const matching = cachedVoices.filter((v) =>
      String(v.lang || '').toLowerCase().replace('_', '-').startsWith(target)
    );
    const pool = matching.length
      ? matching
      : cachedVoices.filter((v) => String(v.lang || '').toLowerCase().startsWith('en'));

    if (!pool.length) return null;
    // Prefer high-quality Google or Microsoft Natural/Online voices
    return (
      pool.find((v) => /natural|online|google/i.test(v.name)) ||
      pool.find((v) => /libby|sonia|ryan|aria|guy|jenny|daniel|samantha/i.test(v.name)) ||
      pool[0]
    );
  }

  function speakText(text, btnEl = null) {
    if (!('speechSynthesis' in window)) {
      showToast('Trình duyệt của bạn không hỗ trợ phát âm tự động.');
      return;
    }
    const clean = String(text || '').trim();
    if (!clean) return;

    window.speechSynthesis.cancel();
    document.querySelectorAll('.speak-btn.is-speaking').forEach((b) => b.classList.remove('is-speaking'));

    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = state.speechAccent;
    utter.rate = 0.94;
    const voice = pickEnglishVoice(state.speechAccent);
    if (voice) utter.voice = voice;

    if (btnEl) {
      btnEl.classList.add('is-speaking');
      utter.onend = () => btnEl.classList.remove('is-speaking');
      utter.onerror = () => btnEl.classList.remove('is-speaking');
    }

    window.speechSynthesis.speak(utter);
  }

  function syncAccentUI() {
    document.querySelectorAll('#accent-toggle .accent-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.accent === state.speechAccent);
    });
  }

  // =========================================================
  // PERSISTENCE (localStorage + Export/Import)
  // =========================================================

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.masteredVocab)) {
        state.progress.masteredVocab = migrateVocabKeys(parsed.masteredVocab);
      }
      if (Array.isArray(parsed.masteredCollocations)) {
        state.progress.masteredCollocations = new Set(parsed.masteredCollocations);
      }
      if (Array.isArray(parsed.masteredPhrasalVerbs)) {
        state.progress.masteredPhrasalVerbs = new Set(parsed.masteredPhrasalVerbs);
      }
      if (Array.isArray(parsed.completedPassages)) {
        state.progress.completedPassages = new Set(parsed.completedPassages);
      }
      if (Array.isArray(parsed.flaggedVocab)) {
        state.progress.flaggedVocab = migrateVocabKeys(parsed.flaggedVocab);
      }
      if (Array.isArray(parsed.flaggedCollocations)) {
        state.progress.flaggedCollocations = new Set(parsed.flaggedCollocations);
      }
      if (Array.isArray(parsed.flaggedPhrasalVerbs)) {
        state.progress.flaggedPhrasalVerbs = new Set(parsed.flaggedPhrasalVerbs);
      }
      if (Array.isArray(parsed.flaggedQuestions)) {
        state.progress.flaggedQuestions = new Set(parsed.flaggedQuestions);
      }
    } catch (err) {
      console.warn('Không thể đọc tiến độ từ localStorage:', err);
    }
  }

  function saveProgress() {
    const payload = {
      version: 1,
      updated_at: new Date().toISOString(),
      masteredVocab: Array.from(state.progress.masteredVocab),
      masteredCollocations: Array.from(state.progress.masteredCollocations),
      masteredPhrasalVerbs: Array.from(state.progress.masteredPhrasalVerbs),
      completedPassages: Array.from(state.progress.completedPassages),
      flaggedVocab: Array.from(state.progress.flaggedVocab),
      flaggedCollocations: Array.from(state.progress.flaggedCollocations),
      flaggedPhrasalVerbs: Array.from(state.progress.flaggedPhrasalVerbs),
      flaggedQuestions: Array.from(state.progress.flaggedQuestions),
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('Không thể lưu tiến độ vào localStorage:', err);
    }
  }

  function exportProgress() {
    const payload = {
      version: 1,
      exported_at: new Date().toISOString(),
      masteredVocab: Array.from(state.progress.masteredVocab),
      masteredCollocations: Array.from(state.progress.masteredCollocations),
      masteredPhrasalVerbs: Array.from(state.progress.masteredPhrasalVerbs),
      completedPassages: Array.from(state.progress.completedPassages),
      flaggedVocab: Array.from(state.progress.flaggedVocab),
      flaggedCollocations: Array.from(state.progress.flaggedCollocations),
      flaggedPhrasalVerbs: Array.from(state.progress.flaggedPhrasalVerbs),
      flaggedQuestions: Array.from(state.progress.flaggedQuestions),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `ielts-kb-progress-${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Đã xuất file tiến độ JSON thành công.');
  }

  function importProgressFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (
          !Array.isArray(parsed.masteredVocab) &&
          !Array.isArray(parsed.masteredCollocations) &&
          !Array.isArray(parsed.completedPassages)
        ) {
          throw new Error('Định dạng JSON không hợp lệ.');
        }
        state.progress.masteredVocab = migrateVocabKeys(parsed.masteredVocab || []);
        state.progress.masteredCollocations = new Set(parsed.masteredCollocations || []);
        state.progress.masteredPhrasalVerbs = new Set(parsed.masteredPhrasalVerbs || []);
        state.progress.completedPassages = new Set(parsed.completedPassages || []);
        state.progress.flaggedVocab = migrateVocabKeys(parsed.flaggedVocab || []);
        state.progress.flaggedCollocations = new Set(parsed.flaggedCollocations || []);
        state.progress.flaggedPhrasalVerbs = new Set(parsed.flaggedPhrasalVerbs || []);
        state.progress.flaggedQuestions = new Set(parsed.flaggedQuestions || []);
        saveProgress();
        renderAll();
        showToast('Đã nhập tiến độ học thành công!');
      } catch (err) {
        showToast(`Lỗi nhập file: ${err.message}`);
      }
    };
    reader.readAsText(file);
  }

  function syncEntryCardButtonsInPlace(type, key) {
    const mastered = isEntryMastered(type, key);
    const flagged = isEntryFlagged(type, key);
    const escType = CSS.escape(type);
    const escKey = CSS.escape(key);

    document
      .querySelectorAll(`[data-toggle-master="1"][data-entry-type="${escType}"][data-entry-key="${escKey}"]`)
      .forEach((btn) => {
        btn.classList.toggle('active', mastered);
        btn.setAttribute('aria-pressed', String(mastered));
        const span = btn.querySelector('span');
        if (span) span.textContent = mastered ? '✓ Đã thuộc' : '○ Đã thuộc';
        else btn.textContent = mastered ? '✓ Đã thuộc' : '○ Đã thuộc';
        const card = btn.closest('.entry-card');
        if (card) card.classList.toggle('is-mastered', mastered);
      });

    document
      .querySelectorAll(`[data-toggle-flag="1"][data-entry-type="${escType}"][data-entry-key="${escKey}"]`)
      .forEach((btn) => {
        btn.classList.toggle('active', flagged);
        btn.setAttribute('aria-pressed', String(flagged));
        btn.textContent = flagged ? '★ Lưu ý' : '☆ Lưu ý';
        const card = btn.closest('.entry-card');
        if (card) card.classList.toggle('is-flagged', flagged);
      });
  }

  function toggleMastered(type, key) {
    const set =
      type === 'collocation'
        ? state.progress.masteredCollocations
        : type === 'phrasal_verb'
          ? state.progress.masteredPhrasalVerbs
          : state.progress.masteredVocab;
    if (set.has(key)) {
      set.delete(key);
    } else {
      set.add(key);
    }
    saveProgress();
    updateHeaderStats();

    if (state.activeScreen === 'topics' && state.statusFilter !== 'all') {
      renderVocabGrid();
    } else {
      syncEntryCardButtonsInPlace(type, key);
      if (state.activeScreen !== 'topics') state.dirtyScreens.topics = true;
    }
  }

  function toggleFlagged(type, key) {
    const set =
      type === 'collocation'
        ? state.progress.flaggedCollocations
        : type === 'phrasal_verb'
          ? state.progress.flaggedPhrasalVerbs
          : state.progress.flaggedVocab;
    if (set.has(key)) {
      set.delete(key);
    } else {
      set.add(key);
    }
    saveProgress();

    if (state.activeScreen === 'topics' && state.statusFilter === 'flagged') {
      renderVocabGrid();
    } else {
      syncEntryCardButtonsInPlace(type, key);
      if (state.activeScreen !== 'topics') state.dirtyScreens.topics = true;
    }
  }

  function toggleQuestionFlagged(passageId, qNum) {
    const key = questionFlagKey(passageId, qNum);
    if (state.progress.flaggedQuestions.has(key)) {
      state.progress.flaggedQuestions.delete(key);
    } else {
      state.progress.flaggedQuestions.add(key);
    }
    saveProgress();
    const flagged = state.progress.flaggedQuestions.has(key);
    const escPid = CSS.escape(passageId);
    const escQ = CSS.escape(qNum);
    document
      .querySelectorAll(`[data-toggle-q-flag="1"][data-passage-id="${escPid}"][data-q-num="${escQ}"]`)
      .forEach((btn) => {
        btn.classList.toggle('active', flagged);
        btn.setAttribute('aria-pressed', String(flagged));
        btn.textContent = flagged ? '★ Lưu ý' : '☆ Lưu ý';
        const qItem = btn.closest('.q-item');
        if (qItem) qItem.classList.toggle('is-flagged', flagged);
      });
  }

  function togglePassageDone(passageId) {
    if (state.progress.completedPassages.has(passageId)) {
      state.progress.completedPassages.delete(passageId);
    } else {
      state.progress.completedPassages.add(passageId);
    }
    saveProgress();
    updateHeaderStats();
    renderCambridgeScreen();
  }

  // =========================================================
  // HEADER STATS & NAVIGATION
  // =========================================================

  function updateHeaderStats() {
    if (!state.db) return;
    const totalItems = state.allEntries.length;
    let masteredItems = 0;
    for (const entry of state.allEntries) {
      if (isEntryMastered(entry.type, entry.key)) masteredItems++;
    }

    const totalPassages = state.db.passages.length;
    let completedPassages = 0;
    for (const p of state.db.passages) {
      if (state.progress.completedPassages.has(p.id)) completedPassages++;
    }

    document.getElementById('stat-vocab-progress').textContent = `${masteredItems} / ${totalItems}`;
    document.getElementById('stat-passage-progress').textContent = `${completedPassages} / ${totalPassages}`;
    document.getElementById('nav-count-topics').textContent = String(totalItems);
    const totalParas =
      state.db.stats && typeof state.db.stats.total_paraphrases === 'number'
        ? state.db.stats.total_paraphrases
        : (state.db.paraphrases || []).length;
    document.getElementById('nav-count-paraphrases').textContent = String(totalParas);
    document.getElementById('nav-count-passages').textContent = String(totalPassages);
  }

  function switchScreen(screenName, forceRender = false) {
    state.activeScreen = screenName;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.screen === screenName);
    });
    document.querySelectorAll('.screen').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `screen-${screenName}`);
    });

    // Filter button in nav bar only belongs to "Kho Chủ đề"; close the panel when leaving
    const filterFab = document.getElementById('filter-fab');
    if (filterFab) {
      filterFab.classList.toggle('hidden', screenName !== 'topics');
      if (screenName !== 'topics') {
        document.getElementById('filter-panel').classList.add('hidden');
        document.getElementById('filter-backdrop').classList.add('hidden');
        filterFab.classList.remove('is-open');
        filterFab.setAttribute('aria-expanded', 'false');
      }
    }

    if (!forceRender && !state.dirtyScreens[screenName]) {
      return;
    }

    state.dirtyScreens[screenName] = false;
    if (screenName === 'topics') {
      renderTopicsSidebar();
      renderVocabGrid();
    } else if (screenName === 'paraphrases') {
      renderParaphrasesScreen();
    } else if (screenName === 'cambridge') {
      renderCambridgeScreen();
    }
  }

  function jumpToPassage(passageId, subTab = 'vocab') {
    const passage = state.passagesById.get(passageId);
    if (!passage) return;
    state.selectedBook = passage.book;
    state.selectedTest = passage.test;
    state.selectedPassageId = passage.id;
    state.passageSubTab = subTab;
    state.passageCefrFilter = 'all';
    state.readerFocusQuery = '';
    state.dirtyScreens.cambridge = true;
    switchScreen('cambridge', true);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // =========================================================
  // SCREEN 1: KHO CHỦ ĐỀ
  // =========================================================

  function updateFilterBadgesAndReset() {
    const resetBtn = document.getElementById('btn-reset-topic-filters');
    const activeCount = [
      state.topicFilter,
      state.typeFilter,
      state.cefrFilter,
      state.camFilter,
      state.testFilter,
      state.partFilter,
      state.statusFilter,
      state.freqFilter,
    ].filter((v) => v !== 'all').length;

    if (resetBtn) resetBtn.classList.toggle('hidden', activeCount === 0);

    const fabBadge = document.getElementById('filter-fab-badge');
    if (fabBadge) {
      fabBadge.textContent = String(activeCount);
      fabBadge.classList.toggle('hidden', activeCount === 0);
      document.getElementById('filter-fab').classList.toggle('has-filters', activeCount > 0);
    }
  }

  function renderTopicsSidebar() {
    const listEl = document.getElementById('topic-list');
    updateFilterBadgesAndReset();

    const counts = state.topicCounts;

    const itemsHtml = [
      `<li>
        <button type="button" class="topic-item-btn ${state.topicFilter === 'all' ? 'active' : ''}" data-topic="all">
          <span>Tất cả chủ đề</span>
          <span class="topic-count">${state.allEntries.length}</span>
        </button>
      </li>`,
    ];

    for (const topic of FIXED_TOPICS) {
      const count = counts.get(topic) || 0;
      const isActive = state.topicFilter === topic;
      itemsHtml.push(`
        <li>
          <button type="button" class="topic-item-btn ${isActive ? 'active' : ''} ${count === 0 ? 'is-empty' : ''}" data-topic="${escapeHtml(topic)}">
            <span>${escapeHtml(topic)}</span>
            <span class="topic-count">${count}</span>
          </button>
        </li>
      `);
    }

    listEl.innerHTML = itemsHtml.join('');
  }

  function getFilteredEntries(options = {}) {
    const ignoreFreq = Boolean(options.ignoreFreq);
    const rawQ = state.globalSearch.trim();
    const normQ = rawQ ? normalizeText(rawQ) : '';
    if (normQ) ensureSearchIndex();

    const hasPassageFilter =
      state.camFilter !== 'all' || state.testFilter !== 'all' || state.partFilter !== 'all';
    const minFreq =
      !ignoreFreq && state.freqFilter.startsWith('gte') ? Number(state.freqFilter.slice(3)) : 0;

    const matched = [];
    const scored = normQ ? [] : null;

    for (let i = 0; i < state.allEntries.length; i++) {
      const entry = state.allEntries[i];
      if (state.topicFilter !== 'all' && !(entry.topics || []).includes(state.topicFilter)) {
        continue;
      }
      if (state.typeFilter !== 'all' && entry.type !== state.typeFilter) {
        continue;
      }
      if (state.cefrFilter !== 'all' && entry.cefr !== state.cefrFilter) {
        continue;
      }
      if (hasPassageFilter) {
        const occs = entry.occurrences || [];
        let hasMatch = false;
        for (let j = 0; j < occs.length; j++) {
          const occ = occs[j];
          if (state.camFilter !== 'all' && String(occ.book) !== String(state.camFilter)) {
            continue;
          }
          if (state.testFilter !== 'all' && String(occ.test) !== String(state.testFilter)) {
            continue;
          }
          if (state.partFilter !== 'all') {
            const occPartKey = `${String(occ.skill || '').toLowerCase()}|${String(occ.part || '').toLowerCase()}`;
            if (occPartKey !== state.partFilter) continue;
          }
          hasMatch = true;
          break;
        }
        if (!hasMatch) continue;
      }
      if (state.statusFilter !== 'all') {
        const mastered = isEntryMastered(entry.type, entry.key);
        const flagged = isEntryFlagged(entry.type, entry.key);
        if (state.statusFilter === 'mastered' && !mastered) continue;
        if (state.statusFilter === 'unmastered' && mastered) continue;
        if (state.statusFilter === 'flagged' && !flagged) continue;
      }
      if (!ignoreFreq && state.freqFilter !== 'all') {
        const occCount = (entry.occurrences || []).length;
        if (state.freqFilter === 'eq1' && occCount !== 1) continue;
        if (minFreq > 0 && occCount < minFreq) continue;
      }
      if (normQ) {
        const score = scoreEntrySearchMatch(entry, normQ);
        if (score === -1) continue;
        scored.push({ entry, score, idx: i });
      } else {
        matched.push(entry);
      }
    }

    if (normQ) {
      // state.allEntries is already sorted by CEFR then alpha, so tie-breaking by `idx` is O(1)!
      scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.idx - b.idx));
      return scored.map((s) => s.entry);
    }

    return matched;
  }

  const VOCAB_CHUNK_SIZE = 48;

  function renderEntryCardHtml(entry) {
    const mastered = isEntryMastered(entry.type, entry.key);
    const flagged = isEntryFlagged(entry.type, entry.key);
    const displayTitle =
      entry.type === 'collocation' || entry.type === 'phrasal_verb' ? entry.phrase : entry.word;
    const cefr = escapeHtml(entry.cefr || 'B2');

    const wordFamilyHtml =
      entry.type === 'vocab' && entry.word_family && entry.word_family.length > 0
        ? `<div class="word-family-row">
            <span>Family:</span>
            ${entry.word_family.map((wf) => `<span class="wf-chip">${escapeHtml(wf)}</span>`).join('')}
          </div>`
        : '';

    const topicsHtml = (entry.topics || [])
      .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
      .join('');

    const sourcesHtml = (entry.occurrences || [])
      .map(
        (occ, idx) => `
        <button
          type="button"
          class="source-tag"
          data-entry-type="${escapeHtml(entry.type)}"
          data-entry-key="${escapeHtml(entry.key)}"
          data-occ-index="${idx}"
          title="Xem câu ngữ cảnh trong ${escapeHtml(occ.title)}"
        >
          ${escapeHtml(formatSourceLabel(occ))}
        </button>`
      )
      .join('');

    return `
      <article class="entry-card ${mastered ? 'is-mastered' : ''} ${flagged ? 'is-flagged' : ''}">
        <div class="entry-top">
          <div class="entry-head-left">
            <div class="entry-title-row">
              ${renderSpeakButton(displayTitle, `Nghe phát âm "${displayTitle}"`)}
              <span class="entry-word">${escapeHtml(displayTitle)}</span>
              ${
                entry.type === 'vocab' && entry.pos
                  ? `<span class="entry-pos">(${escapeHtml(entry.pos)})</span>`
                  : ''
              }
              ${
                entry.type === 'collocation'
                  ? `<span class="entry-type-pill">Collocation</span>`
                  : entry.type === 'phrasal_verb'
                    ? `<span class="entry-type-pill entry-type-pill-pv">Phrasal Verb</span>`
                    : ''
              }
              ${
                (entry.occurrences || []).length >= 2
                  ? `<span class="freq-badge" title="Xuất hiện ở ${(entry.occurrences || []).length} bài khác nhau">×${(entry.occurrences || []).length} bài</span>`
                  : ''
              }
            </div>
            ${entry.ipa ? `<div class="entry-ipa">${escapeHtml(entry.ipa)}</div>` : ''}
          </div>

          <div class="entry-head-right">
            <span class="cefr-badge cefr-${cefr}">${cefr}</span>
            <button
              type="button"
              class="flag-btn ${flagged ? 'active' : ''}"
              data-toggle-flag="1"
              data-entry-type="${escapeHtml(entry.type)}"
              data-entry-key="${escapeHtml(entry.key)}"
              aria-pressed="${flagged}"
              title="Đánh dấu lưu ý"
            >
              ${flagged ? '★ Lưu ý' : '☆ Lưu ý'}
            </button>
            <button
              type="button"
              class="master-btn ${mastered ? 'active' : ''}"
              data-toggle-master="1"
              data-entry-type="${escapeHtml(entry.type)}"
              data-entry-key="${escapeHtml(entry.key)}"
              aria-pressed="${mastered}"
            >
              <span>${mastered ? '✓ Đã thuộc' : '○ Đã thuộc'}</span>
            </button>
          </div>
        </div>

        <div class="entry-meaning">${escapeHtml(entry.meaning_vi)}</div>
        ${wordFamilyHtml}
        <div class="topic-chips-row">${topicsHtml}</div>
        <div class="entry-sources">${sourcesHtml}</div>
      </article>
    `;
  }

  function appendNextVocabChunk() {
    const gridEl = document.getElementById('vocab-grid');
    const vr = state.vocabRender;
    if (!gridEl || vr.rendered >= vr.items.length) return;

    const oldSentinel = document.getElementById('vocab-load-sentinel');
    if (oldSentinel) oldSentinel.remove();

    const slice = vr.items.slice(vr.rendered, vr.rendered + VOCAB_CHUNK_SIZE);
    vr.rendered += slice.length;
    gridEl.insertAdjacentHTML('beforeend', slice.map(renderEntryCardHtml).join(''));

    if (vr.rendered < vr.items.length) {
      const sentinel = document.createElement('div');
      sentinel.id = 'vocab-load-sentinel';
      sentinel.className = 'chunk-load-sentinel';
      sentinel.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="btn-load-more-vocab">Tải thêm (${vr.rendered} / ${vr.items.length})</button>`;
      gridEl.appendChild(sentinel);
      sentinel.querySelector('#btn-load-more-vocab').addEventListener('click', appendNextVocabChunk);
      if (vr.observer) vr.observer.observe(sentinel);
    }
  }

  function renderVocabGrid() {
    const gridEl = document.getElementById('vocab-grid');
    const emptyEl = document.getElementById('vocab-empty');
    const summaryEl = document.getElementById('topics-result-summary');

    if (state.vocabRender.observer) {
      state.vocabRender.observer.disconnect();
    }

    const baseEntries = getFilteredEntries({ ignoreFreq: true });
    populateFrequencyFilter(baseEntries);

    let filtered = baseEntries;
    if (state.freqFilter !== 'all') {
      const minFreq = state.freqFilter.startsWith('gte') ? Number(state.freqFilter.slice(3)) : 0;
      filtered = baseEntries.filter((entry) => {
        const occCount = (entry.occurrences || []).length;
        if (state.freqFilter === 'eq1') return occCount === 1;
        if (minFreq > 0) return occCount >= minFreq;
        return true;
      });
    }
    let pvCount = 0;
    for (let i = 0; i < filtered.length; i++) {
      if (filtered[i].type === 'phrasal_verb') pvCount++;
    }
    const vocabCount = filtered.length - pvCount;
    const fmt = (n) => n.toLocaleString('vi-VN');
    summaryEl.innerHTML = `Kết quả lọc: <strong>${fmt(filtered.length)}</strong> / ${fmt(state.allEntries.length)} mục <span class="results-breakdown">(${fmt(vocabCount)} từ vựng • ${fmt(pvCount)} phrasal verbs)</span>`;
    const panelCountEl = document.getElementById('filter-panel-count');
    if (panelCountEl) {
      panelCountEl.innerHTML = `<strong>${fmt(filtered.length)}</strong> kết quả <span class="results-breakdown">(${fmt(vocabCount)} từ • ${fmt(pvCount)} PV)</span>`;
    }

    if (filtered.length === 0) {
      gridEl.innerHTML = '';
      state.vocabRender.items = [];
      state.vocabRender.rendered = 0;
      emptyEl.classList.remove('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    gridEl.innerHTML = '';
    state.vocabRender.items = filtered;
    state.vocabRender.rendered = 0;
    if (typeof IntersectionObserver !== 'undefined') {
      state.vocabRender.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            appendNextVocabChunk();
          }
        },
        { rootMargin: '500px 0px' }
      );
    }
    appendNextVocabChunk();
  }

  // =========================================================
  // CONTEXT MODAL
  // =========================================================

  function openContextModal(entryType, entryKey, occIndex) {
    const entry = state.entriesByKey.get(`${entryType}|${entryKey}`);
    if (!entry) return;
    const occ = (entry.occurrences || [])[occIndex];
    if (!occ) return;

    const term =
      entry.type === 'collocation' || entry.type === 'phrasal_verb' ? entry.phrase : entry.word;
    const foundIn = String(occ.found_in || 'passage').toLowerCase();

    state.modalPassageId = occ.passage_id;

    document.getElementById('modal-kicker').textContent = formatSourceLabel(occ);
    document.getElementById('modal-title').innerHTML = `
      <span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
        ${renderSpeakButton(term, `Nghe phát âm "${term}"`)}
        <span>${escapeHtml(term)}</span>
        ${entry.ipa ? `<span class="entry-ipa" style="margin:0;">${escapeHtml(entry.ipa)}</span>` : ''}
      </span>
    `;
    document.getElementById('modal-meta-row').innerHTML = `
      <span class="cefr-badge cefr-${escapeHtml(entry.cefr)}">${escapeHtml(entry.cefr)}</span>
      <span class="found-in-pill found-${escapeHtml(foundIn)}">Vị trí: ${escapeHtml(formatFoundInLabel(foundIn))}</span>
      <span>Bài: <strong>${escapeHtml(occ.title)}</strong></span>
    `;
    const ctxEl = document.getElementById('modal-context-text');
    if (occ.context) {
      ctxEl.innerHTML = highlightTermInContext(occ.context, term);
    } else {
      // db.json không chứa context để nhẹ: lấy từ file bài (đã prefetch/cached)
      ctxEl.textContent = 'Đang tải ngữ cảnh...';
      const modalPid = occ.passage_id;
      ensurePassageLoaded(modalPid).then((p) => {
        if (!p || state.modalPassageId !== modalPid) return;
        const list = entry.type === 'phrasal_verb' ? p.phrasal_verbs : p.vocab;
        const needle = String(term || '').toLowerCase().trim();
        const matches = (list || []).filter(
          (it) => String(it.word || it.phrase || '').toLowerCase().trim() === needle
        );
        const targetMeaning = String(entry.meaning_vi || '').toLowerCase().trim();
        const hit =
          matches.find((it) => String(it.meaning_vi || '').toLowerCase().trim() === targetMeaning) ||
          matches[0];
        occ.context = hit ? hit.context || '' : '';
        ctxEl.innerHTML = occ.context
          ? highlightTermInContext(occ.context, term)
          : 'Không có câu ngữ cảnh.';
      });
    }

    document.getElementById('context-modal').classList.remove('hidden');
  }

  function closeContextModal() {
    document.getElementById('context-modal').classList.add('hidden');
    state.modalPassageId = null;
  }

  // =========================================================
  // SCREEN 2: TỪ ĐIỂN PARAPHRASE
  // =========================================================

  function syncNavQuickJump(bookVal = null, testVal = null, passageIdVal = null) {
    const camEl = document.getElementById('nav-jump-cam');
    const testEl = document.getElementById('nav-jump-test');
    const partEl = document.getElementById('nav-jump-part');
    if (!camEl || !testEl || !partEl || !state.db) return;

    const books = Array.from(new Set(state.db.passages.map((p) => p.book))).sort((a, b) => a - b);
    const chosenBook =
      bookVal !== null
        ? String(bookVal)
        : state.selectedBook !== null
          ? String(state.selectedBook)
          : books.length === 1
            ? String(books[0])
            : '';

    camEl.innerHTML =
      '<option value="">Cam…</option>' +
      books.map((b) => `<option value="${b}">Cam ${b}</option>`).join('');
    camEl.value = books.map(String).includes(chosenBook) ? chosenBook : '';

    const bookPassages = camEl.value
      ? state.db.passages.filter((p) => String(p.book) === camEl.value)
      : state.db.passages;
    const tests = Array.from(new Set(bookPassages.map((p) => p.test))).sort((a, b) => a - b);
    const chosenTest =
      testVal !== null
        ? String(testVal)
        : state.selectedBook !== null && String(state.selectedBook) === camEl.value
          ? String(state.selectedTest)
          : '';

    testEl.innerHTML =
      '<option value="">Test…</option>' +
      tests.map((t) => `<option value="${t}">Test ${t}</option>`).join('');
    testEl.value = tests.map(String).includes(chosenTest) ? chosenTest : '';

    const testPassages = testEl.value
      ? bookPassages.filter((p) => String(p.test) === testEl.value)
      : bookPassages;

    partEl.innerHTML =
      '<option value="">Passage / Part…</option>' +
      testPassages
        .map((p) => {
          const code = formatPartCode(p.skill, p.part);
          const prefix = camEl.value && testEl.value ? code : `C${p.book}•T${p.test}•${code}`;
          return `<option value="${escapeHtml(p.id)}">${escapeHtml(prefix)} — ${escapeHtml(p.title)}</option>`;
        })
        .join('');

    const chosenPassage = passageIdVal !== null ? passageIdVal : state.selectedPassageId || '';
    partEl.value = testPassages.some((p) => p.id === chosenPassage) ? chosenPassage : '';
  }

  function populatePassageFilters() {
    const camSelect = document.getElementById('filter-cam');
    const testSelect = document.getElementById('filter-test');
    const partSelect = document.getElementById('filter-part');
    if (!camSelect || !testSelect || !partSelect) return;

    const books = Array.from(new Set(state.db.passages.map((p) => p.book))).sort((a, b) => a - b);
    camSelect.innerHTML =
      '<option value="all">Tất cả Cam</option>' +
      books.map((b) => `<option value="${b}">Cam ${b}</option>`).join('');
    camSelect.value = books.map(String).includes(String(state.camFilter)) ? state.camFilter : 'all';
    state.camFilter = camSelect.value;

    const matchingByCam =
      state.camFilter === 'all'
        ? state.db.passages
        : state.db.passages.filter((p) => String(p.book) === String(state.camFilter));

    const tests = Array.from(new Set(matchingByCam.map((p) => p.test))).sort((a, b) => a - b);
    testSelect.innerHTML =
      '<option value="all">Tất cả Test</option>' +
      tests.map((t) => `<option value="${t}">Test ${t}</option>`).join('');
    testSelect.value = tests.map(String).includes(String(state.testFilter)) ? state.testFilter : 'all';
    state.testFilter = testSelect.value;

    const matchingByTest =
      state.testFilter === 'all'
        ? matchingByCam
        : matchingByCam.filter((p) => String(p.test) === String(state.testFilter));

    const slotOrder = [
      { key: 'reading|passage 1', label: 'Reading • Passage 1' },
      { key: 'reading|passage 2', label: 'Reading • Passage 2' },
      { key: 'reading|passage 3', label: 'Reading • Passage 3' },
      { key: 'listening|part 1', label: 'Listening • Part 1' },
      { key: 'listening|part 2', label: 'Listening • Part 2' },
      { key: 'listening|part 3', label: 'Listening • Part 3' },
      { key: 'listening|part 4', label: 'Listening • Part 4' },
    ];
    const availablePartKeys = new Set(
      matchingByTest.map(
        (p) => `${String(p.skill || '').toLowerCase()}|${String(p.part || '').toLowerCase()}`
      )
    );
    const validSlots = slotOrder.filter((s) => availablePartKeys.has(s.key));
    partSelect.innerHTML =
      '<option value="all">Tất cả phần</option>' +
      validSlots.map((s) => `<option value="${s.key}">${s.label}</option>`).join('');
    partSelect.value = validSlots.some((s) => s.key === state.partFilter) ? state.partFilter : 'all';
    state.partFilter = partSelect.value;
  }

  function populateFrequencyFilter(entries = state.allEntries) {
    const freqSelect = document.getElementById('filter-freq');
    if (!freqSelect) return;
    const list = Array.isArray(entries) ? entries : state.allEntries;
    let maxOcc = 1;
    for (let i = 0; i < list.length; i++) {
      const n = (list[i].occurrences || []).length;
      if (n > maxOcc) maxOcc = n;
    }

    // O(N) histogram + suffix sum on currently filtered base entries
    const exact = new Int32Array(maxOcc + 1);
    for (let i = 0; i < list.length; i++) {
      const n = (list[i].occurrences || []).length;
      if (n <= maxOcc) exact[n]++;
    }
    const gte = new Int32Array(maxOcc + 2);
    for (let k = maxOcc; k >= 1; k--) {
      gte[k] = exact[k] + gte[k + 1];
    }

    const opts = [
      `<option value="all">Tất cả tần suất (${list.length})</option>`,
      `<option value="eq1">Đúng 1 bài (${exact[1] || 0})</option>`,
    ];

    const FREQ_STEPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 30, 50, 75, 100, 150, 200];
    for (const k of FREQ_STEPS) {
      const count = k <= maxOcc ? gte[k] : 0;
      const val = `gte${k}`;
      if (count === 0 && state.freqFilter !== val) continue;
      opts.push(`<option value="${val}">Từ ${k} bài trở lên (${count})</option>`);
    }

    freqSelect.innerHTML = opts.join('');
    freqSelect.value = state.freqFilter;
  }

  function populateParaphraseFilters() {
    const topicSelect = document.getElementById('para-filter-topic');
    topicSelect.innerHTML =
      '<option value="all">Tất cả 16 chủ đề</option>' +
      FIXED_TOPICS.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');

    const bookSelect = document.getElementById('para-filter-book');
    const availableBooks = new Set(state.db.passages.map((p) => p.book));
    let bookOpts = '<option value="all">Tất cả Cambridge (1–21)</option>';
    for (let b = 1; b <= TOTAL_CAMBRIDGE_BOOKS; b++) {
      const suffix = availableBooks.has(b) ? ' (có dữ liệu)' : '';
      bookOpts += `<option value="${b}">Cambridge ${b}${suffix}</option>`;
    }
    bookSelect.innerHTML = bookOpts;
  }

  const PARA_CHUNK_SIZE = 60;

  function renderParaRowHtml(item) {
    return `
      <tr>
        <td class="para-question-text">${escapeHtml(item.in_question)}</td>
        <td class="para-arrow">↔</td>
        <td class="para-passage-text">${escapeHtml(item.in_passage)}</td>
        <td>
          <div class="topic-chips-row">
            ${(item.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}
          </div>
        </td>
        <td>
          <button
            type="button"
            class="source-tag"
            data-jump-passage="${escapeHtml(item.passage_id)}"
            data-jump-tab="paraphrases"
            title="Mở chi tiết bài ${escapeHtml(item.title)}"
          >
            ${escapeHtml(formatSourceLabel(item, item.question_num))}
          </button>
        </td>
      </tr>
    `;
  }

  function appendNextParaChunk() {
    const tbody = document.getElementById('para-table-body');
    const pr = state.paraRender;
    if (!tbody || pr.rendered >= pr.items.length) return;

    const oldSentinel = document.getElementById('para-load-sentinel');
    if (oldSentinel) oldSentinel.remove();

    const slice = pr.items.slice(pr.rendered, pr.rendered + PARA_CHUNK_SIZE);
    pr.rendered += slice.length;
    tbody.insertAdjacentHTML('beforeend', slice.map(renderParaRowHtml).join(''));

    if (pr.rendered < pr.items.length) {
      const sentinel = document.createElement('tr');
      sentinel.id = 'para-load-sentinel';
      sentinel.innerHTML = `<td colspan="5" style="text-align:center;padding:12px;"><button type="button" class="btn btn-ghost btn-sm" id="btn-load-more-para">Tải thêm (${pr.rendered} / ${pr.items.length})</button></td>`;
      tbody.appendChild(sentinel);
      sentinel.querySelector('#btn-load-more-para').addEventListener('click', appendNextParaChunk);
      if (pr.observer) pr.observer.observe(sentinel);
    }
  }

  function ensureParaphrasesLoaded() {
    if (state.paraphrasesLoaded) return Promise.resolve(state.db.paraphrases);
    if (state.paraphrasesPromise) return state.paraphrasesPromise;

    state.paraphrasesPromise = fetch('./data/paraphrases.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload) => {
        const passages = state.db.passages || [];
        const topicDict = state.db._topicDict || FIXED_TOPICS;
        const rawItems = Array.isArray(payload.items) ? payload.items : [];
        const unpacked = new Array(rawItems.length);
        for (let i = 0; i < rawItems.length; i++) {
          const row = rawItems[i];
          const p = passages[row[0]];
          const topics = (row[4] || []).map((ti) => topicDict[ti]).filter(Boolean);
          const item = {
            id: `${p ? p.id : 'p'}_para_${i + 1}`,
            passage_id: p ? p.id : '',
            book: p ? p.book : 0,
            test: p ? p.test : 0,
            skill: p ? p.skill : '',
            part: p ? p.part : '',
            title: p ? p.title : '',
            question_num: row[1] || '',
            in_question: row[2] || '',
            in_passage: row[3] || '',
            topics,
          };
          item._searchHaystack = `${item.in_question} ${item.in_passage} ${item.title} ${item.question_num} ${topics.join(' ')}`.toLowerCase();
          unpacked[i] = item;
        }
        state.db.paraphrases = unpacked;
        state.paraphrasesLoaded = true;
        return unpacked;
      })
      .catch((err) => {
        state.paraphrasesPromise = null;
        console.error('Lỗi tải data/paraphrases.json:', err);
        return [];
      });

    return state.paraphrasesPromise;
  }

  function renderParaphrasesScreen() {
    const tbody = document.getElementById('para-table-body');
    const emptyEl = document.getElementById('para-empty');
    const summaryEl = document.getElementById('para-result-summary');

    if (state.paraRender.observer) {
      state.paraRender.observer.disconnect();
    }

    if (!state.paraphrasesLoaded) {
      emptyEl.classList.add('hidden');
      summaryEl.textContent = 'Đang tải từ điển paraphrase...';
      tbody.innerHTML =
        '<tr><td colspan="5" style="text-align:center;padding:32px;color:var(--text-muted);">Đang tải dữ liệu paraphrase...</td></tr>';
      ensureParaphrasesLoaded().then(() => {
        if (state.activeScreen === 'paraphrases') {
          renderParaphrasesScreen();
        }
      });
      return;
    }

    const qGlobal = state.globalSearch.trim().toLowerCase();
    const qLocal = state.paraQuickSearch.trim().toLowerCase();

    const filtered = state.db.paraphrases.filter((item) => {
      if (state.paraTopicFilter !== 'all' && !(item.topics || []).includes(state.paraTopicFilter)) {
        return false;
      }
      if (state.paraBookFilter !== 'all' && String(item.book) !== String(state.paraBookFilter)) {
        return false;
      }
      if (qGlobal || qLocal) {
        const haystack = item._searchHaystack || '';
        if (qGlobal && !haystack.includes(qGlobal)) return false;
        if (qLocal && !haystack.includes(qLocal)) return false;
      }
      return true;
    });

    summaryEl.textContent = `Hiển thị ${filtered.length} / ${state.db.paraphrases.length} cặp paraphrase`;

    if (filtered.length === 0) {
      tbody.innerHTML = '';
      state.paraRender.items = [];
      state.paraRender.rendered = 0;
      emptyEl.classList.remove('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    tbody.innerHTML = '';
    state.paraRender.items = filtered;
    state.paraRender.rendered = 0;
    if (typeof IntersectionObserver !== 'undefined') {
      state.paraRender.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            appendNextParaChunk();
          }
        },
        { rootMargin: '500px 0px' }
      );
    }
    appendNextParaChunk();
  }

  // =========================================================
  // SCREEN 3: MỤC LỤC CAMBRIDGE (1–21)
  // =========================================================

  function renderCambridgeScreen() {
    const booksView = document.getElementById('cam-books-view');
    const bookDetailView = document.getElementById('cam-book-detail-view');
    const passageDetailView = document.getElementById('cam-passage-detail-view');

    renderCambridgeBreadcrumb();
    syncNavQuickJump();

    if (state.selectedPassageId) {
      booksView.classList.add('hidden');
      bookDetailView.classList.add('hidden');
      passageDetailView.classList.remove('hidden');
      renderPassageDetail();
    } else if (state.selectedBook !== null) {
      booksView.classList.add('hidden');
      bookDetailView.classList.remove('hidden');
      passageDetailView.classList.add('hidden');
      renderBookDetail();
    } else {
      booksView.classList.remove('hidden');
      bookDetailView.classList.add('hidden');
      passageDetailView.classList.add('hidden');
      renderBooksGrid();
    }
  }

  function renderCambridgeBreadcrumb() {
    const bc = document.getElementById('cam-breadcrumb');
    const parts = [];

    if (state.selectedBook === null && !state.selectedPassageId) {
      parts.push('<span class="breadcrumb-current">Mục lục Cambridge (1–21)</span>');
    } else {
      parts.push(
        '<button type="button" class="breadcrumb-link" data-bc="books">Mục lục Cambridge (1–21)</button>'
      );
      parts.push('<span>/</span>');

      if (!state.selectedPassageId) {
        parts.push(`<span class="breadcrumb-current">Cambridge ${state.selectedBook}</span>`);
      } else {
        const p = state.passagesById.get(state.selectedPassageId);
        parts.push(
          `<button type="button" class="breadcrumb-link" data-bc="book">Cambridge ${p.book}</button>`
        );
        parts.push('<span>/</span>');
        parts.push(
          `<span class="breadcrumb-current">Test ${p.test} • ${escapeHtml(p.part)}: ${escapeHtml(p.title)}</span>`
        );
      }
    }

    bc.innerHTML = parts.join(' ');
  }

  function renderBooksGrid() {
    const grid = document.getElementById('cam-books-grid');
    const q = state.globalSearch.trim().toLowerCase();

    const byBook = new Map();
    for (const p of state.db.passages) {
      if (!byBook.has(p.book)) byBook.set(p.book, []);
      byBook.get(p.book).push(p);
    }

    const cards = [];
    for (let b = 1; b <= TOTAL_CAMBRIDGE_BOOKS; b++) {
      const passages = byBook.get(b) || [];
      if (q) {
        const matchBookName = `cambridge ${b}`.includes(q) || `cam ${b}`.includes(q);
        const matchPassage = passages.some((p) => p.title.toLowerCase().includes(q));
        if (!matchBookName && !matchPassage) continue;
      }

      const count = passages.length;
      const doneCount = passages.filter((p) => state.progress.completedPassages.has(p.id)).length;
      const pct = count > 0 ? Math.round((doneCount / count) * 100) : 0;

      cards.push(`
        <button type="button" class="book-card ${count > 0 ? 'has-data' : 'is-empty'}" data-select-book="${b}">
          <div class="book-card-top">
            <span class="book-number">Cam ${b}</span>
            <span class="book-status-dot"></span>
          </div>
          <div class="book-count-label">
            ${count > 0 ? `${count}/${PARTS_PER_BOOK} bài` : 'Chưa có dữ liệu'}
          </div>
          <div class="book-progress-bar">
            <div class="book-progress-fill" style="width: ${pct}%"></div>
          </div>
          <div class="book-done-meta">
            ${count > 0 ? `Hoàn thành: ${doneCount}/${count} bài` : '0/28 bài'}
          </div>
        </button>
      `);
    }

    grid.innerHTML = cards.join('');
  }

  function renderBookDetail() {
    const bookNum = state.selectedBook;
    const bookPassages = state.db.passages.filter((p) => p.book === bookNum);
    const doneCount = bookPassages.filter((p) => state.progress.completedPassages.has(p.id)).length;

    document.getElementById('book-detail-title').textContent = `Cambridge IELTS ${bookNum}`;
    document.getElementById('book-detail-subtitle').textContent =
      bookPassages.length > 0
        ? `Hiện có ${bookPassages.length}/${PARTS_PER_BOOK} bài • Đã hoàn thành ${doneCount}/${bookPassages.length} bài`
        : 'Cuốn này chưa có dữ liệu bài học. Thêm file JSON vào thư mục data/cam' + bookNum + '/ rồi chạy node build.js.';

    document.querySelectorAll('#book-test-tabs .test-tab').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.test) === state.selectedTest);
    });

    const testPassages = bookPassages.filter((p) => p.test === state.selectedTest);

    const findSlot = (skill, partLabel) =>
      testPassages.find(
        (p) =>
          String(p.skill).toLowerCase() === skill &&
          String(p.part).toLowerCase() === partLabel.toLowerCase()
      );

    const readingSlots = ['Passage 1', 'Passage 2', 'Passage 3'];
    const listeningSlots = ['Part 1', 'Part 2', 'Part 3', 'Part 4'];

    const renderSlotCard = (skill, partLabel) => {
      const p = findSlot(skill, partLabel);
      if (!p) {
        return `
          <div class="part-card is-placeholder">
            <div class="part-card-top">
              <span class="part-label">${escapeHtml(partLabel)}</span>
            </div>
            <div class="part-stats">Chưa cập nhật dữ liệu</div>
          </div>
        `;
      }
      const isDone = state.progress.completedPassages.has(p.id);
      return `
        <button type="button" class="part-card ${isDone ? 'is-done' : ''}" data-open-passage="${escapeHtml(p.id)}">
          <div class="part-card-top">
            <span class="part-label">${escapeHtml(p.part)}</span>
            ${p.has_audio ? '<span class="part-audio-badge">🔊 Audio</span>' : ''}
            ${isDone ? '<span class="part-done-badge">✓ Đã hoàn thành</span>' : ''}
          </div>
          <div class="part-title">${escapeHtml(p.title)}</div>
          <div class="topic-chips-row">
            ${(p.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}
          </div>
          <div class="part-stats">
            ${p.counts.vocab} từ vựng${
              String(p.skill).toLowerCase() === 'listening' || (p.counts.phrasal_verbs || 0) > 0
                ? ` • ${p.counts.phrasal_verbs || 0} phrasal verbs`
                : ''
            } • ${p.counts.paraphrases} paraphrases
          </div>
        </button>
      `;
    };

    document.getElementById('book-test-content').innerHTML = `
      <div class="skill-panel">
        <h2 class="skill-panel-title">📖 Reading (Passages 1–3)</h2>
        <div class="part-list">
          ${readingSlots.map((slot) => renderSlotCard('reading', slot)).join('')}
        </div>
      </div>

      <div class="skill-panel">
        <h2 class="skill-panel-title">🎧 Listening (Parts 1–4)</h2>
        <div class="part-list">
          ${listeningSlots.map((slot) => renderSlotCard('listening', slot)).join('')}
        </div>
      </div>
    `;
  }

  function buildPassageHighlightHtml(paragraphText, passage, focusQuery = '') {
    let html = escapeHtml(paragraphText);
    let matchedFocus = false;

    if (focusQuery) {
      const candidates = focusQuery
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const cand of candidates) {
        const safeCand = escapeHtml(cand).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Match exact phrase or inflected single word
        const pattern = cand.includes(' ')
          ? new RegExp(`(${safeCand})`, 'gi')
          : new RegExp(`\\b(${safeCand}\\w*)`, 'gi');
        if (pattern.test(html)) {
          html = html.replace(pattern, '<mark class="reader-focus-mark">$1</mark>');
          matchedFocus = true;
          break;
        }
      }

      // Fallback for collocations like "come into one's inheritance" or "beyond one's means"
      if (!matchedFocus && candidates.length > 0) {
        const flex = candidates[0]
          .replace(/one's/gi, "(?:his|her|their|its|my|our|your|\\w+'s)")
          .replace(/^be\s+/i, '(?:is|are|was|were|been|be)\\s+');
        if (flex !== candidates[0]) {
          try {
            const flexRegex = new RegExp(`(${flex})`, 'gi');
            if (flexRegex.test(html)) {
              html = html.replace(flexRegex, '<mark class="reader-focus-mark">$1</mark>');
              matchedFocus = true;
            }
          } catch (_) {
            // ignore regex error
          }
        }
      }

      // Fallback for collocations/phrasal verbs with inflected verb or short pronoun object (e.g. "sort out" -> "sorted it out")
      if (!matchedFocus && candidates.length > 0 && candidates[0].includes(' ')) {
        const words = candidates[0].split(/\s+/).filter(Boolean);
        if (words.length >= 2 && words.length <= 4) {
          const firstStem = escapeHtml(words[0].replace(/e$/i, '')).replace(
            /[.*+?^${}()|[\]\\]/g,
            '\\$&'
          );
          const restEscaped = words
            .slice(1)
            .map((w) => escapeHtml(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('\\s+');
          try {
            const pvRegex = new RegExp(`(\\b${firstStem}\\w*(?:\\s+\\w+){0,2}\\s+${restEscaped}\\b)`, 'gi');
            if (pvRegex.test(html)) {
              html = html.replace(pvRegex, '<mark class="reader-focus-mark">$1</mark>');
              matchedFocus = true;
            }
          } catch (_) {
            // ignore regex error
          }
        }
      }
    }

    if (!matchedFocus && state.highlightReaderVocab) {
      if (!passage._hlCache) {
        const vocabEntries = (passage.vocab || [])
          .filter((v) => String(v.found_in || 'passage').toLowerCase() !== 'question')
          .map((v) => ({
            word: String(v.word || '').trim().toLowerCase(),
            key: canonicalVocabKey(v.word, v.pos),
          }))
          .filter((v) => v.word.length >= 3);

        const seenWords = new Set();
        const uniqueEntries = [];
        for (const entry of vocabEntries) {
          if (!seenWords.has(entry.word)) {
            seenWords.add(entry.word);
            uniqueEntries.push(entry);
          }
        }
        uniqueEntries.sort((a, b) => b.word.length - a.word.length);

        const escapedTerms = uniqueEntries.map((e) =>
          escapeHtml(e.word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        );
        passage._hlCache =
          uniqueEntries.length > 0
            ? {
                entries: uniqueEntries,
                regex: new RegExp(`\\b((?:${escapedTerms.join('|')})\\w*)`, 'gi'),
              }
            : { entries: [], regex: null };
      }

      if (passage._hlCache.regex) {
        const uniqueEntries = passage._hlCache.entries;
        html = html.replace(passage._hlCache.regex, (match) => {
          const lower = match.toLowerCase();
          const hit = uniqueEntries.find((e) => lower.startsWith(e.word));
          if (!hit) return `<span class="reader-hl-vocab">${match}</span>`;
          return `<span class="reader-hl-vocab" data-jump-vocab="${escapeHtml(hit.key)}" title="Bấm để dóng sang thẻ từ vựng">${match}</span>`;
        });
      }
    }

    return { html, matchedFocus };
  }

  function formatAudioTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function buildSyncedParagraphHtml(para, paraIdx, paraSegments, passage, focusQuery) {
    let matchedFocus = false;
    let html = '';
    let cursor = 0;

    // Optional leading speaker label (e.g. "PHIL:", "ANNOUNCER:")
    const speakerMatch = para.match(/^([A-Z][A-Z0-9 .'-]{0,28}:)\s*/);
    if (speakerMatch) {
      html += `<span class="transcript-speaker">${escapeHtml(speakerMatch[1])}</span>`;
      cursor = speakerMatch[0].length;
    }

    for (const seg of paraSegments) {
      const [syncIdx, cs, ce, st, en] = seg;
      if (cs > cursor) {
        const gap = para.slice(cursor, cs);
        html += escapeHtml(gap);
      }
      const sliceStart = Math.max(cs, cursor);
      const sentText = para.slice(sliceStart, ce);
      const res = buildPassageHighlightHtml(sentText, passage, focusQuery);
      if (res.matchedFocus) matchedFocus = true;
      const isPlaying = state.audio.passageId === passage.id && state.audio.activeSyncIdx === syncIdx;
      html += `<span class="sync-sent ${isPlaying ? 'is-playing' : ''}" data-sync-idx="${syncIdx}" data-start="${st}" data-end="${en}" title="Bấm để nghe câu này (${formatAudioTime(st)})">${res.html}</span>`;
      cursor = ce;
    }

    if (cursor < para.length) {
      const tail = para.slice(cursor);
      const res = buildPassageHighlightHtml(tail, passage, focusQuery);
      if (res.matchedFocus) matchedFocus = true;
      html += res.html;
    }

    return { html, matchedFocus };
  }

  function stopListeningAudio() {
    const audioEl = document.getElementById('listening-audio-el');
    if (audioEl && !audioEl.paused) {
      audioEl.pause();
    }
    const playBtn = document.getElementById('audio-btn-play');
    if (playBtn) playBtn.textContent = '▶';
  }

  function updateActiveSyncSentence(newIdx, shouldScroll = false) {
    if (state.audio.activeSyncIdx === newIdx) return;
    const readerBody = document.getElementById('passage-reader-body');
    if (readerBody && state.audio.activeSyncIdx >= 0) {
      const prevEl = readerBody.querySelector(`.sync-sent[data-sync-idx="${state.audio.activeSyncIdx}"]`);
      if (prevEl) prevEl.classList.remove('is-playing');
    }
    state.audio.activeSyncIdx = newIdx;
    if (readerBody && newIdx >= 0) {
      const curEl = readerBody.querySelector(`.sync-sent[data-sync-idx="${newIdx}"]`);
      if (curEl) {
        curEl.classList.add('is-playing');
        if (shouldScroll && state.audio.autoScroll) {
          curEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }

  function findSyncIndexAtTime(audioSync, t) {
    if (!Array.isArray(audioSync) || audioSync.length === 0) return -1;
    // Binary search for the sentence covering timestamp t
    let lo = 0;
    let hi = audioSync.length - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const st = audioSync[mid][3];
      const en = audioSync[mid][4];
      if (t >= st && t <= en + 0.15) {
        return mid;
      }
      if (t < st) {
        hi = mid - 1;
      } else {
        candidate = mid;
        lo = mid + 1;
      }
    }
    // If within small gap right after candidate, keep candidate only if still close
    if (candidate >= 0 && t <= audioSync[candidate][4] + 0.35) {
      return candidate;
    }
    return -1;
  }

  function syncListeningAudioBar(passage) {
    const bar = document.getElementById('listening-audio-bar');
    const audioEl = document.getElementById('listening-audio-el');
    const playBtn = document.getElementById('audio-btn-play');
    const timeEl = document.getElementById('audio-time-display');
    const seekBar = document.getElementById('audio-seek-bar');
    const speedSel = document.getElementById('audio-speed-select');
    if (!bar || !audioEl) return;

    const hasAudio = Boolean(passage && passage.audio);
    bar.classList.toggle('hidden', !hasAudio);

    if (!hasAudio) {
      stopListeningAudio();
      state.audio.passageId = null;
      state.audio.activeSyncIdx = -1;
      return;
    }

    if (state.audio.passageId !== passage.id) {
      stopListeningAudio();
      state.audio.passageId = passage.id;
      state.audio.activeSyncIdx = -1;
      audioEl.src = `./${passage.audio}`;
      audioEl.playbackRate = Number(speedSel ? speedSel.value : 1) || 1;
      audioEl.load();
      if (seekBar) seekBar.value = '0';
      if (timeEl) timeEl.textContent = `0:00 / ${formatAudioTime(passage.audio_duration || 0)}`;
      if (playBtn) playBtn.textContent = '▶';
    }
  }

  function playSyncedSentence(syncIdx) {
    const p = state.passagesById.get(state.selectedPassageId);
    const audioEl = document.getElementById('listening-audio-el');
    if (!p || !audioEl || !Array.isArray(p.audio_sync) || !p.audio_sync[syncIdx]) return;

    const [, , , st] = p.audio_sync[syncIdx];
    const targetTime = Math.max(0, Number(st) || 0);

    const seekAndPlay = () => {
      try {
        audioEl.currentTime = targetTime;
      } catch (_) {}
      updateActiveSyncSentence(syncIdx, false);
      audioEl.play().catch(() => {});
    };

    if (audioEl.readyState >= 1) {
      seekAndPlay();
    } else {
      audioEl.addEventListener('loadedmetadata', seekAndPlay, { once: true });
      audioEl.load();
    }
  }

  function setupListeningAudioPlayer() {
    const audioEl = document.getElementById('listening-audio-el');
    const playBtn = document.getElementById('audio-btn-play');
    const backBtn = document.getElementById('audio-btn-back');
    const fwdBtn = document.getElementById('audio-btn-fwd');
    const seekBar = document.getElementById('audio-seek-bar');
    const timeEl = document.getElementById('audio-time-display');
    const speedSel = document.getElementById('audio-speed-select');
    const loopBtn = document.getElementById('audio-btn-loop');
    const scrollBtn = document.getElementById('audio-btn-autoscroll');
    if (!audioEl) return;

    let isSeeking = false;

    const refreshTimeUI = () => {
      const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0
        ? audioEl.duration
        : (state.passagesById.get(state.audio.passageId)?.audio_duration || 0);
      const cur = audioEl.currentTime || 0;
      if (timeEl) timeEl.textContent = `${formatAudioTime(cur)} / ${formatAudioTime(dur)}`;
      if (seekBar && !isSeeking && dur > 0) {
        seekBar.max = String(dur);
        seekBar.value = String(cur);
      }
    };

    playBtn?.addEventListener('click', () => {
      if (audioEl.paused) {
        audioEl.play().catch(() => {});
      } else {
        audioEl.pause();
      }
    });

    backBtn?.addEventListener('click', () => {
      audioEl.currentTime = Math.max(0, (audioEl.currentTime || 0) - 5);
      refreshTimeUI();
    });

    fwdBtn?.addEventListener('click', () => {
      const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 99999;
      audioEl.currentTime = Math.min(dur, (audioEl.currentTime || 0) + 5);
      refreshTimeUI();
    });

    seekBar?.addEventListener('input', () => {
      isSeeking = true;
      const val = Number(seekBar.value) || 0;
      const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
      if (timeEl) timeEl.textContent = `${formatAudioTime(val)} / ${formatAudioTime(dur)}`;
    });

    seekBar?.addEventListener('change', () => {
      audioEl.currentTime = Number(seekBar.value) || 0;
      isSeeking = false;
      refreshTimeUI();
    });

    speedSel?.addEventListener('change', () => {
      audioEl.playbackRate = Number(speedSel.value) || 1;
    });

    loopBtn?.addEventListener('click', () => {
      state.audio.loopSentence = !state.audio.loopSentence;
      loopBtn.classList.toggle('is-active', state.audio.loopSentence);
    });

    scrollBtn?.addEventListener('click', () => {
      state.audio.autoScroll = !state.audio.autoScroll;
      scrollBtn.classList.toggle('is-active', state.audio.autoScroll);
    });

    audioEl.addEventListener('play', () => {
      if (playBtn) playBtn.textContent = '⏸';
    });

    audioEl.addEventListener('pause', () => {
      if (playBtn) playBtn.textContent = '▶';
    });

    audioEl.addEventListener('ended', () => {
      if (playBtn) playBtn.textContent = '▶';
      updateActiveSyncSentence(-1, false);
    });

    audioEl.addEventListener('loadedmetadata', refreshTimeUI);

    audioEl.addEventListener('timeupdate', () => {
      refreshTimeUI();
      const p = state.passagesById.get(state.audio.passageId);
      if (!p || !Array.isArray(p.audio_sync) || p.audio_sync.length === 0) return;

      const cur = audioEl.currentTime || 0;

      // Single-sentence loop mode (Shadowing)
      if (state.audio.loopSentence && state.audio.activeSyncIdx >= 0) {
        const activeSeg = p.audio_sync[state.audio.activeSyncIdx];
        if (activeSeg && cur >= activeSeg[4] + 0.12) {
          audioEl.currentTime = activeSeg[3];
          return;
        }
      }

      const idx = findSyncIndexAtTime(p.audio_sync, cur);
      if (idx !== state.audio.activeSyncIdx) {
        updateActiveSyncSentence(idx, !audioEl.paused);
      }
    });
  }

  function renderPassageReader(passage) {
    const workspace = document.getElementById('passage-workspace');
    const readerPane = document.getElementById('passage-reader-pane');
    const readerBody = document.getElementById('passage-reader-body');
    const toggleBtn = document.getElementById('btn-toggle-reader');
    const toggleLabel = document.getElementById('btn-toggle-reader-label');
    const statusEl = document.getElementById('reader-locate-status');
    const hlCheckbox = document.getElementById('toggle-reader-highlight');

    const paragraphs = Array.isArray(passage.passage_text) ? passage.passage_text : [];
    const hasText = paragraphs.length > 0;
    const hasAudioSync = Boolean(passage.audio && Array.isArray(passage.audio_sync) && passage.audio_sync.length > 0);
    syncListeningAudioBar(passage);

    const renderKey = `${passage.id}|${hasText ? 1 : 0}|${hasAudioSync ? 1 : 0}|${state.showReaderPane ? 1 : 0}|${state.highlightReaderVocab ? 1 : 0}|${state.readerFocusQuery}`;
    if (state.lastReaderKey === renderKey && readerBody.childElementCount > 0) {
      return;
    }
    state.lastReaderKey = renderKey;
    const isListening = String(passage.skill || '').toLowerCase() === 'listening';
    const headingEl = document.getElementById('reader-toolbar-heading');
    if (headingEl) {
      headingEl.textContent = isListening ? '🎧 Audio Transcript' : '📖 Nội dung bài đọc';
    }

    toggleBtn.classList.toggle('hidden', !hasText);
    const studyBtn = document.getElementById('btn-study-mode');
    if (studyBtn) studyBtn.classList.toggle('hidden', !hasText);
    hlCheckbox.checked = state.highlightReaderVocab;

    if (!hasText || !state.showReaderPane) {
      workspace.classList.remove('is-split');
      readerPane.classList.add('hidden');
      if (hasText) {
        toggleLabel.textContent = isListening ? '🎧 Hiện transcript' : '📖 Hiện bài đọc';
      }
      return;
    }

    workspace.classList.add('is-split');
    readerPane.classList.remove('hidden');
    toggleLabel.textContent = isListening ? '🎧 Ẩn transcript' : '📖 Ẩn bài đọc';

    // Group audio_sync tuples by paragraph index if available
    const syncByPara = new Map();
    if (hasAudioSync) {
      passage.audio_sync.forEach((row, syncIdx) => {
        const pIdx = row[0];
        if (!syncByPara.has(pIdx)) syncByPara.set(pIdx, []);
        syncByPara.get(pIdx).push([syncIdx, row[1], row[2], row[3], row[4]]);
      });
    }

    let anyMatched = false;
    const paraHtml = paragraphs
      .map((para, idx) => {
        const paraSegs = syncByPara.get(idx);
        const { html, matchedFocus } =
          hasAudioSync && paraSegs && paraSegs.length > 0
            ? buildSyncedParagraphHtml(para, idx, paraSegs, passage, state.readerFocusQuery)
            : buildPassageHighlightHtml(para, passage, state.readerFocusQuery);
        if (matchedFocus) anyMatched = true;
        return `
          <div class="reader-para ${matchedFocus ? 'is-focused' : ''}" data-para-index="${idx}" ${
            matchedFocus ? 'data-clear-locate="1" title="Bấm để bỏ dóng"' : ''
          }>
            <p class="reader-para-text">${html}</p>
          </div>
        `;
      })
      .join('');

    const glossaryHtml =
      Array.isArray(passage.glossary) && passage.glossary.length > 0
        ? `<div class="reader-glossary">
            <div class="reader-glossary-title">Glossary</div>
            <ul>${passage.glossary.map((g) => `<li>${escapeHtml(g)}</li>`).join('')}</ul>
          </div>`
        : '';

    readerBody.innerHTML = paraHtml + glossaryHtml;

    if (state.readerFocusQuery) {
      if (anyMatched) {
        statusEl.textContent = `• Đang dóng: "${state.readerFocusQuery.slice(0, 36)}${
          state.readerFocusQuery.length > 36 ? '…' : ''
        }"`;
        const targetEl =
          readerBody.querySelector('.reader-focus-mark') ||
          readerBody.querySelector('.reader-para.is-focused');
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } else {
        statusEl.textContent = '';
        showToast('Mục này xuất hiện trong phần câu hỏi (không có nguyên văn trong bài đọc).');
      }
    } else {
      statusEl.textContent = '';
    }
  }

  function syncLocateButtonsUI() {
    const activeQuery = state.readerFocusQuery;
    document.querySelectorAll('[data-locate-text]').forEach((btn) => {
      const isMatch = Boolean(activeQuery) && btn.dataset.locateText === activeQuery;
      btn.classList.toggle('is-active', isMatch);
    });
  }

  function clearLocateInPassage() {
    if (!state.readerFocusQuery) return;
    state.readerFocusQuery = '';
    const p = state.passagesById.get(state.selectedPassageId);
    if (p) renderPassageReader(p);
    syncLocateButtonsUI();
  }

  function jumpToVocabCard(vocabKey) {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;

    const targetItem = (p.vocab || []).find(
      (v) => canonicalVocabKey(v.word, v.pos) === vocabKey
    );
    if (!targetItem) return;

    const itemCefr = String(targetItem.cefr || 'B2').toUpperCase();
    let needsRerender = false;
    if (state.passageSubTab !== 'vocab') {
      state.passageSubTab = 'vocab';
      needsRerender = true;
    }
    if (state.passageCefrFilter !== 'all' && state.passageCefrFilter !== itemCefr) {
      state.passageCefrFilter = 'all';
      needsRerender = true;
    }
    if (needsRerender) {
      renderPassageDetail();
    }

    document
      .querySelectorAll('.entry-card.is-jump-focused')
      .forEach((el) => el.classList.remove('is-jump-focused'));

    const card = document.querySelector(
      `.entry-card[data-card-vocab-key="${vocabKey.replace(/"/g, '\\"')}"]`
    );
    if (card) {
      card.classList.add('is-jump-focused');
      // Position the card cleanly inside the visible area below sticky header + sub-tabs
      // so the word title at the top of the card is never clipped behind the tab bar.
      const alignCard = () => {
        const tabContent = document.getElementById('passage-tab-content');
        const tabStyle = tabContent ? window.getComputedStyle(tabContent) : null;
        const isInternalScroll =
          tabContent &&
          tabStyle &&
          (tabStyle.overflowY === 'auto' || tabStyle.overflowY === 'scroll') &&
          tabContent.scrollHeight > tabContent.clientHeight + 2;

        if (isInternalScroll) {
          const containerRect = tabContent.getBoundingClientRect();
          const cardRect = card.getBoundingClientRect();
          const offsetInside = cardRect.top - containerRect.top + tabContent.scrollTop;
          const usableH = tabContent.clientHeight - 24;
          const extra =
            cardRect.height <= usableH ? Math.floor((usableH - cardRect.height) / 2) : 0;
          tabContent.scrollTo({
            top: Math.max(0, offsetInside - 12 - extra),
            behavior: 'auto',
          });
          return;
        }

        const headerEl = document.querySelector('.app-header');
        const subTabsEl = document.getElementById('passage-sub-tabs');
        const headerH =
          headerEl && window.getComputedStyle(headerEl).display !== 'none'
            ? headerEl.getBoundingClientRect().height
            : 0;
        const subTabsH =
          subTabsEl && window.getComputedStyle(subTabsEl).position === 'sticky'
            ? subTabsEl.getBoundingClientRect().height
            : 0;

        const topClearance = headerH + subTabsH + 14;
        const bottomMargin = 16;
        const usableHeight = Math.max(0, window.innerHeight - topClearance - bottomMargin);
        const cardRect = card.getBoundingClientRect();
        const cardDocTop = cardRect.top + window.scrollY;
        const extra =
          cardRect.height <= usableHeight
            ? Math.floor((usableHeight - cardRect.height) / 2)
            : 0;
        window.scrollTo({
          top: Math.max(0, cardDocTop - topClearance - extra),
          behavior: 'auto',
        });
      };

      alignCard();
      requestAnimationFrame(() => {
        alignCard();
        requestAnimationFrame(alignCard);
      });
      clearTimeout(jumpToVocabCard._timer);
      jumpToVocabCard._timer = setTimeout(() => {
        card.classList.remove('is-jump-focused');
      }, 2800);
    }
  }

  function locateInPassage(query) {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p || !Array.isArray(p.passage_text) || p.passage_text.length === 0) return;

    // Clicking the same locate button again toggles focus OFF
    if (state.readerFocusQuery === query) {
      clearLocateInPassage();
      return;
    }

    state.showReaderPane = true;
    state.readerFocusQuery = query;
    renderPassageReader(p);
    syncLocateButtonsUI();
  }

  function renderGroupInstructionHtml(instruction) {
    if (!instruction) return '';
    // Detect structured lists formatted with " | " and "(A)" or "(i)"
    if (instruction.includes(' | ')) {
      const colonIdx = instruction.indexOf(':');
      const lead = colonIdx !== -1 ? instruction.slice(0, colonIdx + 1).trim() : '';
      const rest = colonIdx !== -1 ? instruction.slice(colonIdx + 1).trim() : instruction;
      const parts = rest.split(/\s*\|\s*/).filter(Boolean);
      if (parts.length >= 2) {
        return `
          <div class="q-inst-box">
            ${lead ? `<p class="q-group-instruction" style="margin:0;">${escapeHtml(lead)}</p>` : ''}
            <div class="q-inst-grid">
              ${parts
                .map((part) => {
                  const m = part.match(/^\(([A-Za-z]+)\)\s*(.*)$/);
                  if (m) {
                    return `<div class="q-inst-chip"><span class="q-inst-key">${escapeHtml(m[1])}.</span><span>${escapeHtml(m[2])}</span></div>`;
                  }
                  return `<div class="q-inst-chip"><span>${escapeHtml(part)}</span></div>`;
                })
                .join('')}
            </div>
          </div>
        `;
      }
    }
    return `<p class="q-group-instruction">${escapeHtml(instruction)}</p>`;
  }

  function renderQuestionBodyHtml(qi, showAnswer) {
    const rawText = String(qi.text || '');
    const answerNorm = String(qi.answer || '').trim().toUpperCase();

    // Case 1: Explicit options array in JSON
    if (Array.isArray(qi.options) && qi.options.length > 0) {
      return `
        <div class="q-item-content">
          <div class="q-stem">${escapeHtml(rawText)}</div>
          <ul class="q-options-list">
            ${qi.options
              .map((opt) => {
                const m = String(opt).match(/^\(?([A-E])\)?[.)]?\s*(.*)$/);
                const letter = m ? m[1] : '';
                const body = m ? m[2] : opt;
                const isCorrect = showAnswer && letter && answerNorm === letter;
                return `
                  <li class="q-option-item ${isCorrect ? 'is-correct' : ''}">
                    ${letter ? `<span class="q-option-letter">${escapeHtml(letter)}</span>` : ''}
                    <span>${escapeHtml(body)}</span>
                  </li>
                `;
              })
              .join('')}
          </ul>
        </div>
      `;
    }

    // Case 2: Inline multiple-choice options separated by " | " like "(A) ... | (B) ... | (C) ..."
    if (/\([A-E]\)\s/.test(rawText) && rawText.includes(' | ')) {
      const firstOptIdx = rawText.search(/\([A-E]\)\s/);
      const stem = rawText.slice(0, firstOptIdx).trim();
      const optsPart = rawText.slice(firstOptIdx).trim();
      const parts = optsPart.split(/\s*\|\s*/).filter(Boolean);

      return `
        <div class="q-item-content">
          ${stem ? `<div class="q-stem">${escapeHtml(stem)}</div>` : ''}
          <ul class="q-options-list">
            ${parts
              .map((part) => {
                const m = part.match(/^\(([A-E])\)\s*(.*)$/);
                const letter = m ? m[1] : '';
                const body = m ? m[2] : part;
                const isCorrect = showAnswer && letter && answerNorm === letter;
                return `
                  <li class="q-option-item ${isCorrect ? 'is-correct' : ''}">
                    ${letter ? `<span class="q-option-letter">${escapeHtml(letter)}</span>` : ''}
                    <span>${escapeHtml(body)}</span>
                  </li>
                `;
              })
              .join('')}
          </ul>
        </div>
      `;
    }

    return `<div class="q-item-content"><span>${escapeHtml(rawText)}</span></div>`;
  }

  function renderPassageCefrBar(items) {
    const counts = { B1: 0, B2: 0, C1: 0, C2: 0 };
    for (const item of items) {
      const lvl = String(item.cefr || 'B2').toUpperCase();
      if (counts[lvl] !== undefined) counts[lvl]++;
    }
    const levels = ['all', 'B1', 'B2', 'C1', 'C2'];
    return `
      <div class="passage-cefr-bar">
        <div class="filter-group">
          <span class="filter-label">Lọc CEFR:</span>
          <div class="segmented">
            ${levels
              .map((lvl) => {
                const label = lvl === 'all' ? `Tất cả (${items.length})` : `${lvl} (${counts[lvl]})`;
                const active = state.passageCefrFilter === lvl ? 'active' : '';
                return `<button type="button" class="seg-btn ${active}" data-passage-cefr="${lvl}" data-value="${lvl}">${label}</button>`;
              })
              .join('')}
          </div>
        </div>
        <span class="results-meta" style="margin:0;">Sắp xếp: B1 → C2</span>
      </div>
    `;
  }

  function renderPassageMetaSelectors(p) {
    const bookCounts = new Map();
    for (const item of state.db.passages) {
      bookCounts.set(item.book, (bookCounts.get(item.book) || 0) + 1);
    }

    let bookOpts = '';
    for (let b = 1; b <= TOTAL_CAMBRIDGE_BOOKS; b++) {
      const cnt = bookCounts.get(b) || 0;
      const selected = b === p.book ? 'selected' : '';
      const disabled = cnt === 0 ? 'disabled' : '';
      const label = cnt > 0 ? `Cam ${b} (${cnt} bài)` : `Cam ${b} (trống)`;
      bookOpts += `<option value="${b}" ${selected} ${disabled}>${label}</option>`;
    }

    const bookPassages = state.db.passages.filter((item) => item.book === p.book);
    let testOpts = '';
    for (let t = 1; t <= 4; t++) {
      const cnt = bookPassages.filter((item) => item.test === t).length;
      const selected = t === p.test ? 'selected' : '';
      const disabled = cnt === 0 ? 'disabled' : '';
      const label = cnt > 0 ? `Test ${t} (${cnt} bài)` : `Test ${t} (trống)`;
      testOpts += `<option value="${t}" ${selected} ${disabled}>${label}</option>`;
    }

    const testPassages = bookPassages.filter((item) => item.test === p.test);
    const allSlots = [
      { skill: 'reading', part: 'Passage 1', label: 'Reading • Passage 1' },
      { skill: 'reading', part: 'Passage 2', label: 'Reading • Passage 2' },
      { skill: 'reading', part: 'Passage 3', label: 'Reading • Passage 3' },
      { skill: 'listening', part: 'Part 1', label: 'Listening • Part 1' },
      { skill: 'listening', part: 'Part 2', label: 'Listening • Part 2' },
      { skill: 'listening', part: 'Part 3', label: 'Listening • Part 3' },
      { skill: 'listening', part: 'Part 4', label: 'Listening • Part 4' },
    ];

    const partOpts = allSlots
      .map((slot) => {
        const found = testPassages.find(
          (item) =>
            String(item.skill).toLowerCase() === slot.skill &&
            String(item.part).toLowerCase() === slot.part.toLowerCase()
        );
        if (found) {
          const selected = found.id === p.id ? 'selected' : '';
          return `<option value="${escapeHtml(found.id)}" ${selected}>${escapeHtml(slot.label)} — ${escapeHtml(found.title)}</option>`;
        }
        return `<option value="" disabled>${escapeHtml(slot.label)} (chưa có)</option>`;
      })
      .join('');

    return `
      <select id="jump-book" class="meta-select" aria-label="Chọn cuốn Cambridge">${bookOpts}</select>
      <select id="jump-test" class="meta-select" aria-label="Chọn Test">${testOpts}</select>
      <select id="jump-part" class="meta-select" aria-label="Chọn Reading Passage hoặc Listening Part">${partOpts}</select>
    `;
  }

  function renderPassageDetail() {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;

    if (!p._fullLoaded && !Array.isArray(p.passage_text)) {
      document.getElementById('passage-meta-badges').innerHTML = renderPassageMetaSelectors(p);
      document.getElementById('passage-detail-title').textContent = p.title;
      document.getElementById('passage-detail-topics').innerHTML = (p.topics || [])
        .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
        .join('');
      const container = document.getElementById('passage-tab-content');
      container.innerHTML = '<div class="empty-state"><p>Đang tải nội dung bài...</p></div>';
      const targetId = p.id;
      ensurePassageLoaded(targetId).then(() => {
        if (state.selectedPassageId === targetId && state.activeScreen === 'cambridge') {
          state.lastReaderKey = '';
          renderPassageDetail();
        }
      });
      return;
    }

    const isDone = state.progress.completedPassages.has(p.id);
    const hasPassageText = Array.isArray(p.passage_text) && p.passage_text.length > 0;

    document.getElementById('passage-meta-badges').innerHTML = renderPassageMetaSelectors(p);

    document.getElementById('passage-detail-title').textContent = p.title;
    document.getElementById('passage-detail-topics').innerHTML = (p.topics || [])
      .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
      .join('');

    const sourceLink = document.getElementById('passage-source-link');
    if (p.source_url) {
      sourceLink.href = p.source_url;
      sourceLink.classList.remove('hidden');
    } else {
      sourceLink.classList.add('hidden');
    }

    const doneBtn = document.getElementById('btn-toggle-passage-done');
    doneBtn.classList.toggle('is-done', isDone);
    document.getElementById('btn-passage-done-label').textContent = isDone
      ? 'Đã hoàn thành bài'
      : 'Đánh dấu đã hoàn thành bài';

    renderPassageReader(p);

    const pPhrasalVerbs = Array.isArray(p.phrasal_verbs) ? p.phrasal_verbs : [];
    const showPhrasalVerbsTab =
      String(p.skill || '').toLowerCase() === 'listening' || pPhrasalVerbs.length > 0;
    const pvTabBtn = document.getElementById('sub-tab-phrasal-verbs');
    if (pvTabBtn) {
      pvTabBtn.classList.toggle('hidden', !showPhrasalVerbsTab);
    }
    if (!showPhrasalVerbsTab && state.passageSubTab === 'phrasal_verbs') {
      state.passageSubTab = 'vocab';
    }

    document.getElementById('p-tab-count-vocab').textContent = String(p.vocab.length);
    const pvCountEl = document.getElementById('p-tab-count-phrasal-verbs');
    if (pvCountEl) pvCountEl.textContent = String(pPhrasalVerbs.length);
    document.getElementById('p-tab-count-paraphrases').textContent = String(p.paraphrases.length);

    document.querySelectorAll('#passage-sub-tabs .sub-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.passageSubTab);
    });

    const container = document.getElementById('passage-tab-content');

    const qSearch = state.globalSearch.trim();

    if (state.passageSubTab === 'vocab') {
      if (p.vocab.length === 0) {
        container.innerHTML = '<div class="empty-state"><p>Bài này chưa có mục từ vựng nào.</p></div>';
        return;
      }
      const sortedVocab = [...p.vocab].sort(compareByCefrThenAlpha);
      let filteredVocab =
        state.passageCefrFilter === 'all'
          ? sortedVocab
          : sortedVocab.filter(
              (item) => String(item.cefr || 'B2').toUpperCase() === state.passageCefrFilter
            );
      if (qSearch) {
        filteredVocab = filteredVocab
          .filter((item) => scoreSearchMatch(item.word, item.meaning_vi, item.word_family, qSearch) !== -1)
          .sort((a, b) => {
            const sa = scoreSearchMatch(a.word, a.meaning_vi, a.word_family, qSearch);
            const sb = scoreSearchMatch(b.word, b.meaning_vi, b.word_family, qSearch);
            return sa !== sb ? sa - sb : compareByCefrThenAlpha(a, b);
          });
      }

      const cefrBarHtml = renderPassageCefrBar(p.vocab);
      if (filteredVocab.length === 0) {
        container.innerHTML =
          cefrBarHtml +
          `<div class="empty-state"><p>Không tìm thấy từ vựng phù hợp trong bài này.</p></div>`;
        return;
      }

      container.innerHTML =
        cefrBarHtml +
        `<div class="vocab-grid">${filteredVocab
        .map((item) => {
          const key = resolveSenseKey('vocab', item.word, passage.id);
          const mastered = isEntryMastered('vocab', key);
          const flagged = isEntryFlagged('vocab', key);
          const cefr = escapeHtml((item.cefr || 'B2').toUpperCase());
          const foundIn = String(item.found_in || 'passage').toLowerCase();
          const canLocate = hasPassageText && foundIn !== 'question';

          return `
            <article class="entry-card ${mastered ? 'is-mastered' : ''} ${flagged ? 'is-flagged' : ''}" data-card-vocab-key="${escapeHtml(key)}">
              <div class="entry-top">
                <div class="entry-head-left">
                  <div class="entry-title-row">
                    ${renderSpeakButton(item.word, `Nghe phát âm "${item.word}"`)}
                    <span class="entry-word">${escapeHtml(item.word)}</span>
                    ${item.pos ? `<span class="entry-pos">(${escapeHtml(item.pos)})</span>` : ''}
                  </div>
                  ${item.ipa ? `<div class="entry-ipa">${escapeHtml(item.ipa)}</div>` : ''}
                </div>
                <div class="entry-head-right">
                  <span class="cefr-badge cefr-${cefr}">${cefr}</span>
                  <button
                    type="button"
                    class="flag-btn ${flagged ? 'active' : ''}"
                    data-toggle-flag="1"
                    data-entry-type="vocab"
                    data-entry-key="${escapeHtml(key)}"
                    title="Đánh dấu lưu ý"
                  >
                    ${flagged ? '★ Lưu ý' : '☆ Lưu ý'}
                  </button>
                  <button
                    type="button"
                    class="master-btn ${mastered ? 'active' : ''}"
                    data-toggle-master="1"
                    data-entry-type="vocab"
                    data-entry-key="${escapeHtml(key)}"
                  >
                    ${mastered ? '✓ Đã thuộc' : '○ Đã thuộc'}
                  </button>
                </div>
              </div>
              <div class="entry-meaning">${escapeHtml(item.meaning_vi)}</div>
              ${
                item.word_family && item.word_family.length > 0
                  ? `<div class="word-family-row">
                      <span>Family:</span>
                      ${item.word_family.map((wf) => `<span class="wf-chip">${escapeHtml(wf)}</span>`).join('')}
                    </div>`
                  : ''
              }
              <div class="entry-card-footer">
                <div class="topic-chips-row">
                  <span class="found-in-pill found-${escapeHtml(foundIn)}">${escapeHtml(formatFoundInLabel(foundIn))}</span>
                  ${(item.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}
                </div>
                ${
                  canLocate
                    ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(item.word)}" title="Tìm và tô sáng từ này trong bài đọc">📍 Dóng trong bài</button>`
                    : ''
                }
              </div>
              ${
                item.context
                  ? `<blockquote class="entry-context-inline">${highlightTermInContext(item.context, item.word)}</blockquote>`
                  : ''
              }
            </article>
          `;
        })
        .join('')}</div>`;
    } else if (state.passageSubTab === 'phrasal_verbs') {
      if (pPhrasalVerbs.length === 0) {
        container.innerHTML = '<div class="empty-state"><p>Bài này chưa có phrasal verb nào.</p></div>';
        return;
      }
      const sortedPvs = [...pPhrasalVerbs].sort(compareByCefrThenAlpha);
      let filteredPvs =
        state.passageCefrFilter === 'all'
          ? sortedPvs
          : sortedPvs.filter(
              (item) => String(item.cefr || 'B1').toUpperCase() === state.passageCefrFilter
            );
      if (qSearch) {
        filteredPvs = filteredPvs
          .filter((item) => scoreSearchMatch(item.phrase, item.meaning_vi, [], qSearch) !== -1)
          .sort((a, b) => {
            const sa = scoreSearchMatch(a.phrase, a.meaning_vi, [], qSearch);
            const sb = scoreSearchMatch(b.phrase, b.meaning_vi, [], qSearch);
            return sa !== sb ? sa - sb : compareByCefrThenAlpha(a, b);
          });
      }

      const cefrBarHtml = renderPassageCefrBar(pPhrasalVerbs);
      if (filteredPvs.length === 0) {
        container.innerHTML =
          cefrBarHtml +
          `<div class="empty-state"><p>Không tìm thấy phrasal verb phù hợp trong bài này.</p></div>`;
        return;
      }

      container.innerHTML =
        cefrBarHtml +
        `<div class="vocab-grid">${filteredPvs
          .map((item) => {
            const key = resolveSenseKey('phrasal_verb', item.phrase, passage.id);
            const mastered = isEntryMastered('phrasal_verb', key);
            const flagged = isEntryFlagged('phrasal_verb', key);
            const cefr = escapeHtml((item.cefr || 'B1').toUpperCase());
            const foundIn = String(item.found_in || 'passage').toLowerCase();
            const canLocate = hasPassageText && foundIn !== 'question';

            return `
              <article class="entry-card ${mastered ? 'is-mastered' : ''} ${flagged ? 'is-flagged' : ''}" data-card-vocab-key="${escapeHtml(key)}">
                <div class="entry-top">
                  <div class="entry-head-left">
                    <div class="entry-title-row">
                      ${renderSpeakButton(item.phrase, `Nghe phát âm "${item.phrase}"`)}
                      <span class="entry-word">${escapeHtml(item.phrase)}</span>
                      <span class="entry-type-pill entry-type-pill-pv">Phrasal Verb</span>
                    </div>
                  </div>
                  <div class="entry-head-right">
                    <span class="cefr-badge cefr-${cefr}">${cefr}</span>
                    <button
                      type="button"
                      class="flag-btn ${flagged ? 'active' : ''}"
                      data-toggle-flag="1"
                      data-entry-type="phrasal_verb"
                      data-entry-key="${escapeHtml(key)}"
                      title="Đánh dấu lưu ý"
                    >
                      ${flagged ? '★ Lưu ý' : '☆ Lưu ý'}
                    </button>
                    <button
                      type="button"
                      class="master-btn ${mastered ? 'active' : ''}"
                      data-toggle-master="1"
                      data-entry-type="phrasal_verb"
                      data-entry-key="${escapeHtml(key)}"
                    >
                      ${mastered ? '✓ Đã thuộc' : '○ Đã thuộc'}
                    </button>
                  </div>
                </div>
                <div class="entry-meaning">${escapeHtml(item.meaning_vi)}</div>
                <div class="entry-card-footer">
                  <div class="topic-chips-row">
                    <span class="found-in-pill found-${escapeHtml(foundIn)}">${escapeHtml(formatFoundInLabel(foundIn))}</span>
                    ${(item.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}
                  </div>
                  ${
                    canLocate
                      ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(item.phrase)}" title="Tìm và tô sáng cụm động từ này trong bài">📍 Dóng trong bài</button>`
                      : ''
                  }
                </div>
                ${
                  item.context
                    ? `<blockquote class="entry-context-inline">${highlightTermInContext(item.context, item.phrase)}</blockquote>`
                    : ''
                }
              </article>
            `;
          })
          .join('')}</div>`;
    } else {
      const normQKey = (val) => {
        const s = String(val ?? '').trim().toUpperCase();
        return /^\d/.test(s) ? `Q${s}` : s;
      };
      const qGroups = Array.isArray(p.questions) ? p.questions : [];
      const parasByQ = new Map();
      for (const item of p.paraphrases || []) {
        const qKey = normQKey(item.question_num);
        if (!parasByQ.has(qKey)) parasByQ.set(qKey, []);
        parasByQ.get(qKey).push(item);
      }

      if (qGroups.length > 0) {
        container.innerHTML = `
          <div class="questions-card">
            <div class="questions-card-header">
              <span class="questions-card-title">📝 Câu hỏi &amp; Giải thích đáp án (Paraphrases)</span>
              <button type="button" class="btn btn-ghost btn-sm" data-toggle-answers="1">
                ${state.showQuestionAnswers ? '🙈 Ẩn đáp án & Giải thích' : '👁️ Hiện đáp án & Giải thích'}
              </button>
            </div>
            <div class="questions-card-body">
              ${qGroups
                .map(
                  (grp) => `
                <div class="q-group">
                  <h3 class="q-group-title">${escapeHtml(grp.group)}</h3>
                  ${renderGroupInstructionHtml(grp.instruction)}
                  <ul class="q-items-list">
                    ${(grp.items || [])
                      .map((qi) => {
                        const qKey = normQKey(qi.num);
                        const qFlagged = isQuestionFlagged(p.id, qKey);
                        const matchedParas = parasByQ.get(qKey) || [];
                        const isNotGiven = String(qi.answer || '').trim().toUpperCase() === 'NOT GIVEN';

                        let explanationHtml = '';
                        if (state.showQuestionAnswers) {
                          if (matchedParas.length > 0) {
                            explanationHtml = `
                              <div class="q-explanation-box">
                                <div class="q-exp-label">💡 Giải thích đáp án:</div>
                                ${matchedParas
                                  .map(
                                    (mp) => `
                                  <div class="q-exp-item">
                                    <div class="q-exp-pair">
                                      <span class="q-exp-q">${escapeHtml(mp.in_question)}</span>
                                      <span class="q-exp-arrow">↔</span>
                                      <span class="q-exp-p">${escapeHtml(mp.in_passage)}</span>
                                    </div>
                                    ${
                                      hasPassageText
                                        ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(mp.in_passage)}" title="Dóng đoạn này trong bài đọc">📍 Dóng</button>`
                                        : ''
                                    }
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>
                            `;
                          } else if (isNotGiven) {
                            explanationHtml = `
                              <div class="q-explanation-box">
                                <div class="q-exp-label">💡 Giải thích đáp án:</div>
                                <div class="q-exp-ng">Không có thông tin đề cập trong bài đọc (NOT GIVEN).</div>
                              </div>
                            `;
                          }
                        }

                        return `
                      <li class="q-item-row ${qFlagged ? 'is-flagged' : ''}">
                        <div class="q-item-main">
                          <span class="q-num-badge">${escapeHtml(qi.num)}</span>
                          <div class="q-item-content">
                            ${renderQuestionBodyHtml(qi, state.showQuestionAnswers)}
                            ${explanationHtml}
                          </div>
                        </div>
                        <div class="q-item-actions">
                          ${
                            state.showQuestionAnswers && qi.answer
                              ? `<span class="q-answer-pill">${escapeHtml(qi.answer)}</span>`
                              : ''
                          }
                          <button
                            type="button"
                            class="flag-btn flag-btn-xs ${qFlagged ? 'active' : ''}"
                            data-toggle-q-flag="1"
                            data-passage-id="${escapeHtml(p.id)}"
                            data-q-num="${escapeHtml(qi.num)}"
                            title="Đánh dấu lưu ý câu hỏi này"
                          >
                            ${qFlagged ? '★ Lưu ý' : '☆ Lưu ý'}
                          </button>
                        </div>
                      </li>
                    `;
                      })
                      .join('')}
                  </ul>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `;
      } else if (p.paraphrases.length > 0) {
        container.innerHTML = `
          <div class="table-card">
            <div class="table-scroll">
              <table class="para-table">
                <thead>
                  <tr>
                    <th style="width: 10%">Câu</th>
                    <th style="width: 34%">Trong câu hỏi</th>
                    <th style="width: 4%" class="text-center"></th>
                    <th style="width: 38%">Trong bài</th>
                    ${hasPassageText ? '<th style="width: 14%">Dóng bài</th>' : '<th style="width: 14%">Chủ đề</th>'}
                  </tr>
                </thead>
                <tbody>
                  ${p.paraphrases
                    .map(
                      (item) => `
                    <tr>
                      <td><span class="meta-pill">${escapeHtml(item.question_num || '—')}</span></td>
                      <td class="para-question-text">${escapeHtml(item.in_question)}</td>
                      <td class="para-arrow">↔</td>
                      <td class="para-passage-text">${escapeHtml(item.in_passage)}</td>
                      <td>
                        ${
                          hasPassageText
                            ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(item.in_passage)}" title="Dóng đoạn này trong bài đọc">📍 Dóng</button>`
                            : `<div class="topic-chips-row">${(item.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}</div>`
                        }
                      </td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      } else {
        container.innerHTML = '<div class="empty-state"><p>Bài này chưa có cặp paraphrase nào.</p></div>';
      }
    }
    syncLocateButtonsUI();
  }

  function renderAll() {
    updateHeaderStats();
    state.dirtyScreens.topics = true;
    state.dirtyScreens.paraphrases = true;
    state.dirtyScreens.cambridge = true;
    switchScreen(state.activeScreen, true);
  }

  // =========================================================
  // EVENT BINDINGS
  // =========================================================

  // Topic sidebar + filter bar live inside a popover (desktop) / bottom sheet (mobile)
  // opened by the "Bộ lọc" button in the primary nav bar.
  function initFilterPanel() {
    const fab = document.getElementById('filter-fab');
    const panel = document.getElementById('filter-panel');
    const body = document.getElementById('filter-panel-body');
    const backdrop = document.getElementById('filter-backdrop');
    const layout = document.querySelector('#screen-topics .topics-layout');
    const sidebar = layout.querySelector('.topics-sidebar');
    const content = layout.querySelector('.topics-content');
    const filterBar = content.querySelector('.filter-bar');
    const setOpen = (open) => {
      panel.classList.toggle('hidden', !open);
      backdrop.classList.toggle('hidden', !open);
      fab.classList.toggle('is-open', open);
      fab.setAttribute('aria-expanded', String(open));
    };

    // All screen sizes: filters live in the panel opened from the nav bar
    body.appendChild(sidebar);
    body.appendChild(filterBar);
    layout.classList.add('filters-in-panel');

    fab.addEventListener('click', () => setOpen(panel.classList.contains('hidden')));
    backdrop.addEventListener('click', () => setOpen(false));
    document.getElementById('filter-panel-close').addEventListener('click', () => setOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.classList.contains('hidden')) setOpen(false);
    });
  }

  function bindEvents() {
    initFilterPanel();

    // Brand click -> Home
    document.getElementById('brand-home').addEventListener('click', () => {
      switchScreen('topics');
    });

    // Primary Nav tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.screen;
        if (target === 'cambridge' && state.activeScreen === 'cambridge') {
          state.selectedBook = null;
          state.selectedPassageId = null;
          state.dirtyScreens.cambridge = true;
          switchScreen(target, true);
          return;
        }
        switchScreen(target);
      });
    });

    // Prefetch passage JSON or paraphrases.json on hover so navigation feels instant (0ms)
    document.addEventListener('mouseover', (e) => {
      const paraTab = e.target.closest('.nav-tab[data-screen="paraphrases"]');
      if (paraTab && !state.paraphrasesLoaded) {
        ensureParaphrasesLoaded();
        return;
      }
      const card = e.target.closest('[data-open-passage], [data-jump-passage]');
      if (!card) return;
      const pid = card.dataset.openPassage || card.dataset.jumpPassage;
      if (pid) ensurePassageLoaded(pid);
    });

    // Primary Nav quick jump (Cam / Test / Passage)
    document.getElementById('nav-jump-cam').addEventListener('change', (e) => {
      const val = e.target.value;
      if (!val) {
        syncNavQuickJump('', '', '');
        return;
      }
      state.selectedBook = Number(val);
      state.selectedTest = 1;
      state.selectedPassageId = null;
      syncNavQuickJump(val, '', '');
      state.dirtyScreens.cambridge = true;
      switchScreen('cambridge', true);
    });

    document.getElementById('nav-jump-test').addEventListener('change', (e) => {
      const testVal = e.target.value;
      const camVal = document.getElementById('nav-jump-cam').value;
      if (!testVal) {
        syncNavQuickJump(camVal, '', '');
        return;
      }
      const bookNum = camVal
        ? Number(camVal)
        : (state.db.passages.find((p) => String(p.test) === testVal) || {}).book;
      if (bookNum) {
        state.selectedBook = bookNum;
        state.selectedTest = Number(testVal);
        state.selectedPassageId = null;
        syncNavQuickJump(String(bookNum), testVal, '');
        state.dirtyScreens.cambridge = true;
        switchScreen('cambridge', true);
      }
    });

    document.getElementById('nav-jump-part').addEventListener('change', (e) => {
      const passageId = e.target.value;
      if (passageId) {
        jumpToPassage(passageId, state.passageSubTab || 'vocab');
      }
    });

    // Global Search (debounced for instant typing with zero stutter)
    const searchInput = document.getElementById('global-search');
    const clearSearchBtn = document.getElementById('clear-global-search');
    const applyGlobalSearch = () => {
      clearSearchBtn.classList.toggle('hidden', !state.globalSearch);
      state.dirtyScreens.topics = true;
      state.dirtyScreens.paraphrases = true;
      state.dirtyScreens.cambridge = true;
      if (state.activeScreen === 'topics') {
        state.dirtyScreens.topics = false;
        renderVocabGrid();
      } else if (state.activeScreen === 'paraphrases') {
        state.dirtyScreens.paraphrases = false;
        renderParaphrasesScreen();
      } else if (state.activeScreen === 'cambridge') {
        state.dirtyScreens.cambridge = false;
        if (state.selectedPassageId) renderPassageDetail();
        else if (!state.selectedBook) renderBooksGrid();
      }
    };
    const debouncedGlobalSearch = debounce(applyGlobalSearch, 120);

    searchInput.addEventListener('input', (e) => {
      state.globalSearch = e.target.value;
      clearSearchBtn.classList.toggle('hidden', !state.globalSearch);
      debouncedGlobalSearch();
    });

    clearSearchBtn.addEventListener('click', () => {
      state.globalSearch = '';
      searchInput.value = '';
      applyGlobalSearch();
      searchInput.focus();
    });

    // Accent toggle (UK / US)
    document.getElementById('accent-toggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.accent-btn');
      if (!btn) return;
      state.speechAccent = btn.dataset.accent;
      localStorage.setItem('ielts_kb_accent', state.speechAccent);
      syncAccentUI();
      showToast(`Đã chuyển giọng phát âm sang ${state.speechAccent === 'en-GB' ? 'Anh - Anh (UK)' : 'Anh - Mỹ (US)'}.`);
    });

    // Delegated speech button clicks (works across screens & modal)
    document.addEventListener('click', (e) => {
      const speakBtn = e.target.closest('[data-speak]');
      if (!speakBtn) return;
      e.stopPropagation();
      speakText(speakBtn.dataset.speak, speakBtn);
    });

    // Export / Import
    document.getElementById('btn-export').addEventListener('click', exportProgress);
    const importInput = document.getElementById('import-file-input');
    document.getElementById('btn-import').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      importProgressFile(file);
      importInput.value = '';
    });

    // Screen 1: Topic sidebar clicks
    document.getElementById('topic-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.topic-item-btn');
      if (!btn) return;
      state.topicFilter = btn.dataset.topic;
      renderTopicsSidebar();
      renderVocabGrid();
    });

    const syncSelectFilterColors = () => {
      const camEl = document.getElementById('filter-cam');
      const testEl = document.getElementById('filter-test');
      const partEl = document.getElementById('filter-part');
      const statusEl = document.getElementById('filter-status');
      const freqEl = document.getElementById('filter-freq');
      camEl.classList.toggle('filter-active', state.camFilter !== 'all');
      testEl.classList.toggle('filter-active', state.testFilter !== 'all');
      partEl.classList.toggle('filter-active', state.partFilter !== 'all');
      statusEl.dataset.activeValue = state.statusFilter;
      statusEl.classList.toggle('filter-active', state.statusFilter !== 'all');
      freqEl.dataset.activeValue = state.freqFilter;
      freqEl.classList.toggle('filter-active', state.freqFilter !== 'all');
    };

    document.getElementById('btn-reset-topic-filters').addEventListener('click', () => {
      state.topicFilter = 'all';
      state.typeFilter = 'all';
      state.cefrFilter = 'all';
      state.camFilter = 'all';
      state.testFilter = 'all';
      state.partFilter = 'all';
      state.statusFilter = 'all';
      state.freqFilter = 'all';
      document.querySelectorAll('#filter-type .seg-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.value === 'all')
      );
      document.querySelectorAll('#filter-cefr .seg-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.value === 'all')
      );
      populatePassageFilters();
      document.getElementById('filter-status').value = 'all';
      document.getElementById('filter-freq').value = 'all';
      syncSelectFilterColors();
      renderTopicsSidebar();
      renderVocabGrid();
    });

    // Screen 1: Segmented filters
    document.getElementById('filter-type').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.typeFilter = btn.dataset.value;
      document.querySelectorAll('#filter-type .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-cefr').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.cefrFilter = btn.dataset.value;
      document.querySelectorAll('#filter-cefr .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-cam').addEventListener('change', (e) => {
      state.camFilter = e.target.value;
      populatePassageFilters();
      syncSelectFilterColors();
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-test').addEventListener('change', (e) => {
      state.testFilter = e.target.value;
      populatePassageFilters();
      syncSelectFilterColors();
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-part').addEventListener('change', (e) => {
      state.partFilter = e.target.value;
      syncSelectFilterColors();
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-status').addEventListener('change', (e) => {
      state.statusFilter = e.target.value;
      syncSelectFilterColors();
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    document.getElementById('filter-freq').addEventListener('change', (e) => {
      state.freqFilter = e.target.value;
      syncSelectFilterColors();
      updateFilterBadgesAndReset();
      renderVocabGrid();
    });

    // Delegated clicks inside main (Master toggle, Source tag modal, Jump to passage)
    document.querySelector('.app-main').addEventListener('click', (e) => {
      const masterBtn = e.target.closest('[data-toggle-master]');
      if (masterBtn) {
        toggleMastered(masterBtn.dataset.entryType, masterBtn.dataset.entryKey);
        return;
      }

      const flagBtn = e.target.closest('[data-toggle-flag]');
      if (flagBtn) {
        toggleFlagged(flagBtn.dataset.entryType, flagBtn.dataset.entryKey);
        return;
      }

      const qFlagBtn = e.target.closest('[data-toggle-q-flag]');
      if (qFlagBtn) {
        toggleQuestionFlagged(qFlagBtn.dataset.passageId, qFlagBtn.dataset.qNum);
        return;
      }

      const sourceBtn = e.target.closest('.source-tag[data-entry-key]');
      if (sourceBtn) {
        openContextModal(
          sourceBtn.dataset.entryType,
          sourceBtn.dataset.entryKey,
          Number(sourceBtn.dataset.occIndex)
        );
        return;
      }

      const jumpBtn = e.target.closest('[data-jump-passage]');
      if (jumpBtn) {
        jumpToPassage(jumpBtn.dataset.jumpPassage, jumpBtn.dataset.jumpTab || 'vocab');
        return;
      }

      const bookCard = e.target.closest('[data-select-book]');
      if (bookCard) {
        state.selectedBook = Number(bookCard.dataset.selectBook);
        state.selectedTest = 1;
        state.selectedPassageId = null;
        renderCambridgeScreen();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const passageCefrBtn = e.target.closest('[data-passage-cefr]');
      if (passageCefrBtn) {
        state.passageCefrFilter = passageCefrBtn.dataset.passageCefr;
        renderPassageDetail();
        return;
      }

      const toggleAnsBtn = e.target.closest('[data-toggle-answers]');
      if (toggleAnsBtn) {
        state.showQuestionAnswers = !state.showQuestionAnswers;
        renderPassageDetail();
        return;
      }

      const jumpVocabEl = e.target.closest('[data-jump-vocab]');
      if (jumpVocabEl) {
        e.stopPropagation();
        jumpToVocabCard(jumpVocabEl.dataset.jumpVocab);
        return;
      }

      const syncSentEl = e.target.closest('.sync-sent[data-sync-idx]');
      if (syncSentEl) {
        e.stopPropagation();
        playSyncedSentence(Number(syncSentEl.dataset.syncIdx));
        return;
      }

      const clearLocateEl = e.target.closest('[data-clear-locate], .reader-focus-mark');
      if (clearLocateEl) {
        clearLocateInPassage();
        return;
      }

      const locateBtn = e.target.closest('[data-locate-text]');
      if (locateBtn) {
        locateInPassage(locateBtn.dataset.locateText);
        return;
      }

      const passageCard = e.target.closest('[data-open-passage]');
      if (passageCard) {
        state.selectedPassageId = passageCard.dataset.openPassage;
        state.passageSubTab = 'vocab';
        state.passageCefrFilter = 'all';
        state.readerFocusQuery = '';
        renderCambridgeScreen();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const bcBtn = e.target.closest('[data-bc]');
      if (bcBtn) {
        if (bcBtn.dataset.bc === 'books') {
          state.selectedBook = null;
          state.selectedPassageId = null;
        } else if (bcBtn.dataset.bc === 'book') {
          state.selectedPassageId = null;
        }
        renderCambridgeScreen();
      }
    });

    // Screen 2: Paraphrase filters
    document.getElementById('para-filter-topic').addEventListener('change', (e) => {
      state.paraTopicFilter = e.target.value;
      renderParaphrasesScreen();
    });
    document.getElementById('para-filter-book').addEventListener('change', (e) => {
      state.paraBookFilter = e.target.value;
      renderParaphrasesScreen();
    });
    const debouncedParaSearch = debounce(renderParaphrasesScreen, 120);
    document.getElementById('para-quick-search').addEventListener('input', (e) => {
      state.paraQuickSearch = e.target.value;
      debouncedParaSearch();
    });

    // Screen 3: Back buttons, Test tabs, Passage sub-tabs, Done toggle
    document.getElementById('btn-back-to-books').addEventListener('click', () => {
      state.selectedBook = null;
      state.selectedPassageId = null;
      renderCambridgeScreen();
    });

    document.getElementById('btn-back-to-book').addEventListener('click', () => {
      state.selectedPassageId = null;
      renderCambridgeScreen();
    });

    // Quick dropdown switchers (Cam / Test / Reading-Listening Part) in Passage Detail
    document.getElementById('passage-meta-badges').addEventListener('change', (e) => {
      const target = e.target;
      if (target.id === 'jump-book') {
        const bookNum = Number(target.value);
        const firstInBook = state.db.passages.find((item) => item.book === bookNum);
        if (firstInBook) {
          jumpToPassage(firstInBook.id, state.passageSubTab);
        }
      } else if (target.id === 'jump-test') {
        const testNum = Number(target.value);
        const firstInTest = state.db.passages.find(
          (item) => item.book === state.selectedBook && item.test === testNum
        );
        if (firstInTest) {
          jumpToPassage(firstInTest.id, state.passageSubTab);
        }
      } else if (target.id === 'jump-part') {
        const passageId = target.value;
        if (passageId) {
          jumpToPassage(passageId, state.passageSubTab);
        }
      }
    });

    document.getElementById('book-test-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.test-tab');
      if (!tab) return;
      state.selectedTest = Number(tab.dataset.test);
      renderBookDetail();
    });

    document.getElementById('passage-sub-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.sub-tab');
      if (!tab) return;
      state.passageSubTab = tab.dataset.tab;
      renderPassageDetail();
    });

    document.getElementById('btn-toggle-passage-done').addEventListener('click', () => {
      if (state.selectedPassageId) {
        togglePassageDone(state.selectedPassageId);
      }
    });

    async function enterStudyMode() {
      const p = state.passagesById.get(state.selectedPassageId);
      if (!p) return;
      if (!state.showReaderPane) {
        state.showReaderPane = true;
        renderPassageReader(p);
      }
      state.studyMode = true;
      document.body.classList.add('study-mode');

      try {
        const el = document.documentElement;
        if (!document.fullscreenElement) {
          if (el.requestFullscreen) {
            await el.requestFullscreen();
          } else if (el.webkitRequestFullscreen) {
            el.webkitRequestFullscreen();
          }
        }
      } catch (_) {
        // Fullscreen may not be supported (e.g. iOS Safari); CSS handles layout
      }
    }

    function exitStudyMode() {
      if (!state.studyMode && !document.body.classList.contains('study-mode')) return;
      state.studyMode = false;
      document.body.classList.remove('study-mode');

      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      } catch (_) {
        // ignore
      }
    }

    // Unified draggable divider between reading/transcript pane and vocab/paraphrase pane
    // Works on desktop (horizontal left/right), mobile normal view (vertical top/bottom),
    // and mobile study mode (vertical top/bottom). Saves ratio per mode in localStorage.
    const splitResizer = document.getElementById('split-resizer');
    if (splitResizer) {
      const ws = document.getElementById('passage-workspace');
      const STORAGE_KEYS = {
        desktop: 'ielts_kb_split_desktop',
        mobile: 'ielts_kb_split_mobile',
        study: 'ielts_kb_split_study',
      };

      const applyDesktopSplit = (pct) => {
        ws.style.setProperty('--split-left-fr', `${pct.toFixed(2)}fr`);
        ws.style.setProperty('--split-right-fr', `${(100 - pct).toFixed(2)}fr`);
      };
      const applyMobileSplit = (pct) => {
        ws.style.setProperty('--split-mobile-top', `${pct.toFixed(2)}%`);
      };
      const applyStudySplit = (pct) => {
        ws.style.setProperty('--study-top-fr', `${pct.toFixed(2)}fr`);
        ws.style.setProperty('--study-bottom-fr', `${(100 - pct).toFixed(2)}fr`);
      };

      // Restore saved ratios if present
      const savedDesktop = parseFloat(localStorage.getItem(STORAGE_KEYS.desktop));
      if (!Number.isNaN(savedDesktop) && savedDesktop >= 25 && savedDesktop <= 80) {
        applyDesktopSplit(savedDesktop);
      }
      const savedMobile = parseFloat(localStorage.getItem(STORAGE_KEYS.mobile));
      if (!Number.isNaN(savedMobile) && savedMobile >= 18 && savedMobile <= 82) {
        applyMobileSplit(savedMobile);
      }
      const savedStudy = parseFloat(localStorage.getItem(STORAGE_KEYS.study));
      if (!Number.isNaN(savedStudy) && savedStudy >= 15 && savedStudy <= 82) {
        applyStudySplit(savedStudy);
      }

      const getCurrentMode = () => {
        if (document.body.classList.contains('study-mode')) {
          // Màn hình máy tính: chia trái/phải như desktop; điện thoại dọc: chia trên/dưới
          return window.matchMedia('(min-width: 900px) and (orientation: landscape)').matches
            ? 'desktop'
            : 'study';
        }
        if (window.matchMedia('(max-width: 1080px)').matches) return 'mobile';
        return 'desktop';
      };

      const resetCurrentMode = () => {
        const mode = getCurrentMode();
        localStorage.removeItem(STORAGE_KEYS[mode]);
        if (mode === 'desktop') {
          ws.style.removeProperty('--split-left-fr');
          ws.style.removeProperty('--split-right-fr');
        } else if (mode === 'mobile') {
          ws.style.removeProperty('--split-mobile-top');
        } else {
          ws.style.removeProperty('--study-top-fr');
          ws.style.removeProperty('--study-bottom-fr');
        }
      };

      let dragging = false;
      let dragMode = 'desktop';
      let lastTapTime = 0;
      let pendingPct = null;
      let rafId = 0;

      const applyPendingPct = () => {
        rafId = 0;
        if (pendingPct === null) return;
        if (dragMode === 'desktop') applyDesktopSplit(pendingPct);
        else if (dragMode === 'mobile') applyMobileSplit(pendingPct);
        else applyStudySplit(pendingPct);
      };

      const updateAtPointer = (clientX, clientY) => {
        const rect = ws.getBoundingClientRect();
        if (dragMode === 'desktop') {
          if (rect.width <= 0) return;
          pendingPct = Math.min(80, Math.max(25, ((clientX - rect.left) / rect.width) * 100));
        } else if (dragMode === 'mobile') {
          if (rect.height <= 0) return;
          pendingPct = Math.min(82, Math.max(18, ((clientY - rect.top) / rect.height) * 100));
        } else {
          if (rect.height <= 0) return;
          pendingPct = Math.min(82, Math.max(15, ((clientY - rect.top) / rect.height) * 100));
        }
        if (!rafId) rafId = requestAnimationFrame(applyPendingPct);
      };

      splitResizer.addEventListener('pointerdown', (e) => {
        const now = Date.now();
        if (now - lastTapTime < 300) {
          resetCurrentMode();
          lastTapTime = 0;
          return;
        }
        lastTapTime = now;

        dragging = true;
        pendingPct = null;
        dragMode = getCurrentMode();
        splitResizer.classList.add('is-dragging');
        document.body.classList.add('is-resizing-split');
        if (splitResizer.setPointerCapture) {
          try {
            splitResizer.setPointerCapture(e.pointerId);
          } catch (_) {
            // ignore
          }
        }
        e.preventDefault();
      });

      splitResizer.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        updateAtPointer(e.clientX, e.clientY);
      });

      const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          applyPendingPct();
        }
        if (pendingPct !== null) {
          localStorage.setItem(STORAGE_KEYS[dragMode], pendingPct.toFixed(2));
          pendingPct = null;
        }
        splitResizer.classList.remove('is-dragging');
        document.body.classList.remove('is-resizing-split');
        if (splitResizer.releasePointerCapture) {
          try {
            splitResizer.releasePointerCapture(e.pointerId);
          } catch (_) {
            // ignore
          }
        }
      };

      splitResizer.addEventListener('pointerup', endDrag);
      splitResizer.addEventListener('pointercancel', endDrag);
    }

    const studyBtn = document.getElementById('btn-study-mode');
    if (studyBtn) {
      studyBtn.addEventListener('click', enterStudyMode);
    }

    const exitStudyBtn = document.getElementById('btn-exit-study-mode');
    if (exitStudyBtn) {
      exitStudyBtn.addEventListener('click', exitStudyMode);
    }

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && state.studyMode) {
        exitStudyMode();
      }
    });

    document.getElementById('btn-toggle-reader').addEventListener('click', () => {
      state.showReaderPane = !state.showReaderPane;
      const p = state.passagesById.get(state.selectedPassageId);
      if (p) renderPassageReader(p);
    });

    document.getElementById('toggle-reader-highlight').addEventListener('change', (e) => {
      state.highlightReaderVocab = e.target.checked;
      const p = state.passagesById.get(state.selectedPassageId);
      if (p) renderPassageReader(p);
    });

    // Context Modal events
    document.getElementById('modal-close').addEventListener('click', closeContextModal);
    document.getElementById('modal-cancel').addEventListener('click', closeContextModal);
    document.getElementById('context-modal').addEventListener('click', (e) => {
      if (e.target.id === 'context-modal') closeContextModal();
    });
    document.getElementById('modal-goto-passage').addEventListener('click', () => {
      const pid = state.modalPassageId;
      closeContextModal();
      if (pid) jumpToPassage(pid, 'vocab');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeContextModal();
        exitStudyMode();
      }
    });
  }

  // =========================================================
  // BOOTSTRAP
  // =========================================================

  function syncHeaderHeight() {
    const header = document.querySelector('.app-header');
    if (header) {
      document.documentElement.style.setProperty('--header-height', `${header.offsetHeight}px`);
    }
  }

  let resizeRaf = 0;
  function onWindowResize() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      syncHeaderHeight();
    });
  }

  function mergePresortedEntries(listA, listB) {
    const out = new Array(listA.length + listB.length);
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < listA.length && j < listB.length) {
      if (compareByCefrThenAlpha(listA[i], listB[j]) <= 0) {
        out[k++] = listA[i++];
      } else {
        out[k++] = listB[j++];
      }
    }
    while (i < listA.length) out[k++] = listA[i++];
    while (j < listB.length) out[k++] = listB[j++];
    return out;
  }

  function unpackCompactDb(rawDb) {
    if (rawDb.v !== 2) {
      // Backwards compatibility with legacy v1 db.json
      const passagesById = new Map((rawDb.passages || []).map((p) => [p.id, p]));
      const hydrateOccurrences = (list) => {
        for (const item of list || []) {
          for (const occ of item.occurrences || []) {
            if (occ.book == null) {
              const meta = passagesById.get(occ.passage_id);
              if (meta) {
                occ.book = meta.book;
                occ.test = meta.test;
                occ.skill = meta.skill;
                occ.part = meta.part;
                occ.title = meta.title;
              }
            }
          }
        }
      };
      hydrateOccurrences(rawDb.vocab);
      hydrateOccurrences(rawDb.phrasal_verbs);
      for (const item of rawDb.paraphrases || []) {
        if (item.book == null) {
          const meta = passagesById.get(item.passage_id);
          if (meta) {
            item.book = meta.book;
            item.test = meta.test;
            item.skill = meta.skill;
            item.part = meta.part;
            item.title = meta.title;
          }
        }
        item._searchHaystack = `${item.in_question} ${item.in_passage} ${item.title} ${item.question_num} ${(item.topics || []).join(' ')}`.toLowerCase();
      }
      state.paraphrasesLoaded = true;
      return {
        db: rawDb,
        passagesById,
        allEntries: [...(rawDb.vocab || []), ...(rawDb.phrasal_verbs || [])].sort(
          compareByCefrThenAlpha
        ),
      };
    }

    const topicDict = Array.isArray(rawDb.topics) ? rawDb.topics : FIXED_TOPICS;
    const cefrDict = ['B1', 'B2', 'C1', 'C2'];
    const foundInDict = ['passage', 'question', 'both'];

    const passages = (rawDb.passages || []).map((p) => ({
      ...p,
      topics: (p.topics || []).map((ti) => topicDict[ti]).filter(Boolean),
    }));
    const passagesById = new Map(passages.map((p) => [p.id, p]));

    const decodeOccs = (rawOccs) => {
      const len = rawOccs ? rawOccs.length : 0;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        const entry = rawOccs[i];
        const isArr = Array.isArray(entry);
        const pIdx = isArr ? entry[0] : entry;
        const fCode = isArr ? entry[1] : 0;
        const meta = passages[pIdx];
        out[i] = meta
          ? {
              passage_id: meta.id,
              found_in: foundInDict[fCode] || 'passage',
              book: meta.book,
              test: meta.test,
              skill: meta.skill,
              part: meta.part,
              title: meta.title,
            }
          : { passage_id: '', found_in: 'passage' };
      }
      return out;
    };

    const rawVocab = rawDb.vocab || [];
    const vocab = new Array(rawVocab.length);
    for (let i = 0; i < rawVocab.length; i++) {
      const r = rawVocab[i];
      const word = r[0];
      vocab[i] = {
        key: r[8] || word.toLowerCase(),
        type: 'vocab',
        word,
        ipa: r[1] || '',
        pos: r[2] || '',
        cefr: cefrDict[r[3]] || 'B2',
        topics: (r[4] || []).map((ti) => topicDict[ti]).filter(Boolean),
        meaning_vi: r[5] || '',
        word_family: r[6] || [],
        occurrences: decodeOccs(r[7]),
      };
    }

    const rawPv = rawDb.phrasal_verbs || [];
    const phrasal_verbs = new Array(rawPv.length);
    for (let i = 0; i < rawPv.length; i++) {
      const r = rawPv[i];
      const phrase = r[0];
      phrasal_verbs[i] = {
        key: r[5] || phrase.toLowerCase(),
        type: 'phrasal_verb',
        phrase,
        cefr: cefrDict[r[1]] || 'B1',
        topics: (r[2] || []).map((ti) => topicDict[ti]).filter(Boolean),
        meaning_vi: r[3] || '',
        occurrences: decodeOccs(r[4]),
      };
    }

    const db = {
      generated_at: rawDb.generated_at,
      stats: rawDb.stats,
      _topicDict: topicDict,
      passages,
      vocab,
      phrasal_verbs,
      paraphrases: [],
    };
    state.paraphrasesLoaded = false;

    return {
      db,
      passagesById,
      allEntries: mergePresortedEntries(vocab, phrasal_verbs),
    };
  }

  async function init() {
    syncHeaderHeight();
    syncAccentUI();
    window.addEventListener('resize', onWindowResize, { passive: true });
    loadProgress();
    bindEvents();

    const loadingEl = document.getElementById('app-loading');
    const errorEl = document.getElementById('app-error');

    try {
      const res = await (window.__dbPromise || fetch('./data/db.json'));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawDb = await res.json();

      const unpacked = unpackCompactDb(rawDb);
      state.db = unpacked.db;
      state.passagesById = unpacked.passagesById;
      state.allEntries = unpacked.allEntries;

      state.entriesByKey = new Map(state.allEntries.map((e) => [`${e.type}|${e.key}`, e]));
      state.passageEntryKeyMap = new Map();
      for (let i = 0; i < state.allEntries.length; i++) {
        const e = state.allEntries[i];
        const termLower = (e.word || e.phrase || '').toLowerCase().trim();
        const occs = e.occurrences || [];
        for (let j = 0; j < occs.length; j++) {
          const mapKey = `${e.type}|${occs[j].passage_id}|${termLower}`;
          if (!state.passageEntryKeyMap.has(mapKey)) {
            state.passageEntryKeyMap.set(mapKey, e.key);
          }
        }
      }

      state.topicCounts = new Map();
      FIXED_TOPICS.forEach((t) => state.topicCounts.set(t, 0));
      for (let i = 0; i < state.allEntries.length; i++) {
        const topics = state.allEntries[i].topics || [];
        for (let j = 0; j < topics.length; j++) {
          const topic = topics[j];
          if (state.topicCounts.has(topic)) {
            state.topicCounts.set(topic, state.topicCounts.get(topic) + 1);
          }
        }
      }

      syncNavQuickJump();
      populatePassageFilters();
      populateFrequencyFilter();
      populateParaphraseFilters();
      setupListeningAudioPlayer();
      loadingEl.classList.add('hidden');
      renderAll();

      // Build normalized search index during idle time so first keystroke is instant
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => ensureSearchIndex(), { timeout: 1500 });
      }
    } catch (err) {
      console.error('Lỗi tải data/db.json:', err);
      loadingEl.classList.add('hidden');
      errorEl.classList.remove('hidden');
    }
  }

  init();
})();
