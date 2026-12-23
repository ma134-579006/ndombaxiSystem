/**
 * SUPER ADMIN POR DENTRO DAS EMPRESAS — erros encontrados no sistema ao vivo a 23/12/2026, para não voltarem. Só na cópia de testes:
 *  • os números das empresas dizem a verdade: plano acabado = sem acesso, e a lista, o filtro e quem bloqueia a entrada concordam;
 *  • em «Modo shadow» há uma só barra de deslizar e o painel acaba no fundo do ecrã;
 *  • ao deslizar, o cabeçalho das tabelas tapa as linhas que passam por trás;
 *  • com a conversa do agente aberta, chega-se na mesma ao último botão da página.
 * Uso: node qa/visual/shadow.mjs
 */
import fs from 'node:fs'; import { call, db, ok, signup, sleep } from '../lib.mjs'; import { abrirChrome } from './chrome.mjs';
const WEB = process.env.QA_WEB ?? 'http://localhost:5173'; const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')); fs.mkdirSync('qa/out/visual/superadmin', { recursive: true });
let mal = 0, n = 0; const prova = (certo, t, ev = '') => { n++; if (!certo) mal++; console.log(`${certo ? 'PASS' : 'FALHOU'} shadow: ${t}${ev ? ` — ${ev}` : ''}`); };
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken });

/* ── 1. os números ── */
const dono = par(await ok('POST', '/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } })); const token = dono.a;
const kpis = async () => (await ok('GET', '/super-admin/dashboard/kpis', { token })).companies, lista = (q = '') => ok('GET', `/super-admin/tenants${q}`, { token });
const antes = await kpis(); const marca = String(Date.now()).slice(-7);
const reg = await ok('POST', '/onboarding/register-simple', { body: signup({ email: `qa-fim-${marca}@qa.test`, password: 'QaTeste#2026x', planTier: (await ok('GET', '/public/landing')).plans?.[0]?.tier ?? 'STARTER', nif: `58${marca}1` }) }); const nova = JSON.parse(Buffer.from(par(reg).a.split('.')[1], 'base64url')).tenantId;
const c = await db('nexus_public'); await c.query(`UPDATE companies SET status = 'ACTIVE' WHERE id = $1`, [nova]);
await c.query(`UPDATE subscriptions SET status = 'ACTIVE', "isTrial" = false, "startsAt" = now() - interval '20 days', "expiresAt" = now() - interval '3 days' WHERE "companyId" = $1`, [nova]);
const k = await kpis(), todas = await lista(), minha = todas.find((x) => x.id === nova);
prova(k.expired === (antes.expired ?? 0) + 1 && k.active === antes.active, 'empresa com o plano acabado conta como sem acesso', JSON.stringify(k));
prova(k.active + k.expired === todas.filter((x) => x.status === 'ACTIVE').length && k.expired === todas.filter((x) => x.status === 'ACTIVE' && x.planExpired).length, 'os números e a lista dizem o mesmo');
prova(minha?.planExpired === true && minha.planState === 'EXPIRED' && minha.planDaysLeft <= 0, 'a lista marca-a como expirada', `${minha?.planState} ${minha?.planDaysLeft}`);
prova((await ok('GET', '/onboarding/setup-status', { token: par(reg).a })).expired === true, 'quem fecha a entrada concorda');
await c.query(`UPDATE subscriptions SET "expiresAt" = now() + interval '30 days' WHERE "companyId" = $1`, [nova]); const k2 = await kpis();
prova(k2.active === antes.active + 1 && k2.expired === (antes.expired ?? 0), 'plano renovado: volta a contar com acesso', JSON.stringify(k2)); prova((await ok('GET', '/onboarding/setup-status', { token: par(reg).a })).expired === false, 'e volta a poder entrar');
await c.query(`UPDATE subscriptions SET "expiresAt" = now() - interval '3 days' WHERE "companyId" = $1`, [nova]); await c.end();

/* ── 2. no ecrã ── */
const chrome = await abrirChrome(); const alvo = todas.find((x) => x.code === S.A?.code) ?? todas.find((x) => x.status === 'ACTIVE' && !x.planExpired);
const ROLOS = `(()=>{const d=document.scrollingElement,a=document.querySelector('.admin').getBoundingClientRect();return {pagina:d.scrollHeight-innerHeight,fundo:Math.round(a.bottom-innerHeight),largo:d.scrollWidth-d.clientWidth}})()`;
for (const [w, h] of [[360, 740], [768, 1024], [1366, 768]]) {
  const p = await chrome.pagina({ w, h, movel: w < 768, sessao: { 'ndombaxi.web.access': dono.a, 'ndombaxi.web.refresh': dono.r }, browserContextId: await chrome.contexto() }); const vai = (s) => p.ev(`window.dispatchEvent(new CustomEvent('nx:go',{detail:'${s}'}))`);
  await p.ir(`${WEB}/`); await p.esperar(`document.querySelector('.admin .content')`, 45_000); await vai('tenants'); await p.esperar(`document.querySelector('.co-row')`, 20_000); await sleep(600);
  const cartoes = await p.ev(`[...document.querySelectorAll('.fx-stat')].map(e=>e.querySelector('.lb').textContent+' '+e.querySelector('.vl').textContent.trim()).join(' · ')`); prova(new RegExp(`Activas ${k.active} · .*Sem acesso ${k.expired + k.suspended}$`).test(cartoes ?? ''), `${w} px · os cartões somam com a lista`, cartoes);
  await p.ev(`[...document.querySelectorAll('.fx-tabs button')].find(b=>b.textContent.trim()==='Expiradas').click()`); await sleep(1200);
  const filtro = await p.ev(`[...document.querySelectorAll('.co-row')].map(r=>r.querySelector('.badge').textContent.trim())`); prova(filtro?.length === k.expired && filtro.every((x) => x === 'Expirada'), `${w} px · filtro «Expiradas»: só as que estão sem acesso`, `${filtro?.length} de ${k.expired}`);
  await p.foto(`qa/out/visual/superadmin/empresas-${w}.jpg`); await p.ev(`[...document.querySelectorAll('.fx-tabs button')].find(b=>b.textContent.trim()==='Todas').click()`); await sleep(1200);
  // Conversa do agente aberta: desliza-se até ao fim e o último botão da lista fica acima dela.
  if (await p.ev(`!!document.querySelector('.sga')`)) { const r = await p.ev(`(async()=>{const c=document.querySelector('.admin .content');c.scrollTop=1e7;await new Promise(r=>setTimeout(r,300));const b=[...c.querySelectorAll('.co-row button')].filter(e=>e.offsetParent).pop().getBoundingClientRect(),s=document.querySelector('.sga').getBoundingClientRect();return {botao:Math.round(b.bottom),conversa:Math.round(s.top)}})()`); prova(r && r.botao <= r.conversa, `${w} px · a conversa do agente não prende o último botão`, JSON.stringify(r)); await p.ev(`document.querySelector('.sga-x').click()`); }
  else prova(false, `${w} px · a conversa do agente devia estar aberta (seguranca.mjs corre antes)`);
  // Entrar na empresa
  await p.ev(`(()=>{const l=[...document.querySelectorAll('.co-row')].find(r=>r.querySelector('.co-code').textContent.trim()===${JSON.stringify(alvo.code)});[...l.querySelectorAll('button')].find(b=>b.textContent.trim()==='Entrar no painel').click()})()`);
  prova((await p.esperar(`document.querySelector('.shadow-bar')&&document.querySelector('.admin .content')`, 45_000)) !== null, `${w} px · entra na empresa`); await sleep(2500);
  for (const s of ['overview', 'users', 'products']) { await vai(s); await sleep(1800); const r = await p.ev(ROLOS); prova(r && r.pagina <= 0 && r.fundo === 0 && r.largo <= 0, `${w} px · ${s}: uma só barra de deslizar`, JSON.stringify(r)); }
  await vai('users'); await p.esperar(`document.querySelector('.us-table tbody tr')`, 15_000); await sleep(900); await p.foto(`qa/out/visual/superadmin/shadow-${w}.jpg`);
  if (w >= 768) {
    const r = await p.ev(`(async()=>{const c=document.querySelector('.admin .content'),t=c.querySelector('.us-table'),b=t.tBodies[0];while(b.rows.length<40)b.append(b.rows[0].cloneNode(true));c.scrollTop=420;await new Promise(r=>setTimeout(r,400));
      const th=t.tHead.rows[0].cells[0],q=th.getBoundingClientRect(),cor=getComputedStyle(th).backgroundColor,m=(cor.match(/[\\d.]+/g)||[]).map(Number);const em=document.elementFromPoint(q.left+q.width/2,q.top+q.height/2);
      const topo=c.getBoundingClientRect().top;return {cor,opaca:m.length===3||m[3]===1,preso:Math.abs(q.top-topo)<2,porCima:em===th||th.contains(em),saiu:q.bottom<=topo+1}})()`);
    // Preso, tapa as linhas; em ecrãs estreitos a tabela desliza para o lado e o cabeçalho sai com ela. Misturados, nunca.
    prova(r?.saiu || (r?.opaca && r.preso && r.porCima), `${w} px · o cabeçalho da tabela nunca se mistura com as linhas`, JSON.stringify(r)); await p.foto(`qa/out/visual/superadmin/cabecalho-${w}.jpg`);
  }
  await p.ev(`[...document.querySelectorAll('.shadow-bar button')].pop().click()`); prova((await p.esperar(`!document.querySelector('.shadow-bar')&&document.querySelector('.admin')&&!document.documentElement.classList.contains('shadow-on')`, 20_000)) !== null, `${w} px · «Sair do shadow» volta ao Super Admin`);
  const r = await p.ev(ROLOS); prova(r && r.pagina <= 0 && r.fundo === 0, `${w} px · depois de sair o painel volta a encher o ecrã`, JSON.stringify(r)); prova(!p.erros.length, `${w} px · sem erros na página`, p.erros.slice(0, 2).join('; ')); await p.fechar();
}
await chrome.fechar(); fs.appendFileSync('qa/out/visual/superadmin.md', `\n**Por dentro das empresas:** ${n - mal}/${n} provas\n`); console.log(`${n - mal}/${n}`); process.exit(mal ? 1 : 0);
