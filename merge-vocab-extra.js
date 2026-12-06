#!/usr/bin/env node
/**
 * merge-vocab-extra.js — Kiểm định & gộp toàn bộ các lô từ vựng trong data/vocab-extra-batches/*.json
 * vào file trung tâm data/vocab-extra.json.
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const BATCH_DIR = path.join(ROOT, 'data', 'vocab-extra-batches');
const OUT_FILE = path.join(ROOT, 'data', 'vocab-extra.json');

function unpackExistingExtra(raw) {
  if (!raw || typeof raw !== 'object') return {};
  if (raw.v === 2 && raw.d && typeof raw.d === 'object') {
    const out = {};
    for (const [k, r] of Object.entries(raw.d)) {
      if (!Array.isArray(r)) continue;
      const obj = {};
      if (Array.isArray(r[0]) && r[0].length) obj.patterns = r[0];
      if (Array.isArray(r[1]) && r[1].length) obj.collocations = r[1];
      if (Array.isArray(r[2]) && r[2].length) obj.syn = r[2];
      if (Array.isArray(r[3]) && r[3].length) obj.ant = r[3];
      if (r[4]) obj.breakdown = r[4];
      obj.example_en = r[5] || '';
      obj.example_vi = r[6] || '';
      out[k] = obj;
    }
    return out;
  }
  return raw;
}

const merged = fs.existsSync(OUT_FILE)
  ? unpackExistingExtra(JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')))
  : {};
let batchCount = 0;
let added = 0;
let invalid = 0;

if (fs.existsSync(BATCH_DIR)) {
  const files = fs
    .readdirSync(BATCH_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  for (const f of files) {
    const full = path.join(BATCH_DIR, f);
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      batchCount++;
      for (const [k, v] of Object.entries(data)) {
        if (!v || typeof v !== 'object' || !v.example_en || !v.example_vi) {
          invalid++;
          continue;
        }
        const clean = {};
        if (Array.isArray(v.patterns) && v.patterns.length) clean.patterns = v.patterns.map((s) => String(s).trim()).filter(Boolean);
        if (Array.isArray(v.collocations) && v.collocations.length) clean.collocations = v.collocations.map((s) => String(s).trim()).filter(Boolean);
        if (Array.isArray(v.syn) && v.syn.length) clean.syn = v.syn.map((s) => String(s).trim()).filter(Boolean);
        if (Array.isArray(v.ant) && v.ant.length) clean.ant = v.ant.map((s) => String(s).trim()).filter(Boolean);
        if (v.breakdown && String(v.breakdown).trim()) clean.breakdown = String(v.breakdown).trim();
        clean.example_en = String(v.example_en).trim();
        clean.example_vi = String(v.example_vi).trim();
        merged[k] = clean;
        added++;
      }
    } catch (e) {
      console.error(`[ERROR] ${f}: ${e.message}`);
    }
  }
}

// Compact v2 tuple format: [patterns|0, collocations|0, syn|0, ant|0, breakdown, example_en, example_vi]
const compactDict = {};
for (const [k, v] of Object.entries(merged)) {
  compactDict[k] = [
    Array.isArray(v.patterns) && v.patterns.length ? v.patterns : 0,
    Array.isArray(v.collocations) && v.collocations.length ? v.collocations : 0,
    Array.isArray(v.syn) && v.syn.length ? v.syn : 0,
    Array.isArray(v.ant) && v.ant.length ? v.ant : 0,
    v.breakdown || '',
    v.example_en || '',
    v.example_vi || '',
  ];
}
fs.writeFileSync(OUT_FILE, JSON.stringify({ v: 2, d: compactDict }), 'utf8');
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(`✓ Merged ${batchCount} batches -> data/vocab-extra.json (v2 compact): ${Object.keys(compactDict).length} words (${kb} KB) | valid entries: ${added} | skipped invalid: ${invalid}`);
