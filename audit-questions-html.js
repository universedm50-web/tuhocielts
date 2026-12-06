#!/usr/bin/env node
/**
 * audit-questions-html.js — Kiểm định chất lượng tự động (100% deterministic, không dùng AI)
 * cho trường `questions_html` và ảnh sơ đồ/bản đồ trên toàn bộ 21 cuốn Cambridge.
 *
 * Cách dùng:
 *   node audit-questions-html.js              (kiểm tra toàn bộ Cam 1-21)
 *   node audit-questions-html.js --cam 21     (kiểm tra riêng Cam 21)
 *   node audit-questions-html.js --cam 18-21  (kiểm tra cụm Cam 18-21)
 */

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');

function parseNumSpec(spec) {
  if (!spec) return null;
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
  return out;
}

function parseArgs() {
  const args = process.argv.slice(2);
  let camSet = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cam' || args[i] === '--book') {
      camSet = parseNumSpec(args[++i]);
    }
  }
  return { camSet };
}

function getExpectedQNums(json) {
  const nums = [];
  for (const grp of json.questions || []) {
    for (const it of grp.items || []) {
      const m = String(it.num || '').match(/(\d+)/);
      if (m) nums.push(`Q${Number(m[1])}`);
    }
  }
  return nums;
}

function auditFile(filePath) {
  const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const id = json.id || path.basename(filePath, '.json');
  const html = typeof json.questions_html === 'string' ? json.questions_html.trim() : '';
  const issues = [];

  if (!html) {
    return { id, status: 'MISSING', issues: ['Chưa có questions_html'] };
  }

  if (html.length < 80) {
    issues.push(`HTML quá ngắn (${html.length} ký tự)`);
  }

  // 1. Count all JumpInto interactive widgets (text data-q, radio buttons, checkbox groups, dropdown buttons)
  const expectedQs = getExpectedQNums(json);
  const textInputs = new Set();
  for (const m of html.matchAll(/data-q=["'](Q\d+)["']/gi)) {
    textInputs.add(m[1].toUpperCase());
  }
  const numberedDropdowns = new Set();
  for (const m of html.matchAll(/<button[^>]*><span><span>(\d{1,2})<\/span><\/span><\/button>/gi)) {
    numberedDropdowns.add(`Q${Number(m[1])}`);
  }
  const emptyDropdowns = (html.match(/<button[^>]*><span><span><\/span><\/span><\/button>/gi) || []).length;
  const radioTfng = (html.match(/<button[^>]*value=["'](?:TRUE|YES)["'][^>]*>/gi) || []).length;
  const radioMcqA = (html.match(/<button[^>]*value=["']A["'][^>]*>/gi) || []).length;
  const checkboxBtns = (html.match(/<button[^>]*value=["']on["'][^>]*>/gi) || []).length;
  // Each Choose TWO/THREE checkbox block has 5 options covering 2 questions (or 7 covering 3)
  const estCheckboxQs = checkboxBtns > 0 ? Math.round((checkboxBtns / 5) * 2) : 0;

  const detectedWidgetCount =
    textInputs.size + numberedDropdowns.size + emptyDropdowns + radioTfng + radioMcqA + estCheckboxQs;

  if (expectedQs.length > 0 && detectedWidgetCount < expectedQs.length) {
    issues.push(`Số widget tương tác ít hơn số câu hỏi (${detectedWidgetCount}/${expectedQs.length})`);
  }

  // 2. Check for stray JumpInto UI junk
  const junkPatterns = [
    { re: /<script\b/i, label: 'Chứa thẻ <script>' },
    { re: /Autosaved\s*@/i, label: 'Dính chữ Autosaved' },
    { re: /Rewind 10 seconds|Forward 10 seconds/i, label: 'Dính thanh điều khiển audio' },
    { re: /Performing security verification|cf-turnstile/i, label: 'Dính trang Cloudflare' },
  ];
  for (const jp of junkPatterns) {
    if (jp.re.test(html)) issues.push(jp.label);
  }

  // 3. Check local images exist and no broken external image links remain
  const imgSrcs = [...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
  for (const src of imgSrcs) {
    if (/^https?:\/\//i.test(src)) {
      issues.push(`Ảnh chưa tải về local: ${src.slice(0, 60)}`);
    } else if (src.startsWith('./') || src.startsWith('images/')) {
      const absImg = path.join(ROOT, src.replace(/^\.\//, ''));
      if (!fs.existsSync(absImg)) {
        issues.push(`File ảnh không tồn tại: ${src}`);
      } else if (fs.statSync(absImg).size === 0) {
        issues.push(`File ảnh rỗng (0 byte): ${src}`);
      }
    }
  }

  // 4. Warn if instruction mentions Map/Diagram/Plan/Flow-chart but no <img> found
  const allInst = (json.questions || []).map((g) => g.instruction || '').join(' ');
  if (/\b(label the map|label the plan|label the diagram)\b/i.test(allInst) && imgSrcs.length === 0) {
    issues.push('Đề bài yêu cầu Map/Plan/Diagram nhưng không thấy thẻ <img>');
  }

  return { id, status: issues.length === 0 ? 'PASS' : 'WARN', issues };
}

function main() {
  const { camSet } = parseArgs();
  const camDirs = fs
    .readdirSync(DATA_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^cam(\d+)$/i.test(d.name))
    .map((d) => ({ name: d.name, num: Number(d.name.replace(/^cam/i, '')), full: path.join(DATA_DIR, d.name) }))
    .filter((d) => !camSet || camSet.has(d.num))
    .sort((a, b) => a.num - b.num);

  let total = 0;
  let pass = 0;
  let missing = 0;
  const warnings = [];

  for (const dir of camDirs) {
    const files = fs
      .readdirSync(dir.full)
      .filter((f) => f.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    let bookPass = 0;
    let bookMiss = 0;
    let bookWarn = 0;

    for (const f of files) {
      total++;
      const res = auditFile(path.join(dir.full, f));
      if (res.status === 'PASS') {
        pass++;
        bookPass++;
      } else if (res.status === 'MISSING') {
        missing++;
        bookMiss++;
      } else {
        bookWarn++;
        warnings.push(res);
      }
    }

    console.log(
      `${dir.name.padEnd(6)} | Tổng: ${String(files.length).padStart(2)} | ✓ Đạt: ${String(bookPass).padStart(2)} | ⚠ Cảnh báo: ${String(bookWarn).padStart(2)} | ○ Chưa quét: ${String(bookMiss).padStart(2)}`
    );
  }

  console.log('\n====================================================');
  console.log(`TỔNG KẾT: ${pass}/${total} ĐẠT | ${warnings.length} CẢNH BÁO | ${missing} CHƯA QUÉT`);
  console.log('====================================================');

  if (warnings.length > 0) {
    console.log('\nDANH SÁCH BÀI CẦN KIỂM TRA:');
    for (const w of warnings) {
      console.log(`  - ${w.id}: ${w.issues.join(' ; ')}`);
    }
    process.exitCode = 1;
  }
}

main();
