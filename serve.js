// Server tĩnh chạy local: nén gzip/brotli được CACHE trong RAM, ETag + 304, không nén lại mỗi request.
// Chạy: node serve.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 5500;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);

// filePath -> { mtimeMs, size, etag, raw, gzip, br }
const cache = new Map();

function loadEntry(filePath, stat) {
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;
  const raw = fs.readFileSync(filePath);
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    etag: `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    raw,
    gzip: null,
    br: null,
  };
  cache.set(filePath, entry);
  return entry;
}

function compressed(entry, kind) {
  if (!entry[kind]) {
    if (kind === 'br') {
      entry.br = zlib.brotliCompressSync(entry.raw, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: entry.raw.length > 4 * 1024 * 1024 ? 5 : 9,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.raw.length,
        },
      });
    } else {
      entry.gzip = zlib.gzipSync(entry.raw, { level: 6 });
    }
  }
  return entry[kind];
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
    if (urlPath.endsWith('/')) urlPath += 'index.html';
    const filePath = path.normalize(path.join(ROOT, urlPath));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      let entry;
      try {
        entry = loadEntry(filePath, stat);
      } catch (_) {
        res.writeHead(500);
        return res.end('Read error');
      }

      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        // Luôn hỏi lại bằng ETag: file không đổi -> 304 (gần như tức thì), file mới -> tải bản mới ngay
        'Cache-Control': 'no-cache',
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
      res.end(body);
    });
  })
  .listen(PORT, () => {
    console.log(`Website dang chay tai: http://localhost:${PORT}`);
    console.log('Nhan Ctrl + C de tat.');
  });
