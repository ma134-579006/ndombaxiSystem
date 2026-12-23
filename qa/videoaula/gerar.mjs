/**
 * GERA UMA VIDEOAULA: junta as fotografias verdadeiras, o roteiro e a voz, quadro a quadro, num MP4 que abre em
 * qualquer iPhone (H.264, a partir do iOS 11).
 *   node qa/videoaula/gerar.mjs <pasta das cenas> <kwanza|loja> <iphone-27-safari…> <pasta da voz> <pasta de saída> [--ver 3,9.5]
 * --ver: só grava esses instantes em imagem (para conferir o desenho sem montar o vídeo).
 */
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { abrirChrome } from '../visual/chrome.mjs'; import { APPS, roteiro } from './roteiro.mjs';
const AQUI = path.dirname(fileURLToPath(import.meta.url)); const PUB = path.join(AQUI, '../../apps/store/public');
const [, , CENAS, app, id, VOZ, OUT, ver, inst] = process.argv; const A = APPS[app]; const mac = id.startsWith('mac'); const chrome = id.endsWith('chrome'); const FPS = 30; const [W, H] = mac ? [1280, 800] : [720, 1280];
export const chave = (fala) => crypto.createHash('sha1').update(fala).digest('hex').slice(0, 12);
const ONDE = { iphone: (v) => `iPhone · ${v === '18' ? 'iOS 18 e anteriores' : `iOS ${v}`}`, ipad: (v) => `iPad · ${v === '18' ? 'iPadOS 18 e anteriores' : `iPadOS ${v}`}`, mac: (v) => `Mac · macOS ${v}` };
const [ap, v] = id.split('-'); const onde = `${ONDE[ap](v)} · ${chrome ? 'Chrome' : 'Safari'}`;
const fotos = JSON.parse(fs.readFileSync(path.join(CENAS, 'cenas.json'), 'utf8')); let tem = fotos.map((c) => c.nome); if (chrome) tem = tem.filter((n) => n !== '2-menu');
const dur = (fala) => { const f = path.join(VOZ, `${chave(fala)}.wav`); if (!fs.existsSync(f)) { if (ver) return fala.length / 15.5; throw new Error(`falta a voz: ${fala}`); } const b = fs.readFileSync(f); const i = b.indexOf('data', 12); return b.readUInt32LE(i + 4) / b.readUInt32LE(28); };

const mime = { '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2' };
const srv = http.createServer((q, r) => { const u = decodeURIComponent(q.url.split('?')[0]); const f = u.startsWith('/cenas/') ? path.join(CENAS, u.slice(7)) : u.startsWith('/pub/') ? path.join(PUB, u.slice(5)) : path.join(AQUI, u); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mime[path.extname(f)] ?? 'application/octet-stream' }); r.end(fs.readFileSync(f)); });
await new Promise((r) => srv.listen(0, r)); const B = `http://localhost:${srv.address().port}`; const c = await abrirChrome();

/* Chrome do iPhone: a Apple não o traz no simulador. O 1.º passo é desenhado (barra do endereço em cima, com o Partilhar), sobre a fotografia do site. */
if (chrome) {
  const site = fotos.find((x) => x.nome === '1-site'); const [ew, eh] = site.ecra; const p = await c.pagina({ w: Math.round(ew), h: Math.round(eh) }); await p.s('Emulation.setDeviceMetricsOverride', { width: Math.round(ew), height: Math.round(eh), deviceScaleFactor: 3, mobile: false });
  await p.ir(`${B}/chrome.html?w=${ew}&h=${eh}`); await p.esperar('window.pronto', 15000); const f = await p.s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(CENAS, '1-chrome.png'), Buffer.from(f.result.data, 'base64')); const alvo = await p.ev('(()=>{const r=document.querySelector("#part").getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()'); fotos.push({ nome: '1-chrome', ecra: site.ecra, alvo }); await p.fechar();
}
/* App aberta: se a fotografia veio em branco, mostra-se a nossa app verdadeira nas medidas deste aparelho, com a barra das horas por cima. */
const aberta = fotos.find((x) => x.vazia);
if (aberta) {
  const [ew, eh] = aberta.ecra.map(Math.round); const cima = mac ? 0 : ew > 600 ? 24 : eh > 800 ? 59 : 20; const p = await c.pagina({ w: ew, h: eh, movel: !mac, calmo: true });
  await p.s('Emulation.setDeviceMetricsOverride', { width: ew, height: eh, deviceScaleFactor: mac ? 1 : 3, mobile: !mac }); if (!mac) await p.s('Emulation.setSafeAreaInsetsOverride', { insets: { top: cima, bottom: eh > 800 ? 34 : 0, topMax: cima, bottomMax: eh > 800 ? 34 : 0 } });
  await p.ir(`https://loja.lpsvendas.com.de/${app === 'kwanza' ? 'kwanza' : ''}`); if (await p.esperar(app === 'kwanza' ? `document.querySelector('.kk-head')&&[...document.images].filter(i=>i.complete&&i.naturalWidth).length>3` : `document.querySelector('.sp-hero,#root button')`, 40000) === null) throw new Error('a app não abriu para a última cena'); await new Promise((r) => setTimeout(r, 6000));
  // Na app instalada não há «Instalar» nem barra do navegador
  await p.ev(`(()=>{for(const b of document.querySelectorAll('button,a')){if(/^(Instalar|Baixar)/.test(b.getAttribute('aria-label')||b.textContent.trim()))b.style.display='none'}
    if(${cima}){const d=document.createElement('div'),cor=${app === 'kwanza'}?'#fff':'#0a0f1e';d.style.cssText='position:fixed;top:0;left:0;right:0;height:${cima}px;z-index:2147483647;display:flex;align-items:center;justify-content:space-between;padding:${ew > 600 ? '0 16px' : cima > 30 ? '8px 32px 0 48px' : '0 12px'};font:600 ${ew > 600 ? 13 : 17}px -apple-system,Inter,sans-serif;color:'+cor;
      d.innerHTML='<span>09:41</span><svg width="76" height="14" viewBox="0 0 76 14" fill="'+cor+'"><rect x="0" y="9" width="3" height="4" rx="1"/><rect x="5" y="6.500" width="3" height="6.500" rx="1"/><rect x="10" y="4" width="3" height="9" rx="1"/><rect x="15" y="1" width="3" height="12" rx="1"/><path d="M33 3.200c2.400 0 4.600.9 6.300 2.500l1.300-1.400A11 11 0 0 0 33 1.300a11 11 0 0 0-7.600 3l1.300 1.400A9 9 0 0 1 33 3.200m0 4.300c1.300 0 2.500.5 3.400 1.300l1.300-1.400A6.900 6.900 0 0 0 33 5.600c-1.800 0-3.400.7-4.700 1.800l1.300 1.400c.9-.8 2.100-1.300 3.400-1.300m0 3.200-2 2 2 1.300 2-1.300z"/><rect x="48.500" y="1.500" width="22" height="11" rx="3.500" fill="none" stroke="'+cor+'" opacity=".5"/><rect x="50" y="3" width="19" height="8" rx="2"/><rect x="72" y="5" width="1.500" height="4" rx=".7" opacity=".5"/></svg>';document.body.append(d)}})()`);
  const f = await p.s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(CENAS, `${aberta.nome}.png`), Buffer.from(f.result.data, 'base64')); await p.fechar();
}
let t = 0; const passos = roteiro(app, id, tem).map((r, i) => { const f = fotos.find((x) => x.nome === (chrome && r.cena === '1-site' ? '1-chrome' : r.cena)); const d = dur(r.fala); const ini = t; const voz = ini + (i ? 0.45 : 0.55); const toque = f?.alvo && !r.fim ? Math.max(voz + d * 0.9, ini + 2.9) : 0; const fim = Math.max(voz + d + (r.fim ? 1.6 : 0.55), toque ? toque + 0.75 : 0); t = fim;
  const pequeno = f?.alvo ? Math.min(f.alvo[2], 170) : 0; const zoom = !f?.alvo ? 1 : mac ? 1.7 : r.cena === '6-ecra' ? 1.35 : pequeno > 120 ? 1.18 : 1.6;
  return { ini, fim, voz, d, toque, txt: r.txt, fala: r.fala, fim_: !!r.fim, gesto: r.gesto, img: f ? `${B}/cenas/${f.nome}.png` : null, ecra: f?.ecra, alvo: r.fim || r.gesto ? undefined : f?.alvo, zoom }; });
const F = { w: W, h: H, larga: mac, mac, nome: A.nome, onde, icone: `${B}/pub/${A.icone}`, passos }; const total = t; console.log(app, id, `${total.toFixed(1)} s`, passos.map((p) => `${p.ini.toFixed(1)} ${p.txt}`).join(' | '));
const pg = await c.pagina({ w: W, h: H, calmo: false }); await pg.ir(`${B}/cena.html`); await pg.esperar('window.montar', 15000); await pg.ev(`(()=>{for(const f of ['loja-fonts','ndombaxi-fonts']){const l=document.createElement('link');l.rel='stylesheet';l.href='${B}/pub/fonts/'+f+'.css';document.head.append(l)}})()`); await new Promise((r) => setTimeout(r, 900)); await pg.ev(`montar(${JSON.stringify(F)}).then(()=>window.montada=1)`); if (await pg.esperar('window.montada', 30000) === null) throw new Error('a cena não montou');
const quadro = async (q) => { await pg.ev(`pintar(${q})`); const f = await pg.s('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true }); return Buffer.from(f.result.data, 'base64'); };
fs.mkdirSync(OUT, { recursive: true }); const nome = `${app}-${id}`;
if (ver === '--ver') { const ts = inst === 'auto' ? passos.flatMap((p) => p.toque ? [p.toque - 0.1] : [(p.ini + p.fim) / 2]) : inst.split(',').map(Number); let k = 0; for (const x of ts) fs.writeFileSync(path.join(OUT, `${nome}-${String(k++).padStart(2, '0')}.jpg`), await quadro(x)); }
else {
  const mudo = path.join(OUT, `${nome}.mudo.mp4`); const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-profile:v', 'main', '-level', '3.1', '-pix_fmt', 'yuv420p', '-preset', 'veryslow', '-tune', 'animation', '-crf', '28', '-g', String(FPS * 4), mudo], { stdio: ['pipe', 'inherit', 'inherit'] }); const acabou = new Promise((r) => ff.on('close', r));
  for (let i = 0; i < Math.round(total * FPS); i++) { const b = await quadro(i / FPS); if (!ff.stdin.write(b)) await new Promise((r) => ff.stdin.once('drain', r)); } ff.stdin.end(); if (await acabou) throw new Error('ffmpeg (imagem)');
  // Voz: cada fala no seu instante, com o volume igualado (norma de vídeo na internet, −16 LUFS)
  const ent = passos.flatMap((p) => ['-i', path.join(VOZ, `${chave(p.fala)}.wav`)]); const fil = passos.map((p, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=mono,adelay=${Math.round(p.voz * 1000)}[a${i}]`).join(';') + `;${passos.map((_, i) => `[a${i}]`).join('')}amix=inputs=${passos.length}:normalize=0,apad=whole_dur=${total.toFixed(2)},loudnorm=I=-16:TP=-1.5:LRA=9[s]`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...ent, '-i', mudo, '-filter_complex', fil, '-map', `${passos.length}:v`, '-map', '[s]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '64k', '-ar', '44100', '-t', total.toFixed(2), '-movflags', '+faststart', '-metadata', `title=Videoaula: instalar o ${A.nome} (${onde})`, path.join(OUT, `${nome}.mp4`)]); fs.unlinkSync(mudo);
  fs.writeFileSync(path.join(OUT, `${nome}.jpg`), await quadro(1.8)); fs.writeFileSync(path.join(OUT, `${nome}.json`), JSON.stringify({ seg: Math.round(total), bytes: fs.statSync(path.join(OUT, `${nome}.mp4`)).size, passos: passos.map((p, i) => ({ t: i ? Math.round(p.ini * 10) / 10 : 0, txt: p.txt })) }));
}
await c.fechar(); srv.close(); process.exit(0);
