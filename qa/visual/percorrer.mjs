/**
 * PERCURSO VISUAL — abre no Chrome TODAS as páginas de uma área, em telemóvel, tablet e
 * computador, tira a fotografia de cada uma e assinala o que está mal: deslocamento horizontal,
 * botões tapados, texto cortado, imagens partidas, erros da consola e da rede, páginas vazias,
 * palavras em inglês e falhas de acessibilidade (axe). Só contra a cópia de testes (localhost).
 *
 * Uso: node qa/visual/percorrer.mjs <gestao|escuro|superadmin|caixa|loja>   (depois de seed-empresa)
 * Saída: qa/out/visual/<área>/*.png, <área>.json e <área>.md
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API, associado, call, jwtPayload, ok, sleep } from '../lib.mjs';

const AREA = process.argv[2]; const OUT = path.resolve('qa/out/visual', AREA); fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const WEB = process.env.QA_WEB ?? 'http://localhost:5173', POS = process.env.QA_POS ?? 'http://localhost:5174', LOJA = process.env.QA_LOJA ?? 'http://localhost:5175';
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken });
/** Código ATUAL da empresa (muda ao concluir a configuração inicial). */
const CODIGO = (await ok('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: S.pass } })).companyCode ?? S.A.code;
const app = fs.readFileSync('apps/web/src/App.tsx', 'utf8');
const menu = (de, ate) => [...new Set([...app.slice(app.indexOf(de), ate ? app.indexOf(ate, app.indexOf(de)) : undefined).matchAll(/key: '([a-z0-9-]+)'/g)].map((m) => m[1]))].filter((k) => !k.endsWith('-group'));

async function plano() {
  if (AREA === 'gestao' || AREA === 'escuro') {
    const t = par(await ok('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: S.pass } }));
    // O tema vive no perfil e no aparelho: «Meia-noite» é o escuro.
    if (AREA === 'escuro') await call('PATCH', '/auth/me/preferences', { token: t.a, body: { theme: 'meianoite' } });
    return { url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r, 'ndombaxi.web.company': CODIGO }, paginas: menu('export const TENANT_NAV', 'function '), larguras: AREA === 'escuro' ? [390, 1366] : [360, 768, 1366], escuro: AREA === 'escuro', local: { 'ndombaxi.theme.v2': AREA === 'escuro' ? 'meianoite' : 'claro' } };
  }
  if (AREA === 'superadmin') {
    const t = par(await ok('POST', '/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } }));
    return { url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r }, paginas: menu('const PLATFORM_NAV', 'export const TENANT_NAV'), larguras: [360, 768, 1366] };
  }
  if (AREA === 'caixa') {
    const t = par(await ok('POST', '/auth/login', { body: { email: 'gerente-sup1@grupo-kwanza.qa.test', password: S.pass } }));
    await call('POST', '/cashbox/session/open', { token: t.a, body: { openingFloat: 10000 } });
    return { url: `${POS}/`, sessao: { 'nexus.pos.access': t.a, 'nexus.pos.refresh': t.r, 'lps.phoneLater': '1' }, local: { 'nexus.pos.company': CODIGO }, paginas: ['venda'], larguras: [360, 390, 768, 1024, 1366, 1920] };
  }
  const reg = await ok('POST', '/kwanza/auth/register', { body: associado({ name: 'Associada Visual', phone: `94${String(Date.now()).slice(-7)}`, email: `visual${Date.now()}@qa.test`, password: 'Segredo-2026' }) });
  const slug = CODIGO;
  return { url: `${LOJA}/kwanza`, hash: true, local: { 'ndombaxi.kwanza.session': JSON.stringify(reg) }, larguras: [360, 768, 1366],
    paginas: ['#/', '#/busca?q=artigo', '#/painel', '#/vendas', '#/mercado', '#/mercado/meus', '#/afiliacoes', '#/saques', '#/contas', '#/perfil', '#/preferencias', '#/mensagens', '#/compras', '#/guardados', '#/carrinho', '#/reclamacoes', `@${LOJA}/`, `@${LOJA}/${slug}`] };
}
const P = await plano();
const EXE = process.env.CHROME ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
const PORTA = 9300 + Math.floor(Math.random() * 400); const perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-'));
const chrome = spawn(EXE, ['--headless=new', '--no-sandbox', `--remote-debugging-port=${PORTA}`, `--user-data-dir=${perfil}`, '--no-first-run', '--disable-extensions', '--lang=pt-PT', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
let ws; for (let i = 0; i < 100 && !ws; i++) { try { ws = (await (await fetch(`http://127.0.0.1:${PORTA}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(200); } }
const so = new WebSocket(ws); await new Promise((r) => so.addEventListener('open', r, { once: true }));
let id = 0; const pend = new Map(); const ouvir = [];
so.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else for (const h of ouvir) h(m); });
const mandar = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pend.set(i, r); so.send(JSON.stringify({ id: i, method, params, sessionId })); });
const REGRAS = fs.readFileSync(new URL('./page-audit.js', import.meta.url), 'utf8');
const AXE = process.env.AXE && fs.existsSync(process.env.AXE) ? fs.readFileSync(process.env.AXE, 'utf8') : null;
const res = [];

for (const w of P.larguras) {
  const { result: { targetId } } = await mandar('Target.createTarget', { url: 'about:blank' });
  const { result: { sessionId } } = await mandar('Target.attachToTarget', { targetId, flatten: true });
  let consola = [], rede = [];
  const h = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') consola.push((m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? '').split('\n')[0]);
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) rede.push(`${m.params.response.status} ${m.params.response.url.replace(API, '')}`.slice(0, 140));
  }; ouvir.push(h);
  for (const d of ['Runtime', 'Network', 'Page']) await mandar(`${d}.enable`, {}, sessionId);
  const movel = w < 768; const alt = movel ? 800 : w === 768 ? 1024 : w >= 1900 ? 1080 : 800;
  await mandar('Emulation.setDeviceMetricsOverride', { width: w, height: alt, deviceScaleFactor: 1, mobile: movel }, sessionId);
  await mandar('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: P.escuro ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId);
  if (movel) await mandar('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
  const ini = [...Object.entries(P.sessao ?? {}).map(([k, v]) => `sessionStorage.setItem(${JSON.stringify(k)},${JSON.stringify(v)});`), ...Object.entries(P.local ?? {}).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)},${JSON.stringify(v)});`)].join('');
  await mandar('Page.addScriptToEvaluateOnNewDocument', { source: `try{${ini}}catch(e){}` }, sessionId);
  const ev = async (expression) => { const r = await mandar('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId); return r.result?.exceptionDetails ? undefined : r.result?.result?.value; };
  await mandar('Page.navigate', { url: P.url }, sessionId); await sleep(4000);
  /** Espera até a página parar de mudar: texto e elementos iguais em 3 leituras (o arranque pode levar 25 s). */
  const assentar = async () => {
    let ant = '', iguais = 0; const t = Date.now();
    while (iguais < 3) {
      await sleep(300);
      const a = await ev(`(()=>{const t=document.body.innerText.trim();return {k:t.length+'|'+document.querySelectorAll('*').length,arranque:t.length<60&&/A carregar|^$/.test(t),ocupado:!!document.querySelector('[class*=skel],[aria-busy=true]')}})()`) ?? { k: 'x', arranque: true };
      const passou = Date.now() - t; if (passou > (a.arranque ? 25000 : 9000)) break;
      iguais = a.k === ant && !a.arranque && !a.ocupado ? iguais + 1 : 0; ant = a.k;
    }
    return Date.now() - t;
  };
  for (const pg of P.paginas) {
    consola = []; rede = [];
    if (pg.startsWith('@')) { await mandar('Page.navigate', { url: pg.slice(1) }, sessionId); await sleep(1500); }
    else if (P.hash) await ev(`scrollTo(0,0); location.hash=${JSON.stringify(pg)}`);
    else if (AREA !== 'caixa') await ev(`scrollTo(0,0); window.dispatchEvent(new CustomEvent('nx:go',{detail:${JSON.stringify(pg)}}))`);
    await mandar('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5 + (id % 20), y: 5 }, sessionId); // sem isto o painel bloqueia por inatividade
    const ms = await assentar(); const r = (await ev(REGRAS)) ?? { erro: 'a página não respondeu' };
    r.titulo = await ev(`(document.querySelector('main h1, main h2, .pg-title, h1')?.innerText||'').slice(0,60)`);
    r.bloqueado = await ev(`/Sessão bloqueada/.test(document.body.innerText)`);
    if (AXE) { await ev(`${AXE};1`); r.axe = await ev(`axe.run(document,{resultTypes:['violations'],runOnly:['wcag2a','wcag2aa'],rules:{'meta-viewport':{enabled:false}}}).then(x=>x.violations.filter(v=>/serious|critical/.test(v.impact)).map(v=>v.id+' ('+v.nodes.length+') '+(v.nodes[0]?.target?.[0]??'')).map(s=>String(s).slice(0,120)))`); }
    const nome = `${pg.replace(/^@https?:\/\/[^/]+/, 'loja').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'inicio'}-${w}`;
    const f = await mandar('Page.captureScreenshot', { format: 'jpeg', quality: 55 }, sessionId); if (f.result?.data) fs.writeFileSync(path.join(OUT, `${nome}.jpg`), Buffer.from(f.result.data, 'base64'));
    res.push({ pagina: pg, w, ms, consola: [...new Set(consola)].slice(0, 6), rede: [...new Set(rede)].slice(0, 6), ...r }); process.stdout.write(`${w} ${pg} ${ms} ms\n`);
  }
  await mandar('Target.closeTarget', { targetId }); ouvir.splice(ouvir.indexOf(h), 1);
}
so.close(); chrome.kill(); await sleep(400); try { fs.rmSync(perfil, { recursive: true, force: true }); } catch { /* temporário */ }

/* ── relatório: GRAVE trava a alteração; AVISO fica registado para melhorar ── */
const grave = (r) => [r.erro, r.overflow && `deslocamento horizontal ${r.scrollW}/${r.W}: ${(r.culprits ?? []).slice(0, 2).join('; ')}`, r.overlap?.length && `tapados: ${r.overlap.slice(0, 2).join(' | ')}`, r.consola.length && `consola: ${r.consola[0]}`, r.suspeitos?.length && `texto estragado: ${r.suspeitos}`, r.textLen < 40 && 'página vazia', r.rede.some((x) => x.startsWith('5')) && `servidor: ${r.rede.find((x) => x.startsWith('5'))}`, r.bloqueado && 'ficou bloqueada'].filter(Boolean);
const aviso = (r) => [r.clipped?.length && `texto cortado: ${r.clipped.slice(0, 2).join(' | ')}`, r.brokenImg?.length && `imagem partida`, r.unlabeled?.length && `campo sem nome: ${r.unlabeled.slice(0, 2).join(' | ')}`, r.unnamedBtn?.length && `botão sem nome: ${r.unnamedBtn.slice(0, 2).join(' | ')}`, r.tinyText?.length && `letra < 11 px: ${r.tinyText[0]}`, r.smallTargets?.length && `toque pequeno (${r.smallTargets.length}): ${r.smallTargets[0]}`, r.english?.length && `inglês: ${r.english}`, r.axe?.length && `acessibilidade: ${r.axe.slice(0, 3).join(' | ')}`, r.rede.length && `rede: ${r.rede[0]}`, r.ms > 5000 && `lenta: ${r.ms} ms`].filter(Boolean);
fs.writeFileSync(path.join(OUT, '..', `${AREA}.json`), JSON.stringify(res, null, 1));
const L = (t) => String(t).replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 260);
const g = res.filter((r) => grave(r).length), a = res.filter((r) => aviso(r).length);
const md = [`## Percurso visual · ${AREA}: ${res.length} páginas, ${g.length} com falhas graves, ${a.length} com avisos`, '', '| | Página | Largura | O que está mal |', '|---|---|---|---|', ...res.flatMap((r) => [...grave(r).map((x) => `| ❌ | ${r.pagina} | ${r.w} | ${L(x)} |`), ...aviso(r).map((x) => `| ⚠️ | ${r.pagina} | ${r.w} | ${L(x)} |`)])].join('\n');
fs.writeFileSync(path.join(OUT, '..', `${AREA}.md`), md); console.log(md.split('\n').filter((l) => l.includes('❌')).join('\n')); console.log(md.split('\n')[0]);
process.exit(g.length ? 1 : 0);
