/**
 * QA — publicidade em vídeo no ambiente LOCAL (sem R2): serve os vídeos de uma pasta
 * por HTTP (porta 5199, com Range para o <video>) e regista-os como anúncios VIDEO na
 * base de dados de teste. Uso: node qa/ads-videos-local.mjs <pasta-dos-videos>
 * Só para testes locais: nunca apontar para produção.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DB } from './lib.mjs';

const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) throw new Error('Indique a pasta dos vídeos.');
const files = fs.readdirSync(dir).filter((f) => /\.(mp4|webm)$/i.test(f)).sort();
const PORT = 5199;

http.createServer((req, res) => {
  const name = decodeURIComponent((req.url ?? '/').split('?')[0].slice(1));
  const f = path.join(dir, path.basename(name));
  if (!files.includes(path.basename(name)) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  const size = fs.statSync(f).size;
  const head = { 'Content-Type': f.endsWith('.webm') ? 'video/webm' : 'video/mp4', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
  if (m) {
    const start = m[1] ? Number(m[1]) : 0; const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(f, { start, end }).pipe(res);
  } else { res.writeHead(200, { ...head, 'Content-Length': size }); fs.createReadStream(f).pipe(res); }
}).listen(PORT, '127.0.0.1', async () => {
  const require = createRequire(path.resolve('apps/local-server/package.json'));
  const { Client } = require('pg');
  const c = new Client({ connectionString: DB });
  await c.connect();
  await c.query(`DELETE FROM nexus_public.kwanza_platform_ads WHERE slot = 'VIDEO' AND "videoUrl" LIKE 'http://127.0.0.1:${PORT}/%'`);
  const titles = ['Venda mais com o LPS Kwanza', 'As melhores ofertas da semana', 'Entrega rápida em Luanda', 'Ganhe com cada partilha', 'Novidades nas lojas parceiras'];
  for (const [i, f] of files.entries()) {
    await c.query(`INSERT INTO nexus_public.kwanza_platform_ads (id, slot, title, subtitle, "buttonLabel", link, tone, "videoUrl", "sortOrder", active, "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), 'VIDEO', $1, $2, '', '', 'blue', $3, $4, true, now(), now())`,
      [titles[i % titles.length], 'Publicidade de teste (QA local)', `http://127.0.0.1:${PORT}/${encodeURIComponent(f)}`, i]);
  }
  await c.end();
  console.log(`VIDEOS_READY ${files.length} vídeos em http://127.0.0.1:${PORT}/`);
});
