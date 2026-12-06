#!/usr/bin/env node
/**
 * fetch-speaking.js — Quét toàn bộ đề IELTS Cambridge Speaking (Part 1, Part 2 Cue Card, Part 3)
 * từ jumpinto.com và lưu gọn vào data/speaking.json.
 *
 * Cách dùng:
 *   node fetch-speaking.js --cam 21 --test 1
 *   node fetch-speaking.js --cam 1-21
 *   node fetch-speaking.js --cam 1-21 --force
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data', 'speaking.json');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const ORIGIN = 'https://www.jumpinto.com';
const PORT = Number(process.env.CDP_PORT) || 9339;
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_DELAY_MS = 700;

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseNumSpec(spec, defaultList) {
  if (!spec) return defaultList;
  const out = new Set();
  for (const token of String(spec).split(',')) {
    const t = token.trim();
    if (!t) continue;
    const range = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
    } else if (/^\d+$/.test(t)) {
      out.add(Number(t));
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let camSpec = null;
  let testSpec = null;
  let partSpec = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--cam' || a === '--book') camSpec = args[++i];
    else if (a === '--test') testSpec = args[++i];
    else if (a === '--part') partSpec = args[++i];
    else if (a === '--force') force = true;
  }

  const jobs = [];
  if (camSpec) {
    const books = parseNumSpec(camSpec, []);
    const tests = parseNumSpec(testSpec, [1, 2, 3, 4]);
    const parts = parseNumSpec(partSpec, [1, 2, 3]).filter((p) => p >= 1 && p <= 3);
    for (const book of books) {
      for (const test of tests) {
        for (const part of parts) {
          jobs.push({
            id: `cam${book}-t${test}-s${part}`,
            book,
            test,
            part,
            url: `${ORIGIN}/ielts/practice/academic/${book}/${test}/speaking/${part}`,
          });
        }
      }
    }
  }
  return { jobs, force };
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function launchBrowser() {
  const exe = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Không tìm thấy Chrome/Edge.');
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const proc = spawn(
    exe,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      'about:blank',
    ],
    { stdio: 'ignore', detached: false }
  );

  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const cdp = new CDP(page.webSocketDebuggerUrl);
        await cdp.open();
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        return { proc, cdp };
      }
    } catch {}
    await sleep(400);
  }
  proc.kill();
  throw new Error(`Không kết nối được tới Chrome (cổng ${PORT}).`);
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await sleep(800);
  for (let i = 0; i < 40; i++) {
    const st = await cdp.eval('document.readyState').catch(() => '');
    if (st === 'complete') break;
    await sleep(300);
  }
}

async function waitForReadyOrUserVerify(cdp, url, part) {
  let prompted = false;
  const start = Date.now();
  while (Date.now() - start < VERIFY_TIMEOUT_MS) {
    const info = await cdp
      .eval(`(() => {
        const text = (document.body.innerText || '').trim();
        const isLogin = location.pathname.startsWith('/login');
        const isCf = /security verification|just a moment|cf-turnstile/i.test(document.title + ' ' + document.body.innerHTML.slice(0, 1200));
        const hasPart = /\\bPART\\s+${part}\\b/i.test(text);
        const notFound = /404|page not found|cannot be found/i.test(document.title + ' ' + text.slice(0, 200));
        return { isLogin, isCf, hasPart, notFound };
      })()`)
      .catch(() => ({}));

    if (info.notFound) return 'NOT_FOUND';
    if (info.hasPart && !info.isLogin && !info.isCf) {
      await sleep(350);
      return 'OK';
    }
    if ((info.isLogin || info.isCf) && !prompted) {
      prompted = true;
      console.log('\n>>> JumpInto đang yêu cầu đăng nhập hoặc xác minh Cloudflare.');
      console.log('    Hãy hoàn tất trực tiếp trong cửa sổ Chrome vừa mở, script sẽ tự chạy tiếp...\n');
    }
    await sleep(600);
  }
  throw new Error(`Hết thời gian chờ trang tải: ${url}`);
}

function parseSpeakingLines(rawBlock, part, title) {
  const rawLines = rawBlock
    .split(/\n+/)
    .map((s) => s.trim())
    .filter((s) => s && !/^PART\s+[123]$/i.test(s) && !/^EXAMPLE$/i.test(s));

  let intro = '';
  const bodyLines = [];
  for (const ln of rawLines) {
    if (
      !intro &&
      (/^The examiner asks you|^You will have to talk about|^Discussion topics:?$/i.test(ln))
    ) {
      intro = ln;
      continue;
    }
    bodyLines.push(ln);
  }

  if (part === 2) {
    // Cue card structure
    const cleaned = bodyLines.filter((ln, idx) => !(idx === 0 && ln.toLowerCase() === title.toLowerCase()));
    let prompt = '';
    const bullets = [];
    let inBullets = false;
    for (const ln of cleaned) {
      if (/^You should say:?$/i.test(ln)) {
        inBullets = true;
        continue;
      }
      if (!inBullets && !prompt) {
        prompt = ln;
      } else if (!inBullets && !/^You should/i.test(ln) && !prompt.endsWith('?')) {
        prompt += ' ' + ln;
      } else {
        bullets.push(ln.replace(/^[•\-–—]\s*/, '').trim());
      }
    }
    return {
      intro: intro || 'You will have to talk about the topic for one to two minutes. You have one minute to think about what you are going to say. You can make some notes to help you if you wish.',
      cue_card: { prompt: prompt || title, bullets },
      sections: [],
    };
  }

  // Part 1 & Part 3: group into topic sections -> questions
  const sections = [];
  let cur = null;
  const titleLower = String(title || '').toLowerCase().trim();

  for (let i = 0; i < bodyLines.length; i++) {
    const ln = bodyLines[i];
    const lnLower = ln.toLowerCase();
    // Skip combined page title repeated at top of Part 3 (e.g. "Topic A & Topic B")
    if (i === 0 && titleLower && lnLower === titleLower && bodyLines.length > 1 && !ln.endsWith('?')) {
      const next = bodyLines[i + 1] || '';
      if (!next.endsWith('?')) continue;
    }
    const isQuestion = /\?$/.test(ln) || /\[.*?\]/.test(ln);
    if (!isQuestion && ln.length <= 100) {
      // Avoid duplicate consecutive identical heading
      if (cur && cur.heading.toLowerCase() === lnLower && cur.questions.length === 0) continue;
      cur = { heading: ln, questions: [] };
      sections.push(cur);
    } else {
      if (!cur) {
        cur = { heading: title || `Part ${part}`, questions: [] };
        sections.push(cur);
      }
      cur.questions.push(ln);
    }
  }

  // Drop empty sections if any
  const nonEmpty = sections.filter((s) => s.questions.length > 0);
  return {
    intro,
    cue_card: null,
    sections: nonEmpty.length > 0 ? nonEmpty : sections,
  };
}

async function extractSpeakingPage(cdp, part) {
  const raw = await cdp.eval(`(() => {
    const title = (document.title || '').replace(/\\s*-\\s*Jumpinto\\s*$/i, '').trim();
    const fullText = document.body.innerText || '';
    const m = fullText.match(/\\bPART\\s+${part}\\b[\\s\\S]*?(?=\\d+\\/\\d+\\s+speaking practices|Start Practice|You have an ongoing practice|Writing\\n1\\n2\\n3|$)/i);
    return { title, rawBlock: m ? m[0].trim() : '' };
  })()`);

  const parsed = parseSpeakingLines(raw.rawBlock || '', part, raw.title || '');
  return {
    title: raw.title || '',
    ...parsed,
  };
}

function loadExistingDb() {
  if (!fs.existsSync(DATA_FILE)) return new Map();
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
    return new Map(list.map((it) => [it.id, it]));
  } catch {
    return new Map();
  }
}

function saveDb(map) {
  const items = Array.from(map.values()).sort((a, b) => {
    if (a.book !== b.book) return a.book - b.book;
    if (a.test !== b.test) return a.test - b.test;
    return a.part - b.part;
  });
  const payload = {
    v: 1,
    generated_at: new Date().toISOString(),
    total: items.length,
    items,
  };
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

async function main() {
  const { jobs, force } = parseCliArgs();
  if (jobs.length === 0) {
    console.log('Cách dùng: node fetch-speaking.js --cam 1-21 [--test 1] [--part 1|2|3] [--force]');
    process.exit(0);
  }

  const dbMap = loadExistingDb();
  const todo = force
    ? jobs
    : jobs.filter((j) => {
        const hit = dbMap.get(j.id);
        if (!hit) return true;
        if (hit.part === 2) return !hit.cue_card || !hit.cue_card.prompt;
        return !Array.isArray(hit.sections) || hit.sections.length === 0;
      });

  console.log(`Tổng Speaking parts: ${jobs.length} | Cần quét: ${todo.length} (bỏ qua ${jobs.length - todo.length} phần đã có)`);
  if (todo.length === 0) return;

  const { proc, cdp } = await launchBrowser();
  let ok = 0;
  let empty = 0;
  let lastSavedBook = null;

  try {
    for (let i = 0; i < todo.length; i++) {
      const job = todo[i];
      process.stdout.write(`[${i + 1}/${todo.length}] ${job.id} ... `);
      try {
        await navigate(cdp, job.url);
        const status = await waitForReadyOrUserVerify(cdp, job.url, job.part);
        if (status === 'NOT_FOUND') {
          console.log('NOT_FOUND');
          continue;
        }
        const extracted = await extractSpeakingPage(cdp, job.part);
        const record = {
          id: job.id,
          book: job.book,
          test: job.test,
          part: job.part,
          title: extracted.title || `Cambridge ${job.book} Test ${job.test} Speaking Part ${job.part}`,
          source_url: job.url,
          intro: extracted.intro || '',
          cue_card: extracted.cue_card || null,
          sections: extracted.sections || [],
        };
        const qCount =
          job.part === 2
            ? (record.cue_card && record.cue_card.bullets ? record.cue_card.bullets.length : 0)
            : record.sections.reduce((s, sec) => s + (sec.questions || []).length, 0);

        if (qCount === 0 && !(job.part === 2 && record.cue_card && record.cue_card.prompt)) {
          empty++;
          console.log('EMPTY');
        } else {
          dbMap.set(job.id, record);
          ok++;
          console.log(
            job.part === 2
              ? `OK | cue_card (${qCount} ý) — ${record.title}`
              : `OK | ${record.sections.length} chủ đề, ${qCount} câu hỏi — ${record.title}`
          );
        }

        if (lastSavedBook !== job.book) {
          saveDb(dbMap);
          lastSavedBook = job.book;
        }
      } catch (err) {
        console.log(`ERROR: ${err.message}`);
      }
      if (i < todo.length - 1) await sleep(REQUEST_DELAY_MS);
    }
    saveDb(dbMap);
  } finally {
    cdp.close();
    try { proc.kill(); } catch {}
  }

  console.log(`\nHoàn tất: ${ok}/${todo.length} phần | trống: ${empty} -> data/speaking.json (tổng ${dbMap.size} phần)`);
}

main().catch((err) => {
  console.error('[FATAL]', err.message);
  process.exit(1);
});
