/**
 * BLOQUEIO POR INATIVIDADE, no Chrome a sério: painel, Super Admin e caixa. Prova que bloqueia aos 5 minutos quando ninguém mexe
 * (mesmo com a página a mudar sozinha debaixo do rato), que não bloqueia quem está a trabalhar, que não se foge dele (F5, Esc,
 * janelas por cima, acordar o computador) e que se volta ao trabalho com a palavra-passe ou o PIN.
 * Uso: node qa/visual/bloqueio.mjs <gestao|superadmin|caixa>   (só contra a cópia de testes, neste computador)
 */
import fs from 'node:fs'; import { call, ok, sleep } from '../lib.mjs'; import { abrirChrome } from './chrome.mjs';
const AREA = process.argv[2] ?? 'gestao'; const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const WEB = process.env.QA_WEB ?? 'http://localhost:5173', POS = process.env.QA_POS ?? 'http://localhost:5174'; const PARADO = 6000;
let mal = 0, n = 0; const prova = (certo, t, ev = '') => { n++; if (!certo) mal++; console.log(`${certo ? 'PASS' : 'FALHOU'} ${AREA}: ${t}${ev ? ` — ${ev}` : ''}`); }; fs.mkdirSync('qa/out/visual', { recursive: true });
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken });
const caixa = AREA === 'caixa'; let quem;
if (AREA === 'superadmin') { const t = par(await ok('POST', '/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } })); quem = [{ nome: 'Super Admin', url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r }, chave: process.env.QA_SUPER_PASS }]; }
else {
  const dono = await ok('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: S.pass } }); const cod = dono.companyCode ?? S.A.code, t = par(dono);
  if (!caixa) quem = [{ nome: 'gestor', url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r, 'ndombaxi.web.company': cod }, chave: S.pass }];
  else {
    const op = await ok('POST', '/auth/login', { body: { email: 'gerente-sup1@grupo-kwanza.qa.test', password: S.pass } }), o = par(op);
    if (!(await call('GET', '/cashbox/session/current', { token: o.a })).body?.id) await ok('POST', '/cashbox/session/open', { token: o.a, body: { openingFloat: 10000 } });
    const pin = String(100000 + ([...'gerente-sup1'].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 899999, 7))).slice(0, 6);
    const base = { url: `${POS}/`, local: { 'nexus.pos.company': cod } };
    quem = [{ ...base, nome: 'operador com PIN', sessao: { 'nexus.pos.access': o.a, 'nexus.pos.refresh': o.r, 'lps.phoneLater': '1' }, chave: pin }, { ...base, nome: 'dono sem PIN', sessao: { 'nexus.pos.access': t.a, 'nexus.pos.refresh': t.r, 'lps.phoneLater': '1' }, chave: S.pass, semPin: true }];
  }
}
const c = await abrirChrome();
const PRONTO = caixa ? `document.querySelector('.topbar,.acct2-btn,[aria-label="Menu da caixa"]')` : `document.querySelector('aside,nav')&&document.body.innerText.length>200`;
const FECHADO = `document.querySelector('.lock-screen')`;
/** Em 25 pontos do ecrã, o que está à frente é o ecrã de bloqueio? */
const COBRE = `(()=>{const m=[];for(let i=1;i<=5;i++)for(let j=1;j<=5;j++){const e=document.elementFromPoint(innerWidth*i/6,innerHeight*j/6);if(!e||!e.closest('.lock-screen'))m.push((e&&(e.className||e.tagName))+'@'+i+','+j)}return m.join(' ')})()`;
async function entrar(q, extra = {}) {
  const p = await c.pagina({ w: 1366, h: 768, sessao: { ...q.sessao, ...extra }, local: q.local ?? {}, browserContextId: await c.contexto(),
    inicio: `try{if(sessionStorage.getItem('qa.ja')){}else sessionStorage.setItem('qa.ja','1')}catch(e){};window.__salto=0;const __n=Date.now.bind(Date);Date.now=()=>__n()+(window.__salto||0);` });
  p.rato = (x, y) => p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); p.tecla = async (key, code = key, k = 0) => { for (const type of ['keyDown', 'keyUp']) await p.s('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: k }); };
  p.escreve = async (t) => { await p.ev(`(()=>{const i=document.querySelector('.lock-pin');i.focus();i.select()})()`); await p.s('Input.insertText', { text: t }); await p.tecla('Enter', 'Enter', 13); await p.ev(`document.querySelector('.lock-form').requestSubmit()`); };
  await p.ir(q.url); if (await p.esperar(PRONTO, 45_000) === null) { await p.foto(`qa/out/visual/bloqueio-${AREA}-nao-abriu.jpg`); throw new Error('a app não abriu'); } return p;
}
async function percurso(q) {
  const p = await entrar(q, { 'lps.qa.parado': String(PARADO) }); const T = (t) => `${q.nome}: ${t}`;
  await p.rato(300, 300); for (let i = 0; i < 9; i++) { await p.rato(300 + i * 25, 320 + i * 9); await sleep(1000); }
  prova(!(await p.ev(`!!${FECHADO}`)), T('quem mexe no rato não é bloqueado'));
  // Rato parado; a página muda e desliza sozinha por baixo dele. Há uma janela do sistema aberta.
  await p.ev(`(()=>{const d=document.createElement('dialog');d.id='qa-janela';d.innerHTML='<button>dados da empresa</button>';document.body.append(d);d.showModal();
    window.__i=setInterval(()=>{const e=document.createElement('div');e.style.cssText='position:fixed;left:200px;top:200px;width:600px;height:400px;z-index:1';e.dataset.qa=1;document.body.append(e);setTimeout(()=>e.remove(),150);window.dispatchEvent(new Event('scroll'));document.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,screenX:Math.random()*900,screenY:5}))},300)})()`);
  const demorou = await p.esperar(FECHADO, PARADO + 4000, 100); prova(demorou !== null, T('ninguém mexe → bloqueia, mesmo com a página a mudar sozinha'), demorou === null ? 'nunca bloqueou' : `${demorou} ms`);
  if (demorou === null) { await p.foto(`qa/out/visual/bloqueio-${AREA}-aberto.jpg`); return; }
  await sleep(600); let t = await p.ev(COBRE); prova(t === '', T('tapa tudo, também a janela que estava aberta'), t);
  await p.ev(`(()=>{const d=document.createElement('dialog');d.id='qa-depois';d.innerHTML='<button>chegou depois</button>';document.body.append(d);d.showModal()})()`); await sleep(400); t = await p.ev(COBRE); prova(t === '', T('uma janela que abre depois também fica por trás'), t);
  for (let i = 0; i < 3; i++) { await p.tecla('Escape', 'Escape', 27); await sleep(150); } prova(await p.ev(`!!document.querySelector('.lock-screen[open]')`) && (await p.ev(COBRE)) === '', T('Esc não desbloqueia'));
  await p.ev(`clearInterval(window.__i)`); await p.s('Page.reload', {}); await sleep(1500); await p.esperar(PRONTO, 45_000); await sleep(800); prova(await p.ev(`!!${FECHADO}`), T('recarregar a página (F5) não desbloqueia'));
  if (!(await p.ev(`!!${FECHADO}`))) return;
  const cor = await p.ev(`getComputedStyle(document.querySelector('.lock-screen')).backgroundColor`); prova(cor === 'rgb(11, 20, 51)', T('é azul-escuro com qualquer tema (nunca preto)'), cor);
  await p.tamanho(1366, 768); await sleep(250); prova(await p.ev(`document.querySelector('.lock-card').getBoundingClientRect().left>=innerWidth/2&&document.querySelector('.lock-clock').getBoundingClientRect().right<=innerWidth/2+1`), T('no computador o perfil fica do lado direito e o relógio à esquerda'));
  for (const [w, h] of [[320, 480], [360, 640], [390, 844], [844, 390], [1024, 768], [1280, 617], [1366, 768], [1920, 1080]]) {
    await p.tamanho(w, h); await sleep(250);
    const m = await p.ev(`(()=>{const l=document.querySelector('.lock-screen'),f=[];if(l.scrollHeight>l.clientHeight+1||l.scrollWidth>l.clientWidth+1)f.push('desliza '+l.scrollWidth+'×'+l.scrollHeight);for(const b of l.querySelectorAll('button,input')){const r=b.getBoundingClientRect();if(r.width&&(r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1))f.push((b.className||b.tagName)+' fora')}return f.join('; ')})()`);
    prova(m === '', T(`cabe em ${w}×${h} sem deslizar`), m);
  }
  prova(await p.ev(`document.scrollingElement.scrollHeight<=innerHeight||getComputedStyle(document.documentElement).overflowY==='hidden'`), T('a página por trás também não desliza'));
  for (const [w, h] of [[360, 640], [844, 390]]) { await p.tamanho(w, h); await sleep(250); await p.foto(`qa/out/visual/bloqueio-${AREA}${q.semPin ? '-sem-pin' : ''}-${w}.jpg`); }
  await p.tamanho(1366, 768); await p.foto(`qa/out/visual/bloqueio-${AREA}${q.semPin ? '-sem-pin' : ''}.jpg`);
  if (q.semPin) { await p.escreve('482913'); const v = await p.esperar(`/não tem PIN/.test(document.querySelector('.lock-err')?.textContent||'')`, 12_000); prova(v !== null, T('é avisado de que não tem PIN e pode usar a palavra-passe'), await p.ev(`document.querySelector('.lock-err')?.textContent||''`)); }
  await p.escreve(caixa && !q.semPin ? '000111' : 'errada-de-proposito'); await p.esperar(`document.querySelector('.lock-err')&&!document.querySelector('.lock-spin')`, 12_000); prova(await p.ev(`!!${FECHADO}`), T('com a chave errada continua bloqueado'), await p.ev(`document.querySelector('.lock-err')?.textContent||''`));
  await p.escreve(q.chave); const abriu = await p.esperar(`!${FECHADO}`, 15_000); prova(abriu !== null, T('com a chave certa volta ao trabalho'), abriu === null ? await p.ev(`document.querySelector('.lock-err')?.textContent||''`) : '');
  prova(await p.ev(`!!(${PRONTO})`), T('a sessão continua aberta')); await p.fechar();
}
/** Com o tempo verdadeiro (5 minutos), adiantando só o relógio: o computador adormeceu e alguém mexe no rato ao acordar. */
async function acordar(q) {
  const p = await entrar(q); const T = (t) => `${q.nome}: ${t}`; await p.rato(300, 300); await p.rato(340, 330); await sleep(300);
  await p.ev(`window.__salto=290000`); await p.rato(400, 360); await sleep(400); prova(!(await p.ev(`!!${FECHADO}`)), T('aos 4 min 50 s ainda não bloqueia'));
  await p.ev(`window.__salto=290000+280000`); await sleep(300); await p.rato(300, 300); await p.rato(380, 380); await sleep(400); prova(!(await p.ev(`!!${FECHADO}`)), T('mexer antes dos 5 min recomeça a contagem'), await p.ev(`(()=>{const k=['ndombaxi.admin.idle','ndombaxi.pos.idle'].map((c)=>sessionStorage.getItem(c)).find(Boolean);const v=JSON.parse(k||'{}');return 'último gesto há '+Math.round((Date.now()-v.last)/1000)+' s'})()`));
  await p.ev(`window.__salto+=301000`); await p.rato(460, 420); await sleep(500); prova(await p.ev(`!!${FECHADO}`), T('acordar o computador depois de 5 min e mexer no rato: aparece bloqueado')); await p.fechar();
}
for (const r of await Promise.allSettled([...quem.map(percurso), acordar(quem[0])])) if (r.status === 'rejected') prova(false, 'percurso', String(r.reason?.message ?? r.reason));
await c.fechar(); fs.appendFileSync(`qa/out/visual/${AREA}.md`, `\n**Bloqueio por inatividade:** ${n - mal}/${n} provas\n`); console.log(`${n - mal}/${n}`); process.exit(mal ? 1 : 0);
