#!/usr/bin/env node
/**
 * fetch-writing.js — Quét toàn bộ đề bài, ảnh biểu đồ/sơ đồ (Task 1) và bài viết mẫu
 * (Sample Writing Answer) của IELTS Cambridge Writing Task 1 & Task 2 từ jumpinto.com.
 *
 * Lưu vào:
 *   - data/writing.json (mảng đầy đủ các bài Writing đã sắp xếp theo book/test/task)
 *   - images/writing/cam<book>-t<test>-w<task>.<ext>
 *
 * Cách dùng:
 *   node fetch-writing.js --cam 21 --test 1
 *   node fetch-writing.js --cam 1-21
 *   node fetch-writing.js --cam 1-21 --force
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data', 'writing.json');
const IMG_DIR = path.join(ROOT, 'images', 'writing');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const ORIGIN = 'https://www.jumpinto.com';
const PORT = Number(process.env.CDP_PORT) || 9338;
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_DELAY_MS = 800;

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
  let taskSpec = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--cam' || a === '--book') camSpec = args[++i];
    else if (a === '--test') testSpec = args[++i];
    else if (a === '--task' || a === '--part') taskSpec = args[++i];
    else if (a === '--force') force = true;
  }

  const jobs = [];
  if (camSpec) {
    const books = parseNumSpec(camSpec, []);
    const tests = parseNumSpec(testSpec, [1, 2, 3, 4]);
    const tasks = parseNumSpec(taskSpec, [1, 2]).filter((t) => t === 1 || t === 2);
    for (const book of books) {
      for (const test of tests) {
        for (const task of tasks) {
          const id = `cam${book}-t${test}-w${task}`;
          jobs.push({
            id,
            book,
            test,
            task,
            url: `${ORIGIN}/ielts/practice/academic/${book}/${test}/writing/${task}`,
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
  if (!exe) {
    throw new Error('Không tìm thấy Chrome/Edge.');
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
  await sleep(900);
  for (let i = 0; i < 40; i++) {
    const st = await cdp.eval('document.readyState').catch(() => '');
    if (st === 'complete') break;
    await sleep(300);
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
        const hasTask = /\\bTASK\\s+[12]\\b/i.test(text) && /Write at least \\d+ words/i.test(text);
        const notFound = /404|page not found|cannot be found/i.test(document.title + ' ' + text.slice(0, 200));
        return { isLogin, isCf, hasTask, notFound };
      })()`)
      .catch(() => ({}));

    if (info.notFound) return 'NOT_FOUND';
    if (info.hasTask && !info.isLogin && !info.isCf) {
      await sleep(450);
      return 'OK';
    }
    if ((info.isLogin || info.isCf) && !prompted) {
      prompted = true;
      console.log('\n>>> JumpInto đang yêu cầu đăng nhập hoặc xác minh Cloudflare.');
      console.log('    Hãy hoàn tất trực tiếp trong cửa sổ Chrome vừa mở, script sẽ tự chạy tiếp...\n');
    }
    await sleep(700);
  }
  throw new Error(`Hết thời gian chờ trang tải: ${url}`);
}

async function extractWritingPage(cdp) {
  // Ensure "Sample Writing Answer" accordion is expanded
  const expanded = await cdp.eval(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) =>
      /Sample Writing Answer/i.test(b.innerText || '')
    );
    if (!btn) return { found: false };
    const isClosed = btn.getAttribute('aria-expanded') === 'false' || btn.getAttribute('data-state') === 'closed';
    if (isClosed) {
      btn.click();
      return { found: true, clicked: true };
    }
    return { found: true, clicked: false };
  })()`);

  if (expanded && expanded.clicked) {
    await sleep(500);
  }

  return cdp.eval(`(() => {
    const title = (document.title || '').replace(/\\s*-\\s*Jumpinto\\s*$/i, '').trim();

    // 1. Extract Sample Writing Answer from its accordion panel
    const sampleBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /Sample Writing Answer/i.test(b.innerText || '')
    );
    let sampleTitle = '';
    let sampleParagraphs = [];
    let sampleRoot = null;
    if (sampleBtn) {
      const ctrlId = sampleBtn.getAttribute('aria-controls');
      const panel = ctrlId ? document.getElementById(ctrlId) : sampleBtn.parentElement?.nextElementSibling;
      sampleRoot = sampleBtn.closest('[data-slot="accordion-item"]') || sampleBtn.parentElement?.parentElement || panel;
      if (panel) {
        const rawLines = (panel.innerText || '')
          .split(/\\n+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (rawLines.length > 1 && rawLines[0].length < 160 && !/[.!?]$/.test(rawLines[0])) {
          sampleTitle = rawLines[0];
          sampleParagraphs = rawLines.slice(1);
        } else {
          sampleParagraphs = rawLines;
        }
      }
    }

    // 2. Extract Prompt text (between TASK 1/2 heading and Sample Writing Answer)
    const fullText = document.body.innerText || '';
    let promptBlock = '';
    const taskMatch = fullText.match(/\\bTASK\\s+[12]\\b[\\s\\S]*?(?=Sample Writing Answer|0\\/\\d+\\s+writing feedbacks|Words:\\s*\\d+|$)/i);
    if (taskMatch) {
      promptBlock = taskMatch[0].trim();
    }
    const promptLines = promptBlock
      .split(/\\n+/)
      .map((s) => s.trim())
      .filter((s) => s && !/^TASK\\s+[12]$/i.test(s));

    // 3. Extract Task 1 exam images (charts/maps/diagrams)
    const imgUrls = Array.from(document.querySelectorAll('img'))
      .map((img) => ({
        src: img.currentSrc || img.src || '',
        alt: img.alt || '',
        w: img.naturalWidth || 0,
        h: img.naturalHeight || 0,
      }))
      .filter(
        (im) =>
          im.src &&
          (/\\/resource\\/exam\\//i.test(im.src) || /Writing Task/i.test(im.alt)) &&
          !/logo/i.test(im.src)
      );

    return {
      title,
      prompt: promptLines,
      sample_title: sampleTitle || title,
      sample_answer: sampleParagraphs,
      remote_images: imgUrls.map((im) => im.src),
    };
  })()`);
}

async function downloadImageViaBrowser(cdp, imgUrl, destPath) {
  const b64 = await cdp.eval(`(async () => {
    const res = await fetch(${JSON.stringify(imgUrl)});
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  })()`);
  if (!b64) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, Buffer.from(b64, 'base64'));
  return true;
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
    return a.task - b.task;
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
    console.log('Cách dùng: node fetch-writing.js --cam 1-21 [--test 1] [--task 1|2] [--force]');
    process.exit(0);
  }

  const dbMap = loadExistingDb();
  const todo = force
    ? jobs
    : jobs.filter((j) => {
        const hit = dbMap.get(j.id);
        return !hit || !Array.isArray(hit.prompt) || hit.prompt.length === 0 || !Array.isArray(hit.sample_answer) || hit.sample_answer.length === 0;
      });

  console.log(`Tổng Writing tasks: ${jobs.length} | Cần quét: ${todo.length} (bỏ qua ${jobs.length - todo.length} bài đã có)`);
  if (todo.length === 0) return;

  const { proc, cdp } = await launchBrowser();
  let ok = 0;
  let missingSample = 0;
  let lastSavedBook = null;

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
        const extracted = await extractWritingPage(cdp);
        const localImages = [];
        for (let k = 0; k < (extracted.remote_images || []).length; k++) {
          const rUrl = extracted.remote_images[k];
          const extMatch = rUrl.match(/\.(png|jpe?g|webp|gif)(?:\?|$)/i);
          const ext = extMatch ? `.${extMatch[1].toLowerCase().replace('jpeg', 'jpg')}` : '.jpg';
          const fname = k === 0 ? `${job.id}${ext}` : `${job.id}-${k + 1}${ext}`;
          const dest = path.join(IMG_DIR, fname);
          const dlOk = await downloadImageViaBrowser(cdp, rUrl, dest);
          if (dlOk) {
            localImages.push(`images/writing/${fname}`);
          }
        }

        const wordCount = (extracted.sample_answer || [])
          .join(' ')
          .split(/\s+/)
          .filter(Boolean).length;

        const record = {
          id: job.id,
          book: job.book,
          test: job.test,
          task: job.task,
          title: extracted.title || `Cambridge ${job.book} Test ${job.test} Writing Task ${job.task}`,
          source_url: job.url,
          prompt: extracted.prompt || [],
          images: localImages,
          sample_title: extracted.sample_title || '',
          sample_answer: extracted.sample_answer || [],
          sample_word_count: wordCount,
        };

        dbMap.set(job.id, record);
        ok++;
        if (record.sample_answer.length === 0) missingSample++;

        console.log(
          `OK | prompt=${record.prompt.length} dòng | img=${localImages.length} | sample=${wordCount} từ`
        );

        // Save periodically after each book so progress is never lost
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

  console.log(`\nHoàn tất: ${ok}/${todo.length} bài | thiếu bài mẫu: ${missingSample} -> data/writing.json (tổng ${dbMap.size} bài)`);
}

main().catch((err) => {
  console.error('[FATAL]', err.message);
  process.exit(1);
});
