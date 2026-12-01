// Server tĩnh chạy local có nén gzip, không cần cài thêm gì. Chạy: node serve.js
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

http
  .createServer((req, res) => {
    let urlPath = decodeURIComponent(req.url.split('?')[0]);
    if (urlPath.endsWith('/')) urlPath += 'index.html';
    const filePath = path.normalize(path.join(ROOT, urlPath));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.json' ? 'public, max-age=0, must-revalidate' : 'no-store',
      };
      const acceptGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
      if (acceptGzip && COMPRESSIBLE.has(ext) && data.length > 1024) {
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        return res.end(zlib.gzipSync(data, { level: 6 }));
      }
      res.writeHead(200, headers);
      res.end(data);
    });
  })
  .listen(PORT, () => {
    console.log(`Website dang chay tai: http://localhost:${PORT}`);
    console.log('Nhan Ctrl + C de tat.');
  });
