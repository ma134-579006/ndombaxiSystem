// Servidor estático mínimo (SPA) para testar builds locais: node serve.mjs <pasta> <porta>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const [, , pasta, port] = process.argv; const dir = path.resolve(pasta);
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webm': 'video/webm' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(dir, p);
  if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html'; // como o Cloudflare: /kwanza → kwanza.html
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = fs.existsSync(path.join(f, 'index.html')) ? path.join(f, 'index.html') : path.join(dir, 'index.html');
  const tipo = T[path.extname(f)] ?? 'application/octet-stream';
  // Comprimido como no Cloudflare: sem isto uma rede lenta parecia três vezes pior do que é.
  if (/text|javascript|json|svg/.test(tipo) && /gzip/.test(req.headers['accept-encoding'] ?? '')) { res.writeHead(200, { 'content-type': tipo, 'content-encoding': 'gzip' }); fs.createReadStream(f).pipe(zlib.createGzip()).pipe(res); return; }
  // Vídeo aos pedaços, como no Cloudflare: sem isto não se consegue saltar para um passo da videoaula.
  const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ''); const tam = fs.statSync(f).size;
  if (r) { const i = Number(r[1]), e = r[2] ? Math.min(Number(r[2]), tam - 1) : tam - 1; res.writeHead(206, { 'content-type': tipo, 'accept-ranges': 'bytes', 'content-range': `bytes ${i}-${e}/${tam}`, 'content-length': e - i + 1 }); return void fs.createReadStream(f, { start: i, end: e }).pipe(res); }
  res.writeHead(200, { 'content-type': tipo });
  fs.createReadStream(f).pipe(res);
}).listen(Number(port), '127.0.0.1', () => console.log(`pronto ${port}`));
