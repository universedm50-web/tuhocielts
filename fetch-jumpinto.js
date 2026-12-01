#!/usr/bin/env node
/**
 * fetch-jumpinto.js — Cào thô bài Reading/Listening từ jumpinto.com vào thư mục raw\
 *
 * Cách dùng:
 *   node fetch-jumpinto.js <link1> [link2] [link3] ...
 *   node fetch-jumpinto.js --file links.txt        (mỗi dòng 1 link)
 *
 * Ví dụ:
 *   node fetch-jumpinto.js https://www.jumpinto.com/ielts/practice/academic/18/2/listening/1
 *
 * Kết quả: raw\cam18-t2-l1.json (gồm nguyên văn trang bài + trang đáp án).
 *
 * - Không cần cài thư viện: script tự mở Google Chrome/Edge có sẵn trên máy
 *   bằng một hồ sơ riêng (thư mục .jumpinto-profile).
 * - Lần đầu: cửa sổ Chrome hiện trang đăng nhập -> bạn đăng nhập 1 lần,
 *   script tự chờ rồi chạy tiếp. Các lần sau không cần đăng nhập lại.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const RAW_DIR = path.join(ROOT, 'raw');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const PORT = 9333;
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

// ---------- Đọc tham số ----------
function readLinks() {
  const args = process.argv.slice(2);
  const links = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file') {
      const file = args[++i];
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      links.push(...lines.map((s) => s.trim()).filter((s) => s && !s.startsWith('#')));
    } else {
      links.push(args[i]);
    }
  }
  return links;
}

function parseLink(url) {
  const m = String(url).match(/\/practice\/([^/]+)\/(\d+)\/(\d+)\/(listening|reading)\/(\d+)/i);
  if (!m) return null;
  const [, track, book, test, skill, part] = m;
  const s = skill.toLowerCase() === 'listening' ? 'l' : 'r';
  const origin = new URL(url).origin;
  return {
    url,
    book: Number(book),
    test: Number(test),
    skill: skill.toLowerCase(),
    part: Number(part),
    id: `cam${book}-t${test}-${s}${part}`,
    scoreUrl: `${origin}/ielts/practice/${track}/${book}/${test}/score`,
  };
}

// ---------- Mini client Chrome DevTools Protocol (không cần thư viện) ----------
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
  if (!exe) throw new Error('Không tìm thấy Chrome/Edge. Đặt biến CHROME_PATH tới chrome.exe.');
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
    await sleep(500);
  }
  proc.kill();
  throw new Error('Không kết nối được tới Chrome (cổng ' + PORT + '). Hãy đóng các cửa sổ Chrome do script mở trước đó rồi thử lại.');
}

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await sleep(1500);
  for (let i = 0; i < 40; i++) {
    const state = await cdp.eval('document.readyState').catch(() => '');
    if (state === 'complete') break;
    await sleep(500);
  }
}

const isLoginPage = (cdp) => cdp.eval("location.pathname.startsWith('/login')").catch(() => false);

async function ensureLoggedIn(cdp, url) {
  if (!(await isLoginPage(cdp))) return;
  console.log('\n>>> Cần đăng nhập Jumpinto. Hãy đăng nhập trong cửa sổ Chrome vừa mở (chỉ cần 1 lần).');
  console.log('    Script sẽ tự chạy tiếp sau khi đăng nhập xong...\n');
  const start = Date.now();
  while (Date.now() - start < LOGIN_TIMEOUT_MS) {
    await sleep(2000);
    if (!(await isLoginPage(cdp))) {
      await navigate(cdp, url);
      if (!(await isLoginPage(cdp))) {
        console.log('    Đăng nhập thành công!');
        return;
      }
    }
  }
  throw new Error('Hết thời gian chờ đăng nhập (5 phút).');
}

// Chờ nội dung (do JavaScript tải) ổn định
async function waitForStableText(cdp, minLength = 200, timeoutMs = 30000) {
  let last = -1;
  let stable = 0;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const len = await cdp.eval('(document.querySelector("main")||document.body).innerText.length').catch(() => 0);
    if (len >= minLength && len === last) {
      if (++stable >= 3) return;
    } else {
      stable = 0;
    }
    last = len;
    await sleep(700);
  }
}

// Bấm các nút/tab hiện Transcript / Audioscript nếu có
const REVEAL_SCRIPT = `(() => {
  const re = /^(show |view |open )?(transcript|audio ?script|tape ?script|script)s?$/i;
  const els = [...document.querySelectorAll('button, [role="tab"], [role="button"], a, summary, label')];
  let n = 0;
  for (const el of els) {
    const t = (el.innerText || el.textContent || '').trim();
    if (t && t.length < 40 && re.test(t)) { el.click(); n++; }
  }
  return n;
})()`;

const EXTRACT_SCRIPT = `(() => {
  const root = document.querySelector('main') || document.body;
  const heads = [...root.querySelectorAll('h1,h2,h3')].map(h => h.innerText.trim()).filter(Boolean);
  return {
    document_title: document.title,
    headings: heads,
    text: root.innerText,
  };
})()`;

async function scrapePage(cdp, url, { reveal = false } = {}) {
  await navigate(cdp, url);
  await ensureLoggedIn(cdp, url);
  await waitForStableText(cdp);
  let revealed = 0;
  if (reveal) {
    revealed = await cdp.eval(REVEAL_SCRIPT).catch(() => 0);
    if (revealed) {
      await sleep(1000);
      await waitForStableText(cdp, 200, 15000);
    }
  }
  const data = await cdp.eval(EXTRACT_SCRIPT);
  return { ...data, final_url: await cdp.eval('location.href'), transcript_buttons_clicked: revealed };
}

// ---------- Chương trình chính ----------
async function main() {
  const links = readLinks();
  if (links.length === 0) {
    console.log('Cách dùng: node fetch-jumpinto.js <link1> [link2] ...   hoặc   node fetch-jumpinto.js --file links.txt');
    process.exit(1);
  }

  const jobs = [];
  for (const l of links) {
    const info = parseLink(l);
    if (!info) console.warn(`[BỎ QUA] Link không đúng dạng .../practice/academic/<book>/<test>/<reading|listening>/<part>: ${l}`);
    else jobs.push(info);
  }
  if (jobs.length === 0) process.exit(1);

  fs.mkdirSync(RAW_DIR, { recursive: true });
  const { proc, cdp } = await launchBrowser();
  const scoreCache = new Map();
  let ok = 0;

  try {
    for (const job of jobs) {
      process.stdout.write(`- ${job.id} ... `);
      try {
        const page = await scrapePage(cdp, job.url, { reveal: job.skill === 'listening' });

        if (!scoreCache.has(job.scoreUrl)) {
          scoreCache.set(job.scoreUrl, await scrapePage(cdp, job.scoreUrl).catch((e) => ({ error: e.message })));
        }
        const score = scoreCache.get(job.scoreUrl);

        const out = {
          id: job.id,
          book: job.book,
          test: job.test,
          skill: job.skill,
          part: job.skill === 'listening' ? `Part ${job.part}` : `Passage ${job.part}`,
          source_url: job.url,
          scraped_at: new Date().toISOString(),
          page: {
            document_title: page.document_title,
            headings: page.headings,
            transcript_buttons_clicked: page.transcript_buttons_clicked,
            text: page.text,
          },
          answers_page: {
            url: job.scoreUrl,
            text: score.text || '',
            error: score.error,
          },
        };

        const file = path.join(RAW_DIR, `${job.id}.json`);
        fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
        const warn = page.text.length < 500 ? '  (CẢNH BÁO: nội dung ngắn bất thường, hãy kiểm tra)' : '';
        console.log(`OK -> raw\\${job.id}.json (${page.text.length} ký tự)${warn}`);
        ok++;
      } catch (e) {
        console.log(`LỖI: ${e.message}`);
      }
    }
  } finally {
    cdp.close();
    proc.kill();
  }

  console.log(`\nXong ${ok}/${jobs.length} bài. Nhắn Antigravity: "xử lý hết raw\\" để trích vocab/collocations/paraphrases.`);
}

main().catch((e) => {
  console.error('LỖI:', e.message);
  process.exit(1);
});
