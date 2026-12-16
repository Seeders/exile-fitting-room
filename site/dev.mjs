// Local test server: site/dist plus, for automated tests only, the local install's Bundles2 at /bundles2/
// (Range requests). Binds 127.0.0.1; never deploy this. usage: node site/dev.mjs  ->  http://127.0.0.1:3037
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const BUNDLES = path.join(process.env.POE2_DIR || 'C:/Program Files (x86)/Steam/steamapps/common/Path of Exile 2', 'Bundles2');
const PORT = Number(process.env.PORT || 3037);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.map': 'application/json' };
http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const [root, rel] = url.startsWith('/bundles2/') ? [BUNDLES, url.slice(10)] : [DIST, url.slice(1) || 'index.html'];
  const file = path.join(root, rel);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(file).size;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
  if (m) {
    const start = Number(m[1]), end = m[2] ? Number(m[2]) : size - 1;
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`site on http://127.0.0.1:${PORT}  (?dev=1 reads the local install)`));
