/**
 * VIDEOAULA DA INSTALAÇÃO: cada aparelho recebe a aula feita para ele (aparelho, versão e navegador), a janela cabe no
 * ecrã sem nada tapado nem cortado, os passos saltam para o sítio certo, e «Ecrã inteiro», «Baixar vídeo» e «Fechar» funcionam.
 * Uso: node qa/visual/videoaula.mjs [site] [iPhone|iPad,Mac,Windows]
 */
import fs from 'node:fs'; import { abrirChrome } from './chrome.mjs'; import { sleep } from '../lib.mjs';
const SITE = (process.argv[2] ?? 'http://localhost:4173').replace(/\/$/, ''); let mal = 0; const prova = (ok, t) => { console.log(`${ok ? 'PASS' : 'FALHOU'} ${t}`); if (!ok) mal++; };
const LISTA = JSON.parse(fs.readFileSync('apps/store/src/install/aulas.json', 'utf8')); fs.mkdirSync('qa/out', { recursive: true });
const ios = (os, v, resto = `Version/${v} Mobile/15E148 Safari/604.1`, ap = 'iPhone; CPU iPhone OS') => `Mozilla/5.0 (${ap} ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${resto}`;
const mac = (v) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Safari/605.1.15`;
// nome, tamanho, identificação, toques, aula esperada (null = não deve aparecer o botão)
const CASOS = [
  ['iPhone iOS 27', 393, 700, ios('18_7', '27.1'), 5, 'iphone-27-safari'], ['iPhone iOS 26', 375, 640, ios('18_6', '26.2'), 5, 'iphone-26-safari'], ['iPhone SE iOS 15', 320, 500, ios('15_8', '15.6'), 5, 'iphone-15-safari'], ['iPhone 6 iOS 12', 375, 550, ios('12_5', '12.1.2'), 5, 'iphone-12-safari'], ['iPhone iOS 17', 390, 660, ios('17_5', '17.5'), 5, 'iphone-17-safari'],
  ['iPhone Edge', 390, 640, ios('17_5', '17.0 EdgiOS/143.0'), 5, 'iphone-17-safari'], ['iPhone Chrome iOS 15', 375, 560, ios('15_8', '', 'CriOS/110.0.5481.114 Mobile/15E148 Safari/604.1'), 5, 'iphone-15-safari'],
  ['iPhone Chrome', 393, 660, ios('27_0', '', 'CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1'), 5, 'iphone-27-chrome'], ['iPad iOS 26', 820, 1100, mac('26.1'), 5, 'ipad-26-safari'], ['iPhone deitado', 852, 340, ios('18_7', '27.1'), 5, 'iphone-27-safari'],
  ['Mac Safari 17', 1280, 720, mac('17.4'), 0, 'mac-15-safari'], ['Mac Safari 26', 1440, 820, mac('26.0'), 0, 'mac-26-safari'],
  ['Windows', 1280, 720, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 0, null],
];
// O Safari e os navegadores do iPhone nunca oferecem o «Instalar» do Chrome; o Chrome desta prova sim, e escondia o botão da aula.
const SEM_JANELA = "delete window.onbeforeinstallprompt;addEventListener('beforeinstallprompt',(e)=>e.stopImmediatePropagation(),true);";
const SO = process.argv[3]; // ex.: iPhone | iPad,Mac,Windows — para correr por partes ao mesmo tempo
const c = await abrirChrome();
const caso = async ([nome, w, h, ua, toques, espera], app) => {
  const p = await c.pagina({ w, h, movel: toques > 0, inicio: `Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(ua)}});Object.defineProperty(navigator,'maxTouchPoints',{get:()=>${toques}});${/Mac OS X/.test(ua) ? SEM_JANELA : ''}` });
  await p.s('Network.setUserAgentOverride', { userAgent: ua, platform: /Mac/.test(ua) ? 'MacIntel' : 'Win32', acceptLanguage: 'pt-PT' }); const N = `${nome} · ${app}`; const q = `${nome.replace(/ /g, '-')}-${app}`;
  // A aula exata ou a da versão mais próxima com os botões nos mesmos sítios (no iPhone, até ao iOS 18 são todos iguais); sem nenhuma, não há botão.
  const [ap, ver, nav] = (espera ?? '').split('-'), fam = (x) => (ap === 'mac' ? 0 : x < 26 ? 18 : ap === 'ipad' || x < 27 ? 26 : 27), todas = Object.keys(LISTA).map((k) => k.split('-')).filter((k) => k[0] === app && k[1] === ap && k[3] === nav).map((k) => Number(k[2])), perto = (l) => l.sort((x, y) => Math.abs(x - ver) - Math.abs(y - ver) || y - x)[0];
  const qual = perto(todas.filter((x) => fam(x) === fam(Number(ver)))) ?? (ap === 'iphone' ? undefined : perto(todas)), id = `${app}-${ap}-${qual}-${nav}`; const ha = !!(espera && LISTA[id]);
  await p.ir(`${SITE}/${app === 'kwanza' ? 'kwanza' : ''}?instalar=1`);
  const veio = await p.esperar(`document.querySelector('.kap-point,dialog.kap[open]')`, 25_000); await sleep(500);
  if (!ha) { prova(!(await p.ev(`!!document.querySelector('.kap-aula-b')`)), `${N}: sem videoaula, como deve ser`); return p.fechar(); }
  if (veio === null || !(await p.esperar(`document.querySelector('.kap-aula-b')`, 3000) !== null)) { prova(false, `${N}: não apareceu o botão «Ver videoaula»`); await p.foto(`qa/out/aula-${q}-erro.jpg`); return p.fechar(); }
  await p.foto(`qa/out/aula-${q}-passos.jpg`);
  const cabe = (sel, dentro) => `(()=>{const L=innerWidth,A=innerHeight;return [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.offsetParent!==null).every(e=>{const r=e.getBoundingClientRect();return r.left>=-1&&r.right<=L+1&&r.width>0${dentro ? '&&r.top>=-1&&r.bottom<=A+1' : ''}&&e.scrollWidth<=e.clientWidth+1})})()`;
  prova(await p.ev(cabe('.kap-point-card,.kap-point-card button', true)), `${N}: os passos e o botão cabem inteiros no ecrã`);
  await p.ev(`document.querySelector('.kap-aula-b').click()`); prova(await p.esperar(`document.querySelector('dialog.kap-aula[open] video')?.src`, 3000) !== null, `${N}: a videoaula abre ao toque`);
  const src = await p.ev(`document.querySelector('dialog.kap-aula video').getAttribute('src')`); prova(src?.split('?')[0] === `/aulas/${id}.mp4`, `${N}: recebe a aula certa (${src})`);
  if (ap === 'iphone' && qual !== Number(ver)) prova(/Gravada no iOS|Abrir no Safari/.test(await p.ev(`document.querySelector('.kap-aula-n')?.textContent??''`)), `${N}: diz de que versão é a aula`);
  const real = LISTA[id] && fs.existsSync(`apps/store/public/aulas/${id}.mp4`);
  if (real) { prova(await p.esperar(`(()=>{const v=document.querySelector('dialog.kap-aula video');return v.readyState>=2&&v.duration>15&&!v.error})()`, 20_000) !== null, `${N}: o vídeo carrega e toca`); const d = await p.ev(`document.querySelector('dialog.kap-aula video').duration`); prova(Math.abs(d - LISTA[id].seg) < 2, `${N}: dura o que está escrito (${Math.round(d)} s)`); }
  await sleep(350); await p.foto(`qa/out/aula-${q}.jpg`);
  prova(await p.ev(cabe('dialog.kap-aula[open],.kap-aula-in,.kap-aula-h,.kap-aula-h h1,.kap-aula-h p,.kap-aula-v video,.kap-aula-l button,.kap-aula-a .kap-btn', false)) && await p.ev(`document.documentElement.scrollWidth<=innerWidth`), `${N}: nada sai para os lados`);
  prova(await p.ev(`(()=>{const e=[...document.querySelectorAll('dialog.kap-aula[open] .kap-x,dialog.kap-aula[open] video,dialog.kap-aula[open] ol button,dialog.kap-aula[open] .kap-aula-a .kap-btn')].map(x=>x.getBoundingClientRect());return e.every((a,i)=>e.every((b,j)=>i>=j||a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1))})()`), `${N}: nada se sobrepõe`);
  prova(await p.ev(`(()=>{const v=document.querySelector('.kap-aula-v video').getBoundingClientRect();return v.top>=0&&v.bottom<=innerHeight+1})()`), `${N}: vê-se o vídeo inteiro sem deslizar`);
  prova(await p.ev(`[...document.querySelectorAll('dialog.kap-aula[open] button,dialog.kap-aula[open] a')].every(e=>e.getBoundingClientRect().height>=36)`), `${N}: botões com tamanho para o dedo`);
  if (real) { const t = LISTA[id].passos[2].t; await p.ev(`document.querySelectorAll('.kap-aula-l ol button')[2].click()`); prova(await p.esperar(`document.querySelector('.kap-aula-v video').currentTime>=${t}`, 5000) !== null && await p.esperar(`document.querySelectorAll('.kap-aula-l ol button')[2].classList.contains('on')`, 3000) !== null, `${N}: tocar num passo leva a esse passo`); }
  prova(await p.ev(`(()=>{const a=document.querySelector('.kap-aula-a a');return a.hasAttribute('download')&&/\\.mp4$/.test(a.download)&&new URL(a.href).origin===location.origin})()`), `${N}: «Baixar vídeo» guarda o ficheiro`);
  await p.ev(`document.querySelector('dialog.kap-aula .kap-x').click()`); prova(await p.esperar(`!document.querySelector('dialog.kap-aula[open]')&&document.querySelector('.kap-aula-v video').paused`, 3000) !== null, `${N}: fechar para o vídeo`);
  prova(await p.ev(`!!document.querySelector('.kap-point,dialog.kap[open]')`), `${N}: e os passos continuam à vista`);
  if (p.erros.length) prova(false, `${N}: erros na página: ${p.erros.join(' | ')}`); await p.fechar();
};
const fila = CASOS.filter((x) => !SO || SO.split(',').some((q) => x[0].startsWith(q))).flatMap((x) => (['iPhone iOS 27', 'Mac Safari 26', 'iPhone SE iOS 15'].includes(x[0]) ? ['kwanza', 'loja'] : ['kwanza']).map((a) => [x, a])); await Promise.all([0, 1, 2].map(async () => { for (let k; (k = fila.shift());) await caso(...k); }));
await c.fechar(); console.log(mal ? `${mal} FALHARAM` : 'TUDO CERTO'); process.exit(mal ? 1 : 0);
