/**
 * O LPS KWANZA E A LOJA NO SAFARI DO iOS 11, 12 E 13 — motor verdadeiro (ver Dockerfile), conduzido por WebDriver.
 * Abre cada página como um iPhone, exige que apareça conteúdo sem erros, que «Instalar» mostre os passos e que
 * nada fique fora do ecrã. Guarda fotografias.
 * Uso: node qa/safari-antigo/provar.mjs <pasta do site> <rótulo> <versão do iOS, ex. 11_4> <versão do Safari, ex. 11.1>
 */
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import { provas, servidor } from '../atualizar-web.mjs';
const [, , PASTA, ROTULO, IOS, SAFARI] = process.argv; const PORTA = 5190, WD = 'http://127.0.0.1:4455', OUT = `qa/out/safari-${ROTULO}`; fs.mkdirSync(OUT, { recursive: true });
const UA = `Mozilla/5.0 (iPhone; CPU iPhone OS ${IOS} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${SAFARI} Mobile/15E148 Safari/604.1`;
/* O motor de Linux de 2018 pode rebentar com um tipo de ficheiro (não acontece no iPhone): SEM='woff2' corre sem ele e di-lo. */
const SEM = process.env.SEM ?? ''; if (SEM) console.log('INFO  sem ficheiros', SEM);
const espera = (ms) => new Promise((r) => setTimeout(r, ms)); let maus = 0;
const prova = (ok, t, x = '') => { if (!ok) maus++; console.log(`${ok ? 'PASS ' : 'FAIL '} ${t}${x ? ` — ${x}` : ''}`); };
/* O iPhone não tem PointerEvent antes do iOS 13, e diz sempre que é tátil. */
const INICIO = `<script>(function(){var N=navigator,d=function(k,v){try{Object.defineProperty(N,k,{configurable:true,get:function(){return v}})}catch(e){}};d('userAgent',${JSON.stringify(UA)});d('platform','iPhone');d('maxTouchPoints',5);d('language','pt-PT');${Number(IOS.split('_')[0]) < 13 ? 'try{delete window.PointerEvent}catch(e){}window.PointerEvent=undefined;' : ''}
window.__erros=[];addEventListener('error',function(e){var t=e.target;window.__erros.push(t&&t!==window&&(t.src||t.href)?'ficheiro '+(t.src||t.href):(e.message||'erro')+' @'+String(e.filename||'').split('/').pop()+':'+e.lineno+':'+e.colno)},true);
addEventListener('unhandledrejection',function(e){var r=e.reason;window.__erros.push('promessa '+String(r&&(r.stack||r.message)||r).slice(0,300))});var ce=console.error;console.error=function(){window.__erros.push('console '+[].slice.call(arguments).map(function(a){return String(a&&a.stack||a)}).join(' ').slice(0,400));ce.apply(console,arguments)}})()</script>`;
const TIPO = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
http.createServer((q, r) => { let p = decodeURIComponent(new URL(q.url, 'http://x').pathname), f = path.join(PASTA, p); if (SEM && new RegExp(`\\.(${SEM})$`).test(p)) { r.writeHead(404); return r.end(); } if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html'; if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PASTA, 'index.html');
  const t = TIPO[path.extname(f)] ?? 'application/octet-stream'; r.writeHead(200, { 'content-type': t }); if (t.startsWith('text/html')) r.end(fs.readFileSync(f, 'utf8').replace('<head>', '<head>' + INICIO)); else fs.createReadStream(f).pipe(r); }).listen(PORTA);
const wd = async (m, u, b) => { const r = await fetch(WD + u, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); const j = await r.json(); if (j.value?.error) { if (/closed|unknown error: $/.test(`${j.value.error}: ${j.value.message}`)) { console.log('MOTOR REBENTOU em', u); process.exit(9); } throw new Error(`${j.value.error}: ${j.value.message}`); } return j.value; };
for (let i = 0; ; i++) { try { await wd('GET', '/status'); break; } catch (e) { if (i > 60) throw e; await espera(500); } }
const MB = '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.0/MiniBrowser'; let ses;
for (const o of [{ binary: MB, args: ['--automation'] }, { binary: 'epiphany', args: ['--automation-mode'] }, { binary: '/usr/bin/epiphany', args: ['--automation-mode'] }]) { try { ses = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': o } } }); console.log('motor', o.binary, JSON.stringify(ses.capabilities?.browserVersion ?? ses.capabilities)); break; } catch (e) { console.log('sem', o.binary, String(e.message).slice(0, 160)); } }
if (!ses) { console.log('FAIL  o motor antigo não arrancou'); process.exit(1); }
const S = `/session/${ses.sessionId}`; const ev = (js) => wd('POST', `${S}/execute/sync`, { script: `return (${js})`, args: [] });
const ate = async (js, ms) => { const t = Date.now(); for (;;) { let v; try { v = await ev(js); } catch { v = null; } if (v) return Date.now() - t; if (Date.now() - t > ms) return null; await espera(250); } };
const foto = async (n) => { try { fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(await wd('GET', `${S}/screenshot`), 'base64')); } catch (e) { console.log('sem fotografia', n, String(e.message).slice(0, 80)); } };
const BOTAO = `[].slice.call(document.querySelectorAll('button')).filter(function(b){return /instalar/i.test((b.getAttribute('aria-label')||'')+b.textContent)&&b.offsetParent})[0]`;
const FORA = `(function(){var W=innerWidth,m=[];if(document.documentElement.scrollWidth>W+1)m.push('a página desloca '+document.documentElement.scrollWidth+'/'+W);var k=document.querySelector('.kap-point-card');if(k){var r=k.getBoundingClientRect();if(r.left<0||r.right>W+1||r.top<0||r.bottom>innerHeight+1)m.push('cartão fora do ecrã '+[r.left,r.top,r.right,r.bottom].map(Math.round));if(!r.width||r.height<120)m.push('cartão vazio')}return m.join('; ')})()`;
console.log('User-Agent real do motor:', await (async () => { await wd('POST', `${S}/url`, { url: 'about:blank' }); return ev('navigator.userAgent'); })());
for (const [u, nome] of [['/kwanza', 'kwanza'], ['/', 'loja']]) {
  await wd('POST', `${S}/window/rect`, { width: 390, height: 800 }).catch(() => undefined);
  await wd('POST', `${S}/url`, { url: `http://127.0.0.1:${PORTA}${u}` });
  const t = await ate(`!document.querySelector('[data-arranque]')&&document.querySelector('#root')&&document.querySelector('#root').innerText.trim().length>40`, 30_000); const partiu = await ev(`/Ocorreu um erro|Algo correu mal|erro inesperado/i.test(document.body.innerText)`);
  prova(t !== null && !partiu, `${nome}: abre com conteúdo no Safari ${SAFARI}`, partiu ? 'ecrã de erro' : t === null ? 'não abriu' : `${t} ms`); await espera(2500); await foto(`${nome}-1-inicio`);
  const erros = (await ev('window.__erros')) ?? []; const nossos = erros.filter((e) => !/fonts\.googleapis|127\.0\.0\.1:3901|Load failed|Failed to load|NetworkError|cancelled|Not allowed to request|Origin .* is not allowed|due to access control/i.test(e));
  prova(!nossos.length, `${nome}: sem erros de programa`, nossos.slice(0, 6).join(' || '));
  prova(!(await ev(FORA)), `${nome}: nada fora do ecrã`, await ev(FORA));
  console.log('INFO ', nome, 'folha dos antigos:', JSON.stringify(await ev(`({classe:document.documentElement.classList.contains('nav-antigo'),regras:(function(){try{return [].filter.call(document.styleSheets,function(s){return /antigo\\.css/.test(s.href||'')}).map(function(s){return s.cssRules.length})}catch(e){return String(e)}})()})`)));
  const COLADO = `(function(){var m=[];[].forEach.call(document.querySelectorAll('button,a,label'),function(b){if(!b.offsetParent||m.length>5)return;var c=getComputedStyle(b);if(c.display.indexOf('flex')<0||c.flexDirection.indexOf('column')===0)return;var i=b.firstElementChild;if(!i||!/^(svg|input|img)$/i.test(i.tagName))return;var n=i.nextSibling;while(n&&!(n.textContent||'').trim())n=n.nextSibling;if(!n)return;var r=document.createRange();r.selectNodeContents(n);var a=i.getBoundingClientRect(),t=r.getBoundingClientRect();if(t.width&&t.left-a.right<2&&t.top<a.bottom)m.push(b.textContent.trim().slice(0,24)+' '+Math.round(t.left-a.right)+'px')});return m.join('; ')})()`;
  prova(!(await ev(COLADO)), `${nome}: ícones afastados do texto`, await ev(COLADO));
  const tem = await ev(`!!(${BOTAO})`); prova(tem, `${nome}: o botão Instalar está à vista`);
  if (tem) { await ev(`(${BOTAO}).click()`); const g = await ate(`document.querySelector('.kap-point-card')&&document.querySelectorAll('.kap-point-card li').length===3`, 5000); prova(g !== null, `${nome}: Instalar mostra os 3 passos`); await foto(`${nome}-2-passos`); prova(!(await ev(FORA)), `${nome}: os passos cabem no ecrã`, await ev(FORA));
    if (await ev(`!!document.querySelector('.kap-aula-b')`)) { // a videoaula também tem de abrir e fechar nestes Safaris
      await ev(`document.querySelector('.kap-aula-b').click()`); prova((await ate(`document.querySelector('dialog.kap-aula[open]')&&document.querySelector('.kap-aula-v video').getAttribute('src')`, 4000)) !== null, `${nome}: «Ver videoaula» abre`); await espera(600); await foto(`${nome}-2-videoaula`);
      prova(await ev(`(function(){var r=document.querySelector('dialog.kap-aula').getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&r.width>200&&document.documentElement.scrollWidth<=innerWidth+1})()`), `${nome}: a videoaula cabe no ecrã`);
      await ev(`document.querySelector('dialog.kap-aula .kap-x').click()`); prova((await ate(`!document.querySelector('dialog.kap-aula[open]')`, 3000)) !== null, `${nome}: e fecha`); }
    await ev(`(document.querySelector('.kap-point-x')||document.body).click()`); }
  if (nome === 'kwanza') { for (const [n, h] of [['entrar', '#/entrar'], ['login', '#login']]) { await ev(`(location.hash=${JSON.stringify(h)},1)`); await espera(1200); await foto(`kwanza-3-${n}`); } }
}
// Publica-se uma versão nova com a app aberta: também nestes Safaris se atualiza sozinha.
for (const [u, nome, porta] of [['/kwanza', 'kwanza', 5176], ['/', 'loja', 5177]]) {
  const s = await servidor(path.resolve(PASTA), porta);
  try { await provas({ ir: (x) => wd('POST', `${S}/url`, { url: x }), ev: (js) => wd('POST', `${S}/execute/sync`, { script: `return eval(${JSON.stringify(js)})`, args: [] }) }, s, u, (ok, t) => prova(ok, `${nome}: ${t}`)); }
  catch (e) { prova(false, `${nome}: atualização`, String(e?.message ?? e).slice(0, 200)); } s.fechar();
}
await wd('DELETE', S).catch(() => undefined); console.log(maus ? `${maus} falha(s)` : 'TUDO CERTO'); process.exit(maus ? 1 : 0);
