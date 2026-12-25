/**
 * ENTRAR COM O PASS, no Chrome a sério, com uma câmara a fingir que mostra o cartão como as câmaras más o mostram: longe, desfocado, torto,
 * às escuras, só o código de barras ou só o QR. E o leitor USB: sem abrir nada, sem Enter no fim, num PC tátil, com o cursor no e-mail.
 * Uso: node qa/visual/pass.mjs <gestao|caixa>   (só contra a cópia de testes, neste computador; Node 22.18 ou mais)
 */
import fs from 'node:fs'; import { createRequire } from 'node:module'; import { ok, db, sleep } from '../lib.mjs'; import { abrirChrome } from './chrome.mjs';
import { code128Modules } from '../../apps/pos/src/pass/code128.ts'; import { passBarcodeValue } from '../../apps/pos/src/pass/passCode.ts';
const QR = createRequire(new URL('../../apps/pos/package.json', import.meta.url))('qrcode');
const AREA = process.argv[2] ?? 'caixa', POS = AREA === 'caixa'; const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')), ST = S.stores;
const SITE = POS ? process.env.QA_POS ?? 'http://localhost:5174' : process.env.QA_WEB ?? 'http://localhost:5173', SESSAO = POS ? 'nexus.pos.access' : 'ndombaxi.web.access';
let mal = 0, n = 0; const prova = (certo, t, ev = '') => { n++; if (!certo) mal++; console.log(`${certo ? 'PASS' : 'FALHOU'} pass ${AREA}: ${t}${ev !== '' ? ` — ${ev}` : ''}`); };
fs.mkdirSync('qa/out/visual', { recursive: true }); const foto = (p, nome) => p.foto(`qa/out/visual/pass-${AREA}-${nome}.jpg`); const mail = (x) => `${x}@grupo-kwanza.qa.test`;
const adm = await ok('POST', '/auth/login', { body: { email: mail('admin'), password: S.pass } }), A = adm.tokens?.accessToken ?? adm.accessToken; const bd = await db(S.A.schema); const quem = S.users[mail(POS ? 'caixa2' : 'gerente-sup1')];
await bd.query('UPDATE users SET store_ids = NULL, store_id = $1 WHERE email = $2', [POS ? ST.SUP2 : ST.SUP1, mail(POS ? 'caixa2' : 'gerente-sup1')]); await bd.query(`UPDATE cash_sessions SET status = 'CLOSED', closed_at = now() WHERE status = 'OPEN' AND opened_by = $1`, [quem.id]);
const code = (await ok('GET', `/passes/staff/${quem.id}`, { token: A })).code, digitos = passBarcodeValue(code), m = QR.create(code, { errorCorrectionLevel: 'M' }).modules;
const BARRAS = code128Modules(digitos, 10).map(Number).join(''), QRM = { n: m.size, d: [...m.data].map((x) => (x ? 1 : 0)).join('') };
/** Câmara a fingir: desenha o cartão numa imagem e entrega-a como vídeo. */
const camara = (cena, tatil) => `window.__cena=${JSON.stringify(cena)};${tatil ? `Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});` : ''}
const BAR=${JSON.stringify(BARRAS)},Q=${JSON.stringify(QRM)};const cart=document.createElement('canvas');cart.width=1080;cart.height=900;{const g=cart.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1080,900);const k=372/(Q.n);g.fillStyle='#0f172a';for(let i=0;i<Q.d.length;i++)if(Q.d[i]==='1')g.fillRect(354+(i%Q.n)*k,60+Math.floor(i/Q.n)*k,k+.4,k+.4);g.fillStyle='#000';const u=1000/BAR.length;for(let i=0;i<BAR.length;i++)if(BAR[i]==='1')g.fillRect(40+i*u,560,u+.3,150)}
const novaCam=async()=>{const c=document.createElement('canvas');c.width=1280;c.height=720;const g=c.getContext('2d');let t=0;const des=()=>{const s=window.__cena;t++;g.filter='none';g.fillStyle=s.fundo||'#8b8f96';g.fillRect(0,0,1280,720);if(!s.vazio){g.save();g.filter='blur('+(s.blur||0)+'px) brightness('+(s.luz||1)+')';g.translate(640+Math.sin(t/3)*3,360);g.rotate((s.rot||0)*Math.PI/180);const w=s.w||600,h=w*900/1080;const [sy,sh]=s.so==='barras'?[500,270]:s.so==='qr'?[0,500]:[0,900];g.drawImage(cart,0,sy,1080,sh,-w/2,-w*sh/1080/2,w,w*sh/1080);g.restore()}};des();const id=setInterval(des,80);const st=c.captureStream(12);window.__cams=(window.__cams||0)+1;const f=st.getVideoTracks()[0],stop=f.stop.bind(f);f.stop=()=>{clearInterval(id);window.__cams--;stop()};return st};
const md=navigator.mediaDevices||{};md.getUserMedia=novaCam;md.enumerateDevices=async()=>[{kind:'videoinput',deviceId:'qa',label:'QA'}];if(!navigator.mediaDevices)Object.defineProperty(navigator,'mediaDevices',{value:md});`;
const c = await abrirChrome();
const abrir = async (cena, { w = 1366, h = 768, tatil = false } = {}) => { const p = await c.pagina({ w, h, movel: w < 700, sessao: { 'lps.phoneLater': '1' }, local: { 'ndombaxi.web.hadSession': '1' }, inicio: camara(cena, tatil), browserContextId: await c.contexto() }); await p.ir(`${SITE}/`); if (await p.esperar(`document.querySelector('.pass-cta')`, 45_000) === null) { await foto(p, 'nao-abriu'); throw new Error('o ecrã de entrada não abriu'); } return p; };
const dentro = `sessionStorage.getItem(${JSON.stringify(SESSAO)})`; const janela = (p) => p.ev(`document.querySelector('.pass-cta').click()`);
const LARGO = `(()=>{const d=document.scrollingElement,f=[];if(d.scrollWidth>innerWidth+1)f.push('desliza para o lado');for(const e of document.querySelectorAll('.pass-dlg *')){const r=e.getBoundingClientRect();if(r.width&&(r.left<-1||r.right>innerWidth+1))f.push(e.className||e.tagName)}return f.join('; ')})()`;
const teclar = async (p, texto, { fim = null, passo = 4 } = {}) => { for (const ch of texto) { const cod = /\d/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`, vk = ch.toUpperCase().charCodeAt(0); await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: cod, text: ch, windowsVirtualKeyCode: vk }); await p.s('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: cod, windowsVirtualKeyCode: vk }); if (passo > 4) await sleep(passo); } if (fim) for (const type of ['keyDown', 'keyUp']) await p.s('Input.dispatchKeyEvent', { type, key: fim, code: fim, windowsVirtualKeyCode: fim === 'Enter' ? 13 : 9 }); };

async function camaras() {
  const CENAS = { 'cartão inteiro, bem': { w: 640 }, 'longe (cartão pequeno na imagem)': { w: 330, blur: 0.4 }, 'desfocado': { w: 760, blur: 2 }, 'torto': { w: 620, rot: 14, blur: 0.6 }, 'deitado': { w: 560, rot: 90 }, 'às escuras': { w: 700, luz: 0.22, fundo: '#0a0a0a' }, 'só o código de barras': { w: 700, so: 'barras', blur: 0.8 }, 'só o QR': { w: 900, so: 'qr', blur: 0.8 } };
  let k = 0;
  for (const [nome, cena] of Object.entries(CENAS)) {
    const p = await abrir(cena, k % 2 ? { w: 390, h: 844, tatil: true } : {}); await janela(p); const t = await p.esperar(dentro, 15_000); prova(t !== null, `câmara, ${nome}: entra`, t === null ? await p.ev(`document.querySelector('.pass-dlg')?.innerText.slice(0,200)`) : `${t} ms`);
    if (t === null) await foto(p, `falhou-${k}`); k++; await p.fechar();
  }
  // Sem pass à frente: vai aconselhando, e a janela cabe em todos os ecrãs. Ao fechar, a câmara desliga-se.
  const p = await abrir({ vazio: true }, { w: 390, h: 844, tatil: true }); await janela(p); prova(await p.esperar(`document.querySelector('.pass-tip')?.textContent.length>10`, 12_000) !== null, 'sem leitura há alguns segundos: dá um conselho', await p.ev(`document.querySelector('.pass-tip')?.textContent`)); await foto(p, 'conselho-390');
  for (const [w, h] of [[320, 640], [390, 844], [820, 1180], [1366, 768]]) { await p.tamanho(w, h, w < 700); await sleep(300); const x = await p.ev(LARGO); prova(x === '', `a janela do pass cabe em ${w} px`, x); if (w === 320 || w === 1366) await foto(p, `janela-${w}`); }
  await p.ev(`window.__cena={vazio:true,fundo:'#050505'}`); prova(await p.esperar(`/escuro/.test(document.querySelector('.pass-tip')?.textContent||'')`, 12_000) !== null, 'às escuras: pede mais luz');
  await p.ev(`document.querySelector('.pass-dlg-x').click()`); await sleep(500); prova(await p.ev('window.__cams') === 0, 'ao fechar, a câmara desliga-se');
  prova(p.erros.length === 0, 'sem erros de JavaScript', p.erros.slice(0, 3).join(' | ')); await p.fechar();
}
async function leitores() {
  // Cartão passado no leitor com o cursor no e-mail, sem abrir a janela e sem Enter no fim.
  let p = await abrir({ vazio: true }); const EMAIL = `[...document.querySelectorAll('.va-card input')].find(i=>i.type==='text'||i.type==='email')`; await p.ev(`(()=>{const i=${EMAIL};i.focus()})()`); await sleep(200); await teclar(p, 'abc'); await sleep(600); await teclar(p, digitos); prova(await p.esperar(dentro, 9000) !== null, 'leitor USB com o cursor no e-mail, sem Enter: entra logo'); await p.fechar();
  // PC tátil com a janela aberta (o cursor não está em campo nenhum) e leitor que acaba em Tab.
  p = await abrir({ vazio: true }, { tatil: true }); await janela(p); await sleep(700); await p.ev(`document.activeElement?.blur?.()`); await teclar(p, digitos, { fim: 'Tab' }); prova(await p.esperar(dentro, 9000) !== null, 'PC tátil com a janela aberta, leitor que acaba em Tab: entra'); await p.fechar();
  // QR lido por um leitor 2D, devagar, com Enter.
  p = await abrir({ vazio: true }); await janela(p); await sleep(500); await teclar(p, code.toLowerCase(), { fim: 'Enter', passo: 60 }); prova(await p.esperar(dentro, 9000) !== null, 'leitor de QR, devagar e em minúsculas: entra'); await p.fechar();
  // Um artigo não é um pass; e um pass que não existe explica-se.
  p = await abrir({ vazio: true }); await p.ev(`${EMAIL}.focus()`); await teclar(p, '6971021480024'); await sleep(700); prova(!(await p.ev(dentro)) && (await p.ev(`${EMAIL}.value`)).endsWith('6971021480024'), 'o código de um artigo não é tomado por um pass'); await janela(p); await sleep(400); await teclar(p, `77${'1234567890'.repeat(3).slice(0, 26)}`, { fim: 'Enter' }); prova(await p.esperar(`document.querySelector('.pass-err')`, 9000) !== null && !(await p.ev(dentro)), 'pass que não existe: explica e continua a ler', await p.ev(`document.querySelector('.pass-err')?.textContent`)); await foto(p, 'recusado'); await p.fechar();
}
/** Fotografia do pass e, com duas lojas, a escolha ao entrar. */
async function fotografiaELojas() {
  let p = await abrir({ w: 700, blur: 1, rot: 5 }); const png = await p.ev(`(async()=>{const s=await navigator.mediaDevices.getUserMedia();const v=document.createElement('video');v.muted=true;v.srcObject=s;await v.play();await new Promise(r=>setTimeout(r,400));const c=document.createElement('canvas');c.width=1280;c.height=720;c.getContext('2d').drawImage(v,0,0);s.getTracks().forEach(t=>t.stop());window.__cena={vazio:true};return c.toDataURL('image/jpeg',.8)})()`);
  const fich = `${process.cwd()}/qa/out/pass-foto.jpg`; fs.writeFileSync(fich, Buffer.from(String(png).split(',')[1], 'base64')); await janela(p); await sleep(500); const { result: { root } } = await p.s('DOM.getDocument', { depth: 1 }); const { result: { nodeId } } = await p.s('DOM.querySelector', { nodeId: root.nodeId, selector: '.pass-photo input' }); await p.s('DOM.setFileInputFiles', { nodeId, files: [fich] }); prova(await p.esperar(dentro, 25_000) !== null, 'lê o pass de uma fotografia'); await p.fechar();
  await bd.query('UPDATE users SET store_ids = ARRAY[$1,$2]::uuid[] WHERE id = $3', [ST.SUP1, ST.SUP2, quem.id]); p = await abrir({ w: 640 }, { w: 390, h: 844, tatil: true }); await janela(p); prova(await p.esperar(`document.querySelectorAll('.store-pick button').length===2`, 45_000) !== null, 'quem trabalha em duas lojas entra com o pass e escolhe a loja'); await sleep(400); await foto(p, 'escolher-loja');
  const loja = `JSON.parse(atob(${dentro}.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).storeId`; const antes = await p.ev(loja); await p.ev(`[...document.querySelectorAll('.store-pick button')].find(b=>!/Última vez/.test(b.textContent)).click()`); await sleep(1500);
  prova(await p.esperar(`${dentro}&&${loja}!==${JSON.stringify(antes)}&&!document.querySelector('.store-pick')&&document.body.innerText.length>100`, 30_000) !== null, 'fica na loja escolhida e não volta a perguntar'); await sleep(1500); await foto(p, 'depois-de-escolher'); prova(p.erros.length === 0, 'sem erros de JavaScript na escolha', p.erros.slice(0, 3).join(' | ')); await p.fechar();
  await bd.query('UPDATE users SET store_ids = NULL, store_id = $1 WHERE id = $2', [POS ? ST.SUP2 : ST.SUP1, quem.id]);
}
/** O cartão que se imprime (só o painel o mostra): fotografa-se e lê-se. */
async function cartao() {
  const p = await c.pagina({ w: 1366, h: 900, sessao: { 'ndombaxi.web.access': A, 'ndombaxi.web.refresh': adm.tokens?.refreshToken ?? adm.refreshToken, 'ndombaxi.web.company': adm.companyCode ?? S.A.code }, browserContextId: await c.contexto() }); await p.ir(`${SITE}/`); await p.esperar(`document.querySelector('aside,nav')&&document.body.innerText.length>200`, 45_000);
  for (let i = 0; i < 8 && !(await p.ev(`!!document.querySelector('.emp-pass-btn')`)); i++) { await p.ev(`window.dispatchEvent(new CustomEvent('nx:go',{detail:'employees'}))`); await sleep(2000); } await p.ev(`document.querySelector('.emp-pass-btn').click()`); prova(await p.esperar(`document.querySelector('.pass-card-qr img')`, 15_000) !== null, 'o cartão do pass abre'); await sleep(500); await p.ev(`document.querySelector('.pass-card').scrollIntoView({block:'center'})`); await foto(p, 'cartao');
  prova(await p.ev(`(()=>{const c=document.querySelector('.pass-card').getBoundingClientRect(),k=['.pass-card-photo','.pass-card-name','.pass-card-role','.pass-card-store','.pass-card-qr','.pass-card-bar','.pass-card-code'].map(s=>document.querySelector(s)?.getBoundingClientRect()).filter(Boolean);return k.every((r,i)=>r.bottom<=c.bottom+1&&(!i||r.top>=k[i-1].bottom-1))})()`), 'nada se sobrepõe no cartão'); await p.fechar();
}
// Percursos independentes: ao mesmo tempo, menos os que mexem nas lojas da pessoa.
const correr = async (f) => { try { await f(); } catch (e) { prova(false, f.name, String(e?.message ?? e)); } };
await Promise.all([camaras, leitores, ...(POS ? [] : [cartao])].map(correr)); await correr(fotografiaELojas);
await c.fechar(); await bd.end(); fs.appendFileSync(`qa/out/visual/${AREA}.md`, `\n**Entrar com o pass:** ${n - mal}/${n} provas\n`); console.log(`${n - mal}/${n}`); process.exit(mal ? 1 : 0);
