// Server tĩnh chạy local: nén gzip/brotli được CACHE trong RAM, ETag + 304, không nén lại mỗi request.
// Chạy: node serve.js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname);
const ROOT_WITH_SEP = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;

// Load optional .env file (never pushed to git) for GEMINI_API_KEY / SYNC_PIN / PORT
(function loadDotEnv() {
  for (const name of ['.env', '.env.local']) {
    const envPath = path.join(ROOT, name);
    if (!fs.existsSync(envPath)) continue;
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && !(key in process.env)) {
          process.env[key] = val;
        }
      }
    } catch (_) {}
  }
})();

const PORT = Number(process.env.PORT) || 5500;
const SYNC_PIN = String(process.env.SYNC_PIN || '').trim();
const DEFAULT_GEMINI_MODEL = String(process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const MAX_GEMINI_BODY_BYTES = 8 * 1024 * 1024;
const USER_DATA_DIR = path.join(ROOT, 'user-data');
const PROGRESS_FILE = path.join(USER_DATA_DIR, 'progress.json');
const PROGRESS_BACKUP_FILE = path.join(USER_DATA_DIR, 'progress.backup.json');
const MAX_PROGRESS_BYTES = 10 * 1024 * 1024;
const ALLOWED_ROOT_FILES = new Set([
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.json',
  '/sw.js',
  '/favicon.ico',
]);
const ALLOWED_DIR_PREFIXES = ['/data/', '/images/', '/audio/'];

function isPublicStaticPath(urlPath) {
  if (!urlPath || urlPath.includes('\0')) return false;
  // Block hidden files/folders (e.g. /.git, /.jumpinto-profile) anywhere in path
  if (urlPath.split('/').some((seg) => seg.startsWith('.'))) return false;
  if (ALLOWED_ROOT_FILES.has(urlPath)) return true;
  return ALLOWED_DIR_PREFIXES.some((prefix) => urlPath.startsWith(prefix));
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);
const STREAMABLE = new Set(['.mp3', '.m4a', '.ogg', '.wav', '.webm']);
const LONG_CACHE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico']);
const MAX_CACHE_ENTRIES = 200;

// Bounded LRU cache: filePath -> { mtimeMs, size, etag, raw, gzip, br }
const cache = new Map();

async function loadEntryAsync(filePath, stat) {
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    // Refresh LRU position
    cache.delete(filePath);
    cache.set(filePath, hit);
    return hit;
  }
  const raw = await fs.promises.readFile(filePath);
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    etag: `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    raw,
    gzip: null,
    br: null,
  };
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(filePath, entry);
  return entry;
}

function compressed(entry, kind) {
  if (!entry[kind]) {
    if (kind === 'br') {
      entry.br = zlib.brotliCompressSync(entry.raw, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: entry.raw.length > 256 * 1024 ? 5 : 7,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.raw.length,
        },
      });
    } else {
      entry.gzip = zlib.gzipSync(entry.raw, { level: 6 });
    }
  }
  return entry[kind];
}

function prewarmCoreAssets() {
  const coreFiles = [
    'index.html',
    'styles.css',
    'app.js',
    'sw.js',
    path.join('data', 'db.json'),
  ];
  let idx = 0;
  const step = () => {
    if (idx >= coreFiles.length) return;
    const fp = path.join(ROOT, coreFiles[idx++]);
    fs.stat(fp, async (err, stat) => {
      if (!err && stat.isFile()) {
        try {
          const entry = await loadEntryAsync(fp, stat);
          if (entry.raw.length > 1024) compressed(entry, 'br');
        } catch (_) {}
      }
      setImmediate(step);
    });
  };
  setImmediate(step);
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  res.end(body);
}

function handleProgressApi(req, res) {
  if (SYNC_PIN) {
    const provided = String(req.headers['x-sync-pin'] || '').trim();
    if (provided !== SYNC_PIN) {
      return sendJson(res, 401, { error: 'PIN_REQUIRED' });
    }
  }

  if (req.method === 'GET') {
    if (!fs.existsSync(PROGRESS_FILE)) {
      return sendJson(res, 200, { exists: false, data: null });
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
      return sendJson(res, 200, { exists: true, data: parsed });
    } catch (err) {
      return sendJson(res, 500, { error: 'READ_ERROR' });
    }
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    const chunks = [];
    let totalBytes = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PROGRESS_BYTES) {
        aborted = true;
        sendJson(res, 413, { error: 'PAYLOAD_TOO_LARGE' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const rawStr = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(rawStr);
        if (!parsed || typeof parsed !== 'object') {
          return sendJson(res, 400, { error: 'INVALID_JSON' });
        }
        parsed.server_saved_at = new Date().toISOString();
        fs.mkdirSync(USER_DATA_DIR, { recursive: true });
        if (fs.existsSync(PROGRESS_FILE)) {
          try { fs.copyFileSync(PROGRESS_FILE, PROGRESS_BACKUP_FILE); } catch (_) {}
        }
        const tmpFile = `${PROGRESS_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2), 'utf8');
        fs.renameSync(tmpFile, PROGRESS_FILE);
        return sendJson(res, 200, { ok: true, saved_at: parsed.server_saved_at });
      } catch (err) {
        return sendJson(res, 400, { error: 'INVALID_JSON' });
      }
    });
    return;
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
}

function handleGeminiApi(req, res, urlPath) {
  if (urlPath === '/api/gemini/status') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    const hasKey = Boolean(String(process.env.GEMINI_API_KEY || '').trim());
    return sendJson(res, 200, { serverConfigured: hasKey, defaultModel: DEFAULT_GEMINI_MODEL });
  }

  if (urlPath === '/api/gemini/models') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    const serverKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (!serverKey) return sendJson(res, 503, { error: 'NO_SERVER_KEY' });
    const listReq = https.request(
      {
        hostname: 'generativelanguage.googleapis.com',
        path: '/v1beta/models?pageSize=100',
        method: 'GET',
        headers: { 'x-goog-api-key': serverKey },
        timeout: 15000,
      },
      (upRes) => {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          const body = Buffer.concat(chunks);
          res.writeHead(upRes.statusCode || 200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(body);
        });
      }
    );
    listReq.on('error', () => sendJson(res, 502, { error: 'UPSTREAM_ERROR' }));
    listReq.end();
    return;
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  const serverKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!serverKey) {
    return sendJson(res, 503, { error: 'NO_SERVER_KEY', message: 'Server chưa cấu hình GEMINI_API_KEY.' });
  }

  const chunks = [];
  let total = 0;
  let aborted = false;
  req.on('data', (chunk) => {
    total += chunk.length;
    if (total > MAX_GEMINI_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { error: 'PAYLOAD_TOO_LARGE' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (_) {
      return sendJson(res, 400, { error: 'INVALID_JSON' });
    }

    const modelRaw = String(payload.model || DEFAULT_GEMINI_MODEL).trim();
    if (!/^[a-z0-9._-]+$/i.test(modelRaw)) {
      return sendJson(res, 400, { error: 'INVALID_MODEL' });
    }

    const upstreamPayload = {
      systemInstruction: payload.systemInstruction,
      contents: Array.isArray(payload.contents) ? payload.contents : [],
      generationConfig: payload.generationConfig || { temperature: 0.4 },
    };
    if (Array.isArray(payload.tools) && payload.tools.length > 0) {
      upstreamPayload.tools = payload.tools;
    }
    const upstreamBody = JSON.stringify(upstreamPayload);

    const upstreamReq = https.request(
      {
        hostname: 'generativelanguage.googleapis.com',
        path: `/v1beta/models/${encodeURIComponent(modelRaw)}:streamGenerateContent?alt=sse`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': serverKey,
          'Content-Length': Buffer.byteLength(upstreamBody),
        },
        timeout: 60000,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        if (status >= 400) {
          const errChunks = [];
          upstreamRes.on('data', (c) => errChunks.push(c));
          upstreamRes.on('end', () => {
            const rawErr = Buffer.concat(errChunks).toString('utf8');
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(rawErr || JSON.stringify({ error: 'UPSTREAM_ERROR', status }));
          });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('UPSTREAM_TIMEOUT'));
    });

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'UPSTREAM_FAILED', message: err.message });
      } else {
        res.end();
      }
    });

    req.on('close', () => {
      if (!res.writableEnded) upstreamReq.destroy();
    });

    upstreamReq.write(upstreamBody);
    upstreamReq.end();
  });
}

http
  .createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch (_) {
      res.writeHead(400);
      return res.end('Bad request');
    }

    if (urlPath === '/api/progress') {
      return handleProgressApi(req, res);
    }
    if (urlPath === '/api/gemini' || urlPath === '/api/gemini/status' || urlPath === '/api/gemini/models') {
      return handleGeminiApi(req, res, urlPath);
    }

    if (urlPath.endsWith('/')) urlPath += 'index.html';

    // Only serve explicitly public static assets (blocks /user-data, /.git, /.jumpinto-profile, /raw, scripts, etc.)
    if (!isPublicStaticPath(urlPath)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    const filePath = path.resolve(ROOT, '.' + urlPath);
    if (filePath !== ROOT && !filePath.startsWith(ROOT_WITH_SEP)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    fs.stat(filePath, async (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();

      // Stream audio/media files with HTTP Range (206 Partial Content) for instant, accurate seeking
      if (STREAMABLE.has(ext)) {
        const total = stat.size;
        const etag = `W/"${total.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
        const contentType = TYPES[ext] || 'application/octet-stream';
        const range = req.headers.range;

        if (range) {
          const m = range.match(/bytes=(\d*)-(\d*)/);
          if (!m) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            return res.end();
          }
          const start = m[1] ? parseInt(m[1], 10) : 0;
          const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
          if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            return res.end();
          }
          res.writeHead(206, {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Cache-Control': 'public, max-age=86400',
            ETag: etag,
          });
          return fs.createReadStream(filePath, { start, end }).pipe(res);
        }

        res.writeHead(200, {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Length': total,
          'Cache-Control': 'public, max-age=86400',
          ETag: etag,
        });
        return fs.createReadStream(filePath).pipe(res);
      }

      let entry;
      try {
        entry = await loadEntryAsync(filePath, stat);
      } catch (_) {
        res.writeHead(500);
        return res.end('Read error');
      }

      const headers = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        // Ảnh tĩnh cache 1 ngày; code/data hỏi lại qua ETag -> 304 tức thì khi không đổi
        'Cache-Control': LONG_CACHE_EXTS.has(ext) ? 'public, max-age=86400' : 'no-cache',
        ETag: entry.etag,
        Vary: 'Accept-Encoding',
      };

      if (req.headers['if-none-match'] === entry.etag) {
        res.writeHead(304, headers);
        return res.end();
      }

      const accept = String(req.headers['accept-encoding'] || '');
      let body = entry.raw;
      if (COMPRESSIBLE.has(ext) && entry.raw.length > 1024) {
        if (/\bbr\b/i.test(accept)) {
          headers['Content-Encoding'] = 'br';
          body = compressed(entry, 'br');
        } else if (/\bgzip\b/i.test(accept)) {
          headers['Content-Encoding'] = 'gzip';
          body = compressed(entry, 'gzip');
        }
      }
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  })
  .listen(PORT, () => {
    console.log(`Website dang chay tai: http://localhost:${PORT}`);
    console.log('Nhan Ctrl + C de tat.');
    prewarmCoreAssets();
  });
