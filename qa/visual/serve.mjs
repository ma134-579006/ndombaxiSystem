// Servidor estático mínimo (SPA) para testar builds locais: node serve.mjs <pasta> <porta>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const [, , pasta, port] = process.argv; const dir = path.resolve(pasta);
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webm': 'video/webm' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(dir, p);
  if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html'; // como o Cloudflare: /kwanza → kwanza.html
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = fs.existsSync(path.join(f, 'index.html')) ? path.join(f, 'index.html') : path.join(dir, 'index.html');
  res.writeHead(200, { 'content-type': T[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(Number(port), '127.0.0.1', () => console.log(`pronto ${port}`));
