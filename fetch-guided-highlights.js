#!/usr/bin/env node
/**
 * fetch-guided-highlights.js — Quét chính xác 100% các đoạn bôi xanh + số câu (Guided Mode)
 * từ jumpinto.com và lưu vào trường `guided_highlights` trong data/cam<book>/<id>.json.
 *
 * KHÔNG thay đổi passage_text, vocab, phrasal_verbs, paraphrases, questions, questions_html hay audio!
 *
 * Cách dùng:
 *   node fetch-guided-highlights.js --cam 16 --test 1 --skill reading --part 1
 *   node fetch-guided-highlights.js --cam 16-21
 *   node fetch-guided-highlights.js --cam 1-21 --skill reading
 *   node fetch-guided-highlights.js --cam 16 --force
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const ORIGIN = 'https://www.jumpinto.com';
const PORT = Number(process.env.CDP_PORT) || 9337;
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_DELAY_MS = 900;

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
  let skillSpec = 'both';
  let partSpec = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--cam' || a === '--book') camSpec = args[++i];
    else if (a === '--test') testSpec = args[++i];
    else if (a === '--skill') skillSpec = (args[++i] || 'both').toLowerCase();
    else if (a === '--part') partSpec = args[++i];
    else if (a === '--force') force = true;
  }

  const jobs = [];
  if (camSpec) {
    const books = parseNumSpec(camSpec, []);
    const tests = parseNumSpec(testSpec, [1, 2, 3, 4]);
    const skills =
      skillSpec === 'reading' || skillSpec === 'r'
        ? ['reading']
        : skillSpec === 'listening' || skillSpec === 'l'
          ? ['listening']
          : ['reading', 'listening'];

    for (const book of books) {
      for (const test of tests) {
        for (const skill of skills) {
          const defaultParts = skill === 'reading' ? [1, 2, 3] : [1, 2, 3, 4];
          const parts = parseNumSpec(partSpec, defaultParts).filter((p) => defaultParts.includes(p));
          for (const part of parts) {
            const s = skill === 'listening' ? 'l' : 'r';
            const id = `cam${book}-t${test}-${s}${part}`;
            const jsonPath = path.join(DATA_DIR, `cam${book}`, `${id}.json`);
            if (fs.existsSync(jsonPath)) {
              jobs.push({
                id,
                book,
                test,
                skill,
                part,
                jsonPath,
                url: `${ORIGIN}/ielts/practice/academic/${book}/${test}/${skill}/${part}`,
              });
            }
          }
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
    try {
      this.ws.close();
    } catch {}
  }
}

async function launchBrowser() {
  const exe = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
  if (!exe) {
    throw new Error('Không tìm thấy Chrome/Edge. Đặt biến môi trường CHROME_PATH tới chrome.exe.');
  }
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
  await sleep(1000);
  for (let i = 0; i < 40; i++) {
    const st = await cdp.eval('document.readyState').catch(() => '');
    if (st === 'complete') break;
    await sleep(350);
  }
}

async function waitForReadyOrUserVerify(cdp, url) {
  let prompted = false;
  const start = Date.now();
  while (Date.now() - start < VERIFY_TIMEOUT_MS) {
    const info = await cdp
      .eval(`(() => {
        const text = (document.body.innerText || '').trim();
        const isLogin = location.pathname.startsWith('/login');
        const isCf = /security verification|just a moment|cf-turnstile/i.test(document.title + ' ' + document.body.innerHTML.slice(0, 1200));
        const hasGuidedBtn = Boolean(document.querySelector('button[aria-label*="guided mode" i], button[title*="guided mode" i]'));
        const hasSentences = Boolean(document.querySelector('[data-sentence-gid]'));
        const hasQuestions = /Questions\\s+\\d+/i.test(text);
        const notFound = /404|page not found|cannot be found/i.test(document.title + ' ' + text.slice(0, 200));
        return { isLogin, isCf, hasGuidedBtn, hasSentences, hasQuestions, notFound };
      })()`)
      .catch(() => ({}));

    if (info.notFound) return 'NOT_FOUND';
    if (info.hasGuidedBtn && info.hasSentences && !info.isLogin && !info.isCf) {
      await sleep(500);
      return 'OK';
    }
    if (info.hasQuestions && Date.now() - start > 5000 && !info.isLogin && !info.isCf) {
      await sleep(700);
      return 'OK';
    }

    if ((info.isLogin || info.isCf) && !prompted) {
      prompted = true;
      console.log('\n>>> JumpInto đang yêu cầu đăng nhập hoặc xác minh Cloudflare.');
      console.log('    Hãy hoàn tất trực tiếp trong cửa sổ Chrome vừa mở, script sẽ tự chạy tiếp...\n');
    }
    await sleep(800);
  }
  throw new Error(`Hết thời gian chờ trang tải: ${url}`);
}

async function extractGuidedHighlights(cdp) {
  // Ensure Guided Mode is ON (if button says OFF, click it)
  const toggled = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label*="guided mode" i], button[title*="guided mode" i]');
    if (!btn) return { found: false };
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '');
    if (/\\(OFF\\)/i.test(label)) {
      btn.click();
      return { found: true, clicked: true, label };
    }
    return { found: true, clicked: false, label };
  })()`);

  if (toggled && toggled.clicked) {
    for (let w = 0; w < 15; w++) {
      await sleep(250);
      const count = await cdp.eval('document.querySelectorAll(\'[class*="green-tip-light"]\').length').catch(() => 0);
      if (count > 0) break;
    }
  }

  return cdp.eval(`(() => {
    const items = [];
    const seen = new Set();
    const badgeSelector = '[data-slot="popover-trigger"], [class*="bg-[var(--caravel-color-green-tip-hard)]"]';
    const candidates = document.querySelectorAll('[class*="green-tip-light"]');
    for (const el of candidates) {
      const badgeEls = Array.from(el.querySelectorAll(badgeSelector));
      const qNums = [];
      for (const b of badgeEls) {
        const raw = (b.innerText || b.textContent || '').trim();
        const matches = raw.match(/\\d+/g);
        if (matches) {
          for (const d of matches) {
            const qKey = 'Q' + d;
            if (!qNums.includes(qKey)) qNums.push(qKey);
          }
        }
      }
      if (qNums.length === 0) continue;

      // Clone and strip badge elements so we capture ONLY the exact highlighted passage text
      const clone = el.cloneNode(true);
      clone.querySelectorAll(badgeSelector).forEach((b) => b.remove());
      const text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!text || text.length < 2) continue;

      const dedupeKey = qNums.join(',') + '|' + text;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push({ q: qNums, text });
    }
    return items;
  })()`);
}

async function main() {
  const { jobs, force } = parseCliArgs();
  if (jobs.length === 0) {
    console.log('Cách dùng: node fetch-guided-highlights.js --cam 16 [--test 1] [--skill reading|listening|both] [--part 1] [--force]');
    process.exit(0);
  }

  const todo = force
    ? jobs
    : jobs.filter((j) => {
        try {
          const d = JSON.parse(fs.readFileSync(j.jsonPath, 'utf8'));
          return !Array.isArray(d.guided_highlights) || d.guided_highlights.length === 0;
        } catch {
          return true;
        }
      });

  console.log(`Tổng số bài: ${jobs.length} | Cần quét: ${todo.length} (đã bỏ qua ${jobs.length - todo.length} bài đã có guided_highlights)`);
  if (todo.length === 0) return;

  const { proc, cdp } = await launchBrowser();
  let okCount = 0;
  let emptyCount = 0;
  try {
    for (let i = 0; i < todo.length; i++) {
      const job = todo[i];
      process.stdout.write(`[${i + 1}/${todo.length}] ${job.id} ... `);
      try {
        await navigate(cdp, job.url);
        const status = await waitForReadyOrUserVerify(cdp, job.url);
        if (status === 'NOT_FOUND') {
          console.log('NOT_FOUND');
          continue;
        }
        const highlights = await extractGuidedHighlights(cdp);
        const data = JSON.parse(fs.readFileSync(job.jsonPath, 'utf8'));
        data.guided_highlights = highlights;
        fs.writeFileSync(job.jsonPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
        if (highlights.length > 0) {
          okCount++;
          const qSummary = highlights.map((h) => h.q.join('/')).join(', ');
          console.log(`OK (${highlights.length} đoạn: ${qSummary})`);
        } else {
          emptyCount++;
          console.log('EMPTY (0 đoạn bôi xanh)');
        }
      } catch (err) {
        console.log(`ERROR: ${err.message}`);
      }
      if (i < todo.length - 1) await sleep(REQUEST_DELAY_MS);
    }
  } finally {
    cdp.close();
    try { proc.kill(); } catch {}
  }

  console.log(`\nHoàn tất: ${okCount} bài có guided_highlights | ${emptyCount} bài trống.`);
}

main().catch((err) => {
  console.error('[FATAL]', err.message);
  process.exit(1);
});
