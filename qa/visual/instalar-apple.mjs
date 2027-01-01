/**
 * INSTALAR O LPS VENDAS E O LPS CAIXA no iPhone, iPad e Mac: o botão só aparece onde deve, cada aparelho recebe os seus passos (e a sua
 * videoaula, quando existe), tudo cabe no ecrã, e a app já instalada entra direta no login. Não precisa da API.
 * Uso: node qa/visual/instalar-apple.mjs <site da gestão> <site da caixa>
 */
import fs from 'node:fs'; import { abrirChrome } from './chrome.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let mal = 0; const prova = (ok, t) => { console.log(`${ok ? 'PASS' : 'FALHOU'} ${t}`); if (!ok) mal++; };
const [, , WEB = 'http://localhost:5173', POS = 'http://localhost:5174'] = process.argv; const OUT = 'qa/out/visual/instalar'; fs.mkdirSync(OUT, { recursive: true });
// Ficheiros comuns às duas apps: têm de ser iguais
for (const f of ['Instalar.tsx', 'VideoAula.tsx', 'aparelho.ts', 'appleSplash.ts', 'nomesApple.ts', 'instalar.css']) { const l = (a) => fs.readFileSync(`apps/${a}/src/instalar/${f}`, 'utf8').replace(/\r\n/g, '\n'); prova(l('web') === l('pos'), `${f} igual na gestão e na caixa`); }
const listas = Object.fromEntries(['web', 'pos'].map((a) => [a, JSON.parse(fs.readFileSync(`apps/${a}/src/instalar/aulas.json`, 'utf8'))]));
const ios = (os, resto, ap = 'iPhone; CPU iPhone OS') => `Mozilla/5.0 (${ap} ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${resto}`, saf = (v) => `Version/${v} Mobile/15E148 Safari/604.1`;
const mac = (r) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ${r}`;
// nome, largura, altura, ecrã, identificação, toques, o que os passos têm de dizer, início da aula certa
const CASOS = [
  ['iPhone 5s iOS 12', 320, 460, [320, 568], ios('12_5_7', saf('12.1.2')), 5, /Na fila de baixo, deslize para o lado/, 'iphone-12-safari'],
  ['iPhone 6 iOS 12', 375, 553, [375, 667], ios('12_5_7', saf('12.1.2')), 5, /Na fila de baixo, deslize para o lado/, 'iphone-12-safari'],
  ['iPhone 7 iOS 15', 375, 553, [375, 667], ios('15_8', saf('15.6')), 5, /na barra de baixo/, 'iphone-15-safari'],
  ['iPhone 11 iOS 13', 414, 719, [414, 896], ios('13_7', saf('13.1.2')), 5, /na barra de baixo/, 'iphone-13-safari'],
  ['iPhone 12 iOS 14', 390, 664, [390, 844], ios('14_8', saf('14.1.2')), 5, /na barra de baixo/, 'iphone-14-safari'],
  ['iPhone 14 iOS 16', 390, 664, [390, 844], ios('16_6', saf('16.6')), 5, /na barra de baixo/, 'iphone-16-safari'],
  ['iPhone 15 iOS 17', 393, 659, [393, 852], ios('17_5', saf('17.5')), 5, /na barra de baixo/, 'iphone-17-safari'],
  ['iPhone 16 iOS 18', 393, 659, [393, 852], ios('18_5', saf('18.5')), 5, /na barra de baixo/, 'iphone-18-safari'],
  ['iPhone 17 iOS 26', 402, 714, [402, 874], ios('18_6', saf('26.2')), 5, /em baixo à direita/, 'iphone-26-safari'],
  ['iPhone 18 Pro Max iOS 27', 440, 796, [440, 956], ios('18_7', saf('27.1')), 5, /esquerda do endereço/, 'iphone-27-safari'],
  ['iPhone deitado iOS 27', 852, 340, [393, 852], ios('18_7', saf('27.1')), 5, /esquerda do endereço/, 'iphone-27-safari'],
  ['iPhone Chrome iOS 27', 393, 660, [393, 852], ios('27_0', 'CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1'), 5, /barra do endereço/, 'iphone-27-chrome'],
  ['iPad iOS 26', 820, 1100, [820, 1180], mac('Version/26.1 Safari/605.1.15'), 5, /em cima, à direita/, 'ipad-26-safari'],
  ['MacBook Safari 18', 1280, 720, [1280, 800], mac('Version/18.4 Safari/605.1.15'), 0, /Adicionar à Dock/, 'mac-'],
  ['MacBook Safari 26', 1440, 820, [1440, 900], mac('Version/26.0 Safari/605.1.15'), 0, /Adicionar à Dock/, 'mac-'],
];
const c = await abrirChrome();
const SEM = "delete window.onbeforeinstallprompt;addEventListener('beforeinstallprompt',(e)=>e.stopImmediatePropagation(),true);";
const nova = async (w, h, ecra, ua, toques, extra = '') => { const p = await c.pagina({ w, h, movel: toques > 0, inicio: `for(const [o,k,v] of [[navigator,'userAgent',${JSON.stringify(ua)}],[navigator,'maxTouchPoints',${toques}],[screen,'width',${ecra[0]}],[screen,'height',${ecra[1]}]])Object.defineProperty(o,k,{get:()=>v});${SEM}${extra}` }); await p.s('Network.setUserAgentOverride', { userAgent: ua, platform: /Mac OS X/.test(ua) ? 'MacIntel' : 'Win32', acceptLanguage: 'pt-PT' }); return p; };
const cabe = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.offsetParent!==null||getComputedStyle(e).position==='fixed').every(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1})`;
const caso = async ([nome, w, h, ecra, ua, toques, diz, aula], app) => {
  const site = app === 'web' ? WEB : POS, chave = app === 'web' ? 'vendas' : 'caixa', N = `${nome} · ${chave}`, q = `${chave}-${nome.replace(/ /g, '-')}`; const p = await nova(w, h, ecra, ua, toques);
  await p.ir(`${site}/?entrar=1`); if (await p.esperar(`document.querySelector('.kap-inst')`, 40_000) === null) { prova(false, `${N}: sem botão «Instalar» no ecrã de entrada`); await p.foto(`${OUT}/${q}-erro.jpg`); return p.fechar(); }
  await sleep(500); await p.foto(`${OUT}/${q}-1-entrada.jpg`); prova(await p.ev(`document.documentElement.scrollWidth<=innerWidth`), `${N}: a entrada não desliza para o lado`);
  await p.ev(`document.querySelector('.kap-inst').click()`); prova(await p.esperar(`document.querySelector('.kap-point-card')`, 4000) !== null, `${N}: o toque mostra os passos`); await sleep(300); await p.foto(`${OUT}/${q}-2-passos.jpg`);
  prova(diz.test(await p.ev(`document.querySelector('.kap-point-card')?.textContent??''`)), `${N}: passos deste aparelho`);
  prova(await p.ev(cabe('.kap-point-card,.kap-point-arrow,.kap-point-x')), `${N}: cartão, seta e botões cabem no ecrã`);
  prova(await p.ev(`(()=>{const a=document.querySelector('.kap-point-card').getBoundingClientRect(),b=document.querySelector('.kap-point-arrow').getBoundingClientRect();return a.bottom<=b.top+2||b.bottom<=a.top+2})()`), `${N}: a seta não tapa o cartão`);
  prova(await p.ev(`document.querySelector('link[rel=manifest]')?.getAttribute('href')==='/app.webmanifest'&&document.querySelector('meta[name=apple-mobile-web-app-title]')?.content===${JSON.stringify(app === 'web' ? 'LPS Vendas' : 'LPS Caixa')}`), `${N}: nome e ícone certos para a Apple`);
  const lista = listas[app], certa = Object.keys(lista).some((k) => k.startsWith(`${chave}-${aula}`));
  if (Object.keys(lista).length) {
    prova(await p.ev(`!!document.querySelector('.kap-point .kap-aula-b')`), `${N}: tem «Ver videoaula»`); await p.ev(`document.querySelector('.kap-point .kap-aula-b')?.click()`); await p.esperar(`document.querySelector('dialog.kap-aula[open] video')?.src`, 4000); await sleep(500); await p.foto(`${OUT}/${q}-3-aula.jpg`);
    const src = await p.ev(`document.querySelector('dialog.kap-aula[open] video')?.getAttribute('src')??''`); prova(src.startsWith(`/aulas/${chave}-${certa ? aula : aula.split('-')[0]}`), `${N}: a aula certa (${src})`);
    if (!/&r=/.test(src)) await p.ev(`document.querySelector('dialog.kap-aula[open] video').dispatchEvent(new Event('error'))`); prova(await p.esperar(`/&r=\\d+$/.test(document.querySelector('dialog.kap-aula[open] video').getAttribute('src'))`, 3000) !== null, `${N}: um vídeo que chega estragado pede-se outra vez`);
    prova(await p.ev(cabe('dialog.kap-aula[open],.kap-aula-v video,.kap-aula .kap-x')), `${N}: vê-se o vídeo inteiro`);
    await p.ev(`document.querySelector('dialog.kap-aula[open] .kap-x').click()`); prova(await p.esperar(`!document.querySelector('dialog.kap-aula[open]')&&document.querySelector('.kap-point-card')`, 3000) !== null, `${N}: fechar a aula volta aos passos`);
  } else prova(await p.ev(`!document.querySelector('.kap-aula-b')`), `${N}: sem aulas na lista, não há botão morto`);
  await p.ev(`document.querySelector('.kap-point-x').click()`); prova(await p.esperar(`!document.querySelector('.kap-point')`, 2000) !== null, `${N}: «Fechar» fecha`);
  if (p.erros.length) prova(false, `${N}: erros na página: ${p.erros.join(' | ')}`); await p.fechar();
};
const fila = CASOS.flatMap((x) => ['web', 'pos'].map((a) => [x, a])); await Promise.all([0, 1, 2].map(async () => { for (let k; (k = fila.shift());) await caso(...k); }));

for (const [app, site] of [['gestão', WEB], ['caixa', POS]]) {
  // Ligação «Instalar» da página de transferências
  let p = await nova(390, 664, [390, 844], ios('17_5', saf('17.5')), 5); await p.ir(`${site}/?instalar=1`); prova(await p.esperar(`document.querySelector('.kap-point-card')&&!location.search`, 40_000) !== null, `${app}: ?instalar=1 abre logo os passos`); await p.fechar();
  p = await nova(375, 600, [375, 812], ios('17_5', 'Mobile/15E148 Instagram 300.0'), 5); await p.ir(`${site}/?instalar=1`); prova(await p.esperar(`/Instagram/.test(document.querySelector('dialog.kap[open]')?.textContent??'')&&document.querySelector('dialog.kap[open] a[href^="x-safari-"]')`, 40_000) !== null, `${app}: dentro do Instagram manda para o Safari`); await p.foto(`${OUT}/${app}-instagram.jpg`); await p.fechar();
  p = await nova(390, 760, [390, 844], ios('17_5', saf('17.5')), 5, `Object.defineProperty(navigator,'standalone',{get:()=>true});`); await p.ir(`${site}/`); prova(await p.esperar(`document.querySelector('.va-card')`, 40_000) !== null && await p.ev(`!document.querySelector('.kap-inst')`), `${app}: aberta pelo ícone entra no login, sem «Instalar»`); await p.fechar();
  for (const [so, ua, t] of [['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 0], ['Android', 'Mozilla/5.0 (Linux; Android 14; SM-A156B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 5]]) {
    p = await nova(t ? 412 : 1280, t ? 780 : 720, [1280, 800], ua, t); await p.ir(`${site}/?entrar=1`); await p.esperar(`document.querySelector('.va-card')`, 40_000); await sleep(400); prova(await p.ev(`!!document.querySelector('.va-card')&&!document.querySelector('.kap-inst')&&!document.querySelector('link[rel=manifest]')`), `${app}: no ${so} nada muda`); await p.fechar();
    if (!t) { p = await nova(1280, 720, [1280, 800], ua, t); await p.ir(`${site}/?instalar=1`); prova(await p.esperar(`/iPhone, iPad ou Mac/.test(document.querySelector('dialog.kap[open]')?.textContent??'')`, 40_000) !== null, `${app}: no Windows a ligação explica onde abrir`); await p.foto(`${OUT}/${app}-windows.jpg`); await p.fechar(); }
  }
}
// A página inicial: no iPhone, iPad e Mac instala-se dali; os cartões dizem para que aparelho são
for (const [nome, w, h, ecra, ua, toques, diz] of CASOS.filter((x) => /5s|iPhone 15|iPhone 18|iPad|MacBook Safari 26/.test(x[0]))) {
  const p = await nova(w, h, ecra, ua, toques), N = `página inicial · ${nome}`; await p.ir(`${WEB}/`);
  if (await p.esperar(`document.querySelector('.lv-hero .kap-inst')`, 40_000) === null) { prova(false, `${N}: sem «Instalar» no topo`); await p.foto(`${OUT}/inicio-${nome.replace(/ /g, '-')}-erro.jpg`); await p.fechar(); continue; }
  await sleep(1500); await p.foto(`${OUT}/inicio-${nome.replace(/ /g, '-')}.jpg`);
  prova(await p.ev(`(()=>{const b=document.querySelector('.lv-hero .kap-inst'),r=b.getBoundingClientRect();b.scrollIntoView({block:'center',behavior:'instant'});const s=b.getBoundingClientRect();return document.documentElement.scrollWidth<=innerWidth&&r.left>=0&&r.right<=innerWidth&&b.contains(document.elementFromPoint(s.left+s.width/2,s.top+s.height/2))})()`), `${N}: o botão vê-se, cabe e nada o tapa`);
  prova(await p.ev(`(()=>{const t=[...document.querySelectorAll('#baixar .dl-card h4')].map(e=>e.textContent);return t.includes('iPhone, iPad e Mac · Painel de gestão')&&t.includes('iPhone, iPad e Mac · Caixa')})()`), `${N}: os cartões dizem iPhone, iPad e Mac`);
  await p.ev(`document.querySelectorAll('#baixar .dl-web')[0].scrollIntoView({block:'center',behavior:'instant'})`); await sleep(900); await p.foto(`${OUT}/inicio-${nome.replace(/ /g, '-')}-apps.jpg`);
  prova(await p.ev(`[...document.querySelectorAll('#baixar .dl-card')].every(k=>{const a=k.querySelector('.dl-ht').getBoundingClientRect(),b=k.querySelector('.dl-btn').getBoundingClientRect();return b.right<=innerWidth&&(a.right<=b.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1)})`), `${N}: nos cartões o texto e o botão não se tocam`);
  await p.ev(`document.querySelector('.lv-hero .kap-inst').click()`); prova(await p.esperar(`document.querySelector('.kap-point-card')`, 4000) !== null && diz.test(await p.ev(`document.querySelector('.kap-point-card').textContent`)), `${N}: o toque mostra os passos deste aparelho`); await p.fechar();
}
{ const p = await nova(1280, 720, [1280, 800], 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 0); await p.ir(`${WEB}/`); await p.esperar(`document.querySelector('.lv-hero')`, 40_000); await sleep(600); prova(await p.ev(`!!document.querySelector('.lv-hero')&&!document.querySelector('.lv-hero .kap-inst')`), 'página inicial · Windows: fica como estava'); await p.fechar(); }
await c.fechar(); console.log(mal ? `${mal} FALHARAM` : 'TUDO CERTO'); process.exit(mal ? 1 : 0);
