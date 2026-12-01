#!/usr/bin/env node
/**
 * fetch-jumpinto.js — Tự động quét Reading & Listening từ jumpinto.com về thư mục raw\
 *
 * Cách dùng:
 *   1) Theo cuốn / test / kỹ năng (tự sinh link & tự bỏ qua bài đã có trong data\):
 *      node fetch-jumpinto.js --cam 15
 *      node fetch-jumpinto.js --cam 14-15 --skill reading
 *      node fetch-jumpinto.js --cam 15 --test 1,2 --skill listening
 *      node fetch-jumpinto.js --cam 15 --test 1 --skill reading --part 1
 *
 *   2) Dán link trực tiếp (1 hoặc nhiều link):
 *      node fetch-jumpinto.js https://www.jumpinto.com/ielts/practice/academic/15/1/reading/1 ...
 *
 *   3) Đọc danh sách link từ file (mỗi dòng 1 link):
 *      node fetch-jumpinto.js --file links.txt
 *
 *   Tùy chọn thêm:
 *      --force    Quét lại kể cả bài đã có sẵn trong data\cam<book>\
 *
 * Kết quả: lưu file sạch tại raw\cam<book>-t<test>-<r|l><part>.txt
 *          gồm: Metadata + Nội dung bài đọc / Transcript + Câu hỏi + Đáp án (/score).
 *
 * Đăng nhập:
 *   Lần chạy đầu tiên, Chrome sẽ mở trang đăng nhập Google của Jumpinto (lưu tại .jumpinto-profile).
 *   Bạn đăng nhập 1 lần duy nhất -> script tự chạy tiếp và các lần sau không cần đăng nhập lại.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const RAW_DIR = path.join(ROOT, 'raw');
const DATA_DIR = path.join(ROOT, 'data');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const ORIGIN = 'https://www.jumpinto.com';
const PORT = Number(process.env.CDP_PORT) || 9333;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Parse range like "15", "14-15", "1,2,4" ----------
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

function makeJob(book, test, skill, part, track = 'academic', origin = ORIGIN) {
  const sk = skill.toLowerCase();
  const s = sk === 'listening' ? 'l' : 'r';
  return {
    url: `${origin}/ielts/practice/${track}/${book}/${test}/${sk}/${part}`,
    book: Number(book),
    test: Number(test),
    skill: sk,
    part: Number(part),
    id: `cam${book}-t${test}-${s}${part}`,
    scoreUrl: `${origin}/ielts/practice/${track}/${book}/${test}/score`,
  };
}

function parseLink(url) {
  const m = String(url).match(/\/practice\/([^/]+)\/(\d+)\/(\d+)\/(listening|reading)\/(\d+)/i);
  if (!m) return null;
  const [, track, book, test, skill, part] = m;
  return makeJob(book, test, skill, part, track, new URL(url).origin);
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let camSpec = null;
  let testSpec = null;
  let skillSpec = 'both';
  let partSpec = null;
  let force = false;
  const rawLinks = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--cam' || a === '--book') camSpec = args[++i];
    else if (a === '--test') testSpec = args[++i];
    else if (a === '--skill') skillSpec = (args[++i] || 'both').toLowerCase();
    else if (a === '--part') partSpec = args[++i];
    else if (a === '--force') force = true;
    else if (a === '--file') {
      const file = args[++i];
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      rawLinks.push(...lines.map((s) => s.trim()).filter((s) => s && !s.startsWith('#')));
    } else if (/^https?:\/\//i.test(a)) {
      rawLinks.push(a);
    } else {
      console.warn(`[BỎ QUA] Tham số không nhận diện được: ${a}`);
    }
  }

  const jobs = [];
  const seenIds = new Set();
  const pushUnique = (job) => {
    if (!job || seenIds.has(job.id)) return;
    seenIds.add(job.id);
    jobs.push(job);
  };

  // 1) Jobs from --cam / --test / --skill / --part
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
          const parts = parseNumSpec(partSpec, defaultParts).filter((p) =>
            defaultParts.includes(p)
          );
          for (const part of parts) {
            pushUnique(makeJob(book, test, skill, part));
          }
        }
      }
    }
  }

  // 2) Jobs from direct links / --file
  for (const l of rawLinks) {
    const job = parseLink(l);
    if (!job) {
      console.warn(
        `[BỎ QUA] Link không đúng dạng .../practice/academic/<book>/<test>/<reading|listening>/<part>: ${l}`
      );
    } else {
      pushUnique(job);
    }
  }

  return { jobs, force };
}

function alreadyDone(job) {
  const inData = path.join(DATA_DIR, `cam${job.book}`, `${job.id}.json`);
  if (fs.existsSync(inData)) return true;
  const inRaw = path.join(RAW_DIR, `${job.id}.txt`);
  if (fs.existsSync(inRaw) && fs.statSync(inRaw).size >= 1000) return true;
  return false;
}

// ---------- Mini client Chrome DevTools Protocol (0 dependencies) ----------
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
  throw new Error(
    `Không kết nối được tới Chrome (cổng ${PORT}). Hãy đóng cửa sổ Chrome do script mở trước đó rồi thử lại.`
  );
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await sleep(1200);
  for (let i = 0; i < 40; i++) {
    const state = await cdp.eval('document.readyState').catch(() => '');
    if (state === 'complete') break;
    await sleep(400);
  }
}

const isLoginPage = (cdp) =>
  cdp.eval("location.pathname.startsWith('/login')").catch(() => false);

async function ensureLoggedIn(cdp, url) {
  if (!(await isLoginPage(cdp))) return;
  console.log('\n>>> Cần đăng nhập Jumpinto (chỉ 1 lần duy nhất).');
  console.log('    Hãy đăng nhập Google trong cửa sổ Chrome vừa mở, script sẽ tự chạy tiếp...\n');
  const start = Date.now();
  while (Date.now() - start < LOGIN_TIMEOUT_MS) {
    await sleep(1500);
    if (!(await isLoginPage(cdp))) {
      await navigate(cdp, url);
      if (!(await isLoginPage(cdp))) {
        console.log('    ✓ Đăng nhập thành công! Tiếp tục quét...\n');
        return;
      }
    }
  }
  throw new Error('Hết thời gian chờ đăng nhập (5 phút).');
}

async function waitForStableText(cdp, minLength = 250, timeoutMs = 20000) {
  let last = -1;
  let stable = 0;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const info = await cdp
      .eval(`(() => {
        const t = ((document.querySelector("main") || document.body).innerText || '').trim();
        const notFound = /404|page not found|cannot be found/i.test(document.title + ' ' + t.slice(0, 200));
        return { len: t.length, notFound };
      })()`)
      .catch(() => ({ len: 0, notFound: false }));
    if (info.notFound) return 'NOT_FOUND';
    if (info.len >= minLength && info.len === last) {
      if (++stable >= 3) return 'OK';
    } else {
      stable = 0;
    }
    last = info.len;
    await sleep(500);
  }
  return 'TIMEOUT';
}

const REVEAL_TRANSCRIPT_JS = `(() => {
  const re = /(transcript|audio ?script|tape ?script|show script|view script)/i;
  const els = [...document.querySelectorAll('button, [role="tab"], [role="button"], summary, a')];
  let clicked = 0;
  for (const el of els) {
    const t = (el.innerText || el.textContent || '').trim();
    if (t && t.length < 40 && re.test(t)) {
      el.click();
      clicked++;
    }
  }
  return clicked;
})()`;

const EXTRACT_PAGE_JS = `(() => {
  const root = document.querySelector('main') || document.body;
  return {
    document_title: document.title || '',
    text: (root.innerText || '').trim(),
  };
})()`;

async function scrapePage(cdp, url, { revealTranscript = false } = {}) {
  await navigate(cdp, url);
  await ensureLoggedIn(cdp, url);
  const status = await waitForStableText(cdp);
  if (status === 'NOT_FOUND') {
    return { notFound: true, document_title: '', text: '', transcript_buttons_clicked: 0 };
  }

  let beforeText = '';
  let clicked = 0;
  if (revealTranscript) {
    const before = await cdp.eval(EXTRACT_PAGE_JS);
    beforeText = before.text;
    clicked = await cdp.eval(REVEAL_TRANSCRIPT_JS).catch(() => 0);
    if (clicked > 0) {
      await sleep(900);
      await waitForStableText(cdp, 250, 12000);
    }
  }

  const after = await cdp.eval(EXTRACT_PAGE_JS);
  // If clicking transcript switched tabs (hiding questions), keep BOTH before and after text
  let combinedText = after.text;
  if (beforeText && after.text && !after.text.includes(beforeText.slice(0, 120))) {
    combinedText = `${beforeText}\n\n=== TRANSCRIPT ===\n${after.text}`;
  }

  return {
    document_title: after.document_title,
    text: combinedText,
    transcript_buttons_clicked: clicked,
  };
}

function formatRawTxt(job, pageData, scoreData) {
  const partLabel = job.skill === 'listening' ? `Part ${job.part}` : `Passage ${job.part}`;
  const lines = [
    `SOURCE_URL: ${job.url}`,
    `ID: ${job.id}`,
    `BOOK: ${job.book} | TEST: ${job.test} | SKILL: ${job.skill} | PART: ${partLabel}`,
    `TITLE: ${pageData.document_title}`,
    '',
    '============================================================',
    'PAGE CONTENT (PASSAGE / TRANSCRIPT & QUESTIONS)',
    '============================================================',
    pageData.text,
    '',
    '============================================================',
    `ANSWER KEY (${job.scoreUrl})`,
    '============================================================',
    scoreData && scoreData.text ? scoreData.text : `(Không lấy được trang đáp án: ${scoreData?.error || 'trống'})`,
    '',
  ];
  return lines.join('\n');
}

async function main() {
  const { jobs, force } = parseCliArgs();
  if (jobs.length === 0) {
    console.log('Cách dùng:');
    console.log('  node fetch-jumpinto.js --cam 15');
    console.log('  node fetch-jumpinto.js --cam 14-15 --skill reading');
    console.log('  node fetch-jumpinto.js --cam 15 --test 1,2 --skill listening');
    console.log('  node fetch-jumpinto.js https://www.jumpinto.com/ielts/practice/academic/15/1/reading/1');
    console.log('  node fetch-jumpinto.js --file links.txt');
    process.exit(1);
  }

  const todo = [];
  let skipped = 0;
  for (const job of jobs) {
    if (!force && alreadyDone(job)) {
      skipped++;
    } else {
      todo.push(job);
    }
  }

  if (skipped > 0) {
    console.log(`↷ Tự động bỏ qua ${skipped} bài đã có sẵn trong data\\ hoặc raw\\ (dùng --force nếu muốn quét lại).`);
  }
  if (todo.length === 0) {
    console.log('✓ Tất cả bài yêu cầu đều đã có trong data\\. Không cần quét thêm.');
    return;
  }

  console.log(`→ Bắt đầu quét ${todo.length} bài về raw\\...\n`);
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const { proc, cdp } = await launchBrowser();
  const scoreCache = new Map();
  let ok = 0;

  try {
    for (let idx = 0; idx < todo.length; idx++) {
      const job = todo[idx];
      process.stdout.write(`[${idx + 1}/${todo.length}] ${job.id} ... `);
      try {
        const pageData = await scrapePage(cdp, job.url, {
          revealTranscript: job.skill === 'listening',
        });

        if (pageData.notFound || pageData.text.length < 200) {
          console.log(`BỎ QUA (không có trên Jumpinto / trang trống)`);
          continue;
        }

        if (!scoreCache.has(job.scoreUrl)) {
          scoreCache.set(
            job.scoreUrl,
            await scrapePage(cdp, job.scoreUrl).catch((e) => ({ error: e.message }))
          );
        }
        const scoreData = scoreCache.get(job.scoreUrl);

        const outPath = path.join(RAW_DIR, `${job.id}.txt`);
        fs.writeFileSync(outPath, formatRawTxt(job, pageData, scoreData), 'utf8');

        const warn =
          pageData.text.length < 500 ? ' [CẢNH BÁO: nội dung ngắn, hãy kiểm tra]' : '';
        console.log(`OK -> raw\\${job.id}.txt (${pageData.text.length} ký tự)${warn}`);
        ok++;
      } catch (e) {
        console.log(`LỖI: ${e.message}`);
      }
    }
  } finally {
    cdp.close();
    proc.kill();
  }

  console.log(
    `\n✓ Hoàn tất quét ${ok}/${todo.length} bài vào raw\\. Giờ chỉ cần nhắn Antigravity xử lý raw\\ là xong trọn gói!`
  );
}

main().catch((e) => {
  console.error('LỖI:', e.message);
  process.exit(1);
});
