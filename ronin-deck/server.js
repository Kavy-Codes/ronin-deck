const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { exec } = require('child_process');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = path.resolve(__dirname);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

const server = http.createServer((req, res) => {
  // Parse clean URL path
  let reqPath = decodeURI(req.url.split('?')[0]);
  if (reqPath === '/' || reqPath === '') {
    reqPath = '/index.html';
  }

  const filePath = path.resolve(ROOT_DIR, '.' + reqPath);

  // Security check: prevent directory traversal
  if (filePath !== ROOT_DIR && !filePath.startsWith(ROOT_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('403 Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('404 Not Found');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isFont = reqPath.startsWith('/assets/fonts/');
    const isStaticAsset = reqPath.startsWith('/assets/') && !isFont;
    const cacheControl = isFont
      ? 'public, max-age=31536000, immutable'
      : isStaticAsset
        ? 'public, max-age=3600'
        : 'no-cache, must-revalidate';

    const acceptGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
    const useGzip = acceptGzip && COMPRESSIBLE.has(ext) && stats.size > 512;

    const headers = {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cacheControl,
      'Vary': 'Accept-Encoding'
    };
    if (useGzip) headers['Content-Encoding'] = 'gzip';

    res.writeHead(200, headers);
    const stream = fs.createReadStream(filePath);
    if (useGzip) stream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
    else stream.pipe(res);
  });
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n===============================================================`);
  console.log(` 🦊 RONIN DECK`);
  console.log(`===============================================================`);
  console.log(` By:           Kavy Tiwari (Kavy Codes · GitHub)`);
  console.log(` Local Server: ${url}`);
  console.log(` WebHID API:   Enabled (Chrome / Edge / Opera / Brave)`);
  console.log(` Supported:    EvoFox Ronin TKL (320F:5055, USB config)`);
  console.log(` Status:       Ready for WebHID hardware communication.`);
  console.log(`===============================================================\n`);

  // Auto-open in default browser on Windows
  if (process.platform === 'win32') {
    exec(`start ${url}`);
  }
});
