/**
 * ECRÃS DE ENTRADA E DE AVISO: os que ficam antes do painel e da caixa, e que ninguém fotografava (a 24/12/2026 dois deles ainda tinham o
 * desenho antigo e a renovação pedia os planos a um endereço que não existe). Abre cada um em telemóvel, tablet e computador, aplica as
 * mesmas regras das outras páginas e faz uma RENOVAÇÃO do princípio ao fim. Só na cópia de testes, neste computador.
 * Uso: node qa/visual/entrada.mjs   (painel em QA_WEB, caixa em QA_POS, arranque das apps em QA_ARRANQUE, e-mails em QA_EMAILS)
 */
import fs from 'node:fs'; import path from 'node:path';
import { call, db, ok, signup, sleep } from '../lib.mjs'; import { abrirChrome } from './chrome.mjs';
const WEB = process.env.QA_WEB ?? 'http://localhost:5173', POS = process.env.QA_POS ?? 'http://localhost:5174', ARR = process.env.QA_ARRANQUE ?? 'http://localhost:5176';
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')); const OUT = path.resolve('qa/out/visual/entrada'); fs.mkdirSync(OUT, { recursive: true });
const REGRAS = fs.readFileSync(new URL('./page-audit.js', import.meta.url), 'utf8'), AXE = process.env.AXE && fs.existsSync(process.env.AXE) ? fs.readFileSync(process.env.AXE, 'utf8') : null;
let mal = 0, n = 0; const linhas = []; const prova = (certo, t, ev = '') => { n++; if (!certo) { mal++; linhas.push(`- ❌ ${t}${ev ? `: ${ev}` : ''}`); } console.log(`${certo ? 'PASS' : 'FALHOU'} entrada: ${t}${ev ? ` — ${ev}` : ''}`); };
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken });
const doToken = (t) => JSON.parse(Buffer.from(t.a.split('.')[1], 'base64url'));

/* ── empresas: uma a começar, uma com o plano acabado ── */
const dono = par(await ok('POST', '/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } })).a;
const marca = String(Date.now()).slice(-6); const c = await db('nexus_public');
const nova = async (k) => { const r = await ok('POST', '/onboarding/register-simple', { body: signup({ email: `qa-entrada-${k}${marca}@qa.test`, password: 'QaTeste#2026x', planTier: 'STARTER', nif: `57${marca}${k}` }) }); const t = par(r), id = doToken(t).tenantId; await c.query(`UPDATE companies SET status='ACTIVE' WHERE id=$1`, [id]); return { t, id, cod: r.companyCode ?? (await c.query('SELECT code FROM companies WHERE id=$1', [id])).rows[0].code }; };
const comeca = await nova(1), acabou = await nova(2);
await ok('POST', '/onboarding/skip-setup', { token: acabou.t.a });
await c.query(`UPDATE subscriptions SET status='ACTIVE', "isTrial"=false, "startsAt"=now()-interval '40 days', "expiresAt"=now()-interval '3 days' WHERE "companyId"=$1`, [acabou.id]);
const sessao = (e) => ({ 'ndombaxi.web.access': e.t.a, 'ndombaxi.web.refresh': e.t.r, 'ndombaxi.web.company': e.cod });
const estado = async () => ok('GET', '/onboarding/setup-status', { token: acabou.t.a });
prova((await estado()).expired === true, 'a empresa de ensaio está com o plano acabado');

const chrome = await abrirChrome(); const TAM = [[360, 740], [768, 1024], [1366, 768]];
/** App de Windows a fingir, com uma versão nova a descarregar. */
const REL = `{platform:'windows',version:'9.9.9',channel:'production',downloadPageUrl:'https://lpsvendas.com.de/baixar',downloadUrl:'https://github.com/ma134-579006/ndombaxiSystem/releases/download/windows-latest/LPSVendas-Setup-x64.exe',sha256:'${'ab'.repeat(32)}',fileSize:187326479,notes:['Ecrãs de entrada mais claros'],fixes:[]}`;
const APP = `window.ndombaxi={platform:'windows',version:async()=>'3.0.0',update:{check:async()=>({state:'mandatory',current:'3.0.0',release:${REL}}),onProgress:(f)=>{setTimeout(()=>f({received:81e6,total:187326479}),300);return()=>{}},install:()=>new Promise(()=>{}),openDownloadPage:async()=>{}}};
  const __f=window.fetch;window.fetch=(u,o)=>/\\/downloads\\/latest/.test(String(u&&u.url||u))?Promise.resolve(new Response(JSON.stringify(${REL}),{status:200,headers:{'content-type':'application/json'}})):__f(u,o);`;
const PARTIR = `Number.prototype.toLocaleString=()=>{throw new Error('erro de ensaio')};`;
const clicar = (t) => `(()=>{const b=[...document.querySelectorAll('button,a')].filter(e=>e.getBoundingClientRect().width>0).find(e=>e.textContent.trim().startsWith(${JSON.stringify(t)}));b?.click();return !!b})()`;
const JA = { 'ndombaxi.web.hadSession': '1' };
const CENAS = [
  ['pagina-inicial', { url: WEB, ver: `document.querySelector('.lv-hero')`, solto: true }],
  ['login', { url: WEB, local: JA, ver: `document.querySelector('.va-login .va-btn')` }],
  ['login-recuperar', { url: WEB, local: JA, ver: `document.querySelector('.va-login .va-btn')`, passos: ['Recuperar Password'], fim: `/Recuperar/.test(document.body.innerText)&&!document.querySelector('#ndx_field_secret')` }],
  ['criar-conta', { url: WEB, local: JA, ver: `document.querySelector('.va-login .va-btn')`, passos: ['Criar Conta'], fim: `document.querySelector('.va-reg')`, solto: true }],
  ['baixar', { url: `${WEB}/baixar`, ver: `document.querySelector('.dlp')`, solto: true }],
  ['boas-vindas', { url: WEB, sessao: sessao(comeca), ver: `document.querySelector('.vw-welcome')` }],
  ['boas-vindas-dados', { url: WEB, sessao: sessao(comeca), ver: `document.querySelector('.vw-welcome')`, passos: ['Continuar'], fim: `document.querySelector('#vw-nif,.va-pay')` }],
  // NIF pessoal: escolhe-se o tipo e escreve-se o número do BI (letras incluídas).
  ['criar-conta-nif-pessoal', { url: WEB, local: JA, ver: `document.querySelector('.va-login .va-btn')`, passos: ['Criar Conta'], solto: true, fim: `(()=>{const s=document.querySelector('#va-nif-kind'),i=document.querySelector('#va-nif');if(!s||!i)return false;const por=(e,v,t)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,v);e.dispatchEvent(new Event(t,{bubbles:true}))};if(s.value!=='PERSON'){por(s,'PERSON','change');return false}if(i.value!=='005678901LA042'){por(i,'005678901la042','input');return false}return i.inputMode==='text'})()` }],
  ['plano-expirado', { url: WEB, sessao: sessao(acabou), ver: `/Plano expirado/.test(document.querySelector('.va-title')?.textContent)&&/Terminou em/.test(document.querySelector('.va-sub')?.textContent)` }],
  ['renovar-sem-contas', { url: WEB, sessao: sessao(acabou), ver: `document.querySelector('.va-title')`, passos: ['Renovar plano'], fim: `document.querySelectorAll('.va-plans label').length>1&&/Falar com o suporte/.test(document.body.innerText)` }],
  ['erro', { url: WEB, inicio: PARTIR, ver: `/Algo correu mal/.test(document.body.innerText)`, erroEsperado: true }],
  ['atualizar-painel', { url: WEB, local: JA, inicio: APP, ver: `document.querySelector('[role=alertdialog] [role=progressbar]')&&/43%/.test(document.body.innerText)` }],
  ['caixa-login', { url: POS, ver: `document.querySelector('.va-login .va-btn')` }],
  ['caixa-recuperar', { url: POS, ver: `document.querySelector('.va-login .va-btn')`, passos: ['Recuperar PIN'], fim: `/Recuperar/.test(document.querySelector('.va-card').innerText)` }],
  ['caixa-do-gestor', { url: `${POS}/?staff=caixa1@grupo-kwanza.qa.test&nome=QA%20caixa1&empresa=${S.A?.code ?? ''}`, ver: `document.querySelector('.handoff-card')` }],
  ['atualizar-caixa', { url: POS, inicio: APP, ver: `document.querySelector('[role=alertdialog] [role=progressbar]')&&/43%/.test(document.body.innerText)` }],
  ['arranque', { url: `${ARR}/index.html`, ver: `document.querySelectorAll('.tile').length===2`, solto: true }],
  ['atualizar-arranque', { url: `${ARR}/index.html`, inicio: APP, ver: `document.querySelector('#ndx-update [role=progressbar]')&&/43%/.test(document.body.innerText)` }],
  ...['aviso', 'codigo', 'alerta'].map((m) => [`email-${m}`, { url: `${ARR}/email-${m}.html`, ver: `document.querySelector('h1')`, solto: true, email: true }]),
];
async function examinar(p, nome, w, h, { solto, email, erroEsperado } = {}) {
  await sleep(450); const r = (await p.ev(REGRAS)) ?? {}; const T = (t) => `${nome} ${w} px · ${t}`;
  await p.foto(path.join(OUT, `${nome}-${w}.jpg`));
  prova(!r.overflow, T('não desliza para o lado'), (r.culprits ?? []).slice(0, 2).join('; '));
  prova(!r.antigo?.length, T('sem desenho antigo'), r.antigo?.join(' | '));
  const m = [r.overlap?.length && `tapados ${r.overlap[0]}`, r.clipped?.length && !email && `cortado ${r.clipped[0]}`, r.unlabeled?.length && `campo sem nome ${r.unlabeled[0]}`, r.unnamedBtn?.length && `botão sem nome ${r.unnamedBtn[0]}`, r.esmagados?.length && `esmagado ${r.esmagados[0]}`, r.caixaDupla?.length && `caixa dupla ${r.caixaDupla[0]}`, r.crus?.length && `campo por desenhar ${r.crus[0]}`, r.suspeitos?.length && `texto ${r.suspeitos.join(',')}`].filter(Boolean);
  prova(!m.length, T('nada tapado, cortado nem por desenhar'), m.join('; '));
  // Cartões de entrada: cabem inteiros, sem deslizar (regra dos ecrãs de entrada).
  if (!solto) { const f = await p.ev(`Math.max(document.scrollingElement.scrollHeight-innerHeight,...[...document.querySelectorAll('.va,[role=alertdialog]')].map(e=>e.scrollHeight-e.clientHeight))`); prova(f <= 1, T('cabe sem deslizar'), `${f} px a mais`); }
  if (AXE && !email) { await p.ev(`${AXE};1`); const a = await p.ev(`axe.run(document,{resultTypes:['violations'],runOnly:['wcag2a','wcag2aa'],rules:{'meta-viewport':{enabled:false}}}).then(x=>x.violations.filter(v=>/serious|critical/.test(v.impact)).map(v=>v.id+' '+v.nodes.slice(0,8).map(n=>n.target.join(' ')).join(' , ')))`); prova(!a?.length, T('lê-se bem (contraste e nomes)'), (a ?? ['axe não respondeu']).slice(0, 3).join(' | ')); }
  prova(erroEsperado || !p.erros.length, T('sem erros'), p.erros.slice(0, 2).join('; '));
}
async function abrir(cena, w, h, extra = {}) { const p = await chrome.pagina({ w, h, movel: w < 768, sessao: cena.sessao, local: cena.local, inicio: cena.inicio, browserContextId: await chrome.contexto(), ...extra }); await p.ir(cena.url); return p; }
await Promise.all(TAM.map(async ([w, h]) => {
  for (const [nome, cena] of CENAS) {
    const p = await abrir(cena, w, h); let abriu = (await p.esperar(cena.ver, 45_000)) !== null;
    for (const t of cena.passos ?? []) if (abriu) { await sleep(300); abriu = !!(await p.ev(clicar(t))); }
    if (abriu && cena.fim) abriu = (await p.esperar(cena.fim, 15_000)) !== null;
    prova(abriu, `${nome} ${w} px · abre`, abriu ? '' : (await p.ev(`document.body.innerText.slice(0,120)`)));
    if (abriu) await examinar(p, nome, w, h, cena); else await p.foto(path.join(OUT, `${nome}-${w}-nao-abriu.jpg`)); await p.fechar();
  }
}));

/* ── RENOVAR, do princípio ao fim: escolhe o plano, vê a conta, envia o comprovativo, é aprovado e volta a entrar ── */
const planos = (await ok('GET', '/public/landing')).plans; const alvo = planos.find((p) => p.priceKz > 0 && p.tier !== 'STARTER') ?? planos.find((p) => p.priceKz > 0);
await ok('POST', '/super-admin/subscriptions/banks', { token: dono, body: { bankName: 'Banco de Ensaio', accountHolder: 'LPS Vendas (QA)', iban: process.env.QA_IBAN ?? 'AO79004000000000000010165' } });
for (const [w, h] of [...TAM].reverse()) { // o telemóvel no fim: é ele que envia e fica renovado
  const p = await abrir({ url: WEB, sessao: sessao(acabou) }, w, h); await p.esperar(`document.querySelector('.va-title')`, 45_000); await p.ev(clicar('Renovar plano'));
  prova((await p.esperar(`document.querySelectorAll('.va-plans label').length>1&&document.querySelector('.va-bank')`, 15_000)) !== null, `renovar ${w} px · mostra os planos e a conta para transferir`);
  await p.ev(`(()=>{const l=[...document.querySelectorAll('.va-plans label')].find(l=>l.textContent.includes(${JSON.stringify(alvo.name)}));l.querySelector('input').click()})()`); await examinar(p, 'renovar', w, h);
  if (w !== 360) { await p.fechar(); continue; }
  const semFicheiro = await p.ev(`(async()=>{document.querySelector('.va-pay').requestSubmit();await new Promise(r=>setTimeout(r,500));return document.querySelector('.va-error')?.textContent})()`); prova(/comprovativo/.test(semFicheiro ?? ''), 'renovar · sem comprovativo diz o que falta', semFicheiro);
  await p.ev(`(()=>{const i=document.querySelector('#va-paid');i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'15.000,50');i.dispatchEvent(new Event('input',{bubbles:true}));
    const d=new DataTransfer();d.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])],'comprovativo.png',{type:'image/png'}));const f=document.querySelector('.va-file input');f.files=d.files;f.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await p.esperar(`/comprovativo\\.png/.test(document.querySelector('.va-file')?.textContent)`, 10_000); await sleep(1200); await p.ev(clicar('Enviar comprovativo'));
  prova((await p.esperar(`/Renovação em aprovação/.test(document.querySelector('.va-title')?.textContent)`, 20_000)) !== null, 'renovar · o comprovativo segue e fica à espera', await p.ev(`document.querySelector('.va-error')?.textContent??''`));
  const linha = (await ok('GET', '/super-admin/subscriptions', { token: dono })).find((s) => s.companyId === acabou.id && s.status === 'IN_REVIEW'); const det = linha && await ok('GET', `/super-admin/subscriptions/${linha.id}`, { token: dono });
  prova(linha?.planId === alvo.id, 'renovar · o Super Admin recebe o plano escolhido', linha?.planId); prova(det?.payments?.[0]?.amountKz === 15000 && /15\D?000,50 Kz/.test(det.payments[0].note ?? ''), 'renovar · «15.000,50» chega como quinze mil, com os cêntimos na nota', `${det?.payments?.[0]?.amountKz} · ${det?.payments?.[0]?.note}`);
  await p.ev(`(()=>{const i=document.querySelector('#pa-msg');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'Bom dia, já enviei.');i.dispatchEvent(new Event('input',{bubbles:true}));i.form.requestSubmit()})()`);
  prova((await p.esperar(`/já enviei/.test(document.querySelector('.pa-chat')?.textContent)`, 10_000)) !== null, 'renovar · a mensagem ao administrador segue');
  for (const [a, b] of TAM) { await p.tamanho(a, b, a < 768); await examinar(p, 'a-espera', a, b); }
  await call('PATCH', `/super-admin/subscriptions/${linha?.id}/review`, { token: dono, body: { decision: 'APPROVE' } });
  prova((await p.esperar(`document.querySelector('.admin .content')`, 45_000, 500)) !== null, 'renovar · aprovado, o painel abre sozinho'); prova((await estado()).expired === false, 'renovar · o plano volta a estar em dia'); await p.fechar();
}
await c.end(); await chrome.fechar();
fs.writeFileSync('qa/out/visual/entrada.md', `## Ecrãs de entrada e de aviso: ${n - mal}/${n} provas\n${linhas.join('\n')}\n`); console.log(`${n - mal}/${n}`); process.exit(mal ? 1 : 0);
