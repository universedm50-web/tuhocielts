#!/usr/bin/env node
/**
 * fetch-questions-html.js — Quét bố cục HTML nguyên bản của phần Câu hỏi (+ ảnh sơ đồ/bản đồ)
 * từ jumpinto.com và gắn vào trường `questions_html` của file data\cam<book>\<id>.json hiện có.
 *
 * KHÔNG thay đổi passage_text, vocab, phrasal_verbs, paraphrases, audio hay đáp án đã làm!
 *
 * Cách dùng:
 *   node fetch-questions-html.js --cam 21
 *   node fetch-questions-html.js --cam 21 --test 2 --skill listening --part 1
 *   node fetch-questions-html.js --cam 18-20
 *   node fetch-questions-html.js --cam 21 --force   (quét lại kể cả bài đã có questions_html)
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const IMG_DIR = path.join(ROOT, 'images', 'questions');
const PROFILE_DIR = path.join(ROOT, '.jumpinto-profile');
const REPORT_PATH = path.join(ROOT, 'questions-scrape-report.json');
const ORIGIN = 'https://www.jumpinto.com';
const PORT = Number(process.env.CDP_PORT) || 9335;
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_DELAY_MS = 1200;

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

function getExpectedQNums(json) {
  const nums = [];
  for (const grp of json.questions || []) {
    for (const it of grp.items || []) {
      const m = String(it.num || '').match(/(\d+)/);
      if (m) nums.push(Number(m[1]));
    }
  }
  return nums;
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
  throw new Error(`Không kết nối được tới Chrome (cổng ${PORT}). Hãy đóng cửa sổ Chrome do script mở trước đó rồi thử lại.`);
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

async function waitForReadyOrUserVerify(cdp, url) {
  let prompted = false;
  const start = Date.now();
  while (Date.now() - start < VERIFY_TIMEOUT_MS) {
    const info = await cdp
      .eval(`(() => {
        const text = (document.body.innerText || '').trim();
        const isLogin = location.pathname.startsWith('/login');
        const isCf = /security verification|just a moment|cf-turnstile/i.test(document.title + ' ' + document.body.innerHTML.slice(0, 1200));
        const hasQuestions = /Questions\\s+\\d+/i.test(text);
        const notFound = /404|page not found|cannot be found/i.test(document.title + ' ' + text.slice(0, 200));
        return { isLogin, isCf, hasQuestions, notFound, len: text.length };
      })()`)
      .catch(() => ({ isLogin: false, isCf: false, hasQuestions: false, notFound: false, len: 0 }));

    if (info.notFound) return 'NOT_FOUND';
    if (info.hasQuestions && !info.isLogin && !info.isCf) {
      await sleep(600);
      return 'OK';
    }

    if ((info.isLogin || info.isCf) && !prompted) {
      prompted = true;
      console.log('\n>>> JumpInto đang yêu cầu đăng nhập hoặc xác minh Cloudflare.');
      console.log('    Hãy hoàn tất trực tiếp trong cửa sổ Chrome vừa mở, script sẽ tự chạy tiếp...\n');
    }
    await sleep(1000);
  }
  throw new Error(`Hết thời gian chờ trang tải: ${url}`);
}

function buildExtractQuestionsJs(expectedNums) {
  const numsJson = JSON.stringify(expectedNums || []);
  return `(() => {
    const expectedNums = ${numsJson};
    const minQ = expectedNums.length ? Math.min(...expectedNums) : 1;
    const maxQ = expectedNums.length ? Math.max(...expectedNums) : 40;
    const expectedSet = new Set(expectedNums);

    const root = document.querySelector('main') || document.body;
    // Find deepest elements whose text is a question group header like "Questions 1-10" or "Question 14"
    // (works whether it's in <strong>, <b>, <h2>, <p>, <div>, or split across child spans!)
    const allEls = [...root.querySelectorAll('*')];
    const headerCandidates = allEls.filter(el => {
      if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH)$/i.test(el.tagName)) return false;
      const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      return t.length >= 10 && t.length <= 45 && /^Questions?\\s+\\d+/i.test(t);
    });
    const headers = headerCandidates.filter(
      el => !headerCandidates.some(other => other !== el && el.contains(other))
    );

    if (headers.length === 0) {
      return { html: '', images: [], foundQs: [], debugText: (root.innerText || '').slice(0, 600) };
    }

    function getAncestors(el) {
      const arr = [];
      let cur = el;
      while (cur && cur !== document.body) { arr.push(cur); cur = cur.parentElement; }
      return arr;
    }

    let lca = headers[0].parentElement;
    if (headers.length > 1) {
      const sets = headers.map(h => new Set(getAncestors(h)));
      const firstAnc = getAncestors(headers[0]);
      for (const cand of firstAnc) {
        if (sets.every(s => s.has(cand))) { lca = cand; break; }
      }
    } else {
      // Single question group (e.g. Listening Part 1: Questions 1-10)
      // Walk up until we include the table/inputs/radio/select, stopping before audio/main
      while (
        lca &&
        lca.parentElement &&
        lca.parentElement !== root &&
        lca.parentElement !== document.body &&
        !lca.querySelector('input, select, table, [role="radiogroup"], [role="textbox"]')
      ) {
        lca = lca.parentElement;
      }
      // If lca only has 1 input out of many, walk up one more level while avoiding audio/passage
      while (
        lca &&
        lca.parentElement &&
        lca.parentElement !== root &&
        lca.parentElement !== document.body &&
        expectedNums.length > 1 &&
        lca.querySelectorAll('input, select').length < Math.min(2, expectedNums.length) &&
        !lca.parentElement.querySelector('audio')
      ) {
        lca = lca.parentElement;
      }
    }

    const clone = lca.cloneNode(true);

    // Strip non-question UI chrome (scripts, audio controls, nav, submit bars, transcript drawers)
    clone.querySelectorAll('script, style, audio, svg, nav, footer, header').forEach(el => el.remove());
    clone.querySelectorAll('button').forEach(btn => {
      const t = (btn.textContent || '').trim();
      if (/^(Rewind|Forward|Audioscript|Transcript|Submit|Check|Next|Prev|Previous|1x|-10s|\\+10s)$/i.test(t) || /Autosaved/i.test(t)) {
        btn.remove();
      }
    });

    // Collect images for local download
    const images = [];
    clone.querySelectorAll('img').forEach((img, idx) => {
      const src = img.getAttribute('src') || '';
      if (src && !src.startsWith('data:')) {
        const abs = new URL(src, location.href).href;
        const token = '__JI_IMG_' + idx + '__';
        images.push({ token, url: abs });
        img.setAttribute('src', token);
      }
    });

    // Detect question number for each interactive control (skip disabled/readonly example inputs!)
    function detectQNum(el, fallbackIdx) {
      const attrs = [
        el.getAttribute('data-q'),
        el.getAttribute('name'),
        el.getAttribute('id'),
        el.getAttribute('aria-label'),
        el.getAttribute('placeholder'),
      ].filter(Boolean);
      for (const a of attrs) {
        const m = String(a).match(/\\b(\\d{1,2})\\b/);
        if (m) {
          const n = Number(m[1]);
          if (n >= minQ && n <= maxQ) return n;
        }
      }
      // Check immediate preceding sibling or parent badge text (e.g. circled "1", "2")
      const prev = el.previousElementSibling;
      if (prev) {
        const pm = (prev.textContent || '').trim().match(/^(\\d{1,2})$/);
        if (pm) {
          const n = Number(pm[1]);
          if (n >= minQ && n <= maxQ) return n;
        }
      }
      if (expectedNums[fallbackIdx] !== undefined) return expectedNums[fallbackIdx];
      return minQ + fallbackIdx;
    }

    const foundQs = [];
    let seqIdx = 0;
    const seenRadioNames = new Map();

    clone.querySelectorAll('input, select').forEach((el) => {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (type === 'hidden') { el.remove(); return; }
      // Skip disabled/readonly example inputs so they don't shift Q1..Q10!
      if (el.hasAttribute('disabled') || el.hasAttribute('readonly')) {
        el.setAttribute('disabled', 'disabled');
        return;
      }

      let qNum;
      if (type === 'radio' && el.getAttribute('name')) {
        const rName = el.getAttribute('name');
        if (seenRadioNames.has(rName)) {
          qNum = seenRadioNames.get(rName);
        } else {
          qNum = detectQNum(el, seqIdx++);
          seenRadioNames.set(rName, qNum);
        }
      } else if (type === 'checkbox') {
        qNum = detectQNum(el, seqIdx);
      } else {
        qNum = detectQNum(el, seqIdx++);
      }

      el.setAttribute('data-q', 'Q' + qNum);
      if (type === 'radio') el.setAttribute('name', 'ji_raw_radio_Q' + qNum);
      if (!foundQs.includes('Q' + qNum)) foundQs.push('Q' + qNum);
    });

    // Clean noisy React/Tailwind attributes while preserving semantic structure
    const keepAttrs = new Set(['data-q', 'type', 'value', 'name', 'src', 'alt', 'colspan', 'rowspan', 'placeholder', 'disabled']);
    clone.querySelectorAll('*').forEach((el) => {
      for (const attr of [...el.attributes]) {
        if (!keepAttrs.has(attr.name.toLowerCase())) {
          el.removeAttribute(attr.name);
        }
      }
    });

    return { html: clone.innerHTML.trim(), images, foundQs };
  })()`;
}

async function downloadImage(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
}

async function main() {
  const { jobs, force } = parseCliArgs();
  if (jobs.length === 0) {
    console.log('Cách dùng:');
    console.log('  node fetch-questions-html.js --cam 21');
    console.log('  node fetch-questions-html.js --cam 21 --test 2 --skill listening --part 1');
    console.log('  node fetch-questions-html.js --cam 18-20');
    process.exit(1);
  }

  const todo = [];
  const report = { ran_at: new Date().toISOString(), ok: [], skipped: [], failed: [] };

  for (const job of jobs) {
    const data = JSON.parse(fs.readFileSync(job.jsonPath, 'utf8'));
    if (!force && typeof data.questions_html === 'string' && data.questions_html.trim().length > 80) {
      report.skipped.push(job.id);
    } else {
      job.expectedNums = getExpectedQNums(data);
      todo.push(job);
    }
  }

  if (report.skipped.length > 0) {
    console.log(`↷ Bỏ qua ${report.skipped.length} bài đã có sẵn questions_html (dùng --force nếu muốn quét lại).`);
  }
  if (todo.length === 0) {
    console.log('✓ Tất cả bài yêu cầu đều đã có questions_html.');
    return;
  }

  console.log(`→ Bắt đầu quét bố cục HTML câu hỏi cho ${todo.length} bài...\n`);
  const { proc, cdp } = await launchBrowser();

  try {
    for (let i = 0; i < todo.length; i++) {
      const job = todo[i];
      process.stdout.write(`[${i + 1}/${todo.length}] ${job.id} ... `);
      try {
        await navigate(cdp, job.url);
        const status = await waitForReadyOrUserVerify(cdp, job.url);
        if (status === 'NOT_FOUND') {
          console.log('BỎ QUA (404)');
          report.failed.push({ id: job.id, reason: '404 Not Found' });
          continue;
        }

        const extracted = await cdp.eval(buildExtractQuestionsJs(job.expectedNums));
        if (!extracted || !extracted.html || extracted.html.length < 50) {
          console.log('BỎ QUA (không tìm thấy khối câu hỏi)');
          report.failed.push({ id: job.id, reason: 'Empty question HTML' });
          continue;
        }

        let html = extracted.html;
        let imgCount = 0;
        for (let k = 0; k < (extracted.images || []).length; k++) {
          const img = extracted.images[k];
          const extMatch = img.url.match(/\.(png|jpg|jpeg|webp|gif|svg)(?:\?|$)/i);
          const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
          const fileName = `${job.id}-qimg-${k + 1}.${ext}`;
          const destPath = path.join(IMG_DIR, fileName);
          try {
            await downloadImage(img.url, destPath);
            html = html.replaceAll(img.token, `./images/questions/${fileName}`);
            imgCount++;
          } catch (e) {
            html = html.replaceAll(img.token, img.url);
          }
        }

        const json = JSON.parse(fs.readFileSync(job.jsonPath, 'utf8'));
        json.questions_html = html;
        fs.writeFileSync(job.jsonPath, JSON.stringify(json, null, 2), 'utf8');
        console.log(`OK (${html.length} chars, ${extracted.foundQs.length}/${job.expectedNums.length} Qs, ${imgCount} ảnh)`);
        report.ok.push(job.id);
      } catch (e) {
        console.log(`LỖI: ${e.message}`);
        report.failed.push({ id: job.id, reason: e.message });
      }
      if (i < todo.length - 1) await sleep(REQUEST_DELAY_MS);
    }
  } finally {
    cdp.close();
    proc.kill();
  }

  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n✓ Hoàn tất: ${report.ok.length} OK | ${report.skipped.length} bỏ qua | ${report.failed.length} lỗi.`);
  console.log(`  Báo cáo lưu tại: questions-scrape-report.json`);
  console.log(`  Bước tiếp theo: chạy "node audit-questions-html.js" để kiểm định chất lượng.`);
}

main().catch((e) => {
  console.error('LỖI:', e.message);
  process.exit(1);
});
