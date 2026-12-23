/**
 * A descarga da atualização no Android (LpsDescarga.java) com a internet a cair: compila-se tal como vai na app e corre-se num Java
 * normal contra um servidor que corta as ligações. Uso: node scripts/android-descarga.test.mjs (precisa de javac).
 */
import { spawnSync, spawn } from 'node:child_process'; import crypto from 'node:crypto'; import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import { descarga } from './android-auto-update.mjs';
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'desc-')), src = path.join(d, 'x'); fs.mkdirSync(src); let mal = 0; const ok = (c, t) => { if (!c) mal++; console.log(`${c ? 'OK  ' : 'ERRO'} ${t}`); };
fs.writeFileSync(path.join(src, 'LpsDescarga.java'), descarga('x'));
fs.writeFileSync(path.join(src, 'Prova.java'), `package x; import java.io.File; public class Prova { static long ultimo = -1; static boolean desce = false;
  public static void main(String[] a) throws Exception { try { new LpsDescarga(new String[] { "github.com" }, 20).baixar(a[0], new File(a[1]), a[2], Long.parseLong(a[3]), (r, t) -> { if (r < ultimo) desce = true; ultimo = r; }); System.out.println("ok " + (desce ? "desce" : "sobe")); } catch (Exception e) { System.out.println("erro " + e.getMessage()); } } }`);
const c = spawnSync('javac', ['-d', d, '-source', '8', '-target', '8', '-encoding', 'UTF-8', path.join(src, 'LpsDescarga.java'), path.join(src, 'Prova.java')], { encoding: 'utf8' }); if (c.status) { console.log(c.stderr); process.exit(1); }
const corpo = crypto.randomBytes(9 << 20), sha = crypto.createHash('sha256').update(corpo).digest('hex'); let cortes = 7, enviados = 0, modo = '';
const srv = http.createServer((q, s) => {
  if (modo === 'fora') { q.socket.destroy(); return; }
  const de = Number(/bytes=(\d+)-/.exec(q.headers.range ?? '')?.[1] ?? 0); if (de >= corpo.length) { s.writeHead(416); s.end(); return; }
  if (modo === 'sem-range') { s.writeHead(200, { 'Content-Length': corpo.length }); enviados += corpo.length; s.end(corpo); return; }
  if (modo === 'fora-do-github') { s.writeHead(302, { Location: 'https://exemplo.com/x.apk' }); s.end(); return; }
  s.writeHead(de ? 206 : 200, { 'Content-Length': corpo.length - de, ...(de ? { 'Content-Range': `bytes ${de}-${corpo.length - 1}/${corpo.length}` } : {}) });
  const ate = cortes-- > 0 ? Math.min(corpo.length, de + (1 << 20)) : corpo.length; const x = corpo.subarray(de, ate); enviados += x.length; s.write(x, () => { if (ate < corpo.length) setTimeout(() => q.socket.destroy(), 30); else s.end(); });
}).listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${srv.address().port}/a.apk`, f = path.join(d, 'a.apk');
  const corre = (h = sha, t = corpo.length) => new Promise((r) => { const p = spawn('java', ['-cp', d, 'x.Prova', url, f, h, String(t)]); let o = ''; p.stdout.on('data', (b) => { o += b; }); p.stderr.on('data', (b) => { o += b; }); p.on('exit', () => r(o.trim())); });
  let r = await corre(); ok(r === 'ok sobe' && fs.readFileSync(f).equals(corpo), `7 cortes: acaba sozinha e a barra nunca volta atrás (${r})`); ok(enviados < corpo.length * 1.2, `continua de onde parou (${(enviados / 1048576).toFixed(1)} MB para 9 MB)`);
  let antes = enviados; r = await corre(); ok(r === 'ok sobe' && enviados === antes, 'já descarregado: não gasta mais internet');
  fs.unlinkSync(f); modo = 'fora'; r = await corre(); ok(/^erro/.test(r), `sem internet: desiste ao fim de 8 tentativas (${r})`);
  modo = ''; cortes = 2; fs.writeFileSync(`${f}.parte`, corpo.subarray(0, 5 << 20)); antes = enviados; r = await corre(); ok(r === 'ok sobe' && enviados - antes < 4.5 * 1048576, `app fechada a meio: ao abrir continua dos 5 MB (${((enviados - antes) / 1048576).toFixed(1)} MB)`);
  fs.unlinkSync(f); fs.writeFileSync(`${f}.parte`, corpo.subarray(0, 1000)); modo = 'sem-range'; r = await corre(); ok(r === 'ok sobe', `servidor que não sabe retomar: recomeça e acaba certo (${r})`);
  fs.unlinkSync(f); modo = ''; cortes = 0; antes = enviados; r = await corre('f'.repeat(64)); ok(/não é o oficial/.test(r) && !fs.existsSync(f), 'ficheiro trocado: não se instala');
  r = await corre(sha, corpo.length + 9); ok(/versão publicada mudou/.test(r), 'saiu outra versão entretanto: para logo e volta a perguntar'); modo = 'fora-do-github'; r = await corre(); ok(/não oficial/.test(r), 'desvio para fora do GitHub: recusado');
  srv.close(); fs.rmSync(d, { recursive: true, force: true }); console.log(mal ? `${mal} ERRO(S)` : 'TUDO CERTO'); process.exit(mal ? 1 : 0);
});
