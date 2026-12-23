/**
 * AUTODEFESA À PROVA — só na cópia isolada (localhost, dados fictícios, sem internet).
 *   node qa/visual/seguranca.mjs            simula tentativas de ataque e confere a RESPOSTA do sistema e do painel
 *   node qa/visual/seguranca.mjs falsos     depois de percorrer as apps: o uso normal não pode ter dado alarme
 * Os endereços são dos intervalos reservados para documentação (203.0.113.x, 198.51.100.x): não são de ninguém.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from '../lib.mjs';

const API = process.env.QA_API ?? 'http://127.0.0.1:3901', WEB = process.env.QA_WEB ?? 'http://localhost:5173';
if (![API, WEB].every((u) => ['127.0.0.1', 'localhost'].includes(new URL(u).hostname))) throw new Error('Só contra a cópia de testes neste computador.');
const OUT = path.resolve('qa/out/visual'), FOTOS = path.join(OUT, 'superadmin'); fs.mkdirSync(FOTOS, { recursive: true });
const linhas = []; let falhas = 0; const conf = (nome, bem, extra = '') => { linhas.push(`| ${bem ? '✅' : '❌'} | ${nome} | ${extra} |`); console.log(`${bem ? 'PASS' : 'FALHA'} ${nome}${extra ? ` — ${extra}` : ''}`); if (!bem) falhas++; };
const pede = async (rota, { ip, token, body, method = body ? 'POST' : 'GET' } = {}) => { const r = await fetch(API + rota, { method, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0', ...(ip ? { 'x-forwarded-for': ip } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
const entrar = async () => { const { b } = await pede('/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } }); const t = b.tokens ?? b; if (!t.accessToken) throw new Error('O Super Admin não entrou.'); return { a: t.accessToken, r: t.refreshToken }; };
const dono = await entrar(), D = '/super-admin/security/defense', ver = async () => (await pede(D, { token: dono.a })).b;
const fim = (nome) => { fs.writeFileSync(path.join(OUT, `${nome}.md`), `## Autodefesa · ${nome}\n\n| | Prova | |\n|---|---|---|\n${linhas.join('\n')}\n`); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, fs.readFileSync(path.join(OUT, `${nome}.md`))); console.log(`${linhas.length - falhas}/${linhas.length} provas`); process.exit(falhas ? 1 : 0); };

if (process.argv[2] === 'falsos') {
  // As provas anteriores (cenarios.mjs) erram palavras-passe de propósito: só isso é aceite. Nada mais pode ter soado.
  const v = await ver(), falsos = (v.attacks ?? []).filter((a) => a.ip === '127.0.0.1' && a.what !== 'Adivinhação de palavras-passe');
  conf('O uso normal das apps não dá alarmes', v.on === true && !falsos.length, falsos.map((a) => `${a.what} em ${a.where} (${a.count})`).join('; ')); conf('Nenhuma rede ficou travada', !(v.blocks ?? []).some((b) => b.ip === '127.0.0.1' && !b.watch)); fim('seguranca-falsos');
}

/* ── 1. o servidor responde ── */
const MAU = '203.0.113.9', BOM = '198.51.100.20', sonda = '/.env';
conf('Um visitante normal é atendido', (await pede('/health', { ip: BOM })).s === 200);
const primeira = await pede(sonda, { ip: MAU }); conf('A primeira tentativa é recusada', primeira.s === 404);
for (let i = 0; i < 8; i++) await pede(sonda, { ip: MAU });
const travado = await pede('/public/landing', { ip: MAU }); conf('Quem insiste fica bloqueado', travado.s === 403, travado.b.message);
conf('Com sessão válida, na mesma rede, continua-se a trabalhar', (await pede(D, { ip: MAU, token: dono.a })).s === 200);
conf('Os outros clientes não sentem nada', (await pede('/public/landing', { ip: BOM })).s === 200);
const IP2 = '203.0.113.40'; for (let i = 0; i < 12; i++) await pede('/auth/login', { ip: IP2, body: { email: `inventado${i}@qa.test`, password: 'errada-de-proposito' } });
const IPS = Array.from({ length: 8 }, (_, i) => `203.0.113.${100 + i}`); await Promise.all(IPS.map((ip) => pede('/onboarding/register?x=%3Cscript%3E', { ip, body: {} })));
const registo = await pede('/onboarding/register', { ip: BOM, body: {} }); conf('Ataque de muitos endereços: a porta do registo fecha-se sozinha', registo.s === 503, registo.b.message);
conf('E as outras portas continuam abertas', (await pede('/public/landing', { ip: BOM })).s === 200);

/* ── 2. o Super Admin é informado e manda ── */
await sleep(6000); const v = await ver(), de = (ip) => (v.attacks ?? []).find((a) => a.ip === ip);
conf('Contou o ataque ao pormenor', /O quê: .+\nOnde: .+\nPorta: HTTPS 443.+\nDe onde: IP 203\.0\.113\.9/.test(de(MAU)?.text ?? ''), de(MAU)?.done); conf('Reconheceu a adivinhação de palavras-passe', de(IP2)?.what === 'Adivinhação de palavras-passe', `${de(IP2)?.count} tentativas em «${de(IP2)?.door.label}»`);
conf('Sessão de Super Admin exigida para ver ou mandar', (await pede(D)).s === 401 && (await pede(`${D}/unblock`, { body: { ip: MAU } })).s === 401);
conf('Abrir a porta outra vez', (await pede(`${D}/door`, { token: dono.a, body: { id: 'registo', minutes: 0 } })).s === 200 && (await pede('/onboarding/register', { ip: BOM, body: {} })).s !== 503);
conf('O login do Super Admin nunca fecha', (await pede(`${D}/door`, { token: dono.a, body: { id: 'login-super', minutes: 30 } })).s === 400);
const exame = (await pede(`${D}/exam`, { token: dono.a, body: {} })).b, ponto = (id) => (exame.items ?? []).find((i) => i.id === id);
for (const id of ['rotas', 'sessao-falsa', 'outros-sites', 'auditoria', 'tabelas-abertas', 'senha-fabrica']) conf(`Exame · ${ponto(id)?.title ?? id}`, ponto(id)?.state === 'ok', ponto(id)?.detail ?? 'não foi examinado');

/* ── 3. a conversa no painel ── */
const { abrirChrome } = await import('./chrome.mjs'); const chrome = await abrirChrome();
const TAPADO = `(()=>{const x=document.querySelector('.sga-x'),r=x?.getBoundingClientRect();if(!r)return 'sem botão';const e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.top>=0&&r.bottom<=innerHeight&&r.right<=innerWidth&&x.contains(e)&&r.width>=44&&r.height>=44?'':'tapado ou fora do ecrã'})()`;
const LARGO = `document.documentElement.scrollWidth-document.documentElement.clientWidth`;
for (const [w, h, escuro] of [[320, 568, false], [390, 844, true], [768, 1024, false], [1366, 768, false]]) {
  const p = await chrome.pagina({ w, h, movel: w < 768, escuro, sessao: { 'ndombaxi.web.access': dono.a, 'ndombaxi.web.refresh': dono.r }, browserContextId: await chrome.contexto() }); await p.ir(`${WEB}/`);
  const abriu = await p.esperar(`document.querySelector('.sga .sga-facts')`, 40_000); await sleep(500); await p.foto(path.join(FOTOS, `seguranca-conversa-${w}.jpg`));
  conf(`${w} px · a conversa abre sozinha`, abriu !== null); const x = await p.ev(TAPADO), largo = await p.ev(LARGO), sai = await p.ev(`[...document.querySelectorAll('.sga *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).length`);
  conf(`${w} px · o X vê-se e carrega-se; nada sai do ecrã`, x === '' && largo <= 0 && sai === 0, [x, largo > 0 && `${largo} px a mais`, sai && `${sai} elementos fora`].filter(Boolean).join(', '));
  if (w === 390) {
    await p.ev(`(()=>{const a=[...document.querySelectorAll('.sga article')].find(e=>e.textContent.includes('${IP2}'));[...a.querySelectorAll('button')].find(b=>/Bloquear/.test(b.textContent)).click()})()`);
    conf('390 px · «Bloquear 24 horas» faz o que diz', (await p.esperar(`/Feito\\. O endereço ${IP2.replaceAll('.', '\\\\.')}/.test(document.querySelector('.sga').textContent)`, 8000)) !== null && (await pede('/public/landing', { ip: IP2 })).s === 403); await p.foto(path.join(FOTOS, 'seguranca-resposta-390.jpg'));
  }
  await p.ev(`document.querySelector('.sga-x').click()`); conf(`${w} px · fecha no X`, (await p.esperar(`!document.querySelector('.sga')`, 3000)) !== null);
  await p.ev(`window.dispatchEvent(new CustomEvent('nx:go',{detail:'security'}))`); const pagina = await p.esperar(`document.querySelector('.sgp-row')&&document.querySelector('.sgp-list')`, 20_000); await sleep(500); await p.foto(path.join(FOTOS, `seguranca-pagina-${w}.jpg`));
  conf(`${w} px · página Segurança sem deslocamento horizontal`, pagina !== null && (await p.ev(LARGO)) <= 0); conf(`${w} px · sem erros na página`, !p.erros.length, p.erros.slice(0, 2).join('; ')); await p.fechar();
}
conf('Desbloquear devolve o acesso', (await pede(`${D}/unblock`, { token: dono.a, body: { ip: MAU } })).s === 200 && (await pede('/public/landing', { ip: MAU })).s === 200);
fim('seguranca');
