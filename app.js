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
  const EN_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });
  const TOPIC_BIT = new Map(FIXED_TOPICS.map((t, i) => [t, 1 << i]));
  const NON_ASCII_RE = /[^\x00-\x7f]/;

  function compareByCefrThenAlpha(a, b) {
    const rankA = CEFR_RANK[String(a.cefr || 'B2').toUpperCase()] || 99;
    const rankB = CEFR_RANK[String(b.cefr || 'B2').toUpperCase()] || 99;
    if (rankA !== rankB) return rankA - rankB;
    const nameA = a.word || a.phrase || '';
    const nameB = b.word || b.phrase || '';
    return EN_COLLATOR.compare(nameA, nameB);
  }

  const state = {
    db: null,
    allEntries: [], // merged vocab + phrasal verbs for Screen 1
    entriesByKey: new Map(), // O(1) lookup by `${type}|${key}`
    passageEntryKeyMap: new Map(), // O(1) lookup `${type}|${passage_id}|${termLower}` -> sense key (multi-sense only)
    occContextCache: new Map(), // cached passage context strings for modal without mutating pooled occ objects
    topicCounts: new Map(), // precomputed once at startup
    passagesById: new Map(),
    passagePromises: new Map(), // lazy-load cache for full passage JSON
    paraphrasesLoaded: false,
    paraphrasesPromise: null,
    searchIndexed: false,
    dirtyScreens: { topics: true, paraphrases: true, cambridge: true, writing: true, speaking: true, bookmarks: true },
    writingLoaded: false,
    writingPromise: null,
    writingItems: [],
    writingById: new Map(),
    writingTaskFilter: 'all',
    writingTypeFilters: new Set(),
    writingBookFilter: 'all',
    writingSearch: '',
    selectedWritingId: null,
    writingSubTab: 'sample', // 'sample' | 'practice'
    speakingLoaded: false,
    speakingPromise: null,
    speakingItems: [],
    speakingById: new Map(),
    speakingPartFilter: 'all',
    speakingBookFilter: 'all',
    speakingSearch: '',
    selectedSpeakingId: null,
    speakingTimerId: null,
    speakingTimerSec: 0,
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
      savedSentences: new Map(),
      vocabSrs: {},
      vocabNotes: {},
    },
    vocabExtra: {},
    activeScreen: 'cambridge', // 'topics' | 'paraphrases' | 'cambridge' | 'writing' | 'speaking' | 'bookmarks'
    globalSearch: '',
    // Screen 4 (Review: SRS Vocab + Bookmarked Sentences)
    reviewSubTab: 'vocab_srs', // 'vocab_srs' | 'sentences'
    srs: {
      mode: 'flashcard', // 'flashcard' | 'cloze' | 'audio'
      scope: 'due', // 'due' | 'all_flagged' | 'listening' | 'reading'
      bookFilter: 'all',
      testFilter: 'all',
      partFilter: 'all',
      queue: [],
      idx: 0,
      revealed: false,
      typedVal: '',
      checkResult: null, // null | 'correct' | 'wrong'
      sessionDone: 0,
      queueDirty: true,
    },
    qvp: { type: 'vocab', key: '', word: '' },
    bmSkillFilter: 'all',
    bmStatusFilter: 'unresolved',
    bmBookFilter: 'all',
    bmTestFilter: 'all',
    bmPartFilter: 'all',
    bmQuickSearch: '',
    bmClip: { activeId: '', start: 0, end: 0, loop: false, speed: 1 },
    sentenceMarkMode: false,
    playMarkedOnly: false,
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
    bookSortOrder: localStorage.getItem('ielts_kb_book_sort_v1') || 'desc', // 'desc' (21->1) | 'asc' (1->21)
    cmdPalette: { open: false, scope: 'all', query: '', items: [], activeIdx: 0 },
    lastActivePassageId: null,
    lastActivePassageTab: 'vocab',
    lastActiveKind: 'passage', // 'passage' | 'writing'
    portalDismissed: false,
    passageSubTab: 'vocab', // 'vocab' | 'phrasal_verbs' | 'questions' | 'paraphrases'
    passageCefrFilter: 'all',
    showReaderPane: true,
    hideTranscriptText: false,
    guidedMode: false,
    studyMode: false,
    highlightReaderVocab: true,
    readerSearch: { passageId: '', query: '', marks: [], activeIdx: -1 },
    quizByPassage: {},
    readerFocusQuery: '',
    showQuestionAnswers: true,
    speechAccent: localStorage.getItem('ielts_kb_accent') || 'en-GB',
    // Listening audio player state
    audio: {
      passageId: null,
      activeSyncIdx: -1,
      loopSentence: false,
      autoScroll: true,
      wasViewingListening: false,
      lockIdx: -1,
      lockUntil: 0,
      rafId: 0,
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
        p.questions_html = typeof full.questions_html === 'string' ? full.questions_html : '';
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
        p.guided_highlights = Array.isArray(full.guided_highlights) ? full.guided_highlights : [];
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
    const s = String(str || '');
    if (!NON_ASCII_RE.test(s)) return s.toLowerCase().trim();
    return s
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
      if (Array.isArray(parsed.savedSentences)) {
        state.progress.savedSentences = new Map();
        for (const item of parsed.savedSentences) {
          if (item && item.id) state.progress.savedSentences.set(item.id, item);
        }
      }
      if (parsed.vocabSrs && typeof parsed.vocabSrs === 'object') {
        state.progress.vocabSrs = { ...parsed.vocabSrs };
      }
      if (parsed.vocabNotes && typeof parsed.vocabNotes === 'object') {
        state.progress.vocabNotes = { ...parsed.vocabNotes };
      }
    } catch (err) {
      console.warn('Không thể đọc tiến độ từ localStorage:', err);
    }
  }

  const SYNC_PIN_KEY = 'ielts_kb_sync_pin_v1';
  const syncState = {
    enabled: false,
    locked: false,
    timer: null,
    lastPullAt: 0,
    isApplyingRemote: false,
  };

  function getSavedSyncPin() {
    try { return localStorage.getItem(SYNC_PIN_KEY) || ''; } catch (_) { return ''; }
  }

  function setSavedSyncPin(pin) {
    try {
      if (pin) localStorage.setItem(SYNC_PIN_KEY, pin);
      else localStorage.removeItem(SYNC_PIN_KEY);
    } catch (_) {}
  }

  function setSyncPill(mode, text) {
    const el = document.getElementById('sync-status-pill');
    if (!el) return;
    if (mode === 'hidden') {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden', 'is-saving', 'is-locked', 'is-error');
    if (mode === 'saving') el.classList.add('is-saving');
    else if (mode === 'locked') el.classList.add('is-locked');
    else if (mode === 'error') el.classList.add('is-error');
    el.textContent = text;
  }

  const QUIZ_SCORES_STORAGE_KEY = 'ielts_kb_quiz_scores_v1';
  const AI_HISTORY_STORAGE = 'ielts_kb_ai_history_v1';
  const AI_PROFILE_STORAGE = 'ielts_kb_ai_profile_v1';

  function loadJsonStorageObj(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function loadAllQuizAnswersRaw() {
    return loadJsonStorageObj(QUIZ_STORAGE_KEY);
  }

  function loadAllQuizScores() {
    return loadJsonStorageObj(QUIZ_SCORES_STORAGE_KEY);
  }

  function savePassageQuizScore(passageId, correct, total) {
    if (!passageId || !total || total <= 0) return;
    const all = loadAllQuizScores();
    const prev = all[passageId];
    const prevBest = prev && typeof prev.bestCorrect === 'number' ? prev.bestCorrect : -1;
    all[passageId] = {
      correct,
      total,
      bestCorrect: Math.max(prevBest, correct),
      updatedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(QUIZ_SCORES_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
    scheduleServerSync();
  }

  function clearPassageQuizScore(passageId) {
    if (!passageId) return;
    const all = loadAllQuizScores();
    if (Object.prototype.hasOwnProperty.call(all, passageId)) {
      delete all[passageId];
      try {
        localStorage.setItem(QUIZ_SCORES_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {}
      scheduleServerSync();
    }
  }

  function estimateIeltsBand(correct, total, skill) {
    if (!total || total <= 0) return null;
    const scaled = Math.round((correct / total) * 40);
    const isListening = String(skill || '').toLowerCase() === 'listening';
    // Official IELTS Listening & Academic Reading band conversion thresholds (out of 40)
    const table = isListening
      ? [
          [39, 9.0], [37, 8.5], [35, 8.0], [32, 7.5], [30, 7.0],
          [26, 6.5], [23, 6.0], [18, 5.5], [16, 5.0], [13, 4.5],
          [10, 4.0], [6, 3.5], [4, 3.0],
        ]
      : [
          [39, 9.0], [37, 8.5], [35, 8.0], [33, 7.5], [30, 7.0],
          [27, 6.5], [23, 6.0], [19, 5.5], [15, 5.0], [13, 4.5],
          [10, 4.0], [8, 3.5], [6, 3.0],
        ];
    for (const [minScore, band] of table) {
      if (scaled >= minScore) return band.toFixed(1);
    }
    return '2.5';
  }

  function buildProgressPayload() {
    return {
      version: 3,
      updated_at: new Date().toISOString(),
      masteredVocab: Array.from(state.progress.masteredVocab),
      masteredCollocations: Array.from(state.progress.masteredCollocations),
      masteredPhrasalVerbs: Array.from(state.progress.masteredPhrasalVerbs),
      completedPassages: Array.from(state.progress.completedPassages),
      flaggedVocab: Array.from(state.progress.flaggedVocab),
      flaggedCollocations: Array.from(state.progress.flaggedCollocations),
      flaggedPhrasalVerbs: Array.from(state.progress.flaggedPhrasalVerbs),
      flaggedQuestions: Array.from(state.progress.flaggedQuestions),
      savedSentences: Array.from(state.progress.savedSentences.values()),
      vocabSrs: state.progress.vocabSrs || {},
      vocabNotes: state.progress.vocabNotes || {},
      quizAnswers: loadAllQuizAnswersRaw(),
      quizScores: loadAllQuizScores(),
      writingDrafts: loadJsonStorageObj('ielts_kb_writing_drafts_v1'),
      speakingNotes: loadJsonStorageObj('ielts_kb_speaking_notes_v1'),
      aiChatHistory: loadJsonStorageObj(AI_HISTORY_STORAGE),
      aiLearnerProfile: (localStorage.getItem(AI_PROFILE_STORAGE) || '').trim(),
    };
  }

  function hasAnyLocalProgress(payload) {
    return (
      (payload.masteredVocab && payload.masteredVocab.length > 0) ||
      (payload.masteredPhrasalVerbs && payload.masteredPhrasalVerbs.length > 0) ||
      (payload.completedPassages && payload.completedPassages.length > 0) ||
      (payload.flaggedVocab && payload.flaggedVocab.length > 0) ||
      (payload.flaggedQuestions && payload.flaggedQuestions.length > 0) ||
      (payload.savedSentences && payload.savedSentences.length > 0) ||
      (payload.quizAnswers && Object.keys(payload.quizAnswers).length > 0) ||
      (payload.quizScores && Object.keys(payload.quizScores).length > 0) ||
      (payload.writingDrafts && Object.keys(payload.writingDrafts).length > 0) ||
      (payload.speakingNotes && Object.keys(payload.speakingNotes).length > 0) ||
      (payload.aiChatHistory && Object.keys(payload.aiChatHistory).length > 0)
    );
  }

  function applyProgressPayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return;
    syncState.isApplyingRemote = true;
    try {
      state.progress.masteredVocab = migrateVocabKeys(parsed.masteredVocab || []);
      state.progress.masteredCollocations = new Set(parsed.masteredCollocations || []);
      state.progress.masteredPhrasalVerbs = new Set(parsed.masteredPhrasalVerbs || []);
      state.progress.completedPassages = new Set(parsed.completedPassages || []);
      state.progress.flaggedVocab = migrateVocabKeys(parsed.flaggedVocab || []);
      state.progress.flaggedCollocations = new Set(parsed.flaggedCollocations || []);
      state.progress.flaggedPhrasalVerbs = new Set(parsed.flaggedPhrasalVerbs || []);
      state.progress.flaggedQuestions = new Set(parsed.flaggedQuestions || []);
      state.progress.savedSentences = new Map();
      if (Array.isArray(parsed.savedSentences)) {
        for (const item of parsed.savedSentences) {
          if (item && item.id) state.progress.savedSentences.set(item.id, item);
        }
      }
      state.progress.vocabSrs =
        parsed.vocabSrs && typeof parsed.vocabSrs === 'object' ? { ...parsed.vocabSrs } : {};
      state.progress.vocabNotes =
        parsed.vocabNotes && typeof parsed.vocabNotes === 'object' ? { ...parsed.vocabNotes } : {};
      state.srs.queueDirty = true;
      if (parsed.quizAnswers && typeof parsed.quizAnswers === 'object') {
        try {
          localStorage.setItem(QUIZ_STORAGE_KEY, JSON.stringify(parsed.quizAnswers));
        } catch (_) {}
        // Refresh cached in-memory quiz answers
        for (const [pid, ans] of Object.entries(parsed.quizAnswers)) {
          if (state.quizByPassage[pid]) {
            state.quizByPassage[pid].answers = { ...(ans || {}) };
          }
        }
      }
      if (parsed.quizScores && typeof parsed.quizScores === 'object') {
        try {
          localStorage.setItem(QUIZ_SCORES_STORAGE_KEY, JSON.stringify(parsed.quizScores));
        } catch (_) {}
      }
      if (parsed.writingDrafts && typeof parsed.writingDrafts === 'object') {
        try {
          localStorage.setItem('ielts_kb_writing_drafts_v1', JSON.stringify(parsed.writingDrafts));
        } catch (_) {}
      }
      if (parsed.speakingNotes && typeof parsed.speakingNotes === 'object') {
        try {
          localStorage.setItem('ielts_kb_speaking_notes_v1', JSON.stringify(parsed.speakingNotes));
        } catch (_) {}
      }
      if (parsed.aiChatHistory && typeof parsed.aiChatHistory === 'object') {
        try {
          localStorage.setItem(AI_HISTORY_STORAGE, JSON.stringify(parsed.aiChatHistory));
        } catch (_) {}
        if (typeof aiState !== 'undefined' && aiState.hydrateHistory) {
          aiState.hydrateHistory();
          if (aiState.open && aiState.rerender) aiState.rerender();
        }
      }
      if (typeof parsed.aiLearnerProfile === 'string') {
        try {
          if (parsed.aiLearnerProfile.trim()) localStorage.setItem(AI_PROFILE_STORAGE, parsed.aiLearnerProfile.trim());
          else localStorage.removeItem(AI_PROFILE_STORAGE);
        } catch (_) {}
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
      } catch (_) {}
    } finally {
      syncState.isApplyingRemote = false;
    }
  }

  async function syncPushToServer() {
    if (!syncState.enabled || syncState.locked || syncState.isApplyingRemote) return;
    setSyncPill('saving', '⏳ Đang lưu...');
    try {
      const headers = { 'Content-Type': 'application/json' };
      const pin = getSavedSyncPin();
      if (pin) headers['X-Sync-Pin'] = pin;
      const res = await fetch('./api/progress', {
        method: 'PUT',
        headers,
        body: JSON.stringify(buildProgressPayload()),
      });
      if (res.status === 401) {
        syncState.locked = true;
        setSyncPill('locked', '🔒 Nhập mã đồng bộ');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSyncPill('synced', '☁️ Đã đồng bộ');
    } catch (_) {
      setSyncPill('error', '⚠ Lỗi lưu server');
    }
  }

  function scheduleServerSync() {
    if (!syncState.enabled || syncState.locked || syncState.isApplyingRemote) return;
    setSyncPill('saving', '⏳ Đang lưu...');
    if (syncState.timer) clearTimeout(syncState.timer);
    syncState.timer = setTimeout(() => {
      syncState.timer = null;
      syncPushToServer();
    }, 400);
  }

  async function syncPullFromServer({ silent = true } = {}) {
    try {
      const headers = {};
      const pin = getSavedSyncPin();
      if (pin) headers['X-Sync-Pin'] = pin;
      const res = await fetch('./api/progress', { method: 'GET', headers, cache: 'no-store' });
      if (res.status === 404 || res.status === 405) {
        // Static hosting (e.g. GitHub Pages) without backend API
        syncState.enabled = false;
        setSyncPill('hidden');
        return;
      }
      if (res.status === 401) {
        syncState.enabled = true;
        syncState.locked = true;
        setSyncPill('locked', '🔒 Nhập mã đồng bộ');
        if (!silent) showToast('Server yêu cầu mã đồng bộ (SYNC_PIN). Hãy bấm nút "🔒 Nhập mã đồng bộ" trên thanh trên.');
        return;
      }
      if (!res.ok) return;

      const json = await res.json();
      syncState.enabled = true;
      syncState.locked = false;
      syncState.lastPullAt = Date.now();

      if (json && json.exists && json.data) {
        applyProgressPayload(json.data);
        state.lastReaderKey = '';
        renderAll();
        setSyncPill('synced', '☁️ Đã đồng bộ');
      } else {
        // Server file does not exist yet: migrate existing localStorage data up to server
        const localPayload = buildProgressPayload();
        if (hasAnyLocalProgress(localPayload)) {
          await syncPushToServer();
        } else {
          setSyncPill('synced', '☁️ Đã đồng bộ');
        }
      }
    } catch (_) {
      // Offline or static file:// mode
      syncState.enabled = false;
      setSyncPill('hidden');
    }
  }

  function saveProgress() {
    const payload = buildProgressPayload();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('Không thể lưu tiến độ vào localStorage:', err);
    }
    scheduleServerSync();
  }

  function exportProgress() {
    const payload = {
      ...buildProgressPayload(),
      exported_at: new Date().toISOString(),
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
    showToast('Đã xuất đầy đủ tiến độ (từ vựng, SRS, bài làm, Writing & Speaking) ra JSON.');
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
          !Array.isArray(parsed.completedPassages) &&
          !(parsed.quizAnswers && typeof parsed.quizAnswers === 'object')
        ) {
          throw new Error('Định dạng JSON không hợp lệ.');
        }
        if (!window.confirm('Nhập file JSON sẽ ghi đè toàn bộ tiến độ học hiện tại. Bạn có chắc chắn muốn tiếp tục không?')) {
          return;
        }
        applyProgressPayload(parsed);
        saveProgress();
        renderAll();
        showToast('Đã nhập toàn bộ tiến độ học thành công!');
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
      if (!window.confirm('Bạn có chắc chắn muốn bỏ lưu (xóa từ này khỏi danh sách ôn tập ★) không?')) {
        return false;
      }
      set.delete(key);
    } else {
      set.add(key);
    }
    state.srs.queueDirty = true;
    state.dirtyScreens.bookmarks = true;
    saveProgress();
    updateHeaderStats();

    if (type === 'vocab') {
      const flaggedNow = set.has(key);
      document
        .querySelectorAll(`#passage-reader-body .reader-hl-vocab[data-jump-vocab="${CSS.escape(key)}"]`)
        .forEach((el) => el.classList.toggle('is-flagged-vocab', flaggedNow));
    }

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
      if (!window.confirm('Bạn có chắc chắn muốn bỏ đánh dấu lưu ý câu hỏi này không?')) {
        return;
      }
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
    const navParaCountEl = document.getElementById('nav-count-paraphrases');
    if (navParaCountEl) {
      const totalParas =
        state.db.stats && typeof state.db.stats.total_paraphrases === 'number'
          ? state.db.stats.total_paraphrases
          : (state.db.paraphrases || []).length;
      navParaCountEl.textContent = String(totalParas);
    }
    document.getElementById('nav-count-passages').textContent = String(totalPassages);
    const bmCountEl = document.getElementById('nav-count-bookmarks');
    let unresolvedSents = 0;
    for (const item of state.progress.savedSentences.values()) {
      if (!item.resolved) unresolvedSents++;
    }
    const dueVocab = getDueSrsEntries('due').length;
    const rvSentEl = document.getElementById('rv-count-sentences');
    if (rvSentEl) rvSentEl.textContent = String(unresolvedSents);
    const rvVocabEl = document.getElementById('rv-count-vocab');
    if (rvVocabEl) rvVocabEl.textContent = String(dueVocab);
    const totalReviewDue = unresolvedSents + dueVocab;
    if (bmCountEl) {
      bmCountEl.textContent = String(totalReviewDue);
    }
    const mobileBmBadge = document.getElementById('mobile-nav-count-bookmarks');
    if (mobileBmBadge) {
      mobileBmBadge.textContent = totalReviewDue > 99 ? '99+' : String(totalReviewDue);
      mobileBmBadge.classList.toggle('hidden', totalReviewDue === 0);
    }
  }

  const LAST_PASSAGE_KEY = 'ielts_kb_last_passage_v1';

  function rememberActivePassage(passageId, subTab) {
    if (!passageId) return;
    state.lastActivePassageId = passageId;
    state.lastActiveKind = 'passage';
    state.lastActivePassageTab = subTab || state.passageSubTab || 'vocab';
    state.portalDismissed = false;
    try {
      localStorage.setItem(
        LAST_PASSAGE_KEY,
        JSON.stringify({ id: passageId, kind: 'passage', tab: state.lastActivePassageTab })
      );
    } catch (_) {}
    syncReturnPassagePortal();
  }

  function rememberActiveWriting(writingId, subTab) {
    if (!writingId) return;
    state.lastActivePassageId = writingId;
    state.lastActiveKind = 'writing';
    state.lastActivePassageTab = subTab || state.writingSubTab || 'sample';
    state.portalDismissed = false;
    try {
      localStorage.setItem(
        LAST_PASSAGE_KEY,
        JSON.stringify({ id: writingId, kind: 'writing', tab: state.lastActivePassageTab })
      );
    } catch (_) {}
    syncReturnPassagePortal();
  }

  function rememberActiveSpeaking(speakingId) {
    if (!speakingId) return;
    state.lastActivePassageId = speakingId;
    state.lastActiveKind = 'speaking';
    state.lastActivePassageTab = 'speaking';
    state.portalDismissed = false;
    try {
      localStorage.setItem(
        LAST_PASSAGE_KEY,
        JSON.stringify({ id: speakingId, kind: 'speaking', tab: 'speaking' })
      );
    } catch (_) {}
    syncReturnPassagePortal();
  }

  function loadRememberedPassage() {
    try {
      const raw = localStorage.getItem(LAST_PASSAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.id) return;
      if (parsed.kind === 'writing') {
        state.lastActivePassageId = parsed.id;
        state.lastActiveKind = 'writing';
        state.lastActivePassageTab = parsed.tab || 'sample';
      } else if (parsed.kind === 'speaking') {
        state.lastActivePassageId = parsed.id;
        state.lastActiveKind = 'speaking';
        state.lastActivePassageTab = 'speaking';
      } else if (state.passagesById.has(parsed.id)) {
        state.lastActivePassageId = parsed.id;
        state.lastActiveKind = 'passage';
        state.lastActivePassageTab = parsed.tab || 'vocab';
      }
    } catch (_) {}
  }

  function isViewingListeningPassage() {
    if (state.activeScreen !== 'cambridge' || !state.selectedPassageId) return false;
    const camScreen = document.getElementById('screen-cambridge');
    const passageView = document.getElementById('cam-passage-detail-view');
    const bar = document.getElementById('listening-audio-bar');
    if (!camScreen || camScreen.classList.contains('hidden')) return false;
    if (!passageView || passageView.classList.contains('hidden')) return false;
    if (!bar || bar.classList.contains('hidden')) return false;
    const p = state.passagesById.get(state.selectedPassageId);
    return Boolean(p && String(p.skill || '').toLowerCase() === 'listening' && (p.has_audio || p.audio));
  }

  function isListeningPortalVisible() {
    const portal = document.getElementById('return-passage-portal');
    const audioControls = document.getElementById('return-portal-audio-controls');
    if (!portal || portal.classList.contains('hidden')) return false;
    if (!audioControls || audioControls.classList.contains('hidden')) return false;
    if (state.portalDismissed || state.lastActiveKind !== 'passage' || !state.lastActivePassageId) return false;
    const p = state.passagesById.get(state.lastActivePassageId);
    return Boolean(p && String(p.skill || '').toLowerCase() === 'listening' && (p.has_audio || p.audio));
  }

  function enforceListeningAudioPolicy() {
    const viewingNow = isViewingListeningPassage();
    const portalVisible = isListeningPortalVisible();
    if ((state.audio.wasViewingListening && !viewingNow) || (!viewingNow && !portalVisible)) {
      stopListeningAudio();
      syncPortalAudioUI();
    }
    state.audio.wasViewingListening = viewingNow;
  }

  function syncReturnPassagePortal() {
    const portal = document.getElementById('return-passage-portal');
    if (!portal) {
      enforceListeningAudioPolicy();
      return;
    }

    const pid = state.lastActivePassageId;
    const iconEl = document.getElementById('return-portal-icon');
    const labelEl = document.getElementById('return-portal-label');
    const mainBtn = document.getElementById('btn-return-passage');
    const audioControls = document.getElementById('return-portal-audio-controls');

    if (state.lastActiveKind === 'writing') {
      const w = pid ? state.writingById.get(pid) : null;
      const isViewingThisWriting =
        state.activeScreen === 'writing' && state.selectedWritingId === pid;
      if (!w || isViewingThisWriting || state.portalDismissed) {
        portal.classList.add('hidden');
        enforceListeningAudioPolicy();
        return;
      }
      if (iconEl) iconEl.textContent = '✍️';
      if (labelEl) {
        labelEl.textContent = `Cam ${w.book} • T${w.test} • W${w.task} — ${w.title}`;
      }
      if (mainBtn) {
        mainBtn.title = `Quay lại ngay: Cam ${w.book} Test ${w.test} Writing Task ${w.task} — ${w.title}`;
      }
      if (audioControls) audioControls.classList.add('hidden');
      portal.classList.remove('hidden');
      enforceListeningAudioPolicy();
      return;
    }

    if (state.lastActiveKind === 'speaking') {
      const s = pid ? state.speakingById.get(pid) : null;
      const isViewingThisSpeaking =
        state.activeScreen === 'speaking' && state.selectedSpeakingId === pid;
      if (!s || isViewingThisSpeaking || state.portalDismissed) {
        portal.classList.add('hidden');
        enforceListeningAudioPolicy();
        return;
      }
      if (iconEl) iconEl.textContent = '🗣️';
      if (labelEl) {
        labelEl.textContent = `Cam ${s.book} • T${s.test} • S${s.part} — ${s.title}`;
      }
      if (mainBtn) {
        mainBtn.title = `Quay lại ngay: Cam ${s.book} Test ${s.test} Speaking Part ${s.part} — ${s.title}`;
      }
      if (audioControls) audioControls.classList.add('hidden');
      portal.classList.remove('hidden');
      enforceListeningAudioPolicy();
      return;
    }

    const p = pid ? state.passagesById.get(pid) : null;
    const isViewingThisPassage =
      state.activeScreen === 'cambridge' && state.selectedPassageId === pid;

    if (!p || isViewingThisPassage || state.portalDismissed) {
      portal.classList.add('hidden');
      enforceListeningAudioPolicy();
      return;
    }

    const isListening = String(p.skill || '').toLowerCase() === 'listening';

    if (iconEl) iconEl.textContent = isListening ? '🎧' : '📖';
    if (labelEl) {
      const shortPart = isListening
        ? p.part.replace(/^Part\s*/i, 'L')
        : p.part.replace(/^Passage\s*/i, 'R');
      labelEl.textContent = `Cam ${p.book} • T${p.test} • ${shortPart} — ${p.title}`;
    }
    if (mainBtn) {
      mainBtn.title = `Quay lại ngay: Cam ${p.book} Test ${p.test} ${p.part} — ${p.title}`;
    }

    if (audioControls) {
      const hasAudio = isListening && Boolean(p.has_audio || p.audio);
      audioControls.classList.toggle('hidden', !hasAudio);
      if (hasAudio) syncPortalAudioUI();
    }
    portal.classList.remove('hidden');
    enforceListeningAudioPolicy();
  }

  function syncPortalAudioUI() {
    const audioEl = document.getElementById('listening-audio-el');
    const playBtn = document.getElementById('portal-audio-play');
    const timeEl = document.getElementById('portal-audio-time');
    if (!audioEl || !playBtn) return;
    const isSameLoaded = state.audio.passageId === state.lastActivePassageId;
    playBtn.textContent = isSameLoaded && !audioEl.paused ? '⏸' : '▶';
    if (timeEl) {
      if (isSameLoaded && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        timeEl.textContent = `${formatAudioTime(audioEl.currentTime || 0)}/${formatAudioTime(audioEl.duration)}`;
      } else {
        timeEl.textContent = '0:00';
      }
    }
  }

  function switchScreen(screenName, forceRender = false) {
    state.activeScreen = screenName;
    document.body.classList.toggle('is-topics-screen', screenName === 'topics');
    requestAnimationFrame(syncHeaderHeight);
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.screen === screenName);
    });
    document.querySelectorAll('#mobile-bottom-nav .mobile-nav-item').forEach((btn) => {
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
      syncReturnPassagePortal();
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
    } else if (screenName === 'writing') {
      renderWritingScreen();
    } else if (screenName === 'speaking') {
      renderSpeakingScreen();
    } else if (screenName === 'bookmarks') {
      renderBookmarksScreen();
    }
    syncReturnPassagePortal();
    syncAiDrawerIfOpen();
    recordNavHistory();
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
    const camNum = state.camFilter !== 'all' ? Number(state.camFilter) : 0;
    const testNum = state.testFilter !== 'all' ? Number(state.testFilter) : 0;
    const partTarget = state.partFilter;
    const topicBit = state.topicFilter !== 'all' ? (TOPIC_BIT.get(state.topicFilter) || 0) : 0;
    const minFreq =
      !ignoreFreq && state.freqFilter.startsWith('gte') ? Number(state.freqFilter.slice(3)) : 0;

    const matched = [];
    const scored = normQ ? [] : null;

    for (let i = 0; i < state.allEntries.length; i++) {
      const entry = state.allEntries[i];
      if (state.topicFilter !== 'all') {
        if (topicBit && entry._topicMask !== undefined) {
          if ((entry._topicMask & topicBit) === 0) continue;
        } else if (!(entry.topics || []).includes(state.topicFilter)) {
          continue;
        }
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
          if (camNum && occ.book !== camNum) {
            continue;
          }
          if (testNum && occ.test !== testNum) {
            continue;
          }
          if (partTarget !== 'all') {
            const occPartKey =
              occ._partKey || `${String(occ.skill || '').toLowerCase()}|${String(occ.part || '').toLowerCase()}`;
            if (occPartKey !== partTarget) continue;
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

  function getVocabExtra(key) {
    const store = state.vocabExtra;
    if (!store) return null;
    const raw = store[key] || store[String(key || '').split('#')[0]];
    if (!raw) return null;
    if (Array.isArray(raw)) {
      return {
        patterns: raw[0] || null,
        collocations: raw[1] || null,
        syn: raw[2] || null,
        ant: raw[3] || null,
        breakdown: raw[4] || '',
        example_en: raw[5] || '',
        example_vi: raw[6] || '',
      };
    }
    return raw;
  }

  let vocabExtraPromise = null;
  function ensureVocabExtraLoaded() {
    if (state.vocabExtra || vocabExtraPromise) return vocabExtraPromise;
    vocabExtraPromise = fetch('./data/vocab-extra.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((rawExtra) => {
        const extra = rawExtra && rawExtra.v === 2 && rawExtra.d ? rawExtra.d : rawExtra;
        if (extra && typeof extra === 'object') {
          state.vocabExtra = extra;
          state.dirtyScreens.cambridge = true;
          state.dirtyScreens.bookmarks = true;
          if (state.activeScreen === 'topics') {
            const cards = document.querySelectorAll('#vocab-grid .entry-card[data-card-type="vocab"]');
            for (let i = 0; i < cards.length; i++) {
              const card = cards[i];
              if (card.querySelector('.entry-extra-block')) continue;
              const key = card.getAttribute('data-card-key');
              const html = renderVocabExtraHtml(key, true);
              if (html) {
                const anchor = card.querySelector('.entry-meta-toggles');
                if (anchor) anchor.insertAdjacentHTML('beforebegin', html);
              }
            }
          } else {
            state.dirtyScreens.topics = true;
            if (state.activeScreen === 'cambridge' && state.selectedPassageId && state.passageSubTab === 'vocab') {
              renderPassageDetail();
            } else if (state.activeScreen === 'bookmarks' && state.reviewSubTab === 'vocab_srs') {
              renderSrsVocabPanel();
            }
          }
        }
      })
      .catch(() => {
        vocabExtraPromise = null;
      });
    return vocabExtraPromise;
  }

  function renderVocabExtraHtml(key, compact = true) {
    if (!state.vocabExtra) {
      ensureVocabExtraLoaded();
      return '';
    }
    const extra = getVocabExtra(key);
    if (!extra) return '';
    const rows = [];
    const blockCls = compact ? 'entry-extra-block' : 'srs-extra-block';
    const rowCls = compact ? 'entry-extra-row' : 'srs-extra-row';
    const lblCls = compact ? 'entry-extra-label' : 'srs-extra-label';
    const chipCls = compact ? 'entry-extra-chip' : 'srs-extra-chip';

    if (Array.isArray(extra.patterns) && extra.patterns.length > 0) {
      rows.push(
        `<div class="${rowCls}"><span class="${lblCls}">Cấu trúc:</span>${extra.patterns
          .map((p) => `<span class="${chipCls} is-pattern">${escapeHtml(p)}</span>`)
          .join('')}</div>`
      );
    }
    if (Array.isArray(extra.collocations) && extra.collocations.length > 0) {
      rows.push(
        `<div class="${rowCls}"><span class="${lblCls}">Collocations:</span>${extra.collocations
          .map((c) => `<span class="${chipCls}">${escapeHtml(c)}</span>`)
          .join('')}</div>`
      );
    }
    if ((Array.isArray(extra.syn) && extra.syn.length > 0) || (Array.isArray(extra.ant) && extra.ant.length > 0)) {
      const synHtml = (extra.syn || []).map((s) => `<span class="${chipCls} is-syn">≈ ${escapeHtml(s)}</span>`).join('');
      const antHtml = (extra.ant || []).map((a) => `<span class="${chipCls} is-ant">≠ ${escapeHtml(a)}</span>`).join('');
      rows.push(`<div class="${rowCls}"><span class="${lblCls}">Đồng / Trái:</span>${synHtml}${antHtml}</div>`);
    }
    if (extra.breakdown) {
      rows.push(
        `<div class="${rowCls}"><span class="${lblCls}">Gốc từ:</span><span>${escapeHtml(extra.breakdown)}</span></div>`
      );
    }
    if (extra.example_en) {
      rows.push(
        `<div class="entry-extra-example">
          ${renderSpeakButton(extra.example_en, 'Nghe câu ví dụ')}
          <div class="entry-extra-example-body">
            <span class="entry-extra-en">${escapeHtml(extra.example_en)}</span>
            ${extra.example_vi ? `<span class="entry-extra-vi">${escapeHtml(extra.example_vi)}</span>` : ''}
          </div>
        </div>`
      );
    }
    if (rows.length === 0) return '';
    return `<div class="${blockCls}">${rows.join('')}</div>`;
  }

  function renderFreqToggleBtn(type, key) {
    const globalEntry = state.entriesByKey.get(`${type}|${key}`);
    const count =
      globalEntry && Array.isArray(globalEntry.occurrences) && globalEntry.occurrences.length > 0
        ? globalEntry.occurrences.length
        : 1;
    return `<button type="button" class="freq-badge freq-toggle-btn" data-toggle-freq-occs="1" data-entry-type="${escapeHtml(type)}" data-entry-key="${escapeHtml(key)}" aria-expanded="false" title="Bấm để xem danh sách ${count} bài có từ này">×${count} bài <span class="freq-caret">▾</span></button>`;
  }

  function renderTopicsToggleBtn(topics) {
    const list = Array.isArray(topics) ? topics : [];
    if (list.length === 0) return '';
    return `<button type="button" class="topic-toggle-btn" data-toggle-topics-drawer="1" aria-expanded="false" title="Bấm để xem ${list.length} chủ đề IELTS">${list.length} chủ đề <span class="freq-caret">▾</span></button>`;
  }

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
    const extraHtml = entry.type === 'vocab' ? renderVocabExtraHtml(entry.key, true) : '';

    const topicsHtml = (entry.topics || [])
      .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
      .join('');

    return `
      <article class="entry-card ${mastered ? 'is-mastered' : ''} ${flagged ? 'is-flagged' : ''}" data-card-type="${escapeHtml(entry.type)}" data-card-key="${escapeHtml(entry.key)}">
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
        ${extraHtml}
        <div class="entry-meta-toggles">
          ${renderFreqToggleBtn(entry.type, entry.key)}
          ${renderTopicsToggleBtn(entry.topics)}
        </div>
        <div class="topic-chips-row topic-drawer hidden">${topicsHtml}</div>
        <div class="freq-occs-drawer hidden"></div>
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
    if (!state.vocabRender.observer && typeof IntersectionObserver !== 'undefined') {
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
    const ctxCacheKey = `${entry.type}|${entry.key}|${occ.passage_id}`;
    const cachedCtx = occ.context || state.occContextCache.get(ctxCacheKey);
    if (cachedCtx !== undefined && cachedCtx !== '') {
      ctxEl.innerHTML = highlightTermInContext(cachedCtx, term);
    } else if (cachedCtx === '') {
      ctxEl.textContent = 'Không có câu ngữ cảnh.';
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
        const ctxVal = hit ? hit.context || '' : '';
        state.occContextCache.set(ctxCacheKey, ctxVal);
        ctxEl.innerHTML = ctxVal
          ? highlightTermInContext(ctxVal, term)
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

    const writingPool = (state.writingItems || []).filter((w) => {
      if (camEl.value && String(w.book) !== camEl.value) return false;
      if (testEl.value && String(w.test) !== testEl.value) return false;
      return true;
    });
    const speakingPool = (state.speakingItems || []).filter((s) => {
      if (camEl.value && String(s.book) !== camEl.value) return false;
      if (testEl.value && String(s.test) !== testEl.value) return false;
      return true;
    });

    // Interleave Reading (R1-R3), Listening (L1-L4), Writing (W1-W2), and Speaking (S1-S3) grouped by (book, test)
    const writingByBT = new Map();
    for (const w of writingPool) {
      const k = `${w.book}|${w.test}`;
      if (!writingByBT.has(k)) writingByBT.set(k, []);
      writingByBT.get(k).push(w);
    }
    const speakingByBT = new Map();
    for (const s of speakingPool) {
      const k = `${s.book}|${s.test}`;
      if (!speakingByBT.has(k)) speakingByBT.set(k, []);
      speakingByBT.get(k).push(s);
    }

    const optHtml = ['<option value="">Passage / Part / Writing / Speaking…</option>'];
    const emittedExtraBT = new Set();
    const emitExtrasForBT = (btKey) => {
      if (emittedExtraBT.has(btKey)) return;
      emittedExtraBT.add(btKey);
      const wList = writingByBT.get(btKey);
      if (wList) {
        for (const w of wList) {
          const wCode = `W${w.task}`;
          const wPrefix = camEl.value && testEl.value ? wCode : `C${w.book}•T${w.test}•${wCode}`;
          optHtml.push(`<option value="writing:${escapeHtml(w.id)}">${escapeHtml(wPrefix)} — ${escapeHtml(w.title)}</option>`);
        }
      }
      const sList = speakingByBT.get(btKey);
      if (sList) {
        for (const s of sList) {
          const sCode = `S${s.part}`;
          const sPrefix = camEl.value && testEl.value ? sCode : `C${s.book}•T${s.test}•${sCode}`;
          optHtml.push(`<option value="speaking:${escapeHtml(s.id)}">${escapeHtml(sPrefix)} — ${escapeHtml(s.title)}</option>`);
        }
      }
    };

    for (let i = 0; i < testPassages.length; i++) {
      const p = testPassages[i];
      const code = formatPartCode(p.skill, p.part);
      const prefix = camEl.value && testEl.value ? code : `C${p.book}•T${p.test}•${code}`;
      optHtml.push(`<option value="${escapeHtml(p.id)}">${escapeHtml(prefix)} — ${escapeHtml(p.title)}</option>`);

      const next = testPassages[i + 1];
      const isEndOfTest = !next || next.book !== p.book || next.test !== p.test;
      if (isEndOfTest) {
        emitExtrasForBT(`${p.book}|${p.test}`);
      }
    }
    for (const btKey of writingByBT.keys()) emitExtrasForBT(btKey);
    for (const btKey of speakingByBT.keys()) emitExtrasForBT(btKey);

    partEl.innerHTML = optHtml.join('');

    const chosenPassage =
      passageIdVal !== null
        ? passageIdVal
        : state.activeScreen === 'writing' && state.selectedWritingId
          ? `writing:${state.selectedWritingId}`
          : state.activeScreen === 'speaking' && state.selectedSpeakingId
            ? `speaking:${state.selectedSpeakingId}`
            : state.selectedPassageId || '';
    const hasChosen = Array.from(partEl.options).some((o) => o.value === chosenPassage);
    partEl.value = hasChosen ? chosenPassage : '';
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
    const bookSelect = document.getElementById('para-filter-book');
    if (!topicSelect || !bookSelect) return;
    topicSelect.innerHTML =
      '<option value="all">Tất cả 16 chủ đề</option>' +
      FIXED_TOPICS.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');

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
    syncReturnPassagePortal();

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
    recordNavHistory();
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

  function renderCambridgeHomeStrip() {
    const stripEl = document.getElementById('cam-home-strip');
    if (!stripEl || !state.db) return;

    // 1. Resume card: last active Reading / Listening / Writing / Speaking or quick start Cam 21 T1 R1
    const ICO_BOOK = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>';
    const ICO_HEADPHONES = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/></svg>';
    const ICO_PEN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
    const ICO_MIC = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
    const ICO_LAYERS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>';
    const ICO_CHECK = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

    let resumeIcon = ICO_BOOK;
    let resumeKicker = 'Tiếp tục bài đang học';
    let resumeTitle = '';
    let resumeSub = 'Bấm để mở ngay đúng bài bạn đang học dở';
    let resumeAction = '';

    const pid = state.lastActivePassageId;
    if (pid && state.lastActiveKind === 'writing' && state.writingById.has(pid)) {
      const w = state.writingById.get(pid);
      resumeIcon = ICO_PEN;
      resumeTitle = `Cam ${w.book} • Test ${w.test} • Writing Task ${w.task}`;
      resumeSub = w.title;
      resumeAction = `writing:${w.id}`;
    } else if (pid && state.lastActiveKind === 'speaking' && state.speakingById.has(pid)) {
      const s = state.speakingById.get(pid);
      resumeIcon = ICO_MIC;
      resumeTitle = `Cam ${s.book} • Test ${s.test} • Speaking Part ${s.part}`;
      resumeSub = s.title;
      resumeAction = `speaking:${s.id}`;
    } else if (pid && state.passagesById.has(pid)) {
      const p = state.passagesById.get(pid);
      const isL = String(p.skill || '').toLowerCase() === 'listening';
      resumeIcon = isL ? ICO_HEADPHONES : ICO_BOOK;
      resumeTitle = `Cam ${p.book} • Test ${p.test} • ${p.part}`;
      resumeSub = p.title;
      resumeAction = `passage:${p.id}`;
    } else {
      const starter =
        state.db.passages.find((p) => p.book === TOTAL_CAMBRIDGE_BOOKS && p.test === 1 && String(p.skill).toLowerCase() === 'reading') ||
        state.db.passages[0];
      if (starter) {
        resumeKicker = 'Gợi ý bắt đầu ngay';
        resumeIcon = ICO_BOOK;
        resumeTitle = `Cam ${starter.book} • Test ${starter.test} • ${starter.part}`;
        resumeSub = starter.title;
        resumeAction = `passage:${starter.id}`;
      }
    }

    // 2. Due SRS Vocab & Saved Sentences shortcut
    const dueVocab = getDueSrsEntries('due').length;
    let unresolvedSents = 0;
    for (const item of state.progress.savedSentences.values()) {
      if (!item.resolved) unresolvedSents++;
    }
    const hasDue = dueVocab > 0 || unresolvedSents > 0;
    const srsTitle =
      dueVocab > 0
        ? `Ôn ngay ${dueVocab} từ SRS đến hạn`
        : unresolvedSents > 0
          ? `Ôn ${unresolvedSents} câu đã đánh dấu`
          : 'Không có từ SRS quá hạn';
    const srsSub =
      dueVocab > 0 && unresolvedSents > 0
        ? `Kèm ${unresolvedSents} câu Reading/Listening cần xem lại`
        : dueVocab > 0
          ? 'Flashcard • Điền câu (Cloze) • Nghe → Gõ'
          : unresolvedSents > 0
            ? 'Mở danh sách câu chưa hiểu / nghe chưa kỹ'
            : 'Bạn đang theo sát tiến độ • Bấm để xem kho Ôn tập';

    stripEl.innerHTML = `
      <button type="button" class="cam-home-card is-resume" data-home-resume="${escapeHtml(resumeAction)}">
        <span class="cam-home-icon" aria-hidden="true">${resumeIcon}</span>
        <span class="cam-home-body">
          <span class="cam-home-kicker">${escapeHtml(resumeKicker)}</span>
          <span class="cam-home-title">${escapeHtml(resumeTitle)}</span>
          <span class="cam-home-sub">${escapeHtml(resumeSub)}</span>
        </span>
        <span class="cam-home-arrow" aria-hidden="true">&rarr;</span>
      </button>
      <button type="button" class="cam-home-card is-srs ${hasDue ? 'has-due' : ''}" data-home-review="${dueVocab > 0 ? 'vocab_srs' : unresolvedSents > 0 ? 'sentences' : 'vocab_srs'}">
        <span class="cam-home-icon" aria-hidden="true">${hasDue ? ICO_LAYERS : ICO_CHECK}</span>
        <span class="cam-home-body">
          <span class="cam-home-kicker">Ôn tập hôm nay</span>
          <span class="cam-home-title">${escapeHtml(srsTitle)}</span>
          <span class="cam-home-sub">${escapeHtml(srsSub)}</span>
        </span>
        <span class="cam-home-arrow" aria-hidden="true">&rarr;</span>
      </button>
    `;
  }

  function renderBooksGrid() {
    const grid = document.getElementById('cam-books-grid');
    if (!grid || !state.db) return;

    renderCambridgeHomeStrip();

    const sortToggle = document.getElementById('cam-sort-toggle');
    if (sortToggle) {
      sortToggle.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.sort === state.bookSortOrder);
      });
    }

    const q = state.globalSearch.trim().toLowerCase();

    const byBook = new Map();
    for (const p of state.db.passages) {
      if (!byBook.has(p.book)) byBook.set(p.book, []);
      byBook.get(p.book).push(p);
    }

    const writingDraftIds = getAllWritingDraftIds();
    const speakingNoteIds = getAllSpeakingNoteIds();
    const writingCountByBook = new Map();
    for (const wid of writingDraftIds) {
      const m = String(wid).match(/^cam(\d+)-/i);
      if (m) {
        const bn = Number(m[1]);
        writingCountByBook.set(bn, (writingCountByBook.get(bn) || 0) + 1);
      }
    }
    const speakingCountByBook = new Map();
    for (const sid of speakingNoteIds) {
      const m = String(sid).match(/^cam(\d+)-/i);
      if (m) {
        const bn = Number(m[1]);
        speakingCountByBook.set(bn, (speakingCountByBook.get(bn) || 0) + 1);
      }
    }

    const bookOrder = [];
    if (state.bookSortOrder === 'asc') {
      for (let b = 1; b <= TOTAL_CAMBRIDGE_BOOKS; b++) bookOrder.push(b);
    } else {
      for (let b = TOTAL_CAMBRIDGE_BOOKS; b >= 1; b--) bookOrder.push(b);
    }

    const cards = [];
    for (const b of bookOrder) {
      const passages = byBook.get(b) || [];
      if (q) {
        const matchBookName = `cambridge ${b}`.includes(q) || `cam ${b}`.includes(q);
        const matchPassage = passages.some((p) => p.title.toLowerCase().includes(q));
        if (!matchBookName && !matchPassage) continue;
      }

      const count = passages.length;
      let rTotal = 0;
      let rDone = 0;
      let lTotal = 0;
      let lDone = 0;
      for (const p of passages) {
        const isDone = state.progress.completedPassages.has(p.id);
        if (String(p.skill || '').toLowerCase() === 'listening') {
          lTotal++;
          if (isDone) lDone++;
        } else {
          rTotal++;
          if (isDone) rDone++;
        }
      }
      const doneCount = rDone + lDone;
      const pct = count > 0 ? Math.round((doneCount / count) * 100) : 0;
      const isComplete = count > 0 && doneCount >= count;
      const wDone = writingCountByBook.get(b) || 0;
      const sDone = speakingCountByBook.get(b) || 0;

      const chipClass = (done, total) =>
        total > 0 && done >= total ? 'is-done' : done > 0 ? 'has-some' : '';

      cards.push(`
        <button type="button" class="book-card ${count > 0 ? 'has-data' : 'is-empty'} ${isComplete ? 'is-complete' : ''}" data-select-book="${b}">
          <div class="book-card-top">
            <span class="book-number">Cambridge ${b}</span>
            <span class="book-pct-pill ${isComplete ? 'is-complete' : doneCount > 0 ? 'has-progress' : ''}">
              ${isComplete ? '✓ 100%' : `${pct}%`}
            </span>
          </div>
          <div class="book-progress-bar">
            <div class="book-progress-fill" style="width: ${pct}%"></div>
          </div>
          <div class="book-done-meta">
            ${count > 0 ? `R + L: ${doneCount}/${count} bài` : 'Chưa có dữ liệu'}
          </div>
          <div class="book-skills-row" aria-label="Tiến độ 4 kỹ năng">
            <span class="book-skill-chip ${chipClass(rDone, rTotal || 12)}" title="Reading: ${rDone}/${rTotal || 12} bài đã học">R <strong>${rDone}</strong></span>
            <span class="book-skill-chip ${chipClass(lDone, lTotal || 16)}" title="Listening: ${lDone}/${lTotal || 16} bài đã học">L <strong>${lDone}</strong></span>
            <span class="book-skill-chip ${chipClass(wDone, 8)}" title="Writing: ${wDone}/8 bài đã viết nháp">W <strong>${wDone}</strong></span>
            <span class="book-skill-chip ${chipClass(sDone, 12)}" title="Speaking: ${sDone}/12 phần đã ghi chú">S <strong>${sDone}</strong></span>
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

    const quizScores = loadAllQuizScores();
    const renderSkillBandBadge = (skill, slots) => {
      let sumCorrect = 0;
      let sumTotal = 0;
      let scoredParts = 0;
      for (const slot of slots) {
        const p = findSlot(skill, slot);
        if (!p) continue;
        const sc = quizScores[p.id];
        if (sc && sc.total > 0) {
          sumCorrect += sc.correct;
          sumTotal += sc.total;
          scoredParts++;
        }
      }
      if (scoredParts === 0 || sumTotal === 0) return '';
      const band = estimateIeltsBand(sumCorrect, sumTotal, skill);
      return `<span class="test-band-badge" title="Tổng điểm các phần đã chấm trong Test này">${sumCorrect}/${sumTotal} · ~Band ${band}</span>`;
    };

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
      const sc = quizScores[p.id];
      let scoreBadgeHtml = '';
      if (sc && sc.total > 0) {
        const ratio = sc.correct / sc.total;
        const cls = ratio >= 0.8 ? 'is-high' : ratio >= 0.5 ? 'is-mid' : 'is-low';
        const bestHint =
          typeof sc.bestCorrect === 'number' && sc.bestCorrect > sc.correct
            ? ` (cao nhất: ${sc.bestCorrect}/${sc.total})`
            : '';
        scoreBadgeHtml = `<span class="passage-score-badge ${cls}" title="Điểm lần chấm gần nhất${bestHint}">🎯 ${sc.correct}/${sc.total}</span>`;
      }
      return `
        <button type="button" class="part-card ${isDone ? 'is-done' : ''}" data-open-passage="${escapeHtml(p.id)}">
          <div class="part-card-top">
            <span class="part-label">${escapeHtml(p.part)}</span>
            ${p.has_audio ? '<span class="part-audio-badge">🔊 Audio</span>' : ''}
            ${scoreBadgeHtml}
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
            }
          </div>
        </button>
      `;
    };

    const draftIds = getAllWritingDraftIds();
    const renderWritingSlotCard = (taskNum) => {
      const wId = `cam${bookNum}-t${state.selectedTest}-w${taskNum}`;
      const w = state.writingById.get(wId);
      if (!w) {
        return `
          <div class="part-card is-placeholder">
            <div class="part-card-top">
              <span class="part-label">Task ${taskNum}</span>
            </div>
            <div class="part-stats">${state.writingLoaded ? 'Chưa cập nhật dữ liệu' : 'Đang tải Writing…'}</div>
          </div>
        `;
      }
      const hasDraft = draftIds.has(w.id);
      return `
        <button type="button" class="part-card ${hasDraft ? 'is-done' : ''}" data-open-writing="${escapeHtml(w.id)}">
          <div class="part-card-top">
            <span class="part-label">Task ${w.task}</span>
            ${w.question_type ? `<span class="writing-type-pill">${escapeHtml(w.question_type)}</span>` : ''}
            ${hasDraft ? '<span class="part-done-badge">✍️ Đã nháp</span>' : ''}
          </div>
          <div class="part-title">${escapeHtml(w.title)}</div>
          <div class="part-stats">
            ${w.task === 1 ? '20 phút • ≥ 150 từ' : '40 phút • ≥ 250 từ'} • 📖 Bài mẫu: ${w.sample_word_count || 0} từ
          </div>
        </button>
      `;
    };

    if (!state.writingLoaded) {
      ensureWritingLoaded().then(() => {
        if (state.activeScreen === 'cambridge' && state.selectedBook === bookNum && !state.selectedPassageId) {
          renderBookDetail();
        }
      });
    }

    const speakingNoteIds = getAllSpeakingNoteIds();
    const renderSpeakingSlotCard = (partNum) => {
      const sId = `cam${bookNum}-t${state.selectedTest}-s${partNum}`;
      const s = state.speakingById.get(sId);
      if (!s) {
        return `
          <div class="part-card is-placeholder">
            <div class="part-card-top">
              <span class="part-label">Part ${partNum}</span>
            </div>
            <div class="part-stats">${state.speakingLoaded ? 'Chưa cập nhật dữ liệu' : 'Đang tải Speaking…'}</div>
          </div>
        `;
      }
      const hasNote = speakingNoteIds.has(s.id);
      const qCount =
        s.part === 2
          ? (s.cue_card && s.cue_card.bullets ? s.cue_card.bullets.length : 0)
          : (s.sections || []).reduce((acc, sec) => acc + (sec.questions || []).length, 0);
      return `
        <button type="button" class="part-card ${hasNote ? 'is-done' : ''}" data-open-speaking="${escapeHtml(s.id)}">
          <div class="part-card-top">
            <span class="part-label">Part ${s.part}</span>
            ${s.part === 2 ? '<span class="part-audio-badge">🃏 Cue Card</span>' : ''}
            ${hasNote ? '<span class="part-done-badge">📝 Đã ghi chú</span>' : ''}
          </div>
          <div class="part-title">${escapeHtml(s.title)}</div>
          <div class="part-stats">
            ${s.part === 2 ? `1 phút chuẩn bị + 2 phút nói • ${qCount} ý gợi ý` : `${(s.sections || []).length} chủ đề • ${qCount} câu hỏi`}
          </div>
        </button>
      `;
    };

    if (!state.speakingLoaded) {
      ensureSpeakingLoaded().then(() => {
        if (state.activeScreen === 'cambridge' && state.selectedBook === bookNum && !state.selectedPassageId) {
          renderBookDetail();
        }
      });
    }

    document.getElementById('book-test-content').innerHTML = `
      <div class="skill-panel">
        <h2 class="skill-panel-title" style="display:flex;align-items:center;gap:8px;">
          <span>📖 Reading (Passages 1–3)</span>
          ${renderSkillBandBadge('reading', readingSlots)}
        </h2>
        <div class="part-list">
          ${readingSlots.map((slot) => renderSlotCard('reading', slot)).join('')}
        </div>
      </div>

      <div class="skill-panel">
        <h2 class="skill-panel-title" style="display:flex;align-items:center;gap:8px;">
          <span>🎧 Listening (Parts 1–4)</span>
          ${renderSkillBandBadge('listening', listeningSlots)}
        </h2>
        <div class="part-list">
          ${listeningSlots.map((slot) => renderSlotCard('listening', slot)).join('')}
        </div>
      </div>

      <div class="skill-panel skill-panel-writing">
        <h2 class="skill-panel-title">✍️ Writing (Tasks 1–2)</h2>
        <div class="part-list part-list-writing">
          ${[1, 2].map((tNum) => renderWritingSlotCard(tNum)).join('')}
        </div>
      </div>

      <div class="skill-panel skill-panel-speaking">
        <h2 class="skill-panel-title">🗣️ Speaking (Parts 1–3)</h2>
        <div class="part-list part-list-speaking">
          ${[1, 2, 3].map((pNum) => renderSpeakingSlotCard(pNum)).join('')}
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
          const senseKey = resolveSenseKey('vocab', hit.word, passage.id);
          const flaggedCls = isEntryFlagged('vocab', senseKey) ? ' is-flagged-vocab' : '';
          return `<span class="reader-hl-vocab${flaggedCls}" data-jump-vocab="${escapeHtml(senseKey)}" title="Bấm để xem nhanh & lưu ôn tập">${match}</span>`;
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

  function splitParagraphIntoSentences(para) {
    const text = String(para || '');
    if (!text.trim()) return [];
    // Protect common abbreviations & leading paragraph labels ("A. ", "B. ") from splitting
    const abbrRe = /\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|Fig|No|Vol|U\.S|U\.K|a\.m|p\.m)\.$/i;
    const sentences = [];
    let start = 0;
    const boundaryRe = /([.!?]+["'”’)\]]*)\s+(?=[A-Z0-9"“‘(])/g;
    let m;
    while ((m = boundaryRe.exec(text)) !== null) {
      const endPos = m.index + m[1].length;
      const chunk = text.slice(start, endPos);
      // Do not split right after a 1-letter paragraph label like "A." at start of paragraph
      if (start === 0 && /^[A-Z]\.$/.test(chunk.trim())) continue;
      if (abbrRe.test(chunk.trim())) continue;
      sentences.push({ start, end: endPos, text: chunk });
      start = m.index + m[0].length;
    }
    if (start < text.length) {
      sentences.push({ start, end: text.length, text: text.slice(start) });
    }
    return sentences;
  }

  function buildReadingSentencesHtml(para, paraIdx, passage, focusQuery) {
    // If focusQuery matches across sentence boundaries, fall back to paragraph-level highlight
    if (focusQuery) {
      const fullRes = buildPassageHighlightHtml(para, passage, focusQuery);
      if (fullRes.matchedFocus) {
        const sents = splitParagraphIntoSentences(para);
        let anySentMatched = false;
        const sentHtmls = sents.map((s, sIdx) => {
          const r = buildPassageHighlightHtml(s.text, passage, focusQuery);
          if (r.matchedFocus) anySentMatched = true;
          const sentKey = `${passage.id}|p${paraIdx}|s${sIdx}`;
          const isMarked = state.progress.savedSentences.has(sentKey);
          return `<span class="reader-sent ${isMarked ? 'is-marked-sent' : ''}" data-sent-key="${escapeHtml(sentKey)}" data-para-idx="${paraIdx}" data-sent-idx="${sIdx}" title="Alt+Click hoặc bật 'Đánh dấu câu' để lưu câu này">${r.html}</span>`;
        });
        if (anySentMatched) {
          return { html: sentHtmls.join(' '), matchedFocus: true };
        }
        return fullRes;
      }
    }

    const sents = splitParagraphIntoSentences(para);
    if (sents.length === 0) return { html: escapeHtml(para), matchedFocus: false };
    let matchedFocus = false;
    const out = sents.map((s, sIdx) => {
      const r = buildPassageHighlightHtml(s.text, passage, focusQuery);
      if (r.matchedFocus) matchedFocus = true;
      const sentKey = `${passage.id}|p${paraIdx}|s${sIdx}`;
      const isMarked = state.progress.savedSentences.has(sentKey);
      return `<span class="reader-sent ${isMarked ? 'is-marked-sent' : ''}" data-sent-key="${escapeHtml(sentKey)}" data-para-idx="${paraIdx}" data-sent-idx="${sIdx}" title="Alt+Click hoặc bật 'Đánh dấu câu' để lưu câu này">${r.html}</span>`;
    });
    return { html: out.join(' '), matchedFocus };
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
      const sentKey = `${passage.id}|sync${syncIdx}`;
      const isMarked = state.progress.savedSentences.has(sentKey);
      html += `<span class="sync-sent ${isPlaying ? 'is-playing' : ''} ${isMarked ? 'is-marked-sent' : ''}" data-sent-key="${escapeHtml(sentKey)}" data-sync-idx="${syncIdx}" data-start="${st}" data-end="${en}" title="Bấm để nghe (${formatAudioTime(st)}) • Alt+Click hoặc phím M để lưu câu">${res.html}</span>`;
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

  function getMarkedSyncIndices(passageId) {
    const out = [];
    for (const item of state.progress.savedSentences.values()) {
      if (item.passage_id === passageId && item.skill === 'listening' && typeof item.sent_idx === 'number') {
        out.push(item.sent_idx);
      }
    }
    return out.sort((a, b) => a - b);
  }

  function syncMarkedAudioButton(passageId) {
    const btn = document.getElementById('audio-btn-play-marked');
    if (!btn) return;
    const marked = getMarkedSyncIndices(passageId);
    btn.classList.toggle('hidden', marked.length === 0);
    btn.classList.toggle('is-active', state.playMarkedOnly && marked.length > 0);
    btn.textContent =
      state.playMarkedOnly && marked.length > 0
        ? `⏹ Dừng lặp (${marked.length} câu)`
        : `▶ Lặp câu đã lưu (${marked.length})`;
    if (marked.length === 0) state.playMarkedOnly = false;
  }

  function toggleSentenceBookmark(sentKey, meta) {
    const existing = state.progress.savedSentences.get(sentKey);
    let added = false;
    if (existing) {
      state.progress.savedSentences.delete(sentKey);
      showToast('Đã bỏ đánh dấu câu này.');
    } else {
      state.progress.savedSentences.set(sentKey, {
        id: sentKey,
        passage_id: meta.passage_id,
        skill: meta.skill,
        text: String(meta.text || '').trim(),
        para_idx: meta.para_idx ?? 0,
        sent_idx: meta.sent_idx ?? 0,
        start: typeof meta.start === 'number' ? meta.start : null,
        end: typeof meta.end === 'number' ? meta.end : null,
        audio: meta.audio || '',
        note: '',
        resolved: false,
        created_at: Date.now(),
      });
      added = true;
      showToast(
        meta.skill === 'listening'
          ? '🔖 Đã lưu câu nghe chưa kỹ vào "Câu cần ôn"!'
          : '🔖 Đã lưu câu đọc chưa hiểu vào "Câu cần ôn"!'
      );
    }

    saveProgress();
    updateHeaderStats();
    state.dirtyScreens.bookmarks = true;

    // Update DOM class in place without re-rendering whole reader
    const readerBody = document.getElementById('passage-reader-body');
    if (readerBody) {
      const el = readerBody.querySelector(`[data-sent-key="${CSS.escape(sentKey)}"]`);
      if (el) el.classList.toggle('is-marked-sent', added);
    }
    if (meta.passage_id) syncMarkedAudioButton(meta.passage_id);
  }

  function bookmarkCurrentListeningSentence() {
    const p = state.passagesById.get(state.audio.passageId || state.selectedPassageId);
    if (!p || !Array.isArray(p.audio_sync) || p.audio_sync.length === 0) {
      showToast('Không tìm thấy câu đang phát để lưu.');
      return;
    }
    const audioEl = document.getElementById('listening-audio-el');
    const idx =
      state.audio.activeSyncIdx >= 0
        ? state.audio.activeSyncIdx
        : getNearestSyncIndex(p.audio_sync, audioEl ? audioEl.currentTime || 0 : 0);
    const seg = p.audio_sync[idx];
    if (!seg) return;
    const [pIdx, cs, ce, st, en] = seg;
    const para = (p.passage_text || [])[pIdx] || '';
    const sentText = para.slice(cs, ce).trim();
    toggleSentenceBookmark(`${p.id}|sync${idx}`, {
      passage_id: p.id,
      skill: 'listening',
      text: sentText,
      para_idx: pIdx,
      sent_idx: idx,
      start: st,
      end: en,
      audio: p.audio || '',
    });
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
      state.audio.wasViewingListening = false;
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
    state.audio.wasViewingListening = isViewingListeningPassage();
  }

  function getSentencePlaybackWindow(audioSync, syncIdx, playbackRate = 1) {
    const seg = Array.isArray(audioSync) ? audioSync[syncIdx] : null;
    if (!seg) return null;
    const rawStart = Math.max(0, Number(seg[3]) || 0);
    const rawEnd = Math.max(rawStart, Number(seg[4]) || rawStart);
    const prevEnd = syncIdx > 0 ? Math.max(0, Number(audioSync[syncIdx - 1][4]) || 0) : 0;
    const nextStart =
      syncIdx + 1 < audioSync.length ? Math.max(rawEnd, Number(audioSync[syncIdx + 1][3]) || Infinity) : Infinity;

    const gapBefore = syncIdx > 0 ? Math.max(0, rawStart - prevEnd) : 0.4;
    const gapAfter = Number.isFinite(nextStart) ? Math.max(0, nextStart - rawEnd) : 0.4;
    const rateScale = Math.max(1, Number(playbackRate) || 1);

    // Pre-roll cushion so MP3 seek frame snapping + Whisper onset tightness never clips the first syllable
    let baseLeadIn;
    if (gapBefore >= 0.26) baseLeadIn = 0.22;
    else if (gapBefore >= 0.08) baseLeadIn = Math.max(0.16, gapBefore * 0.85);
    else baseLeadIn = 0.18;
    const leadIn = Math.min(0.30, baseLeadIn * rateScale);
    const start = Math.max(0, rawStart - leadIn);

    // Post-roll cushion so final consonant finishes cleanly without bleeding into next sentence
    let tailOut;
    if (gapAfter >= 0.22) tailOut = 0.15;
    else if (gapAfter >= 0.06) tailOut = Math.min(0.12, gapAfter * 0.65);
    else tailOut = 0.06;
    const end = rawEnd + tailOut;

    return { start, end, rawStart, rawEnd };
  }

  function playSyncedSentence(syncIdx, shouldScroll = false) {
    const p = state.passagesById.get(state.selectedPassageId);
    const audioEl = document.getElementById('listening-audio-el');
    if (!p || !audioEl || !Array.isArray(p.audio_sync) || !p.audio_sync[syncIdx]) return;

    const win = getSentencePlaybackWindow(p.audio_sync, syncIdx, audioEl.playbackRate || 1);
    if (!win) return;

    const seekAndPlay = () => {
      state.audio.lockIdx = syncIdx;
      state.audio.lockUntil = performance.now() + 550;
      try {
        audioEl.currentTime = win.start;
      } catch (_) {}
      updateActiveSyncSentence(syncIdx, shouldScroll);
      audioEl.play().catch(() => {});
    };

    if (audioEl.readyState >= 1) {
      seekAndPlay();
    } else {
      audioEl.addEventListener('loadedmetadata', seekAndPlay, { once: true });
      audioEl.load();
    }
  }

  function getNearestSyncIndex(audioSync, t) {
    if (!Array.isArray(audioSync) || audioSync.length === 0) return -1;
    let best = 0;
    for (let i = 0; i < audioSync.length; i++) {
      if (audioSync[i][3] <= t + 0.05) {
        best = i;
      } else {
        break;
      }
    }
    return best;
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

    const stopAudioRaf = () => {
      if (state.audio.rafId) {
        cancelAnimationFrame(state.audio.rafId);
        state.audio.rafId = 0;
      }
    };

    const checkLoopBounds = () => {
      if (audioEl.paused) return false;
      const p = state.passagesById.get(state.audio.passageId);
      if (!p || !Array.isArray(p.audio_sync) || p.audio_sync.length === 0) return false;
      const cur = audioEl.currentTime || 0;

      // Play ONLY marked sentences loop mode
      if (state.playMarkedOnly) {
        const marked = getMarkedSyncIndices(p.id);
        if (marked.length > 0 && state.audio.activeSyncIdx >= 0) {
          const win = getSentencePlaybackWindow(p.audio_sync, state.audio.activeSyncIdx, audioEl.playbackRate || 1);
          if (win && cur >= win.end) {
            const pos = marked.indexOf(state.audio.activeSyncIdx);
            const nextSyncIdx = marked[(pos + 1) % marked.length];
            playSyncedSentence(nextSyncIdx, true);
            return true;
          }
        }
      }

      // Single-sentence loop mode (Shadowing) — 16ms precision with pre-roll + highlight lock
      if (state.audio.loopSentence && state.audio.activeSyncIdx >= 0) {
        const win = getSentencePlaybackWindow(p.audio_sync, state.audio.activeSyncIdx, audioEl.playbackRate || 1);
        if (win && cur >= win.end) {
          state.audio.lockIdx = state.audio.activeSyncIdx;
          state.audio.lockUntil = performance.now() + 550;
          try {
            audioEl.currentTime = win.start;
          } catch (_) {}
          return true;
        }
      }
      return false;
    };

    const startAudioRaf = () => {
      stopAudioRaf();
      const tick = () => {
        if (audioEl.paused) {
          state.audio.rafId = 0;
          return;
        }
        if (state.audio.loopSentence || state.playMarkedOnly) {
          checkLoopBounds();
        }
        state.audio.rafId = requestAnimationFrame(tick);
      };
      state.audio.rafId = requestAnimationFrame(tick);
    };

    audioEl.addEventListener('play', () => {
      if (playBtn) playBtn.textContent = '⏸';
      startAudioRaf();
    });

    audioEl.addEventListener('pause', () => {
      if (playBtn) playBtn.textContent = '▶';
      stopAudioRaf();
    });

    audioEl.addEventListener('ended', () => {
      if (playBtn) playBtn.textContent = '▶';
      stopAudioRaf();
      updateActiveSyncSentence(-1, false);
    });

    audioEl.addEventListener('loadedmetadata', refreshTimeUI);

    audioEl.addEventListener('timeupdate', () => {
      refreshTimeUI();
      const p = state.passagesById.get(state.audio.passageId);
      if (!p || !Array.isArray(p.audio_sync) || p.audio_sync.length === 0) return;

      if (checkLoopBounds()) return;

      // Never let pre-roll or single-sentence loop overwrite the locked active sentence highlight
      if (state.audio.loopSentence && state.audio.activeSyncIdx >= 0) return;
      if (state.audio.lockIdx >= 0 && performance.now() < state.audio.lockUntil) return;

      const cur = audioEl.currentTime || 0;
      const idx = findSyncIndexAtTime(p.audio_sync, cur);
      if (idx !== state.audio.activeSyncIdx) {
        updateActiveSyncSentence(idx, !audioEl.paused);
      }
    });

    // Keyboard shortcuts for Listening player:
    // Space = Play/Pause, ArrowLeft = Previous sentence, ArrowRight = Next sentence, ArrowUp = Replay current sentence, ArrowDown / M = Mark sentence
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key;
      if (key !== ' ' && key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'm' && key !== 'M') return;

      // Skip when user is typing in an input/textarea/select/contenteditable
      const activeEl = document.activeElement;
      if (activeEl) {
        const tag = activeEl.tagName;
        if (tag === 'TEXTAREA' || tag === 'SELECT' || activeEl.isContentEditable) return;
        if (tag === 'INPUT' && activeEl.id !== 'audio-seek-bar') return;
      }

      // Only active when user is actually viewing the Listening passage screen (not on other tabs/screens/modals)
      if (!isViewingListeningPassage()) return;
      if (state.cmdPalette && state.cmdPalette.open) return;
      const ctxModal = document.getElementById('context-modal');
      if (ctxModal && !ctxModal.classList.contains('hidden')) return;
      if (state.audio.passageId !== state.selectedPassageId) return;

      const p = state.passagesById.get(state.audio.passageId);
      if (!p || !p.audio) return;

      if (key === 'ArrowDown' || key === 'm' || key === 'M') {
        e.preventDefault();
        bookmarkCurrentListeningSentence();
        return;
      }

      if (key === ' ') {
        e.preventDefault();
        if (audioEl.paused) {
          audioEl.play().catch(() => {});
        } else {
          audioEl.pause();
        }
        return;
      }

      const sync = Array.isArray(p.audio_sync) ? p.audio_sync : [];
      if (sync.length === 0) return;

      const curIdx =
        state.audio.activeSyncIdx >= 0
          ? state.audio.activeSyncIdx
          : getNearestSyncIndex(sync, audioEl.currentTime || 0);

      if (key === 'ArrowLeft') {
        e.preventDefault();
        playSyncedSentence(Math.max(0, curIdx - 1), true);
      } else if (key === 'ArrowRight') {
        e.preventDefault();
        playSyncedSentence(Math.min(sync.length - 1, curIdx + 1), true);
      } else if (key === 'ArrowUp') {
        e.preventDefault();
        playSyncedSentence(Math.max(0, curIdx), true);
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

    const renderKey = `${passage.id}|${hasText ? 1 : 0}|${hasAudioSync ? 1 : 0}|${state.showReaderPane ? 1 : 0}|${state.hideTranscriptText ? 1 : 0}|${state.guidedMode ? 1 : 0}|${state.highlightReaderVocab ? 1 : 0}|${state.readerFocusQuery}`;
    if (state.lastReaderKey === renderKey && readerBody.childElementCount > 0) {
      return;
    }
    state.lastReaderKey = renderKey;
    const isListening = String(passage.skill || '').toLowerCase() === 'listening';
    const headingEl = document.getElementById('reader-toolbar-heading');
    if (headingEl) {
      headingEl.textContent = isListening ? 'Audio Transcript' : 'Nội dung bài đọc';
    }
    const transcriptToggleBtn = document.getElementById('btn-toggle-transcript-text');
    if (transcriptToggleBtn) {
      transcriptToggleBtn.classList.toggle('hidden', !isListening || !hasText);
      transcriptToggleBtn.classList.toggle('is-hidden-mode', isListening && state.hideTranscriptText);
      const tSpan = transcriptToggleBtn.querySelector('span');
      if (tSpan) tSpan.textContent = state.hideTranscriptText ? 'Hiện chữ' : 'Ẩn chữ';
      else transcriptToggleBtn.textContent = state.hideTranscriptText ? 'Hiện chữ' : 'Ẩn chữ';
    }

    const guidedBtn = document.getElementById('btn-toggle-guided-mode');
    if (guidedBtn) {
      const hasParas = Array.isArray(passage.paraphrases) && passage.paraphrases.length > 0;
      guidedBtn.classList.toggle('hidden', !hasText || !hasParas);
      guidedBtn.classList.toggle('is-guided-active', state.guidedMode);
      const gSpan = guidedBtn.querySelector('span');
      if (gSpan) gSpan.textContent = state.guidedMode ? 'Gợi ý (ON)' : 'Gợi ý';
      else guidedBtn.textContent = state.guidedMode ? 'Gợi ý (ON)' : 'Gợi ý';
    }

    const markModeBtn = document.getElementById('btn-toggle-mark-mode');
    if (markModeBtn) {
      markModeBtn.classList.toggle('is-mark-active', state.sentenceMarkMode);
      const mSpan = markModeBtn.querySelector('span');
      if (mSpan) mSpan.textContent = state.sentenceMarkMode ? 'Đang đánh dấu' : 'Đánh dấu';
      else markModeBtn.textContent = state.sentenceMarkMode ? 'Đang đánh dấu' : 'Đánh dấu';
    }
    readerBody.classList.toggle('is-mark-mode', state.sentenceMarkMode);
    syncMarkedAudioButton(passage.id);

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
            : buildReadingSentencesHtml(para, idx, passage, state.readerFocusQuery);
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

    if (isListening && state.hideTranscriptText) {
      readerBody.innerHTML = `
        <div class="reader-transcript-placeholder">
          <strong>🎧 Đang ẩn Audio Transcript để luyện nghe</strong>
          <span>Nghe audio ở thanh trên và làm bài ở tab <b>📝 Câu hỏi</b>. Khi cần đối chiếu, bấm <b>👁️ Hiện chữ</b>.</span>
        </div>
      `;
    } else {
      readerBody.innerHTML = paraHtml + glossaryHtml;
      if (state.guidedMode) {
        applyGuidedModeHighlights(passage, readerBody);
      }
    }

    // Sync scoped Ctrl+F passage search on passage switch or re-render
    if (state.readerSearch.passageId !== passage.id) {
      state.readerSearch.passageId = passage.id;
      resetReaderSearch(false);
    } else if (state.readerSearch.query && !(isListening && state.hideTranscriptText)) {
      applyReaderSearch(state.readerSearch.query, { scroll: false });
    }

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

  // =========================================================
  // JUMPINTO GUIDED MODE (FULL-SENTENCE EVIDENCE HIGHLIGHTER)
  // =========================================================

  function normalizeGuidedChar(ch) {
    if (ch === '’' || ch === '‘') return "'";
    if (ch === '“' || ch === '”') return '"';
    if (ch === '–' || ch === '—') return '-';
    return ch.toLowerCase();
  }

  function buildNormalizedTextMap(rootEl) {
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.guided-q-badge, .transcript-speaker, .reader-glossary')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const chars = [];
    const map = [];
    let prevSpace = false;
    let node;
    while ((node = walker.nextNode())) {
      const val = node.nodeValue;
      for (let i = 0; i < val.length; i++) {
        const ch = val[i];
        const isWs = /\s/.test(ch);
        if (isWs) {
          if (chars.length === 0 || prevSpace) continue;
          chars.push(' ');
          map.push({ node, offset: i });
          prevSpace = true;
        } else {
          chars.push(normalizeGuidedChar(ch));
          map.push({ node, offset: i });
          prevSpace = false;
        }
      }
    }
    return { text: chars.join(''), map };
  }

  function splitNormalizedSentences(text) {
    const len = text.length;
    if (len === 0) return [];
    const spans = [];
    const abbrevRe = /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|vs|etc|fig|no|e\.g|i\.e|[a-z])$/i;
    let sentStart = 0;

    for (let i = 0; i < len; i++) {
      const ch = text[i];
      if (ch !== '.' && ch !== '?' && ch !== '!') continue;
      // Skip decimals like 19.5
      if (ch === '.' && i > 0 && i + 1 < len && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
        continue;
      }
      // Skip common abbreviations (Mr., Dr., e.g., single initials)
      if (ch === '.' && abbrevRe.test(text.slice(Math.max(0, i - 6), i))) {
        continue;
      }
      // Include trailing quotes/brackets/asterisks after punctuation
      let endIdx = i;
      while (endIdx + 1 < len && /["')\]*”]/.test(text[endIdx + 1])) {
        endIdx++;
      }
      const nextIdx = endIdx + 1;
      if (nextIdx >= len || text[nextIdx] === ' ') {
        let s = sentStart;
        while (s < endIdx && text[s] === ' ') s++;
        if (endIdx >= s) {
          spans.push({ start: s, end: endIdx });
        }
        sentStart = nextIdx + 1;
        i = endIdx;
      }
    }

    if (sentStart < len) {
      let s = sentStart;
      let e = len - 1;
      while (s <= e && text[s] === ' ') s++;
      while (e >= s && text[e] === ' ') e--;
      if (e >= s) spans.push({ start: s, end: e });
    }
    return spans;
  }

  function applyGuidedModeHighlights(passage, readerBody) {
    if (!readerBody) return;
    const officialGuided = Array.isArray(passage.guided_highlights) ? passage.guided_highlights : [];
    const paras = Array.isArray(passage.paraphrases) ? passage.paraphrases : [];
    const useOfficial = officialGuided.length > 0;
    if (!useOfficial && paras.length === 0) return;

    // Build quick tip lookup from paraphrases by qKey
    const tipByQ = new Map();
    for (const para of paras) {
      const qNumRaw = String(para.question_num || '').trim();
      const qKey = /^\d/.test(qNumRaw) ? `Q${qNumRaw}` : qNumRaw.toUpperCase();
      if (qKey && para.in_question && !tipByQ.has(qKey)) {
        tipByQ.set(qKey, para.in_question);
      }
    }

    const normForMatch = (s) =>
      String(s || '')
        .replace(/[’‘]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/[–—]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const prepared = [];
    if (useOfficial) {
      // Exact 1-to-1 highlights scraped directly from JumpInto Guided Mode
      for (const gh of officialGuided) {
        const snippetNorm = normForMatch(gh.text);
        if (snippetNorm.length < 2) continue;
        const qList = Array.isArray(gh.q) ? gh.q : [gh.q];
        for (const qRaw of qList) {
          const qNumRaw = String(qRaw || '').trim();
          const qDigits = qNumRaw.replace(/^Q/i, '').trim() || '?';
          const qKey = /^\d/.test(qNumRaw) ? `Q${qNumRaw}` : qNumRaw.toUpperCase();
          const qOrder = parseInt(qDigits, 10) || 9999;
          const qText = tipByQ.get(qKey);
          const tip = qText
            ? `Câu ${qDigits}: ${qText} (bấm để nhảy tới câu hỏi)`
            : `Căn cứ câu ${qDigits} (bấm để nhảy tới câu hỏi)`;
          prepared.push({ snippetNorm, qDigits, qKey, qOrder, tip, matched: false, exactSpan: true });
        }
      }
    } else {
      for (const para of paras) {
        const snippetNorm = normForMatch(para.in_passage);
        if (snippetNorm.length < 3) continue;
        const qNumRaw = String(para.question_num || '').trim();
        const qDigits = qNumRaw.replace(/^Q/i, '').trim() || '?';
        const qKey = /^\d/.test(qNumRaw) ? `Q${qNumRaw}` : qNumRaw.toUpperCase();
        const qOrder = parseInt(qDigits, 10) || 9999;
        const tip = para.in_question
          ? `Câu ${qDigits}: ${para.in_question} (bấm để nhảy tới câu hỏi)`
          : `Căn cứ câu ${qDigits} (bấm để nhảy tới câu hỏi)`;
        prepared.push({ snippetNorm, qDigits, qKey, qOrder, tip, matched: false, exactSpan: false });
      }
    }
    if (prepared.length === 0) return;

    const paraEls = readerBody.querySelectorAll('.reader-para');
    const containers = paraEls.length > 0 ? Array.from(paraEls) : [readerBody];

    for (const container of containers) {
      const { text, map } = buildNormalizedTextMap(container);
      if (!text || map.length === 0) continue;

      const sentences = useOfficial ? null : splitNormalizedSentences(text);
      const rawRanges = [];

      for (const item of prepared) {
        if (item.matched) continue;
        const startPos = text.indexOf(item.snippetNorm);
        if (startPos === -1) continue;
        const endPos = Math.min(map.length - 1, startPos + item.snippetNorm.length - 1);
        item.matched = true;

        let expStart = startPos;
        let expEnd = endPos;
        if (!item.exactSpan && sentences) {
          // Fallback when official guided_highlights is not scraped yet: expand to full sentence(s)
          for (let si = 0; si < sentences.length; si++) {
            const sent = sentences[si];
            if (sent.end >= startPos && sent.start <= endPos) {
              if (sent.start < expStart) expStart = sent.start;
              if (sent.end > expEnd) expEnd = sent.end;
            }
          }
        }
        rawRanges.push({ start: expStart, end: expEnd, item });
      }

      if (rawRanges.length === 0) continue;

      // Merge only truly overlapping sentence ranges (never merge merely adjacent sentences like Q2 & Q3)
      rawRanges.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
      const merged = [];
      for (const r of rawRanges) {
        const last = merged[merged.length - 1];
        if (last && r.start <= last.end) {
          if (r.end > last.end) last.end = r.end;
          if (!last.badges.has(r.item.qKey)) {
            last.badges.set(r.item.qKey, r.item);
          }
        } else {
          const badges = new Map();
          badges.set(r.item.qKey, r.item);
          merged.push({ start: r.start, end: r.end, badges });
        }
      }

      // Apply highlights from right to left so earlier text-node offsets stay valid
      for (let mIdx = merged.length - 1; mIdx >= 0; mIdx--) {
        const range = merged[mIdx];
        const segs = [];
        let curNode = map[range.start].node;
        let segStart = map[range.start].offset;
        let segEnd = map[range.start].offset + 1;

        for (let i = range.start + 1; i <= range.end; i++) {
          const entry = map[i];
          if (entry.node === curNode) {
            segEnd = entry.offset + 1;
          } else {
            segs.push({ node: curNode, start: segStart, end: segEnd });
            curNode = entry.node;
            segStart = entry.offset;
            segEnd = entry.offset + 1;
          }
        }
        segs.push({ node: curNode, start: segStart, end: segEnd });

        const sortedBadges = Array.from(range.badges.values()).sort((a, b) => a.qOrder - b.qOrder);
        const allQKeys = sortedBadges.map((b) => b.qKey).join(',');
        const primaryQKey = sortedBadges[0] ? sortedBadges[0].qKey : '';

        let lastMarkEl = null;
        // Iterate segments right-to-left AND keep `tn` alive for prefix [0, s) so earlier ranges sharing `tn` stay valid!
        for (let sIdx = segs.length - 1; sIdx >= 0; sIdx--) {
          const seg = segs[sIdx];
          const tn = seg.node;
          const full = tn.nodeValue || '';
          const s = Math.max(0, Math.min(full.length, seg.start));
          const e = Math.max(s, Math.min(full.length, seg.end));
          if (e <= s || !tn.parentNode) continue;

          const mark = document.createElement('mark');
          mark.className = 'guided-ev-mark';
          if (sIdx === 0) mark.classList.add('is-start');
          if (sIdx === segs.length - 1) mark.classList.add('is-end');
          mark.dataset.guidedQ = primaryQKey;
          mark.dataset.guidedQs = allQKeys;
          mark.textContent = full.slice(s, e);

          const parent = tn.parentNode;
          const afterNode = tn.nextSibling;
          const tailStr = full.slice(e);
          tn.nodeValue = full.slice(0, s);
          parent.insertBefore(mark, afterNode);
          if (tailStr) {
            parent.insertBefore(document.createTextNode(tailStr), afterNode);
          }

          if (sIdx === segs.length - 1) lastMarkEl = mark;
        }

        if (lastMarkEl) {
          let anchor = lastMarkEl;
          // If lastMarkEl is inside a vocab highlight span, place badge outside the span cleanly
          if (anchor.parentElement && anchor.parentElement.classList.contains('reader-hl-vocab') && !anchor.nextSibling) {
            anchor = anchor.parentElement;
          }
          for (const bItem of sortedBadges) {
            const badge = document.createElement('span');
            badge.className = 'guided-q-badge';
            badge.dataset.guidedQ = bItem.qKey;
            badge.title = bItem.tip;
            badge.textContent = bItem.qDigits;
            anchor.insertAdjacentElement('afterend', badge);
            anchor = badge;
          }
        }
      }
    }
  }

  // Single source of truth: prefer official JumpInto guided_highlights for qKey; fallback to sentence expansion
  function getGuidedSentenceInfo(passage, rawSnippet, qKey) {
    if (!passage) return null;
    const normQ = /^\d/.test(String(qKey || '')) ? `Q${qKey}` : String(qKey || '').toUpperCase();
    const snippetNorm = String(rawSnippet || '')
      .replace(/[’‘]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

    // 1) Official JumpInto Guided Mode highlight for this question
    if (normQ && Array.isArray(passage.guided_highlights) && passage.guided_highlights.length > 0) {
      const officialMatches = passage.guided_highlights.filter(
        (gh) => Array.isArray(gh.q) && gh.q.includes(normQ) && gh.text
      );
      if (officialMatches.length > 0) {
        const combined = officialMatches.map((gh) => gh.text).join(' … ');
        const combinedNorm = combined
          .replace(/[’‘]/g, "'")
          .replace(/[“”]/g, '"')
          .replace(/[–—]/g, '-')
          .toLowerCase();
        const idx = snippetNorm.length >= 3 ? combinedNorm.indexOf(snippetNorm) : -1;
        return {
          sentence: combined,
          matchStart: idx >= 0 ? idx : 0,
          matchEnd: idx >= 0 ? idx + snippetNorm.length : 0,
          official: true,
        };
      }
    }

    if (!Array.isArray(passage.passage_text) || snippetNorm.length < 3) return null;

    if (!passage._guidedParaIndex) {
      passage._guidedParaIndex = passage.passage_text.map((rawPara) => {
        const str = String(rawPara || '');
        const chars = [];
        const origOffsets = [];
        let prevSpace = false;
        for (let i = 0; i < str.length; i++) {
          const ch = str[i];
          if (/\s/.test(ch)) {
            if (chars.length === 0 || prevSpace) continue;
            chars.push(' ');
            origOffsets.push(i);
            prevSpace = true;
          } else {
            chars.push(normalizeGuidedChar(ch));
            origOffsets.push(i);
            prevSpace = false;
          }
        }
        const norm = chars.join('');
        return { raw: str, norm, origOffsets, sentences: splitNormalizedSentences(norm) };
      });
    }

    for (const pInfo of passage._guidedParaIndex) {
      const idx = pInfo.norm.indexOf(snippetNorm);
      if (idx === -1) continue;
      const endIdx = Math.min(pInfo.origOffsets.length - 1, idx + snippetNorm.length - 1);
      let expStart = idx;
      let expEnd = endIdx;
      for (let si = 0; si < pInfo.sentences.length; si++) {
        const s = pInfo.sentences[si];
        if (s.end >= idx && s.start <= endIdx) {
          if (s.start < expStart) expStart = s.start;
          if (s.end > expEnd) expEnd = s.end;
        }
      }
      const rawStart = pInfo.origOffsets[expStart] ?? 0;
      const rawEnd = (pInfo.origOffsets[expEnd] ?? pInfo.raw.length - 1) + 1;
      const matchStart = (pInfo.origOffsets[idx] ?? rawStart) - rawStart;
      const matchEnd = (pInfo.origOffsets[endIdx] ?? rawEnd - 1) + 1 - rawStart;
      return {
        sentence: pInfo.raw.slice(rawStart, rawEnd).trim(),
        matchStart: Math.max(0, matchStart),
        matchEnd: Math.max(0, matchEnd),
      };
    }
    return null;
  }

  function renderGuidedEvidenceSentenceHtml(passage, rawSnippet, qKey) {
    const info = getGuidedSentenceInfo(passage, rawSnippet, qKey);
    if (!info || !info.sentence) return '';
    const sent = info.sentence;
    const ms = Math.max(0, Math.min(sent.length, info.matchStart));
    const me = Math.max(ms, Math.min(sent.length, info.matchEnd));
    // Only render the full-sentence evidence bar when it adds context beyond the raw snippet
    const qDigits = String(qKey || '').replace(/^Q/i, '').trim();
    const highlightedSent =
      me > ms
        ? `${escapeHtml(sent.slice(0, ms))}<strong class="q-exp-ev-key">${escapeHtml(sent.slice(ms, me))}</strong>${escapeHtml(sent.slice(me))}`
        : escapeHtml(sent);
    return `
      <div class="q-exp-guided-ev">
        <span class="q-exp-guided-text">${highlightedSent}</span>${qDigits ? `<span class="guided-q-badge guided-q-badge-inline" data-guided-jump="${escapeHtml(qKey)}" title="Nhảy tới câu gợi ý số ${escapeHtml(qDigits)} trong bài">${escapeHtml(qDigits)}</span>` : ''}
      </div>
    `;
  }

  function jumpToGuidedEvidence(qKey, fallbackText) {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;
    if (!state.showReaderPane) state.showReaderPane = true;
    if (!state.guidedMode) {
      state.guidedMode = true;
      state.hideTranscriptText = false;
    }
    state.readerFocusQuery = '';
    renderPassageReader(p);

    const readerBody = document.getElementById('passage-reader-body');
    if (!readerBody) return;
    const normKey = /^\d/.test(String(qKey || '')) ? `Q${qKey}` : String(qKey || '').toUpperCase();
    const badge = normKey
      ? readerBody.querySelector(`.guided-q-badge[data-guided-q="${CSS.escape(normKey)}"]`)
      : null;

    if (badge) {
      // Pulse both the badge and all marks belonging to this question
      readerBody.querySelectorAll('.is-guided-active').forEach((el) => el.classList.remove('is-guided-active'));
      badge.classList.add('is-guided-active');
      const marks = Array.from(readerBody.querySelectorAll('mark.guided-ev-mark')).filter((m) => {
        const list = (m.dataset.guidedQs || m.dataset.guidedQ || '').split(',');
        return list.includes(normKey);
      });
      marks.forEach((m) => m.classList.add('is-guided-active'));
      (marks[0] || badge).scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        badge.classList.remove('is-guided-active');
        marks.forEach((m) => m.classList.remove('is-guided-active'));
      }, 1800);
      return;
    }

    if (fallbackText) {
      locateInPassage(fallbackText);
    }
  }

  // =========================================================
  // SCOPED READING PASSAGE SEARCH (TreeWalker + Ctrl+F)
  // =========================================================

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function clearReaderSearchHighlights() {
    const readerBody = document.getElementById('passage-reader-body');
    if (readerBody) {
      const marks = readerBody.querySelectorAll('mark.reader-search-mark');
      if (marks.length > 0) {
        const touchedParents = new Set();
        marks.forEach((mark) => {
          const parent = mark.parentNode;
          if (!parent) return;
          parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
          touchedParents.add(parent);
        });
        touchedParents.forEach((p) => {
          try { p.normalize(); } catch (_) {}
        });
        try { readerBody.normalize(); } catch (_) {}
      }
    }
    state.readerSearch.marks = [];
    state.readerSearch.activeIdx = -1;
  }

  function syncReaderSearchControls() {
    const countEl = document.getElementById('reader-search-count');
    const prevBtn = document.getElementById('reader-search-prev');
    const nextBtn = document.getElementById('reader-search-next');
    const clearBtn = document.getElementById('reader-search-clear');
    const q = state.readerSearch.query;
    const total = state.readerSearch.marks.length;
    const idx = state.readerSearch.activeIdx;

    if (clearBtn) clearBtn.classList.toggle('hidden', !q);
    if (prevBtn) prevBtn.disabled = total === 0;
    if (nextBtn) nextBtn.disabled = total === 0;
    if (countEl) {
      if (!q) {
        countEl.textContent = '';
        countEl.classList.remove('is-empty');
      } else if (total === 0) {
        countEl.textContent = '0/0';
        countEl.classList.add('is-empty');
      } else {
        countEl.textContent = `${idx + 1}/${total}`;
        countEl.classList.remove('is-empty');
      }
    }
  }

  function setActiveReaderSearchMark(newIdx, scroll = true) {
    const marks = state.readerSearch.marks;
    if (!marks || marks.length === 0) {
      state.readerSearch.activeIdx = -1;
      syncReaderSearchControls();
      return;
    }
    const len = marks.length;
    const wrapped = ((newIdx % len) + len) % len;
    if (state.readerSearch.activeIdx >= 0 && marks[state.readerSearch.activeIdx]) {
      marks[state.readerSearch.activeIdx].classList.remove('is-active');
    }
    state.readerSearch.activeIdx = wrapped;
    const activeMark = marks[wrapped];
    if (activeMark) {
      activeMark.classList.add('is-active');
      if (scroll) {
        activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    syncReaderSearchControls();
  }

  function applyReaderSearch(rawQuery, { scroll = true } = {}) {
    clearReaderSearchHighlights();
    const query = String(rawQuery || '');
    state.readerSearch.query = query;

    const trimmed = query.trim();
    if (!trimmed) {
      syncReaderSearchControls();
      return;
    }

    const readerBody = document.getElementById('passage-reader-body');
    if (!readerBody) {
      syncReaderSearchControls();
      return;
    }

    const regex = new RegExp(escapeRegExp(trimmed), 'gi');
    const walker = document.createTreeWalker(readerBody, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parentTag = node.parentElement ? node.parentElement.tagName : '';
        if (parentTag === 'SCRIPT' || parentTag === 'STYLE') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const matchedTextNodes = [];
    let currentNode;
    while ((currentNode = walker.nextNode())) {
      regex.lastIndex = 0;
      if (regex.test(currentNode.nodeValue)) {
        matchedTextNodes.push(currentNode);
      }
    }

    const marks = [];
    for (const textNode of matchedTextNodes) {
      const text = textNode.nodeValue || '';
      regex.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let lastIdx = 0;
      let m;
      while ((m = regex.exec(text)) !== null) {
        if (m[0].length === 0) break;
        if (m.index > lastIdx) {
          frag.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
        }
        const mark = document.createElement('mark');
        mark.className = 'reader-search-mark';
        mark.textContent = m[0];
        frag.appendChild(mark);
        marks.push(mark);
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx < text.length) {
        frag.appendChild(document.createTextNode(text.slice(lastIdx)));
      }
      if (textNode.parentNode) {
        textNode.parentNode.replaceChild(frag, textNode);
      }
    }

    state.readerSearch.marks = marks;
    if (marks.length > 0) {
      setActiveReaderSearchMark(0, scroll);
    } else {
      state.readerSearch.activeIdx = -1;
      syncReaderSearchControls();
    }
  }

  function stepReaderSearch(delta) {
    if (state.readerSearch.marks.length === 0) return;
    setActiveReaderSearchMark(state.readerSearch.activeIdx + delta, true);
  }

  function resetReaderSearch(clearInput = true) {
    clearReaderSearchHighlights();
    state.readerSearch.query = '';
    if (clearInput) {
      const inp = document.getElementById('reader-search-input');
      if (inp) inp.value = '';
    }
    syncReaderSearchControls();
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
      (v) =>
        resolveSenseKey('vocab', v.word, p.id) === vocabKey ||
        canonicalVocabKey(v.word, v.pos) === vocabKey
    );
    if (!targetItem) return;
    const resolvedCardKey = resolveSenseKey('vocab', targetItem.word, p.id);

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

    const card =
      document.querySelector(`.entry-card[data-card-vocab-key="${resolvedCardKey.replace(/"/g, '\\"')}"]`) ||
      document.querySelector(`.entry-card[data-card-vocab-key="${vocabKey.replace(/"/g, '\\"')}"]`);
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

  function termAppearsInPassage(passage, term) {
    const clean = String(term || '').trim();
    if (!clean || !Array.isArray(passage?.passage_text) || passage.passage_text.length === 0) return false;
    if (!passage._fullTextLower) {
      passage._fullTextLower = passage.passage_text.join(' ').toLowerCase();
    }
    const lower = clean.toLowerCase();
    if (passage._fullTextLower.includes(lower)) return true;
    // Check stem (e.g. "achieve" -> "achieving", "apply" -> "applied")
    const stem = lower.replace(/(?:e|y)$/i, '');
    if (stem.length >= 3 && passage._fullTextLower.includes(stem)) return true;
    return false;
  }

  function locateInQuestions(query) {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;
    state.passageSubTab = 'questions';
    renderPassageDetail();
    const tabContent = document.getElementById('passage-tab-content');
    if (!tabContent) return;
    const trimmed = String(query || '').trim();
    if (!trimmed) return;
    const stem = trimmed.replace(/(?:e|y)$/i, '');
    const regex = new RegExp(`\\b${escapeRegExp(stem.length >= 3 ? stem : trimmed)}\\w*\\b`, 'i');
    const walker = document.createTreeWalker(tabContent, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      const m = regex.exec(node.nodeValue || '');
      if (m) {
        const text = node.nodeValue || '';
        const frag = document.createDocumentFragment();
        if (m.index > 0) frag.appendChild(document.createTextNode(text.slice(0, m.index)));
        const mark = document.createElement('mark');
        mark.className = 'reader-search-mark is-active';
        mark.textContent = m[0];
        frag.appendChild(mark);
        if (m.index + m[0].length < text.length) {
          frag.appendChild(document.createTextNode(text.slice(m.index + m[0].length)));
        }
        node.parentNode.replaceChild(frag, node);
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    showToast(`Đã chuyển sang tab Câu hỏi (không tìm thấy nguyên văn "${trimmed}").`);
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
    state.hideTranscriptText = false;
    state.readerFocusQuery = query;
    setMobilePassageView('reader');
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

    const writingOpts = [1, 2]
      .map((task) => {
        const w = state.writingById.get(`cam${p.book}-t${p.test}-w${task}`);
        if (w) {
          return `<option value="writing:${escapeHtml(w.id)}">Writing • Task ${task} — ${escapeHtml(w.title)}</option>`;
        }
        return '';
      })
      .join('');

    const speakingOpts = [1, 2, 3]
      .map((part) => {
        const s = state.speakingById.get(`cam${p.book}-t${p.test}-s${part}`);
        if (s) {
          return `<option value="speaking:${escapeHtml(s.id)}">Speaking • Part ${part} — ${escapeHtml(s.title)}</option>`;
        }
        return '';
      })
      .join('');

    return `
      <select id="jump-book" class="meta-select" aria-label="Chọn cuốn Cambridge">${bookOpts}</select>
      <select id="jump-test" class="meta-select" aria-label="Chọn Test">${testOpts}</select>
      <select id="jump-part" class="meta-select" aria-label="Chọn Reading, Listening, Writing hoặc Speaking">${partOpts}${writingOpts}${speakingOpts}</select>
    `;
  }

  // =========================================================
  // JUMPINTO-STYLE INTERACTIVE QUESTIONS RENDERER & GRADER
  // =========================================================

  const QUIZ_STORAGE_KEY = 'ielts_kb_quiz_answers_v1';

  function loadSavedQuizAnswers(passageId) {
    try {
      const raw = localStorage.getItem(QUIZ_STORAGE_KEY);
      if (!raw) return {};
      const all = JSON.parse(raw);
      return all && typeof all[passageId] === 'object' && all[passageId] ? { ...all[passageId] } : {};
    } catch (_) {
      return {};
    }
  }

  function persistQuizAnswers(passageId, answers) {
    try {
      const raw = localStorage.getItem(QUIZ_STORAGE_KEY);
      const all = raw ? JSON.parse(raw) : {};
      all[passageId] = answers;
      localStorage.setItem(QUIZ_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {
      // ignore storage quota errors
    }
    scheduleServerSync();
  }

  function getQuizState(passageId) {
    if (!state.quizByPassage[passageId]) {
      state.quizByPassage[passageId] = {
        answers: loadSavedQuizAnswers(passageId),
        checked: false,
        showAnswers: false,
        showExplanations: false,
        revealedQs: new Set(),
        explainedQs: new Set(),
        hiddenExpQs: new Set(),
        flaggedQs: new Set(),
        activeQ: '',
      };
    }
    if (!state.quizByPassage[passageId].explainedQs) {
      state.quizByPassage[passageId].explainedQs = new Set();
    }
    if (!state.quizByPassage[passageId].hiddenExpQs) {
      state.quizByPassage[passageId].hiddenExpQs = new Set();
    }
    if (!state.quizByPassage[passageId].flaggedQs) {
      state.quizByPassage[passageId].flaggedQs = new Set();
    }
    if (typeof state.quizByPassage[passageId].activeQ !== 'string') {
      state.quizByPassage[passageId].activeQ = '';
    }
    return state.quizByPassage[passageId];
  }

  function isQuestionExpOpen(qState, qKey) {
    if (!qState || !qKey) return false;
    if (qState.showExplanations) {
      return !(qState.hiddenExpQs && qState.hiddenExpQs.has(qKey));
    }
    return Boolean(qState.explainedQs && qState.explainedQs.has(qKey));
  }

  function renderRevealBtnHtml(qKey, isRevealed) {
    return `<button type="button" class="ji-q-reveal-btn ${isRevealed ? 'is-revealed' : ''}" data-ji-reveal="${escapeHtml(qKey)}" title="${isRevealed ? 'Ẩn đáp án câu này' : 'Hiện đáp án câu này'}" aria-label="${isRevealed ? 'Ẩn đáp án' : 'Hiện đáp án'}">${isRevealed ? '🙈' : '👁'}</button>`;
  }

  function renderExpBtnHtml(qKey, isOpen) {
    return `<button type="button" class="ji-q-exp-btn ${isOpen ? 'is-open' : ''}" data-ji-exp="${escapeHtml(qKey)}" title="${isOpen ? 'Ẩn giải thích câu này' : 'Giải thích đáp án câu này'}" aria-label="Giải thích">💡</button>`;
  }

  function createRevealBtnEl(qKey, isRevealed) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ji-q-reveal-btn ${isRevealed ? 'is-revealed' : ''}`;
    btn.dataset.jiReveal = qKey;
    btn.title = isRevealed ? 'Ẩn đáp án câu này' : 'Hiện đáp án câu này';
    btn.setAttribute('aria-label', btn.title);
    btn.textContent = isRevealed ? '🙈' : '👁';
    return btn;
  }

  function createExpBtnEl(qKey, isOpen) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ji-q-exp-btn ${isOpen ? 'is-open' : ''}`;
    btn.dataset.jiExp = qKey;
    btn.title = isOpen ? 'Ẩn giải thích câu này' : 'Giải thích đáp án câu này';
    btn.setAttribute('aria-label', btn.title);
    btn.textContent = '💡';
    return btn;
  }

  function buildSingleQuestionExpInnerHtml(qNums, answerStr, parasByQ, hasPassageText) {
    const numList = Array.isArray(qNums) ? qNums : [qNums];
    const qKeys = [];
    for (const qn of numList) {
      const k = String(qn || '').trim().toUpperCase();
      if (!k) continue;
      const qKey = /^\d/.test(k) ? `Q${k}` : k;
      if (!qKeys.includes(qKey)) qKeys.push(qKey);
    }

    const passage = state.passagesById.get(state.selectedPassageId);
    const officialGuided = passage && Array.isArray(passage.guided_highlights) ? passage.guided_highlights : [];
    const guidedHits = [];
    if (officialGuided.length > 0) {
      for (const gh of officialGuided) {
        if (!gh || !gh.text || !Array.isArray(gh.q)) continue;
        const matchedQ = qKeys.find((qk) => gh.q.includes(qk));
        if (matchedQ) {
          guidedHits.push({ qKey: matchedQ, text: gh.text });
        }
      }
    }

    if (guidedHits.length > 0) {
      return guidedHits
        .map(({ qKey, text }) => {
          const qDigits = String(qKey || '').replace(/^Q/i, '').trim();
          return `
        <div class="q-exp-item">
          <div class="q-exp-body">
            <div class="q-exp-guided-ev">
              <span class="q-exp-guided-text">${escapeHtml(text)}</span>${qDigits ? `<span class="guided-q-badge guided-q-badge-inline" data-guided-jump="${escapeHtml(qKey)}" title="Nhảy tới câu gợi ý số ${escapeHtml(qDigits)} trong bài">${escapeHtml(qDigits)}</span>` : ''}
            </div>
          </div>
          ${
            hasPassageText
              ? `<button type="button" class="locate-btn" data-guided-jump="${escapeHtml(qKey)}" data-locate-text="${escapeHtml(text)}" title="Bật gợi ý và dóng đúng câu dẫn chứng trong bài">📍 Dóng</button>`
              : ''
          }
        </div>`;
        })
        .join('');
    }

    const isNg = String(answerStr || '').trim().toUpperCase() === 'NOT GIVEN';
    if (isNg) {
      return '<div class="q-exp-ng">Không có thông tin đề cập trong bài (NOT GIVEN).</div>';
    }
    return answerStr
      ? `<div class="q-exp-ng">Đáp án chuẩn: <strong>${escapeHtml(answerStr)}</strong></div>`
      : '<div class="q-exp-ng">Chưa có gợi ý dẫn chứng cho câu này.</div>';
  }

  function renderInlineExpBoxHtml(qNums, answerStr, parasByQ, hasPassageText) {
    return `<div class="ji-inline-exp">${buildSingleQuestionExpInnerHtml(qNums, answerStr, parasByQ, hasPassageText)}</div>`;
  }

  function createInlineExpBoxEl(qNums, answerStr, parasByQ, hasPassageText) {
    const div = document.createElement('div');
    div.className = 'ji-inline-exp';
    div.innerHTML = buildSingleQuestionExpInnerHtml(qNums, answerStr, parasByQ, hasPassageText);
    return div;
  }

  function stripQNumDigits(qNum) {
    return String(qNum || '').replace(/^Q/i, '').trim();
  }

  function normalizeIeltsAnswer(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[£$€%]/g, '')
      .replace(/[’‘`]/g, "'")
      .replace(/[“”"]/g, '')
      .replace(/[-–—]/g, ' ')
      .replace(/[.,;:!?]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function expandOptionalParens(ans) {
    const out = new Set();
    const clean = String(ans || '').trim();
    if (!clean) return [];
    out.add(clean.replace(/[()]/g, '').replace(/\s+/g, ' ').trim());
    if (/\([^)]+\)/.test(clean)) {
      out.add(clean.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim());
    }
    return Array.from(out).filter(Boolean);
  }

  function getAcceptedAnswerVariants(answerStr) {
    const parts = String(answerStr || '')
      .split(/\s*(?:\||\/|\bor\b)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const variants = new Set();
    for (const part of parts) {
      for (const expanded of expandOptionalParens(part)) {
        const norm = normalizeIeltsAnswer(expanded);
        if (norm) variants.add(norm);
      }
    }
    return Array.from(variants);
  }

  function checkSingleAnswer(userVal, answerStr) {
    const normUser = normalizeIeltsAnswer(userVal);
    if (!normUser) return false;
    const accepted = getAcceptedAnswerVariants(answerStr);
    return accepted.includes(normUser);
  }

  function formatDisplayAnswer(answerStr) {
    const parts = String(answerStr || '')
      .split(/\s*\|\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    return parts[0] || String(answerStr || '');
  }

  function formatInstructionBold(text) {
    let html = escapeHtml(text || '');
    const boldPatterns = [
      /\b(ONE WORD AND\/OR A NUMBER|NO MORE THAN (?:ONE|TWO|THREE|FOUR) WORDS?(?: AND\/OR A NUMBER)?|ONE WORD ONLY|TWO WORDS ONLY|THREE WORDS ONLY|A NUMBER ONLY)\b/g,
      /\b(TRUE|FALSE|NOT GIVEN|YES|NO)\b/g,
      /\b(TWO|THREE|FOUR)\s+(letters?|answers?)\b/gi,
    ];
    for (const re of boldPatterns) {
      html = html.replace(re, '<strong>$1</strong>');
    }
    return html;
  }

  function parseGroupInstruction(rawInstruction) {
    let text = String(rawInstruction || '').trim();
    let boxTitle = '';
    let exampleText = '';
    let optionList = [];

    // Extract option list like "(A) ... | (B) ..." or "(i) ... | (ii) ..."
    const optStartMatch = text.match(/(?:^|\s)(\((?:[A-Z]|[ivx]+)\)\s+[^|]+(?:\s*\|\s*\((?:[A-Z]|[ivx]+)\)\s+[^|]+)+)/i);
    if (optStartMatch) {
      const listRaw = optStartMatch[1].trim();
      text = text.replace(optStartMatch[1], '').trim();
      optionList = listRaw
        .split(/\s*\|\s*/)
        .map((seg) => {
          const m = seg.trim().match(/^\(([A-Z]|[ivx]+)\)\s*(.+)$/i);
          return m ? { code: m[1].trim(), label: m[2].trim() } : null;
        })
        .filter(Boolean);
    }

    // Extract trailing parenthesized title/example like "(One-day classes at Steynford College)" or "(JOB ENQUIRY — Example: ...)"
    const parenMatch = text.match(/\(([^()]{4,140})\)\s*$/);
    if (parenMatch) {
      const inner = parenMatch[1].trim();
      if (!/^(?:First|Second|1st|2nd|e\.g\.|NB)/i.test(inner)) {
        text = text.slice(0, parenMatch.index).trim();
        const exSplit = inner.split(/\s*[—–-]\s*Example:\s*/i);
        if (exSplit.length === 2) {
          boxTitle = exSplit[0].trim();
          exampleText = exSplit[1].trim();
        } else if (/^Example:\s*/i.test(inner)) {
          exampleText = inner.replace(/^Example:\s*/i, '').trim();
        } else {
          boxTitle = inner;
        }
      }
    }

    // Split instruction into clean lines like JumpInto ("Complete the table below." / "Write ONE WORD...")
    const lines = text
      .split(/(?<=[.?])\s+(?=(?:Write|Choose|Do the|Match|Label|Complete|Answer|NB|Use|Which|Look)\b)/)
      .map((s) => s.trim())
      .filter(Boolean);

    return { lines, boxTitle, exampleText, optionList };
  }

  let currentJiRenderCtx = { parasByQ: new Map(), hasPassageText: false };

  function renderBlankInputHtml(qNum, answerStr, qState) {
    const digits = stripQNumDigits(qNum);
    const val = typeof qState.answers[qNum] === 'string' ? qState.answers[qNum] : '';
    let stateCls = '';
    if (qState.checked) {
      stateCls = checkSingleAnswer(val, answerStr) ? 'is-correct' : 'is-wrong';
    }
    const isRevealed = qState.revealedQs.has(qNum);
    const isExpOpen = isQuestionExpOpen(qState, qNum);
    const showKey = (qState.checked && stateCls === 'is-wrong') || qState.showAnswers || isRevealed;
    return `
      <span class="ji-blank-wrap" data-q-wrap="${escapeHtml(qNum)}">
        <span class="ji-q-circle ${stateCls}">${escapeHtml(digits)}</span>
        <input
          type="text"
          class="ji-input ${stateCls}"
          data-ji-input="text"
          data-q="${escapeHtml(qNum)}"
          value="${escapeHtml(val)}"
          autocomplete="off"
          spellcheck="false"
          aria-label="Câu ${escapeHtml(digits)}"
        />
        ${answerStr ? renderRevealBtnHtml(qNum, isRevealed) : ''}
        ${renderExpBtnHtml(qNum, isExpOpen)}
        ${showKey && answerStr ? `<span class="ji-correct-tag">✓ ${escapeHtml(formatDisplayAnswer(answerStr))}</span>` : ''}
      </span>${isExpOpen ? renderInlineExpBoxHtml(qNum, answerStr, currentJiRenderCtx.parasByQ, currentJiRenderCtx.hasPassageText) : ''}
    `;
  }

  function replaceBlanksWithInput(text, qNum, answerStr, qState) {
    const str = String(text || '');
    const blankRe = /_{2,}|\.{4,}/;
    if (!blankRe.test(str)) {
      return escapeHtml(str);
    }
    const parts = str.split(blankRe);
    // Replace first blank with interactive input
    const before = escapeHtml(parts[0]);
    const after = escapeHtml(parts.slice(1).join(''));
    return `${before}${renderBlankInputHtml(qNum, answerStr, qState)}${after}`;
  }

  function splitSentencesForBullets(text) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    // Split on sentence end followed by uppercase letter (avoid splitting numbers like £67.50)
    const parts = clean.split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);
    return parts.length > 0 ? parts : [clean];
  }

  function tryBuildPipeTable(grp, parsedInst, qState) {
    const items = grp.items || [];
    if (items.length < 2) return null;
    // Require most items to contain " | " and "Key: Value"
    const pipeItems = items.filter((it) => String(it.text || '').includes(' | '));
    if (pipeItems.length < Math.ceil(items.length * 0.7)) return null;

    const colOrder = [];
    const firstColLabel = /class|course/i.test(`${parsedInst.boxTitle} ${grp.instruction}`)
      ? 'Course'
      : /day|date|schedule/i.test(`${parsedInst.boxTitle} ${grp.instruction}`)
        ? 'Day'
        : 'Topic';

    const rows = [];
    const rowByKey = new Map();

    for (const item of items) {
      const segs = String(item.text || '').split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
      if (segs.length === 0) continue;

      let firstVal = '';
      let startIdx = 0;
      if (!/^[A-Za-z][A-Za-z0-9\s/&-]{0,22}:\s*/.test(segs[0])) {
        firstVal = segs[0];
        startIdx = 1;
      }

      let rowObj = firstVal && rowByKey.has(firstVal.toLowerCase()) ? rowByKey.get(firstVal.toLowerCase()) : null;
      if (!rowObj) {
        rowObj = { first: firstVal, firstQ: null, cols: {} };
        if (/_{2,}/.test(firstVal)) {
          rowObj.firstQ = { num: item.num, answer: item.answer };
        }
        rows.push(rowObj);
        if (firstVal && !/_{2,}/.test(firstVal)) {
          rowByKey.set(firstVal.toLowerCase(), rowObj);
        }
      }

      for (let i = startIdx; i < segs.length; i++) {
        const m = segs[i].match(/^([A-Za-z][A-Za-z0-9\s/&-]{0,22}):\s*(.*)$/);
        if (m) {
          const colName = m[1].trim();
          const colVal = m[2].trim();
          if (!colOrder.includes(colName)) colOrder.push(colName);
          if (!rowObj.cols[colName]) rowObj.cols[colName] = [];
          rowObj.cols[colName].push({ text: colVal, num: item.num, answer: item.answer });
        } else {
          const fallbackCol = colOrder[colOrder.length - 1] || 'Details';
          if (!colOrder.includes(fallbackCol)) colOrder.push(fallbackCol);
          if (!rowObj.cols[fallbackCol]) rowObj.cols[fallbackCol] = [];
          rowObj.cols[fallbackCol].push({ text: segs[i], num: item.num, answer: item.answer });
        }
      }
    }

    if (colOrder.length === 0 || rows.length === 0) return null;

    const headerCells = [firstColLabel, ...colOrder]
      .map((h) => `<th>${escapeHtml(h)}</th>`)
      .join('');

    const bodyRows = rows
      .map((r) => {
        const firstHtml = r.firstQ
          ? replaceBlanksWithInput(r.first, r.firstQ.num, r.firstQ.answer, qState)
          : escapeHtml(r.first);

        const otherCells = colOrder
          .map((colName) => {
            const entries = r.cols[colName] || [];
            if (entries.length === 0) return '<td></td>';

            // Expand sentences for Notes/Details columns into JumpInto bullet list
            const isNotesLike = /notes?|details?|comments?|info|activities|features|description/i.test(colName);
            const flatBullets = [];
            let leadPrefix = '';

            for (const entry of entries) {
              const sents = isNotesLike ? splitSentencesForBullets(entry.text) : [entry.text];
              for (const sent of sents) {
                if (
                  isNotesLike &&
                  sents.length > 1 &&
                  /^Learn how to\s+/i.test(sent) &&
                  !leadPrefix
                ) {
                  leadPrefix = 'Learn how to';
                  flatBullets.push({
                    text: sent.replace(/^Learn how to\s+/i, ''),
                    num: entry.num,
                    answer: entry.answer,
                  });
                } else {
                  flatBullets.push({ text: sent, num: entry.num, answer: entry.answer });
                }
              }
            }

            if (isNotesLike && (flatBullets.length > 1 || leadPrefix)) {
              const lis = flatBullets
                .map((b) => `<li>${replaceBlanksWithInput(b.text, b.num, b.answer, qState)}</li>`)
                .join('');
              return `<td>${leadPrefix ? `<p class="ji-cell-lead">${escapeHtml(leadPrefix)}</p>` : ''}<ul class="ji-cell-list">${lis}</ul></td>`;
            }

            // Single entry (e.g. Date, Cost, or single Note)
            const single = flatBullets[0];
            return `<td>${replaceBlanksWithInput(single.text, single.num, single.answer, qState)}</td>`;
          })
          .join('');

        return `<tr><td>${firstHtml}</td>${otherCells}</tr>`;
      })
      .join('');

    return `
      <div class="ji-table-wrap">
        <table class="ji-table">
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `;
  }

  function tryBuildColonTable(grp, qState) {
    if (!/complete the table/i.test(grp.instruction || '')) return null;
    const items = grp.items || [];
    if (items.length < 2) return null;
    const colonCount = items.filter((it) => /^[^:]{2,45}:\s+/.test(String(it.text || ''))).length;
    if (colonCount < Math.ceil(items.length * 0.7)) return null;

    const rows = [];
    const rowByKey = new Map();
    let hasCommentCol = false;

    for (const item of items) {
      let raw = String(item.text || '').trim();
      let commentPart = '';

      const trailingComment = raw.match(/\s*\(Comment:\s*([^)]+)\)\s*$/i);
      if (trailingComment) {
        commentPart = trailingComment[1].trim();
        raw = raw.slice(0, trailingComment.index).trim();
        hasCommentCol = true;
      }

      const m = raw.match(/^([^:]{2,55}):\s*(.+)$/);
      let subject = m ? m[1].trim() : '';
      let detail = m ? m[2].trim() : raw;
      let isCommentOnly = false;

      if (/\(Comment\)$/i.test(subject)) {
        subject = subject.replace(/\s*\(Comment\)$/i, '').trim();
        isCommentOnly = true;
        hasCommentCol = true;
      }

      const key = /_{2,}/.test(subject) ? `__blank_${item.num}` : subject.toLowerCase();
      let rowObj = rowByKey.get(key);
      if (!rowObj) {
        rowObj = {
          subject,
          subjectItem: /_{2,}/.test(subject) ? item : null,
          details: [],
          comments: [],
        };
        rows.push(rowObj);
        rowByKey.set(key, rowObj);
      }

      if (isCommentOnly) {
        rowObj.comments.push({ text: detail, num: item.num, answer: item.answer });
      } else {
        rowObj.details.push({ text: detail, num: item.num, answer: item.answer });
        if (commentPart) {
          rowObj.comments.push({ text: commentPart, num: item.num, answer: item.answer });
        }
      }
    }

    const renderCellList = (arr) => {
      if (arr.length === 0) return '';
      if (arr.length === 1) return replaceBlanksWithInput(arr[0].text, arr[0].num, arr[0].answer, qState);
      return `<ul class="ji-cell-list">${arr
        .map((x) => `<li>${replaceBlanksWithInput(x.text, x.num, x.answer, qState)}</li>`)
        .join('')}</ul>`;
    };

    const thead = hasCommentCol
      ? '<thead><tr><th>Subject</th><th>Findings / Details</th><th>Comment</th></tr></thead>'
      : '<thead><tr><th>Subject</th><th>Details</th></tr></thead>';

    const tbody = rows
      .map((r) => {
        const subjHtml = r.subjectItem
          ? replaceBlanksWithInput(r.subject, r.subjectItem.num, r.subjectItem.answer, qState)
          : escapeHtml(r.subject);
        return `<tr>
          <td>${subjHtml}</td>
          <td>${renderCellList(r.details)}</td>
          ${hasCommentCol ? `<td>${renderCellList(r.comments)}</td>` : ''}
        </tr>`;
      })
      .join('');

    return `
      <div class="ji-table-wrap">
        <table class="ji-table">${thead}<tbody>${tbody}</tbody></table>
      </div>
    `;
  }

  function detectGroupType(grp, parsedInst) {
    const inst = String(grp.instruction || '');
    const items = grp.items || [];
    if (items.length === 0) return 'empty';

    const answersUpper = items.map((it) => String(it.answer || '').trim().toUpperCase());

    // 1. Choose TWO / THREE letters (multi-select checkbox group)
    const multiMatch = inst.match(/Choose\s+(TWO|THREE)\s+letters/i);
    if (
      multiMatch &&
      items.length >= 2 &&
      items.length <= 3 &&
      answersUpper.every((a) => /^[A-H]$/.test(a)) &&
      (parsedInst.optionList.length >= 4 || /\([A-Z]\)\s+[^|]+\|\s*\([A-Z]\)/.test(items[0].text || ''))
    ) {
      return 'multi_checkbox';
    }

    // 2. TRUE/FALSE/NOT GIVEN or YES/NO/NOT GIVEN
    if (
      answersUpper.every((a) => ['TRUE', 'FALSE', 'NOT GIVEN'].includes(a)) ||
      /TRUE\b.*FALSE\b.*NOT GIVEN/i.test(inst)
    ) {
      return 'tfng';
    }
    if (
      answersUpper.every((a) => ['YES', 'NO', 'NOT GIVEN'].includes(a)) ||
      /YES\b.*NO\b.*NOT GIVEN/i.test(inst)
    ) {
      return 'ynng';
    }

    // 3. Single-choice Multiple Choice
    const hasPerItemMcq = items.some(
      (it) =>
        (Array.isArray(it.options) && it.options.length >= 2) ||
        /\([A-Z]\)\s+[^|]+\|\s*\([A-Z]\)/.test(String(it.text || ''))
    );
    if (hasPerItemMcq) return 'mcq_single';

    // 4. Fill-in-the-blank (Table / Summary / Notes)
    const hasBlanks = items.some((it) => /_{2,}|\.{4,}/.test(String(it.text || '')));
    if (hasBlanks) {
      if (/complete the table/i.test(inst)) return 'table_completion';
      if (/complete the summary/i.test(inst)) return 'summary_completion';
      return 'notes_completion';
    }

    // 5. Matching (A-I, A-G, i-x)
    const allShortCodes = answersUpper.every((a) => /^([A-L]|[IVX]{1,4})$/i.test(a));
    if (allShortCodes) return 'matching';

    // 6. Short Answer Questions
    return 'short_answer';
  }

  function extractMatchingCodes(grp, parsedInst) {
    if (parsedInst.optionList.length > 0) {
      return parsedInst.optionList.map((o) => o.code);
    }
    const inst = String(grp.instruction || '');
    const letterRange = inst.match(/\b([A-L])\s*[-–—]\s*([A-L])\b/);
    if (letterRange) {
      const start = letterRange[1].charCodeAt(0);
      const end = letterRange[2].charCodeAt(0);
      if (end >= start && end - start <= 15) {
        const out = [];
        for (let c = start; c <= end; c++) out.push(String.fromCharCode(c));
        return out;
      }
    }
    const romanRange = inst.match(/\b(i)\s*[-–—]\s*([ivx]{1,4})\b/i);
    if (romanRange) {
      const romans = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];
      const endIdx = romans.indexOf(romanRange[2].toLowerCase());
      if (endIdx > 0) return romans.slice(0, endIdx + 1);
    }
    // Fallback: collect unique answers + expand A..maxLetter
    const answers = (grp.items || []).map((it) => String(it.answer || '').trim()).filter(Boolean);
    if (answers.every((a) => /^[A-L]$/i.test(a))) {
      const maxCode = Math.max(...answers.map((a) => a.toUpperCase().charCodeAt(0)), 'E'.charCodeAt(0));
      const out = [];
      for (let c = 65; c <= maxCode; c++) out.push(String.fromCharCode(c));
      return out;
    }
    return Array.from(new Set(answers));
  }

  function parseSingleMcqItem(item) {
    if (Array.isArray(item.options) && item.options.length > 0) {
      const opts = item.options.map((raw) => {
        const m = String(raw).trim().match(/^\(?([A-Z])\)?[.)]?\s*(.+)$/i);
        return m ? { code: m[1].toUpperCase(), label: m[2].trim() } : { code: raw, label: raw };
      });
      return { stem: String(item.text || '').trim(), options: opts };
    }
    const raw = String(item.text || '');
    const idx = raw.search(/\([A-Z]\)\s+/);
    if (idx === -1) return { stem: raw, options: [] };
    const stem = raw.slice(0, idx).replace(/:\s*$/, '').trim();
    const rest = raw.slice(idx);
    const options = rest
      .split(/\s*\|\s*/)
      .map((seg) => {
        const m = seg.trim().match(/^\(([A-Z])\)\s*(.+)$/i);
        return m ? { code: m[1].toUpperCase(), label: m[2].trim() } : null;
      })
      .filter(Boolean);
    return { stem, options };
  }

  function renderOptionBoxHtml(optionList, title = 'Options') {
    if (!optionList || optionList.length === 0) return '';
    return `
      <div class="ji-option-box">
        <div class="ji-option-box-title">${escapeHtml(title)}</div>
        <ul class="ji-option-box-grid">
          ${optionList
            .map(
              (o) => `<li><span class="ji-opt-code">${escapeHtml(o.code)}</span><span>${escapeHtml(o.label)}</span></li>`
            )
            .join('')}
        </ul>
      </div>
    `;
  }

  function renderGroupExplanationsDrawer(grp, parasByQ, hasPassageText) {
    const items = grp.items || [];
    if (items.length === 0) return '';
    return `
      <div class="ji-exp-drawer">
        <div class="ji-exp-drawer-title">💡 Đáp án &amp; Gợi ý dẫn chứng trong bài</div>
        ${items
          .map((qi) => {
            return `
              <div class="ji-exp-row">
                <div class="ji-exp-row-main">
                  <div class="ji-exp-row-head">
                    <span class="q-num-badge">${escapeHtml(qi.num)}</span>
                    ${qi.answer ? `<span class="q-answer-pill">${escapeHtml(qi.answer)}</span>` : ''}
                  </div>
                  ${buildSingleQuestionExpInnerHtml(qi.num, qi.answer, parasByQ, hasPassageText)}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function computeQuizScore(p, qState) {
    const qGroups = Array.isArray(p.questions) ? p.questions : [];
    let total = 0;
    let correct = 0;

    for (let gIdx = 0; gIdx < qGroups.length; gIdx++) {
      const grp = qGroups[gIdx];
      const items = grp.items || [];
      const parsedInst = parseGroupInstruction(grp.instruction);
      const gType = detectGroupType(grp, parsedInst);

      if (gType === 'multi_checkbox') {
        const groupKey = `__multi_${gIdx}`;
        const picked = Array.isArray(qState.answers[groupKey]) ? qState.answers[groupKey] : [];
        const expectedSet = new Set(items.map((it) => String(it.answer || '').trim().toUpperCase()));
        total += items.length;
        for (const ch of picked) {
          if (expectedSet.has(String(ch).toUpperCase())) correct++;
        }
      } else {
        for (const item of items) {
          total++;
          const userVal = qState.answers[item.num];
          if (checkSingleAnswer(userVal, item.answer)) correct++;
        }
      }
    }
    return { correct, total };
  }

  function renderJumpIntoGroupHtml(grp, gIdx, qState, parasByQ, hasPassageText) {
    const parsedInst = parseGroupInstruction(grp.instruction);
    const gType = detectGroupType(grp, parsedInst);
    const items = grp.items || [];

    const instHtml = parsedInst.lines
      .map((line) => `<p>${formatInstructionBold(line)}</p>`)
      .join('');

    let bodyHtml = '';

    if (gType === 'table_completion') {
      const pipeTable = tryBuildPipeTable(grp, parsedInst, qState);
      const colonTable = !pipeTable ? tryBuildColonTable(grp, qState) : null;
      if (pipeTable) {
        bodyHtml = pipeTable;
      } else if (colonTable) {
        bodyHtml = colonTable;
      } else {
        bodyHtml = `
          <div class="ji-notes-box">
            <ul class="ji-notes-list">
              ${items.map((it) => `<li>${replaceBlanksWithInput(it.text, it.num, it.answer, qState)}</li>`).join('')}
            </ul>
          </div>
        `;
      }
    } else if (gType === 'summary_completion') {
      let summaryTitle = parsedInst.boxTitle;
      const sentencesHtml = items
        .map((it, idx) => {
          let txt = String(it.text || '').trim();
          if (idx === 0 && !summaryTitle) {
            const leadTitle = txt.match(/^([A-Z][^:.!?]{3,55}):\s+(.+)$/);
            if (leadTitle) {
              summaryTitle = leadTitle[1].trim();
              txt = leadTitle[2].trim();
            }
          }
          return replaceBlanksWithInput(txt, it.num, it.answer, qState);
        })
        .join(' ');
      if (summaryTitle && !parsedInst.boxTitle) {
        parsedInst.boxTitle = summaryTitle;
      }
      bodyHtml = `
        ${parsedInst.optionList.length > 0 ? renderOptionBoxHtml(parsedInst.optionList, 'Word Bank') : ''}
        <div class="ji-notes-box">
          <p class="ji-summary-para">${sentencesHtml}</p>
        </div>
      `;
    } else if (gType === 'notes_completion') {
      // Group consecutive items sharing a bold prefix like "Extra benefits: ..."
      const blocks = [];
      let lastPrefix = null;
      for (const it of items) {
        const txt = String(it.text || '').trim();
        const m = txt.match(/^([A-Za-z][A-Za-z0-9\s/&-]{2,32}):\s+(.+)$/);
        if (m && !/_{2,}/.test(m[1])) {
          const pref = m[1].trim();
          const rest = m[2].trim();
          const countSame = items.filter((x) => String(x.text || '').trim().startsWith(`${pref}:`)).length;
          if (countSame >= 2) {
            if (lastPrefix !== pref) {
              blocks.push({ kind: 'subhead', text: pref });
              lastPrefix = pref;
            }
            blocks.push({ kind: 'bullet', text: rest, num: it.num, answer: it.answer });
            continue;
          }
        }
        lastPrefix = null;
        blocks.push({ kind: 'bullet', text: txt, num: it.num, answer: it.answer });
      }

      let notesInner = '';
      let inUl = false;
      for (const b of blocks) {
        if (b.kind === 'subhead') {
          if (inUl) {
            notesInner += '</ul>';
            inUl = false;
          }
          notesInner += `<div class="ji-notes-subhead">${escapeHtml(b.text)}</div>`;
        } else {
          if (!inUl) {
            notesInner += '<ul class="ji-notes-list">';
            inUl = true;
          }
          notesInner += `<li>${replaceBlanksWithInput(b.text, b.num, b.answer, qState)}</li>`;
        }
      }
      if (inUl) notesInner += '</ul>';

      bodyHtml = `
        ${parsedInst.optionList.length > 0 ? renderOptionBoxHtml(parsedInst.optionList, 'Word Bank') : ''}
        <div class="ji-notes-box">${notesInner}</div>
      `;
    } else if (gType === 'tfng' || gType === 'ynng') {
      const choices = gType === 'tfng' ? ['TRUE', 'FALSE', 'NOT GIVEN'] : ['YES', 'NO', 'NOT GIVEN'];
      bodyHtml = `
        <div class="ji-q-list">
          ${items
            .map((it) => {
              const digits = stripQNumDigits(it.num);
              const val = String(qState.answers[it.num] || '').toUpperCase();
              const correctAns = String(it.answer || '').trim().toUpperCase();
              const isRevealed = qState.revealedQs.has(it.num);
              const isExpOpen = isQuestionExpOpen(qState, it.num);
              const blockCls = qState.checked
                ? val === correctAns
                  ? 'is-correct'
                  : 'is-wrong'
                : '';
              const showKey = (qState.checked && val !== correctAns) || qState.showAnswers || isRevealed;
              return `
                <div class="ji-q-block ${blockCls}" data-q-anchor="${escapeHtml(it.num)}">
                  <div class="ji-q-stem">
                    <span class="ji-q-circle ${blockCls}">${escapeHtml(digits)}</span>
                    <div class="ji-q-stem-text">${escapeHtml(it.text)}</div>
                    ${correctAns ? renderRevealBtnHtml(it.num, isRevealed) : ''}
                    ${renderExpBtnHtml(it.num, isExpOpen)}
                  </div>
                  <div class="ji-radio-row">
                    ${choices
                      .map((ch) => {
                        const isSel = val === ch;
                        let lblCls = isSel ? 'is-selected' : '';
                        if (qState.checked || qState.showAnswers || isRevealed) {
                          if (ch === correctAns) lblCls = 'is-correct-choice';
                          else if (isSel && qState.checked) lblCls = 'is-wrong-choice';
                        }
                        return `
                          <label class="ji-choice-label ${lblCls}">
                            <input
                              type="radio"
                              name="ji_radio_${escapeHtml(it.num)}"
                              data-ji-input="radio"
                              data-q="${escapeHtml(it.num)}"
                              value="${escapeHtml(ch)}"
                              ${isSel ? 'checked' : ''}
                            />
                            <span>${escapeHtml(ch)}</span>
                          </label>
                        `;
                      })
                      .join('')}
                    ${showKey && correctAns ? `<span class="ji-correct-tag">✓ ${escapeHtml(correctAns)}</span>` : ''}
                  </div>
                  ${isExpOpen ? renderInlineExpBoxHtml(it.num, it.answer, parasByQ, hasPassageText) : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else if (gType === 'multi_checkbox') {
      const groupKey = `__multi_${gIdx}`;
      const maxPick = items.length;
      const picked = Array.isArray(qState.answers[groupKey]) ? qState.answers[groupKey] : [];
      const expectedSet = new Set(items.map((it) => String(it.answer || '').trim().toUpperCase()));
      let options = parsedInst.optionList;
      let stem = '';
      if (options.length === 0) {
        const parsedFirst = parseSingleMcqItem(items[0]);
        options = parsedFirst.options;
        stem = parsedFirst.stem.replace(/\s*\((?:First|1st)\s+(?:choice|answer)\)\s*$/i, '').trim();
      } else {
        stem = String(items[0].text || '')
          .replace(/\s*\((?:First|1st)\s+(?:choice|answer)\).*$/i, '')
          .trim();
      }
      const numsLabel = items.map((it) => stripQNumDigits(it.num)).join('–');
      const isRevealed = qState.revealedQs.has(groupKey);
      const isExpOpen = isQuestionExpOpen(qState, groupKey);
      const allCorrect =
        qState.checked &&
        picked.length === expectedSet.size &&
        picked.every((c) => expectedSet.has(c.toUpperCase()));
      const blockCls = qState.checked ? (allCorrect ? 'is-correct' : 'is-wrong') : '';
      const showKey = (qState.checked && !allCorrect) || qState.showAnswers || isRevealed;

      bodyHtml = `
        <div class="ji-q-list">
          <div class="ji-q-block ${blockCls}" data-q-anchors="${escapeHtml(items.map((it) => it.num).join(','))}">
            <div class="ji-q-stem">
              <span class="ji-q-circle ${blockCls}">${escapeHtml(numsLabel)}</span>
              <div class="ji-q-stem-text">${escapeHtml(stem)}</div>
              ${renderRevealBtnHtml(groupKey, isRevealed)}
              ${renderExpBtnHtml(groupKey, isExpOpen)}
            </div>
            <div class="ji-radio-col">
              ${options
                .map((opt) => {
                  const code = opt.code.toUpperCase();
                  const isSel = picked.includes(code);
                  let lblCls = isSel ? 'is-selected' : '';
                  if (qState.checked || qState.showAnswers || isRevealed) {
                    if (expectedSet.has(code)) lblCls = 'is-correct-choice';
                    else if (isSel && qState.checked) lblCls = 'is-wrong-choice';
                  }
                  return `
                    <label class="ji-choice-label ${lblCls}">
                      <input
                        type="checkbox"
                        data-ji-input="checkbox"
                        data-q-group="${escapeHtml(groupKey)}"
                        data-max-pick="${maxPick}"
                        value="${escapeHtml(code)}"
                        ${isSel ? 'checked' : ''}
                      />
                      <span><strong>${escapeHtml(code)}</strong>. ${escapeHtml(opt.label)}</span>
                    </label>
                  `;
                })
                .join('')}
              ${
                showKey
                  ? `<div style="margin-top:4px;"><span class="ji-correct-tag">✓ ${escapeHtml(Array.from(expectedSet).sort().join(', '))}</span></div>`
                  : ''
              }
            </div>
            ${isExpOpen ? renderInlineExpBoxHtml(items.map((it) => it.num), Array.from(expectedSet).sort().join(', '), parasByQ, hasPassageText) : ''}
          </div>
        </div>
      `;
    } else if (gType === 'mcq_single') {
      bodyHtml = `
        <div class="ji-q-list">
          ${items
            .map((it) => {
              const digits = stripQNumDigits(it.num);
              const { stem, options } = parseSingleMcqItem(it);
              const val = String(qState.answers[it.num] || '').toUpperCase();
              const correctAns = String(it.answer || '').trim().toUpperCase();
              const isRevealed = qState.revealedQs.has(it.num);
              const isExpOpen = isQuestionExpOpen(qState, it.num);
              const blockCls = qState.checked
                ? val === correctAns
                  ? 'is-correct'
                  : 'is-wrong'
                : '';
              const showKey = (qState.checked && val !== correctAns) || qState.showAnswers || isRevealed;
              return `
                <div class="ji-q-block ${blockCls}" data-q-anchor="${escapeHtml(it.num)}">
                  <div class="ji-q-stem">
                    <span class="ji-q-circle ${blockCls}">${escapeHtml(digits)}</span>
                    <div class="ji-q-stem-text">${escapeHtml(stem)}</div>
                    ${correctAns ? renderRevealBtnHtml(it.num, isRevealed) : ''}
                    ${renderExpBtnHtml(it.num, isExpOpen)}
                  </div>
                  <div class="ji-radio-col">
                    ${options
                      .map((opt) => {
                        const isSel = val === opt.code;
                        let lblCls = isSel ? 'is-selected' : '';
                        if (qState.checked || qState.showAnswers || isRevealed) {
                          if (opt.code === correctAns) lblCls = 'is-correct-choice';
                          else if (isSel && qState.checked) lblCls = 'is-wrong-choice';
                        }
                        return `
                          <label class="ji-choice-label ${lblCls}">
                            <input
                              type="radio"
                              name="ji_radio_${escapeHtml(it.num)}"
                              data-ji-input="radio"
                              data-q="${escapeHtml(it.num)}"
                              value="${escapeHtml(opt.code)}"
                              ${isSel ? 'checked' : ''}
                            />
                            <span><strong>${escapeHtml(opt.code)}</strong>. ${escapeHtml(opt.label)}</span>
                          </label>
                        `;
                      })
                      .join('')}
                    ${showKey && correctAns ? `<div style="margin-top:4px;"><span class="ji-correct-tag">✓ ${escapeHtml(correctAns)}</span></div>` : ''}
                  </div>
                  ${isExpOpen ? renderInlineExpBoxHtml(it.num, it.answer, parasByQ, hasPassageText) : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else if (gType === 'matching') {
      const codes = extractMatchingCodes(grp, parsedInst);
      bodyHtml = `
        ${parsedInst.optionList.length > 0 ? renderOptionBoxHtml(parsedInst.optionList, 'List of Options') : ''}
        <div class="ji-q-list">
          ${items
            .map((it) => {
              const digits = stripQNumDigits(it.num);
              const val = String(qState.answers[it.num] || '');
              const isRight = checkSingleAnswer(val, it.answer);
              const isRevealed = qState.revealedQs.has(it.num);
              const isExpOpen = isQuestionExpOpen(qState, it.num);
              const rowCls = qState.checked ? (isRight ? 'is-correct' : 'is-wrong') : '';
              const showKey = (qState.checked && !isRight) || qState.showAnswers || isRevealed;
              return `
                <div class="ji-matching-row ${rowCls}" data-q-anchor="${escapeHtml(it.num)}" style="flex-wrap:wrap;">
                  <div class="ji-matching-left">
                    <span class="ji-q-circle ${rowCls}">${escapeHtml(digits)}</span>
                    <span>${escapeHtml(it.text)}</span>
                  </div>
                  <div class="ji-matching-right">
                    <select class="ji-select ${rowCls}" data-ji-input="select" data-q="${escapeHtml(it.num)}" aria-label="Câu ${escapeHtml(digits)}">
                      <option value="">—</option>
                      ${codes
                        .map(
                          (c) =>
                            `<option value="${escapeHtml(c)}" ${val.toLowerCase() === c.toLowerCase() ? 'selected' : ''}>${escapeHtml(c)}</option>`
                        )
                        .join('')}
                    </select>
                    ${it.answer ? renderRevealBtnHtml(it.num, isRevealed) : ''}
                    ${renderExpBtnHtml(it.num, isExpOpen)}
                    ${showKey && it.answer ? `<span class="ji-correct-tag">✓ ${escapeHtml(formatDisplayAnswer(it.answer))}</span>` : ''}
                  </div>
                  ${isExpOpen ? `<div style="width:100%;">${renderInlineExpBoxHtml(it.num, it.answer, parasByQ, hasPassageText)}</div>` : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else {
      // Short Answer Questions
      bodyHtml = `
        <div class="ji-q-list">
          ${items
            .map((it) => {
              const digits = stripQNumDigits(it.num);
              const val = typeof qState.answers[it.num] === 'string' ? qState.answers[it.num] : '';
              const isRight = checkSingleAnswer(val, it.answer);
              const isRevealed = qState.revealedQs.has(it.num);
              const isExpOpen = isQuestionExpOpen(qState, it.num);
              const cls = qState.checked ? (isRight ? 'is-correct' : 'is-wrong') : '';
              const showKey = (qState.checked && !isRight) || qState.showAnswers || isRevealed;
              return `
                <div class="ji-q-block ${cls}" data-q-anchor="${escapeHtml(it.num)}">
                  <div class="ji-q-stem">
                    <span class="ji-q-circle ${cls}">${escapeHtml(digits)}</span>
                    <div class="ji-q-stem-text">${escapeHtml(it.text)}</div>
                  </div>
                  <div class="ji-short-answer-row">
                    <input
                      type="text"
                      class="ji-input ${cls}"
                      data-ji-input="text"
                      data-q="${escapeHtml(it.num)}"
                      value="${escapeHtml(val)}"
                      placeholder="Nhập đáp án..."
                      autocomplete="off"
                      spellcheck="false"
                    />
                    ${it.answer ? renderRevealBtnHtml(it.num, isRevealed) : ''}
                    ${renderExpBtnHtml(it.num, isExpOpen)}
                    ${showKey && it.answer ? `<span class="ji-correct-tag">✓ ${escapeHtml(formatDisplayAnswer(it.answer))}</span>` : ''}
                  </div>
                  ${isExpOpen ? renderInlineExpBoxHtml(it.num, it.answer, parasByQ, hasPassageText) : ''}
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    return `
      <section class="ji-group">
        <h3 class="ji-group-heading">${escapeHtml(grp.group)}</h3>
        ${instHtml ? `<div class="ji-instruction">${instHtml}</div>` : ''}
        ${parsedInst.boxTitle ? `<div class="ji-box-title">${escapeHtml(parsedInst.boxTitle)}</div>` : ''}
        ${parsedInst.exampleText ? `<div class="ji-example-banner"><strong>Example:</strong> ${escapeHtml(parsedInst.exampleText)}</div>` : ''}
        ${bodyHtml}
        ${qState.showExplanations ? renderGroupExplanationsDrawer(grp, parasByQ, hasPassageText) : ''}
      </section>
    `;
  }

  function hydrateRawJumpIntoHtml(container, p, qState) {
    const rawRoot = container.querySelector('.ji-raw-html');
    if (!rawRoot) return;

    const qGroups = Array.isArray(p.questions) ? p.questions : [];
    const answerByQ = new Map();
    const groupMetaByQ = new Map();
    const multiGroups = [];

    qGroups.forEach((grp, gIdx) => {
      const parsedInst = parseGroupInstruction(grp.instruction);
      const gType = detectGroupType(grp, parsedInst);
      const codes = extractMatchingCodes(grp, parsedInst);
      if (gType === 'multi_checkbox') {
        multiGroups.push({
          gIdx,
          groupKey: `__multi_${gIdx}`,
          maxPick: (grp.items || []).length || 2,
          nums: (grp.items || []).map((it) => stripQNumDigits(it.num)),
          expectedSet: new Set((grp.items || []).map((it) => String(it.answer || '').trim().toUpperCase())),
        });
      }
      for (const it of grp.items || []) {
        answerByQ.set(it.num, it.answer || '');
        groupMetaByQ.set(it.num, { grp, gIdx, gType, codes });
      }
    });

    // 1. Style group headers ("Questions 1-10") and TFNG/YNNG legend tables
    rawRoot.querySelectorAll('strong').forEach((st) => {
      const txt = (st.textContent || '').trim();
      if (/^Questions?\s+\d+/i.test(txt) && st.parentElement && st.parentElement.children.length === 1) {
        st.parentElement.classList.add('ji-raw-group-head');
      }
    });
    rawRoot.querySelectorAll('table').forEach((tbl) => {
      const firstCell = (tbl.querySelector('td')?.textContent || '').trim().toUpperCase();
      if (['TRUE', 'YES'].includes(firstCell) && !tbl.querySelector('th')) {
        tbl.classList.add('ji-legend-table');
      }
    });

    // Helper to find closest question number from preceding siblings / ancestors
    function findNearestQNum(el) {
      const prev = el.previousElementSibling;
      if (prev) {
        const pm = (prev.textContent || '').trim().match(/^(\d{1,2})$/);
        if (pm) return `Q${Number(pm[1])}`;
      }
      let cur = el.parentElement;
      for (let depth = 0; depth < 6 && cur && cur !== rawRoot; depth++) {
        let sib = cur.previousElementSibling;
        while (sib) {
          const firstSpanText = (sib.querySelector('span')?.textContent || '').trim();
          const fm = firstSpanText.match(/^(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?$/);
          if (fm) return `Q${Number(fm[1])}`;
          const m = (sib.textContent || '').trim().match(/^(\d{1,2})(?!\d)/);
          if (m) return `Q${Number(m[1])}`;
          sib = sib.previousElementSibling;
        }
        cur = cur.parentElement;
      }
      return '';
    }

    // 2. Hydrate text <input data-q="Q..."> and style its preceding circled number
    rawRoot.querySelectorAll('input[data-q]').forEach((el) => {
      if (el.disabled) return;
      const qNum = el.dataset.q;
      const ans = answerByQ.get(qNum) || '';
      const saved = qState.answers[qNum];
      const isRevealed = qState.revealedQs.has(qNum);
      const isExpOpen = isQuestionExpOpen(qState, qNum);
      el.dataset.jiInput = 'text';
      el.classList.add('ji-input');
      el.value = typeof saved === 'string' ? saved : '';
      el.setAttribute('autocomplete', 'off');
      el.setAttribute('spellcheck', 'false');

      const prev = el.previousElementSibling;
      if (prev && /^\d{1,2}$/.test((prev.textContent || '').trim())) {
        prev.classList.add('ji-q-circle');
      }

      let afterEl = el;
      if (ans) {
        const revBtn = createRevealBtnEl(qNum, isRevealed);
        el.insertAdjacentElement('afterend', revBtn);
        afterEl = revBtn;
      }
      const expBtn = createExpBtnEl(qNum, isExpOpen);
      afterEl.insertAdjacentElement('afterend', expBtn);
      afterEl = expBtn;

      if (qState.checked) {
        const ok = checkSingleAnswer(el.value, ans);
        el.classList.toggle('is-correct', ok);
        el.classList.toggle('is-wrong', !ok);
        if (prev && prev.classList.contains('ji-q-circle')) {
          prev.classList.toggle('is-correct', ok);
          prev.classList.toggle('is-wrong', !ok);
        }
        if ((!ok || isRevealed) && ans) {
          const tag = document.createElement('span');
          tag.className = 'ji-correct-tag';
          tag.textContent = `✓ ${formatDisplayAnswer(ans)}`;
          afterEl.insertAdjacentElement('afterend', tag);
          afterEl = tag;
        }
      } else if ((qState.showAnswers || isRevealed) && ans) {
        const tag = document.createElement('span');
        tag.className = 'ji-correct-tag';
        tag.textContent = `✓ ${formatDisplayAnswer(ans)}`;
        afterEl.insertAdjacentElement('afterend', tag);
        afterEl = tag;
      }
      if (isExpOpen) {
        const expBox = createInlineExpBoxEl(qNum, ans, currentJiRenderCtx.parasByQ, currentJiRenderCtx.hasPassageText);
        afterEl.insertAdjacentElement('afterend', expBox);
      }
    });

    // 3. Hydrate JumpInto Radix UI <button> controls (Radio, Checkbox, Dropdown)
    const buttons = Array.from(rawRoot.querySelectorAll('button')).filter(
      (b) => !b.classList.contains('ji-q-reveal-btn') && !b.classList.contains('ji-q-exp-btn')
    );
    const radioGroupsSeen = new Map();
    const checkboxGroupCounter = new Map();
    const stemRevealAdded = new Set();

    function findStemRowFor(el) {
      let cur = el.parentElement;
      for (let depth = 0; depth < 6 && cur && cur !== rawRoot; depth++) {
        let sib = cur.previousElementSibling;
        while (sib) {
          const firstSpanText = (sib.querySelector('span')?.textContent || '').trim();
          if (/^\d{1,2}(?:\s*[-–]\s*\d{1,2})?$/.test(firstSpanText)) return sib;
          sib = sib.previousElementSibling;
        }
        cur = cur.parentElement;
      }
      return null;
    }

    for (const btn of buttons) {
      if (!btn.isConnected) continue;
      const valAttr = (btn.getAttribute('value') || '').trim();
      const btnText = (btn.textContent || '').trim();

      // 3a. Checkbox: <button type="button" value="on"></button>
      if (valAttr === 'on') {
        const row = btn.parentElement;
        const labelSpan = btn.nextElementSibling;
        const labelText = (labelSpan?.textContent || '').trim();
        const codeMatch = labelText.match(/^([A-H])[.)\s]/i);
        const optCode = codeMatch ? codeMatch[1].toUpperCase() : '';
        const listWrap = row?.parentElement;

        // Match to multiGroups entry
        let mg = null;
        if (listWrap && checkboxGroupCounter.has(listWrap)) {
          mg = checkboxGroupCounter.get(listWrap);
        } else {
          const nearQ = findNearestQNum(btn);
          const nearDigits = stripQNumDigits(nearQ);
          mg =
            multiGroups.find((g) => g.nums.includes(nearDigits)) ||
            multiGroups[checkboxGroupCounter.size] ||
            null;
          if (listWrap && mg) checkboxGroupCounter.set(listWrap, mg);
        }
        if (!mg || !optCode) continue;

        const isRevealed = qState.revealedQs.has(mg.groupKey);
        const isExpOpen = isQuestionExpOpen(qState, mg.groupKey);
        if (!stemRevealAdded.has(mg.groupKey)) {
          stemRevealAdded.add(mg.groupKey);
          const stemRow = findStemRowFor(btn);
          if (stemRow) {
            stemRow.dataset.qAnchors = mg.nums.map((n) => `Q${n}`).join(',');
            const revBtn = createRevealBtnEl(mg.groupKey, isRevealed);
            stemRow.appendChild(revBtn);
            stemRow.appendChild(createExpBtnEl(mg.groupKey, isExpOpen));
            if (isRevealed || qState.showAnswers) {
              const tag = document.createElement('span');
              tag.className = 'ji-correct-tag';
              tag.textContent = `✓ ${Array.from(mg.expectedSet).sort().join(', ')}`;
              stemRow.appendChild(tag);
            }
            if (isExpOpen) {
              const qNums = mg.nums.map((n) => `Q${n}`);
              const expBox = createInlineExpBoxEl(
                qNums,
                Array.from(mg.expectedSet).sort().join(', '),
                currentJiRenderCtx.parasByQ,
                currentJiRenderCtx.hasPassageText
              );
              stemRow.insertAdjacentElement('afterend', expBox);
            }
          }
        }

        const picked = Array.isArray(qState.answers[mg.groupKey]) ? qState.answers[mg.groupKey] : [];
        const isSel = picked.includes(optCode);
        let lblCls = isSel ? 'is-selected' : '';
        if (qState.checked || qState.showAnswers || isRevealed) {
          if (mg.expectedSet.has(optCode)) lblCls = 'is-correct-choice';
          else if (isSel && qState.checked) lblCls = 'is-wrong-choice';
        }

        const labelEl = document.createElement('label');
        labelEl.className = `ji-choice-label ${lblCls}`;
        labelEl.innerHTML = `<input type="checkbox" data-ji-input="checkbox" data-q-group="${escapeHtml(mg.groupKey)}" data-max-pick="${mg.maxPick}" value="${escapeHtml(optCode)}" ${isSel ? 'checked' : ''} />`;
        if (labelSpan) labelEl.appendChild(labelSpan);
        row.classList.add('ji-raw-choice-wrap');
        btn.replaceWith(labelEl);
        continue;
      }

      // 3b. Radio: <button type="button" value="TRUE|FALSE|NOT GIVEN|YES|NO|A..H"></button>
      if (/^(TRUE|FALSE|NOT GIVEN|YES|NO|[A-H])$/i.test(valAttr)) {
        const row = btn.parentElement;
        const labelSpan = btn.nextElementSibling;
        const groupContainer = row?.parentElement;
        let qNum = groupContainer && radioGroupsSeen.has(groupContainer)
          ? radioGroupsSeen.get(groupContainer)
          : findNearestQNum(btn);
        if (groupContainer && qNum) radioGroupsSeen.set(groupContainer, qNum);
        if (!qNum) continue;

        const ans = String(answerByQ.get(qNum) || '').trim().toUpperCase();
        const isRevealed = qState.revealedQs.has(qNum);
        const isExpOpen = isQuestionExpOpen(qState, qNum);
        if (ans && !stemRevealAdded.has(qNum)) {
          stemRevealAdded.add(qNum);
          const stemRow = findStemRowFor(btn);
          if (stemRow) {
            stemRow.dataset.qAnchor = qNum;
            const revBtn = createRevealBtnEl(qNum, isRevealed);
            stemRow.appendChild(revBtn);
            stemRow.appendChild(createExpBtnEl(qNum, isExpOpen));
            if (isRevealed || qState.showAnswers) {
              const tag = document.createElement('span');
              tag.className = 'ji-correct-tag';
              tag.textContent = `✓ ${ans}`;
              stemRow.appendChild(tag);
            }
            if (isExpOpen) {
              const expBox = createInlineExpBoxEl(qNum, ans, currentJiRenderCtx.parasByQ, currentJiRenderCtx.hasPassageText);
              stemRow.insertAdjacentElement('afterend', expBox);
            }
          }
        }

        const optVal = valAttr.toUpperCase();
        const saved = String(qState.answers[qNum] || '').toUpperCase();
        const isSel = saved === optVal;
        let lblCls = isSel ? 'is-selected' : '';
        if (qState.checked || qState.showAnswers || isRevealed) {
          if (optVal === ans) lblCls = 'is-correct-choice';
          else if (isSel && qState.checked) lblCls = 'is-wrong-choice';
        }

        const labelEl = document.createElement('label');
        labelEl.className = `ji-choice-label ${lblCls}`;
        labelEl.innerHTML = `<input type="radio" name="ji_raw_radio_${escapeHtml(qNum)}" data-ji-input="radio" data-q="${escapeHtml(qNum)}" value="${escapeHtml(optVal)}" ${isSel ? 'checked' : ''} />`;
        if (labelSpan) labelEl.appendChild(labelSpan);
        row.classList.add('ji-raw-choice-wrap');
        btn.replaceWith(labelEl);
        continue;
      }

      // 3c. Dropdown: <button type="button"><span><span>14</span></span></button> OR empty next to <span>31</span>
      let qNum = '';
      if (/^\d{1,2}$/.test(btnText)) {
        qNum = `Q${Number(btnText)}`;
      } else if (!btnText) {
        qNum = findNearestQNum(btn);
      }
      if (!qNum) continue;

      const prev = btn.previousElementSibling;
      if (prev && /^\d{1,2}$/.test((prev.textContent || '').trim())) {
        prev.classList.add('ji-q-circle');
      }

      const meta = groupMetaByQ.get(qNum);
      const codes = meta && meta.codes && meta.codes.length > 0
        ? meta.codes
        : ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
      const ans = answerByQ.get(qNum) || '';
      const isRevealed = qState.revealedQs.has(qNum);
      const saved = String(qState.answers[qNum] || '');
      const isRight = checkSingleAnswer(saved, ans);
      const selCls = qState.checked ? (isRight ? 'is-correct' : 'is-wrong') : '';

      const sel = document.createElement('select');
      sel.className = `ji-select ${selCls}`;
      sel.dataset.jiInput = 'select';
      sel.dataset.q = qNum;
      sel.setAttribute('aria-label', `Câu ${stripQNumDigits(qNum)}`);
      sel.innerHTML =
        `<option value="">${escapeHtml(stripQNumDigits(qNum))} —</option>` +
        codes
          .map(
            (c) =>
              `<option value="${escapeHtml(c)}" ${saved.toLowerCase() === c.toLowerCase() ? 'selected' : ''}>${escapeHtml(c)}</option>`
          )
          .join('');

      btn.replaceWith(sel);

      let afterSel = sel;
      const isExpOpen = isQuestionExpOpen(qState, qNum);
      if (ans) {
        const revBtn = createRevealBtnEl(qNum, isRevealed);
        sel.insertAdjacentElement('afterend', revBtn);
        afterSel = revBtn;
      }
      const expBtn = createExpBtnEl(qNum, isExpOpen);
      afterSel.insertAdjacentElement('afterend', expBtn);
      afterSel = expBtn;

      if ((qState.checked && !isRight && ans) || ((qState.showAnswers || isRevealed) && ans)) {
        const tag = document.createElement('span');
        tag.className = 'ji-correct-tag';
        tag.textContent = `✓ ${formatDisplayAnswer(ans)}`;
        afterSel.insertAdjacentElement('afterend', tag);
        afterSel = tag;
      }
      if (isExpOpen) {
        const expBox = createInlineExpBoxEl(qNum, ans, currentJiRenderCtx.parasByQ, currentJiRenderCtx.hasPassageText);
        afterSel.insertAdjacentElement('afterend', expBox);
      }
    }

    // 4. Style standalone stem numbers ("6", "11-12", "14", "27") as circled badges
    rawRoot.querySelectorAll('div > span:first-child').forEach((sp) => {
      if (sp.classList.contains('ji-q-circle')) return;
      const t = (sp.textContent || '').trim();
      if (/^\d{1,2}(?:-\d{1,2})?$/.test(t) && sp.nextElementSibling) {
        sp.classList.add('ji-q-circle');
        sp.parentElement.classList.add('ji-raw-stem-row');
      }
    });
  }

  function renderQuestionsTab(p, container, hasPassageText) {
    const qGroups = Array.isArray(p.questions) ? p.questions : [];
    const hasRawHtml = Boolean(p.questions_html && p.questions_html.trim());

    if (qGroups.length === 0 && !hasRawHtml) {
      container.innerHTML = '<div class="empty-state"><p>Bài này chưa có bộ câu hỏi nào.</p></div>';
      return;
    }

    const qState = getQuizState(p.id);
    const parasByQ = new Map();
    for (const item of p.paraphrases || []) {
      const s = String(item.question_num ?? '').trim().toUpperCase();
      const qKey = /^\d/.test(s) ? `Q${s}` : s;
      if (!parasByQ.has(qKey)) parasByQ.set(qKey, []);
      parasByQ.get(qKey).push(item);
    }
    currentJiRenderCtx = { parasByQ, hasPassageText };

    const { correct, total } = computeQuizScore(p, qState);
    let scoreCls = '';
    if (qState.checked && total > 0) {
      const ratio = correct / total;
      scoreCls = ratio >= 0.8 ? 'is-high' : ratio >= 0.5 ? 'is-mid' : 'is-low';
    }

    const bodyContent = hasRawHtml
      ? `<div class="ji-raw-html">${p.questions_html}</div>${
          qState.showExplanations
            ? qGroups.map((grp) => renderGroupExplanationsDrawer(grp, parasByQ, hasPassageText)).join('')
            : ''
        }`
      : qGroups
          .map((grp, gIdx) => renderJumpIntoGroupHtml(grp, gIdx, qState, parasByQ, hasPassageText))
          .join('');

    container.innerHTML = `
      <div class="ji-sheet">
        <div class="ji-toolbar">
          <div class="ji-toolbar-left">
            <span class="ji-toolbar-title">📝 ${escapeHtml(p.part)} — ${escapeHtml(p.title)}</span>
            ${
              qState.checked
                ? `<span class="ji-score-pill ${scoreCls}">Điểm: ${correct} / ${total}</span>`
                : `<span class="ji-score-pill">${total} câu hỏi</span>`
            }
          </div>
          <div class="ji-toolbar-actions">
            <button type="button" class="ji-btn ji-btn-primary" data-ji-action="check">✅ Chấm điểm</button>
            <button type="button" class="ji-btn ${qState.showAnswers ? 'is-active' : ''}" data-ji-action="toggle-answers">
              ${qState.showAnswers ? '🙈 Ẩn đáp án' : '👁️ Đáp án'}
            </button>
            <button type="button" class="ji-btn ${qState.showExplanations ? 'is-active' : ''}" data-ji-action="toggle-exp">
              ${qState.showExplanations ? '💡 Ẩn giải thích' : '💡 Giải thích'}
            </button>
            <button type="button" class="ji-btn" data-ji-action="reset">🔄 Làm lại</button>
          </div>
        </div>
        <div class="ji-body">${bodyContent}</div>
      </div>
    `;

    if (hasRawHtml) {
      hydrateRawJumpIntoHtml(container, p, qState);
    }

    renderStudyQuestionNav(p);
  }

  function collectPassageQuestionNavItems(p, qState) {
    const qGroups = Array.isArray(p?.questions) ? p.questions : [];
    const result = [];
    for (let gIdx = 0; gIdx < qGroups.length; gIdx++) {
      const grp = qGroups[gIdx];
      const items = Array.isArray(grp.items) ? grp.items : [];
      const parsedInst = parseGroupInstruction(grp.instruction);
      const gType = detectGroupType(grp, parsedInst);

      if (gType === 'multi_checkbox') {
        const groupKey = `__multi_${gIdx}`;
        const picked = Array.isArray(qState.answers[groupKey]) ? qState.answers[groupKey] : [];
        const expectedSet = new Set(items.map((it) => String(it.answer || '').trim().toUpperCase()));
        const correctCount = picked.filter((ch) => expectedSet.has(String(ch).toUpperCase())).length;
        items.forEach((it, idx) => {
          const digits = stripQNumDigits(it.num);
          result.push({
            qNum: it.num,
            digits: digits || String(it.num || ''),
            groupKey,
            answered: idx < picked.length,
            status: qState.checked ? (idx < correctCount ? 'correct' : 'wrong') : '',
          });
        });
      } else {
        for (const it of items) {
          const digits = stripQNumDigits(it.num);
          const userVal = qState.answers[it.num];
          const answered = typeof userVal === 'string' && userVal.trim().length > 0;
          const status = qState.checked
            ? checkSingleAnswer(userVal, it.answer)
              ? 'correct'
              : 'wrong'
            : '';
          result.push({
            qNum: it.num,
            digits: digits || String(it.num || ''),
            groupKey: '',
            answered,
            status,
          });
        }
      }
    }
    return result;
  }

  function renderStudyQuestionNav(p) {
    const navEl = document.getElementById('study-q-nav');
    const listEl = document.getElementById('study-q-nav-list');
    const flagBtn = document.getElementById('study-q-flag-btn');
    const ws = document.getElementById('passage-workspace');
    if (!navEl || !listEl) return;

    if (!p) {
      navEl.classList.add('hidden');
      if (ws) ws.classList.remove('has-study-q-nav');
      listEl.innerHTML = '';
      return;
    }

    const qState = getQuizState(p.id);
    const items = collectPassageQuestionNavItems(p, qState);
    if (items.length === 0) {
      navEl.classList.add('hidden');
      if (ws) ws.classList.remove('has-study-q-nav');
      listEl.innerHTML = '';
      return;
    }

    if (!qState.activeQ || !items.some((it) => it.qNum === qState.activeQ)) {
      qState.activeQ = items[0].qNum;
    }

    navEl.classList.remove('hidden');
    if (ws) ws.classList.add('has-study-q-nav');

    listEl.innerHTML = items
      .map((it) => {
        const cls = ['study-q-num-btn'];
        if (it.qNum === qState.activeQ) cls.push('is-active');
        if (it.answered) cls.push('is-answered');
        if (it.status === 'correct') cls.push('is-correct');
        if (it.status === 'wrong') cls.push('is-wrong');
        if (qState.flaggedQs.has(it.qNum)) cls.push('is-flagged');
        return `<button type="button" class="${cls.join(' ')}" data-study-q="${escapeHtml(it.qNum)}" title="Nhảy tới câu ${escapeHtml(it.digits)} (Chuột phải để cắm cờ)">${escapeHtml(it.digits)}</button>`;
      })
      .join('');

    if (flagBtn) {
      const isCurFlagged = qState.flaggedQs.has(qState.activeQ);
      flagBtn.classList.toggle('is-flagged', isCurFlagged);
      flagBtn.setAttribute('aria-pressed', isCurFlagged ? 'true' : 'false');
    }
  }

  function syncStudyQuestionNavStates() {
    if (!state.selectedPassageId) return;
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;
    const navEl = document.getElementById('study-q-nav');
    const listEl = document.getElementById('study-q-nav-list');
    const flagBtn = document.getElementById('study-q-flag-btn');
    if (!navEl || !listEl || navEl.classList.contains('hidden')) return;

    const qState = getQuizState(p.id);
    const items = collectPassageQuestionNavItems(p, qState);
    const byQ = new Map(items.map((it) => [it.qNum, it]));

    listEl.querySelectorAll('.study-q-num-btn').forEach((btn) => {
      const qNum = btn.dataset.studyQ;
      const it = byQ.get(qNum);
      if (!it) return;
      btn.classList.toggle('is-active', qNum === qState.activeQ);
      btn.classList.toggle('is-answered', it.answered);
      btn.classList.toggle('is-correct', it.status === 'correct');
      btn.classList.toggle('is-wrong', it.status === 'wrong');
      btn.classList.toggle('is-flagged', qState.flaggedQs.has(qNum));
    });

    if (flagBtn) {
      const isCurFlagged = qState.flaggedQs.has(qState.activeQ);
      flagBtn.classList.toggle('is-flagged', isCurFlagged);
      flagBtn.setAttribute('aria-pressed', isCurFlagged ? 'true' : 'false');
    }
  }

  function findQuestionTargetEl(container, qNum) {
    if (!container || !qNum) return { scrollEl: null, focusEl: null };
    const digits = stripQNumDigits(qNum);
    const normQ = /^Q/i.test(qNum) ? qNum : `Q${digits}`;
    const qEsc = CSS.escape(qNum);
    const normEsc = CSS.escape(normQ);

    let scrollEl = container.querySelector(`[data-q-anchor="${qEsc}"], [data-q-anchor="${normEsc}"]`);
    let focusEl = container.querySelector(
      `[data-ji-input="text"][data-q="${qEsc}"], [data-ji-input="text"][data-q="${normEsc}"], [data-ji-input="select"][data-q="${qEsc}"], [data-ji-input="select"][data-q="${normEsc}"]`
    );

    if (!scrollEl) {
      const multiAnchors = container.querySelectorAll('[data-q-anchors]');
      for (const el of multiAnchors) {
        const list = String(el.dataset.qAnchors || '').split(',').map((s) => s.trim());
        if (list.includes(qNum) || list.includes(normQ)) {
          scrollEl = el;
          break;
        }
      }
    }

    if (!scrollEl && focusEl) {
      scrollEl = focusEl.closest('.ji-q-block, .ji-matching-row, tr, li, p') || focusEl;
    }

    if (!scrollEl) {
      const radioEl = container.querySelector(
        `[data-ji-input="radio"][data-q="${qEsc}"], [data-ji-input="radio"][data-q="${normEsc}"]`
      );
      if (radioEl) {
        scrollEl = radioEl.closest('.ji-q-block, .ji-raw-choice-wrap') || radioEl;
      }
    }

    if (!scrollEl && digits) {
      const targetNum = Number(digits);
      const circles = container.querySelectorAll('.ji-q-circle');
      for (const c of circles) {
        const t = (c.textContent || '').trim();
        if (t === digits) {
          scrollEl = c.closest('.ji-q-block, .ji-matching-row, .ji-raw-stem-row, tr, li, div') || c;
          break;
        }
        const rm = t.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})$/);
        if (rm && targetNum >= Number(rm[1]) && targetNum <= Number(rm[2])) {
          scrollEl = c.closest('.ji-q-block, .ji-matching-row, .ji-raw-stem-row, tr, li, div') || c;
          break;
        }
      }
    }

    return { scrollEl, focusEl };
  }

  function jumpToStudyQuestion(qNum) {
    if (!state.selectedPassageId || !qNum) return;
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;
    const qState = getQuizState(p.id);
    qState.activeQ = qNum;

    if (state.passageSubTab !== 'questions') {
      state.passageSubTab = 'questions';
      renderPassageDetail();
    } else {
      syncStudyQuestionNavStates();
    }

    const activeBtn = document.querySelector(`#study-q-nav-list .study-q-num-btn[data-study-q="${CSS.escape(qNum)}"]`);
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }

    const tabContentEl = document.getElementById('passage-tab-content');
    if (!tabContentEl) return;
    const { scrollEl, focusEl } = findQuestionTargetEl(tabContentEl, qNum);
    if (!scrollEl) return;

    const cRect = tabContentEl.getBoundingClientRect();
    const eRect = scrollEl.getBoundingClientRect();
    const targetTop = tabContentEl.scrollTop + (eRect.top - cRect.top) - Math.max(24, cRect.height * 0.22);
    tabContentEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });

    scrollEl.classList.remove('ji-q-jump-flash');
    void scrollEl.offsetWidth;
    scrollEl.classList.add('ji-q-jump-flash');
    window.setTimeout(() => {
      scrollEl.classList.remove('ji-q-jump-flash');
    }, 1150);

    if (focusEl && typeof focusEl.focus === 'function') {
      try {
        focusEl.focus({ preventScroll: true });
      } catch (_) {
        // ignore
      }
    }
  }

  function toggleStudyQuestionFlag(qNum) {
    if (!state.selectedPassageId || !qNum) return;
    const qState = getQuizState(state.selectedPassageId);
    if (qState.flaggedQs.has(qNum)) {
      qState.flaggedQs.delete(qNum);
    } else {
      qState.flaggedQs.add(qNum);
    }
    syncStudyQuestionNavStates();
  }

  function renderPassagePartSwitcher(p) {
    const switcher = document.getElementById('passage-part-switcher');
    if (!switcher || !p || !state.db) return;

    const skillLower = String(p.skill || '').toLowerCase();
    const isListening = skillLower === 'listening';
    const slots = isListening
      ? ['Part 1', 'Part 2', 'Part 3', 'Part 4']
      : ['Passage 1', 'Passage 2', 'Passage 3'];

    const siblings = state.db.passages.filter(
      (item) =>
        item.book === p.book &&
        item.test === p.test &&
        String(item.skill || '').toLowerCase() === skillLower
    );

    switcher.innerHTML = slots
      .map((slot) => {
        const found = siblings.find(
          (item) => String(item.part || '').toLowerCase() === slot.toLowerCase()
        );
        const isActive = found && found.id === p.id;
        const title = found ? `${slot} — ${found.title}` : `${slot} (chưa có dữ liệu)`;
        return `<button type="button" class="seg-btn ${isActive ? 'active' : ''}" data-target-passage="${found ? escapeHtml(found.id) : ''}" ${found ? '' : 'disabled'} title="${escapeHtml(title)}">${escapeHtml(slot)}</button>`;
      })
      .join('');
  }

  function renderPassageDetail() {
    const p = state.passagesById.get(state.selectedPassageId);
    if (!p) return;
    rememberActivePassage(p.id, state.passageSubTab);
    syncAiDrawerIfOpen();
    recordNavHistory();

    if (!p._fullLoaded && !Array.isArray(p.passage_text)) {
      document.getElementById('passage-meta-badges').innerHTML = renderPassageMetaSelectors(p);
      renderPassagePartSwitcher(p);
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
    renderPassagePartSwitcher(p);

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
      ? 'Đã hoàn thành'
      : 'Hoàn thành';

    renderPassageReader(p);
    renderStudyQuestionNav(p);
    const readerBodyForSubtle = document.getElementById('passage-reader-body');
    if (readerBodyForSubtle) {
      readerBodyForSubtle.classList.toggle(
        'is-vocab-subtle',
        state.passageSubTab === 'questions' || state.guidedMode || state.studyMode
      );
    }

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
    if (state.passageSubTab === 'paraphrases') {
      state.passageSubTab = 'questions';
    }

    document.getElementById('p-tab-count-vocab').textContent = String(p.vocab.length);
    const pvCountEl = document.getElementById('p-tab-count-phrasal-verbs');
    if (pvCountEl) pvCountEl.textContent = String(pPhrasalVerbs.length);
    const totalQuestionsCount = (p.questions || []).reduce(
      (sum, grp) => sum + (Array.isArray(grp.items) ? grp.items.length : 0),
      0
    );
    const qCountEl = document.getElementById('p-tab-count-questions');
    if (qCountEl) qCountEl.textContent = String(totalQuestionsCount);
    const paraCountEl = document.getElementById('p-tab-count-paraphrases');
    if (paraCountEl) paraCountEl.textContent = String(p.paraphrases.length);

    document.querySelectorAll('#passage-sub-tabs .sub-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.passageSubTab);
    });

    // Sync Mobile 1-Tap View Tabs counts & labels
    const mpVocab = document.getElementById('mp-count-vocab');
    const mpPv = document.getElementById('mp-count-pv');
    const mpQ = document.getElementById('mp-count-q');
    const mpPvTab = document.getElementById('mp-tab-pv');
    if (mpVocab) mpVocab.textContent = String(p.vocab.length);
    if (mpPv) mpPv.textContent = String(pPhrasalVerbs.length);
    if (mpQ) mpQ.textContent = String(totalQuestionsCount);
    if (mpPvTab) mpPvTab.classList.toggle('hidden', !showPhrasalVerbsTab);
    const mpReaderTab = document.querySelector('#mobile-passage-view-tabs [data-mpview="reader"]');
    if (mpReaderTab) {
      mpReaderTab.textContent = String(p.skill || '').toLowerCase() === 'listening' ? 'Transcript' : 'Bài đọc';
      mpReaderTab.classList.toggle('hidden', !hasPassageText);
    }
    if (!hasPassageText) {
      setMobilePassageView(state.passageSubTab || 'vocab');
    }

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
          const key = resolveSenseKey('vocab', item.word, p.id);
          const mastered = isEntryMastered('vocab', key);
          const flagged = isEntryFlagged('vocab', key);
          const cefr = escapeHtml((item.cefr || 'B2').toUpperCase());
          const foundIn = String(item.found_in || 'passage').toLowerCase();
          const inPassageNow = hasPassageText && (foundIn !== 'question' || termAppearsInPassage(p, item.word));
          const hasQuestions = Array.isArray(p.questions) && p.questions.length > 0;
          const itemTopics = Array.isArray(item.topics) ? item.topics : [];
          const itemTopicsHtml = itemTopics.map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('');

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
              ${renderVocabExtraHtml(key, true)}
              <div class="entry-card-footer">
                <div class="topic-chips-row">
                  <span class="found-in-pill found-${escapeHtml(foundIn)}">${escapeHtml(formatFoundInLabel(foundIn))}</span>
                  ${renderFreqToggleBtn('vocab', key)}
                  ${renderTopicsToggleBtn(itemTopics)}
                </div>
                ${
                  inPassageNow
                    ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(item.word)}" title="Tìm và tô sáng từ này trong bài đọc">📍 Dóng trong bài</button>`
                    : hasQuestions
                      ? `<button type="button" class="locate-btn" data-locate-question="${escapeHtml(item.word)}" title="Tìm và tô sáng từ này trong tab Câu hỏi">📍 Dóng câu hỏi</button>`
                      : ''
                }
              </div>
              <div class="topic-chips-row topic-drawer hidden">${itemTopicsHtml}</div>
              ${
                item.context
                  ? `<blockquote class="entry-context-inline">${highlightTermInContext(item.context, item.word)}</blockquote>`
                  : ''
              }
              <div class="freq-occs-drawer hidden"></div>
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
            const key = resolveSenseKey('phrasal_verb', item.phrase, p.id);
            const mastered = isEntryMastered('phrasal_verb', key);
            const flagged = isEntryFlagged('phrasal_verb', key);
            const cefr = escapeHtml((item.cefr || 'B1').toUpperCase());
            const foundIn = String(item.found_in || 'passage').toLowerCase();
            const inPassageNow = hasPassageText && (foundIn !== 'question' || termAppearsInPassage(p, item.phrase));
            const hasQuestions = Array.isArray(p.questions) && p.questions.length > 0;
            const pvTopics = Array.isArray(item.topics) ? item.topics : [];
            const pvTopicsHtml = pvTopics.map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('');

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
                    ${renderFreqToggleBtn('phrasal_verb', key)}
                    ${renderTopicsToggleBtn(pvTopics)}
                  </div>
                  ${
                    inPassageNow
                      ? `<button type="button" class="locate-btn" data-locate-text="${escapeHtml(item.phrase)}" title="Tìm và tô sáng cụm động từ này trong bài">📍 Dóng trong bài</button>`
                      : hasQuestions
                        ? `<button type="button" class="locate-btn" data-locate-question="${escapeHtml(item.phrase)}" title="Tìm và tô sáng cụm động từ này trong tab Câu hỏi">📍 Dóng câu hỏi</button>`
                        : ''
                  }
                </div>
                <div class="topic-chips-row topic-drawer hidden">${pvTopicsHtml}</div>
                ${
                  item.context
                    ? `<blockquote class="entry-context-inline">${highlightTermInContext(item.context, item.phrase)}</blockquote>`
                    : ''
                }
                <div class="freq-occs-drawer hidden"></div>
              </article>
            `;
          })
          .join('')}</div>`;
    } else if (state.passageSubTab === 'questions') {
      renderQuestionsTab(p, container, hasPassageText);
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
                                  .map((mp) => {
                                    const evHtml = hasPassageText
                                      ? renderGuidedEvidenceSentenceHtml(p, mp.in_passage, qKey)
                                      : '';
                                    return `
                                  <div class="q-exp-item">
                                    <div class="q-exp-body">
                                      <div class="q-exp-pair">
                                        <span class="q-exp-q">${escapeHtml(mp.in_question)}</span>
                                        <span class="q-exp-arrow">↔</span>
                                        <span class="q-exp-p">${escapeHtml(mp.in_passage)}</span>
                                      </div>
                                      ${evHtml}
                                    </div>
                                    ${
                                      hasPassageText
                                        ? `<button type="button" class="locate-btn" data-guided-jump="${escapeHtml(qKey)}" data-locate-text="${escapeHtml(mp.in_passage)}" title="Bật gợi ý và dóng đúng câu dẫn chứng trong bài">📍 Dóng</button>`
                                        : ''
                                    }
                                  </div>
                                `;
                                  })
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
                      <li class="q-item-row ${qFlagged ? 'is-flagged' : ''}" data-para-q="${escapeHtml(qKey)}">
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
                    .map((item) => {
                      const qKey = normQKey(item.question_num);
                      const evHtml = hasPassageText
                        ? renderGuidedEvidenceSentenceHtml(p, item.in_passage, qKey)
                        : '';
                      return `
                    <tr data-para-q="${escapeHtml(qKey)}">
                      <td><span class="meta-pill">${escapeHtml(item.question_num || '—')}</span></td>
                      <td class="para-question-text">${escapeHtml(item.in_question)}</td>
                      <td class="para-arrow">↔</td>
                      <td class="para-passage-text">
                        <div>${escapeHtml(item.in_passage)}</div>
                        ${evHtml}
                      </td>
                      <td>
                        ${
                          hasPassageText
                            ? `<button type="button" class="locate-btn" data-guided-jump="${escapeHtml(qKey)}" data-locate-text="${escapeHtml(item.in_passage)}" title="Bật gợi ý và dóng đúng câu dẫn chứng trong bài">📍 Dóng</button>`
                            : `<div class="topic-chips-row">${(item.topics || []).map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`).join('')}</div>`
                        }
                      </td>
                    </tr>
                  `;
                    })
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

  // =========================================================
  // QUICK VOCAB POPOVER & SRS VOCABULARY REVIEW ENGINE
  // =========================================================

  function closeQuickVocabPopover() {
    const pop = document.getElementById('quick-vocab-popover');
    if (pop) pop.classList.add('hidden');
  }

  function syncQuickVocabPopoverFlagBtn() {
    const btn = document.getElementById('qvp-flag-btn');
    if (!btn || !state.qvp.key) return;
    const flagged = isEntryFlagged(state.qvp.type, state.qvp.key);
    btn.classList.toggle('is-flagged-btn', flagged);
    btn.textContent = flagged ? '★ Đã lưu ôn tập' : '☆ Lưu ôn tập';
  }

  function openQuickVocabPopover(anchorEl, senseKey) {
    const pop = document.getElementById('quick-vocab-popover');
    if (!pop || !anchorEl) return;

    const entry =
      state.entriesByKey.get(`vocab|${senseKey}`) ||
      state.allEntries.find((e) => e.type === 'vocab' && e.key === senseKey);
    if (!entry) {
      jumpToVocabCard(senseKey);
      return;
    }

    state.qvp = { type: 'vocab', key: entry.key, word: entry.word };
    document.getElementById('qvp-word').textContent = entry.word;
    document.getElementById('qvp-pos').textContent = entry.pos ? `(${entry.pos})` : '';
    const cefrEl = document.getElementById('qvp-cefr');
    const cefr = String(entry.cefr || 'B2').toUpperCase();
    cefrEl.textContent = cefr;
    cefrEl.className = `cefr-badge cefr-${cefr}`;
    document.getElementById('qvp-ipa').textContent = entry.ipa || '';
    document.getElementById('qvp-meaning').textContent = entry.meaning_vi || '';
    syncQuickVocabPopoverFlagBtn();

    pop.classList.remove('hidden');
    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    let left = rect.left + rect.width / 2 - popRect.width / 2;
    left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, left));
    let top = rect.bottom + 8;
    if (top + popRect.height > window.innerHeight - 12) {
      top = Math.max(12, rect.top - popRect.height - 8);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  const SRS_INTERVAL_DAYS = [3, 7, 14, 30, 60];
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  function matchesPassageLocation(p, bookVal, testVal, partVal) {
    if (!p) return false;
    if (bookVal !== 'all' && String(p.book) !== String(bookVal)) return false;
    if (testVal !== 'all' && String(p.test) !== String(testVal)) return false;
    if (partVal !== 'all') {
      const pKey = `${String(p.skill || '').toLowerCase()}|${String(p.part || '').toLowerCase()}`;
      if (pKey !== String(partVal).toLowerCase()) return false;
    }
    return true;
  }

  function populateReviewLocationFilters(prefix, bookVal, testVal, partVal, skillLimit = 'all') {
    const bookSel = document.getElementById(`${prefix}-filter-book`);
    const testSel = document.getElementById(`${prefix}-filter-test`);
    const partSel = document.getElementById(`${prefix}-filter-part`);
    if (!bookSel || !testSel || !partSel) return { book: bookVal, test: testVal, part: partVal };

    if (bookSel.options.length <= 1) {
      let bHtml = '<option value="all">Tất cả Cam</option>';
      for (let b = TOTAL_CAMBRIDGE_BOOKS; b >= 1; b--) {
        bHtml += `<option value="${b}">Cambridge ${b}</option>`;
      }
      bookSel.innerHTML = bHtml;
    }
    bookSel.value = bookVal;
    bookSel.classList.toggle('filter-active', bookVal !== 'all');

    if (testSel.options.length <= 1) {
      let tHtml = '<option value="all">Tất cả Test</option>';
      for (let t = 1; t <= 4; t++) {
        tHtml += `<option value="${t}">Test ${t}</option>`;
      }
      testSel.innerHTML = tHtml;
    }
    testSel.value = testVal;
    testSel.classList.toggle('filter-active', testVal !== 'all');

    const slots = [];
    if (skillLimit !== 'listening') {
      slots.push(
        { value: 'reading|passage 1', skill: 'reading', part: 'Passage 1', label: 'Reading • Passage 1' },
        { value: 'reading|passage 2', skill: 'reading', part: 'Passage 2', label: 'Reading • Passage 2' },
        { value: 'reading|passage 3', skill: 'reading', part: 'Passage 3', label: 'Reading • Passage 3' }
      );
    }
    if (skillLimit !== 'reading') {
      slots.push(
        { value: 'listening|part 1', skill: 'listening', part: 'Part 1', label: 'Listening • Part 1' },
        { value: 'listening|part 2', skill: 'listening', part: 'Part 2', label: 'Listening • Part 2' },
        { value: 'listening|part 3', skill: 'listening', part: 'Part 3', label: 'Listening • Part 3' },
        { value: 'listening|part 4', skill: 'listening', part: 'Part 4', label: 'Listening • Part 4' }
      );
    }

    const canShowTitle = bookVal !== 'all' && testVal !== 'all' && state.db && Array.isArray(state.db.passages);
    const matchingPassages = canShowTitle
      ? state.db.passages.filter((p) => String(p.book) === String(bookVal) && String(p.test) === String(testVal))
      : [];

    let pHtml = '<option value="all">Tất cả phần</option>';
    for (const s of slots) {
      let label = s.label;
      if (canShowTitle) {
        const found = matchingPassages.find(
          (p) =>
            String(p.skill || '').toLowerCase() === s.skill &&
            String(p.part || '').toLowerCase() === s.part.toLowerCase()
        );
        if (found && found.title) {
          label = `${s.label} — ${found.title}`;
        }
      }
      pHtml += `<option value="${escapeHtml(s.value)}">${escapeHtml(label)}</option>`;
    }
    partSel.innerHTML = pHtml;

    const validPart = partVal === 'all' || slots.some((s) => s.value === partVal) ? partVal : 'all';
    partSel.value = validPart;
    partSel.classList.toggle('filter-active', validPart !== 'all');
    return { book: bookVal, test: testVal, part: validPart };
  }

  function getDueSrsEntries(scope = state.srs.scope, applyLocationFilter = false) {
    if (!state.allEntries || state.allEntries.length === 0) return [];
    const now = Date.now();
    const srsMap = state.progress.vocabSrs || {};
    const out = [];
    const hasLoc =
      applyLocationFilter &&
      (state.srs.bookFilter !== 'all' || state.srs.testFilter !== 'all' || state.srs.partFilter !== 'all');

    for (const entry of state.allEntries) {
      if (!isEntryFlagged(entry.type, entry.key)) continue;
      const fullKey = `${entry.type}|${entry.key}`;
      const rec = srsMap[fullKey];
      const due = rec && typeof rec.due === 'number' ? rec.due : 0;

      if (scope === 'due' && due > now) continue;
      if (scope === 'listening' || scope === 'reading' || hasLoc) {
        const hasMatch = (entry.occurrences || []).some((o) => {
          const p = state.passagesById.get(o.passage_id);
          if (!p) return false;
          if ((scope === 'listening' || scope === 'reading') && String(p.skill || '').toLowerCase() !== scope) {
            return false;
          }
          if (hasLoc && !matchesPassageLocation(p, state.srs.bookFilter, state.srs.testFilter, state.srs.partFilter)) {
            return false;
          }
          return true;
        });
        if (!hasMatch) continue;
      }
      out.push({ entry, fullKey, due, reps: rec ? rec.reps || 0 : 0, interval: rec ? rec.interval || 0 : 0 });
    }

    // Due oldest first, then higher frequency first
    out.sort((a, b) => {
      if (a.due !== b.due) return a.due - b.due;
      return (b.entry.occurrences?.length || 0) - (a.entry.occurrences?.length || 0);
    });
    return out;
  }

  function rebuildSrsQueue() {
    state.srs.queue = getDueSrsEntries(state.srs.scope, true);
    state.srs.idx = 0;
    state.srs.revealed = false;
    state.srs.typedVal = '';
    state.srs.checkResult = null;
    state.srs.queueDirty = false;
  }

  function getSrsContextForEntry(entry) {
    const rawOccs = entry.occurrences || [];
    const hasLoc =
      state.srs.bookFilter !== 'all' || state.srs.testFilter !== 'all' || state.srs.partFilter !== 'all';
    const occs = hasLoc
      ? rawOccs.filter((o) =>
          matchesPassageLocation(
            state.passagesById.get(o.passage_id),
            state.srs.bookFilter,
            state.srs.testFilter,
            state.srs.partFilter
          )
        )
      : rawOccs;
    const pool = occs.length > 0 ? occs : rawOccs;
    for (const o of pool) {
      const p = state.passagesById.get(o.passage_id);
      if (p && p._fullLoaded) {
        const list = entry.type === 'phrasal_verb' ? p.phrasal_verbs || [] : p.vocab || [];
        const term = (entry.word || entry.phrase || '').toLowerCase();
        const found = list.find((x) => String(x.word || x.phrase || '').toLowerCase() === term && x.context);
        if (found) return { context: found.context, passage: p };
      }
    }
    // Kick off lazy-load of first occurrence passage so context appears automatically
    if (pool.length > 0) {
      const firstPid = pool[0].passage_id;
      const firstP = state.passagesById.get(firstPid);
      if (firstP && !firstP._fullLoaded) {
        ensurePassageLoaded(firstPid).then(() => {
          if (state.activeScreen === 'bookmarks' && state.reviewSubTab === 'vocab_srs') {
            renderSrsVocabPanel();
          }
        });
      }
      return { context: '', passage: firstP || null };
    }
    return { context: '', passage: null };
  }

  function maskTermInSentence(context, term) {
    const safe = escapeHtml(context || '');
    const clean = String(term || '').trim();
    if (!clean || !safe) return safe;
    const stem = clean.replace(/e$/i, '');
    const esc = escapeHtml(stem).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hint = `${clean[0]}${'_'.repeat(Math.max(2, Math.min(7, clean.length - 1)))}`;
    try {
      const re = new RegExp(`\\b${esc}\\w*\\b`, 'gi');
      if (re.test(safe)) {
        return safe.replace(re, `<span class="srs-cloze-blank">${escapeHtml(hint)}</span>`);
      }
    } catch (_) {}
    return safe;
  }

  function rateCurrentSrsCard(rating) {
    const item = state.srs.queue[state.srs.idx];
    if (!item) return;
    const now = Date.now();
    if (!state.progress.vocabSrs) state.progress.vocabSrs = {};
    const prev = state.progress.vocabSrs[item.fullKey] || { interval: 0, reps: 0, due: 0 };

    if (rating === 'again') {
      state.progress.vocabSrs[item.fullKey] = { interval: 0, reps: 0, due: now, last: now };
      // Re-insert 2 cards later in current session
      const insertAt = Math.min(state.srs.queue.length, state.srs.idx + 3);
      state.srs.queue.splice(insertAt, 0, { ...item, reps: 0, interval: 0, due: now });
      state.srs.idx++;
    } else if (rating === 'hard') {
      state.progress.vocabSrs[item.fullKey] = {
        interval: 1,
        reps: Math.max(1, prev.reps),
        due: now + ONE_DAY_MS,
        last: now,
      };
      state.srs.idx++;
      state.srs.sessionDone++;
    } else if (rating === 'good') {
      const nextReps = (prev.reps || 0) + 1;
      const days = SRS_INTERVAL_DAYS[Math.min(nextReps - 1, SRS_INTERVAL_DAYS.length - 1)];
      state.progress.vocabSrs[item.fullKey] = {
        interval: days,
        reps: nextReps,
        due: now + days * ONE_DAY_MS,
        last: now,
      };
      state.srs.idx++;
      state.srs.sessionDone++;
    } else if (rating === 'easy') {
      // Graduate word: mark mastered & unflag so it stops nagging
      if (item.entry.type === 'phrasal_verb') {
        state.progress.masteredPhrasalVerbs.add(item.entry.key);
        state.progress.flaggedPhrasalVerbs.delete(item.entry.key);
      } else {
        state.progress.masteredVocab.add(item.entry.key);
        state.progress.flaggedVocab.delete(item.entry.key);
      }
      delete state.progress.vocabSrs[item.fullKey];
      state.srs.idx++;
      state.srs.sessionDone++;
      showToast(`⚡ "${item.entry.word || item.entry.phrase}" đã chuyển sang Đã thuộc!`);
    }

    state.srs.revealed = false;
    state.srs.typedVal = '';
    state.srs.checkResult = null;
    saveProgress();
    updateHeaderStats();
    renderSrsVocabPanel();
  }

  function checkSrsTypedAnswer() {
    const item = state.srs.queue[state.srs.idx];
    if (!item) return;
    const inp = document.getElementById('srs-type-input');
    const val = inp ? inp.value.trim() : state.srs.typedVal.trim();
    state.srs.typedVal = val;
    const target = String(item.entry.word || item.entry.phrase || '').trim().toLowerCase();
    const normVal = val.toLowerCase().replace(/\s+/g, ' ');
    state.srs.checkResult = normVal === target ? 'correct' : 'wrong';
    state.srs.revealed = true;
    renderSrsVocabPanel();
  }

  function renderSrsVocabPanel() {
    const stage = document.getElementById('srs-stage');
    const pill = document.getElementById('srs-progress-pill');
    if (!stage) return;

    const srsSkillLimit = state.srs.scope === 'listening' || state.srs.scope === 'reading' ? state.srs.scope : 'all';
    const syncedSrsLoc = populateReviewLocationFilters(
      'srs',
      state.srs.bookFilter,
      state.srs.testFilter,
      state.srs.partFilter,
      srsSkillLimit
    );
    if (syncedSrsLoc.part !== state.srs.partFilter) {
      state.srs.partFilter = syncedSrsLoc.part;
      state.srs.queueDirty = true;
    }

    if (state.srs.queueDirty) {
      rebuildSrsQueue();
    }

    const total = state.srs.queue.length;
    const remaining = Math.max(0, total - state.srs.idx);
    if (pill) {
      pill.textContent =
        remaining > 0
          ? `Còn ${remaining} từ • Đã ôn phiên này: ${state.srs.sessionDone}`
          : `Đã ôn xong phiên này (${state.srs.sessionDone} từ)`;
    }

    if (remaining === 0) {
      const totalFlagged = state.progress.flaggedVocab.size + state.progress.flaggedPhrasalVerbs.size;
      stage.innerHTML = `
        <div class="srs-done-box">
          <h2>${totalFlagged === 0 ? 'Chưa có từ vựng nào được đánh dấu ★' : '🎉 Tuyệt vời! Bạn đã ôn hết từ đến hạn hôm nay!'}</h2>
          <p>${
            totalFlagged === 0
              ? 'Khi đang đọc Reading hoặc xem transcript Listening, chỉ cần bấm trực tiếp vào bất kỳ từ tô sáng nào rồi bấm <strong>☆ Lưu ôn tập</strong> (hoặc bấm nút <strong>☆ Lưu ý</strong> trên thẻ từ).'
              : `Hiện bạn có tổng cộng <strong>${totalFlagged}</strong> từ đang gắn ★ Lưu ý. Bạn có thể đổi bộ lọc "Nguồn từ" sang <strong>Tất cả từ ★ Lưu ý</strong> nếu muốn ôn thêm.`
          }</p>
          ${
            totalFlagged > 0 && state.srs.scope === 'due'
              ? '<button type="button" class="btn btn-primary" data-srs-action="switch-all">Ôn tất cả từ ★ Lưu ý</button>'
              : ''
          }
        </div>
      `;
      return;
    }

    const item = state.srs.queue[state.srs.idx];
    const e = item.entry;
    const term = e.word || e.phrase || '';
    const cefr = String(e.cefr || 'B2').toUpperCase();
    const { context, passage } = getSrsContextForEntry(e);
    const mode = state.srs.mode;
    const nextGoodDays = SRS_INTERVAL_DAYS[Math.min(item.reps || 0, SRS_INTERVAL_DAYS.length - 1)];

    const extra = getVocabExtra(e.key);
    const savedNote = (state.progress.vocabNotes && state.progress.vocabNotes[item.fullKey]) || '';
    const renderContextBox = (innerHtml, allowSpeak = true) => `
      <div class="srs-context-box">
        ${allowSpeak ? `<button type="button" class="speak-btn srs-ctx-speak-btn" data-srs-speak-ctx="${escapeHtml(context)}" title="Nghe cả câu ví dụ">🔊</button>` : ''}
        <div class="srs-context-text">${innerHtml}</div>
      </div>
    `;

    let promptHtml = '';
    if (mode === 'flashcard') {
      promptHtml = `
        <div class="srs-main-word">
          <button type="button" class="speak-btn" data-srs-speak="1" title="Nghe phát âm">🔊</button>
          <span>${escapeHtml(term)}</span>
          ${e.pos ? `<span class="entry-pos">(${escapeHtml(e.pos)})</span>` : ''}
        </div>
        ${e.ipa ? `<div class="srs-ipa-line">${escapeHtml(e.ipa)}</div>` : ''}
        ${context ? renderContextBox(highlightTermInContext(context, term), true) : ''}
      `;
    } else if (mode === 'cloze') {
      promptHtml = `
        <div class="srs-hint-meaning">${escapeHtml(e.meaning_vi || '')} ${e.pos ? `<span class="entry-pos">(${escapeHtml(e.pos)})</span>` : ''}</div>
        ${
          context
            ? renderContextBox(
                state.srs.revealed ? highlightTermInContext(context, term) : maskTermInSentence(context, term),
                state.srs.revealed
              )
            : `<div class="srs-context-box"><div class="srs-context-text">Gợi ý chữ cái đầu: <span class="srs-cloze-blank">${escapeHtml(term[0] || '')}${'_'.repeat(Math.max(2, term.length - 1))}</span></div></div>`
        }
        <div class="srs-type-row">
          <input
            type="text"
            id="srs-type-input"
            class="srs-type-input ${state.srs.checkResult === 'correct' ? 'is-correct' : state.srs.checkResult === 'wrong' ? 'is-wrong' : ''}"
            value="${escapeHtml(state.srs.typedVal)}"
            placeholder="Gõ từ tiếng Anh rồi nhấn Enter..."
            autocomplete="off"
            spellcheck="false"
            ${state.srs.revealed ? 'readonly' : ''}
          />
          ${!state.srs.revealed ? '<button type="button" class="btn btn-primary" data-srs-action="check-type">Kiểm tra</button>' : ''}
        </div>
      `;
    } else {
      // Audio Recall mode
      promptHtml = `
        <button type="button" class="srs-audio-big-btn" data-srs-speak="1">🔊 Nghe phát âm (${state.accent === 'en-US' ? 'US' : 'UK'})</button>
        <div class="srs-hint-meaning">${escapeHtml(e.meaning_vi || '')} ${e.pos ? `<span class="entry-pos">(${escapeHtml(e.pos)})</span>` : ''}</div>
        <div class="srs-type-row">
          <input
            type="text"
            id="srs-type-input"
            class="srs-type-input ${state.srs.checkResult === 'correct' ? 'is-correct' : state.srs.checkResult === 'wrong' ? 'is-wrong' : ''}"
            value="${escapeHtml(state.srs.typedVal)}"
            placeholder="Nghe và gõ lại từ tiếng Anh..."
            autocomplete="off"
            spellcheck="false"
            ${state.srs.revealed ? 'readonly' : ''}
          />
          ${!state.srs.revealed ? '<button type="button" class="btn btn-primary" data-srs-action="check-type">Kiểm tra</button>' : ''}
        </div>
      `;
    }

    const srsExtraBlockHtml = renderVocabExtraHtml(e.key, false);

    const answerHtml = state.srs.revealed
      ? `
        <div class="srs-answer-panel">
          ${
            mode !== 'flashcard'
              ? `<div class="srs-main-word" style="justify-content:center;font-size:24px;">
                  <button type="button" class="speak-btn" data-srs-speak="1">🔊</button>
                  <span>${escapeHtml(term)}</span>
                  ${e.ipa ? `<span class="srs-ipa-line">${escapeHtml(e.ipa)}</span>` : ''}
                </div>`
              : ''
          }
          <div class="srs-meaning-vi">${escapeHtml(e.meaning_vi || '')}</div>
          ${srsExtraBlockHtml}
          ${mode === 'audio' && context ? renderContextBox(highlightTermInContext(context, term), true) : ''}
          ${
            Array.isArray(e.word_family) && e.word_family.length > 0
              ? `<div class="srs-wf-row">${e.word_family
                  .slice(0, 6)
                  .map((wf) => `<span class="wf-chip">${escapeHtml(wf)}</span>`)
                  .join('')}</div>`
              : ''
          }
          <div class="srs-note-wrap">
            <input
              type="text"
              class="srs-note-input"
              data-srs-note="${escapeHtml(item.fullKey)}"
              value="${escapeHtml(savedNote)}"
              placeholder="Ghi chú mẹo nhớ riêng của bạn cho từ này..."
            />
          </div>
          <div class="srs-rating-grid">
            <button type="button" class="srs-rate-btn rate-again" data-srs-rate="again"><span>Quên</span><small>Hỏi lại ngay · 1</small></button>
            <button type="button" class="srs-rate-btn rate-hard" data-srs-rate="hard"><span>Hơi nhớ</span><small>1 ngày · 2</small></button>
            <button type="button" class="srs-rate-btn rate-good" data-srs-rate="good"><span>Nhớ</span><small>${nextGoodDays} ngày · 3</small></button>
            <button type="button" class="srs-rate-btn rate-easy" data-srs-rate="easy"><span>Thuộc hẳn</span><small>Hoàn thành · 4</small></button>
          </div>
        </div>
      `
      : `
        <div class="srs-reveal-wrap">
          <button type="button" class="btn btn-study-mode srs-reveal-btn" data-srs-action="reveal">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
            <span>Hiện đáp án</span>
            <kbd class="srs-kbd">Space</kbd>
          </button>
        </div>
      `;

    const canPrev = state.srs.idx > 0;
    const canNext = state.srs.idx < total - 1;
    const navBarHtml = `
      <div class="srs-card-nav" role="navigation" aria-label="Điều hướng thẻ từ vựng">
        <button type="button" class="srs-nav-btn" data-srs-action="prev" ${canPrev ? '' : 'disabled'} title="Thẻ trước (←)" aria-label="Quay lại thẻ trước">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </button>
        <span class="srs-nav-counter">${state.srs.idx + 1} / ${total}</span>
        <button type="button" class="srs-nav-btn" data-srs-action="next" ${canNext ? '' : 'disabled'} title="Thẻ tiếp theo (→)" aria-label="Chuyển sang thẻ kế tiếp">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
        </button>
      </div>
    `;

    stage.innerHTML = `
      <div class="srs-card">
        <div class="srs-card-top">
          <div class="srs-card-meta">
            <span class="cefr-badge cefr-${cefr}">${cefr}</span>
            <span>${e.type === 'phrasal_verb' ? 'Phrasal Verb' : 'Từ vựng'}</span>
            <span>• Xuất hiện ×${e.occurrences?.length || 1} bài</span>
            ${passage ? `<span>• Cam ${passage.book} T${passage.test} (${passage.part})</span>` : ''}
          </div>
          <span class="srs-card-meta">Thẻ ${state.srs.idx + 1} / ${total}</span>
        </div>
        <div class="srs-prompt-area">${promptHtml}</div>
        ${answerHtml}
        ${navBarHtml}
      </div>
    `;

    if (mode === 'audio' && !state.srs.revealed) {
      speakText(term);
    }
    if ((mode === 'cloze' || mode === 'audio') && !state.srs.revealed) {
      const inp = document.getElementById('srs-type-input');
      if (inp) inp.focus();
    }
    syncAiDrawerIfOpen();
    recordNavHistory();
  }

  // =========================================================
  // SCREEN: WRITING (TASK 1 & TASK 2 — CAMBRIDGE 1–21)
  // =========================================================

  const WRITING_DRAFTS_KEY = 'ielts_kb_writing_drafts_v1';

  function loadWritingDraft(id) {
    try {
      const all = JSON.parse(localStorage.getItem(WRITING_DRAFTS_KEY) || '{}');
      return typeof all[id] === 'string' ? all[id] : '';
    } catch (_) {
      return '';
    }
  }

  function saveWritingDraft(id, text) {
    try {
      const all = JSON.parse(localStorage.getItem(WRITING_DRAFTS_KEY) || '{}');
      if (text && text.trim()) all[id] = text;
      else delete all[id];
      localStorage.setItem(WRITING_DRAFTS_KEY, JSON.stringify(all));
    } catch (_) {}
    scheduleServerSync();
  }

  function getAllWritingDraftIds() {
    try {
      const all = JSON.parse(localStorage.getItem(WRITING_DRAFTS_KEY) || '{}');
      return new Set(Object.keys(all).filter((k) => all[k] && all[k].trim()));
    } catch (_) {
      return new Set();
    }
  }

  function countWords(str) {
    const s = String(str || '').trim();
    return s ? s.split(/\s+/).length : 0;
  }

  function ensureWritingLoaded() {
    if (state.writingLoaded) return Promise.resolve(state.writingItems);
    if (state.writingPromise) return state.writingPromise;
    state.writingPromise = fetch('./data/writing.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload) => {
        const items = Array.isArray(payload) ? payload : Array.isArray(payload.items) ? payload.items : [];
        state.writingItems = items;
        state.writingById = new Map(items.map((it) => [it.id, it]));
        state.writingLoaded = true;
        const navBadge = document.getElementById('nav-count-writing');
        if (navBadge) navBadge.textContent = String(items.length);
        const bookSel = document.getElementById('writing-filter-book');
        if (bookSel && bookSel.options.length <= 1) {
          const books = Array.from(new Set(items.map((it) => it.book))).sort((a, b) => b - a);
          bookSel.innerHTML =
            '<option value="all">Tất cả Cambridge (1–21)</option>' +
            books.map((b) => `<option value="${b}">Cambridge ${b}</option>`).join('');
        }
        return items;
      })
      .catch((err) => {
        state.writingPromise = null;
        console.error('Lỗi tải data/writing.json:', err);
        return [];
      });
    return state.writingPromise;
  }

  function renderWritingScreen() {
    const listView = document.getElementById('writing-list-view');
    const detailView = document.getElementById('writing-detail-view');
    if (!listView || !detailView) return;

    if (!state.writingLoaded) {
      const summary = document.getElementById('writing-result-summary');
      if (summary) summary.textContent = 'Đang tải 168 đề Writing & bài mẫu...';
      ensureWritingLoaded().then(() => {
        if (state.activeScreen === 'writing') renderWritingScreen();
      });
      return;
    }

    if (state.selectedWritingId && state.writingById.has(state.selectedWritingId)) {
      listView.classList.add('hidden');
      detailView.classList.remove('hidden');
      renderWritingDetail(state.writingById.get(state.selectedWritingId));
    } else {
      detailView.classList.add('hidden');
      listView.classList.remove('hidden');
      renderWritingList();
      syncReturnPassagePortal();
    }
    recordNavHistory();
  }

  const WRITING_TASK1_TYPES = [
    'Bar Chart',
    'Line',
    'Table',
    'Map',
    'Process',
    'Pie Chart',
    'Mixed',
  ];

  const WRITING_TASK2_TYPES = [
    'Agree & disagree',
    'Discuss both views',
    'Advantages & Disadvantages',
    'Two-part questions',
    'Problems-causes-solutions',
  ];

  function renderWritingTypeFilters() {
    const wrap = document.getElementById('writing-type-filters');
    if (!wrap) return;
    const bookFilter = state.writingBookFilter !== 'all' ? Number(state.writingBookFilter) : 0;
    const q = normalizeText(state.writingSearch || state.globalSearch || '');

    // Count items per (task, question_type) matching current book & search
    const counts = new Map();
    for (const it of state.writingItems) {
      if (bookFilter && it.book !== bookFilter) continue;
      if (q) {
        const hay = normalizeText(`${it.title} ${it.question_type || ''} ${(it.prompt || []).join(' ')} cam ${it.book} test ${it.test} task ${it.task}`);
        if (!hay.includes(q)) continue;
      }
      if (it.question_type) {
        const k = `${it.task}|${it.question_type}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }

    const renderGroup = (taskNum, title, types) => {
      const pills = types
        .map((t) => {
          const val = `${taskNum}|${t}`;
          const active = state.writingTypeFilters.has(val);
          const cnt = counts.get(val) || 0;
          return `
            <button type="button" class="writing-type-chip ${active ? 'is-active' : ''}" data-wtype="${escapeHtml(val)}" aria-pressed="${active}">
              <span class="writing-type-check">${active ? '✓' : ''}</span>
              <span>${escapeHtml(t)}</span>
              <span class="writing-type-cnt">${cnt}</span>
            </button>
          `;
        })
        .join('');
      return `
        <div class="writing-type-group">
          <span class="writing-type-group-label">${escapeHtml(title)}</span>
          <div class="writing-type-chips">${pills}</div>
        </div>
      `;
    };

    const parts = [];
    if (state.writingTaskFilter === 'all' || state.writingTaskFilter === '1') {
      parts.push(renderGroup(1, 'Dạng đề Task 1 (7):', WRITING_TASK1_TYPES));
    }
    if (state.writingTaskFilter === 'all' || state.writingTaskFilter === '2') {
      parts.push(renderGroup(2, 'Dạng đề Task 2 (5):', WRITING_TASK2_TYPES));
    }
    if (state.writingTypeFilters.size > 0) {
      parts.push(
        `<div class="writing-type-clear-row"><button type="button" class="text-btn" id="btn-clear-writing-types">✕ Bỏ lọc dạng đề (${state.writingTypeFilters.size})</button></div>`
      );
    }
    wrap.innerHTML = parts.join('');
  }

  function renderWritingList() {
    const gridEl = document.getElementById('writing-grid');
    const emptyEl = document.getElementById('writing-empty');
    const summaryEl = document.getElementById('writing-result-summary');
    if (!gridEl) return;

    renderWritingTypeFilters();

    const q = normalizeText(state.writingSearch || state.globalSearch || '');
    const taskFilter = state.writingTaskFilter;
    const bookFilter = state.writingBookFilter !== 'all' ? Number(state.writingBookFilter) : 0;
    const activeTypes = state.writingTypeFilters;

    // Show newest books first (Cam 21 -> Cam 1)
    const filtered = state.writingItems
      .filter((it) => {
        if (taskFilter !== 'all' && String(it.task) !== String(taskFilter)) return false;
        if (bookFilter && it.book !== bookFilter) return false;
        if (activeTypes.size > 0 && !activeTypes.has(`${it.task}|${it.question_type || ''}`)) {
          return false;
        }
        if (q) {
          const hay = normalizeText(`${it.title} ${it.question_type || ''} ${(it.prompt || []).join(' ')} cam ${it.book} test ${it.test} task ${it.task}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.book !== a.book ? b.book - a.book : a.test !== b.test ? a.test - b.test : a.task - b.task));

    if (summaryEl) {
      summaryEl.innerHTML = `Hiển thị <strong>${filtered.length}</strong> / ${state.writingItems.length} đề Writing`;
    }
    if (filtered.length === 0) {
      gridEl.innerHTML = '';
      if (emptyEl) emptyEl.classList.remove('hidden');
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');

    const draftIds = getAllWritingDraftIds();
    gridEl.innerHTML = filtered
      .map((it) => {
        const hasDraft = draftIds.has(it.id);
        const promptPreview = (it.prompt || [])
          .filter((ln) => !/^You should spend|^Write at least|^Write about the following|^Give reasons|^Summarise the information/i.test(ln))
          .join(' ')
          .slice(0, 145);
        return `
          <article class="writing-card ${hasDraft ? 'has-draft' : ''}" data-open-writing="${escapeHtml(it.id)}" role="button" tabindex="0">
            <div class="writing-card-top">
              <span class="writing-badge writing-badge-t${it.task}">Task ${it.task}</span>
              ${it.question_type ? `<span class="writing-type-pill">${escapeHtml(it.question_type)}</span>` : ''}
              <span class="writing-cam-label">Cam ${it.book} • T${it.test}</span>
              ${hasDraft ? '<span class="writing-draft-tag">✍️ Đã nháp</span>' : ''}
            </div>
            <h3 class="writing-card-title">${escapeHtml(it.title)}</h3>
            ${promptPreview ? `<p class="writing-card-desc">${escapeHtml(promptPreview)}${promptPreview.length >= 145 ? '…' : ''}</p>` : ''}
            <div class="writing-card-foot">
              <span>${it.images && it.images.length ? '📊 Có biểu đồ' : '📝 Essay'}</span>
              <span>📖 Mẫu: <strong>${it.sample_word_count || 0}</strong> từ</span>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function openWritingTask(writingId, subTab = 'sample') {
    if (!writingId) return;
    ensureWritingLoaded().then(() => {
      const item = state.writingById.get(writingId);
      if (!item) return;
      state.selectedWritingId = writingId;
      state.writingSubTab = subTab || 'sample';
      state.dirtyScreens.writing = true;
      switchScreen('writing', true);
      syncNavQuickJump(String(item.book), String(item.test), `writing:${item.id}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  function renderWritingDetail(item) {
    if (!item) return;
    rememberActiveWriting(item.id, state.writingSubTab);
    const badgesEl = document.getElementById('writing-detail-badges');
    const titleEl = document.getElementById('writing-detail-title');
    const srcLink = document.getElementById('writing-source-link');
    const switchBtn = document.getElementById('btn-writing-switch-task');
    const headingEl = document.getElementById('writing-task-heading');
    const reqEl = document.getElementById('writing-task-req');
    const promptEl = document.getElementById('writing-prompt-body');
    const imgsEl = document.getElementById('writing-images-wrap');

    if (badgesEl) {
      badgesEl.innerHTML = `
        <span class="writing-badge writing-badge-t${item.task}">Writing Task ${item.task}</span>
        ${item.question_type ? `<span class="writing-type-pill">${escapeHtml(item.question_type)}</span>` : ''}
        <span class="meta-pill">Cambridge ${item.book}</span>
        <span class="meta-pill">Test ${item.test}</span>
      `;
    }
    if (titleEl) titleEl.textContent = item.title;
    if (srcLink) srcLink.href = item.source_url || '#';

    const siblingId = `cam${item.book}-t${item.test}-w${item.task === 1 ? 2 : 1}`;
    if (switchBtn) {
      if (state.writingById.has(siblingId)) {
        switchBtn.classList.remove('hidden');
        switchBtn.dataset.switchWriting = siblingId;
        switchBtn.textContent = item.task === 1 ? 'Chuyển sang Task 2 →' : '← Chuyển sang Task 1';
      } else {
        switchBtn.classList.add('hidden');
      }
    }

    if (headingEl) headingEl.textContent = `TASK ${item.task}`;
    if (reqEl) reqEl.textContent = item.task === 1 ? '20 phút • ≥ 150 từ' : '40 phút • ≥ 250 từ';

    if (promptEl) {
      promptEl.innerHTML = (item.prompt || [])
        .map((line) => {
          const isMeta = /^You should spend|^Write at least|^Give reasons|^Summarise the information|^Write about the following/i.test(line);
          return `<p class="${isMeta ? 'writing-prompt-meta' : 'writing-prompt-main'}">${escapeHtml(line)}</p>`;
        })
        .join('');
    }

    if (imgsEl) {
      const imgs = item.images || [];
      imgsEl.innerHTML = imgs
        .map(
          (src) => `
          <figure class="writing-chart-figure">
            <img src="./${escapeHtml(src)}" alt="Writing Task ${item.task} - Cam ${item.book} T${item.test}" class="writing-chart-img" loading="lazy" decoding="async" title="Bấm để phóng to / thu nhỏ" />
            <figcaption class="writing-chart-caption">Bấm vào ảnh để phóng to / thu nhỏ</figcaption>
          </figure>`
        )
        .join('');
    }

    const draftText = loadWritingDraft(item.id);
    const sampleWcEl = document.getElementById('w-sample-wc');
    const draftWcEl = document.getElementById('w-draft-wc');
    if (sampleWcEl) sampleWcEl.textContent = `${item.sample_word_count || 0} từ`;
    if (draftWcEl) draftWcEl.textContent = `${countWords(draftText)} từ`;

    document.querySelectorAll('#writing-sub-tabs .sub-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.wtab === state.writingSubTab);
    });

    const samplePane = document.getElementById('writing-tab-sample');
    const practicePane = document.getElementById('writing-tab-practice');
    if (samplePane && practicePane) {
      samplePane.classList.toggle('hidden', state.writingSubTab !== 'sample');
      practicePane.classList.toggle('hidden', state.writingSubTab !== 'practice');

      samplePane.innerHTML = `
        <div class="writing-sample-toolbar">
          <span class="writing-sample-meta">Bài viết mẫu (${item.sample_word_count || 0} từ • ${(item.sample_answer || []).length} đoạn)</span>
          <div class="writing-sample-toolbar-actions">
            <button type="button" class="btn btn-ghost btn-sm btn-aa-trigger" data-reading-comfort-trigger="1" title="Tùy chỉnh cỡ chữ, giãn dòng &amp; phông Serif/Sans" aria-label="Tùy chỉnh giao diện đọc">Aa</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-writing-sample">📋 Copy bài mẫu</button>
          </div>
        </div>
        ${item.sample_title ? `<h3 class="writing-sample-title">${escapeHtml(item.sample_title)}</h3>` : ''}
        <div class="writing-sample-body">
          ${(item.sample_answer || []).map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
        </div>
      `;

      const targetWords = item.task === 1 ? 150 : 250;
      const curWc = countWords(draftText);
      practicePane.innerHTML = `
        <div class="writing-practice-toolbar">
          <span id="writing-live-wc" class="writing-wc-pill ${curWc >= targetWords ? 'is-target-met' : ''}">
            ${curWc} / ${targetWords} từ
          </span>
          <div class="writing-practice-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-writing-draft">📋 Copy bài viết</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-writing-draft">🗑 Xóa nháp</button>
          </div>
        </div>
        <textarea id="writing-draft-textarea" class="writing-draft-textarea" placeholder="Nhập bài viết của bạn tại đây... (tự động lưu nháp trên trình duyệt)" spellcheck="true">${escapeHtml(draftText)}</textarea>
      `;

      const copySampleBtn = document.getElementById('btn-copy-writing-sample');
      if (copySampleBtn) {
        copySampleBtn.addEventListener('click', () => {
          const full = (item.sample_answer || []).join('\n\n');
          navigator.clipboard.writeText(full).then(() => flashCopyButton(copySampleBtn, '✓ Đã copy bài viết mẫu!'));
        });
      }

      const ta = document.getElementById('writing-draft-textarea');
      if (ta) {
        ta.addEventListener('input', () => {
          const val = ta.value;
          saveWritingDraft(item.id, val);
          const wc = countWords(val);
          const liveEl = document.getElementById('writing-live-wc');
          if (liveEl) {
            liveEl.textContent = `${wc} / ${targetWords} từ`;
            liveEl.classList.toggle('is-target-met', wc >= targetWords);
          }
          const tabWc = document.getElementById('w-draft-wc');
          if (tabWc) tabWc.textContent = `${wc} từ`;
        });
      }

      const copyDraftBtn = document.getElementById('btn-copy-writing-draft');
      if (copyDraftBtn && ta) {
        copyDraftBtn.addEventListener('click', () => {
          if (!ta.value.trim()) return showToast('Chưa có nội dung để copy.');
          navigator.clipboard.writeText(ta.value).then(() => flashCopyButton(copyDraftBtn, '✓ Đã copy bài viết của bạn!'));
        });
      }

      const clearDraftBtn = document.getElementById('btn-clear-writing-draft');
      if (clearDraftBtn && ta) {
        clearDraftBtn.addEventListener('click', () => {
          if (!ta.value.trim()) return;
          if (!window.confirm('Xóa bản nháp bài viết này?')) return;
          ta.value = '';
          saveWritingDraft(item.id, '');
          ta.dispatchEvent(new Event('input'));
          showToast('Đã xóa bản nháp.');
        });
      }
    }
    syncAiDrawerIfOpen();
    recordNavHistory();
  }

  // =========================================================
  // SCREEN: SPEAKING (PARTS 1, 2, 3 — CAMBRIDGE 1–21)
  // =========================================================

  const SPEAKING_NOTES_KEY = 'ielts_kb_speaking_notes_v1';

  function loadSpeakingNote(id) {
    try {
      const all = JSON.parse(localStorage.getItem(SPEAKING_NOTES_KEY) || '{}');
      return typeof all[id] === 'string' ? all[id] : '';
    } catch (_) {
      return '';
    }
  }

  function saveSpeakingNote(id, text) {
    try {
      const all = JSON.parse(localStorage.getItem(SPEAKING_NOTES_KEY) || '{}');
      if (text && text.trim()) all[id] = text;
      else delete all[id];
      localStorage.setItem(SPEAKING_NOTES_KEY, JSON.stringify(all));
    } catch (_) {}
    scheduleServerSync();
  }

  function getAllSpeakingNoteIds() {
    try {
      const all = JSON.parse(localStorage.getItem(SPEAKING_NOTES_KEY) || '{}');
      return new Set(Object.keys(all).filter((k) => all[k] && all[k].trim()));
    } catch (_) {
      return new Set();
    }
  }

  function stopSpeakingTimer() {
    if (state.speakingTimerId) {
      clearInterval(state.speakingTimerId);
      state.speakingTimerId = null;
    }
    state.speakingTimerSec = 0;
    const disp = document.getElementById('speaking-timer-display');
    if (disp) {
      disp.textContent = '0:00';
      disp.classList.remove('is-target-met');
    }
  }

  function startSpeakingTimer(seconds) {
    stopSpeakingTimer();
    if (!seconds || seconds <= 0) return;
    state.speakingTimerSec = seconds;
    const renderTick = () => {
      const disp = document.getElementById('speaking-timer-display');
      if (!disp) return;
      const m = Math.floor(state.speakingTimerSec / 60);
      const s = state.speakingTimerSec % 60;
      disp.textContent = `${m}:${String(s).padStart(2, '0')}`;
      disp.classList.toggle('is-target-met', state.speakingTimerSec === 0);
    };
    renderTick();
    state.speakingTimerId = setInterval(() => {
      if (state.speakingTimerSec <= 1) {
        state.speakingTimerSec = 0;
        renderTick();
        clearInterval(state.speakingTimerId);
        state.speakingTimerId = null;
        showToast('⏰ Hết giờ luyện nói!');
      } else {
        state.speakingTimerSec--;
        renderTick();
      }
    }, 1000);
  }

  function ensureSpeakingLoaded() {
    if (state.speakingLoaded) return Promise.resolve(state.speakingItems);
    if (state.speakingPromise) return state.speakingPromise;
    state.speakingPromise = fetch('./data/speaking.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload) => {
        const items = Array.isArray(payload) ? payload : Array.isArray(payload.items) ? payload.items : [];
        state.speakingItems = items;
        state.speakingById = new Map(items.map((it) => [it.id, it]));
        state.speakingLoaded = true;
        const navBadge = document.getElementById('nav-count-speaking');
        if (navBadge) navBadge.textContent = String(items.length);
        const bookSel = document.getElementById('speaking-filter-book');
        if (bookSel && bookSel.options.length <= 1) {
          const books = Array.from(new Set(items.map((it) => it.book))).sort((a, b) => b - a);
          bookSel.innerHTML =
            '<option value="all">Tất cả Cambridge (1–21)</option>' +
            books.map((b) => `<option value="${b}">Cambridge ${b}</option>`).join('');
        }
        return items;
      })
      .catch((err) => {
        state.speakingPromise = null;
        console.error('Lỗi tải data/speaking.json:', err);
        return [];
      });
    return state.speakingPromise;
  }

  function openSpeakingPart(speakingId) {
    if (!speakingId) return;
    ensureSpeakingLoaded().then(() => {
      const item = state.speakingById.get(speakingId);
      if (!item) return;
      state.selectedSpeakingId = speakingId;
      state.dirtyScreens.speaking = true;
      switchScreen('speaking', true);
      syncNavQuickJump(String(item.book), String(item.test), `speaking:${item.id}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  function renderSpeakingScreen() {
    const listView = document.getElementById('speaking-list-view');
    const detailView = document.getElementById('speaking-detail-view');
    if (!listView || !detailView) return;

    if (!state.speakingLoaded) {
      const summary = document.getElementById('speaking-result-summary');
      if (summary) summary.textContent = 'Đang tải 252 đề Speaking...';
      ensureSpeakingLoaded().then(() => {
        if (state.activeScreen === 'speaking') renderSpeakingScreen();
      });
      return;
    }

    if (state.selectedSpeakingId && state.speakingById.has(state.selectedSpeakingId)) {
      listView.classList.add('hidden');
      detailView.classList.remove('hidden');
      renderSpeakingDetail(state.speakingById.get(state.selectedSpeakingId));
    } else {
      detailView.classList.add('hidden');
      listView.classList.remove('hidden');
      renderSpeakingList();
      syncReturnPassagePortal();
    }
    recordNavHistory();
  }

  function renderSpeakingList() {
    const gridEl = document.getElementById('speaking-grid');
    const emptyEl = document.getElementById('speaking-empty');
    const summaryEl = document.getElementById('speaking-result-summary');
    if (!gridEl) return;

    const q = normalizeText(state.speakingSearch || state.globalSearch || '');
    const partFilter = state.speakingPartFilter;
    const bookFilter = state.speakingBookFilter !== 'all' ? Number(state.speakingBookFilter) : 0;

    const filtered = state.speakingItems
      .filter((it) => {
        if (partFilter !== 'all' && String(it.part) !== String(partFilter)) return false;
        if (bookFilter && it.book !== bookFilter) return false;
        if (q) {
          const bodyStr =
            it.part === 2 && it.cue_card
              ? `${it.cue_card.prompt} ${(it.cue_card.bullets || []).join(' ')}`
              : (it.sections || []).map((s) => `${s.heading} ${(s.questions || []).join(' ')}`).join(' ');
          const hay = normalizeText(`${it.title} ${bodyStr} cam ${it.book} test ${it.test} part ${it.part}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.book !== a.book ? b.book - a.book : a.test !== b.test ? a.test - b.test : a.part - b.part));

    if (summaryEl) {
      summaryEl.innerHTML = `Hiển thị <strong>${filtered.length}</strong> / ${state.speakingItems.length} phần Speaking`;
    }
    if (filtered.length === 0) {
      gridEl.innerHTML = '';
      if (emptyEl) emptyEl.classList.remove('hidden');
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');

    const noteIds = getAllSpeakingNoteIds();
    gridEl.innerHTML = filtered
      .map((it) => {
        const hasNote = noteIds.has(it.id);
        const preview =
          it.part === 2 && it.cue_card
            ? it.cue_card.prompt
            : (it.sections || [])
                .flatMap((s) => s.questions || [])
                .slice(0, 2)
                .join(' • ');
        const qCount =
          it.part === 2
            ? (it.cue_card && it.cue_card.bullets ? it.cue_card.bullets.length : 0)
            : (it.sections || []).reduce((acc, sec) => acc + (sec.questions || []).length, 0);
        return `
          <article class="writing-card ${hasNote ? 'has-draft' : ''}" data-open-speaking="${escapeHtml(it.id)}" role="button" tabindex="0">
            <div class="writing-card-top">
              <span class="speaking-badge speaking-badge-p${it.part}">Part ${it.part}</span>
              <span class="writing-cam-label">Cam ${it.book} • Test ${it.test}</span>
              ${hasNote ? '<span class="writing-draft-tag">📝 Đã ghi chú</span>' : ''}
            </div>
            <h3 class="writing-card-title">${escapeHtml(it.title)}</h3>
            ${preview ? `<p class="writing-card-desc">${escapeHtml(preview.slice(0, 145))}${preview.length > 145 ? '…' : ''}</p>` : ''}
            <div class="writing-card-foot">
              <span>${it.part === 2 ? '🃏 Cue Card' : `💬 ${(it.sections || []).length} chủ đề`}</span>
              <span>${it.part === 2 ? `<strong>${qCount}</strong> ý gợi ý` : `<strong>${qCount}</strong> câu hỏi`}</span>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderSpeakingDetail(item) {
    if (!item) return;
    rememberActiveSpeaking(item.id);
    stopSpeakingTimer();

    const badgesEl = document.getElementById('speaking-detail-badges');
    const titleEl = document.getElementById('speaking-detail-title');
    const srcLink = document.getElementById('speaking-source-link');
    const headingEl = document.getElementById('speaking-part-heading');
    const reqEl = document.getElementById('speaking-part-req');
    const promptEl = document.getElementById('speaking-prompt-body');
    const notesPane = document.getElementById('speaking-notes-pane');

    if (badgesEl) {
      badgesEl.innerHTML = `
        <span class="speaking-badge speaking-badge-p${item.part}">Speaking Part ${item.part}</span>
        <span class="meta-pill">Cambridge ${item.book}</span>
        <span class="meta-pill">Test ${item.test}</span>
      `;
    }
    if (titleEl) titleEl.textContent = item.title;
    if (srcLink) srcLink.href = item.source_url || '#';

    document.querySelectorAll('#speaking-part-switcher .seg-btn').forEach((btn) => {
      const pNum = Number(btn.dataset.spart);
      const targetId = `cam${item.book}-t${item.test}-s${pNum}`;
      btn.classList.toggle('active', pNum === item.part);
      btn.dataset.targetSpeaking = targetId;
      btn.disabled = !state.speakingById.has(targetId);
    });

    if (headingEl) headingEl.textContent = `PART ${item.part}`;
    if (reqEl) {
      reqEl.textContent =
        item.part === 1 ? '4–5 phút • Hỏi đáp ngắn' : item.part === 2 ? '1 phút chuẩn bị • 1–2 phút nói' : '4–5 phút • Thảo luận chuyên sâu';
    }

    if (promptEl) {
      let html = item.intro ? `<p class="writing-prompt-meta">${escapeHtml(item.intro)}</p>` : '';
      if (item.part === 2 && item.cue_card) {
        const fullCueText = `${item.cue_card.prompt} You should say: ${(item.cue_card.bullets || []).join(', ')}.`;
        html += `
          <div class="speaking-cue-card">
            <div class="speaking-cue-head">
              <strong>${escapeHtml(item.cue_card.prompt)}</strong>
              ${renderSpeakButton(fullCueText, 'Nghe đọc toàn bộ Cue Card')}
            </div>
            <div class="speaking-cue-label">You should say:</div>
            <ul class="speaking-cue-bullets">
              ${(item.cue_card.bullets || []).map((b) => `<li>${escapeHtml(b)}</li>`).join('')}
            </ul>
          </div>
        `;
      } else {
        html += (item.sections || [])
          .map(
            (sec) => `
            <div class="speaking-topic-block">
              <h3 class="speaking-topic-heading">${escapeHtml(sec.heading)}</h3>
              <ul class="speaking-q-list">
                ${(sec.questions || [])
                  .map(
                    (q, idx) => `
                  <li class="speaking-q-item">
                    <span class="speaking-q-num">${idx + 1}</span>
                    <span class="speaking-q-text">${escapeHtml(q)}</span>
                    ${renderSpeakButton(q, 'Nghe đọc câu hỏi này')}
                  </li>`
                  )
                  .join('')}
              </ul>
            </div>`
          )
          .join('');
      }
      promptEl.innerHTML = html;
    }

    if (notesPane) {
      const noteText = loadSpeakingNote(item.id);
      notesPane.innerHTML = `
        <div class="writing-practice-toolbar">
          <span class="writing-sample-meta">Ghi chú ý tưởng, từ vựng &amp; dàn ý trả lời (tự động lưu)</span>
          <div class="writing-practice-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-speaking-note">📋 Copy</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-speaking-note">🗑 Xóa</button>
          </div>
        </div>
        <textarea id="speaking-note-textarea" class="writing-draft-textarea" placeholder="Ghi nhanh từ khóa, ý tưởng, collocations hoặc dàn ý cho ${item.part === 2 ? 'Cue Card (1 phút chuẩn bị)' : 'các câu hỏi bên trái'}..." spellcheck="true">${escapeHtml(noteText)}</textarea>
      `;

      const ta = document.getElementById('speaking-note-textarea');
      if (ta) {
        ta.addEventListener('input', () => saveSpeakingNote(item.id, ta.value));
      }
      const copySpeakingBtn = document.getElementById('btn-copy-speaking-note');
      copySpeakingBtn?.addEventListener('click', () => {
        if (!ta || !ta.value.trim()) return showToast('Chưa có ghi chú để copy.');
        navigator.clipboard.writeText(ta.value).then(() => flashCopyButton(copySpeakingBtn, '✓ Đã copy ghi chú Speaking!'));
      });
      document.getElementById('btn-clear-speaking-note')?.addEventListener('click', () => {
        if (!ta || !ta.value.trim()) return;
        if (!window.confirm('Xóa ghi chú của phần Speaking này?')) return;
        ta.value = '';
        saveSpeakingNote(item.id, '');
        showToast('Đã xóa ghi chú.');
      });
    }
    syncAiDrawerIfOpen();
    recordNavHistory();
  }

  // =========================================================
  // SCREEN 4: ÔN TẬP (BOOKMARKED SENTENCES & SRS VOCAB)
  // =========================================================

  function populateBookmarkBookFilter() {
    const sel = document.getElementById('bm-filter-book');
    if (!sel || sel.options.length > 1) return;
    for (let b = 1; b <= 21; b++) {
      const opt = document.createElement('option');
      opt.value = String(b);
      opt.textContent = `Cambridge ${b}`;
      sel.appendChild(opt);
    }
  }

  function stopBookmarkClip() {
    if (state.bmClip.rafId) {
      cancelAnimationFrame(state.bmClip.rafId);
      state.bmClip.rafId = 0;
    }
    const clipEl = document.getElementById('bm-clip-audio');
    if (clipEl) {
      try { clipEl.pause(); } catch (_) {}
    }
    state.bmClip.activeId = '';
    document.querySelectorAll('.bm-clip-btn.is-playing').forEach((b) => {
      b.classList.remove('is-playing');
      b.textContent = '▶ Nghe câu này';
    });
  }

  function playBookmarkClip(item, btnEl) {
    const clipEl = document.getElementById('bm-clip-audio');
    if (!clipEl || !item || !item.audio || typeof item.start !== 'number') return;

    if (state.bmClip.activeId === item.id && !clipEl.paused) {
      stopBookmarkClip();
      return;
    }

    stopBookmarkClip();
    state.bmClip.activeId = item.id;
    // Apply pre-roll (180ms) & post-roll (150ms) so saved sentence clips never lose first/last syllable
    const rawStart = Math.max(0, Number(item.start) || 0);
    const rawEnd = typeof item.end === 'number' ? item.end : rawStart + 6;
    state.bmClip.start = Math.max(0, rawStart - 0.18);
    state.bmClip.end = rawEnd + 0.15;

    const src = `./${item.audio.replace(/^\.\//, '')}`;
    const startClipRaf = () => {
      if (state.bmClip.rafId) cancelAnimationFrame(state.bmClip.rafId);
      const tick = () => {
        if (!state.bmClip.activeId || clipEl.paused) {
          state.bmClip.rafId = 0;
          return;
        }
        if (clipEl.currentTime >= state.bmClip.end) {
          if (state.bmClip.loop) {
            try { clipEl.currentTime = state.bmClip.start; } catch (_) {}
          } else {
            stopBookmarkClip();
            return;
          }
        }
        state.bmClip.rafId = requestAnimationFrame(tick);
      };
      state.bmClip.rafId = requestAnimationFrame(tick);
    };

    const startPlay = () => {
      clipEl.playbackRate = state.bmClip.speed || 1;
      try { clipEl.currentTime = state.bmClip.start; } catch (_) {}
      clipEl.play().then(startClipRaf).catch(() => {});
    };

    if (clipEl.dataset.src !== src) {
      clipEl.dataset.src = src;
      clipEl.src = src;
      clipEl.addEventListener('loadedmetadata', startPlay, { once: true });
      clipEl.load();
    } else {
      startPlay();
    }

    const playBtn = btnEl || document.querySelector(`.bm-clip-btn[data-bm-play="${CSS.escape(item.id)}"]`);
    state.bmClip.focusedId = item.id;
    document.querySelectorAll('#bookmarks-list .bm-card').forEach((c) => {
      c.classList.toggle('is-bm-focused', c.dataset.bmId === item.id);
    });

    if (playBtn) {
      playBtn.classList.add('is-playing');
      playBtn.textContent = '⏹ Đang phát...';
    }
  }

  const BM_PHONETICS_CACHE_KEY = 'ielts_kb_bm_phonetics_v1';
  const bmPhoneticsOpenIds = new Set();
  const bmPhoneticsLoadingIds = new Set();

  function loadBmPhoneticsCache() {
    try {
      const raw = localStorage.getItem(BM_PHONETICS_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveBmPhoneticsCache(cacheObj) {
    try {
      const keys = Object.keys(cacheObj || {});
      if (keys.length > 200) {
        const trimmed = {};
        for (const k of keys.slice(-200)) trimmed[k] = cacheObj[k];
        localStorage.setItem(BM_PHONETICS_CACHE_KEY, JSON.stringify(trimmed));
      } else {
        localStorage.setItem(BM_PHONETICS_CACHE_KEY, JSON.stringify(cacheObj));
      }
    } catch (_) {}
  }

  async function analyzeBookmarkPhonetics(bmId, forceRefresh = false) {
    const item = state.progress.savedSentences.get(bmId);
    if (!item) return;
    const cache = loadBmPhoneticsCache();

    if (!forceRefresh && cache[bmId]) {
      if (bmPhoneticsOpenIds.has(bmId)) bmPhoneticsOpenIds.delete(bmId);
      else bmPhoneticsOpenIds.add(bmId);
      renderBookmarksScreen();
      return;
    }
    if (bmPhoneticsLoadingIds.has(bmId)) return;

    bmPhoneticsOpenIds.add(bmId);
    bmPhoneticsLoadingIds.add(bmId);
    renderBookmarksScreen();

    const p = state.passagesById.get(item.passage_id);
    const ctxLine = p
      ? `Bài Listening: Cam ${p.book} Test ${p.test} ${p.part} — ${p.title}`
      : 'Bài IELTS Listening Cambridge';
    const sysPrompt =
      'Bạn là chuyên gia phát âm & luyện nghe IELTS Listening (giọng Anh-Anh & Anh-Úc Cambridge). ' +
      'Trả lời cực kỳ ngắn gọn, dễ nhìn bằng tiếng Việt, dùng gạch đầu dòng và mũi tên Unicode (→), không dùng LaTeX.';
    const userPrompt =
      `${ctxLine}\n` +
      `Câu Listening học viên nghe chưa rõ:\n"${String(item.text || '').trim()}"\n\n` +
      'Hãy phân tích đúng 4 ý ngắn gọn để học viên nghe ra ngay:\n' +
      '1. **Nối âm (Linking):** liệt kê các cặp từ nối dính nhau (vd: `turn_it_off` → đọc liền thành một cụm).\n' +
      '2. **Nuốt âm & Biến âm (Elision / Assimilation):** chỉ chỗ `/t/`, `/d/`, `/h/` bị nuốt hoặc biến âm.\n' +
      '3. **Từ đọc lướt (Weak forms):** các từ chức năng lướt rất nhanh dễ gây trượt nhịp.\n' +
      '4. **Mẹo bắt từ khóa:** 1 câu thực chiến để nghe lại bắt đúng trọng âm.';

    try {
      let bodyEl = document.querySelector(`.bm-card[data-bm-id="${CSS.escape(bmId)}"] .bm-phonetics-body`);
      const result = await callGeminiQuickText(sysPrompt, userPrompt, {
        preferFast: true,
        temperature: 0.25,
        maxOutputTokens: 520,
        onChunk: (partial) => {
          if (!bodyEl || !bodyEl.isConnected) {
            bodyEl = document.querySelector(`.bm-card[data-bm-id="${CSS.escape(bmId)}"] .bm-phonetics-body`);
          }
          if (bodyEl) bodyEl.innerHTML = renderAiMarkdown(partial);
        },
      });
      const latestCache = loadBmPhoneticsCache();
      latestCache[bmId] = result;
      saveBmPhoneticsCache(latestCache);
    } catch (err) {
      const latestCache = loadBmPhoneticsCache();
      latestCache[bmId] = `⚠️ ${err?.message || 'Không thể phân tích nối âm lúc này.'}`;
      saveBmPhoneticsCache(latestCache);
    } finally {
      bmPhoneticsLoadingIds.delete(bmId);
      renderBookmarksScreen();
    }
  }

  function renderBookmarksScreen() {
    document.querySelectorAll('#review-sub-tabs .sub-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.reviewTab === state.reviewSubTab);
    });
    const vocabPanel = document.getElementById('review-vocab-panel');
    const sentPanel = document.getElementById('review-sentences-panel');
    if (vocabPanel) vocabPanel.classList.toggle('hidden', state.reviewSubTab !== 'vocab_srs');
    if (sentPanel) sentPanel.classList.toggle('hidden', state.reviewSubTab !== 'sentences');

    if (state.reviewSubTab === 'vocab_srs') {
      renderSrsVocabPanel();
      return;
    }
    recordNavHistory();

    const syncedBmLoc = populateReviewLocationFilters(
      'bm',
      state.bmBookFilter,
      state.bmTestFilter,
      state.bmPartFilter,
      state.bmSkillFilter
    );
    state.bmPartFilter = syncedBmLoc.part;

    const listEl = document.getElementById('bookmarks-list');
    const emptyEl = document.getElementById('bookmarks-empty');
    const summaryEl = document.getElementById('bm-result-summary');
    if (!listEl) return;

    let items = Array.from(state.progress.savedSentences.values());
    if (state.bmSkillFilter !== 'all') {
      items = items.filter((it) => it.skill === state.bmSkillFilter);
    }
    if (state.bmStatusFilter === 'unresolved') {
      items = items.filter((it) => !it.resolved);
    } else if (state.bmStatusFilter === 'resolved') {
      items = items.filter((it) => Boolean(it.resolved));
    }
    if (state.bmBookFilter !== 'all' || state.bmTestFilter !== 'all' || state.bmPartFilter !== 'all') {
      items = items.filter((it) =>
        matchesPassageLocation(
          state.passagesById.get(it.passage_id),
          state.bmBookFilter,
          state.bmTestFilter,
          state.bmPartFilter
        )
      );
    }
    const q = (state.bmQuickSearch || '').trim().toLowerCase();
    if (q) {
      items = items.filter((it) => {
        const p = state.passagesById.get(it.passage_id);
        const hay = `${it.text || ''} ${it.note || ''} ${p ? p.title : ''}`.toLowerCase();
        return hay.includes(q);
      });
    }

    items.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    if (summaryEl) summaryEl.textContent = `Hiển thị ${items.length} câu cần ôn`;

    if (items.length === 0) {
      listEl.innerHTML = '';
      if (emptyEl) emptyEl.classList.remove('hidden');
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');

    const phoneticsCache = loadBmPhoneticsCache();

    listEl.innerHTML = items
      .map((it) => {
        const p = state.passagesById.get(it.passage_id);
        const isListening = it.skill === 'listening';
        const sourceLabel = p
          ? `Cam ${p.book} • Test ${p.test} • ${p.part} — ${p.title}`
          : it.passage_id;
        const hasClip = isListening && it.audio && typeof it.start === 'number';
        const isPlaying = state.bmClip.activeId === it.id;
        const cachedPhonetics = isListening ? phoneticsCache[it.id] || '' : '';
        const isPhoneticsOpen = isListening && bmPhoneticsOpenIds.has(it.id);
        const isPhoneticsLoading = isListening && bmPhoneticsLoadingIds.has(it.id);
        const phoneticsBtnHtml = isListening
          ? `<button type="button" class="bm-phonetics-btn ${cachedPhonetics ? 'has-result' : ''} ${isPhoneticsOpen ? 'is-open' : ''}" data-bm-phonetics="${escapeHtml(it.id)}" title="Phân tích nối âm, nuốt âm và âm lướt bằng Gemini AI">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
              <span>${isPhoneticsLoading ? 'Đang phân tích...' : isPhoneticsOpen ? 'Ẩn nối âm AI' : cachedPhonetics ? 'Xem nối âm AI' : 'Phân tích nối âm'}</span>
            </button>`
          : '';

        return `
          <article class="bm-card ${isListening ? 'is-listening' : 'is-reading'} ${it.resolved ? 'is-resolved' : ''}" data-bm-id="${escapeHtml(it.id)}">
            <div class="bm-card-head">
              <div class="bm-card-meta">
                <span class="bm-skill-badge ${isListening ? 'is-listening' : 'is-reading'}">
                  ${isListening ? '🎧 Nghe chưa kỹ' : '📖 Đọc chưa hiểu'}
                </span>
                <button type="button" class="bm-source-link" data-bm-jump="${escapeHtml(it.id)}" title="Mở đúng vị trí câu này trong bài gốc">
                  ${escapeHtml(sourceLabel)} &rarr;
                </button>
              </div>
              <div class="bm-card-actions">
                <button type="button" class="btn btn-sm ${it.resolved ? 'btn-secondary' : 'btn-primary'}" data-bm-resolve="${escapeHtml(it.id)}">
                  ${it.resolved ? '↩ Ôn lại' : isListening ? '✓ Đã nghe rõ' : '✓ Đã hiểu'}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" data-bm-delete="${escapeHtml(it.id)}" title="Xóa câu này khỏi danh sách">
                  🗑
                </button>
              </div>
            </div>
            <blockquote class="bm-sentence-text">${escapeHtml(it.text)}</blockquote>
            ${
              hasClip
                ? `<div class="bm-clip-bar">
                    <button type="button" class="bm-clip-btn ${isPlaying ? 'is-playing' : ''}" data-bm-play="${escapeHtml(it.id)}">
                      ${isPlaying ? '⏹ Đang phát...' : '▶ Nghe câu này'}
                    </button>
                    <select class="audio-speed-select" data-bm-speed="1" title="Tốc độ phát">
                      <option value="0.75" ${state.bmClip.speed === 0.75 ? 'selected' : ''}>0.75x</option>
                      <option value="0.9" ${state.bmClip.speed === 0.9 ? 'selected' : ''}>0.9x</option>
                      <option value="1" ${state.bmClip.speed === 1 ? 'selected' : ''}>1.0x</option>
                    </select>
                    <button type="button" class="audio-toggle-btn ${state.bmClip.loop ? 'is-active' : ''}" data-bm-loop="1" title="Lặp lại câu này">
                      🔁 Lặp
                    </button>
                    ${phoneticsBtnHtml}
                    <span class="bm-clip-time">${formatAudioTime(it.start)} – ${formatAudioTime(it.end || it.start)}</span>
                  </div>`
                : isListening
                  ? `<div class="bm-clip-bar">${phoneticsBtnHtml}</div>`
                  : ''
            }
            ${
              isPhoneticsOpen
                ? `<div class="bm-phonetics-box">
                    <div class="bm-phonetics-head">
                      <span class="bm-phonetics-title">Phân tích nối âm &amp; nuốt âm AI</span>
                      <div class="bm-phonetics-head-actions">
                        <button type="button" class="text-btn" data-bm-phonetics-refresh="${escapeHtml(it.id)}" ${isPhoneticsLoading ? 'disabled' : ''}>Phân tích lại</button>
                        <button type="button" class="text-btn" data-bm-phonetics-close="${escapeHtml(it.id)}">Ẩn</button>
                      </div>
                    </div>
                    <div class="bm-phonetics-body">${
                      isPhoneticsLoading
                        ? '<div class="aip-loading"><span class="ai-typing-dots"><span></span><span></span><span></span></span><span>Đang tách nối âm, nuốt âm /t/, /d/ và âm lướt...</span></div>'
                        : renderAiMarkdown(cachedPhonetics)
                    }</div>
                  </div>`
                : ''
            }
            <div class="bm-note-row">
              <input
                type="text"
                class="bm-note-input"
                data-bm-note="${escapeHtml(it.id)}"
                value="${escapeHtml(it.note || '')}"
                placeholder="${isListening ? 'Ghi chú: nghe trượt từ gì, nối âm chỗ nào...' : 'Ghi chú: cấu trúc ngữ pháp, nghĩa khó hiểu...'}"
              />
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderAll() {
    updateHeaderStats();
    state.dirtyScreens.topics = true;
    state.dirtyScreens.paraphrases = true;
    state.dirtyScreens.cambridge = true;
    state.dirtyScreens.bookmarks = true;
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

    // Brand click -> Home (Mục lục Cambridge 1–21)
    document.getElementById('brand-home').addEventListener('click', () => {
      state.selectedBook = null;
      state.selectedPassageId = null;
      state.dirtyScreens.cambridge = true;
      switchScreen('cambridge', true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // Primary Nav tabs & Mobile Bottom Nav items
    const handleScreenTabClick = (target) => {
      if (target === 'cambridge' && state.activeScreen === 'cambridge') {
        state.selectedBook = null;
        state.selectedPassageId = null;
        state.dirtyScreens.cambridge = true;
        switchScreen(target, true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (target === 'writing' && state.activeScreen === 'writing' && state.selectedWritingId) {
        state.selectedWritingId = null;
        renderWritingScreen();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (target === 'speaking' && state.activeScreen === 'speaking' && state.selectedSpeakingId) {
        state.selectedSpeakingId = null;
        renderSpeakingScreen();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      switchScreen(target);
      window.scrollTo({ top: 0, behavior: 'instant' });
    };

    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => handleScreenTabClick(btn.dataset.screen));
    });

    document.querySelectorAll('#mobile-bottom-nav .mobile-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => handleScreenTabClick(btn.dataset.screen));
    });

    // Cambridge home sort toggle (Cam 21 -> 1 vs Cam 1 -> 21)
    const camSortToggle = document.getElementById('cam-sort-toggle');
    if (camSortToggle) {
      camSortToggle.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn[data-sort]');
        if (!btn) return;
        state.bookSortOrder = btn.dataset.sort === 'asc' ? 'asc' : 'desc';
        try { localStorage.setItem('ielts_kb_book_sort_v1', state.bookSortOrder); } catch (_) {}
        renderBooksGrid();
      });
    }

    // Cambridge home Today / Resume strip clicks
    const camHomeStrip = document.getElementById('cam-home-strip');
    if (camHomeStrip) {
      camHomeStrip.addEventListener('click', (e) => {
        const resumeBtn = e.target.closest('[data-home-resume]');
        if (resumeBtn) {
          const action = resumeBtn.dataset.homeResume || '';
          if (action.startsWith('writing:')) {
            openWritingTask(action.slice('writing:'.length));
          } else if (action.startsWith('speaking:')) {
            openSpeakingPart(action.slice('speaking:'.length));
          } else if (action.startsWith('passage:')) {
            jumpToPassage(action.slice('passage:'.length), state.lastActivePassageTab || 'vocab');
          }
          return;
        }
        const reviewBtn = e.target.closest('[data-home-review]');
        if (reviewBtn) {
          state.reviewSubTab = reviewBtn.dataset.homeReview || 'vocab_srs';
          state.dirtyScreens.bookmarks = true;
          switchScreen('bookmarks', true);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    }

    // Prefetch passage JSON or paraphrases.json on hover so navigation feels instant (0ms)
    document.addEventListener('mouseover', (e) => {
      const paraTab = e.target.closest('.nav-tab[data-screen="paraphrases"]');
      if (paraTab && !state.paraphrasesLoaded) {
        ensureParaphrasesLoaded();
        return;
      }
      const card = e.target.closest('[data-open-passage], [data-jump-passage], [data-target-passage]');
      if (!card) return;
      const pid = card.dataset.openPassage || card.dataset.jumpPassage || card.dataset.targetPassage;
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
      const val = e.target.value;
      if (!val) return;
      if (val.startsWith('writing:')) {
        openWritingTask(val.slice('writing:'.length));
      } else if (val.startsWith('speaking:')) {
        openSpeakingPart(val.slice('speaking:'.length));
      } else {
        jumpToPassage(val, state.passageSubTab || 'vocab');
      }
    });

    // Global Search (debounced for instant typing with zero stutter)
    const searchInput = document.getElementById('global-search');
    const clearSearchBtn = document.getElementById('clear-global-search');
    const cmdKTrigger = document.getElementById('btn-cmd-palette');
    const applyGlobalSearch = () => {
      const hasQuery = Boolean(state.globalSearch);
      clearSearchBtn.classList.toggle('hidden', !hasQuery);
      if (cmdKTrigger) cmdKTrigger.classList.toggle('hidden', hasQuery);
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
      const hasQuery = Boolean(state.globalSearch);
      clearSearchBtn.classList.toggle('hidden', !hasQuery);
      if (cmdKTrigger) cmdKTrigger.classList.toggle('hidden', hasQuery);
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

      const topicToggleBtn = e.target.closest('[data-toggle-topics-drawer]');
      if (topicToggleBtn) {
        const card = topicToggleBtn.closest('.entry-card');
        const drawer = card ? card.querySelector('.topic-drawer') : null;
        if (!drawer) return;
        const willOpen = drawer.classList.contains('hidden');
        drawer.classList.toggle('hidden', !willOpen);
        topicToggleBtn.classList.toggle('is-open', willOpen);
        topicToggleBtn.setAttribute('aria-expanded', String(willOpen));
        const caret = topicToggleBtn.querySelector('.freq-caret');
        if (caret) caret.textContent = willOpen ? '▴' : '▾';
        return;
      }

      const freqBtn = e.target.closest('[data-toggle-freq-occs]');
      if (freqBtn) {
        const card = freqBtn.closest('.entry-card');
        const drawer = card ? card.querySelector('.freq-occs-drawer') : null;
        if (!drawer) return;
        const willOpen = drawer.classList.contains('hidden');
        if (willOpen && !drawer.dataset.populated) {
          const eType = freqBtn.dataset.entryType;
          const eKey = freqBtn.dataset.entryKey;
          const globalEntry = state.entriesByKey.get(`${eType}|${eKey}`);
          const occs = globalEntry && Array.isArray(globalEntry.occurrences) ? globalEntry.occurrences : [];
          const chipsHtml = occs
            .map((occ, idx) => {
              const isCur = state.activeScreen === 'cambridge' && occ.passage_id === state.selectedPassageId;
              return `
                <button
                  type="button"
                  class="source-tag ${isCur ? 'is-current-passage' : ''}"
                  data-entry-type="${escapeHtml(eType)}"
                  data-entry-key="${escapeHtml(eKey)}"
                  data-occ-index="${idx}"
                  title="Xem câu ngữ cảnh trong ${escapeHtml(occ.title || occ.passage_id)}"
                >
                  ${escapeHtml(formatSourceLabel(occ))}${isCur ? ' (đang xem)' : ''}
                </button>
              `;
            })
            .join('');
          drawer.innerHTML = `
            <div class="freq-occs-title">Xuất hiện trong ${occs.length} bài Cambridge (bấm vào bài để xem câu ngữ cảnh hoặc mở bài):</div>
            <div class="freq-occs-list">${chipsHtml}</div>
          `;
          drawer.dataset.populated = '1';
        }
        drawer.classList.toggle('hidden', !willOpen);
        freqBtn.classList.toggle('is-open', willOpen);
        freqBtn.setAttribute('aria-expanded', String(willOpen));
        const caret = freqBtn.querySelector('.freq-caret');
        if (caret) caret.textContent = willOpen ? '▴' : '▾';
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
      if (jumpVocabEl && !state.sentenceMarkMode && !e.altKey) {
        e.stopPropagation();
        const key = jumpVocabEl.dataset.jumpVocab;
        if (state.passageSubTab !== 'questions') {
          jumpToVocabCard(key);
        }
        openQuickVocabPopover(jumpVocabEl, key);
        return;
      }

      const syncSentEl = e.target.closest('.sync-sent[data-sync-idx]');
      if (syncSentEl) {
        e.stopPropagation();
        const sIdx = Number(syncSentEl.dataset.syncIdx);
        if (state.sentenceMarkMode || e.altKey) {
          const p = state.passagesById.get(state.selectedPassageId);
          if (p) {
            const seg = (p.audio_sync || [])[sIdx];
            const paraIdx = seg ? seg[0] : 0;
            const para = (p.passage_text || [])[paraIdx] || '';
            const sentText = seg ? para.slice(seg[1], seg[2]).trim() : syncSentEl.textContent.trim();
            toggleSentenceBookmark(syncSentEl.dataset.sentKey || `${p.id}|sync${sIdx}`, {
              passage_id: p.id,
              skill: 'listening',
              text: sentText,
              para_idx: paraIdx,
              sent_idx: sIdx,
              start: seg ? seg[3] : Number(syncSentEl.dataset.start),
              end: seg ? seg[4] : Number(syncSentEl.dataset.end),
              audio: p.audio || '',
            });
          }
          return;
        }
        playSyncedSentence(sIdx);
        return;
      }

      const readerSentEl = e.target.closest('.reader-sent[data-sent-key]');
      if (readerSentEl && (state.sentenceMarkMode || e.altKey)) {
        e.stopPropagation();
        const p = state.passagesById.get(state.selectedPassageId);
        if (p) {
          toggleSentenceBookmark(readerSentEl.dataset.sentKey, {
            passage_id: p.id,
            skill: p.skill || 'reading',
            text: readerSentEl.textContent.trim(),
            para_idx: Number(readerSentEl.dataset.paraIdx) || 0,
            sent_idx: Number(readerSentEl.dataset.sentIdx) || 0,
            start: null,
            end: null,
            audio: '',
          });
        }
        return;
      }

      const clearLocateEl = e.target.closest('[data-clear-locate], .reader-focus-mark');
      if (clearLocateEl) {
        clearLocateInPassage();
        return;
      }

      const guidedJumpBtn = e.target.closest('[data-guided-jump]');
      if (guidedJumpBtn) {
        e.stopPropagation();
        jumpToGuidedEvidence(guidedJumpBtn.dataset.guidedJump, guidedJumpBtn.dataset.locateText || '');
        return;
      }

      const locateBtn = e.target.closest('[data-locate-text]');
      if (locateBtn) {
        locateInPassage(locateBtn.dataset.locateText);
        return;
      }

      const locateQBtn = e.target.closest('[data-locate-question]');
      if (locateQBtn) {
        locateInQuestions(locateQBtn.dataset.locateQuestion);
        return;
      }

      const writingCardBtn = e.target.closest('[data-open-writing]');
      if (writingCardBtn) {
        openWritingTask(writingCardBtn.dataset.openWriting);
        return;
      }

      const speakingCardBtn = e.target.closest('[data-open-speaking]');
      if (speakingCardBtn) {
        openSpeakingPart(speakingCardBtn.dataset.openSpeaking);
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

    // Screen 2: Paraphrase filters (optional)
    const paraTopicEl = document.getElementById('para-filter-topic');
    if (paraTopicEl) {
      paraTopicEl.addEventListener('change', (e) => {
        state.paraTopicFilter = e.target.value;
        renderParaphrasesScreen();
      });
    }
    const paraBookEl = document.getElementById('para-filter-book');
    if (paraBookEl) {
      paraBookEl.addEventListener('change', (e) => {
        state.paraBookFilter = e.target.value;
        renderParaphrasesScreen();
      });
    }
    const paraSearchEl = document.getElementById('para-quick-search');
    if (paraSearchEl) {
      const debouncedParaSearch = debounce(renderParaphrasesScreen, 120);
      paraSearchEl.addEventListener('input', (e) => {
        state.paraQuickSearch = e.target.value;
        debouncedParaSearch();
      });
    }

    // Screen: Writing event bindings
    const writingTaskSeg = document.getElementById('writing-filter-task');
    if (writingTaskSeg) {
      writingTaskSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.writingTaskFilter = btn.dataset.value;
        // Drop selected types from the other task when switching to Task 1 or Task 2
        if (state.writingTaskFilter !== 'all') {
          for (const val of Array.from(state.writingTypeFilters)) {
            if (!val.startsWith(`${state.writingTaskFilter}|`)) {
              state.writingTypeFilters.delete(val);
            }
          }
        }
        writingTaskSeg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderWritingList();
      });
    }
    const writingTypeWrap = document.getElementById('writing-type-filters');
    if (writingTypeWrap) {
      writingTypeWrap.addEventListener('click', (e) => {
        if (e.target.closest('#btn-clear-writing-types')) {
          state.writingTypeFilters.clear();
          renderWritingList();
          return;
        }
        const chip = e.target.closest('[data-wtype]');
        if (!chip) return;
        const val = chip.dataset.wtype;
        if (state.writingTypeFilters.has(val)) state.writingTypeFilters.delete(val);
        else state.writingTypeFilters.add(val);
        renderWritingList();
      });
    }
    const writingBookSel = document.getElementById('writing-filter-book');
    if (writingBookSel) {
      writingBookSel.addEventListener('change', (e) => {
        state.writingBookFilter = e.target.value;
        renderWritingList();
      });
    }
    const writingSearchEl = document.getElementById('writing-quick-search');
    if (writingSearchEl) {
      const debouncedWritingSearch = debounce(renderWritingList, 120);
      writingSearchEl.addEventListener('input', (e) => {
        state.writingSearch = e.target.value;
        debouncedWritingSearch();
      });
    }
    const writingScreenEl = document.getElementById('screen-writing');
    if (writingScreenEl) {
      writingScreenEl.addEventListener('click', (e) => {
        const card = e.target.closest('[data-open-writing]');
        if (card) {
          state.selectedWritingId = card.dataset.openWriting;
          state.writingSubTab = 'sample';
          renderWritingScreen();
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        const zoomImg = e.target.closest('.writing-chart-img');
        if (zoomImg) {
          zoomImg.classList.toggle('is-zoomed');
          return;
        }
      });
    }
    const backWritingBtn = document.getElementById('btn-back-to-writing-list');
    if (backWritingBtn) {
      backWritingBtn.addEventListener('click', () => {
        state.selectedWritingId = null;
        renderWritingScreen();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
    const switchWritingBtn = document.getElementById('btn-writing-switch-task');
    if (switchWritingBtn) {
      switchWritingBtn.addEventListener('click', () => {
        const nextId = switchWritingBtn.dataset.switchWriting;
        if (nextId && state.writingById.has(nextId)) {
          state.selectedWritingId = nextId;
          renderWritingScreen();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    }
    const writingSubTabs = document.getElementById('writing-sub-tabs');
    if (writingSubTabs) {
      writingSubTabs.addEventListener('click', (e) => {
        const tab = e.target.closest('.sub-tab');
        if (!tab) return;
        state.writingSubTab = tab.dataset.wtab;
        const item = state.writingById.get(state.selectedWritingId);
        if (item) renderWritingDetail(item);
      });
    }

    // Screen: Speaking event bindings
    const speakingPartSeg = document.getElementById('speaking-filter-part');
    if (speakingPartSeg) {
      speakingPartSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        state.speakingPartFilter = btn.dataset.value;
        speakingPartSeg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderSpeakingList();
      });
    }
    const speakingBookSel = document.getElementById('speaking-filter-book');
    if (speakingBookSel) {
      speakingBookSel.addEventListener('change', (e) => {
        state.speakingBookFilter = e.target.value;
        renderSpeakingList();
      });
    }
    const speakingSearchEl = document.getElementById('speaking-quick-search');
    if (speakingSearchEl) {
      const debouncedSpeakingSearch = debounce(renderSpeakingList, 120);
      speakingSearchEl.addEventListener('input', (e) => {
        state.speakingSearch = e.target.value;
        debouncedSpeakingSearch();
      });
    }
    const speakingScreenEl = document.getElementById('screen-speaking');
    if (speakingScreenEl) {
      speakingScreenEl.addEventListener('click', (e) => {
        const card = e.target.closest('[data-open-speaking]');
        if (card) {
          openSpeakingPart(card.dataset.openSpeaking);
          return;
        }
        const timerBtn = e.target.closest('[data-stimer]');
        if (timerBtn) {
          const secs = Number(timerBtn.dataset.stimer);
          if (secs > 0) startSpeakingTimer(secs);
          else stopSpeakingTimer();
          return;
        }
      });
    }
    document.getElementById('btn-back-to-speaking-list')?.addEventListener('click', () => {
      stopSpeakingTimer();
      state.selectedSpeakingId = null;
      renderSpeakingScreen();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('speaking-part-switcher')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn || btn.disabled) return;
      const targetId = btn.dataset.targetSpeaking;
      if (targetId) openSpeakingPart(targetId);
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
        const val = target.value;
        if (!val) return;
        if (val.startsWith('writing:')) {
          openWritingTask(val.slice('writing:'.length));
        } else if (val.startsWith('speaking:')) {
          openSpeakingPart(val.slice('speaking:'.length));
        } else {
          jumpToPassage(val, state.passageSubTab);
        }
      }
    });

    document.getElementById('passage-part-switcher')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn || btn.disabled) return;
      const targetId = btn.dataset.targetPassage;
      if (targetId && targetId !== state.selectedPassageId) {
        jumpToPassage(targetId, state.passageSubTab || 'vocab');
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

    const transcriptToggleBtn = document.getElementById('btn-toggle-transcript-text');
    if (transcriptToggleBtn) {
      transcriptToggleBtn.addEventListener('click', () => {
        state.hideTranscriptText = !state.hideTranscriptText;
        const p = state.passagesById.get(state.selectedPassageId);
        if (p) renderPassageReader(p);
      });
    }

    const guidedModeBtn = document.getElementById('btn-toggle-guided-mode');
    if (guidedModeBtn) {
      guidedModeBtn.addEventListener('click', () => {
        state.guidedMode = !state.guidedMode;
        if (state.guidedMode) {
          state.hideTranscriptText = false;
        }
        const p = state.passagesById.get(state.selectedPassageId);
        if (p) renderPassageReader(p);
        const rb = document.getElementById('passage-reader-body');
        if (rb) {
          rb.classList.toggle(
            'is-vocab-subtle',
            state.passageSubTab === 'questions' || state.guidedMode || state.studyMode
          );
        }
      });
    }

    // Clicking a green Guided Mode badge (e.g. [3]) jumps to that question in Questions or Paraphrases tab
    document.addEventListener('click', (e) => {
      const badge = e.target.closest('.guided-q-badge[data-guided-q]');
      if (!badge) return;
      e.stopPropagation();
      const qKey = badge.dataset.guidedQ;
      if (!qKey) return;
      if (state.passageSubTab !== 'questions') {
        state.passageSubTab = 'questions';
        renderPassageDetail();
      }
      const target =
        document.querySelector(`#passage-tab-content [data-q="${CSS.escape(qKey)}"]`) ||
        document.querySelector(`#passage-tab-content [data-ji-reveal="${CSS.escape(qKey)}"]`) ||
        document.querySelector(`#passage-tab-content [data-para-q="${CSS.escape(qKey)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('ji-guided-pulse');
        setTimeout(() => target.classList.remove('ji-guided-pulse'), 1400);
        if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
          try { target.focus({ preventScroll: true }); } catch (_) {}
        }
      }
    });

    const markModeBtn = document.getElementById('btn-toggle-mark-mode');
    if (markModeBtn) {
      markModeBtn.addEventListener('click', () => {
        state.sentenceMarkMode = !state.sentenceMarkMode;
        markModeBtn.classList.toggle('is-mark-active', state.sentenceMarkMode);
        const mSpan = markModeBtn.querySelector('span');
        if (mSpan) mSpan.textContent = state.sentenceMarkMode ? 'Đang đánh dấu' : 'Đánh dấu';
        else markModeBtn.textContent = state.sentenceMarkMode ? 'Đang đánh dấu' : 'Đánh dấu';
        const rb = document.getElementById('passage-reader-body');
        if (rb) rb.classList.toggle('is-mark-mode', state.sentenceMarkMode);
        if (state.sentenceMarkMode) {
          showToast('Đã bật chế độ đánh dấu: bấm vào bất kỳ câu nào để lưu vào "Câu cần ôn".');
        }
      });
    }

    const markCurrentAudioBtn = document.getElementById('audio-btn-mark-current');
    if (markCurrentAudioBtn) {
      markCurrentAudioBtn.addEventListener('click', () => {
        bookmarkCurrentListeningSentence();
      });
    }

    const playMarkedAudioBtn = document.getElementById('audio-btn-play-marked');
    if (playMarkedAudioBtn) {
      playMarkedAudioBtn.addEventListener('click', () => {
        const p = state.passagesById.get(state.selectedPassageId);
        if (!p) return;
        const marked = getMarkedSyncIndices(p.id);
        if (marked.length === 0) return;
        state.playMarkedOnly = !state.playMarkedOnly;
        syncMarkedAudioButton(p.id);
        if (state.playMarkedOnly) {
          playSyncedSentence(marked[0], true);
          showToast(`Đang phát lặp ${marked.length} câu đã đánh dấu trong bài.`);
        }
      });
    }

    // Scoped Reading Passage Search (Ctrl+F) event bindings
    const readerSearchInput = document.getElementById('reader-search-input');
    const readerSearchPrev = document.getElementById('reader-search-prev');
    const readerSearchNext = document.getElementById('reader-search-next');
    const readerSearchClear = document.getElementById('reader-search-clear');

    if (readerSearchInput) {
      readerSearchInput.addEventListener('input', (e) => {
        applyReaderSearch(e.target.value, { scroll: true });
      });

      readerSearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (state.readerSearch.marks.length > 0) {
            stepReaderSearch(e.shiftKey ? -1 : 1);
          } else if (readerSearchInput.value.trim()) {
            applyReaderSearch(readerSearchInput.value, { scroll: true });
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          resetReaderSearch(true);
          readerSearchInput.blur();
        }
      });
    }

    if (readerSearchPrev) {
      readerSearchPrev.addEventListener('click', () => stepReaderSearch(-1));
    }
    if (readerSearchNext) {
      readerSearchNext.addEventListener('click', () => stepReaderSearch(1));
    }
    const readerSearchBar = document.getElementById('reader-search-bar');
    const readerSearchToggleBtn = document.getElementById('btn-toggle-reader-search');
    const setReaderSearchOpen = (open) => {
      if (!readerSearchBar) return;
      readerSearchBar.classList.toggle('hidden', !open);
      if (readerSearchToggleBtn) {
        readerSearchToggleBtn.classList.toggle('is-active', open);
      }
      if (open && readerSearchInput) {
        readerSearchInput.focus();
        readerSearchInput.select();
      } else if (!open) {
        resetReaderSearch(true);
      }
    };
    if (readerSearchToggleBtn) {
      readerSearchToggleBtn.addEventListener('click', () => {
        const isHidden = !readerSearchBar || readerSearchBar.classList.contains('hidden');
        setReaderSearchOpen(isHidden);
      });
    }
    if (readerSearchInput) {
      readerSearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          setReaderSearchOpen(false);
        }
      });
    }
    if (readerSearchClear) {
      readerSearchClear.addEventListener('click', () => {
        if (readerSearchInput && readerSearchInput.value) {
          resetReaderSearch(true);
          readerSearchInput.focus();
        } else {
          setReaderSearchOpen(false);
        }
      });
    }

    // Intercept Ctrl+F / Cmd+F when viewing a passage -> open, focus & select scoped passage search input
    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (String(e.key || '').toLowerCase() !== 'f') return;
      const passageView = document.getElementById('cam-passage-detail-view');
      if (state.activeScreen !== 'cambridge' || !passageView || passageView.classList.contains('hidden')) {
        return;
      }
      const p = state.passagesById.get(state.selectedPassageId);
      if (!p || !Array.isArray(p.passage_text) || p.passage_text.length === 0) return;

      e.preventDefault();
      if (!state.showReaderPane || state.hideTranscriptText) {
        state.showReaderPane = true;
        state.hideTranscriptText = false;
        renderPassageReader(p);
      }
      setReaderSearchOpen(true);
    });

    // IELTS Computer-Delivered Text Highlighter + Note + Inline AI (Reading Passage + Questions)
    const hlToolbar = document.getElementById('ielts-hl-toolbar');
    const notePopover = document.getElementById('ielts-note-popover');
    const aiInlinePopover = document.getElementById('ai-inline-popover');
    if (hlToolbar) {
      let pendingRange = null;
      let activeHlGroupId = '';
      let noteGroupId = '';
      let hlSeq = 0;
      const hlNotesByGroup = new Map();
      const INLINE_AI_CACHE_KEY = 'ielts_kb_inline_ai_v1';
      const inlineAiCache = new Map();
      try {
        const savedInline = JSON.parse(localStorage.getItem(INLINE_AI_CACHE_KEY) || '{}');
        if (savedInline && typeof savedInline === 'object') {
          for (const [k, v] of Object.entries(savedInline)) {
            if (typeof v === 'string' && v) inlineAiCache.set(k, v);
          }
        }
      } catch (_) {}
      const persistInlineAiCache = () => {
        try {
          while (inlineAiCache.size > 150) {
            const oldest = inlineAiCache.keys().next().value;
            if (oldest !== undefined) inlineAiCache.delete(oldest);
            else break;
          }
          localStorage.setItem(INLINE_AI_CACHE_KEY, JSON.stringify(Object.fromEntries(inlineAiCache)));
        } catch (_) {}
      };
      let inlineAiAbortCtrl = null;
      let inlineAiLastSelection = '';
      let inlineAiLastResult = '';

      const removeOneBtn = document.getElementById('hl-remove-one-btn');
      const clearAllBtn = document.getElementById('hl-clear-all-btn');
      const removeSep = document.getElementById('hl-remove-sep');
      const inpQuote = document.getElementById('inp-quote');
      const inpTextarea = document.getElementById('inp-textarea');
      const inpDeleteBtn = document.getElementById('inp-delete-btn');
      const aipQuote = document.getElementById('aip-quote');
      const aipBody = document.getElementById('aip-body');
      const aipCopyBtn = document.getElementById('aip-copy-btn');
      const aipCloseBtn = document.getElementById('aip-close-btn');
      const aipAskMoreBtn = document.getElementById('aip-ask-more-btn');

      const hideHlToolbar = () => {
        hlToolbar.classList.add('hidden');
        pendingRange = null;
        activeHlGroupId = '';
      };

      const hideNotePopover = () => {
        if (notePopover) notePopover.classList.add('hidden');
        noteGroupId = '';
      };

      const hideAiInlinePopover = () => {
        if (inlineAiAbortCtrl) {
          try { inlineAiAbortCtrl.abort(); } catch (_) {}
          inlineAiAbortCtrl = null;
        }
        if (aiInlinePopover) aiInlinePopover.classList.add('hidden');
      };

      const positionFloatingBox = (el, rect, preferAbove = true) => {
        el.classList.remove('hidden');
        const tr = el.getBoundingClientRect();
        let left = rect.left + rect.width / 2 - tr.width / 2;
        left = Math.max(10, Math.min(window.innerWidth - tr.width - 10, left));
        let top = preferAbove ? rect.top - tr.height - 8 : rect.bottom + 8;
        if (top < 10) top = rect.bottom + 8;
        if (top + tr.height > window.innerHeight - 10) {
          top = Math.max(10, window.innerHeight - tr.height - 10);
        }
        el.style.left = `${Math.round(left)}px`;
        el.style.top = `${Math.round(top)}px`;
      };

      const positionHlToolbar = (rect) => positionFloatingBox(hlToolbar, rect, true);

      const syncGroupNoteUI = (groupId) => {
        const marks = Array.from(
          document.querySelectorAll(`#passage-workspace mark.user-hl[data-hl-group="${CSS.escape(groupId)}"]`)
        );
        document
          .querySelectorAll(`#passage-workspace .user-hl-note-dot[data-hl-group="${CSS.escape(groupId)}"]`)
          .forEach((d) => d.remove());
        const noteText = (hlNotesByGroup.get(groupId) || '').trim();
        marks.forEach((m) => {
          m.classList.toggle('has-note', Boolean(noteText));
          if (noteText) m.title = `📝 Note: ${noteText}`;
          else m.removeAttribute('title');
        });
        if (noteText && marks.length > 0) {
          const lastMark = marks[marks.length - 1];
          const dot = document.createElement('span');
          dot.className = 'user-hl-note-dot';
          dot.dataset.hlGroup = groupId;
          dot.title = `📝 Note: ${noteText} (bấm để xem/sửa)`;
          dot.textContent = '📝';
          lastMark.insertAdjacentElement('afterend', dot);
        }
      };

      const openNotePopoverForGroup = (groupId) => {
        if (!notePopover || !groupId) return;
        const marks = Array.from(
          document.querySelectorAll(`#passage-workspace mark.user-hl[data-hl-group="${CSS.escape(groupId)}"]`)
        );
        if (marks.length === 0) return;
        noteGroupId = groupId;
        const quoteText = marks.map((m) => m.textContent).join(' ').replace(/\s+/g, ' ').trim();
        const existing = hlNotesByGroup.get(groupId) || '';
        if (inpQuote) inpQuote.textContent = `"${quoteText.slice(0, 140)}${quoteText.length > 140 ? '…' : ''}"`;
        if (inpTextarea) inpTextarea.value = existing;
        if (inpDeleteBtn) inpDeleteBtn.classList.toggle('hidden', !existing);
        hideHlToolbar();
        positionFloatingBox(notePopover, marks[marks.length - 1].getBoundingClientRect(), false);
        if (inpTextarea) inpTextarea.focus();
      };

      const unwrapHighlightMarks = (marks) => {
        const parents = new Set();
        const groupIds = new Set();
        marks.forEach((m) => {
          if (m.dataset.hlGroup) groupIds.add(m.dataset.hlGroup);
          const p = m.parentNode;
          if (!p) return;
          while (m.firstChild) p.insertBefore(m.firstChild, m);
          p.removeChild(m);
          parents.add(p);
        });
        groupIds.forEach((gid) => {
          hlNotesByGroup.delete(gid);
          document
            .querySelectorAll(`#passage-workspace .user-hl-note-dot[data-hl-group="${CSS.escape(gid)}"]`)
            .forEach((d) => d.remove());
        });
        parents.forEach((p) => {
          try { p.normalize(); } catch (_) {}
        });
      };

      const applyRangeHighlight = (range, color) => {
        if (!range || range.collapsed) return '';
        const ancestor =
          range.commonAncestorContainer.nodeType === 1
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        if (!ancestor) return '';

        const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
            const pTag = node.parentElement ? node.parentElement.tagName : '';
            if (pTag === 'SCRIPT' || pTag === 'STYLE' || pTag === 'INPUT' || pTag === 'TEXTAREA' || pTag === 'SELECT' || pTag === 'BUTTON') {
              return NodeFilter.FILTER_REJECT;
            }
            try {
              return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            } catch (_) {
              return NodeFilter.FILTER_REJECT;
            }
          },
        });

        const nodes = [];
        let cur;
        while ((cur = walker.nextNode())) nodes.push(cur);
        if (nodes.length === 0) return '';

        const groupId = `hl_${Date.now()}_${++hlSeq}`;
        for (const textNode of nodes) {
          let start = 0;
          let end = textNode.nodeValue.length;
          if (textNode === range.startContainer) start = range.startOffset;
          if (textNode === range.endContainer) end = range.endOffset;
          if (end <= start) continue;

          const text = textNode.nodeValue;
          const frag = document.createDocumentFragment();
          if (start > 0) frag.appendChild(document.createTextNode(text.slice(0, start)));
          const mark = document.createElement('mark');
          mark.className = `user-hl user-hl-${color}`;
          mark.dataset.hlGroup = groupId;
          mark.textContent = text.slice(start, end);
          frag.appendChild(mark);
          if (end < text.length) frag.appendChild(document.createTextNode(text.slice(end)));

          if (textNode.parentNode) {
            textNode.parentNode.replaceChild(frag, textNode);
          }
        }
        try { window.getSelection()?.removeAllRanges(); } catch (_) {}
        return groupId;
      };

      const openInlineAiAnalysis = async (selectedText, anchorRect) => {
        if (!aiInlinePopover || !aipBody) return;
        const cleanText = String(selectedText || '').replace(/\s+/g, ' ').trim();
        if (!cleanText) return;

        if (inlineAiAbortCtrl) {
          try { inlineAiAbortCtrl.abort(); } catch (_) {}
          inlineAiAbortCtrl = null;
        }
        hideNotePopover();
        hideHlToolbar();

        inlineAiLastSelection = cleanText;
        inlineAiLastResult = '';
        if (aipQuote) {
          aipQuote.textContent = `"${cleanText.slice(0, 180)}${cleanText.length > 180 ? '…' : ''}"`;
        }
        if (aipCopyBtn) aipCopyBtn.classList.add('hidden');

        const p = state.selectedPassageId ? state.passagesById.get(state.selectedPassageId) : null;
        const cacheKey = `${p ? p.id : 'global'}|${cleanText.slice(0, 220)}`;
        const cached = inlineAiCache.get(cacheKey);
        if (cached) {
          inlineAiLastResult = cached;
          aipBody.innerHTML = renderAiMarkdown(cached);
          if (aipCopyBtn) aipCopyBtn.classList.remove('hidden');
          positionFloatingBox(aiInlinePopover, anchorRect, false);
          return;
        }

        aipBody.innerHTML = `
          <div class="aip-loading">
            <span class="ai-typing-dots"><span></span><span></span><span></span></span>
            <span>Đang dịch mượt &amp; tách cấu trúc câu...</span>
          </div>
        `;
        positionFloatingBox(aiInlinePopover, anchorRect, false);

        const ctrl = new AbortController();
        inlineAiAbortCtrl = ctrl;

        const wordCount = cleanText.split(/\s+/).filter(Boolean).length;
        const passageCtx = p
          ? `Bài: Cam ${p.book} T${p.test} ${p.part} — ${p.title}`
          : 'IELTS Cambridge';
        const sysPrompt =
          'Gia sư IELTS tiếng Việt siêu ngắn gọn. Trả lời thẳng vào ý chính, dùng mũi tên →, không chào hỏi.';
        const userPrompt =
          wordCount <= 6
            ? `${passageCtx}\nCụm từ: "${cleanText}"\nTrả lời tối đa 3 dòng:\n- **Nghĩa trong ngữ cảnh:** ...\n- **Ngữ pháp / Cách dùng:** ...`
            : `${passageCtx}\nĐoạn: "${cleanText.slice(0, 700)}"\nPhân tích thật gọn (tối đa 6 dòng):\n- **Dịch mượt:** ...\n- **Cấu trúc (S / V / Bổ ngữ):** ...\n- **Từ khóa hay:** tối đa 2 cụm + nghĩa Việt.`;

        try {
          let repositionedOnce = false;
          const result = await callGeminiQuickText(sysPrompt, userPrompt, {
            preferFast: true,
            temperature: 0.2,
            maxOutputTokens: wordCount <= 6 ? 220 : 420,
            signal: ctrl.signal,
            onChunk: (partial) => {
              if (inlineAiAbortCtrl !== ctrl) return;
              aipBody.innerHTML = renderAiMarkdown(partial);
              if (!repositionedOnce) {
                repositionedOnce = true;
                positionFloatingBox(aiInlinePopover, anchorRect, false);
              }
            },
          });
          if (inlineAiAbortCtrl !== ctrl) return;
          inlineAiAbortCtrl = null;
          inlineAiLastResult = result;
          inlineAiCache.set(cacheKey, result);
          persistInlineAiCache();
          aipBody.innerHTML = renderAiMarkdown(result);
          if (aipCopyBtn) aipCopyBtn.classList.remove('hidden');
          positionFloatingBox(aiInlinePopover, anchorRect, false);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (inlineAiAbortCtrl === ctrl) inlineAiAbortCtrl = null;
          aipBody.innerHTML = `<div class="aip-error">${escapeHtml(err?.message || 'Không thể phân tích lúc này.')}</div>`;
          positionFloatingBox(aiInlinePopover, anchorRect, false);
        }
      };

      const checkSelectionForHighlight = (e) => {
        if (
          hlToolbar.contains(e.target) ||
          (notePopover && notePopover.contains(e.target)) ||
          (aiInlinePopover && aiInlinePopover.contains(e.target))
        ) return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;

        setTimeout(() => {
          const sel = window.getSelection();
          if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
          const text = sel.toString().trim();
          if (text.length < 1) return;

          const range = sel.getRangeAt(0);
          const anchorEl =
            range.commonAncestorContainer.nodeType === 1
              ? range.commonAncestorContainer
              : range.commonAncestorContainer.parentElement;
          const inScope =
            anchorEl &&
            (anchorEl.closest('#passage-reader-body') || anchorEl.closest('#passage-tab-content'));
          if (!inScope) return;

          const rect = range.getBoundingClientRect();
          if (!rect || (rect.width === 0 && rect.height === 0)) return;

          pendingRange = range.cloneRange();
          activeHlGroupId = '';
          hideNotePopover();
          const hasAnyMarks = document.querySelectorAll('#passage-workspace mark.user-hl').length > 0;
          if (removeOneBtn) removeOneBtn.classList.remove('hidden');
          if (clearAllBtn) clearAllBtn.classList.toggle('hidden', !hasAnyMarks);
          if (removeSep) removeSep.classList.remove('hidden');
          positionHlToolbar(rect);
        }, 15);
      };

      document.addEventListener('mouseup', checkSelectionForHighlight);
      document.addEventListener('touchend', checkSelectionForHighlight);

      // Click on 📝 note dot opens note directly; click on highlight opens toolbar
      document.addEventListener('click', (e) => {
        const noteDot = e.target.closest('#passage-workspace .user-hl-note-dot[data-hl-group]');
        if (noteDot) {
          e.stopPropagation();
          openNotePopoverForGroup(noteDot.dataset.hlGroup);
          return;
        }
        const hlMark = e.target.closest('#passage-workspace mark.user-hl[data-hl-group]');
        if (!hlMark) return;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (state.sentenceMarkMode || e.altKey) return;

        e.stopPropagation();
        pendingRange = null;
        activeHlGroupId = hlMark.dataset.hlGroup;
        if (removeOneBtn) removeOneBtn.classList.remove('hidden');
        if (clearAllBtn) clearAllBtn.classList.remove('hidden');
        if (removeSep) removeSep.classList.remove('hidden');
        positionHlToolbar(hlMark.getBoundingClientRect());
      });

      hlToolbar.addEventListener('mousedown', (e) => e.preventDefault());

      hlToolbar.addEventListener('click', (e) => {
        if (e.target.closest('#hl-ai-analyze-btn')) {
          let selText = '';
          let rect = null;
          if (activeHlGroupId) {
            const marks = Array.from(
              document.querySelectorAll(`#passage-workspace mark.user-hl[data-hl-group="${CSS.escape(activeHlGroupId)}"]`)
            );
            if (marks.length > 0) {
              selText = marks.map((m) => m.textContent).join(' ');
              rect = marks[marks.length - 1].getBoundingClientRect();
            }
          } else if (pendingRange) {
            selText = pendingRange.toString();
            rect = pendingRange.getBoundingClientRect();
          }
          if (selText.trim() && rect) {
            openInlineAiAnalysis(selText, rect);
          }
          return;
        }

        if (e.target.closest('#hl-note-btn')) {
          let gid = activeHlGroupId;
          if (!gid && pendingRange) {
            gid = applyRangeHighlight(pendingRange, 'yellow');
          }
          if (gid) openNotePopoverForGroup(gid);
          return;
        }

        const swatch = e.target.closest('[data-hl-color]');
        if (swatch) {
          const color = swatch.dataset.hlColor || 'yellow';
          if (activeHlGroupId) {
            document
              .querySelectorAll(`#passage-workspace mark.user-hl[data-hl-group="${CSS.escape(activeHlGroupId)}"]`)
              .forEach((m) => {
                const hadNote = m.classList.contains('has-note');
                m.className = `user-hl user-hl-${color}${hadNote ? ' has-note' : ''}`;
              });
          } else if (pendingRange) {
            applyRangeHighlight(pendingRange, color);
          }
          hideHlToolbar();
          return;
        }

        if (e.target.closest('#hl-remove-one-btn')) {
          if (activeHlGroupId) {
            const marks = Array.from(
              document.querySelectorAll(
                `#passage-workspace mark.user-hl[data-hl-group="${CSS.escape(activeHlGroupId)}"]`
              )
            );
            unwrapHighlightMarks(marks);
          } else if (pendingRange) {
            const marks = Array.from(document.querySelectorAll('#passage-workspace mark.user-hl')).filter((m) => {
              try { return pendingRange.intersectsNode(m); } catch (_) { return false; }
            });
            if (marks.length > 0) unwrapHighlightMarks(marks);
            try { window.getSelection()?.removeAllRanges(); } catch (_) {}
          }
          hideHlToolbar();
          return;
        }

        if (e.target.closest('#hl-clear-all-btn')) {
          const allMarks = Array.from(document.querySelectorAll('#passage-workspace mark.user-hl'));
          if (allMarks.length > 0 && window.confirm('Bạn có chắc chắn muốn xóa toàn bộ bút tô sáng & ghi chú trên trang này không?')) {
            unwrapHighlightMarks(allMarks);
          }
          hideHlToolbar();
        }
      });

      if (notePopover) {
        const saveCurrentNote = () => {
          if (!noteGroupId || !inpTextarea) return;
          const val = inpTextarea.value.trim();
          if (val) hlNotesByGroup.set(noteGroupId, val);
          else hlNotesByGroup.delete(noteGroupId);
          syncGroupNoteUI(noteGroupId);
          hideNotePopover();
          if (val) showToast('📝 Đã lưu ghi chú!');
        };

        document.getElementById('inp-save-btn')?.addEventListener('click', saveCurrentNote);
        document.getElementById('inp-close-btn')?.addEventListener('click', hideNotePopover);
        inpDeleteBtn?.addEventListener('click', () => {
          if (!noteGroupId) return;
          if (!window.confirm('Bạn có chắc chắn muốn xóa ghi chú (Note) này không?')) return;
          hlNotesByGroup.delete(noteGroupId);
          syncGroupNoteUI(noteGroupId);
          hideNotePopover();
          showToast('Đã xóa ghi chú.');
        });
        inpTextarea?.addEventListener('keydown', (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            saveCurrentNote();
          }
        });
      }

      if (aiInlinePopover) {
        aipCloseBtn?.addEventListener('click', hideAiInlinePopover);
        aipCopyBtn?.addEventListener('click', () => {
          if (!inlineAiLastResult) return;
          navigator.clipboard?.writeText(inlineAiLastResult).then(() => {
            showToast('✓ Đã sao chép bản dịch & phân tích.');
          }).catch(() => {});
        });
        aipAskMoreBtn?.addEventListener('click', () => {
          const text = inlineAiLastSelection;
          hideAiInlinePopover();
          if (text) aiState.selectedText = text;
          if (typeof aiState.openDrawer === 'function') {
            aiState.openDrawer(false);
          } else {
            document.getElementById('btn-ai-tutor')?.click();
          }
        });
      }

      document.addEventListener('mousedown', (e) => {
        if (!hlToolbar.classList.contains('hidden') && !hlToolbar.contains(e.target) && !e.target.closest('mark.user-hl')) {
          hideHlToolbar();
        }
        if (
          notePopover &&
          !notePopover.classList.contains('hidden') &&
          !notePopover.contains(e.target) &&
          !e.target.closest('.user-hl-note-dot') &&
          !e.target.closest('#hl-note-btn')
        ) {
          hideNotePopover();
        }
        if (
          aiInlinePopover &&
          !aiInlinePopover.classList.contains('hidden') &&
          !aiInlinePopover.contains(e.target) &&
          !e.target.closest('#hl-ai-analyze-btn')
        ) {
          hideAiInlinePopover();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (!hlToolbar.classList.contains('hidden')) hideHlToolbar();
          if (notePopover && !notePopover.classList.contains('hidden')) hideNotePopover();
          if (aiInlinePopover && !aiInlinePopover.classList.contains('hidden')) hideAiInlinePopover();
        }
      });
    }

    // Floating Return-to-Passage Portal events (supports Reading, Listening, Writing & Speaking)
    document.getElementById('btn-return-passage')?.addEventListener('click', () => {
      if (!state.lastActivePassageId) return;
      if (state.lastActiveKind === 'writing') {
        openWritingTask(state.lastActivePassageId, state.lastActivePassageTab || 'sample');
      } else if (state.lastActiveKind === 'speaking') {
        openSpeakingPart(state.lastActivePassageId);
      } else {
        jumpToPassage(state.lastActivePassageId, state.lastActivePassageTab || state.passageSubTab || 'vocab');
      }
    });
    document.getElementById('btn-dismiss-portal')?.addEventListener('click', () => {
      state.portalDismissed = true;
      stopListeningAudio();
      syncReturnPassagePortal();
    });

    async function ensurePortalAudioReady() {
      const pid = state.lastActivePassageId;
      if (!pid) return null;
      const p = await ensurePassageLoaded(pid);
      if (!p || !p.audio) return null;
      if (state.audio.passageId !== p.id) {
        syncListeningAudioBar(p);
      }
      return document.getElementById('listening-audio-el');
    }

    document.getElementById('portal-audio-play')?.addEventListener('click', async () => {
      const audioEl = await ensurePortalAudioReady();
      if (!audioEl) return;
      if (audioEl.paused) audioEl.play().catch(() => {});
      else audioEl.pause();
      syncPortalAudioUI();
    });

    document.getElementById('portal-audio-back')?.addEventListener('click', async () => {
      const audioEl = await ensurePortalAudioReady();
      if (!audioEl) return;
      audioEl.currentTime = Math.max(0, (audioEl.currentTime || 0) - 5);
      syncPortalAudioUI();
    });

    document.getElementById('portal-audio-fwd')?.addEventListener('click', async () => {
      const audioEl = await ensurePortalAudioReady();
      if (!audioEl) return;
      const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : (audioEl.currentTime || 0) + 5;
      audioEl.currentTime = Math.min(dur, (audioEl.currentTime || 0) + 5);
      syncPortalAudioUI();
    });

    const portalAudioEl = document.getElementById('listening-audio-el');
    if (portalAudioEl) {
      portalAudioEl.addEventListener('play', syncPortalAudioUI);
      portalAudioEl.addEventListener('pause', syncPortalAudioUI);
      portalAudioEl.addEventListener('timeupdate', syncPortalAudioUI);
      portalAudioEl.addEventListener('loadedmetadata', syncPortalAudioUI);
    }

    // Quick Vocab Popover events
    const qvpEl = document.getElementById('quick-vocab-popover');
    if (qvpEl) {
      document.getElementById('qvp-close-btn')?.addEventListener('click', closeQuickVocabPopover);
      document.getElementById('qvp-speak-btn')?.addEventListener('click', () => {
        if (state.qvp.word) speakText(state.qvp.word);
      });
      document.getElementById('qvp-flag-btn')?.addEventListener('click', () => {
        if (!state.qvp.key) return;
        const changed = toggleFlagged(state.qvp.type, state.qvp.key);
        if (changed === false) return;
        syncQuickVocabPopoverFlagBtn();
        const flagged = isEntryFlagged(state.qvp.type, state.qvp.key);
        showToast(
          flagged
            ? `★ Đã lưu "${state.qvp.word}" vào mục Từ vựng cần ôn (SRS)!`
            : `Đã bỏ "${state.qvp.word}" khỏi danh sách ôn tập.`
        );
      });
      document.getElementById('qvp-jump-btn')?.addEventListener('click', () => {
        const key = state.qvp.key;
        closeQuickVocabPopover();
        if (key) jumpToVocabCard(key);
      });
      document.addEventListener('click', (e) => {
        if (!qvpEl.classList.contains('hidden') && !qvpEl.contains(e.target) && !e.target.closest('[data-jump-vocab]')) {
          closeQuickVocabPopover();
        }
      });
    }

    // Screen 4 Sub-tabs (SRS Vocab vs Saved Sentences)
    const reviewSubTabs = document.getElementById('review-sub-tabs');
    if (reviewSubTabs) {
      reviewSubTabs.addEventListener('click', (e) => {
        const tab = e.target.closest('[data-review-tab]');
        if (!tab) return;
        state.reviewSubTab = tab.dataset.reviewTab;
        if (state.reviewSubTab === 'vocab_srs') state.srs.queueDirty = true;
        renderBookmarksScreen();
      });
    }

    const srsModeSeg = document.getElementById('srs-mode-seg');
    if (srsModeSeg) {
      srsModeSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        srsModeSeg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        state.srs.mode = btn.dataset.value || 'flashcard';
        state.srs.revealed = false;
        state.srs.typedVal = '';
        state.srs.checkResult = null;
        renderSrsVocabPanel();
      });
    }

    const srsScopeSel = document.getElementById('srs-scope-select');
    if (srsScopeSel) {
      srsScopeSel.addEventListener('change', (e) => {
        state.srs.scope = e.target.value;
        state.srs.queueDirty = true;
        renderSrsVocabPanel();
      });
    }
    document.getElementById('srs-filter-book')?.addEventListener('change', (e) => {
      state.srs.bookFilter = e.target.value;
      state.srs.queueDirty = true;
      renderSrsVocabPanel();
    });
    document.getElementById('srs-filter-test')?.addEventListener('change', (e) => {
      state.srs.testFilter = e.target.value;
      state.srs.queueDirty = true;
      renderSrsVocabPanel();
    });
    document.getElementById('srs-filter-part')?.addEventListener('change', (e) => {
      state.srs.partFilter = e.target.value;
      state.srs.queueDirty = true;
      renderSrsVocabPanel();
    });

    const stepSrsCard = (delta) => {
      const total = state.srs.queue.length;
      if (total === 0) return;
      const nextIdx = state.srs.idx + delta;
      if (nextIdx < 0 || nextIdx >= total) return;
      state.srs.idx = nextIdx;
      state.srs.revealed = false;
      state.srs.typedVal = '';
      state.srs.checkResult = null;
      renderSrsVocabPanel();
    };

    const srsStageEl = document.getElementById('srs-stage');
    if (srsStageEl) {
      srsStageEl.addEventListener('click', (e) => {
        const ctxSpeakBtn = e.target.closest('[data-srs-speak-ctx]');
        if (ctxSpeakBtn) {
          speakText(ctxSpeakBtn.dataset.srsSpeakCtx || '');
          return;
        }
        const speakBtn = e.target.closest('[data-srs-speak]');
        if (speakBtn) {
          const item = state.srs.queue[state.srs.idx];
          if (item) speakText(item.entry.word || item.entry.phrase || '');
          return;
        }
        const rateBtn = e.target.closest('[data-srs-rate]');
        if (rateBtn) {
          rateCurrentSrsCard(rateBtn.dataset.srsRate);
          return;
        }
        const actBtn = e.target.closest('[data-srs-action]');
        if (!actBtn) return;
        const act = actBtn.dataset.srsAction;
        if (act === 'reveal') {
          state.srs.revealed = true;
          renderSrsVocabPanel();
        } else if (act === 'prev') {
          stepSrsCard(-1);
        } else if (act === 'next') {
          stepSrsCard(1);
        } else if (act === 'check-type') {
          checkSrsTypedAnswer();
        } else if (act === 'switch-all') {
          state.srs.scope = 'all_flagged';
          if (srsScopeSel) srsScopeSel.value = 'all_flagged';
          state.srs.queueDirty = true;
          renderSrsVocabPanel();
        }
      });

      srsStageEl.addEventListener('input', (e) => {
        const noteInp = e.target.closest('[data-srs-note]');
        if (!noteInp) return;
        const fullKey = noteInp.dataset.srsNote;
        if (!state.progress.vocabNotes) state.progress.vocabNotes = {};
        const val = noteInp.value;
        if (val.trim()) state.progress.vocabNotes[fullKey] = val;
        else delete state.progress.vocabNotes[fullKey];
        saveProgress();
      });

      srsStageEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target && e.target.id === 'srs-type-input' && !state.srs.revealed) {
          e.preventDefault();
          checkSrsTypedAnswer();
        }
      });

      // Touch horizontal swipe left/right on SRS Flashcard (Mobile)
      let srsTouchX = 0;
      let srsTouchY = 0;
      srsStageEl.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        srsTouchX = e.touches[0].clientX;
        srsTouchY = e.touches[0].clientY;
      }, { passive: true });
      srsStageEl.addEventListener('touchend', (e) => {
        if (!e.changedTouches || e.changedTouches.length !== 1) return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
        const dx = e.changedTouches[0].clientX - srsTouchX;
        const dy = e.changedTouches[0].clientY - srsTouchY;
        if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) stepSrsCard(1);
          else stepSrsCard(-1);
        }
      }, { passive: true });
    }

    // Feature #5: Personalized SRS Mini-Passage / Story Generator + Audio TTS
    const srsStoryBtn = document.getElementById('btn-srs-story');
    const srsStoryPanel = document.getElementById('srs-story-panel');
    if (srsStoryBtn && srsStoryPanel) {
      let srsStoryAbortCtrl = null;
      let srsStoryPlainText = '';
      let srsStoryShowTrans = false;

      const stopStorySpeech = () => {
        try { window.speechSynthesis?.cancel(); } catch (_) {}
      };

      const pickSrsStoryWords = (shuffle = false) => {
        let pool = Array.isArray(state.srs.queue) && state.srs.queue.length > 0
          ? state.srs.queue.slice()
          : getDueSrsEntries('all_flagged', false);
        if (shuffle && pool.length > 1) {
          for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
          }
        }
        const seen = new Set();
        const picked = [];
        for (const item of pool) {
          const term = String(item?.entry?.word || item?.entry?.phrase || '').trim();
          const low = term.toLowerCase();
          if (!term || seen.has(low)) continue;
          seen.add(low);
          picked.push({
            word: term,
            pos: item.entry.pos || '',
            cefr: item.entry.cefr || '',
            meaning_vi: item.entry.meaning_vi || '',
          });
          if (picked.length >= 12) break;
        }
        return picked;
      };

      const findMeaningForStoryWord = (surfaceText, targetWords) => {
        const clean = String(surfaceText || '').replace(/[^a-zA-Z\s'-]/g, '').trim().toLowerCase();
        if (!clean) return '';
        const list = Array.isArray(targetWords) ? targetWords : [];
        // 1. Exact match
        let hit = list.find((w) => String(w.word || '').trim().toLowerCase() === clean);
        if (hit && hit.meaning_vi) return hit.meaning_vi;
        // 2. Inflection / prefix match (e.g. warranted -> warrant, studied -> study)
        hit = list.find((w) => {
          const base = String(w.word || '').trim().toLowerCase();
          if (!base) return false;
          if (clean.startsWith(base) || base.startsWith(clean)) return true;
          const stem = base.length >= 4 ? base.slice(0, base.length - 1) : base;
          return stem.length >= 3 && clean.startsWith(stem);
        });
        if (hit && hit.meaning_vi) return hit.meaning_vi;
        // 3. Fallback to global Cambridge dictionary
        const dictHit = findVocabEntryByWord(clean);
        return dictHit && dictHit.meaning_vi ? dictHit.meaning_vi : '';
      };

      const renderStoryPassageHtml = (rawPassage, targetWords) => {
        const escaped = escapeHtml(String(rawPassage || '').trim());
        return escaped
          .replace(/\*\*([^*\n]+?)\*\*/g, (_, w) => {
            const plainW = String(w || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
            const vi = findMeaningForStoryWord(plainW, targetWords);
            if (vi) {
              return `<button type="button" class="srs-story-word" data-story-flip="1" data-en="${escapeHtml(plainW)}" data-vi="${escapeHtml(vi)}" title="Bấm để lật sang tiếng Việt">${w}</button>`;
            }
            return `<button type="button" class="srs-story-word" data-story-speak="${escapeHtml(plainW)}" title="Bấm để nghe phát âm">${w}</button>`;
          })
          .replace(/\n{2,}/g, '</p><p>')
          .replace(/\n/g, '<br>');
      };

      const generateSrsStory = async (shuffle = false) => {
        const words = pickSrsStoryWords(shuffle);
        if (words.length === 0) {
          showToast('Chưa có từ ★ Lưu ý nào trong bộ lọc hiện tại để tạo đoạn văn.');
          return;
        }
        if (srsStoryAbortCtrl) {
          try { srsStoryAbortCtrl.abort(); } catch (_) {}
        }
        stopStorySpeech();
        srsStoryShowTrans = false;
        srsStoryPlainText = '';

        const ctrl = new AbortController();
        srsStoryAbortCtrl = ctrl;

        srsStoryPanel.classList.remove('hidden');
        srsStoryPanel.innerHTML = `
          <div class="srs-story-head">
            <div class="srs-story-title-wrap">
              <span class="srs-story-kicker">ĐOẠN VĂN ÔN TẬP AI • ${words.length} TỪ SRS</span>
              <h3 class="srs-story-title">Đang ghép ${words.length} từ vựng thành đoạn văn dễ hiểu...</h3>
            </div>
            <button type="button" class="icon-close-btn" data-story-action="close" aria-label="Đóng">&times;</button>
          </div>
          <div class="aip-loading">
            <span class="ai-typing-dots"><span></span><span></span><span></span></span>
            <span>Gemini đang viết câu chuyện ngắn dùng từ vựng cơ bản để bạn dễ nhớ trọn bộ từ SRS...</span>
          </div>
        `;

        const wordListText = words
          .map((w, i) => `${i + 1}. ${w.word}${w.meaning_vi ? ` (${w.meaning_vi})` : ''}`)
          .join('\n');

        const sysPrompt =
          'Bạn là giáo viên tiếng Anh chuyên viết truyện ngắn siêu dễ hiểu trình độ cơ bản (A2–B1) giúp học viên nhớ từ vựng mới. ' +
          'Chỉ dùng từ vựng thông dụng hằng ngày, câu ngắn gọn rõ nghĩa, KHÔNG dùng thêm từ khó hay cấu trúc hàn lâm phức tạp ngoài danh sách từ mục tiêu. ' +
          'Tuân thủ đúng 3 nhãn TITLE:, PASSAGE:, TRANSLATION: và không thêm lời mở đầu/kết thúc.';
        const userPrompt =
          `Hãy viết 1 câu chuyện / đoạn văn tiếng Anh ngắn (khoảng 130–170 từ, 2 đoạn nhỏ) thật ĐƠN GIẢN, DỄ ĐỌC (từ vựng xung quanh chỉ ở mức cơ bản A2, câu ngắn rõ ý, ngữ cảnh đời thường dễ hình dung) để lồng ghép TẤT CẢ ${words.length} từ mục tiêu sau đây (có thể chia thì/số nhiều tự nhiên nếu cần). BẮT BUỘC in đậm mọi từ mục tiêu bằng cú pháp **từ**.\n\n` +
          `DANH SÁCH TỪ MỤC TIÊU:\n${wordListText}\n\n` +
          'Trả về đúng cấu trúc:\n' +
          'TITLE: <Tiêu đề ngắn dễ hiểu bằng tiếng Anh>\n' +
          'PASSAGE:\n<Đoạn văn tiếng Anh cơ bản dễ hiểu, có **in đậm** các từ mục tiêu>\n' +
          'TRANSLATION:\n<Bản dịch tiếng Việt tự nhiên, dễ hiểu>';

        try {
          const raw = await callGeminiQuickText(sysPrompt, userPrompt, {
            temperature: 0.6,
            maxOutputTokens: 1100,
            signal: ctrl.signal,
          });
          if (srsStoryAbortCtrl !== ctrl) return;
          srsStoryAbortCtrl = null;

          const titleMatch = raw.match(/TITLE:\s*(.+)/i);
          const passMatch = raw.match(/PASSAGE:\s*([\s\S]*?)(?=\n\s*TRANSLATION:|$)/i);
          const transMatch = raw.match(/TRANSLATION:\s*([\s\S]*)$/i);

          const title = titleMatch ? titleMatch[1].trim().replace(/^\*\*|\*\*$/g, '') : 'Personalized IELTS Mini-Passage';
          const passageRaw = passMatch ? passMatch[1].trim() : raw.trim();
          const transRaw = transMatch ? transMatch[1].trim() : '';

          srsStoryPlainText = passageRaw.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

          const chipsHtml = words
            .map(
              (w) => `
              <button type="button" class="srs-story-chip" data-story-speak="${escapeHtml(w.word)}" title="Bấm để nghe phát âm">
                <strong>${escapeHtml(w.word)}</strong>
                ${w.meaning_vi ? `<span>${escapeHtml(w.meaning_vi)}</span>` : ''}
              </button>
            `
            )
            .join('');

          srsStoryPanel.innerHTML = `
            <div class="srs-story-head">
              <div class="srs-story-title-wrap">
                <span class="srs-story-kicker">ĐOẠN VĂN ÔN TẬP AI • ${words.length} TỪ SRS</span>
                <h3 class="srs-story-title">${escapeHtml(title)}</h3>
              </div>
              <div class="srs-story-actions">
                <button type="button" class="btn btn-primary btn-sm" data-story-action="speak" title="Nghe đọc cả đoạn văn">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
                  <span>Nghe đọc</span>
                </button>
                <button type="button" class="btn btn-ghost btn-sm" data-story-action="stop" title="Dừng đọc">Dừng</button>
                <button type="button" class="btn btn-secondary btn-sm" data-story-action="regen" title="Tạo đoạn văn mới với ngữ cảnh khác">Đoạn mới</button>
                <button type="button" class="btn btn-ghost btn-sm" data-story-action="copy" title="Sao chép đoạn văn">Copy</button>
                <button type="button" class="icon-close-btn" data-story-action="close" aria-label="Đóng">&times;</button>
              </div>
            </div>
            <div class="srs-story-body">
              <p>${renderStoryPassageHtml(passageRaw, words)}</p>
            </div>
            ${
              transRaw
                ? `<div class="srs-story-trans-wrap">
                    <button type="button" class="text-btn srs-story-trans-toggle" data-story-action="toggle-trans">Xem bản dịch tiếng Việt</button>
                    <div id="srs-story-trans-box" class="srs-story-trans-box hidden">${renderAiMarkdown(transRaw)}</div>
                  </div>`
                : ''
            }
            <div class="srs-story-chips">${chipsHtml}</div>
          `;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (srsStoryAbortCtrl === ctrl) srsStoryAbortCtrl = null;
          srsStoryPanel.innerHTML = `
            <div class="srs-story-head">
              <div class="srs-story-title-wrap">
                <span class="srs-story-kicker">ĐOẠN VĂN ÔN TẬP AI</span>
                <h3 class="srs-story-title">Không thể tạo đoạn văn</h3>
              </div>
              <button type="button" class="icon-close-btn" data-story-action="close" aria-label="Đóng">&times;</button>
            </div>
            <div class="aip-error">${escapeHtml(err?.message || 'Đã xảy ra lỗi khi gọi Gemini.')}</div>
          `;
        }
      };

      srsStoryBtn.addEventListener('click', () => generateSrsStory(false));

      srsStoryPanel.addEventListener('click', (e) => {
        const flipWordBtn = e.target.closest('[data-story-flip]');
        if (flipWordBtn) {
          const en = flipWordBtn.dataset.en || '';
          const vi = flipWordBtn.dataset.vi || '';
          const willFlip = !flipWordBtn.classList.contains('is-flipped');
          flipWordBtn.classList.toggle('is-flipped', willFlip);
          if (willFlip && vi) {
            flipWordBtn.textContent = vi;
            flipWordBtn.title = `${en} — Bấm để lật lại tiếng Anh`;
            if (en) speakText(en);
          } else {
            flipWordBtn.textContent = en;
            flipWordBtn.title = 'Bấm để lật sang tiếng Việt';
          }
          return;
        }
        const speakWordBtn = e.target.closest('[data-story-speak]');
        if (speakWordBtn) {
          speakText(speakWordBtn.dataset.storySpeak || '');
          return;
        }
        const actBtn = e.target.closest('[data-story-action]');
        if (!actBtn) return;
        const act = actBtn.dataset.storyAction;
        if (act === 'close') {
          if (srsStoryAbortCtrl) {
            try { srsStoryAbortCtrl.abort(); } catch (_) {}
            srsStoryAbortCtrl = null;
          }
          stopStorySpeech();
          srsStoryPanel.classList.add('hidden');
        } else if (act === 'speak') {
          if (srsStoryPlainText) speakText(srsStoryPlainText);
        } else if (act === 'stop') {
          stopStorySpeech();
        } else if (act === 'regen') {
          generateSrsStory(true);
        } else if (act === 'copy') {
          if (srsStoryPlainText) {
            navigator.clipboard?.writeText(srsStoryPlainText).then(() => {
              showToast('✓ Đã sao chép đoạn văn ôn từ.');
            }).catch(() => {});
          }
        } else if (act === 'toggle-trans') {
          srsStoryShowTrans = !srsStoryShowTrans;
          const box = document.getElementById('srs-story-trans-box');
          if (box) box.classList.toggle('hidden', !srsStoryShowTrans);
          actBtn.textContent = srsStoryShowTrans ? 'Ẩn bản dịch tiếng Việt' : 'Xem bản dịch tiếng Việt';
        }
      });
    }

    // SRS global keyboard shortcuts (Space to flip, 1-4 to rate) & Esc to close Quick Popover
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeQuickVocabPopover();
        return;
      }
      if (state.activeScreen !== 'bookmarks' || state.reviewSubTab !== 'vocab_srs') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      if (!state.srs.queue[state.srs.idx]) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepSrsCard(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepSrsCard(1);
      } else if (e.key === ' ' && !state.srs.revealed) {
        e.preventDefault();
        state.srs.revealed = true;
        renderSrsVocabPanel();
      } else if (state.srs.revealed) {
        if (e.key === '1') { e.preventDefault(); rateCurrentSrsCard('again'); }
        else if (e.key === '2') { e.preventDefault(); rateCurrentSrsCard('hard'); }
        else if (e.key === '3') { e.preventDefault(); rateCurrentSrsCard('good'); }
        else if (e.key === '4') { e.preventDefault(); rateCurrentSrsCard('easy'); }
      }
    });

    // Saved Sentences ("Câu cần ôn") keyboard shortcuts (matches Listening player muscle memory):
    // Space = Play/Pause, ArrowUp = Replay current sentence, ArrowRight = Next sentence, ArrowLeft = Previous sentence
    document.addEventListener('keydown', (e) => {
      if (state.activeScreen !== 'bookmarks' || state.reviewSubTab !== 'sentences') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (state.cmdPalette && state.cmdPalette.open) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || document.activeElement?.isContentEditable) return;

      const key = e.key;
      if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowUp' && key !== ' ') return;

      const cards = Array.from(document.querySelectorAll('#bookmarks-list .bm-card[data-bm-id]'));
      if (cards.length === 0) return;

      const curId = state.bmClip.activeId || state.bmClip.focusedId || '';
      const curIdx = curId ? cards.findIndex((c) => c.dataset.bmId === curId) : -1;

      if (key === ' ') {
        e.preventDefault();
        const targetCard = cards[curIdx >= 0 ? curIdx : 0];
        if (!targetCard) return;
        const item = state.progress.savedSentences.get(targetCard.dataset.bmId);
        if (!item) return;
        const clipEl = document.getElementById('bm-clip-audio');
        const btn = targetCard.querySelector('.bm-clip-btn');
        if (item.skill === 'listening' && item.audio && typeof item.start === 'number') {
          if (state.bmClip.activeId === item.id && clipEl && !clipEl.paused) {
            clipEl.pause();
            if (btn) {
              btn.classList.remove('is-playing');
              btn.textContent = '▶ Nghe câu này';
            }
          } else if (state.bmClip.activeId === item.id && clipEl && clipEl.paused && clipEl.currentTime >= state.bmClip.start && clipEl.currentTime < state.bmClip.end) {
            clipEl.play().catch(() => {});
            if (btn) {
              btn.classList.add('is-playing');
              btn.textContent = '⏹ Đang phát...';
            }
          } else {
            playBookmarkClip(item, btn);
          }
        } else {
          state.bmClip.focusedId = item.id;
          cards.forEach((c) => c.classList.toggle('is-bm-focused', c === targetCard));
          targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      if (key === 'ArrowUp') {
        e.preventDefault();
        const targetCard = cards[curIdx >= 0 ? curIdx : 0];
        if (!targetCard) return;
        const targetId = targetCard.dataset.bmId;
        state.bmClip.focusedId = targetId;
        cards.forEach((c) => c.classList.toggle('is-bm-focused', c === targetCard));
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const item = state.progress.savedSentences.get(targetId);
        if (item && item.skill === 'listening' && item.audio && typeof item.start === 'number') {
          stopBookmarkClip();
          playBookmarkClip(item, targetCard.querySelector('.bm-clip-btn'));
        }
        return;
      }

      e.preventDefault();
      let nextIdx;
      if (key === 'ArrowRight') {
        nextIdx = curIdx < 0 ? 0 : Math.min(cards.length - 1, curIdx + 1);
      } else {
        nextIdx = curIdx <= 0 ? 0 : curIdx - 1;
      }

      const nextCard = cards[nextIdx];
      if (!nextCard) return;
      const nextId = nextCard.dataset.bmId;
      state.bmClip.focusedId = nextId;
      cards.forEach((c) => c.classList.toggle('is-bm-focused', c === nextCard));
      nextCard.scrollIntoView({ behavior: 'smooth', block: 'center' });

      const item = state.progress.savedSentences.get(nextId);
      if (item && item.skill === 'listening' && item.audio && typeof item.start === 'number') {
        stopBookmarkClip();
        playBookmarkClip(item, nextCard.querySelector('.bm-clip-btn'));
      } else {
        stopBookmarkClip();
      }
    });

    // Screen 4: Bookmarks filters, clip player & actions
    const bmSkillWrap = document.getElementById('bm-filter-skill');
    if (bmSkillWrap) {
      bmSkillWrap.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        bmSkillWrap.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        state.bmSkillFilter = btn.dataset.value || 'all';
        renderBookmarksScreen();
      });
    }
    const bmStatusSel = document.getElementById('bm-filter-status');
    if (bmStatusSel) {
      bmStatusSel.addEventListener('change', (e) => {
        state.bmStatusFilter = e.target.value;
        renderBookmarksScreen();
      });
    }
    const bmBookSel = document.getElementById('bm-filter-book');
    if (bmBookSel) {
      bmBookSel.addEventListener('change', (e) => {
        state.bmBookFilter = e.target.value;
        renderBookmarksScreen();
      });
    }
    document.getElementById('bm-filter-test')?.addEventListener('change', (e) => {
      state.bmTestFilter = e.target.value;
      renderBookmarksScreen();
    });
    document.getElementById('bm-filter-part')?.addEventListener('change', (e) => {
      state.bmPartFilter = e.target.value;
      renderBookmarksScreen();
    });
    const bmSearchInput = document.getElementById('bm-quick-search');
    if (bmSearchInput) {
      bmSearchInput.addEventListener('input', (e) => {
        state.bmQuickSearch = e.target.value;
        renderBookmarksScreen();
      });
    }

    const bmClipEl = document.getElementById('bm-clip-audio');
    if (bmClipEl) {
      bmClipEl.addEventListener('timeupdate', () => {
        if (!state.bmClip.activeId) return;
        if (bmClipEl.currentTime >= state.bmClip.end + 0.12) {
          if (state.bmClip.loop) {
            bmClipEl.currentTime = state.bmClip.start;
          } else {
            stopBookmarkClip();
          }
        }
      });
    }

    const bmListEl = document.getElementById('bookmarks-list');
    if (bmListEl) {
      bmListEl.addEventListener('click', (e) => {
        const phoneticsBtn = e.target.closest('[data-bm-phonetics]');
        if (phoneticsBtn) {
          analyzeBookmarkPhonetics(phoneticsBtn.dataset.bmPhonetics, false);
          return;
        }
        const phoneticsRef = e.target.closest('[data-bm-phonetics-refresh]');
        if (phoneticsRef) {
          analyzeBookmarkPhonetics(phoneticsRef.dataset.bmPhoneticsRefresh, true);
          return;
        }
        const phoneticsClose = e.target.closest('[data-bm-phonetics-close]');
        if (phoneticsClose) {
          bmPhoneticsOpenIds.delete(phoneticsClose.dataset.bmPhoneticsClose);
          renderBookmarksScreen();
          return;
        }
        const playBtn = e.target.closest('[data-bm-play]');
        if (playBtn) {
          const item = state.progress.savedSentences.get(playBtn.dataset.bmPlay);
          if (item) playBookmarkClip(item, playBtn);
          return;
        }
        const loopBtn = e.target.closest('[data-bm-loop]');
        if (loopBtn) {
          state.bmClip.loop = !state.bmClip.loop;
          bmListEl.querySelectorAll('[data-bm-loop]').forEach((b) => b.classList.toggle('is-active', state.bmClip.loop));
          return;
        }
        const resolveBtn = e.target.closest('[data-bm-resolve]');
        if (resolveBtn) {
          const item = state.progress.savedSentences.get(resolveBtn.dataset.bmResolve);
          if (item) {
            item.resolved = !item.resolved;
            saveProgress();
            updateHeaderStats();
            renderBookmarksScreen();
            showToast(item.resolved ? '✓ Đã chuyển sang mục Đã hiểu / Đã nghe rõ.' : '↩ Đã đưa lại vào danh sách cần ôn.');
          }
          return;
        }
        const delBtn = e.target.closest('[data-bm-delete]');
        if (delBtn) {
          const id = delBtn.dataset.bmDelete;
          if (state.bmClip.activeId === id) stopBookmarkClip();
          state.progress.savedSentences.delete(id);
          saveProgress();
          updateHeaderStats();
          state.lastReaderKey = '';
          renderBookmarksScreen();
          showToast('Đã xóa câu khỏi danh sách cần ôn.');
          return;
        }
        const jumpBtn = e.target.closest('[data-bm-jump]');
        if (jumpBtn) {
          const item = state.progress.savedSentences.get(jumpBtn.dataset.bmJump);
          if (!item) return;
          stopBookmarkClip();
          state.showReaderPane = true;
          state.hideTranscriptText = false;
          jumpToPassage(item.passage_id, 'vocab');
          setTimeout(() => {
            const target = document.querySelector(`[data-sent-key="${CSS.escape(item.id)}"]`);
            if (target) {
              target.scrollIntoView({ behavior: 'smooth', block: 'center' });
              if (item.skill === 'listening' && typeof item.sent_idx === 'number') {
                playSyncedSentence(item.sent_idx, false);
              }
            }
          }, 500);
        }
      });

      bmListEl.addEventListener('change', (e) => {
        const speedSel = e.target.closest('[data-bm-speed]');
        if (speedSel) {
          state.bmClip.speed = Number(speedSel.value) || 1;
          if (bmClipEl) bmClipEl.playbackRate = state.bmClip.speed;
          bmListEl.querySelectorAll('[data-bm-speed]').forEach((s) => { s.value = String(state.bmClip.speed); });
        }
      });

      bmListEl.addEventListener('input', (e) => {
        const noteInp = e.target.closest('[data-bm-note]');
        if (!noteInp) return;
        const item = state.progress.savedSentences.get(noteInp.dataset.bmNote);
        if (item) {
          item.note = noteInp.value;
          saveProgress();
        }
      });
    }

    // Interactive JumpInto Questions tab event delegation
    const tabContentEl = document.getElementById('passage-tab-content');
    if (tabContentEl) {
      tabContentEl.addEventListener('input', (e) => {
        const inp = e.target.closest('[data-ji-input="text"]');
        if (!inp || !state.selectedPassageId) return;
        const qNum = inp.dataset.q;
        if (!qNum) return;
        const qState = getQuizState(state.selectedPassageId);
        qState.answers[qNum] = inp.value;
        qState.activeQ = qNum;
        persistQuizAnswers(state.selectedPassageId, qState.answers);
        syncStudyQuestionNavStates();
      });

      tabContentEl.addEventListener('focusin', (e) => {
        if (!state.selectedPassageId) return;
        const inp = e.target.closest('[data-ji-input][data-q]');
        if (inp && inp.dataset.q) {
          const qState = getQuizState(state.selectedPassageId);
          qState.activeQ = inp.dataset.q;
          syncStudyQuestionNavStates();
          return;
        }
        const anchor = e.target.closest('[data-q-anchor]');
        if (anchor && anchor.dataset.qAnchor) {
          const qState = getQuizState(state.selectedPassageId);
          qState.activeQ = anchor.dataset.qAnchor;
          syncStudyQuestionNavStates();
        }
      });

      tabContentEl.addEventListener('change', (e) => {
        if (!state.selectedPassageId) return;
        const qState = getQuizState(state.selectedPassageId);

        const sel = e.target.closest('[data-ji-input="select"]');
        if (sel && sel.dataset.q) {
          qState.answers[sel.dataset.q] = sel.value;
          qState.activeQ = sel.dataset.q;
          persistQuizAnswers(state.selectedPassageId, qState.answers);
          syncStudyQuestionNavStates();
          return;
        }

        const radio = e.target.closest('[data-ji-input="radio"]');
        if (radio && radio.dataset.q) {
          qState.answers[radio.dataset.q] = radio.value;
          qState.activeQ = radio.dataset.q;
          persistQuizAnswers(state.selectedPassageId, qState.answers);
          const groupParent = radio.closest('.ji-radio-row, .ji-radio-col');
          if (groupParent) {
            groupParent.querySelectorAll('.ji-choice-label').forEach((lbl) => {
              lbl.classList.toggle('is-selected', lbl.contains(radio));
            });
          }
          syncStudyQuestionNavStates();
          return;
        }

        const chk = e.target.closest('[data-ji-input="checkbox"]');
        if (chk && chk.dataset.qGroup) {
          const groupKey = chk.dataset.qGroup;
          const maxPick = Number(chk.dataset.maxPick) || 2;
          const cur = Array.isArray(qState.answers[groupKey]) ? [...qState.answers[groupKey]] : [];
          const val = String(chk.value || '').toUpperCase();
          if (chk.checked) {
            if (!cur.includes(val)) {
              if (cur.length >= maxPick) {
                chk.checked = false;
                showToast(`Chỉ chọn tối đa ${maxPick} đáp án cho nhóm câu hỏi này.`);
                return;
              }
              cur.push(val);
            }
          } else {
            const idx = cur.indexOf(val);
            if (idx !== -1) cur.splice(idx, 1);
          }
          cur.sort();
          qState.answers[groupKey] = cur;
          persistQuizAnswers(state.selectedPassageId, qState.answers);
          const lbl = chk.closest('.ji-choice-label');
          if (lbl) lbl.classList.toggle('is-selected', chk.checked);
          const anchorWrap = chk.closest('[data-q-anchors]');
          if (anchorWrap && anchorWrap.dataset.qAnchors) {
            const firstQ = anchorWrap.dataset.qAnchors.split(',')[0].trim();
            if (firstQ) qState.activeQ = firstQ;
          } else {
            const pCur = state.passagesById.get(state.selectedPassageId);
            const navMatch = pCur && collectPassageQuestionNavItems(pCur, qState).find((it) => it.groupKey === groupKey);
            if (navMatch) qState.activeQ = navMatch.qNum;
          }
          syncStudyQuestionNavStates();
        }
      });

      tabContentEl.addEventListener('click', (e) => {
        const expBtn = e.target.closest('[data-ji-exp]');
        if (expBtn && state.selectedPassageId) {
          const qKey = expBtn.dataset.jiExp;
          const qState = getQuizState(state.selectedPassageId);
          if (qState.showExplanations) {
            if (qState.hiddenExpQs.has(qKey)) qState.hiddenExpQs.delete(qKey);
            else qState.hiddenExpQs.add(qKey);
          } else {
            if (qState.explainedQs.has(qKey)) qState.explainedQs.delete(qKey);
            else qState.explainedQs.add(qKey);
          }
          const scrollY = window.scrollY;
          const paneScroll = tabContentEl.scrollTop;
          renderPassageDetail();
          tabContentEl.scrollTop = paneScroll;
          window.scrollTo(0, scrollY);
          return;
        }

        const revealBtn = e.target.closest('[data-ji-reveal]');
        if (revealBtn && state.selectedPassageId) {
          const qKey = revealBtn.dataset.jiReveal;
          const qState = getQuizState(state.selectedPassageId);
          if (qState.revealedQs.has(qKey)) {
            qState.revealedQs.delete(qKey);
          } else {
            qState.revealedQs.add(qKey);
          }
          const scrollY = window.scrollY;
          const paneScroll = tabContentEl.scrollTop;
          renderPassageDetail();
          tabContentEl.scrollTop = paneScroll;
          window.scrollTo(0, scrollY);
          return;
        }

        const actionBtn = e.target.closest('[data-ji-action]');
        if (!actionBtn || !state.selectedPassageId) return;
        const p = state.passagesById.get(state.selectedPassageId);
        if (!p) return;
        const qState = getQuizState(p.id);
        const action = actionBtn.dataset.jiAction;

        if (action === 'check') {
          qState.checked = true;
          const { correct, total } = computeQuizScore(p, qState);
          savePassageQuizScore(p.id, correct, total);
          const band = estimateIeltsBand(correct, total, p.skill);
          showToast(
            band
              ? `Kết quả: đúng ${correct} / ${total} câu (~Band ${band})!`
              : `Kết quả: đúng ${correct} / ${total} câu!`
          );
          renderPassageDetail();
        } else if (action === 'toggle-answers') {
          qState.showAnswers = !qState.showAnswers;
          renderPassageDetail();
        } else if (action === 'toggle-exp') {
          qState.showExplanations = !qState.showExplanations;
          qState.explainedQs.clear();
          qState.hiddenExpQs.clear();
          renderPassageDetail();
        } else if (action === 'reset') {
          const hasWork =
            Object.keys(qState.answers || {}).length > 0 ||
            qState.checked ||
            qState.revealedQs.size > 0;
          if (hasWork && !window.confirm('Bạn có chắc chắn muốn xóa toàn bộ bài làm của bài này để làm lại từ đầu không?')) {
            return;
          }
          qState.answers = {};
          qState.checked = false;
          qState.showAnswers = false;
          qState.showExplanations = false;
          qState.revealedQs.clear();
          qState.explainedQs.clear();
          qState.hiddenExpQs.clear();
          qState.flaggedQs.clear();
          persistQuizAnswers(p.id, {});
          clearPassageQuizScore(p.id);
          showToast('Đã xóa bài làm để làm lại từ đầu.');
          renderPassageDetail();
        }
      });
    }

    const studyQNavListEl = document.getElementById('study-q-nav-list');
    if (studyQNavListEl) {
      studyQNavListEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.study-q-num-btn[data-study-q]');
        if (!btn) return;
        jumpToStudyQuestion(btn.dataset.studyQ);
      });

      studyQNavListEl.addEventListener('contextmenu', (e) => {
        const btn = e.target.closest('.study-q-num-btn[data-study-q]');
        if (!btn) return;
        e.preventDefault();
        toggleStudyQuestionFlag(btn.dataset.studyQ);
      });
    }

    const studyQFlagBtn = document.getElementById('study-q-flag-btn');
    if (studyQFlagBtn) {
      studyQFlagBtn.addEventListener('click', () => {
        if (!state.selectedPassageId) return;
        const qState = getQuizState(state.selectedPassageId);
        if (!qState.activeQ) return;
        toggleStudyQuestionFlag(qState.activeQ);
      });
    }

    // Study Mode Countdown / Stopwatch Timer
    const studyTimer = {
      intervalId: null,
      presetSec: 1200,
      remainingSec: 1200,
      elapsedSec: 0,
      running: false,
    };

    function formatStudyClock(sec) {
      const s = Math.max(0, Math.floor(sec));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    }

    function renderStudyTimerUI() {
      const wrap = document.getElementById('study-timer');
      const disp = document.getElementById('study-timer-display');
      const toggleBtn = document.getElementById('study-timer-toggle');
      if (!wrap || !disp || !toggleBtn) return;
      const isStopwatch = studyTimer.presetSec === 0;
      const shownSec = isStopwatch ? studyTimer.elapsedSec : studyTimer.remainingSec;
      disp.textContent = formatStudyClock(shownSec);
      toggleBtn.textContent = studyTimer.running ? '⏸' : '▶';
      wrap.classList.toggle('is-running', studyTimer.running);
      wrap.classList.toggle('is-warn', !isStopwatch && studyTimer.remainingSec > 0 && studyTimer.remainingSec <= 300);
      wrap.classList.toggle('is-danger', !isStopwatch && studyTimer.remainingSec === 0);
    }

    function stopStudyTimer() {
      if (studyTimer.intervalId) {
        clearInterval(studyTimer.intervalId);
        studyTimer.intervalId = null;
      }
      studyTimer.running = false;
      renderStudyTimerUI();
    }

    function resetStudyTimer(newPresetSec) {
      stopStudyTimer();
      if (typeof newPresetSec === 'number') {
        studyTimer.presetSec = newPresetSec;
      }
      studyTimer.remainingSec = studyTimer.presetSec;
      studyTimer.elapsedSec = 0;
      renderStudyTimerUI();
    }

    function toggleStudyTimer() {
      if (studyTimer.running) {
        stopStudyTimer();
        return;
      }
      if (studyTimer.presetSec > 0 && studyTimer.remainingSec <= 0) {
        studyTimer.remainingSec = studyTimer.presetSec;
      }
      studyTimer.running = true;
      renderStudyTimerUI();
      studyTimer.intervalId = window.setInterval(() => {
        if (studyTimer.presetSec === 0) {
          studyTimer.elapsedSec++;
        } else {
          studyTimer.remainingSec = Math.max(0, studyTimer.remainingSec - 1);
          if (studyTimer.remainingSec === 0) {
            stopStudyTimer();
            showToast('⏰ Hết giờ làm bài!');
            return;
          }
        }
        renderStudyTimerUI();
      }, 1000);
    }

    document.getElementById('study-timer-toggle')?.addEventListener('click', toggleStudyTimer);
    document.getElementById('study-timer-reset')?.addEventListener('click', () => resetStudyTimer());
    document.getElementById('study-timer-preset')?.addEventListener('change', (e) => {
      resetStudyTimer(Number(e.target.value) || 0);
    });

    function stepStudyQuestion(delta) {
      if (!state.selectedPassageId) return;
      const p = state.passagesById.get(state.selectedPassageId);
      if (!p) return;
      const qState = getQuizState(p.id);
      const items = collectPassageQuestionNavItems(p, qState);
      if (items.length === 0) return;
      const curIdx = items.findIndex((it) => it.qNum === qState.activeQ);
      const nextIdx =
        curIdx === -1
          ? 0
          : Math.min(items.length - 1, Math.max(0, curIdx + delta));
      jumpToStudyQuestion(items[nextIdx].qNum);
    }

    // Study Mode keyboard shortcuts: Enter in fill-in-blank -> next Q; Alt+Left/Right -> prev/next Q; Alt+F -> flag
    if (tabContentEl) {
      tabContentEl.addEventListener('keydown', (e) => {
        if (!state.studyMode || e.key !== 'Enter') return;
        const inp = e.target.closest('[data-ji-input="text"]');
        if (!inp) return;
        e.preventDefault();
        stepStudyQuestion(1);
      });
    }

    document.addEventListener('keydown', (e) => {
      if (!state.studyMode || state.activeScreen !== 'cambridge' || !state.selectedPassageId) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepStudyQuestion(1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepStudyQuestion(-1);
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          const qState = getQuizState(state.selectedPassageId);
          if (qState.activeQ) toggleStudyQuestionFlag(qState.activeQ);
        }
      }
    });

    document.getElementById('btn-toggle-passage-done').addEventListener('click', () => {
      if (state.selectedPassageId) {
        togglePassageDone(state.selectedPassageId);
      }
    });

    async function enterStudyMode() {
      if (state.activeScreen === 'writing') {
        if (!state.selectedWritingId) return;
      } else if (state.activeScreen === 'speaking') {
        if (!state.selectedSpeakingId) return;
      } else {
        const p = state.passagesById.get(state.selectedPassageId);
        if (!p) return;
        if (!state.showReaderPane) {
          state.showReaderPane = true;
          renderPassageReader(p);
        }
        renderStudyQuestionNav(p);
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
      stopStudyTimer();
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

    // Draggable divider for Speaking split view (Questions/Cue Card <-> Notes)
    const speakingSplitResizer = document.getElementById('speaking-split-resizer');
    if (speakingSplitResizer) {
      const sWs = document.getElementById('speaking-workspace');
      const S_SPLIT_KEY = 'ielts_kb_speaking_split_desktop';

      const applySpeakingSplit = (pct) => {
        const clamped = Math.min(100, Math.max(0, pct));
        const snapped = clamped <= 4 ? 0 : clamped >= 96 ? 100 : clamped;
        sWs.classList.toggle('is-collapse-left', snapped === 0);
        sWs.classList.toggle('is-collapse-right', snapped === 100);
        sWs.style.setProperty('--w-split-left-fr', `${snapped.toFixed(2)}fr`);
        sWs.style.setProperty('--w-split-right-fr', `${(100 - snapped).toFixed(2)}fr`);
      };

      const savedSSplit = parseFloat(localStorage.getItem(S_SPLIT_KEY));
      if (!Number.isNaN(savedSSplit) && savedSSplit >= 0 && savedSSplit <= 100) {
        applySpeakingSplit(savedSSplit);
      }

      speakingSplitResizer.addEventListener('dblclick', () => {
        localStorage.removeItem(S_SPLIT_KEY);
        sWs.classList.remove('is-collapse-left', 'is-collapse-right');
        sWs.style.removeProperty('--w-split-left-fr');
        sWs.style.removeProperty('--w-split-right-fr');
      });

      speakingSplitResizer.addEventListener('pointerdown', (e) => {
        if (window.matchMedia('(max-width: 960px)').matches) return;
        e.preventDefault();
        speakingSplitResizer.setPointerCapture(e.pointerId);
        speakingSplitResizer.classList.add('is-dragging');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        const rect = sWs.getBoundingClientRect();
        const onMove = (ev) => {
          const pct = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
          applySpeakingSplit(pct);
        };
        const onUp = (ev) => {
          speakingSplitResizer.releasePointerCapture(ev.pointerId);
          speakingSplitResizer.classList.remove('is-dragging');
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          const pct = Math.min(100, Math.max(0, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100));
          const snapped = pct <= 4 ? 0 : pct >= 96 ? 100 : pct;
          try { localStorage.setItem(S_SPLIT_KEY, snapped.toFixed(2)); } catch (_) {}
          speakingSplitResizer.removeEventListener('pointermove', onMove);
          speakingSplitResizer.removeEventListener('pointerup', onUp);
          speakingSplitResizer.removeEventListener('pointercancel', onUp);
        };
        speakingSplitResizer.addEventListener('pointermove', onMove);
        speakingSplitResizer.addEventListener('pointerup', onUp);
        speakingSplitResizer.addEventListener('pointercancel', onUp);
      });
    }

    // Draggable divider for Writing split view (Prompt <-> Sample / Practice)
    const writingSplitResizer = document.getElementById('writing-split-resizer');
    if (writingSplitResizer) {
      const wWs = document.getElementById('writing-workspace');
      const W_SPLIT_KEY = 'ielts_kb_writing_split_desktop';

      const applyWritingSplit = (pct) => {
        const clamped = Math.min(100, Math.max(0, pct));
        const snapped = clamped <= 4 ? 0 : clamped >= 96 ? 100 : clamped;
        wWs.classList.toggle('is-collapse-left', snapped === 0);
        wWs.classList.toggle('is-collapse-right', snapped === 100);
        wWs.style.setProperty('--w-split-left-fr', `${snapped.toFixed(2)}fr`);
        wWs.style.setProperty('--w-split-right-fr', `${(100 - snapped).toFixed(2)}fr`);
      };

      const savedWSplit = parseFloat(localStorage.getItem(W_SPLIT_KEY));
      if (!Number.isNaN(savedWSplit) && savedWSplit >= 0 && savedWSplit <= 100) {
        applyWritingSplit(savedWSplit);
      }

      writingSplitResizer.addEventListener('dblclick', () => {
        localStorage.removeItem(W_SPLIT_KEY);
        wWs.classList.remove('is-collapse-left', 'is-collapse-right');
        wWs.style.removeProperty('--w-split-left-fr');
        wWs.style.removeProperty('--w-split-right-fr');
      });

      writingSplitResizer.addEventListener('pointerdown', (e) => {
        if (window.matchMedia('(max-width: 960px)').matches) return;
        e.preventDefault();
        writingSplitResizer.setPointerCapture(e.pointerId);
        writingSplitResizer.classList.add('is-dragging');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        const rect = wWs.getBoundingClientRect();
        const onMove = (ev) => {
          const pct = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
          applyWritingSplit(pct);
        };
        const onUp = (ev) => {
          writingSplitResizer.releasePointerCapture(ev.pointerId);
          writingSplitResizer.classList.remove('is-dragging');
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          const pct = Math.min(100, Math.max(0, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100));
          const snapped = pct <= 4 ? 0 : pct >= 96 ? 100 : pct;
          try { localStorage.setItem(W_SPLIT_KEY, snapped.toFixed(2)); } catch (_) {}
          writingSplitResizer.removeEventListener('pointermove', onMove);
          writingSplitResizer.removeEventListener('pointerup', onUp);
          writingSplitResizer.removeEventListener('pointercancel', onUp);
        };
        writingSplitResizer.addEventListener('pointermove', onMove);
        writingSplitResizer.addEventListener('pointerup', onUp);
        writingSplitResizer.addEventListener('pointercancel', onUp);
      });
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
        const clamped = Math.min(100, Math.max(0, pct));
        const snapped = clamped <= 4 ? 0 : clamped >= 96 ? 100 : clamped;
        ws.classList.toggle('is-collapse-left', snapped === 0);
        ws.classList.toggle('is-collapse-right', snapped === 100);
        ws.style.setProperty('--split-left-fr', `${snapped.toFixed(2)}fr`);
        ws.style.setProperty('--split-right-fr', `${(100 - snapped).toFixed(2)}fr`);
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
      if (!Number.isNaN(savedDesktop) && savedDesktop >= 0 && savedDesktop <= 100) {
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
          ws.classList.remove('is-collapse-left', 'is-collapse-right');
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
          const rawPct = ((clientX - rect.left) / rect.width) * 100;
          const clamped = Math.min(100, Math.max(0, rawPct));
          pendingPct = clamped <= 4 ? 0 : clamped >= 96 ? 100 : clamped;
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

    const writingStudyBtn = document.getElementById('btn-writing-study-mode');
    if (writingStudyBtn) {
      writingStudyBtn.addEventListener('click', enterStudyMode);
    }

    const speakingStudyBtn = document.getElementById('btn-speaking-study-mode');
    if (speakingStudyBtn) {
      speakingStudyBtn.addEventListener('click', enterStudyMode);
    }

    const exitStudyBtn = document.getElementById('btn-exit-study-mode');
    if (exitStudyBtn) {
      exitStudyBtn.addEventListener('click', exitStudyMode);
    }

    const exitWritingStudyBtn = document.getElementById('btn-exit-writing-study-mode');
    if (exitWritingStudyBtn) {
      exitWritingStudyBtn.addEventListener('click', exitStudyMode);
    }

    const exitSpeakingStudyBtn = document.getElementById('btn-exit-speaking-study-mode');
    if (exitSpeakingStudyBtn) {
      exitSpeakingStudyBtn.addEventListener('click', exitStudyMode);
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
        if (e.defaultPrevented || state.cmdPalette.open) return;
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

    // Pool immutable occurrence descriptors (588 * 3 instead of ~100,000 fresh objects)
    const occPool = new Array(passages.length * 3);
    for (let i = 0; i < passages.length; i++) {
      const meta = passages[i];
      const partKey = `${String(meta.skill || '').toLowerCase()}|${String(meta.part || '').toLowerCase()}`;
      for (let f = 0; f < 3; f++) {
        occPool[i * 3 + f] = {
          passage_id: meta.id,
          found_in: foundInDict[f],
          book: meta.book,
          test: meta.test,
          skill: meta.skill,
          part: meta.part,
          title: meta.title,
          _partKey: partKey,
        };
      }
    }
    const EMPTY_OCC = { passage_id: '', found_in: 'passage', _partKey: '|' };

    const decodeOccs = (rawOccs) => {
      const len = rawOccs ? rawOccs.length : 0;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        const entry = rawOccs[i];
        const isArr = Array.isArray(entry);
        const pIdx = isArr ? entry[0] : entry;
        const fCode = isArr ? (entry[1] || 0) : 0;
        out[i] = occPool[pIdx * 3 + fCode] || EMPTY_OCC;
      }
      return out;
    };

    const decodeTopicsAndMask = (rawTopics) => {
      const len = rawTopics ? rawTopics.length : 0;
      const topics = [];
      let mask = 0;
      for (let i = 0; i < len; i++) {
        const ti = rawTopics[i];
        const name = topicDict[ti];
        if (name) {
          topics.push(name);
          const bit = TOPIC_BIT.get(name);
          if (bit) mask |= bit;
        }
      }
      return { topics, mask };
    };

    const rawVocab = rawDb.vocab || [];
    const vocab = new Array(rawVocab.length);
    for (let i = 0; i < rawVocab.length; i++) {
      const r = rawVocab[i];
      const word = r[0];
      const tm = decodeTopicsAndMask(r[4]);
      vocab[i] = {
        key: r[8] || word.toLowerCase(),
        type: 'vocab',
        word,
        ipa: r[1] || '',
        pos: r[2] || '',
        cefr: cefrDict[r[3]] || 'B2',
        topics: tm.topics,
        _topicMask: tm.mask,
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
      const tm = decodeTopicsAndMask(r[2]);
      phrasal_verbs[i] = {
        key: r[5] || phrase.toLowerCase(),
        type: 'phrasal_verb',
        phrase,
        cefr: cefrDict[r[1]] || 'B1',
        topics: tm.topics,
        _topicMask: tm.mask,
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

  const THEME_SUN_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
  const THEME_MOON_SVG =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  function syncThemeUI() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const iconEl = document.getElementById('theme-toggle-icon');
    const lblEl = document.getElementById('theme-toggle-label');
    if (iconEl) iconEl.innerHTML = isDark ? THEME_SUN_SVG : THEME_MOON_SVG;
    if (lblEl) lblEl.textContent = isDark ? 'Sáng' : 'Tối';
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    if (next === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    try { localStorage.setItem('ielts_kb_theme', next); } catch (_) {}
    syncThemeUI();
  }

  function flashCopyButton(btn, toastMsg) {
    if (toastMsg) showToast(toastMsg);
    if (!btn) return;
    if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
    btn.textContent = '✓ Đã copy';
    btn.classList.add('is-copied');
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
      btn.classList.remove('is-copied');
    }, 1500);
  }

  // =========================================================
  // READING COMFORT CONTROLS (FONT FAMILY, SIZE, LINE HEIGHT)
  // =========================================================
  const READING_PREFS_KEY = 'ielts_kb_reading_prefs_v1';
  const READING_PREFS_DEFAULT = { font: 'sans', size: 15.5, lh: 1.8 };

  function loadReadingPrefs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(READING_PREFS_KEY) || 'null');
      if (parsed && typeof parsed === 'object') {
        const font = parsed.font === 'serif' ? 'serif' : 'sans';
        const size = Math.min(21, Math.max(13, Number(parsed.size) || READING_PREFS_DEFAULT.size));
        const lh = [1.6, 1.8, 2.05].includes(Number(parsed.lh)) ? Number(parsed.lh) : READING_PREFS_DEFAULT.lh;
        return { font, size, lh };
      }
    } catch (_) {}
    return { ...READING_PREFS_DEFAULT };
  }

  function saveAndApplyReadingPrefs(prefs) {
    const root = document.documentElement;
    if (prefs.font === 'serif') root.setAttribute('data-reader-font', 'serif');
    else root.removeAttribute('data-reader-font');
    root.style.setProperty('--reader-font-size', `${prefs.size}px`);
    root.style.setProperty('--reader-line-height', String(prefs.lh));
    try {
      localStorage.setItem(READING_PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {}

    const sizeVal = document.getElementById('rcp-size-val');
    if (sizeVal) sizeVal.textContent = `${prefs.size}px`;
    const decBtn = document.getElementById('rcp-size-dec');
    const incBtn = document.getElementById('rcp-size-inc');
    if (decBtn) decBtn.disabled = prefs.size <= 13;
    if (incBtn) incBtn.disabled = prefs.size >= 21;

    document.querySelectorAll('#rcp-font-seg [data-rf-font], #settings-reader-font-toggle [data-rf-font]').forEach((b) => {
      b.classList.toggle('active', b.dataset.rfFont === prefs.font);
    });
    document.querySelectorAll('#rcp-lh-seg [data-rf-lh]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.rfLh) === Number(prefs.lh));
    });
  }

  function initReadingComfort() {
    let prefs = loadReadingPrefs();
    saveAndApplyReadingPrefs(prefs);

    const pop = document.getElementById('reading-comfort-popover');
    if (!pop) return;
    let activeTrigger = null;

    const closePop = () => {
      pop.classList.add('hidden');
      if (activeTrigger) {
        activeTrigger.setAttribute('aria-expanded', 'false');
        activeTrigger.classList.remove('is-active');
        activeTrigger = null;
      }
    };

    const positionPop = (triggerEl) => {
      const rect = triggerEl.getBoundingClientRect();
      const popW = 268;
      const left = Math.min(window.innerWidth - popW - 12, Math.max(12, rect.right - popW));
      const top = Math.min(window.innerHeight - 190, rect.bottom + 8);
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(12, top)}px`;
    };

    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-reading-comfort-trigger]');
      if (trigger) {
        e.stopPropagation();
        if (!pop.classList.contains('hidden') && activeTrigger === trigger) {
          closePop();
          return;
        }
        if (activeTrigger) {
          activeTrigger.setAttribute('aria-expanded', 'false');
          activeTrigger.classList.remove('is-active');
        }
        activeTrigger = trigger;
        activeTrigger.setAttribute('aria-expanded', 'true');
        activeTrigger.classList.add('is-active');
        pop.classList.remove('hidden');
        positionPop(trigger);
        return;
      }

      const settingsFontBtn = e.target.closest('#settings-reader-font-toggle [data-rf-font]');
      if (settingsFontBtn) {
        prefs = { ...prefs, font: settingsFontBtn.dataset.rfFont === 'serif' ? 'serif' : 'sans' };
        saveAndApplyReadingPrefs(prefs);
        return;
      }

      if (!pop.classList.contains('hidden') && !pop.contains(e.target)) {
        closePop();
      }
    });

    pop.addEventListener('click', (e) => {
      const fontBtn = e.target.closest('[data-rf-font]');
      if (fontBtn) {
        prefs = { ...prefs, font: fontBtn.dataset.rfFont === 'serif' ? 'serif' : 'sans' };
        saveAndApplyReadingPrefs(prefs);
        return;
      }
      const lhBtn = e.target.closest('[data-rf-lh]');
      if (lhBtn) {
        prefs = { ...prefs, lh: Number(lhBtn.dataset.rfLh) || 1.8 };
        saveAndApplyReadingPrefs(prefs);
        return;
      }
      if (e.target.closest('#rcp-size-dec')) {
        prefs = { ...prefs, size: Math.max(13, +(prefs.size - 1).toFixed(1)) };
        saveAndApplyReadingPrefs(prefs);
        return;
      }
      if (e.target.closest('#rcp-size-inc')) {
        prefs = { ...prefs, size: Math.min(21, +(prefs.size + 1).toFixed(1)) };
        saveAndApplyReadingPrefs(prefs);
        return;
      }
      if (e.target.closest('#rcp-reset-btn')) {
        prefs = { ...READING_PREFS_DEFAULT };
        saveAndApplyReadingPrefs(prefs);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.classList.contains('hidden')) closePop();
    });
  }

  // =========================================================
  // GLOBAL CTRL+K COMMAND PALETTE
  // =========================================================
  function buildCommandPaletteItems(rawQuery, scope) {
    const q = normalizeText(rawQuery || '');
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const results = [];

    const matchAllTokens = (haystack) => {
      if (tokens.length === 0) return true;
      for (let i = 0; i < tokens.length; i++) {
        if (!haystack.includes(tokens[i])) return false;
      }
      return true;
    };

    // Detect compact Cambridge shorthand: e.g. "21 1 r1", "cam18 t2 w1", "19 3 s2", "20 4 l4"
    const shortMatch = q.match(/^(?:cam\s*)?(\d{1,2})(?:\s+(?:t|test)?\s*([1-4]))?(?:\s+(r|l|w|s)\s*([1-4])?)?$/i);
    const shortBook = shortMatch ? Number(shortMatch[1]) : 0;
    const shortTest = shortMatch && shortMatch[2] ? Number(shortMatch[2]) : 0;
    const shortKind = shortMatch && shortMatch[3] ? shortMatch[3].toLowerCase() : '';
    const shortNum = shortMatch && shortMatch[4] ? Number(shortMatch[4]) : 0;

    // 1. Reading & Listening passages
    if ((scope === 'all' || scope === 'passage') && state.db && Array.isArray(state.db.passages)) {
      const pHits = [];
      for (const p of state.db.passages) {
        const isL = String(p.skill || '').toLowerCase() === 'listening';
        const partNum = Number(String(p.part || '').replace(/\D+/g, '')) || 0;
        const code = isL ? `l${partNum}` : `r${partNum}`;
        if (shortMatch) {
          if (shortBook && p.book !== shortBook) continue;
          if (shortTest && p.test !== shortTest) continue;
          if (shortKind && shortKind !== (isL ? 'l' : 'r')) continue;
          if (shortNum && partNum !== shortNum) continue;
        } else if (tokens.length > 0) {
          const hay = normalizeText(
            `cam ${p.book} cambridge ${p.book} t${p.test} test ${p.test} ${code} ${p.skill} ${p.part} ${p.title}`
          );
          if (!matchAllTokens(hay)) continue;
        }
        pHits.push({
          kind: 'passage',
          id: p.id,
          book: p.book,
          test: p.test,
          badge: `C${p.book} T${p.test} ${code.toUpperCase()}`,
          badgeClass: isL ? 'cmd-badge-listening' : 'cmd-badge-reading',
          title: p.title,
          sub: `Cambridge ${p.book} • Test ${p.test} • ${isL ? 'Listening' : 'Reading'} ${p.part}`,
          score: p.book * 100 - p.test * 10 - partNum,
        });
      }
      pHits.sort((a, b) => b.score - a.score);
      const limit = scope === 'passage' ? 30 : tokens.length === 0 ? 6 : 10;
      results.push(...pHits.slice(0, limit));
    }

    // 2. Writing tasks
    if ((scope === 'all' || scope === 'writing') && Array.isArray(state.writingItems) && state.writingItems.length > 0) {
      const wHits = [];
      for (const w of state.writingItems) {
        const code = `w${w.task}`;
        if (shortMatch) {
          if (shortBook && w.book !== shortBook) continue;
          if (shortTest && w.test !== shortTest) continue;
          if (shortKind && shortKind !== 'w') continue;
          if (shortNum && w.task !== shortNum) continue;
        } else if (tokens.length > 0) {
          const hay = normalizeText(
            `cam ${w.book} cambridge ${w.book} t${w.test} test ${w.test} ${code} writing task ${w.task} ${w.question_type || ''} ${w.title}`
          );
          if (!matchAllTokens(hay)) continue;
        }
        wHits.push({
          kind: 'writing',
          id: w.id,
          badge: `C${w.book} T${w.test} W${w.task}`,
          badgeClass: 'cmd-badge-writing',
          title: w.title,
          sub: `Writing Task ${w.task}${w.question_type ? ` • ${w.question_type}` : ''} • Cam ${w.book} Test ${w.test}`,
          score: w.book * 100 - w.test * 10 - w.task,
        });
      }
      wHits.sort((a, b) => b.score - a.score);
      const limit = scope === 'writing' ? 30 : tokens.length === 0 ? 4 : 8;
      results.push(...wHits.slice(0, limit));
    }

    // 3. Speaking parts
    if ((scope === 'all' || scope === 'speaking') && Array.isArray(state.speakingItems) && state.speakingItems.length > 0) {
      const sHits = [];
      for (const s of state.speakingItems) {
        const code = `s${s.part}`;
        if (shortMatch) {
          if (shortBook && s.book !== shortBook) continue;
          if (shortTest && s.test !== shortTest) continue;
          if (shortKind && shortKind !== 's') continue;
          if (shortNum && s.part !== shortNum) continue;
        } else if (tokens.length > 0) {
          const secStr = (s.sections || []).map((sec) => sec.heading || '').join(' ');
          const hay = normalizeText(
            `cam ${s.book} cambridge ${s.book} t${s.test} test ${s.test} ${code} speaking part ${s.part} ${s.title} ${secStr}`
          );
          if (!matchAllTokens(hay)) continue;
        }
        sHits.push({
          kind: 'speaking',
          id: s.id,
          badge: `C${s.book} T${s.test} S${s.part}`,
          badgeClass: 'cmd-badge-speaking',
          title: s.title,
          sub: `Speaking Part ${s.part} • Cambridge ${s.book} Test ${s.test}`,
          score: s.book * 100 - s.test * 10 - s.part,
        });
      }
      sHits.sort((a, b) => b.score - a.score);
      const limit = scope === 'speaking' ? 30 : tokens.length === 0 ? 4 : 8;
      results.push(...sHits.slice(0, limit));
    }

    // 4. Vocabulary & Phrasal Verbs
    if ((scope === 'all' || scope === 'vocab') && !shortMatch && tokens.length > 0 && Array.isArray(state.allEntries)) {
      const vLimit = scope === 'vocab' ? 30 : 10;
      let exacts = [];
      let partials = [];
      for (let i = 0; i < state.allEntries.length; i++) {
        const e = state.allEntries[i];
        const term = e.word || e.phrase || '';
        const termNorm = normalizeText(term);
        const viNorm = normalizeText(e.meaning_vi || '');
        if (!matchAllTokens(`${termNorm} ${viNorm}`)) continue;
        const item = {
          kind: 'vocab',
          id: term,
          badge: e.cefr || 'VOCAB',
          badgeClass: 'cmd-badge-vocab',
          title: term + (e.ipa ? ` ${e.ipa}` : ''),
          sub: `${e.pos ? `(${e.pos}) ` : ''}${e.meaning_vi || ''}`,
        };
        if (termNorm === q || termNorm.startsWith(q)) exacts.push(item);
        else partials.push(item);
        if (exacts.length >= vLimit) break;
      }
      results.push(...exacts.concat(partials).slice(0, vLimit));
    }

    return results;
  }

  function renderCommandPaletteResults() {
    const listEl = document.getElementById('cmd-palette-results');
    if (!listEl) return;

    const items = buildCommandPaletteItems(state.cmdPalette.query, state.cmdPalette.scope);
    state.cmdPalette.items = items;
    if (state.cmdPalette.activeIdx >= items.length) {
      state.cmdPalette.activeIdx = 0;
    }

    if (items.length === 0) {
      listEl.innerHTML = `<div class="cmd-empty-state">Không tìm thấy kết quả cho "<strong>${escapeHtml(state.cmdPalette.query)}</strong>". Thử gõ ví dụ: <code>21 1 r1</code>, <code>bar chart</code>, <code>s2</code> hoặc một từ tiếng Anh.</div>`;
      return;
    }

    const groupTitles = {
      passage: 'Reading & Listening',
      writing: 'Writing Task 1 & 2',
      speaking: 'Speaking Part 1–3',
      vocab: 'Từ vựng & Phrasal Verbs',
    };
    let lastKind = '';
    const html = [];
    items.forEach((it, idx) => {
      if (it.kind !== lastKind) {
        lastKind = it.kind;
        html.push(`<div class="cmd-group-label">${groupTitles[it.kind] || ''}</div>`);
      }
      html.push(`
        <button type="button" class="cmd-result-item ${idx === state.cmdPalette.activeIdx ? 'is-active' : ''}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === state.cmdPalette.activeIdx}">
          <span class="cmd-result-badge ${it.badgeClass}">${escapeHtml(it.badge)}</span>
          <span class="cmd-result-main">
            <span class="cmd-result-title">${escapeHtml(it.title)}</span>
            <span class="cmd-result-sub">${escapeHtml(it.sub)}</span>
          </span>
          <span class="cmd-result-enter">↵</span>
        </button>
      `);
    });
    listEl.innerHTML = html.join('');
  }

  function closeCommandPalette() {
    const modal = document.getElementById('cmd-palette');
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    state.cmdPalette.open = false;
  }

  function executeCommandPaletteItem(item) {
    if (!item) return;
    closeCommandPalette();
    if (item.kind === 'passage') {
      jumpToPassage(item.id, 'vocab');
    } else if (item.kind === 'writing') {
      openWritingTask(item.id);
    } else if (item.kind === 'speaking') {
      openSpeakingPart(item.id);
    } else if (item.kind === 'vocab') {
      const searchInput = document.getElementById('global-search');
      const clearBtn = document.getElementById('clear-global-search');
      const cmdBtn = document.getElementById('btn-cmd-palette');
      state.globalSearch = item.id;
      if (searchInput) searchInput.value = item.id;
      if (clearBtn) clearBtn.classList.remove('hidden');
      if (cmdBtn) cmdBtn.classList.add('hidden');
      state.dirtyScreens.topics = true;
      switchScreen('topics', true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function openCommandPalette() {
    const modal = document.getElementById('cmd-palette');
    const input = document.getElementById('cmd-palette-input');
    if (!modal || !input) return;
    state.cmdPalette.open = true;
    state.cmdPalette.activeIdx = 0;
    modal.classList.remove('hidden');
    input.value = state.cmdPalette.query || '';
    renderCommandPaletteResults();
    setTimeout(() => {
      input.focus();
      input.select();
    }, 10);

    // Ensure Writing & Speaking are loaded so all 4 skills appear seamlessly
    if (!state.writingLoaded || !state.speakingLoaded) {
      Promise.all([ensureWritingLoaded(), ensureSpeakingLoaded()]).then(() => {
        if (state.cmdPalette.open) renderCommandPaletteResults();
      });
    }
  }

  function initCommandPalette() {
    const modal = document.getElementById('cmd-palette');
    const input = document.getElementById('cmd-palette-input');
    const closeBtn = document.getElementById('cmd-palette-close');
    const triggerBtn = document.getElementById('btn-cmd-palette');
    const scopesEl = document.getElementById('cmd-palette-scopes');
    const resultsEl = document.getElementById('cmd-palette-results');
    if (!modal || !input) return;

    triggerBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      openCommandPalette();
    });
    document.getElementById('btn-mobile-search')?.addEventListener('click', (e) => {
      e.preventDefault();
      openCommandPalette();
    });
    closeBtn?.addEventListener('click', closeCommandPalette);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeCommandPalette();
    });

    const debouncedRender = debounce(() => {
      state.cmdPalette.activeIdx = 0;
      renderCommandPaletteResults();
    }, 70);

    input.addEventListener('input', (e) => {
      state.cmdPalette.query = e.target.value;
      debouncedRender();
    });

    scopesEl?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cmd-scope]');
      if (!chip) return;
      state.cmdPalette.scope = chip.dataset.cmdScope || 'all';
      state.cmdPalette.activeIdx = 0;
      scopesEl.querySelectorAll('.cmd-scope-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderCommandPaletteResults();
      input.focus();
    });

    resultsEl?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-cmd-idx]');
      if (!row) return;
      const idx = Number(row.dataset.cmdIdx);
      executeCommandPaletteItem(state.cmdPalette.items[idx]);
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (state.cmdPalette.open) closeCommandPalette();
        else openCommandPalette();
        return;
      }
      if (!state.cmdPalette.open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCommandPalette();
        return;
      }
      const items = state.cmdPalette.items || [];
      if (items.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.cmdPalette.activeIdx = (state.cmdPalette.activeIdx + 1) % items.length;
        renderCommandPaletteResults();
        resultsEl?.querySelector('.cmd-result-item.is-active')?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.cmdPalette.activeIdx = (state.cmdPalette.activeIdx - 1 + items.length) % items.length;
        renderCommandPaletteResults();
        resultsEl?.querySelector('.cmd-result-item.is-active')?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        executeCommandPaletteItem(items[state.cmdPalette.activeIdx]);
      }
    });
  }

  function setMobilePassageView(viewName) {
    const ws = document.getElementById('passage-workspace');
    const tabs = document.getElementById('mobile-passage-view-tabs');
    if (!ws || !tabs) return;
    const valid = viewName || 'reader';
    ws.setAttribute('data-mobile-view', valid);
    tabs.querySelectorAll('.mobile-view-tab').forEach((btn) => {
      const isAct = btn.dataset.mpview === valid;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
  }

  function initMobileWorkspaceTabs() {
    // Reading / Listening mobile 1-tap switcher
    const mpTabs = document.getElementById('mobile-passage-view-tabs');
    if (mpTabs) {
      mpTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('.mobile-view-tab[data-mpview]');
        if (!btn) return;
        const target = btn.dataset.mpview;
        setMobilePassageView(target);
        if (target !== 'reader' && state.passageSubTab !== target) {
          state.passageSubTab = target;
          renderPassageDetail();
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // Writing mobile 1-tap switcher
    const mwTabs = document.getElementById('mobile-writing-view-tabs');
    const wWs = document.getElementById('writing-workspace');
    if (mwTabs && wWs) {
      mwTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('.mobile-view-tab[data-mwview]');
        if (!btn) return;
        const target = btn.dataset.mwview;
        wWs.setAttribute('data-mobile-view', target);
        mwTabs.querySelectorAll('.mobile-view-tab').forEach((b) => {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-selected', String(isAct));
        });
        if (target === 'sample' || target === 'practice') {
          if (state.writingSubTab !== target) {
            state.writingSubTab = target;
            const item = state.writingById.get(state.selectedWritingId);
            if (item) renderWritingDetail(item);
          }
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // Speaking mobile 1-tap switcher
    const msTabs = document.getElementById('mobile-speaking-view-tabs');
    const sWs = document.getElementById('speaking-workspace');
    if (msTabs && sWs) {
      msTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('.mobile-view-tab[data-msview]');
        if (!btn) return;
        const target = btn.dataset.msview;
        sWs.setAttribute('data-mobile-view', target);
        msTabs.querySelectorAll('.mobile-view-tab').forEach((b) => {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-selected', String(isAct));
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  }

  function initReaderMoreSheet() {
    const trigger = document.getElementById('btn-reader-more');
    const sheet = document.getElementById('reader-more-sheet');
    const backdrop = document.getElementById('reader-more-backdrop');
    const closeBtn = document.getElementById('reader-more-close');
    if (!trigger || !sheet || !backdrop) return;

    const syncSheetStates = () => {
      const p = state.passagesById.get(state.selectedPassageId);
      const isL = p && String(p.skill || '').toLowerCase() === 'listening';
      const hasAudio = Boolean(isL && (p.has_audio || p.audio));

      const setRow = (rowId, stateId, visible, isOn, labelOn, labelOff) => {
        const row = document.getElementById(rowId);
        const st = document.getElementById(stateId);
        if (row) row.classList.toggle('hidden', !visible);
        if (row) row.classList.toggle('is-on', Boolean(isOn));
        if (st) st.textContent = isOn ? labelOn : labelOff;
      };

      const hlRow = sheet.querySelector('[data-rms-proxy="toggle-reader-highlight"]');
      const hlSt = document.getElementById('rms-state-hl');
      if (hlRow) hlRow.classList.toggle('is-on', Boolean(state.highlightReaderVocab));
      if (hlSt) hlSt.textContent = state.highlightReaderVocab ? 'Bật' : 'Tắt';

      setRow('rms-row-transcript', 'rms-state-transcript', Boolean(isL), state.hideTranscriptText, 'Đang ẩn', 'Đang hiện');
      setRow('rms-row-loop', 'rms-state-loop', hasAudio, state.audio.loopSentence, 'Bật', 'Tắt');
      setRow('rms-row-autoscroll', 'rms-state-autoscroll', hasAudio, state.audio.autoScroll, 'Bật', 'Tắt');
      const playMarkedBtn = document.getElementById('audio-btn-play-marked');
      const showMarked = Boolean(hasAudio && playMarkedBtn && !playMarkedBtn.classList.contains('hidden'));
      setRow('rms-row-play-marked', 'rms-state-play-marked', showMarked, state.playMarkedOnly, 'Đang lặp', 'Tắt');
    };

    const closeSheet = () => {
      sheet.classList.add('hidden');
      backdrop.classList.add('hidden');
      trigger.setAttribute('aria-expanded', 'false');
    };

    const openSheet = () => {
      syncSheetStates();
      sheet.classList.remove('hidden');
      backdrop.classList.remove('hidden');
      trigger.setAttribute('aria-expanded', 'true');
    };

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sheet.classList.contains('hidden')) openSheet();
      else closeSheet();
    });
    backdrop.addEventListener('click', closeSheet);
    closeBtn?.addEventListener('click', closeSheet);

    sheet.addEventListener('click', (e) => {
      const item = e.target.closest('[data-rms-proxy]');
      if (!item) return;
      const targetId = item.dataset.rmsProxy;
      const targetEl = document.getElementById(targetId);
      if (targetEl) targetEl.click();
      setTimeout(syncSheetStates, 20);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !sheet.classList.contains('hidden')) {
        e.preventDefault();
        closeSheet();
      }
    });
  }

  function initScrollTopBtn() {
    const btn = document.getElementById('btn-scroll-top');
    if (!btn) return;
    let scrollRaf = 0;
    window.addEventListener(
      'scroll',
      () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          btn.classList.toggle('hidden', window.scrollY < 450);
        });
      },
      { passive: true }
    );
    btn.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  function initSettingsMenu() {
    const btn = document.getElementById('btn-settings-menu');
    const pop = document.getElementById('settings-menu-popover');
    if (!btn || !pop) return;
    const close = () => {
      pop.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = pop.classList.contains('hidden');
      pop.classList.toggle('hidden', !willOpen);
      btn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !btn.contains(e.target)) {
        close();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.classList.contains('hidden')) close();
    });
    pop.querySelectorAll('#btn-export, #btn-import').forEach((el) => {
      el.addEventListener('click', close);
    });
  }

  // =========================================================
  // GEMINI AI TUTOR (AUTO-CONTEXT + STREAMING + HYBRID PROXY/BYOK)
  // =========================================================
  const AI_KEY_STORAGE = 'ielts_kb_gemini_key_v1';
  const AI_MODEL_STORAGE = 'ielts_kb_gemini_model_v1';
  const AI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
  const aiState = {
    open: false,
    serverConfigured: false,
    model: localStorage.getItem(AI_MODEL_STORAGE) || AI_DEFAULT_MODEL,
    selectedText: '',
    streaming: false,
    abortCtrl: null,
    historyByCtx: new Map(), // contextId -> [{ role: 'user'|'model', text: string }]
    hydrateHistory: null,
    rerender: null,
  };

  function syncAiDrawerIfOpen() {
    if (typeof aiState !== 'undefined' && aiState.open && !aiState.streaming && aiState.rerender) {
      aiState.rerender();
    }
  }

  function hydrateAiHistoryFromStorage() {
    aiState.historyByCtx.clear();
    const raw = loadJsonStorageObj(AI_HISTORY_STORAGE);
    for (const [ctxId, list] of Object.entries(raw)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const clean = list
        .filter((m) => m && !m.isError && (m.role === 'user' || m.role === 'model') && ((typeof m.text === 'string' && m.text.trim()) || (Array.isArray(m.steps) && m.steps.length > 0)))
        .slice(-40)
        .map((m) => ({
          role: m.role,
          text: typeof m.text === 'string' ? m.text : '',
          steps: Array.isArray(m.steps) ? m.steps.map((s) => ({ ok: Boolean(s.ok), summary: String(s.summary || '') })) : [],
          isError: false,
          streaming: false,
        }));
      if (clean.length > 0) aiState.historyByCtx.set(ctxId, clean);
    }
  }
  aiState.hydrateHistory = hydrateAiHistoryFromStorage;

  function persistAiHistory({ syncServer = true } = {}) {
    const out = {};
    // Keep at most 150 most recent lesson threads, 40 clean messages each (never persist error boxes)
    const entries = Array.from(aiState.historyByCtx.entries());
    const startIdx = Math.max(0, entries.length - 150);
    for (let i = startIdx; i < entries.length; i++) {
      const [ctxId, list] = entries[i];
      if (!Array.isArray(list) || list.length === 0) continue;
      const clean = list
        .filter((m) => m && !m.streaming && !m.isError && ((typeof m.text === 'string' && m.text.trim()) || (Array.isArray(m.steps) && m.steps.length > 0)))
        .slice(-40)
        .map((m) => {
          const item = { role: m.role, text: typeof m.text === 'string' ? m.text : '' };
          if (Array.isArray(m.steps) && m.steps.length > 0) {
            item.steps = m.steps.map((s) => ({ ok: Boolean(s.ok), summary: String(s.summary || '') }));
          }
          return item;
        });
      if (clean.length > 0) out[ctxId] = clean;
    }
    const keys = Object.keys(out);
    while (true) {
      try {
        localStorage.setItem(AI_HISTORY_STORAGE, JSON.stringify(out));
        break;
      } catch (_) {
        // If localStorage is nearly full, drop oldest chat thread and retry
        if (keys.length === 0) break;
        delete out[keys.shift()];
      }
    }
    if (syncServer) scheduleServerSync();
  }

  function getSavedGeminiKey() {
    try { return (localStorage.getItem(AI_KEY_STORAGE) || '').trim(); } catch (_) { return ''; }
  }

  function renderAiMarkdown(md) {
    const raw = String(md || '')
      .replace(/\$\\(?:rightarrow|to)\$/g, '→')
      .replace(/\$\\leftarrow\$/g, '←')
      .replace(/\$\\leftrightarrow\$/g, '↔')
      .replace(/\$\\Rightarrow\$/g, '⇒')
      .replace(/\$\\approx\$/g, '≈')
      .replace(/\$\\times\$/g, '×')
      .replace(/\\(?:rightarrow|to)\b/g, '→')
      .replace(/\\leftarrow\b/g, '←')
      .replace(/\\leftrightarrow\b/g, '↔')
      .replace(/\\Rightarrow\b/g, '⇒');
    const esc = escapeHtml(raw);
    const lines = esc.split(/\r?\n/);
    const out = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    };

    const fmtInline = (s) =>
      s
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        closeLists();
        const tag = hMatch[1].length <= 2 ? 'h3' : 'h4';
        out.push(`<${tag}>${fmtInline(hMatch[2])}</${tag}>`);
        continue;
      }
      if (trimmed.startsWith('&gt; ')) {
        closeLists();
        out.push(`<blockquote>${fmtInline(trimmed.slice(5))}</blockquote>`);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${fmtInline(ulMatch[1])}</li>`);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push(`<li>${fmtInline(olMatch[1])}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${fmtInline(trimmed)}</p>`);
    }
    closeLists();
    return out.join('');
  }

  function getSavedAiProfile() {
    try { return (localStorage.getItem(AI_PROFILE_STORAGE) || '').trim(); } catch (_) { return ''; }
  }

  // =========================================================
  // AI AGENT TOOLS (PART 1: LESSON NAV + PART 2: LISTENING AUDIO CONTROL)
  // =========================================================
  const AI_AGENT_TOOLS = [
    {
      functionDeclarations: [
        {
          name: 'open_lesson',
          description:
            'Mở một bài học IELTS Cambridge (Reading, Listening, Writing hoặc Speaking) theo cuốn sách, test, phần, chủ đề hoặc trạng thái chưa làm; có thể tự phát âm thanh ngay nếu là Listening.',
          parameters: {
            type: 'OBJECT',
            properties: {
              skill: {
                type: 'STRING',
                description: 'Kỹ năng muốn mở: reading, listening, writing, hoặc speaking.',
                enum: ['reading', 'listening', 'writing', 'speaking'],
              },
              book: {
                type: 'INTEGER',
                description: 'Số cuốn Cambridge từ 1 đến 21 (bỏ trống nếu người dùng không nêu cụ thể).',
              },
              test: {
                type: 'INTEGER',
                description: 'Số Test từ 1 đến 4 (mặc định 1 nếu người dùng chỉ nêu cuốn và phần).',
              },
              part: {
                type: 'INTEGER',
                description: 'Số Passage (Reading 1-3), Part (Listening 1-4 / Speaking 1-3), hoặc Task (Writing 1-2).',
              },
              topic: {
                type: 'STRING',
                description: 'Chủ đề tiếng Anh hoặc từ khóa tên bài (ví dụ: Environment, Technology, Health, Education).',
              },
              uncompleted_only: {
                type: 'BOOLEAN',
                description: 'true nếu người dùng muốn mở 1 bài chưa học / chưa hoàn thành.',
              },
              auto_play: {
                type: 'BOOLEAN',
                description: 'true nếu người dùng muốn tự động phát âm thanh ngay khi mở bài Listening.',
              },
            },
            required: ['skill'],
          },
        },
        {
          name: 'open_screen',
          description: 'Chuyển sang một màn hình chính của web 10.Ielts (mục lục Cambridge, Kho Chủ đề, Writing, Speaking, Ôn tập SRS, Câu cần ôn) hoặc mở mục lục 1 cuốn sách cụ thể.',
          parameters: {
            type: 'OBJECT',
            properties: {
              screen: {
                type: 'STRING',
                enum: ['cambridge', 'topics', 'writing', 'speaking', 'review_srs', 'review_sentences'],
                description: 'Tên màn hình cần chuyển đến.',
              },
              book: {
                type: 'INTEGER',
                description: 'Nếu screen là cambridge và muốn mở mục lục một cuốn cụ thể (1-21).',
              },
            },
            required: ['screen'],
          },
        },
        {
          name: 'control_audio',
          description:
            'Điều khiển trình phát âm thanh Listening hiện tại: phát, dừng, tua, chỉnh tốc độ, bật/tắt lặp câu, ẩn/hiện transcript, nhảy câu trước/sau, hoặc lưu câu đang nghe vào Câu cần ôn.',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: [
                  'play',
                  'pause',
                  'toggle',
                  'seek_relative',
                  'set_speed',
                  'toggle_loop',
                  'set_loop',
                  'hide_transcript',
                  'show_transcript',
                  'toggle_transcript',
                  'bookmark_sentence',
                  'prev_sentence',
                  'next_sentence',
                  'replay_sentence',
                ],
                description: 'Hành động điều khiển audio.',
              },
              seconds: {
                type: 'NUMBER',
                description: 'Số giây tua tương đối cho seek_relative (âm để tua lùi, dương để tua tới, vd: -10 hoặc 15).',
              },
              speed: {
                type: 'NUMBER',
                description: 'Tốc độ phát cho set_speed (từ 0.5 đến 2.0, vd: 0.75, 0.8, 1.0, 1.25).',
              },
              enabled: {
                type: 'BOOLEAN',
                description: 'Bật (true) hoặc tắt (false) cho set_loop.',
              },
            },
            required: ['action'],
          },
        },
        {
          name: 'manage_vocab',
          description:
            'Quản lý từ vựng và SRS hàng loạt: lưu từ vào mục Ôn tập SRS (★ Lưu ý), bỏ lưu, đánh dấu Đã thuộc, gắn ghi chú mẹo nhớ tiếng Việt, hoặc liệt kê danh sách từ vựng B2/C1/C2 chưa thuộc của bài đang mở.',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['flag_srs', 'unflag_srs', 'mark_mastered', 'unmark_mastered', 'set_note', 'list_passage_vocab'],
                description: 'Thao tác cần thực hiện trên từ vựng.',
              },
              words: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Danh sách các từ tiếng Anh hoặc phrasal verbs cần thao tác (ví dụ: ["amass", "warrant"]).',
              },
              notes: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Mẹo nhớ / ghi chú tiếng Việt tương ứng với từng từ trong mảng words (tùy chọn).',
              },
              cefr: {
                type: 'STRING',
                enum: ['all', 'B1', 'B2', 'C1', 'C2'],
                description: 'Lọc trình độ CEFR khi dùng list_passage_vocab.',
              },
              limit: {
                type: 'INTEGER',
                description: 'Số lượng từ tối đa trả về khi dùng list_passage_vocab (mặc định 15).',
              },
            },
            required: ['action'],
          },
        },
        {
          name: 'control_workspace',
          description:
            'Điều khiển phòng thi & công cụ bài học: bật/tắt Toàn màn hình, chạy/dừng/đặt lại đồng hồ làm bài, bật/tắt Chế độ Gợi ý (Guided Mode), chấm điểm bài làm, hiện giải thích, dóng & tô sáng dẫn chứng trong bài đọc, đánh dấu hoàn thành bài, đổi giao diện Sáng/Tối.',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: [
                  'enter_fullscreen',
                  'exit_fullscreen',
                  'start_timer',
                  'pause_timer',
                  'reset_timer',
                  'set_guided_mode',
                  'grade_quiz',
                  'show_explanations',
                  'locate_evidence',
                  'mark_passage_done',
                  'set_theme',
                ],
                description: 'Hành động điều khiển không gian học.',
              },
              minutes: {
                type: 'INTEGER',
                description: 'Số phút đồng hồ đếm ngược cho start_timer (ví dụ: 20, 30, 40, 60; hoặc 0 để đếm xuôi).',
              },
              enabled: {
                type: 'BOOLEAN',
                description: 'true/false cho set_guided_mode hoặc mark_passage_done.',
              },
              query: {
                type: 'STRING',
                description: 'Từ khóa, cụm từ hoặc số câu hỏi (ví dụ: "inheritance" hoặc "Q7") cho locate_evidence.',
              },
              theme: {
                type: 'STRING',
                enum: ['light', 'dark'],
                description: 'Chế độ giao diện cho set_theme.',
              },
            },
            required: ['action'],
          },
        },
        {
          name: 'get_study_progress',
          description:
            'Đọc thống kê tiến độ học tập thật của người dùng từ progress.json (số từ đã thuộc, số từ SRS đến hạn kèm ví dụ, số câu cần ôn, số bài đã hoàn thành, điểm các bài gần đây, số bài Writing/Speaking đã luyện) để phân tích điểm yếu và lập kế hoạch học.',
          parameters: {
            type: 'OBJECT',
            properties: {
              detail_level: {
                type: 'STRING',
                enum: ['summary', 'detailed'],
                description: 'Mức độ chi tiết dữ liệu trả về.',
              },
            },
          },
        },
        {
          name: 'search_cambridge_kb',
          description:
            'Tra cứu chéo toàn bộ kho dữ liệu 21 cuốn Cambridge (16.109 từ vựng & collocations, 588 bài Reading/Listening, kho Paraphrase) để tìm từ xuất hiện ở đề nào, cách paraphrase hoặc tìm bài theo chủ đề.',
          parameters: {
            type: 'OBJECT',
            properties: {
              query: {
                type: 'STRING',
                description: 'Từ tiếng Anh, cụm từ, nghĩa tiếng Việt hoặc chủ đề cần tra cứu.',
              },
              scope: {
                type: 'STRING',
                enum: ['all', 'vocab', 'passages', 'paraphrases'],
                description: 'Phạm vi tra cứu (mặc định all).',
              },
              cefr: {
                type: 'STRING',
                enum: ['all', 'B1', 'B2', 'C1', 'C2'],
                description: 'Lọc trình độ CEFR (tùy chọn).',
              },
              limit: {
                type: 'INTEGER',
                description: 'Số kết quả tối đa mỗi nhóm (mặc định 8).',
              },
            },
            required: ['query'],
          },
        },
        {
          name: 'edit_user_draft',
          description:
            'Chèn, thêm hoặc cập nhật trực tiếp nội dung vào ô Tự viết Writing hoặc ô Ghi chú Speaking đang mở của người dùng (tự động lưu và có nút Hoàn tác Undo).',
          parameters: {
            type: 'OBJECT',
            properties: {
              target: {
                type: 'STRING',
                enum: ['writing_draft', 'speaking_note'],
                description: 'Ô cần ghi nội dung: writing_draft (Tự viết Writing) hoặc speaking_note (Ghi chú Speaking).',
              },
              mode: {
                type: 'STRING',
                enum: ['replace', 'append', 'prepend'],
                description: 'replace (thay thế toàn bộ), append (thêm vào cuối), hoặc prepend (chèn vào đầu).',
              },
              content: {
                type: 'STRING',
                description: 'Nội dung văn bản cần ghi vào ô.',
              },
            },
            required: ['target', 'mode', 'content'],
          },
        },
      ],
    },
  ];

  const aiUndoRegistry = new Map();
  let aiUndoSeq = 0;
  function registerAiUndo(fn) {
    const id = `undo_${Date.now()}_${++aiUndoSeq}`;
    aiUndoRegistry.set(id, fn);
    if (aiUndoRegistry.size > 40) {
      const oldest = aiUndoRegistry.keys().next().value;
      if (oldest) aiUndoRegistry.delete(oldest);
    }
    return id;
  }

  function findVocabEntryByWord(rawWord) {
    const clean = String(rawWord || '').trim().toLowerCase();
    if (!clean) return null;
    const direct =
      state.entriesByKey.get(`vocab|${clean}`) ||
      state.entriesByKey.get(`phrasal_verb|${clean}`);
    if (direct) return direct;
    // Lazy O(1) word-lowercase index (avoids scanning 16k+ entries per lookup)
    if (!state.entriesByWordLower || state.entriesByWordLower.size === 0) {
      const m = new Map();
      for (let i = 0; i < state.allEntries.length; i++) {
        const e = state.allEntries[i];
        const term = String(e.word || e.phrase || '').trim().toLowerCase();
        if (term && !m.has(term)) m.set(term, e);
      }
      state.entriesByWordLower = m;
    }
    return state.entriesByWordLower.get(clean) || null;
  }

  async function executeAiAgentTool(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

    if (name === 'open_screen') {
      const scr = String(args.screen || 'cambridge');
      if (scr === 'review_srs' || scr === 'review_sentences') {
        state.reviewSubTab = scr === 'review_sentences' ? 'sentences' : 'vocab_srs';
        if (state.reviewSubTab === 'vocab_srs') state.srs.queueDirty = true;
        state.dirtyScreens.bookmarks = true;
        switchScreen('bookmarks', true);
        const msg = scr === 'review_sentences' ? 'Đã chuyển sang mục Ôn tập → Câu cần ôn.' : 'Đã chuyển sang mục Ôn tập → Từ vựng SRS.';
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (scr === 'cambridge') {
        const b = Number(args.book);
        state.selectedPassageId = null;
        if (Number.isFinite(b) && b >= 1 && b <= 21) {
          state.selectedBook = b;
          state.selectedTest = 1;
          state.dirtyScreens.cambridge = true;
          switchScreen('cambridge', true);
          const msg = `Đã mở mục lục Cambridge ${b}.`;
          showToast(msg);
          return { ok: true, summary: msg };
        }
        state.selectedBook = null;
        state.dirtyScreens.cambridge = true;
        switchScreen('cambridge', true);
        showToast('Đã mở Mục lục Cambridge (1–21).');
        return { ok: true, summary: 'Đã mở Mục lục Cambridge (1–21).' };
      }
      if (scr === 'writing') {
        state.selectedWritingId = null;
        switchScreen('writing', true);
        showToast('Đã mở kho IELTS Writing.');
        return { ok: true, summary: 'Đã mở kho IELTS Writing.' };
      }
      if (scr === 'speaking') {
        state.selectedSpeakingId = null;
        switchScreen('speaking', true);
        showToast('Đã mở kho IELTS Speaking.');
        return { ok: true, summary: 'Đã mở kho IELTS Speaking.' };
      }
      switchScreen('topics', true);
      showToast('Đã mở Kho Chủ đề.');
      return { ok: true, summary: 'Đã mở Kho Chủ đề.' };
    }

    if (name === 'open_lesson') {
      const skill = String(args.skill || 'listening').toLowerCase();
      const book = Number(args.book) || 0;
      const test = Number(args.test) || (book ? 1 : 0);
      const part = Number(args.part) || 0;
      const topicQ = normalizeText(args.topic || '');
      const uncompletedOnly = Boolean(args.uncompleted_only);
      const autoPlay = Boolean(args.auto_play);

      if (skill === 'writing') {
        await ensureWritingLoaded();
        let list = (state.writingItems || []).slice();
        if (book) list = list.filter((w) => w.book === book);
        if (test) list = list.filter((w) => w.test === test);
        if (part) list = list.filter((w) => w.task === part);
        if (topicQ) {
          const hit = list.filter((w) =>
            normalizeText(`${w.title} ${w.question_type || ''} ${(w.prompt || []).join(' ')}`).includes(topicQ)
          );
          if (hit.length > 0) list = hit;
        }
        if (list.length === 0) return { ok: false, summary: 'Không tìm thấy đề Writing phù hợp.' };
        const picked = list[0];
        openWritingTask(picked.id, 'sample');
        const msg = `Đã mở Cam ${picked.book} • Test ${picked.test} • Writing Task ${picked.task} — ${picked.title}.`;
        showToast(msg);
        return { ok: true, summary: msg };
      }

      if (skill === 'speaking') {
        await ensureSpeakingLoaded();
        let list = (state.speakingItems || []).slice();
        if (book) list = list.filter((s) => s.book === book);
        if (test) list = list.filter((s) => s.test === test);
        if (part) list = list.filter((s) => s.part === part);
        if (topicQ) {
          const hit = list.filter((s) => normalizeText(`${s.title} ${(s.sections || []).map((x) => x.heading).join(' ')}`).includes(topicQ));
          if (hit.length > 0) list = hit;
        }
        if (list.length === 0) return { ok: false, summary: 'Không tìm thấy đề Speaking phù hợp.' };
        const picked = list[0];
        openSpeakingPart(picked.id);
        const msg = `Đã mở Cam ${picked.book} • Test ${picked.test} • Speaking Part ${picked.part} — ${picked.title}.`;
        showToast(msg);
        return { ok: true, summary: msg };
      }

      // Reading or Listening
      let list = (state.db?.passages || []).filter((p) => String(p.skill || '').toLowerCase() === skill);
      if (book) list = list.filter((p) => p.book === book);
      if (test) list = list.filter((p) => p.test === test);
      if (part) {
        list = list.filter((p) => Number(String(p.part || '').replace(/\D+/g, '')) === part);
      }
      if (topicQ) {
        const hit = list.filter((p) => normalizeText(`${p.title} ${(p.topics || []).join(' ')}`).includes(topicQ));
        if (hit.length > 0) list = hit;
      }
      if (uncompletedOnly || (!book && !test && !part)) {
        const undone = list.filter((p) => !state.progress.completedPassages.has(p.id));
        if (undone.length > 0) list = undone;
      }
      if (list.length === 0) {
        return { ok: false, summary: `Không tìm thấy bài ${skill === 'listening' ? 'Listening' : 'Reading'} khớp yêu cầu.` };
      }
      // Prefer newest book if user didn't specify a book
      if (!book) {
        list = list.slice().sort((a, b) => (b.book !== a.book ? b.book - a.book : a.test - b.test));
      }
      const picked = list[0];
      jumpToPassage(picked.id, 'vocab');
      const fullP = await ensurePassageLoaded(picked.id);

      let playNote = '';
      if (skill === 'listening' && autoPlay && fullP && fullP.audio) {
        syncListeningAudioBar(fullP);
        const audioEl = document.getElementById('listening-audio-el');
        if (audioEl) {
          try {
            await audioEl.play();
            playNote = ' và đã bắt đầu phát âm thanh';
          } catch (_) {
            playNote = ' (hãy bấm nút ▶ nếu trình duyệt chặn tự phát)';
          }
        }
      }
      const label = `Cam ${picked.book} • Test ${picked.test} • ${skill === 'listening' ? 'Listening' : 'Reading'} ${picked.part} — ${picked.title}`;
      const msg = `Đã mở ${label}${playNote}.`;
      showToast(msg);
      return { ok: true, summary: msg };
    }

    if (name === 'control_audio') {
      const action = String(args.action || '').toLowerCase();
      const audioEl = document.getElementById('listening-audio-el');
      const curPassage = state.selectedPassageId ? state.passagesById.get(state.selectedPassageId) : null;
      const isListeningOpen = curPassage && String(curPassage.skill || '').toLowerCase() === 'listening';

      if (action === 'hide_transcript' || action === 'show_transcript' || action === 'toggle_transcript') {
        if (!curPassage) return { ok: false, summary: 'Chưa mở bài nghe nào để ẩn/hiện transcript.' };
        state.hideTranscriptText =
          action === 'hide_transcript' ? true : action === 'show_transcript' ? false : !state.hideTranscriptText;
        renderPassageReader(curPassage);
        const msg = state.hideTranscriptText ? 'Đã ẩn chữ transcript để bạn luyện nghe chay.' : 'Đã hiện lại chữ transcript.';
        showToast(msg);
        return { ok: true, summary: msg };
      }

      if (action === 'bookmark_sentence') {
        if (!isListeningOpen) return { ok: false, summary: 'Hãy mở một bài Listening trước khi lưu câu đang nghe.' };
        bookmarkCurrentListeningSentence();
        return { ok: true, summary: 'Đã lưu/bỏ lưu câu đang nghe vào mục Câu cần ôn.' };
      }

      if (!audioEl || (!audioEl.src && !isListeningOpen)) {
        return { ok: false, summary: 'Hiện chưa có file âm thanh Listening nào đang mở.' };
      }
      if (isListeningOpen && curPassage.audio && state.audio.passageId !== curPassage.id) {
        syncListeningAudioBar(curPassage);
      }

      if (action === 'play') {
        try {
          await audioEl.play();
          showToast('▶ Đang phát âm thanh.');
          return { ok: true, summary: 'Đã bắt đầu phát âm thanh.' };
        } catch (_) {
          return { ok: false, summary: 'Trình duyệt chặn tự phát — hãy bấm nút ▶ 1 lần.' };
        }
      }
      if (action === 'pause') {
        audioEl.pause();
        showToast('⏸ Đã tạm dừng âm thanh.');
        return { ok: true, summary: 'Đã dừng phát âm thanh.' };
      }
      if (action === 'toggle') {
        if (audioEl.paused) {
          try { await audioEl.play(); } catch (_) {}
          return { ok: true, summary: 'Đã tiếp tục phát âm thanh.' };
        }
        audioEl.pause();
        return { ok: true, summary: 'Đã tạm dừng âm thanh.' };
      }
      if (action === 'seek_relative') {
        const delta = Number(args.seconds);
        const step = Number.isFinite(delta) ? delta : -5;
        const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : (audioEl.currentTime || 0) + Math.max(0, step);
        audioEl.currentTime = Math.min(dur, Math.max(0, (audioEl.currentTime || 0) + step));
        const msg = step < 0 ? `Đã tua lùi ${Math.abs(step)} giây.` : `Đã tua tới ${step} giây.`;
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'set_speed') {
        const rawSpd = Number(args.speed);
        const spd = Number.isFinite(rawSpd) ? Math.min(2, Math.max(0.5, rawSpd)) : 1;
        audioEl.playbackRate = spd;
        const speedSel = document.getElementById('audio-speed-select');
        if (speedSel) {
          const match = Array.from(speedSel.options).find((o) => Math.abs(Number(o.value) - spd) < 0.06);
          if (match) speedSel.value = match.value;
        }
        const msg = `Đã chỉnh tốc độ phát thành ${spd}x.`;
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'toggle_loop' || action === 'set_loop') {
        state.audio.loopSentence = action === 'set_loop' ? Boolean(args.enabled) : !state.audio.loopSentence;
        const loopBtn = document.getElementById('audio-btn-loop');
        if (loopBtn) loopBtn.classList.toggle('is-active', state.audio.loopSentence);
        const msg = state.audio.loopSentence ? 'Đã bật chế độ lặp lại câu hiện tại.' : 'Đã tắt lặp câu.';
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'prev_sentence' || action === 'next_sentence' || action === 'replay_sentence') {
        if (!isListeningOpen || !Array.isArray(curPassage.audio_sync) || curPassage.audio_sync.length === 0) {
          return { ok: false, summary: 'Bài nghe này chưa có dữ liệu đồng bộ từng câu.' };
        }
        const curIdx = Math.max(0, state.audio.activeSyncIdx);
        const nextIdx =
          action === 'replay_sentence'
            ? curIdx
            : action === 'prev_sentence'
              ? Math.max(0, curIdx - 1)
              : Math.min(curPassage.audio_sync.length - 1, curIdx + 1);
        playSyncedSentence(nextIdx, true);
        const labelMap = {
          replay_sentence: 'Đã phát lặp lại câu hiện tại.',
          prev_sentence: 'Đã lùi về câu trước và phát.',
          next_sentence: 'Đã nhảy sang câu tiếp theo và phát.',
        };
        return { ok: true, summary: labelMap[action] };
      }
      return { ok: false, summary: `Không nhận diện được lệnh audio "${action}".` };
    }

    // #3: Bulk Vocab & SRS Manager
    if (name === 'manage_vocab') {
      const action = String(args.action || '');
      const cefrFilter = String(args.cefr || 'all').toUpperCase();
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 15));

      if (action === 'list_passage_vocab') {
        const p = state.selectedPassageId ? state.passagesById.get(state.selectedPassageId) : null;
        if (!p) return { ok: false, summary: 'Chưa mở bài Reading/Listening nào để liệt kê từ vựng.' };
        const cefrRank = { C2: 4, C1: 3, B2: 2, B1: 1 };
        let list = state.allEntries.filter((e) => (e.occurrences || []).some((o) => o.passage_id === p.id));
        if (cefrFilter !== 'ALL') {
          list = list.filter((e) => String(e.cefr || '').toUpperCase() === cefrFilter);
        }
        list = list
          .filter((e) => !isEntryMastered(e.type, e.key))
          .sort((a, b) => (cefrRank[b.cefr] || 0) - (cefrRank[a.cefr] || 0) || (b.occurrences?.length || 0) - (a.occurrences?.length || 0))
          .slice(0, limit);
        const rows = list.map((e) => ({
          word: e.word || e.phrase,
          type: e.type,
          cefr: e.cefr,
          pos: e.pos || '',
          meaning_vi: e.meaning_vi || '',
          flagged_srs: isEntryFlagged(e.type, e.key),
          freq_passages: e.occurrences?.length || 1,
        }));
        return {
          ok: true,
          needsFollowUp: true,
          summary: `Đã đọc ${rows.length} từ chưa thuộc (${cefrFilter === 'ALL' ? 'B1–C2' : cefrFilter}) của bài đang mở.`,
          data: { passage: `Cam ${p.book} T${p.test} ${p.part}`, count: rows.length, vocab: rows },
        };
      }

      const rawWords = Array.isArray(args.words) ? args.words : [];
      const rawNotes = Array.isArray(args.notes) ? args.notes : [];
      if (rawWords.length === 0) {
        return { ok: false, summary: 'Chưa có danh sách từ vựng cần thao tác.' };
      }

      const matched = [];
      const notFound = [];
      const prevSnap = [];

      for (let i = 0; i < rawWords.length; i++) {
        const w = String(rawWords[i] || '').trim();
        const entry = findVocabEntryByWord(w);
        if (!entry) {
          notFound.push(w);
          continue;
        }
        const fullKey = `${entry.type}|${entry.key}`;
        const flagSet = entry.type === 'phrasal_verb' ? state.progress.flaggedPhrasalVerbs : state.progress.flaggedVocab;
        const mastSet = entry.type === 'phrasal_verb' ? state.progress.masteredPhrasalVerbs : state.progress.masteredVocab;
        prevSnap.push({
          entry,
          fullKey,
          wasFlagged: flagSet.has(entry.key),
          wasMastered: mastSet.has(entry.key),
          prevNote: state.progress.vocabNotes?.[fullKey],
        });

        if (action === 'flag_srs') {
          flagSet.add(entry.key);
          if (rawNotes[i] && String(rawNotes[i]).trim()) {
            if (!state.progress.vocabNotes) state.progress.vocabNotes = {};
            state.progress.vocabNotes[fullKey] = String(rawNotes[i]).trim();
          }
        } else if (action === 'unflag_srs') {
          flagSet.delete(entry.key);
        } else if (action === 'mark_mastered') {
          mastSet.add(entry.key);
          flagSet.delete(entry.key);
        } else if (action === 'unmark_mastered') {
          mastSet.delete(entry.key);
        } else if (action === 'set_note') {
          if (!state.progress.vocabNotes) state.progress.vocabNotes = {};
          const noteVal = String(rawNotes[i] || rawNotes[0] || '').trim();
          if (noteVal) state.progress.vocabNotes[fullKey] = noteVal;
        }
        matched.push(entry.word || entry.phrase);
      }

      if (matched.length === 0) {
        return {
          ok: false,
          needsFollowUp: true,
          summary: `Không tìm thấy từ nào khớp trong kho 16.109 từ (${notFound.join(', ')}).`,
          data: { notFound },
        };
      }

      state.srs.queueDirty = true;
      state.dirtyScreens.topics = true;
      state.dirtyScreens.cambridge = true;
      state.dirtyScreens.bookmarks = true;
      saveProgress();
      updateHeaderStats();
      if (state.activeScreen === 'cambridge' && state.selectedPassageId) renderPassageDetail();
      else if (state.activeScreen === 'bookmarks') renderBookmarksScreen();

      const undoId = registerAiUndo(() => {
        for (const snap of prevSnap) {
          const flagSet = snap.entry.type === 'phrasal_verb' ? state.progress.flaggedPhrasalVerbs : state.progress.flaggedVocab;
          const mastSet = snap.entry.type === 'phrasal_verb' ? state.progress.masteredPhrasalVerbs : state.progress.masteredVocab;
          if (snap.wasFlagged) flagSet.add(snap.entry.key);
          else flagSet.delete(snap.entry.key);
          if (snap.wasMastered) mastSet.add(snap.entry.key);
          else mastSet.delete(snap.entry.key);
          if (snap.prevNote !== undefined) state.progress.vocabNotes[snap.fullKey] = snap.prevNote;
          else if (state.progress.vocabNotes) delete state.progress.vocabNotes[snap.fullKey];
        }
        state.srs.queueDirty = true;
        saveProgress();
        updateHeaderStats();
        if (state.activeScreen === 'cambridge' && state.selectedPassageId) renderPassageDetail();
        else if (state.activeScreen === 'bookmarks') renderBookmarksScreen();
        showToast('↩ Đã hoàn tác thay đổi từ vựng.');
      });

      const actionLabels = {
        flag_srs: 'Đã lưu vào Ôn tập SRS',
        unflag_srs: 'Đã bỏ khỏi SRS',
        mark_mastered: 'Đã đánh dấu Đã thuộc',
        unmark_mastered: 'Đã bỏ Đã thuộc',
        set_note: 'Đã lưu ghi chú mẹo nhớ cho',
      };
      const summary = `${actionLabels[action] || 'Đã cập nhật'} ${matched.length} từ: ${matched.slice(0, 6).join(', ')}${matched.length > 6 ? '…' : ''}.`;
      showToast(`✓ ${summary}`);
      return {
        ok: true,
        summary,
        undoId,
        data: { updated: matched, notFound },
      };
    }

    // #4: Exam Room, Timer, Grading & Evidence Locator
    if (name === 'control_workspace') {
      const action = String(args.action || '');
      if (action === 'set_theme') {
        const targetTheme = args.theme === 'dark' ? 'dark' : 'light';
        const isDarkNow = document.documentElement.getAttribute('data-theme') === 'dark';
        if ((targetTheme === 'dark') !== isDarkNow) toggleTheme();
        const msg = targetTheme === 'dark' ? 'Đã chuyển sang chế độ Tối (Dark Mode).' : 'Đã chuyển sang chế độ Sáng (Light Mode).';
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'enter_fullscreen') {
        if (!state.studyMode) {
          const btn =
            state.activeScreen === 'writing'
              ? document.getElementById('btn-writing-study-mode')
              : state.activeScreen === 'speaking'
                ? document.getElementById('btn-speaking-study-mode')
                : document.getElementById('btn-study-mode');
          btn?.click();
        }
        return { ok: true, summary: 'Đã bật chế độ Toàn màn hình làm bài.' };
      }
      if (action === 'exit_fullscreen') {
        if (state.studyMode) document.getElementById('btn-exit-study-mode')?.click();
        return { ok: true, summary: 'Đã thoát chế độ Toàn màn hình.' };
      }
      if (action === 'start_timer' || action === 'pause_timer' || action === 'reset_timer') {
        const presetEl = document.getElementById('study-timer-preset');
        const toggleBtn = document.getElementById('study-timer-toggle');
        const resetBtn = document.getElementById('study-timer-reset');
        const wrap = document.getElementById('study-timer');
        if (!toggleBtn || !wrap) {
          return { ok: false, summary: 'Đồng hồ làm bài hiện chỉ khả dụng trong bài Reading/Listening.' };
        }
        if (action === 'reset_timer') {
          resetBtn?.click();
          return { ok: true, summary: 'Đã đặt lại đồng hồ làm bài.' };
        }
        if (action === 'pause_timer') {
          if (wrap.classList.contains('is-running')) toggleBtn.click();
          return { ok: true, summary: 'Đã tạm dừng đồng hồ làm bài.' };
        }
        // start_timer
        const mins = Number(args.minutes);
        if (presetEl && Number.isFinite(mins)) {
          const secVal = String(Math.max(0, Math.round(mins * 60)));
          if (!Array.from(presetEl.options).some((o) => o.value === secVal)) {
            const opt = document.createElement('option');
            opt.value = secVal;
            opt.textContent = mins > 0 ? `${mins}m` : 'Xuôi';
            presetEl.appendChild(opt);
          }
          presetEl.value = secVal;
          presetEl.dispatchEvent(new Event('change'));
        }
        if (!wrap.classList.contains('is-running')) toggleBtn.click();
        const msg = Number.isFinite(mins) && mins > 0 ? `Đã bật đồng hồ đếm ngược ${mins} phút.` : 'Đã bắt đầu chạy đồng hồ làm bài.';
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'set_guided_mode') {
        const p = state.selectedPassageId ? state.passagesById.get(state.selectedPassageId) : null;
        if (!p) return { ok: false, summary: 'Hãy mở một bài Reading/Listening trước khi bật Chế độ Gợi ý.' };
        const want = args.enabled !== undefined ? Boolean(args.enabled) : !state.guidedMode;
        if (state.guidedMode !== want) {
          document.getElementById('btn-toggle-guided-mode')?.click();
        }
        const msg = want ? 'Đã bật Chế độ Gợi ý (Guided Mode) tô sáng vị trí đáp án.' : 'Đã tắt Chế độ Gợi ý.';
        showToast(msg);
        return { ok: true, summary: msg };
      }
      if (action === 'grade_quiz') {
        if (!state.selectedPassageId) return { ok: false, summary: 'Chưa mở bài Reading/Listening nào để chấm điểm.' };
        if (state.passageSubTab !== 'questions') {
          state.passageSubTab = 'questions';
          renderPassageDetail();
        }
        const checkBtn = document.querySelector('#passage-tab-content [data-ji-action="check"]');
        if (!checkBtn) return { ok: false, summary: 'Bài này không có bộ câu hỏi trắc nghiệm tương tác.' };
        checkBtn.click();
        const p = state.passagesById.get(state.selectedPassageId);
        const qState = getQuizState(state.selectedPassageId);
        const wrongNums = [];
        let totalQ = 0;
        let correctQ = 0;
        for (const grp of p?.questions || []) {
          for (const it of grp.items || []) {
            totalQ++;
            const num = String(it.num || '').trim();
            const uVal = String(qState?.answers?.[num] || '').trim();
            if (uVal && checkSingleAnswer(uVal, String(it.answer || ''))) correctQ++;
            else wrongNums.push({ num, user: uVal || '(bỏ trống)', answer: String(it.answer || '') });
          }
        }
        return {
          ok: true,
          needsFollowUp: true,
          summary: `Đã chấm điểm bài làm: ${correctQ}/${totalQ} câu đúng.`,
          data: { correct: correctQ, total: totalQ, wrong: wrongNums.slice(0, 15) },
        };
      }
      if (action === 'show_explanations') {
        if (!state.selectedPassageId) return { ok: false, summary: 'Chưa mở bài Reading/Listening nào.' };
        if (state.passageSubTab !== 'questions') {
          state.passageSubTab = 'questions';
          renderPassageDetail();
        }
        const qState = getQuizState(state.selectedPassageId);
        if (!qState.showExplanations) {
          document.querySelector('#passage-tab-content [data-ji-action="toggle-exp"]')?.click();
        }
        return { ok: true, summary: 'Đã mở toàn bộ giải thích chi tiết cho các câu hỏi.' };
      }
      if (action === 'locate_evidence') {
        const q = String(args.query || '').trim();
        if (!q || !state.selectedPassageId) {
          return { ok: false, summary: 'Cần mở bài Reading/Listening và cung cấp từ khóa hoặc số câu cần dóng.' };
        }
        const qNumMatch = q.match(/^q?\s*(\d+)$/i);
        if (qNumMatch) {
          jumpToGuidedEvidence(qNumMatch[1], '');
          return { ok: true, summary: `Đã cuộn & tô sáng dẫn chứng câu ${qNumMatch[1]} trong bài đọc.` };
        }
        locateInPassage(q);
        return { ok: true, summary: `Đã tìm và tô sáng "${q}" trong bài đọc.` };
      }
      if (action === 'mark_passage_done') {
        const p = state.selectedPassageId ? state.passagesById.get(state.selectedPassageId) : null;
        if (!p) return { ok: false, summary: 'Chưa mở bài học nào.' };
        const want = args.enabled !== undefined ? Boolean(args.enabled) : true;
        if (want) state.progress.completedPassages.add(p.id);
        else state.progress.completedPassages.delete(p.id);
        saveProgress();
        updateHeaderStats();
        renderPassageDetail();
        const msg = want ? `Đã đánh dấu hoàn thành Cam ${p.book} T${p.test} ${p.part}.` : `Đã bỏ đánh dấu hoàn thành.`;
        showToast(msg);
        return { ok: true, summary: msg };
      }
      return { ok: false, summary: `Không nhận diện được thao tác "${action}".` };
    }

    // #5: Real Study Progress & Weakness Analytics
    if (name === 'get_study_progress') {
      const dueList = getDueSrsEntries('due', false);
      const allFlaggedSrs = state.progress.flaggedVocab.size + state.progress.flaggedPhrasalVerbs.size;
      const totalMastered = state.progress.masteredVocab.size + state.progress.masteredPhrasalVerbs.size;
      const allBm = Array.from(state.progress.savedSentences.values());
      const unresolvedBm = allBm.filter((b) => !b.resolved);
      const unresolvedL = unresolvedBm.filter((b) => b.skill === 'listening');
      const unresolvedR = unresolvedBm.filter((b) => b.skill !== 'listening');
      const scoresObj = loadAllQuizScores();
      const scoreEntries = Object.entries(scoresObj)
        .map(([pid, s]) => {
          const p = state.passagesById.get(pid);
          return {
            passage: p ? `Cam ${p.book} T${p.test} ${p.skill} ${p.part}` : pid,
            correct: s.correct,
            total: s.total,
            pct: s.total ? Math.round((s.correct / s.total) * 100) : 0,
            updatedAt: s.updatedAt || '',
          };
        })
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

      const writingDraftCount = Object.keys(loadJsonStorageObj('ielts_kb_writing_drafts_v1')).length;
      const speakingNoteCount = Object.keys(loadJsonStorageObj('ielts_kb_speaking_notes_v1')).length;

      const analytics = {
        completed_passages: state.progress.completedPassages.size,
        total_passages: state.db?.passages?.length || 588,
        mastered_vocab: totalMastered,
        total_vocab: state.allEntries.length,
        flagged_srs_total: allFlaggedSrs,
        due_srs_today: dueList.length,
        sample_due_words: dueList.slice(0, 10).map((d) => `${d.entry.word || d.entry.phrase} (${d.entry.cefr}: ${d.entry.meaning_vi})`),
        unresolved_saved_sentences: {
          total: unresolvedBm.length,
          listening: unresolvedL.length,
          reading: unresolvedR.length,
          recent_samples: unresolvedBm.slice(0, 6).map((b) => `[${b.skill}] Cam ${b.book} T${b.test}: "${String(b.text || '').slice(0, 90)}"`),
        },
        recent_quiz_scores: scoreEntries.slice(0, 8),
        writing_drafts_count: writingDraftCount,
        speaking_notes_count: speakingNoteCount,
      };
      return {
        ok: true,
        needsFollowUp: true,
        summary: `Đã đọc thống kê thật: ${analytics.completed_passages}/${analytics.total_passages} bài • ${analytics.due_srs_today} từ SRS đến hạn • ${unresolvedBm.length} câu cần ôn.`,
        data: analytics,
      };
    }

    // #8: Cross-Cambridge Knowledge Base Search (Local RAG across 21 Books)
    if (name === 'search_cambridge_kb') {
      const qRaw = String(args.query || '').trim();
      const q = normalizeText(qRaw);
      if (!q) return { ok: false, summary: 'Chưa có từ khóa tra cứu.' };
      const scope = String(args.scope || 'all');
      const cefrF = String(args.cefr || 'all').toUpperCase();
      const lim = Math.min(15, Math.max(1, Number(args.limit) || 8));

      const resultData = { query: qRaw };
      let totalHits = 0;

      if (scope === 'all' || scope === 'vocab') {
        const vHits = [];
        for (let i = 0; i < state.allEntries.length; i++) {
          const e = state.allEntries[i];
          if (cefrF !== 'ALL' && String(e.cefr || '').toUpperCase() !== cefrF) continue;
          const term = normalizeText(e.word || e.phrase || '');
          const mean = normalizeText(e.meaning_vi || '');
          const topicsStr = normalizeText((e.topics || []).join(' '));
          if (term.includes(q) || mean.includes(q) || topicsStr.includes(q)) {
            const extra = e.type === 'vocab' ? getVocabExtra(e.key) : null;
            vHits.push({
              word: e.word || e.phrase,
              cefr: e.cefr,
              pos: e.pos || '',
              meaning_vi: e.meaning_vi || '',
              collocations: extra?.collocations?.slice(0, 3) || [],
              occurrences: (e.occurrences || []).slice(0, 4).map((o) => `Cam ${o.book} T${o.test} ${o.part}`),
              total_passages: e.occurrences?.length || 0,
            });
            if (vHits.length >= lim) break;
          }
        }
        resultData.vocab = vHits;
        totalHits += vHits.length;
      }

      if (scope === 'all' || scope === 'passages') {
        const pHits = (state.db?.passages || [])
          .filter((p) => normalizeText(`${p.title} ${(p.topics || []).join(' ')} cam ${p.book}`).includes(q))
          .slice(0, lim)
          .map((p) => ({
            id: p.id,
            label: `Cam ${p.book} Test ${p.test} ${p.skill} ${p.part}`,
            title: p.title,
            topics: p.topics || [],
            completed: state.progress.completedPassages.has(p.id),
          }));
        resultData.passages = pHits;
        totalHits += pHits.length;
      }

      if (scope === 'all' || scope === 'paraphrases') {
        if (!state.paraphrasesLoaded) await ensureParaphrasesLoaded();
        const prHits = (state.db?.paraphrases || [])
          .filter((pr) => normalizeText(`${pr.in_question} ${pr.in_passage} ${pr.title || ''} ${(pr.topics || []).join(' ')}`).includes(q))
          .slice(0, lim)
          .map((pr) => ({
            cam: `Cam ${pr.book} T${pr.test} ${pr.question_num || ''}`.trim(),
            in_question: pr.in_question,
            in_passage: pr.in_passage,
          }));
        resultData.paraphrases = prHits;
        totalHits += prHits.length;
      }

      return {
        ok: true,
        needsFollowUp: true,
        summary: `Đã tra cứu kho 21 cuốn Cam cho "${qRaw}": tìm thấy ${totalHits} kết quả.`,
        data: resultData,
      };
    }

    // #9: Co-Writer directly inside Writing Practice or Speaking Notes (with 1-click Undo!)
    if (name === 'edit_user_draft') {
      const target = String(args.target || '');
      const mode = String(args.mode || 'append');
      const content = String(args.content || '').trim();
      if (!content) return { ok: false, summary: 'Nội dung cần ghi đang trống.' };

      if (target === 'writing_draft') {
        if (state.activeScreen !== 'writing' || !state.selectedWritingId) {
          return { ok: false, summary: 'Hãy mở một đề Writing trước khi chèn vào ô Tự viết.' };
        }
        const wid = state.selectedWritingId;
        const prevText = loadWritingDraft(wid);
        const nextText =
          mode === 'replace'
            ? content
            : mode === 'prepend'
              ? (prevText.trim() ? `${content}\n\n${prevText}` : content)
              : (prevText.trim() ? `${prevText}\n\n${content}` : content);

        saveWritingDraft(wid, nextText);
        state.writingSubTab = 'practice';
        const w = state.writingById.get(wid);
        if (w) renderWritingDetail(w);

        const undoId = registerAiUndo(() => {
          saveWritingDraft(wid, prevText);
          const wCur = state.writingById.get(wid);
          if (wCur && state.activeScreen === 'writing' && state.selectedWritingId === wid) {
            renderWritingDetail(wCur);
          }
          showToast('↩ Đã khôi phục bản nháp Writing trước đó.');
        });
        const msg = `Đã ${mode === 'replace' ? 'cập nhật' : mode === 'prepend' ? 'chèn lên đầu' : 'thêm vào'} ô Tự viết Writing (${countWords(nextText)} từ).`;
        showToast(`✓ ${msg}`);
        return { ok: true, summary: msg, undoId };
      }

      if (target === 'speaking_note') {
        if (state.activeScreen !== 'speaking' || !state.selectedSpeakingId) {
          return { ok: false, summary: 'Hãy mở một phần Speaking trước khi ghi vào Ghi chú luyện nói.' };
        }
        const sid = state.selectedSpeakingId;
        const prevNote = loadSpeakingNote(sid);
        const nextNote =
          mode === 'replace'
            ? content
            : mode === 'prepend'
              ? (prevNote.trim() ? `${content}\n\n${prevNote}` : content)
              : (prevNote.trim() ? `${prevNote}\n\n${content}` : content);

        saveSpeakingNote(sid, nextNote);
        const s = state.speakingById.get(sid);
        if (s) renderSpeakingDetail(s);

        const undoId = registerAiUndo(() => {
          saveSpeakingNote(sid, prevNote);
          const sCur = state.speakingById.get(sid);
          if (sCur && state.activeScreen === 'speaking' && state.selectedSpeakingId === sid) {
            renderSpeakingDetail(sCur);
          }
          showToast('↩ Đã khôi phục ghi chú Speaking trước đó.');
        });
        const msg = `Đã ${mode === 'replace' ? 'cập nhật' : 'thêm vào'} Ghi chú luyện nói Speaking.`;
        showToast(`✓ ${msg}`);
        return { ok: true, summary: msg, undoId };
      }

      return { ok: false, summary: `Không hỗ trợ target "${target}".` };
    }

    return { ok: false, summary: `Công cụ "${name}" chưa được hỗ trợ.` };
  }

  function collectActiveAiContext() {
    const learnerProfile = getSavedAiProfile();
    const baseRole =
      'Bạn là gia sư AI Agent IELTS 8.5+ tiếng Việt ngắn gọn, rõ ràng, sát thực tế phòng thi Cambridge. ' +
      'Trả lời mặc định bằng tiếng Việt (giữ thuật ngữ, trích dẫn, ví dụ tiếng Anh chính xác). ' +
      'Trình bày gọn bằng gạch đầu dòng, in đậm ý cốt lõi. Dùng mũi tên Unicode (→) thay cho ký hiệu LaTeX ($\\rightarrow$). ' +
      'Bạn có toàn quyền điều khiển website 10.Ielts bằng bộ tools: mở bài học (open_lesson), chuyển màn hình (open_screen), điều khiển audio Listening (control_audio), lưu/quản lý từ vựng SRS & mẹo nhớ hàng loạt (manage_vocab), điều khiển phòng thi/đồng hồ/chấm điểm/dóng dẫn chứng/chế độ sáng tối (control_workspace), đọc tiến độ học thật (get_study_progress), tra cứu chéo 21 cuốn Cambridge & Paraphrase (search_cambridge_kb), và viết/sửa trực tiếp vào ô Tự viết Writing hoặc Ghi chú Speaking (edit_user_draft). ' +
      'Bạn CÓ THỂ gọi nhiều tool nối tiếp nhau để hoàn thành yêu cầu phức tạp (vd: đọc tiến độ → mở bài chưa làm → đọc từ C1 của bài → lưu vào SRS). Khi người dùng ra lệnh hành động, HÃY GỌI TOOL NGAY thay vì chỉ hướng dẫn họ tự bấm.' +
      (learnerProfile ? `\nHỒ SƠ MỤC TIÊU CỦA HỌC VIÊN: ${learnerProfile}` : '');

    const selNote = aiState.selectedText
      ? `\n\n[ĐOẠN VĂN NGƯỜI DÙNG VỪA BÔI ĐEN TRÊN MÀN HÌNH]:\n"${aiState.selectedText}"`
      : '';

    // 1. Reading or Listening Passage Detail
    if (state.activeScreen === 'cambridge' && state.selectedPassageId) {
      const p = state.passagesById.get(state.selectedPassageId);
      if (p) {
        const isL = String(p.skill || '').toLowerCase() === 'listening';
        const qState = getQuizState(p.id);
        const paras = Array.isArray(p.passage_text) ? p.passage_text : [];
        const textBlock = paras.map((t, i) => `[Đoạn ${i + 1}] ${t}`).join('\n').slice(0, 18000);

        const qLines = [];
        const wrongNums = [];
        for (const grp of p.questions || []) {
          for (const it of grp.items || []) {
            const num = String(it.num || '').trim();
            const ans = String(it.answer || '').trim();
            const userVal = qState && qState.answers ? String(qState.answers[num] || '').trim() : '';
            let status = '';
            if (userVal) {
              const ok = checkSingleAnswer(userVal, ans);
              status = ok ? ' [NGƯỜI DÙNG LÀM ĐÚNG]' : ` [NGƯỜI DÙNG ĐIỀN: "${userVal}" -> SAI]`;
              if (!ok) wrongNums.push(num);
            }
            qLines.push(`- ${num}: ${String(it.text || '').slice(0, 140)} | Đáp án chuẩn: ${ans}${status}`);
          }
        }

        const label = `Cam ${p.book} • T${p.test} • ${isL ? 'Listening' : 'Reading'} ${p.part} — ${p.title}`;
        const chips = [];
        if (aiState.selectedText) {
          chips.push({ label: 'Dịch & phân tích đoạn đang chọn', prompt: 'Dịch tự nhiên sang tiếng Việt và phân tích cấu trúc ngữ pháp + từ vựng quan trọng trong đoạn mình vừa bôi đen.' });
        }
        chips.push(
          { label: 'Tóm tắt bài (VI)', prompt: `Tóm tắt nội dung chính của bài ${isL ? 'nghe' : 'đọc'} này bằng tiếng Việt ngắn gọn, dễ nhớ theo mạch ý.` },
          { label: 'Ý chính từng đoạn', prompt: 'Liệt kê ý chính (main idea) của từng đoạn trong bài (mỗi đoạn 1 dòng ngắn gọn).' },
          {
            label: wrongNums.length > 0 ? `Giải thích ${wrongNums.length} câu sai` : 'Giải thích bẫy câu hỏi',
            prompt:
              wrongNums.length > 0
                ? `Giải thích chi tiết các câu mình vừa làm sai (${wrongNums.join(', ')}): chỉ ra dẫn chứng chính xác trong bài và vì sao đáp án chuẩn đúng.`
                : 'Chỉ ra 5 câu hỏi dễ dính bẫy paraphrase nhất trong bài này và giải thích cách tránh bẫy.',
          },
          { label: '8 cụm Band 8+', prompt: 'Rút ra 8 từ/collocations hay nhất Band 7.5–8.5 trong bài kèm nghĩa tiếng Việt và cách áp dụng vào Writing/Speaking.' }
        );

        const ctxBody =
          `BÀI ĐANG HỌC: ${label}\n` +
          `Chủ đề: ${(p.topics || []).join(', ')}\n\n` +
          `NỘI DUNG ${isL ? 'TRANSCRIPT' : 'BÀI ĐỌC'}:\n${textBlock}\n\n` +
          (qLines.length ? `CÂU HỎI & ĐÁP ÁN:\n${qLines.join('\n').slice(0, 6000)}` : '') +
          selNote;

        return {
          contextId: `passage:${p.id}`,
          label,
          kind: isL ? 'listening' : 'reading',
          imagePaths: [],
          chips,
          systemPrompt: `${baseRole}\n\nNgữ cảnh bài đang mở của người dùng:\n${ctxBody}`,
          externalPrompt: ctxBody,
        };
      }
    }

    // 2. Writing Detail
    if (state.activeScreen === 'writing' && state.selectedWritingId) {
      const w = state.writingById.get(state.selectedWritingId);
      if (w) {
        const draft = loadWritingDraft(w.id).trim();
        const label = `Cam ${w.book} • T${w.test} • Writing Task ${w.task}${w.question_type ? ` (${w.question_type})` : ''}`;
        const chips = [];
        if (draft) {
          chips.push({
            label: 'Chấm & sửa bài tự viết',
            prompt: 'Chấm điểm bài tự viết của mình theo 4 tiêu chí IELTS (TR/TA, CC, LR, GRA), chỉ rõ lỗi ngữ pháp/từ vựng và viết lại các câu yếu lên Band 7.5–8.0.',
          });
        }
        chips.push(
          { label: 'Phân tích bài mẫu', prompt: 'Phân tích cấu trúc, cách triển khai ý (Overview / Body) và lý do bài viết mẫu đạt điểm cao.' },
          { label: 'Rút cụm từ Band 8+', prompt: 'Rút ra 10 cụm từ / cấu trúc câu đắt giá từ bài mẫu kèm nghĩa tiếng Việt và mẫu câu áp dụng.' },
          { label: 'Gợi ý dàn ý khác', prompt: 'Lập một dàn ý khác ngắn gọn (Opening, Overview/Thesis, Body 1, Body 2) dễ viết đạt Band 7.5+ cho đề này.' }
        );

        const ctxBody =
          `BÀI WRITING ĐANG HỌC: ${label} — ${w.title}\n\n` +
          `ĐỀ BÀI:\n${(w.prompt || []).join('\n')}\n\n` +
          `BÀI VIẾT MẪU (${w.sample_word_count || 0} từ):\n${(w.sample_answer || []).join('\n\n')}\n\n` +
          (draft ? `BÀI TỰ VIẾT CỦA NGƯỜI DÙNG (${countWords(draft)} từ):\n${draft}` : 'BÀI TỰ VIẾT CỦA NGƯỜI DÙNG: (chưa viết nháp)') +
          selNote;

        return {
          contextId: `writing:${w.id}`,
          label,
          kind: 'writing',
          imagePaths: Array.isArray(w.images) ? w.images.slice(0, 2) : [],
          chips,
          systemPrompt: `${baseRole}\n\nNgữ cảnh bài Writing đang mở:\n${ctxBody}`,
          externalPrompt: ctxBody,
        };
      }
    }

    // 3. Speaking Detail
    if (state.activeScreen === 'speaking' && state.selectedSpeakingId) {
      const s = state.speakingById.get(state.selectedSpeakingId);
      if (s) {
        const note = loadSpeakingNote(s.id).trim();
        const label = `Cam ${s.book} • T${s.test} • Speaking Part ${s.part} — ${s.title}`;
        let qText = '';
        if (s.part === 2 && s.cue_card) {
          qText = `Cue Card: ${s.cue_card.prompt}\nYou should say:\n- ${(s.cue_card.bullets || []).join('\n- ')}`;
        } else {
          qText = (s.sections || [])
            .map((sec) => `${sec.heading}:\n${(sec.questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n')}`)
            .join('\n\n');
        }
        const chips = [
          { label: 'Gợi ý dàn ý Band 7.5+', prompt: 'Gợi ý dàn ý trả lời tự nhiên Band 7.5+ kèm từ vựng ăn điểm cho các câu hỏi Speaking này.' },
          { label: 'Bài nói mẫu tự nhiên', prompt: 'Viết câu trả lời mẫu tự nhiên như người bản xứ (Band 8.0, không học thuật cứng nhắc) kèm giải thích cụm từ hay.' },
        ];
        if (note) {
          chips.unshift({ label: 'Nâng cấp ghi chú của mình', prompt: 'Dựa trên phần ghi chú dàn ý của mình, chỉnh lỗi diễn đạt và nâng cấp lên câu trả lời nói tự nhiên Band 7.5+.' });
        }

        const ctxBody =
          `BÀI SPEAKING ĐANG HỌC: ${label}\n\n` +
          `CÂU HỎI:\n${qText}\n\n` +
          (note ? `GHI CHÚ / DÀN Ý CỦA NGƯỜI DÙNG:\n${note}` : 'GHI CHÚ CỦA NGƯỜI DÙNG: (trống)') +
          selNote;

        return {
          contextId: `speaking:${s.id}`,
          label,
          kind: 'speaking',
          imagePaths: [],
          chips,
          systemPrompt: `${baseRole}\n\nNgữ cảnh bài Speaking đang mở:\n${ctxBody}`,
          externalPrompt: ctxBody,
        };
      }
    }

    // 4. SRS Vocabulary Review
    if (state.activeScreen === 'bookmarks' && state.reviewSubTab === 'vocab_srs') {
      const curItem = state.srs.queue[state.srs.idx];
      if (curItem && curItem.entry) {
        const e = curItem.entry;
        const term = e.word || e.phrase || '';
        const ctxObj = getSrsContextForEntry(e);
        const label = `SRS Từ vựng: ${term} (${e.cefr || 'B2'})`;
        const ctxBody =
          `TỪ VỰNG ĐANG ÔN SRS: ${term} ${e.ipa || ''} (${e.pos || ''}, ${e.cefr || ''})\n` +
          `Nghĩa tiếng Việt: ${e.meaning_vi || ''}\n` +
          (ctxObj.context ? `Câu ngữ cảnh: ${ctxObj.context}\n` : '') +
          selNote;
        return {
          contextId: `srs:${curItem.fullKey}`,
          label,
          kind: 'srs',
          imagePaths: [],
          chips: [
            { label: 'Cách dùng & 2 ví dụ IELTS', prompt: `Giải thích sắc thái nghĩa của "${term}" và cho 2 câu ví dụ chuẩn IELTS Writing/Speaking kèm dịch tiếng Việt.` },
            { label: 'Phân biệt từ đồng nghĩa', prompt: `Phân biệt "${term}" với 2–3 từ đồng nghĩa hay nhầm trong IELTS.` },
            { label: 'Mẹo nhớ nhanh', prompt: `Cho mẹo nhớ nhanh từ "${term}" theo gốc từ hoặc ngữ cảnh thực tế.` },
          ],
          systemPrompt: `${baseRole}\n\n${ctxBody}`,
          externalPrompt: ctxBody,
        };
      }
    }

    // 5. General IELTS mode
    return {
      contextId: 'general',
      label: 'Trợ lý IELTS Cambridge (Chung)',
      kind: 'general',
      imagePaths: [],
      chips: [
        { label: 'Lộ trình học Cambridge 1–21', prompt: 'Gợi ý chiến lược luyện hiệu quả bộ Cambridge IELTS (Reading, Listening, Writing, Speaking) để tăng từ 6.0 lên 7.5.' },
        { label: 'Cách tránh bẫy Reading', prompt: 'Tóm tắt 5 dạng bẫy paraphrase hay gặp nhất trong IELTS Reading và cách xử lý.' },
      ],
      systemPrompt: `${baseRole}${selNote}`,
      externalPrompt: selNote.trim(),
    };
  }

  async function fetchImageAsInlinePart(relPath) {
    try {
      const res = await fetch(`./${String(relPath).replace(/^\.\//, '')}`);
      if (!res.ok) return null;
      const blob = await res.blob();
      const mimeType = blob.type || 'image/png';
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const s = String(reader.result || '');
          const idx = s.indexOf(',');
          resolve(idx >= 0 ? s.slice(idx + 1) : '');
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      if (!base64) return null;
      return { inlineData: { mimeType, data: base64 } };
    } catch (_) {
      return null;
    }
  }

  // Shared lightweight streaming Gemini helper for Inline AI features (selection breakdown, Listening phonetics, SRS stories)
  async function callGeminiQuickText(systemPrompt, userPrompt, opts = {}) {
    let localKey = getSavedGeminiKey();
    if (!localKey && !aiState.serverConfigured) {
      try {
        const stRes = await fetch('./api/gemini/status');
        if (stRes.ok) {
          const stData = await stRes.json();
          if (stData && stData.serverConfigured) aiState.serverConfigured = true;
        }
      } catch (_) {}
    }
    localKey = getSavedGeminiKey();
    if (!localKey && !aiState.serverConfigured) {
      throw new Error('Chưa có Gemini API Key. Bấm nút ✨ ở góc trên bên phải để dán API Key miễn phí.');
    }

    const preferFast = opts.preferFast !== false;
    const rawOrder = preferFast
      ? [AI_DEFAULT_MODEL, 'gemini-3.1-flash-lite', aiState.model, 'gemini-3.8-flash']
      : [aiState.model || AI_DEFAULT_MODEL, AI_DEFAULT_MODEL, 'gemini-3.8-flash', 'gemini-3.1-flash-lite'];
    const fallbackOrder = rawOrder.filter((v, i, arr) => v && arr.indexOf(v) === i);

    const temperature = typeof opts.temperature === 'number' ? opts.temperature : 0.3;
    const maxOutputTokens = typeof opts.maxOutputTokens === 'number' ? opts.maxOutputTokens : 900;
    const signal = opts.signal;
    const onChunk = typeof opts.onChunk === 'function' ? opts.onChunk : null;

    let lastErr = null;
    for (let i = 0; i < fallbackOrder.length; i++) {
      const modelId = fallbackOrder[i];
      const sysObj = { parts: [{ text: String(systemPrompt || '') }] };
      const contents = [{ role: 'user', parts: [{ text: String(userPrompt || '') }] }];
      const genCfg = { temperature, maxOutputTokens };

      try {
        let res;
        if (localKey) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
          res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': localKey,
            },
            body: JSON.stringify({
              systemInstruction: sysObj,
              contents,
              generationConfig: genCfg,
            }),
            signal,
          });
        } else {
          res = await fetch('./api/gemini', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: modelId,
              systemInstruction: sysObj,
              contents,
              generationConfig: genCfg,
            }),
            signal,
          });
        }

        if (!res.ok) {
          let errMsg = `Lỗi HTTP ${res.status}`;
          try {
            const ej = await res.json();
            errMsg = ej?.error?.message || ej?.message || errMsg;
          } catch (_) {}
          const isUnusable = /limit:\s*0|no longer available|not found|not supported/i.test(errMsg);
          if (isUnusable && i < fallbackOrder.length - 1) {
            lastErr = new Error(errMsg);
            continue;
          }
          throw new Error(errMsg);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let out = '';
        let lastEmitTs = 0;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          let gotText = false;
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === '[DONE]') continue;
            try {
              const parsed = JSON.parse(jsonStr);
              const parts = parsed?.candidates?.[0]?.content?.parts || [];
              for (const part of parts) {
                if (typeof part.text === 'string') {
                  out += part.text;
                  gotText = true;
                }
              }
            } catch (_) {}
          }
          if (gotText && onChunk) {
            const now = performance.now();
            if (now - lastEmitTs >= 45) {
              lastEmitTs = now;
              onChunk(out);
            }
          }
        }
        if (!out.trim()) throw new Error('Gemini không trả về nội dung.');
        if (onChunk) onChunk(out.trim());
        return out.trim();
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        lastErr = err;
        if (i === fallbackOrder.length - 1) throw err;
      }
    }
    throw lastErr || new Error('Không thể kết nối Gemini.');
  }

  function initGeminiAiTutor() {
    const drawer = document.getElementById('ai-tutor-drawer');
    const backdrop = document.getElementById('ai-tutor-backdrop');
    const closeBtn = document.getElementById('btn-ai-close');
    const clearBtn = document.getElementById('btn-ai-clear');
    const configBtn = document.getElementById('btn-ai-config');
    const configPanel = document.getElementById('ai-config-panel');
    const keyInput = document.getElementById('ai-api-key-input');
    const saveKeyBtn = document.getElementById('btn-ai-save-key');
    const removeKeyBtn = document.getElementById('btn-ai-remove-key');
    const keyStatusEl = document.getElementById('ai-key-status');
    const modelSel = document.getElementById('ai-model-select');
    const ctxBadgeEl = document.getElementById('ai-context-badge');
    const selBarEl = document.getElementById('ai-selection-bar');
    const selPrevEl = document.getElementById('ai-selection-preview');
    const clearSelBtn = document.getElementById('btn-ai-clear-sel');
    const chipsEl = document.getElementById('ai-quick-chips');
    const copyProBtn = document.getElementById('btn-ai-copy-prompt');
    const messagesEl = document.getElementById('ai-messages');
    const formEl = document.getElementById('ai-composer');
    const inputEl = document.getElementById('ai-input');
    const sendBtn = document.getElementById('btn-ai-send');
    if (!drawer || !messagesEl || !formEl || !inputEl) return;

    hydrateAiHistoryFromStorage();

    if (modelSel) {
      if (Array.from(modelSel.options).some((o) => o.value === aiState.model)) {
        modelSel.value = aiState.model;
      } else {
        // Auto-migrate deprecated saved model IDs (e.g. gemini-2.5-flash) to current default
        aiState.model = modelSel.options[0]?.value || AI_DEFAULT_MODEL;
        modelSel.value = aiState.model;
        try { localStorage.setItem(AI_MODEL_STORAGE, aiState.model); } catch (_) {}
      }
      modelSel.addEventListener('change', () => {
        aiState.model = modelSel.value;
        try { localStorage.setItem(AI_MODEL_STORAGE, aiState.model); } catch (_) {}
      });
    }

    const AI_BAD_MODELS_KEY = 'ielts_kb_gemini_bad_models_v1';
    const getBadModels = () => {
      try {
        const arr = JSON.parse(localStorage.getItem(AI_BAD_MODELS_KEY) || '[]');
        return new Set(Array.isArray(arr) ? arr : []);
      } catch (_) {
        return new Set();
      }
    };
    const markModelBad = (modelId) => {
      if (!modelId) return;
      const bad = getBadModels();
      bad.add(modelId);
      try { localStorage.setItem(AI_BAD_MODELS_KEY, JSON.stringify(Array.from(bad))); } catch (_) {}
      if (modelSel) {
        const opt = Array.from(modelSel.options).find((o) => o.value === modelId);
        if (opt && modelSel.options.length > 1) opt.remove();
        const nextModel = modelSel.options[0]?.value;
        if (nextModel && nextModel !== modelId) {
          aiState.model = nextModel;
          modelSel.value = nextModel;
          try { localStorage.setItem(AI_MODEL_STORAGE, nextModel); } catch (_) {}
        }
      }
    };

    let modelsFetchedForKey = null;
    const refreshAvailableModels = async (force = false) => {
      if (!modelSel) return;
      const localKey = getSavedGeminiKey();
      const authTag = localKey || (aiState.serverConfigured ? '__server__' : '');
      if (!authTag) return;
      if (!force && modelsFetchedForKey === authTag) return;
      modelsFetchedForKey = authTag;
      try {
        const res = localKey
          ? await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
              headers: { 'x-goog-api-key': localKey },
            })
          : await fetch('./api/gemini/models');
        if (!res.ok) return;
        const data = await res.json();
        const rawList = Array.isArray(data?.models) ? data.models : [];
        const badSet = getBadModels();
        const excludedRe = /(embedding|aqa|imagen|veo|tts|audio|live|vision|robotics|computer-use|image-gen|-image\b|deep-research|learnlm|gemma|bison|gecko|customtools|thinking|-exp\b|exp-|-pro\b|-latest\b|001$|002$|^gemini-2\.0|^gemini-2\.5)/i;
        const allowedFreeRe = /(hydrogen|neon|flash-lite|flash)/i;
        const chatModels = rawList
          .filter((m) => {
            const id = String(m?.name || '').replace(/^models\//, '');
            const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
            return (
              /^gemini-/i.test(id) &&
              allowedFreeRe.test(id) &&
              methods.includes('generateContent') &&
              !excludedRe.test(id) &&
              !badSet.has(id)
            );
          })
          .map((m) => {
            const id = String(m.name).replace(/^models\//, '');
            const label = String(m.displayName || id)
              .replace(/^Gemini\s+/i, '')
              .trim();
            return { id, label };
          });
        if (chatModels.length === 0) return;

        // Sort newest version first, stable before preview
        const parseVer = (id) => {
          const match = id.match(/gemini-(\d+(?:\.\d+)?)/i);
          return match ? parseFloat(match[1]) : 0;
        };
        chatModels.sort((a, b) => {
          const va = parseVer(a.id);
          const vb = parseVer(b.id);
          if (vb !== va) return vb - va;
          const isPrevA = /preview/i.test(a.id) ? 1 : 0;
          const isPrevB = /preview/i.test(b.id) ? 1 : 0;
          if (isPrevA !== isPrevB) return isPrevA - isPrevB;
          return a.id.localeCompare(b.id);
        });

        modelSel.innerHTML = chatModels
          .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`)
          .join('');

        if (chatModels.some((m) => m.id === aiState.model)) {
          modelSel.value = aiState.model;
        } else {
          const preferred =
            chatModels.find((m) => /flash-lite/i.test(m.id)) ||
            chatModels.find((m) => /flash/i.test(m.id)) ||
            chatModels[0];
          aiState.model = preferred.id;
          modelSel.value = aiState.model;
          try { localStorage.setItem(AI_MODEL_STORAGE, aiState.model); } catch (_) {}
        }
      } catch (_) {}
    };

    const syncKeyUI = () => {
      const localKey = getSavedGeminiKey();
      if (keyInput) keyInput.value = localKey;
      if (removeKeyBtn) removeKeyBtn.classList.toggle('hidden', !localKey);
      if (keyStatusEl) {
        if (localKey) {
          keyStatusEl.textContent = '✓ Đang dùng API Key cá nhân (trình duyệt)';
          keyStatusEl.classList.add('is-ready');
        } else if (aiState.serverConfigured) {
          keyStatusEl.textContent = '✓ Server đã cấu hình sẵn GEMINI_API_KEY';
          keyStatusEl.classList.add('is-ready');
        } else {
          keyStatusEl.textContent = 'Chưa có API Key — dán key miễn phí để chat';
          keyStatusEl.classList.remove('is-ready');
        }
      }
    };

    // Lazy-check local/VPS serve.js GEMINI_API_KEY only when AI drawer is actually opened (avoids extra network request on cold page load)
    let serverStatusChecked = false;
    const ensureServerGeminiStatus = () => {
      if (serverStatusChecked) return;
      serverStatusChecked = true;
      fetch('./api/gemini/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && data.serverConfigured) {
            aiState.serverConfigured = true;
            syncKeyUI();
            refreshAvailableModels(false);
          }
        })
        .catch(() => {});
    };

    const syncSelectionUI = () => {
      if (!selBarEl || !selPrevEl) return;
      const hasSel = Boolean(aiState.selectedText);
      selBarEl.classList.toggle('hidden', !hasSel);
      if (hasSel) selPrevEl.textContent = aiState.selectedText;
    };

    let lastRenderedCtxId = '';
    const renderMessages = () => {
      const ctx = collectActiveAiContext();
      if (lastRenderedCtxId && lastRenderedCtxId !== ctx.contextId) {
        aiState.selectedText = '';
      }
      lastRenderedCtxId = ctx.contextId;
      if (ctxBadgeEl) ctxBadgeEl.textContent = ctx.label;
      if (chipsEl) {
        chipsEl.innerHTML = ctx.chips
          .map((c, idx) => `<button type="button" class="ai-chip-btn" data-ai-chip="${idx}">${escapeHtml(c.label)}</button>`)
          .join('');
      }
      syncSelectionUI();

      const history = aiState.historyByCtx.get(ctx.contextId) || [];
      if (history.length === 0) {
        messagesEl.innerHTML = `
          <div class="ai-welcome-box">
            <strong>Gemini đã đọc sẵn: ${escapeHtml(ctx.label)}</strong>
            Bấm nhanh 1 gợi ý phía trên hoặc gõ câu hỏi của bạn bên dưới (ví dụ: <em>"Tóm tắt bài này cho mình"</em>, <em>"Giải thích câu 31"</em>).
          </div>
        `;
        return;
      }

      const renderStepsHtml = (steps) => {
        if (!Array.isArray(steps) || steps.length === 0) return '';
        return `<div class="ai-steps-list">${steps
          .map((st) => {
            const hasUndo = st.undoId && aiUndoRegistry.has(st.undoId);
            const undoBtn = hasUndo
              ? `<button type="button" class="ai-undo-btn" data-ai-undo="${escapeHtml(st.undoId)}" ${st.undone ? 'disabled' : ''}>${st.undone ? 'Đã hoàn tác' : 'Hoàn tác'}</button>`
              : '';
            return `<div class="ai-step-pill ${st.ok ? '' : 'is-fail'}"><span class="ai-step-text"><span class="ai-step-icon">${st.ok ? '✓' : '⚠'}</span><span>${escapeHtml(st.summary || '')}</span></span>${undoBtn}</div>`;
          })
          .join('')}</div>`;
      };

      messagesEl.innerHTML = history
        .map(
          (m, idx) => `
          <div class="ai-msg ${m.role === 'user' ? 'is-user' : 'is-assistant'} ${m.isError ? 'is-error' : ''}">
            <div class="ai-msg-bubble">${
              m.role === 'user'
                ? escapeHtml(m.text)
                : `${renderStepsHtml(m.steps)}${
                    m.streaming && !m.text
                      ? '<span class="ai-typing-dots"><span></span><span></span><span></span></span>'
                      : m.text
                        ? renderAiMarkdown(m.text)
                        : ''
                  }`
            }</div>
            ${
              m.role === 'model' && !m.streaming && m.text
                ? `<div class="ai-msg-meta"><button type="button" class="ai-msg-copy-btn" data-ai-copy-msg="${idx}">Copy</button></div>`
                : ''
            }
          </div>
        `
        )
        .join('');
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };
    aiState.rerender = renderMessages;

    const syncAiDockLayout = () => {
      const isFs = drawer.classList.contains('is-fullscreen');
      document.body.classList.toggle('ai-docked', Boolean(aiState.open && !isFs));
    };

    const openDrawer = (openConfig = false) => {
      // Capture any highlighted text on screen before opening
      try {
        const sel = window.getSelection()?.toString().trim() || '';
        if (sel.length >= 2 && sel.length <= 1200) {
          aiState.selectedText = sel;
        }
      } catch (_) {}

      aiState.open = true;
      drawer.classList.remove('hidden');
      backdrop?.classList.remove('hidden');
      syncAiDockLayout();
      syncKeyUI();
      ensureServerGeminiStatus();
      refreshAvailableModels(false);
      if (configPanel) {
        const needsKey = !getSavedGeminiKey() && !aiState.serverConfigured;
        configPanel.classList.toggle('hidden', !(openConfig || needsKey));
      }
      renderMessages();
      setTimeout(() => {
        if (!openConfig) inputEl.focus();
      }, 40);
    };

    const closeDrawer = () => {
      if (!aiState.open) return;
      aiState.open = false;
      drawer.classList.add('hidden');
      backdrop?.classList.add('hidden');
      syncAiDockLayout();
    };

    const setStreamingUI = (busy) => {
      aiState.streaming = busy;
      if (sendBtn) {
        sendBtn.title = busy ? 'Dừng trả lời' : 'Gửi (Enter)';
        sendBtn.innerHTML = busy
          ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'
          : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>';
      }
    };

    const sendPrompt = async (promptText, opts = {}) => {
      const text = String(promptText || '').trim();
      if (!text) return;
      if (aiState.streaming) return;

      const localKey = getSavedGeminiKey();
      if (!localKey && !aiState.serverConfigured) {
        configPanel?.classList.remove('hidden');
        keyInput?.focus();
        showToast('Hãy dán Gemini API Key (miễn phí) hoặc bấm "Copy gửi Gemini Pro".');
        return;
      }

      const ctx = collectActiveAiContext();
      if (!aiState.historyByCtx.has(ctx.contextId)) {
        aiState.historyByCtx.set(ctx.contextId, []);
      }
      const history = aiState.historyByCtx.get(ctx.contextId);

      // Build Gemini contents from prior turns (last 10 messages) + new user message
      const priorTurns = history
        .filter((m) => !m.isError && m.text)
        .slice(-10)
        .map((m) => ({
          role: m.role === 'user' ? 'user' : 'model',
          parts: [{ text: m.text }],
        }));

      const userParts = [{ text }];
      if (Array.isArray(opts.extraParts) && opts.extraParts.length > 0) {
        for (const ep of opts.extraParts) {
          if (ep) userParts.push(ep);
        }
      }
      // Attach Task 1 chart image on first turn of a Writing task so Gemini can inspect the chart directly
      if (ctx.kind === 'writing' && ctx.imagePaths.length > 0 && priorTurns.length === 0) {
        for (const imgPath of ctx.imagePaths) {
          const imgPart = await fetchImageAsInlinePart(imgPath);
          if (imgPart) userParts.push(imgPart);
        }
      }

      history.push({ role: 'user', text: String(opts.displayText || text) });
      const assistantMsg = { role: 'model', text: '', steps: [], streaming: true, isError: false };
      history.push(assistantMsg);
      inputEl.value = '';
      inputEl.style.height = 'auto';
      renderMessages();

      const ctrl = new AbortController();
      aiState.abortCtrl = ctrl;
      setStreamingUI(true);

      const conversationContents = [...priorTurns, { role: 'user', parts: userParts }];

      const callGeminiModel = async (modelId, activeSysPrompt, activeContents) => {
        const reqBody = {
          model: modelId,
          systemInstruction: { parts: [{ text: activeSysPrompt }] },
          contents: activeContents,
          tools: AI_AGENT_TOOLS,
          generationConfig: { temperature: 0.4 },
        };
        if (localKey) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
          return fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': localKey,
            },
            body: JSON.stringify({
              systemInstruction: reqBody.systemInstruction,
              contents: reqBody.contents,
              tools: reqBody.tools,
              generationConfig: reqBody.generationConfig,
            }),
            signal: ctrl.signal,
          });
        }
        return fetch('./api/gemini', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody),
          signal: ctrl.signal,
        });
      };

      const fetchWithModelFallback = async (activeSysPrompt, activeContents) => {
        let res = await callGeminiModel(aiState.model, activeSysPrompt, activeContents);
        let retryCount = 0;

        while (!res.ok && retryCount < 3) {
          let errMsg = `Lỗi HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            errMsg = errJson?.error?.message || errJson?.message || errMsg;
          } catch (_) {}

          const isUnusableModel =
            /limit:\s*0/i.test(errMsg) ||
            /no longer available/i.test(errMsg) ||
            /not found/i.test(errMsg) ||
            /not supported/i.test(errMsg);

          if (isUnusableModel) {
            const failedModel = aiState.model;
            markModelBad(failedModel);
            if (aiState.model === failedModel && failedModel !== AI_DEFAULT_MODEL) {
              aiState.model = AI_DEFAULT_MODEL;
              if (modelSel) modelSel.value = AI_DEFAULT_MODEL;
            }
            if (aiState.model !== failedModel) {
              retryCount++;
              res = await callGeminiModel(aiState.model, activeSysPrompt, activeContents);
              continue;
            }
          }
          throw new Error(errMsg);
        }

        if (!res.ok) {
          let errMsg = `Lỗi HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            errMsg = errJson?.error?.message || errJson?.message || errMsg;
          } catch (_) {}
          throw new Error(errMsg);
        }
        return res;
      };

      const renderLiveAssistantBubble = () => {
        const lastBubble = messagesEl.querySelector('.ai-msg:last-child .ai-msg-bubble');
        if (!lastBubble) return;
        const stepsHtml =
          assistantMsg.steps.length > 0
            ? `<div class="ai-steps-list">${assistantMsg.steps
                .map(
                  (st) =>
                    `<div class="ai-step-pill ${st.ok ? '' : 'is-fail'}"><span class="ai-step-text"><span class="ai-step-icon">${st.ok ? '✓' : '⚠'}</span><span>${escapeHtml(st.summary || '')}</span></span></div>`
                )
                .join('')}</div>`
            : '';
        const bodyHtml = assistantMsg.text
          ? renderAiMarkdown(assistantMsg.text)
          : '<span class="ai-typing-dots"><span></span><span></span><span></span></span>';
        lastBubble.innerHTML = `${stepsHtml}${bodyHtml}`;
        messagesEl.scrollTop = messagesEl.scrollHeight;
      };

      try {
        const MAX_REACT_ROUNDS = 4;
        for (let round = 0; round < MAX_REACT_ROUNDS; round++) {
          const liveCtx = round === 0 ? ctx : collectActiveAiContext();
          const res = await fetchWithModelFallback(liveCtx.systemPrompt, conversationContents);
          const reader = res.body && res.body.getReader ? res.body.getReader() : null;
          if (!reader) throw new Error('Trình duyệt không hỗ trợ streaming response.');

          const decoder = new TextDecoder('utf-8');
          let buf = '';
          const roundToolCalls = [];
          const roundModelParts = [];
          let roundText = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const jsonStr = trimmed.slice(5).trim();
              if (!jsonStr || jsonStr === '[DONE]') continue;
              try {
                const chunk = JSON.parse(jsonStr);
                const parts = chunk?.candidates?.[0]?.content?.parts || [];
                let delta = '';
                for (const pt of parts) {
                  if (typeof pt.text === 'string') {
                    delta += pt.text;
                    roundText += pt.text;
                  }
                  if (pt.functionCall && pt.functionCall.name) {
                    roundToolCalls.push(pt.functionCall);
                    roundModelParts.push(pt);
                  }
                }
                if (delta) {
                  assistantMsg.text += delta;
                  renderLiveAssistantBubble();
                }
              } catch (_) {}
            }
          }

          if (roundToolCalls.length === 0) break;

          const fnResponseParts = [];
          let wantsFollowUp = false;

          for (const fc of roundToolCalls) {
            let result;
            try {
              result = await executeAiAgentTool(fc.name, fc.args);
            } catch (toolErr) {
              result = { ok: false, summary: `Không thể thực hiện lệnh ${fc.name}.` };
            }
            assistantMsg.steps.push({
              ok: Boolean(result?.ok),
              summary: result?.summary || `Đã gọi ${fc.name}`,
              undoId: result?.undoId || '',
              undone: false,
            });
            if (result?.needsFollowUp) wantsFollowUp = true;
            fnResponseParts.push({
              functionResponse: {
                name: fc.name,
                response: {
                  ok: Boolean(result?.ok),
                  summary: result?.summary || '',
                  data: result?.data || null,
                },
              },
            });
          }

          renderLiveAssistantBubble();

          // Multi-step ReAct follow-up if tool returned data for Gemini to inspect/chain
          if (wantsFollowUp && round < MAX_REACT_ROUNDS - 1) {
            const modelParts = [];
            if (roundText.trim()) modelParts.push({ text: roundText });
            modelParts.push(...roundModelParts);
            conversationContents.push({ role: 'model', parts: modelParts });
            conversationContents.push({ role: 'user', parts: fnResponseParts });
            continue;
          }
          break;
        }

        if (!assistantMsg.text.trim() && assistantMsg.steps.length === 0) {
          assistantMsg.text = 'Không nhận được nội dung phản hồi từ Gemini. Hãy thử gửi lại.';
          assistantMsg.isError = true;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') {
          if (!assistantMsg.text.trim()) assistantMsg.text = '*(Đã dừng trả lời)*';
        } else {
          assistantMsg.isError = true;
          const rawErr = String(err?.message || 'Lỗi không xác định');
          const failedModel = aiState.model;
          if (/limit:\s*0/i.test(rawErr) || /no longer available/i.test(rawErr) || /not found/i.test(rawErr) || /not supported/i.test(rawErr)) {
            markModelBad(failedModel);
            assistantMsg.text = `Model "${failedModel}" không khả dụng trên gói miễn phí nên đã tự động ẩn khỏi danh sách và chuyển sang "${aiState.model}". Bạn gửi lại câu hỏi là được ngay!`;
          } else {
            assistantMsg.text = `Không thể kết nối Gemini: ${rawErr}`;
          }
        }
      } finally {
        assistantMsg.streaming = false;
        aiState.abortCtrl = null;
        setStreamingUI(false);
        // Move updated contextId to the end of Map so LRU eviction keeps recently used lessons
        if (aiState.historyByCtx.has(ctx.contextId)) {
          const cur = aiState.historyByCtx.get(ctx.contextId);
          aiState.historyByCtx.delete(ctx.contextId);
          aiState.historyByCtx.set(ctx.contextId, cur);
        }
        persistAiHistory({ syncServer: true });
        renderMessages();
      }
    };

    aiState.sendWithAttachment = (promptText, extraParts, displayText) => {
      if (!aiState.open) openDrawer(false);
      sendPrompt(promptText, { extraParts, displayText });
    };

    // Delegated open triggers across Header, Reading/Listening, Writing, Speaking
    document.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-ai-tutor]');
      if (!openBtn) return;
      e.preventDefault();
      if (aiState.open) closeDrawer();
      else openDrawer(false);
    });

    closeBtn?.addEventListener('click', closeDrawer);
    backdrop?.addEventListener('click', closeDrawer);

    configBtn?.addEventListener('click', () => {
      configPanel?.classList.toggle('hidden');
      syncKeyUI();
      if (configPanel && !configPanel.classList.contains('hidden')) {
        keyInput?.focus();
      }
    });

    saveKeyBtn?.addEventListener('click', () => {
      const val = (keyInput?.value || '').trim();
      if (!val) {
        showToast('Hãy dán Gemini API Key trước khi lưu.');
        return;
      }
      try { localStorage.setItem(AI_KEY_STORAGE, val); } catch (_) {}
      try { localStorage.removeItem(AI_BAD_MODELS_KEY); } catch (_) {}
      syncKeyUI();
      refreshAvailableModels(true);
      configPanel?.classList.add('hidden');
      showToast('✓ Đã lưu Gemini API Key!');
    });

    const profileInput = document.getElementById('ai-learner-profile');
    const saveProfileBtn = document.getElementById('btn-ai-save-profile');
    if (profileInput) profileInput.value = getSavedAiProfile();
    const saveProfileNow = () => {
      const val = (profileInput?.value || '').trim();
      try {
        if (val) localStorage.setItem(AI_PROFILE_STORAGE, val);
        else localStorage.removeItem(AI_PROFILE_STORAGE);
      } catch (_) {}
      scheduleServerSync();
      showToast(val ? '✓ Đã lưu hồ sơ mục tiêu IELTS cho Trợ lý AI!' : 'Đã xóa hồ sơ mục tiêu cá nhân.');
    };
    saveProfileBtn?.addEventListener('click', saveProfileNow);
    profileInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveProfileNow();
      }
    });

    removeKeyBtn?.addEventListener('click', () => {
      try { localStorage.removeItem(AI_KEY_STORAGE); } catch (_) {}
      syncKeyUI();
      showToast('Đã xóa API Key khỏi trình duyệt.');
    });

    clearSelBtn?.addEventListener('click', () => {
      aiState.selectedText = '';
      syncSelectionUI();
      renderMessages();
    });

    clearBtn?.addEventListener('click', () => {
      const ctx = collectActiveAiContext();
      aiState.historyByCtx.delete(ctx.contextId);
      persistAiHistory({ syncServer: true });
      renderMessages();
      showToast('Đã xóa hội thoại của bài này.');
    });

    chipsEl?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-ai-chip]');
      if (!chip) return;
      const ctx = collectActiveAiContext();
      const item = ctx.chips[Number(chip.dataset.aiChip)];
      if (item && item.prompt) sendPrompt(item.prompt);
    });

    copyProBtn?.addEventListener('click', () => {
      const ctx = collectActiveAiContext();
      const userAsk = (inputEl.value || '').trim() || 'Hãy tóm tắt ngắn gọn nội dung chính bằng tiếng Việt và chỉ ra các điểm quan trọng cần lưu ý.';
      const bundle = `${ctx.externalPrompt}\n\n---\nYÊU CẦU CỦA TÔI:\n${userAsk}`;
      navigator.clipboard
        .writeText(bundle)
        .then(() => {
          flashCopyButton(copyProBtn, '✓ Đã copy ngữ cảnh bài + yêu cầu! Dán (Ctrl+V) vào Gemini Pro.');
          window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
        })
        .catch(() => showToast('Không thể copy tự động — hãy kiểm tra quyền clipboard.'));
    });

    messagesEl.addEventListener('click', (e) => {
      const undoBtn = e.target.closest('[data-ai-undo]');
      if (undoBtn) {
        const uid = undoBtn.dataset.aiUndo;
        const fn = uid ? aiUndoRegistry.get(uid) : null;
        if (fn) {
          fn();
          aiUndoRegistry.delete(uid);
          const ctx = collectActiveAiContext();
          const history = aiState.historyByCtx.get(ctx.contextId) || [];
          for (const m of history) {
            if (Array.isArray(m.steps)) {
              for (const st of m.steps) {
                if (st.undoId === uid) st.undone = true;
              }
            }
          }
          undoBtn.disabled = true;
          undoBtn.textContent = 'Đã hoàn tác';
        }
        return;
      }
      const cpBtn = e.target.closest('[data-ai-copy-msg]');
      if (!cpBtn) return;
      const ctx = collectActiveAiContext();
      const history = aiState.historyByCtx.get(ctx.contextId) || [];
      const msg = history[Number(cpBtn.dataset.aiCopyMsg)];
      if (msg && msg.text) {
        navigator.clipboard.writeText(msg.text).then(() => flashCopyButton(cpBtn, '✓ Đã copy câu trả lời!'));
      }
    });

    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      if (aiState.streaming) {
        aiState.abortCtrl?.abort();
        return;
      }
      sendPrompt(inputEl.value);
    });

    inputEl.addEventListener('input', () => {
      inputEl.style.height = 'auto';
      inputEl.style.height = `${Math.min(120, inputEl.scrollHeight)}px`;
    });

    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!aiState.streaming) sendPrompt(inputEl.value);
      }
    });

    // Part 7: Always-On Hands-Free Voice Command Mic ("Hey AI ... Let go" + Header Quick Mic + Auto-Mute during Audio + Alt+V)
    const AUTO_VOICE_KEY = 'ielts_kb_auto_voice_v1';
    const VOICE_LETGO_KEY = 'ielts_kb_voice_letgo_v1';

    // Strip Vietnamese diacritics for resilient ASR matching (so "hây/hãy/hay", "lét gô/lết gô" all match reliably)
    const stripDiacriticsForVoice = (str) =>
      String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd');

    // Matches: hey ai, hey a i, hey i, hay ai, he ai, ai oi, ok ai, hey gemini, gemini oi, tro ly oi
    const WAKE_WORD_NORM_RE = /(?:^|[\s,.;:!?])((?:h[ae][iy]?|ok(?:ay)?|e)\s*(?:a\.?\s*[iy]\.?|i|gemini)|(?:a\.?\s*i\.?|gemini|tro\s*ly)\s*oi)(?=$|[\s,.;:!?])/gi;
    // Matches: let go, let's go, lets go, letgo, less go, le go, lego, lat go, led go, net go, next go, let co, gui di
    const LET_GO_NORM_RE = /(?:^|[\s,.;:!?])((?:l[ea](?:t['’]?s?|s+|[dt])?|n[e]x?t|d[e]t)\s*g[oau]+|letgo|lego|(?:l[ea]t|le)\s*co|gui\s*di)\s*[.!?,]*$/i;

    const stripTrailingLetGo = (rawText) => {
      const words = String(rawText || '').trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) return null;
      const normWords = words.map((w) => stripDiacriticsForVoice(w).toLowerCase().replace(/[^a-z0-9]/g, ''));
      const n = normWords.length;
      const last1 = normWords[n - 1] || '';
      const last2 = n >= 2 ? normWords[n - 2] : '';

      // 1-word combined: "letgo", "lego", "letsgo"
      if (last1 === 'letgo' || last1 === 'letsgo' || last1 === 'lego') {
        return words.slice(0, n - 1).join(' ').replace(/[,.;:!?]+$/, '').trim();
      }
      // 2-word: ("let/lets/less/les/le/lat/led/net/next/det/lai" + "go/gau/co/g") or ("gui" + "di")
      const isLetPart = /^(l[ea](t|ts|s+|d)?|n[ea]x?t|det|ret|lai)$/.test(last2);
      const isGoPart = /^(g[oau]+|co|goi)$/.test(last1);
      if (n >= 2 && ((isLetPart && isGoPart) || (last2 === 'gui' && last1 === 'di'))) {
        return words.slice(0, n - 2).join(' ').replace(/[,.;:!?]+$/, '').trim();
      }
      // 3-word: "let s go"
      const last3 = n >= 3 ? normWords[n - 3] : '';
      if (n >= 3 && /^l[ea]t$/.test(last3) && last2 === 's' && isGoPart) {
        return words.slice(0, n - 3).join(' ').replace(/[,.;:!?]+$/, '').trim();
      }
      return null;
    };
    const findAfterLastWakeWord = (rawText) => {
      const words = String(rawText || '').trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) return null;
      const normWords = words.map((w) => stripDiacriticsForVoice(w).toLowerCase().replace(/[^a-z0-9]/g, ''));
      const isOne = (w) => w === '1' || w === 'mot';
      const isTwo = (w) => w === '2' || w === 'hai';
      const isThree = (w) => w === '3' || w === 'ba';
      let lastEndIdx = -1;
      for (let i = 0; i < normWords.length; i++) {
        const w0 = normWords[i];
        const w1 = normWords[i + 1] || '';
        const w2 = normWords[i + 2] || '';
        // 1-word: "123"
        if (w0 === '123') {
          lastEndIdx = i + 1;
          continue;
        }
        // 2-word: "12 3", "1 23"
        if ((w0 === '12' && isThree(w1)) || (isOne(w0) && w1 === '23')) {
          lastEndIdx = i + 2;
          continue;
        }
        // 3-word: "1 2 3", "một hai ba", or mixed ("1 hai 3", "một 2 3", ...)
        if (isOne(w0) && isTwo(w1) && isThree(w2)) {
          lastEndIdx = i + 3;
          continue;
        }
      }
      if (lastEndIdx < 0) return null;
      return words.slice(lastEndIdx).join(' ').trim();
    };

    const isAutoVoiceEnabled = () => {
      try {
        const v = localStorage.getItem(AUTO_VOICE_KEY);
        return v === null ? true : v === '1';
      } catch (_) {
        return true;
      }
    };
    const isVoiceLetGoEnabled = () => {
      try {
        const v = localStorage.getItem(VOICE_LETGO_KEY);
        return v === null ? true : v === '1';
      } catch (_) {
        return true;
      }
    };

    const autoVoiceToggleEl = document.getElementById('auto-voice-toggle');
    const syncAutoVoiceUI = () => {
      if (!autoVoiceToggleEl) return;
      const on = isAutoVoiceEnabled();
      autoVoiceToggleEl.querySelectorAll('[data-auto-voice]').forEach((b) => {
        b.classList.toggle('active', (b.dataset.autoVoice === '1') === on);
      });
    };
    syncAutoVoiceUI();

    const voiceLetGoToggleEl = document.getElementById('voice-letgo-toggle');
    const syncVoiceLetGoUI = () => {
      if (!voiceLetGoToggleEl) return;
      const on = isVoiceLetGoEnabled();
      voiceLetGoToggleEl.querySelectorAll('[data-voice-letgo]').forEach((b) => {
        b.classList.toggle('active', (b.dataset.voiceLetgo === '1') === on);
      });
    };
    syncVoiceLetGoUI();

    const voiceBtn = document.getElementById('btn-ai-voice');
    const quickVoiceBtn = document.getElementById('btn-ai-voice-quick');
    const voiceLivePill = document.getElementById('ai-voice-live-pill');
    const voiceLiveText = document.getElementById('ai-voice-live-text');
    const voiceDoneBtn = document.getElementById('btn-ai-voice-done');
    const voiceCancelBtn = document.getElementById('btn-ai-voice-cancel');
    let toggleVoiceCommand = null;

    if (voiceBtn || quickVoiceBtn) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      let rec = null;
      let listening = false;
      let wakeArmed = false; // true = actively capturing command (either after "Hey AI" or manual click)
      let standbyMode = false; // true = listening silently for "Hey AI"
      let latestTranscript = '';
      let voiceCancelled = false;
      let voiceManualSend = false;
      let voiceSentByLetGo = false;
      let gestureArmed = false;
      let micBlockedNeedsGesture = false;
      let restartTimer = null;
      let consecutiveErrors = 0;

      const isAnyLessonAudioPlaying = () => {
        const ap = document.getElementById('audio-player');
        if (ap && !ap.paused && !ap.ended) return true;
        const bcp = document.getElementById('bm-clip-audio');
        if (bcp && !bcp.paused && !bcp.ended) return true;
        return false;
      };

      const clearRestartTimer = () => {
        if (restartTimer) {
          clearTimeout(restartTimer);
          restartTimer = null;
        }
      };

      const syncVoiceVisualUI = () => {
        const isActiveCapture = listening && wakeArmed;
        const isStandby = listening && standbyMode && !wakeArmed;
        [voiceBtn, quickVoiceBtn].forEach((b) => {
          if (!b) return;
          b.classList.toggle('is-listening', isActiveCapture);
          b.classList.toggle('is-standby', isStandby);
          if (isActiveCapture) {
            b.title = 'Đang ghi lệnh... (nói "Let go" hoặc bấm để gửi ngay)';
          } else if (isStandby) {
            b.title = 'Đang trực chờ "1 2 3 ... Let go" (bấm để nói ngay)';
          } else {
            b.title = b === quickVoiceBtn ? 'Nói ra lệnh nhanh cho AI (Alt + V)' : 'Ra lệnh / hỏi bằng giọng nói (Mic)';
          }
        });
        if (voiceLivePill) {
          voiceLivePill.classList.toggle('hidden', !(isActiveCapture || isStandby));
          voiceLivePill.classList.toggle('is-standby', isStandby);
        }
        if (voiceDoneBtn) {
          voiceDoneBtn.classList.toggle('hidden', isStandby);
        }
        if (voiceLiveText) {
          if (isStandby) {
            voiceLiveText.textContent = 'Đang chờ: "1 2 3 ... Let go"';
          } else if (!isActiveCapture) {
            voiceLiveText.textContent = 'Đang nghe lệnh...';
          }
        }
      };

      const stopVoice = (cancel = false, manualSend = false) => {
        clearRestartTimer();
        voiceCancelled = cancel;
        voiceManualSend = manualSend;
        if (rec) {
          try { rec.stop(); } catch (_) {}
        }
        if (cancel) {
          listening = false;
          wakeArmed = false;
          standbyMode = false;
          syncVoiceVisualUI();
        }
      };

      const scheduleStandbyRestart = (delayMs = 500) => {
        clearRestartTimer();
        if (!isAutoVoiceEnabled() || !isVoiceLetGoEnabled() || !SpeechRec) return;
        if (document.visibilityState === 'hidden' || isAnyLessonAudioPlaying()) return;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!listening && isAutoVoiceEnabled() && isVoiceLetGoEnabled() && document.visibilityState !== 'hidden' && !isAnyLessonAudioPlaying()) {
            startVoiceSession({ autoTriggered: true, standby: true });
          }
        }, delayMs);
      };

      const armFirstGestureAutoMic = () => {
        if (gestureArmed || !isAutoVoiceEnabled()) return;
        gestureArmed = true;
        showToast('🎙️ Bấm bất kỳ đâu trên trang (hoặc nút Mic) 1 lần để bật chế độ "1 2 3 ... Let go".');
        const onFirstGesture = (ev) => {
          document.removeEventListener('pointerdown', onFirstGesture, true);
          document.removeEventListener('keydown', onFirstGesture, true);
          gestureArmed = false;
          if (!isAutoVoiceEnabled() || listening) return;
          if (ev.target && (ev.target.closest?.('#btn-ai-voice-quick') || ev.target.closest?.('#btn-ai-voice'))) return;
          startVoiceSession({ autoTriggered: true, standby: isVoiceLetGoEnabled() });
        };
        document.addEventListener('pointerdown', onFirstGesture, true);
        document.addEventListener('keydown', onFirstGesture, true);
      };

      const extractAfterLastWakeWord = (text) => findAfterLastWakeWord(text);

      const startVoiceSession = (opts = {}) => {
        const autoTriggered = Boolean(opts.autoTriggered);
        const wantStandby = Boolean(opts.standby);
        clearRestartTimer();

        if (!SpeechRec) {
          if (!autoTriggered) showToast('Trình duyệt chưa hỗ trợ nhận diện giọng nói (hãy dùng Chrome hoặc Edge).');
          return;
        }

        // If already running in background standby and user clicks Mic manually -> switch straight to Armed capture!
        if (listening && rec) {
          if (standbyMode && !wakeArmed && !autoTriggered) {
            standbyMode = false;
            wakeArmed = true;
            latestTranscript = '';
            if (voiceLiveText) {
              voiceLiveText.textContent = isVoiceLetGoEnabled()
                ? 'Đang nghe... nói lệnh rồi nói "Let go" để gửi'
                : 'Đang nghe... hãy nói lệnh (vd: "Mở Cam 1 List 1")';
            }
            syncVoiceVisualUI();
            return;
          }
          if (!autoTriggered) stopVoice(false, true);
          return;
        }

        if (!autoTriggered) {
          // Manual click pauses any playing Listening audio so mic hears user clearly
          try {
            const ap = document.getElementById('audio-player');
            if (ap && !ap.paused) ap.pause();
            const bcp = document.getElementById('bm-clip-audio');
            if (bcp && !bcp.paused) bcp.pause();
          } catch (_) {}
        } else if (isAnyLessonAudioPlaying()) {
          return;
        }

        try {
          const letGoMode = isVoiceLetGoEnabled();
          standbyMode = wantStandby && letGoMode;
          wakeArmed = !standbyMode;
          latestTranscript = '';
          voiceCancelled = false;
          voiceManualSend = false;
          voiceSentByLetGo = false;

          rec = new SpeechRec();
          rec.lang = 'vi-VN';
          rec.interimResults = true;
          rec.continuous = letGoMode;

          rec.onstart = () => {
            listening = true;
            consecutiveErrors = 0;
            micBlockedNeedsGesture = false;
            syncVoiceVisualUI();
            if (wakeArmed && voiceLiveText) {
              voiceLiveText.textContent = letGoMode
                ? 'Đang nghe... nói lệnh rồi nói "Let go" để gửi'
                : 'Đang nghe... hãy nói lệnh (vd: "Mở Cam 1 List 1")';
            }
          };

          rec.onresult = (ev) => {
            let full = '';
            for (let i = 0; i < ev.results.length; i++) {
              full += ev.results[i][0]?.transcript || '';
            }
            const rawTrim = full.trim();
            if (!rawTrim) return;

            let commandText = rawTrim;

            // In Always-On Standby ("Hey AI ... Let go"), stay in standby until "Hey AI" is spoken!
            if (standbyMode) {
              const afterWake = extractAfterLastWakeWord(rawTrim);
              if (afterWake === null) {
                // Show brief muted live tail so user sees Mic is alive & what ASR hears
                if (voiceLiveText && !wakeArmed) {
                  const tail = rawTrim.split(/\s+/).slice(-4).join(' ');
                  voiceLiveText.textContent = `Chờ "1 2 3"... (nghe: ${tail})`;
                }
                return;
              }
              if (!wakeArmed) {
                wakeArmed = true;
                syncVoiceVisualUI();
              }
              commandText = afterWake;
            } else if (letGoMode) {
              // If user started manually OR said "Hey AI" anyway, strip leading wake word cleanly
              const afterWake = extractAfterLastWakeWord(rawTrim);
              if (afterWake !== null) commandText = afterWake;
            }

            if (letGoMode && !voiceSentByLetGo) {
              const cleanedCmd = stripTrailingLetGo(commandText);
              if (cleanedCmd) {
                voiceSentByLetGo = true;
                latestTranscript = cleanedCmd;
                inputEl.value = cleanedCmd;
                inputEl.style.height = 'auto';
                inputEl.style.height = `${Math.min(120, inputEl.scrollHeight)}px`;
                if (voiceLiveText) voiceLiveText.textContent = `🚀 Đang gửi: "${cleanedCmd}"`;
                try { rec.stop(); } catch (_) {}
                if (!aiState.streaming) {
                  if (!aiState.open) openDrawer(false);
                  sendPrompt(cleanedCmd);
                }
                return;
              }
            }

            latestTranscript = commandText;
            if (wakeArmed && voiceLiveText) {
              voiceLiveText.textContent = commandText
                ? (letGoMode ? `"${commandText}" — nói "Let go" để gửi` : `"${commandText}"`)
                : 'Đã nghe "1 2 3"... mời bạn đọc lệnh rồi nói "Let go"';
            }
            if (wakeArmed) {
              inputEl.value = commandText;
              inputEl.style.height = 'auto';
              inputEl.style.height = `${Math.min(120, inputEl.scrollHeight)}px`;
            }
          };

          rec.onerror = (ev) => {
            listening = false;
            wakeArmed = false;
            standbyMode = false;
            syncVoiceVisualUI();
            if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
              micBlockedNeedsGesture = true;
              if (autoTriggered) armFirstGestureAutoMic();
              else showToast('Hãy cho phép quyền Micro trên trình duyệt để ra lệnh bằng giọng nói.');
              return;
            }
            if (ev.error === 'no-speech' || ev.error === 'aborted') {
              return;
            }
            consecutiveErrors++;
            if (!autoTriggered) {
              showToast(`Lỗi nhận diện giọng nói: ${ev.error}`);
            }
          };

          rec.onend = () => {
            const wasCancelled = voiceCancelled;
            const wasManualSend = voiceManualSend;
            const alreadySent = voiceSentByLetGo;
            const wasArmed = wakeArmed;
            listening = false;
            wakeArmed = false;
            standbyMode = false;
            syncVoiceVisualUI();

            const strippedEnd = stripTrailingLetGo(latestTranscript);
            const spoken = (strippedEnd !== null ? strippedEnd : latestTranscript).trim();
            if (!alreadySent && !wasCancelled && wasArmed && spoken && !aiState.streaming) {
              if (!letGoMode || wasManualSend) {
                if (!aiState.open) openDrawer(false);
                sendPrompt(spoken);
              }
            }

            // Always-On Standby: automatically resume listening for next "Hey AI ... Let go"
            if (!micBlockedNeedsGesture && isAutoVoiceEnabled() && isVoiceLetGoEnabled() && consecutiveErrors < 4) {
              const delay = alreadySent ? 900 : Math.min(3000, 450 + consecutiveErrors * 500);
              scheduleStandbyRestart(delay);
            }
          };

          rec.start();
        } catch (_) {
          listening = false;
          wakeArmed = false;
          standbyMode = false;
          syncVoiceVisualUI();
          if (autoTriggered) armFirstGestureAutoMic();
          else showToast('Không thể khởi động Micro — hãy thử lại.');
        }
      };

      toggleVoiceCommand = () => startVoiceSession({ autoTriggered: false, standby: false });

      voiceBtn?.addEventListener('click', toggleVoiceCommand);
      quickVoiceBtn?.addEventListener('click', toggleVoiceCommand);
      voiceDoneBtn?.addEventListener('click', () => stopVoice(false, true));
      voiceCancelBtn?.addEventListener('click', () => stopVoice(true, false));

      autoVoiceToggleEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-auto-voice]');
        if (!btn) return;
        const on = btn.dataset.autoVoice === '1';
        try { localStorage.setItem(AUTO_VOICE_KEY, on ? '1' : '0'); } catch (_) {}
        syncAutoVoiceUI();
        if (on) {
          showToast('🎙️ Đã bật chế độ luôn nghe rảnh tay ("1 2 3 ... Let go").');
          if (!listening) startVoiceSession({ autoTriggered: false, standby: isVoiceLetGoEnabled() });
        } else {
          stopVoice(true, false);
          showToast('Đã tắt chế độ luôn nghe rảnh tay.');
        }
      });

      voiceLetGoToggleEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-voice-letgo]');
        if (!btn) return;
        const on = btn.dataset.voiceLetgo === '1';
        try { localStorage.setItem(VOICE_LETGO_KEY, on ? '1' : '0'); } catch (_) {}
        syncVoiceLetGoUI();
        if (listening) stopVoice(true, false);
        showToast(on ? '🚀 Đã bật khẩu lệnh "1 2 3 ... Let go".' : 'Đã tắt "1 2 3 ... Let go" — tự gửi khi ngừng nói.');
        if (on && isAutoVoiceEnabled()) scheduleStandbyRestart(400);
      });

      // Auto-mute standby mic while Listening audio plays; auto-resume when paused/ended
      ['audio-player', 'bm-clip-audio'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('play', () => {
          if (listening && standbyMode && !wakeArmed) {
            stopVoice(true, false);
          }
        });
        el.addEventListener('pause', () => scheduleStandbyRestart(550));
        el.addEventListener('ended', () => scheduleStandbyRestart(550));
      });

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (listening && standbyMode && !wakeArmed) stopVoice(true, false);
        } else {
          scheduleStandbyRestart(500);
        }
      });

      // Auto-open Standby Mic on page load when enabled
      if (isAutoVoiceEnabled() && SpeechRec) {
        setTimeout(() => {
          if (isAutoVoiceEnabled() && !listening && !isAnyLessonAudioPlaying()) {
            startVoiceSession({ autoTriggered: true, standby: isVoiceLetGoEnabled() });
          }
        }, 350);
      }
    }

    // Free drag-to-resize & Fullscreen toggle for AI Tutor Drawer (Desktop)
    const aiResizer = document.getElementById('ai-drawer-resizer');
    const aiExpandBtn = document.getElementById('btn-ai-expand');
    const AI_WIDTH_STORAGE = 'ielts_kb_ai_drawer_w_v1';
    const AI_FS_STORAGE = 'ielts_kb_ai_drawer_fs_v1';
    const ICON_EXPAND =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    const ICON_SHRINK =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

    const setDrawerFullscreen = (on, persist = true) => {
      drawer.classList.toggle('is-fullscreen', Boolean(on));
      syncAiDockLayout();
      if (aiExpandBtn) {
        aiExpandBtn.innerHTML = on ? ICON_SHRINK : ICON_EXPAND;
        aiExpandBtn.title = on ? 'Thu gọn khung AI' : 'Phóng to toàn màn hình';
        aiExpandBtn.setAttribute('aria-label', aiExpandBtn.title);
      }
      if (persist) {
        try { localStorage.setItem(AI_FS_STORAGE, on ? '1' : '0'); } catch (_) {}
      }
    };

    const setSharedDrawerWidth = (px) => {
      const val = `${Math.round(px)}px`;
      document.documentElement.style.setProperty('--ai-drawer-w', val);
    };

    const applyDrawerWidth = (px) => {
      const vw = window.innerWidth || 1280;
      const clamped = Math.min(vw, Math.max(320, Math.round(px)));
      if (clamped >= vw - 24) {
        setDrawerFullscreen(true, true);
        return;
      }
      setDrawerFullscreen(false, true);
      setSharedDrawerWidth(clamped);
      try { localStorage.setItem(AI_WIDTH_STORAGE, String(clamped)); } catch (_) {}
    };

    // Restore saved drawer width / fullscreen state
    try {
      const savedW = parseInt(localStorage.getItem(AI_WIDTH_STORAGE) || '', 10);
      if (Number.isFinite(savedW) && savedW >= 320) {
        setSharedDrawerWidth(Math.min(savedW, window.innerWidth));
      }
      if (localStorage.getItem(AI_FS_STORAGE) === '1') {
        setDrawerFullscreen(true, false);
      }
    } catch (_) {}

    aiExpandBtn?.addEventListener('click', () => {
      const nextFs = !drawer.classList.contains('is-fullscreen');
      setDrawerFullscreen(nextFs, true);
    });

    if (aiResizer) {
      let dragging = false;
      aiResizer.addEventListener('pointerdown', (e) => {
        if (window.matchMedia('(max-width: 768px)').matches) return;
        e.preventDefault();
        dragging = true;
        drawer.classList.add('is-resizing');
        document.body.classList.add('ai-resizing');
        document.body.style.cursor = 'ew-resize';
        aiResizer.setPointerCapture?.(e.pointerId);
      });
      aiResizer.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const vw = window.innerWidth || 1280;
        const nextW = Math.min(vw, Math.max(320, vw - e.clientX));
        if (nextW >= vw - 24) {
          drawer.classList.add('is-fullscreen');
          document.body.classList.remove('ai-docked');
          if (aiExpandBtn) aiExpandBtn.innerHTML = ICON_SHRINK;
        } else {
          drawer.classList.remove('is-fullscreen');
          document.body.classList.toggle('ai-docked', aiState.open);
          if (aiExpandBtn) aiExpandBtn.innerHTML = ICON_EXPAND;
          setSharedDrawerWidth(nextW);
        }
      });
      const stopResize = (e) => {
        if (!dragging) return;
        dragging = false;
        drawer.classList.remove('is-resizing');
        document.body.classList.remove('ai-resizing');
        document.body.style.cursor = '';
        aiResizer.releasePointerCapture?.(e.pointerId);
        const vw = window.innerWidth || 1280;
        const finalW = vw - e.clientX;
        applyDrawerWidth(finalW);
      };
      aiResizer.addEventListener('pointerup', stopResize);
      aiResizer.addEventListener('pointercancel', stopResize);
      aiResizer.addEventListener('dblclick', () => {
        setDrawerFullscreen(false, true);
        document.documentElement.style.removeProperty('--ai-drawer-w');
        try { localStorage.removeItem(AI_WIDTH_STORAGE); } catch (_) {}
      });
    }

    // Live-sync highlighted text from lesson workspace while AI side-by-side panel is open
    document.querySelector('.app-main')?.addEventListener('mouseup', () => {
      if (!aiState.open) return;
      try {
        const sel = window.getSelection()?.toString().trim() || '';
        if (sel.length >= 2 && sel.length <= 1200 && sel !== aiState.selectedText) {
          aiState.selectedText = sel;
          renderMessages();
        }
      } catch (_) {}
    });

    // Global Alt+A to toggle AI Tutor, Alt+V to speak voice command, Esc to close
    document.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (aiState.open) closeDrawer();
        else openDrawer(false);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        if (typeof toggleVoiceCommand === 'function') toggleVoiceCommand();
      } else if (e.key === 'Escape' && aiState.open) {
        e.preventDefault();
        closeDrawer();
      }
    });
  }

  // =========================================================
  // NOTEBOOKLM EXPORT STUDIO (4 SCENARIOS: LESSON / REVIEW / TOPICS / WRITING)
  // =========================================================
  function slugifyFilename(str) {
    return String(str || 'pack')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'pack';
  }

  function initNotebookLmStudio() {
    const modal = document.getElementById('nlm-modal');
    const closeBtn = document.getElementById('nlm-modal-close');
    const subEl = document.getElementById('nlm-modal-sub');
    const optionsEl = document.getElementById('nlm-options-row');
    const statsEl = document.getElementById('nlm-stats-pill');
    const previewEl = document.getElementById('nlm-preview-code');
    const promptEl = document.getElementById('nlm-podcast-prompt');
    const copyPromptBtn = document.getElementById('btn-nlm-copy-prompt');
    const downloadBtn = document.getElementById('btn-nlm-download');
    const copyOpenBtn = document.getElementById('btn-nlm-copy-open');
    if (!modal || !previewEl || !promptEl) return;

    const nlmState = {
      mode: 'passage',
      opts: {
        includeVocab: true,
        includeQA: true,
        includeSrs: true,
        includeBm: true,
      },
      currentPack: null,
    };

    const getFilteredBookmarksForExport = () => {
      const all = Array.from(state.progress.savedSentences.values());
      const q = normalizeText(state.bmQuickSearch || '');
      return all.filter((item) => {
        if (state.bmSkillFilter !== 'all' && item.skill !== state.bmSkillFilter) return false;
        if (state.bmStatusFilter === 'unresolved' && item.resolved) return false;
        if (state.bmStatusFilter === 'resolved' && !item.resolved) return false;
        if (state.bmBookFilter !== 'all' && String(item.book) !== String(state.bmBookFilter)) return false;
        if (state.bmTestFilter !== 'all' && String(item.test) !== String(state.bmTestFilter)) return false;
        if (state.bmPartFilter !== 'all') {
          const p = state.passagesById.get(item.passageId);
          const pk = p
            ? `${String(p.skill || '').toLowerCase()}|${String(p.part || '').toLowerCase()}`
            : `${String(item.skill || '').toLowerCase()}|${String(item.part || '').toLowerCase()}`;
          if (pk !== state.bmPartFilter) return false;
        }
        if (q) {
          const hay = normalizeText(`${item.text || ''} ${item.note || ''} ${item.title || ''}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    };

    const formatVocabBullet = (e) => {
      const term = e.word || e.phrase || '';
      const extra = e.type === 'vocab' ? getVocabExtra(e.key) : null;
      const meta = [e.cefr, e.pos, e.ipa].filter(Boolean).join(' • ');
      let line = `- **${term}**${meta ? ` (${meta})` : ''}: ${e.meaning_vi || ''}`;
      if (extra && Array.isArray(extra.collocations) && extra.collocations.length) {
        line += ` | Collocations: *${extra.collocations.slice(0, 3).join(', ')}*`;
      }
      if (extra && extra.example_en) {
        line += `\n  - Example: "${extra.example_en}"`;
      }
      const userNote = state.progress.vocabNotes?.[`${e.type}|${e.key}`];
      if (userNote) line += `\n  - My note: ${userNote}`;
      return line;
    };

    const buildPack = (mode) => {
      const dateStr = new Date().toISOString().slice(0, 10);

      // 1A. Reading / Listening Passage
      if (mode === 'passage') {
        const p = state.passagesById.get(state.selectedPassageId);
        if (!p) {
          return {
            subtitle: 'Chưa mở bài Reading / Listening nào',
            filename: `10ielts-passage-${dateStr}.md`,
            markdown: '# Chưa có bài học đang mở\nHãy mở một bài Reading hoặc Listening trong mục Cambridge trước.',
            podcastPrompt: '',
            statsLabel: '0 từ',
          };
        }
        const isL = String(p.skill || '').toLowerCase() === 'listening';
        const skillLabel = isL ? 'Listening' : 'Reading';
        const paras = Array.isArray(p.passage_text) ? p.passage_text : [];
        const lines = [
          `# IELTS Cambridge ${p.book} — Test ${p.test} — ${skillLabel} ${p.part}: ${p.title}`,
          '',
          `- **Skill:** ${skillLabel}`,
          `- **Part:** ${p.part}`,
          `- **Topics:** ${(p.topics || []).join(', ') || 'General'}`,
          '',
          `## ${isL ? 'Audio Transcript' : 'Reading Passage'} (Structured by Section)`,
          '',
        ];
        paras.forEach((txt, idx) => {
          lines.push(`### ${isL ? 'Segment' : 'Paragraph'} ${idx + 1}`);
          lines.push(String(txt || '').trim());
          lines.push('');
        });

        if (nlmState.opts.includeVocab) {
          const pEntries = state.allEntries.filter((e) =>
            (e.occurrences || []).some((o) => o.passage_id === p.id)
          );
          const cefrRank = { C2: 4, C1: 3, B2: 2, B1: 1 };
          const topVocab = pEntries
            .slice()
            .sort((a, b) => (cefrRank[b.cefr] || 0) - (cefrRank[a.cefr] || 0))
            .slice(0, 45);
          if (topVocab.length > 0) {
            lines.push(`## Key Academic Vocabulary & Phrasal Verbs (${topVocab.length} items)`);
            lines.push('');
            topVocab.forEach((e) => lines.push(formatVocabBullet(e)));
            lines.push('');
          }
        }

        if (nlmState.opts.includeQA && Array.isArray(p.questions) && p.questions.length > 0) {
          const qState = getQuizState(p.id);
          lines.push('## Questions, Official Answers & Traps');
          lines.push('');
          for (const grp of p.questions) {
            if (grp.title) lines.push(`### ${grp.title}`);
            for (const it of grp.items || []) {
              const num = String(it.num || '').trim();
              const ans = String(it.answer || '').trim();
              const userVal = qState?.answers ? String(qState.answers[num] || '').trim() : '';
              let userTag = '';
              if (userVal) {
                userTag = checkSingleAnswer(userVal, ans)
                  ? ' [User answered: CORRECT]'
                  : ` [USER MISTAKE: answered "${userVal}" instead of "${ans}"]`;
              }
              lines.push(`- **${num}:** ${String(it.text || '').trim()} → **Answer:** \`${ans}\`${userTag}`);
              if (it.explanation) lines.push(`  - Explanation: ${String(it.explanation).trim()}`);
            }
            lines.push('');
          }
        }

        const md = lines.join('\n').trim();
        return {
          subtitle: `Cam ${p.book} • Test ${p.test} • ${skillLabel} ${p.part} — ${p.title}`,
          filename: `10ielts-Cam${p.book}-T${p.test}-${isL ? 'L' : 'R'}${slugifyFilename(p.part)}.md`,
          markdown: md,
          podcastPrompt:
            `Host an engaging 8–10 minute IELTS study podcast in clear upper-intermediate (B2) English about "${p.title}" (Cambridge ${p.book} Test ${p.test}). ` +
            `Walk through the main ideas section by section, naturally explain 6–8 key B2–C2 academic words with everyday examples, and highlight the trickiest IELTS question traps or paraphrases.`,
          statsLabel: `${paras.length} đoạn • ~${countWords(md).toLocaleString()} từ`,
        };
      }

      // 1B. Single Writing Task
      if (mode === 'writing_single') {
        const w = state.writingById.get(state.selectedWritingId);
        if (!w) {
          return {
            subtitle: 'Chưa mở bài Writing nào',
            filename: `10ielts-writing-${dateStr}.md`,
            markdown: '# Chưa có bài Writing đang mở',
            podcastPrompt: '',
            statsLabel: '0 từ',
          };
        }
        const draft = loadWritingDraft(w.id).trim();
        const lines = [
          `# IELTS Writing Task ${w.task} — Cambridge ${w.book} Test ${w.test}: ${w.title}`,
          '',
          `- **Task:** Writing Task ${w.task}`,
          `- **Question Type:** ${w.question_type || 'General'}`,
          '',
          '## Official Prompt',
          '',
          ...(w.prompt || []).map((t) => String(t).trim()),
          '',
          `## Band 8+ Model Essay (${w.sample_word_count || 0} words)`,
          '',
          ...(w.sample_answer || []).map((t, i) => `### Paragraph ${i + 1}\n${String(t).trim()}\n`),
        ];
        if (draft) {
          lines.push(`## My Practice Draft (${countWords(draft)} words)`, '', draft, '');
        }
        const md = lines.join('\n').trim();
        return {
          subtitle: `Cam ${w.book} • Test ${w.test} • Writing Task ${w.task}${w.question_type ? ` (${w.question_type})` : ''}`,
          filename: `10ielts-Cam${w.book}-T${w.test}-Writing-T${w.task}.md`,
          markdown: md,
          podcastPrompt:
            `Act as two Band 8.5 IELTS Writing examiners discussing this Task ${w.task} (${w.question_type || 'essay'}) prompt in clear English. ` +
            `Break down why the Overview/Thesis and paragraph structure score high, highlight 8 reusable Band 8 collocations` +
            (draft ? `, and critique the included user draft with specific upgrade suggestions.` : '.'),
          statsLabel: `Bài mẫu ${w.sample_word_count || 0} từ${draft ? ` + Bài tự viết ${countWords(draft)} từ` : ''}`,
        };
      }

      // 1C. Single Speaking Part
      if (mode === 'speaking_single') {
        const s = state.speakingById.get(state.selectedSpeakingId);
        if (!s) {
          return {
            subtitle: 'Chưa mở bài Speaking nào',
            filename: `10ielts-speaking-${dateStr}.md`,
            markdown: '# Chưa có bài Speaking đang mở',
            podcastPrompt: '',
            statsLabel: '0 từ',
          };
        }
        const note = loadSpeakingNote(s.id).trim();
        const lines = [
          `# IELTS Speaking Part ${s.part} — Cambridge ${s.book} Test ${s.test}: ${s.title}`,
          '',
        ];
        if (s.part === 2 && s.cue_card) {
          lines.push('## Part 2 Cue Card', '', `**${s.cue_card.prompt}**`, '', 'You should say:');
          (s.cue_card.bullets || []).forEach((b) => lines.push(`- ${b}`));
          lines.push('');
        } else {
          lines.push(`## Part ${s.part} Questions`, '');
          (s.sections || []).forEach((sec) => {
            if (sec.heading) lines.push(`### ${sec.heading}`);
            (sec.questions || []).forEach((q, idx) => lines.push(`${idx + 1}. ${q}`));
            lines.push('');
          });
        }
        if (note) lines.push('## My Speaking Notes & Ideas', '', note, '');
        const md = lines.join('\n').trim();
        return {
          subtitle: `Cam ${s.book} • Test ${s.test} • Speaking Part ${s.part} — ${s.title}`,
          filename: `10ielts-Cam${s.book}-T${s.test}-Speaking-P${s.part}.md`,
          markdown: md,
          podcastPrompt:
            `Run a lively IELTS Speaking Part ${s.part} coaching podcast in natural conversational English. ` +
            `Model natural Band 8 spoken answers (avoid robotic academic phrasing), explain 6–8 idiomatic expressions, and encourage the listener to jump in using Interactive Mode to practice answering.`,
          statsLabel: `~${countWords(md).toLocaleString()} từ`,
        };
      }

      // 2. Review Screen (SRS Vocabulary + Saved Sentences)
      if (mode === 'review') {
        const srsItems = nlmState.opts.includeSrs ? (state.srs.queue || []).slice(0, 80) : [];
        const bmItems = nlmState.opts.includeBm ? getFilteredBookmarksForExport().slice(0, 60) : [];
        const lines = [
          `# IELTS Personal Review Pack — ${dateStr}`,
          '',
          `- **SRS Vocabulary included:** ${srsItems.length}`,
          `- **Saved Sentences included:** ${bmItems.length}`,
          '',
        ];
        if (srsItems.length > 0) {
          lines.push(`## 1. Target Vocabulary to Master (${srsItems.length} words)`, '');
          srsItems.forEach((it) => {
            if (it && it.entry) lines.push(formatVocabBullet(it.entry));
          });
          lines.push('');
        }
        if (bmItems.length > 0) {
          lines.push(`## 2. Challenging Reading & Listening Sentences (${bmItems.length} sentences)`, '');
          bmItems.forEach((b, idx) => {
            const tag = b.skill === 'listening' ? 'Listening (hard to catch)' : 'Reading (hard to understand)';
            lines.push(`${idx + 1}. **"${String(b.text || '').trim()}"**`);
            lines.push(`   - Source: Cam ${b.book} Test ${b.test} ${b.part || ''} — ${b.title || ''} (${tag})`);
            if (b.note) lines.push(`   - My note: ${b.note}`);
          });
          lines.push('');
        }
        if (srsItems.length === 0 && bmItems.length === 0) {
          lines.push('*(Chưa có từ SRS hoặc câu cần ôn nào khớp bộ lọc hiện tại. Hãy gắn ★ Lưu ý từ vựng hoặc lưu câu cần ôn trước nhé!)*');
        }
        const md = lines.join('\n').trim();
        return {
          subtitle: `Bộ lọc Ôn tập hiện tại (${srsItems.length} từ SRS • ${bmItems.length} câu cần ôn)`,
          filename: `10ielts-Review-SRS-${dateStr}.md`,
          markdown: md,
          podcastPrompt:
            `Create a 10-minute active-recall IELTS vocabulary and listening review podcast in clear English. ` +
            `Weave the target words and tricky sentences from this source naturally into realistic conversations, briefly explaining nuances, collocations, and pronunciation/linking traps so the listener remembers them effortlessly.`,
          statsLabel: `${srsItems.length} từ SRS • ${bmItems.length} câu • ~${countWords(md).toLocaleString()} từ`,
        };
      }

      // 3. Topics Screen (Filtered Vocab + Paraphrases by Topic)
      if (mode === 'topics') {
        const topicLabel = state.topicFilter === 'all' ? 'All IELTS Topics' : state.topicFilter;
        const cefrLabel = state.cefrFilter === 'all' ? 'B1–C2' : state.cefrFilter;
        const items = (state.vocabRender.items || []).slice(0, 100);
        const byCefr = { C2: [], C1: [], B2: [], B1: [] };
        items.forEach((e) => {
          const lv = byCefr[e.cefr] ? e.cefr : 'B2';
          byCefr[lv].push(e);
        });
        const lines = [
          `# IELTS Vocabulary & Paraphrase Bank — ${topicLabel} (${cefrLabel})`,
          '',
          `- **Topic Filter:** ${topicLabel}`,
          `- **CEFR Filter:** ${cefrLabel}`,
          `- **Total Exported Entries:** ${items.length}`,
          '',
        ];
        for (const lv of ['C2', 'C1', 'B2', 'B1']) {
          if (byCefr[lv].length === 0) continue;
          lines.push(`## CEFR ${lv} (${byCefr[lv].length} items)`, '');
          byCefr[lv].forEach((e) => lines.push(formatVocabBullet(e)));
          lines.push('');
        }
        if (state.db && Array.isArray(state.db.paraphrases) && state.db.paraphrases.length > 0 && state.topicFilter !== 'all') {
          const paras = state.db.paraphrases
            .filter((pr) => (pr.topics || []).includes(state.topicFilter))
            .slice(0, 30);
          if (paras.length > 0) {
            lines.push(`## High-Frequency Cambridge Paraphrases (${paras.length})`, '');
            paras.forEach((pr) => {
              lines.push(`- **In Question:** "${pr.in_question}" ↔ **In Passage:** "${pr.in_passage}" *(Cam ${pr.book} T${pr.test})*`);
            });
            lines.push('');
          }
        }
        const md = lines.join('\n').trim();
        return {
          subtitle: `Chủ đề: ${topicLabel} • CEFR: ${cefrLabel} (${items.length} mục đầu tiên)`,
          filename: `10ielts-Topic-${slugifyFilename(topicLabel)}.md`,
          markdown: md,
          podcastPrompt:
            `Host a thematic IELTS vocabulary deep-dive podcast on "${topicLabel}" in clear English. ` +
            `Group the vocabulary and collocations by sub-themes, show how to apply them naturally in Writing Task 2 and Speaking Part 3, and highlight key Cambridge paraphrases.`,
          statsLabel: `${items.length} từ/cụm • ~${countWords(md).toLocaleString()} từ`,
        };
      }

      // 4. Writing List Screen (Filtered Collection of Model Essays)
      const q = normalizeText(state.writingSearch || '');
      const filteredW = (state.writingItems || []).filter((w) => {
        if (state.writingTaskFilter !== 'all' && String(w.task) !== String(state.writingTaskFilter)) return false;
        if (state.writingBookFilter !== 'all' && String(w.book) !== String(state.writingBookFilter)) return false;
        if (state.writingTypeFilters && state.writingTypeFilters.size > 0) {
          if (!state.writingTypeFilters.has(w.question_type)) return false;
        }
        if (q) {
          const hay = normalizeText(`${w.title} ${w.question_type || ''} ${(w.prompt || []).join(' ')}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const picked = filteredW.slice(0, 24);
      const typeNames = state.writingTypeFilters && state.writingTypeFilters.size > 0
        ? Array.from(state.writingTypeFilters).join(', ')
        : state.writingTaskFilter === 'all'
          ? 'Task 1 & Task 2'
          : `Task ${state.writingTaskFilter}`;
      const lines = [
        `# IELTS Cambridge Writing Model Collection — ${typeNames}`,
        '',
        `- **Filter:** ${typeNames}${state.writingBookFilter !== 'all' ? ` • Cambridge ${state.writingBookFilter}` : ' • Cambridge 1–21'}`,
        `- **Essays Included:** ${picked.length} / ${filteredW.length}`,
        '',
      ];
      picked.forEach((w) => {
        lines.push(`## Cam ${w.book} Test ${w.test} — Task ${w.task}${w.question_type ? ` (${w.question_type})` : ''}: ${w.title}`);
        lines.push('');
        lines.push('**Prompt:** ' + (w.prompt || []).join(' '));
        lines.push('');
        lines.push(`**Model Essay (${w.sample_word_count || 0} words):**`);
        lines.push('');
        (w.sample_answer || []).forEach((para) => lines.push(para, ''));
      });
      const md = lines.join('\n').trim();
      return {
        subtitle: `Tuyển tập Writing: ${typeNames} (${picked.length} bài mẫu)`,
        filename: `10ielts-Writing-${slugifyFilename(typeNames)}.md`,
        markdown: md,
        podcastPrompt:
          `Act as two senior IELTS Writing coaches analyzing this collection of Cambridge "${typeNames}" model essays. ` +
          `Synthesize the common winning blueprint (Introduction, Overview/Thesis, Body paragraph logic), top 10 reusable Band 8+ linking structures, and the biggest mistakes students make on this question type.`,
        statsLabel: `${picked.length} bài mẫu • ~${countWords(md).toLocaleString()} từ`,
      };
    };

    const renderOptions = (mode) => {
      if (!optionsEl) return;
      if (mode === 'passage') {
        optionsEl.innerHTML = `
          <label class="nlm-check-label"><input type="checkbox" data-nlm-opt="includeVocab" ${nlmState.opts.includeVocab ? 'checked' : ''} /> Kèm từ vựng B2–C2</label>
          <label class="nlm-check-label"><input type="checkbox" data-nlm-opt="includeQA" ${nlmState.opts.includeQA ? 'checked' : ''} /> Kèm Câu hỏi, Đáp án &amp; Câu làm sai</label>
        `;
      } else if (mode === 'review') {
        optionsEl.innerHTML = `
          <label class="nlm-check-label"><input type="checkbox" data-nlm-opt="includeSrs" ${nlmState.opts.includeSrs ? 'checked' : ''} /> Từ vựng SRS đang lọc</label>
          <label class="nlm-check-label"><input type="checkbox" data-nlm-opt="includeBm" ${nlmState.opts.includeBm ? 'checked' : ''} /> Câu cần ôn đang lọc</label>
        `;
      } else {
        optionsEl.innerHTML = '';
      }
    };

    const refreshModalContent = () => {
      const pack = buildPack(nlmState.mode);
      nlmState.currentPack = pack;
      if (subEl) subEl.textContent = pack.subtitle;
      if (statsEl) statsEl.textContent = pack.statsLabel;
      previewEl.textContent = pack.markdown.length > 6000
        ? `${pack.markdown.slice(0, 6000)}\n\n... (còn tiếp — bản copy/tải về chứa đầy đủ 100% nội dung)`
        : pack.markdown;
      promptEl.value = pack.podcastPrompt;
    };

    const openNlmModal = (mode) => {
      nlmState.mode = mode || 'passage';
      renderOptions(nlmState.mode);
      refreshModalContent();
      modal.classList.remove('hidden');
    };

    const closeNlmModal = () => {
      modal.classList.add('hidden');
    };

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-nlm]');
      if (!btn) return;
      e.preventDefault();
      openNlmModal(btn.dataset.openNlm);
    });

    optionsEl?.addEventListener('change', (e) => {
      const chk = e.target.closest('input[data-nlm-opt]');
      if (!chk) return;
      nlmState.opts[chk.dataset.nlmOpt] = chk.checked;
      refreshModalContent();
    });

    closeBtn?.addEventListener('click', closeNlmModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeNlmModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        e.preventDefault();
        closeNlmModal();
      }
    });

    copyPromptBtn?.addEventListener('click', () => {
      const text = (promptEl.value || '').trim();
      if (!text) return;
      navigator.clipboard
        .writeText(text)
        .then(() => flashCopyButton(copyPromptBtn, '✓ Đã copy lệnh Customize Podcast!'))
        .catch(() => showToast('Không thể copy tự động — hãy bôi đen và Ctrl+C.'));
    });

    downloadBtn?.addEventListener('click', () => {
      const pack = nlmState.currentPack;
      if (!pack || !pack.markdown) return;
      const blob = new Blob([pack.markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pack.filename || '10ielts-notebooklm.md';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`✓ Đã tải ${pack.filename} — kéo thả file vào NotebookLM!`);
    });

    copyOpenBtn?.addEventListener('click', () => {
      const pack = nlmState.currentPack;
      if (!pack || !pack.markdown) return;
      navigator.clipboard
        .writeText(pack.markdown)
        .then(() => {
          flashCopyButton(copyOpenBtn, '✓ Đã copy! Trong NotebookLM bấm Add source → Copied text → Ctrl+V.');
          window.open('https://notebooklm.google.com', '_blank', 'noopener,noreferrer');
        })
        .catch(() => {
          showToast('Không thể copy tự động — hãy bấm "Tải file .md" để kéo thả vào NotebookLM.');
        });
    });
  }

  // =========================================================
  // SPEAKING AI VOICE STUDIO (MIC RECORD + TRANSCRIBE + 4-CRITERIA GRADING)
  // =========================================================
  function initSpeakingAiStudio() {
    const recBtn = document.getElementById('btn-speaking-rec');
    const recLabel = document.getElementById('speaking-rec-label');
    const recTime = document.getElementById('speaking-rec-time');
    const gradeBtn = document.getElementById('btn-speaking-grade');
    const transBtn = document.getElementById('btn-speaking-transcribe');
    const clearBtn = document.getElementById('btn-speaking-rec-clear');
    const playerWrap = document.getElementById('speaking-rec-player-wrap');
    const audioEl = document.getElementById('speaking-rec-audio');
    if (!recBtn) return;

    const spRec = {
      recording: false,
      mediaRecorder: null,
      stream: null,
      chunks: [],
      blob: null,
      mimeType: 'audio/webm',
      objectUrl: '',
      timerId: null,
      seconds: 0,
      busyTranscribe: false,
    };

    const fmtSec = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

    const syncRecUI = () => {
      recBtn.classList.toggle('is-recording', spRec.recording);
      if (recLabel) recLabel.textContent = spRec.recording ? 'Dừng ghi âm' : spRec.blob ? 'Ghi âm lại' : 'Bắt đầu nói';
      if (recTime) {
        recTime.classList.toggle('hidden', !spRec.recording);
        recTime.textContent = fmtSec(spRec.seconds);
      }
      const hasClip = Boolean(spRec.blob) && !spRec.recording;
      gradeBtn?.classList.toggle('hidden', !hasClip);
      transBtn?.classList.toggle('hidden', !hasClip);
      clearBtn?.classList.toggle('hidden', !hasClip);
      playerWrap?.classList.toggle('hidden', !hasClip);
    };

    const clearClip = () => {
      if (spRec.objectUrl) {
        try { URL.revokeObjectURL(spRec.objectUrl); } catch (_) {}
        spRec.objectUrl = '';
      }
      spRec.blob = null;
      if (audioEl) audioEl.removeAttribute('src');
      syncRecUI();
    };

    const stopRecording = () => {
      if (spRec.timerId) {
        clearInterval(spRec.timerId);
        spRec.timerId = null;
      }
      if (spRec.mediaRecorder && spRec.mediaRecorder.state !== 'inactive') {
        try { spRec.mediaRecorder.stop(); } catch (_) {}
      }
      if (spRec.stream) {
        spRec.stream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
        spRec.stream = null;
      }
      spRec.recording = false;
      syncRecUI();
    };

    const startRecording = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('Trình duyệt không hỗ trợ ghi âm micro (hãy mở bằng Chrome/Edge trên localhost hoặc HTTPS).');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        spRec.stream = stream;
        spRec.chunks = [];
        const isAppleTouch = /iPad|iPhone|iPod|Macintosh/i.test(navigator.userAgent || '') && 'ontouchend' in document;
        const preferredTypes = isAppleTouch
          ? ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm']
          : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
        const chosen = preferredTypes.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || '';
        const mr = chosen ? new MediaRecorder(stream, { mimeType: chosen }) : new MediaRecorder(stream);
        spRec.mediaRecorder = mr;
        const rawMime = (mr.mimeType || chosen || (isAppleTouch ? 'audio/mp4' : 'audio/webm')).split(';')[0].trim();
        spRec.mimeType = rawMime === 'video/mp4' ? 'audio/mp4' : rawMime;

        mr.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) spRec.chunks.push(ev.data);
        };
        mr.onstop = () => {
          if (spRec.chunks.length > 0) {
            const blob = new Blob(spRec.chunks, { type: spRec.mimeType });
            if (spRec.objectUrl) {
              try { URL.revokeObjectURL(spRec.objectUrl); } catch (_) {}
            }
            spRec.blob = blob;
            spRec.objectUrl = URL.createObjectURL(blob);
            if (audioEl) audioEl.src = spRec.objectUrl;
          }
          spRec.recording = false;
          syncRecUI();
        };

        mr.start(250);
        spRec.recording = true;
        spRec.seconds = 0;
        syncRecUI();
        spRec.timerId = setInterval(() => {
          spRec.seconds++;
          if (recTime) recTime.textContent = fmtSec(spRec.seconds);
          if (spRec.seconds >= 240) {
            stopRecording();
            showToast('Đã tự dừng ghi âm ở mốc 4 phút để tối ưu dung lượng gửi AI.');
          }
        }, 1000);
      } catch (err) {
        showToast('Không truy cập được Micro — hãy bấm "Cho phép (Allow)" quyền micro trên trình duyệt.');
      }
    };

    const blobToInlineAudioPart = (blob, mimeType) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const s = String(reader.result || '');
          const idx = s.indexOf(',');
          const base64 = idx >= 0 ? s.slice(idx + 1) : '';
          if (!base64) return reject(new Error('Không đọc được dữ liệu âm thanh.'));
          resolve({ inlineData: { mimeType: mimeType || 'audio/webm', data: base64 } });
        };
        reader.onerror = () => reject(new Error('Lỗi đọc file ghi âm.'));
        reader.readAsDataURL(blob);
      });

    recBtn.addEventListener('click', () => {
      if (spRec.recording) stopRecording();
      else startRecording();
    });

    clearBtn?.addEventListener('click', () => {
      stopRecording();
      clearClip();
    });

    gradeBtn?.addEventListener('click', async () => {
      if (!spRec.blob) return;
      if (typeof aiState === 'undefined' || !aiState.sendWithAttachment) return;
      try {
        const audioPart = await blobToInlineAudioPart(spRec.blob, spRec.mimeType);
        const s = state.speakingById.get(state.selectedSpeakingId);
        const partNum = s ? s.part : '';
        const durStr = fmtSec(spRec.seconds || Math.round(audioEl?.duration || 0));
        const fullPrompt =
          `Người dùng vừa ghi âm trực tiếp câu trả lời IELTS Speaking Part ${partNum} (thời lượng ${durStr}) trong file âm thanh đính kèm.\n` +
          `Hãy nghe thật kỹ file ghi âm và trả lời theo đúng 4 mục gọn rõ:\n` +
          `1. **Bản gỡ băng (Transcript)**: Viết lại chính xác những gì người dùng nói (kể cả chỗ ngập ngừng uh/um hay lỗi ngữ pháp).\n` +
          `2. **Điểm Band ước tính (Overall + 4 tiêu chí)**: Fluency & Coherence, Lexical Resource, Grammatical Range & Accuracy, và **Pronunciation** (nhận xét phát âm, âm cuối, trọng âm, ngữ điệu nghe được từ file).\n` +
          `3. **Lỗi cần sửa ngay**: Chỉ rõ 3–5 lỗi đắt nhất (câu gốc → câu sửa tự nhiên).\n` +
          `4. **Phiên bản nâng cấp Band 7.5–8.0**: Viết lại câu trả lời giữ nguyên ý của người dùng nhưng tự nhiên như người bản xứ.`;
        const displayLabel = `🎙️ [Ghi âm bài nói Speaking Part ${partNum} • ${durStr}] Gỡ băng, chấm điểm 4 tiêu chí IELTS Speaking (kể cả phát âm) và sửa nâng band giúp mình.`;
        aiState.sendWithAttachment(fullPrompt, [audioPart], displayLabel);
      } catch (err) {
        showToast(err?.message || 'Không thể xử lý file ghi âm.');
      }
    });

    transBtn?.addEventListener('click', async () => {
      if (!spRec.blob || spRec.busyTranscribe) return;
      const localKey = getSavedGeminiKey();
      if (!localKey && !aiState.serverConfigured) {
        showToast('Hãy mở Trợ lý Gemini (✨) và lưu API Key miễn phí trước khi chép lời.');
        return;
      }
      spRec.busyTranscribe = true;
      const origHtml = transBtn.innerHTML;
      transBtn.disabled = true;
      transBtn.textContent = '⏳ Đang gỡ băng...';
      try {
        const audioPart = await blobToInlineAudioPart(spRec.blob, spRec.mimeType);
        const modelId = aiState.model || AI_DEFAULT_MODEL;
        const payload = {
          contents: [
            {
              role: 'user',
              parts: [
                { text: 'Transcribe this English IELTS Speaking recording verbatim as clean plain text. Return ONLY the English transcript, no extra commentary.' },
                audioPart,
              ],
            },
          ],
          generationConfig: { temperature: 0.1 },
        };
        const res = localKey
          ? await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': localKey },
              body: JSON.stringify(payload),
            })
          : await fetch('./api/gemini', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: modelId, ...payload }),
            });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let transcript = '';
        if (localKey) {
          const data = await res.json();
          transcript = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        } else {
          // Server proxy returns SSE stream
          const rawText = await res.text();
          for (const line of rawText.split(/\r?\n/)) {
            const tr = line.trim();
            if (!tr.startsWith('data:')) continue;
            try {
              const ch = JSON.parse(tr.slice(5).trim());
              for (const pt of ch?.candidates?.[0]?.content?.parts || []) {
                if (pt.text) transcript += pt.text;
              }
            } catch (_) {}
          }
          transcript = transcript.trim();
        }
        if (!transcript) throw new Error('Không nghe rõ nội dung nói trong bản ghi.');
        const ta = document.getElementById('speaking-note-textarea');
        if (ta) {
          const prefix = ta.value.trim() ? `${ta.value.trim()}\n\n` : '';
          ta.value = `${prefix}[🎙️ Ghi âm ${fmtSec(spRec.seconds || 0)}]\n${transcript}`;
          if (state.selectedSpeakingId) saveSpeakingNote(state.selectedSpeakingId, ta.value);
          ta.scrollTop = ta.scrollHeight;
          showToast('✓ Đã chép lời nói vào ghi chú Speaking!');
        }
      } catch (err) {
        showToast(`Lỗi gỡ băng: ${err?.message || 'Hãy thử lại'}`);
      } finally {
        spRec.busyTranscribe = false;
        transBtn.disabled = false;
        transBtn.innerHTML = origHtml;
      }
    });

    // Stop active recording when leaving Speaking detail or switching parts
    document.getElementById('btn-back-to-speaking-list')?.addEventListener('click', () => {
      stopRecording();
      clearClip();
    });
    document.getElementById('speaking-part-switcher')?.addEventListener('click', () => {
      stopRecording();
      clearClip();
    });
  }

  // =========================================================
  // IN-APP 1-STEP BACK / FORWARD NAVIGATION HISTORY
  // =========================================================
  const navHistory = {
    stack: [],
    idx: -1,
    applying: false,
  };

  function captureNavSnapshot() {
    return {
      activeScreen: state.activeScreen,
      selectedBook: state.selectedBook,
      selectedTest: state.selectedTest,
      selectedPassageId: state.selectedPassageId,
      passageSubTab: state.passageSubTab,
      selectedWritingId: state.selectedWritingId,
      writingSubTab: state.writingSubTab,
      selectedSpeakingId: state.selectedSpeakingId,
      reviewSubTab: state.reviewSubTab,
    };
  }

  function navSnapshotKey(s) {
    return [
      s.activeScreen,
      s.selectedBook ?? '',
      s.selectedTest ?? '',
      s.selectedPassageId ?? '',
      s.passageSubTab ?? '',
      s.selectedWritingId ?? '',
      s.writingSubTab ?? '',
      s.selectedSpeakingId ?? '',
      s.reviewSubTab ?? '',
    ].join('|');
  }

  function syncHistoryButtons() {
    const backBtn = document.getElementById('btn-hist-back');
    const fwdBtn = document.getElementById('btn-hist-fwd');
    if (backBtn) backBtn.disabled = navHistory.idx <= 0;
    if (fwdBtn) fwdBtn.disabled = navHistory.idx < 0 || navHistory.idx >= navHistory.stack.length - 1;
  }

  function recordNavHistory() {
    if (navHistory.applying || !state.db) return;
    const snap = captureNavSnapshot();
    const key = navSnapshotKey(snap);
    const cur = navHistory.stack[navHistory.idx];
    if (cur && navSnapshotKey(cur) === key) {
      syncHistoryButtons();
      return;
    }
    if (navHistory.idx < navHistory.stack.length - 1) {
      navHistory.stack = navHistory.stack.slice(0, navHistory.idx + 1);
    }
    navHistory.stack.push(snap);
    if (navHistory.stack.length > 60) {
      navHistory.stack.shift();
    }
    navHistory.idx = navHistory.stack.length - 1;
    syncHistoryButtons();
  }

  function navigateHistory(delta) {
    const targetIdx = navHistory.idx + delta;
    if (targetIdx < 0 || targetIdx >= navHistory.stack.length) return;
    const snap = navHistory.stack[targetIdx];
    if (!snap) return;

    navHistory.applying = true;
    navHistory.idx = targetIdx;
    try {
      state.selectedBook = snap.selectedBook;
      state.selectedTest = snap.selectedTest;
      state.selectedPassageId = snap.selectedPassageId;
      state.passageSubTab = snap.passageSubTab || 'vocab';
      state.selectedWritingId = snap.selectedWritingId;
      state.writingSubTab = snap.writingSubTab || 'sample';
      state.selectedSpeakingId = snap.selectedSpeakingId;
      state.reviewSubTab = snap.reviewSubTab || 'vocab_srs';
      state.dirtyScreens[snap.activeScreen] = true;
      switchScreen(snap.activeScreen, true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      navHistory.applying = false;
      syncHistoryButtons();
    }
  }

  function initNavHistory() {
    const backBtn = document.getElementById('btn-hist-back');
    const fwdBtn = document.getElementById('btn-hist-fwd');
    backBtn?.addEventListener('click', () => navigateHistory(-1));
    fwdBtn?.addEventListener('click', () => navigateHistory(1));
    document.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateHistory(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateHistory(1);
      }
    });
    syncHistoryButtons();
  }

  async function init() {
    syncThemeUI();
    initSettingsMenu();
    initNavHistory();
    initReadingComfort();
    initCommandPalette();
    initMobileWorkspaceTabs();
    initReaderMoreSheet();
    initScrollTopBtn();
    initGeminiAiTutor();
    initNotebookLmStudio();
    initSpeakingAiStudio();
    document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleTheme);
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

      // Single-pass indexing over all 16k+ entries (eliminates 2 redundant full-array loops at startup)
      state.entriesByKey = new Map();
      state.passageEntryKeyMap = new Map();
      state.topicCounts = new Map();
      FIXED_TOPICS.forEach((t) => state.topicCounts.set(t, 0));

      for (let i = 0; i < state.allEntries.length; i++) {
        const e = state.allEntries[i];
        state.entriesByKey.set(`${e.type}|${e.key}`, e);

        const termLower = (e.word || e.phrase || '').toLowerCase().trim();
        if (e.key !== termLower) {
          const occs = e.occurrences || [];
          for (let j = 0; j < occs.length; j++) {
            const mapKey = `${e.type}|${occs[j].passage_id}|${termLower}`;
            if (!state.passageEntryKeyMap.has(mapKey)) {
              state.passageEntryKeyMap.set(mapKey, e.key);
            }
          }
        }

        const topics = e.topics || [];
        for (let j = 0; j < topics.length; j++) {
          const topic = topics[j];
          if (state.topicCounts.has(topic)) {
            state.topicCounts.set(topic, state.topicCounts.get(topic) + 1);
          }
        }
      }

      syncNavQuickJump();
      loadRememberedPassage();
      setupListeningAudioPlayer();
      loadingEl.classList.add('hidden');
      renderAll();

      // Defer non-critical filter population, Writing/Speaking preloads & search indexing until after first paint
      const scheduleIdle = (fn, timeout = 1500) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(fn, { timeout });
        } else {
          setTimeout(fn, 60);
        }
      };

      requestAnimationFrame(() => {
        populatePassageFilters();
        populateFrequencyFilter();
        populateParaphraseFilters();
      });

      // Auto-sync progress from Node server / VPS across all devices
      syncPullFromServer({ silent: true });

      // Preload Writing & Speaking indexes during idle time so initial page load & paint stay instant
      scheduleIdle(() => {
        Promise.all([ensureWritingLoaded(), ensureSpeakingLoaded()]).then(() => {
          syncNavQuickJump();
          syncReturnPassagePortal();
          if (state.activeScreen === 'cambridge') {
            if (state.selectedPassageId) {
              const p = state.passagesById.get(state.selectedPassageId);
              const badgesEl = document.getElementById('passage-meta-badges');
              if (p && badgesEl) badgesEl.innerHTML = renderPassageMetaSelectors(p);
            } else if (state.selectedBook) {
              renderBookDetail();
            } else {
              renderBooksGrid();
            }
          }
        });
      }, 1800);

      // Register Service Worker for offline PWA support & instant repeat loads
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }

      const syncPillBtn = document.getElementById('sync-status-pill');
      if (syncPillBtn) {
        syncPillBtn.addEventListener('click', async () => {
          if (syncState.locked) {
            const pin = window.prompt('Nhập mã đồng bộ (SYNC_PIN) của VPS:');
            if (pin !== null) {
              setSavedSyncPin(pin.trim());
              await syncPullFromServer({ silent: false });
              if (!syncState.locked) showToast('✓ Đã kết nối đồng bộ dữ liệu!');
            }
          } else {
            await syncPushToServer();
            showToast('☁️ Đã đồng bộ dữ liệu lên server!');
          }
        });
      }

      document.addEventListener('visibilitychange', () => {
        if (
          document.visibilityState === 'visible' &&
          syncState.enabled &&
          !syncState.locked &&
          !syncState.timer &&
          Date.now() - syncState.lastPullAt > 10000
        ) {
          syncPullFromServer({ silent: true });
        }
      });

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
