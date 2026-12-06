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

const merged = fs.existsSync(OUT_FILE) ? JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')) : {};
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

fs.writeFileSync(OUT_FILE, JSON.stringify(merged), 'utf8');
const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(`✓ Merged ${batchCount} batches -> data/vocab-extra.json: ${Object.keys(merged).length} words (${kb} KB) | valid entries: ${added} | skipped invalid: ${invalid}`);
