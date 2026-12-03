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
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);
const STREAMABLE = new Set(['.mp3', '.m4a', '.ogg', '.wav', '.webm']);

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
        entry = loadEntry(filePath, stat);
      } catch (_) {
        res.writeHead(500);
        return res.end('Read error');
      }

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
