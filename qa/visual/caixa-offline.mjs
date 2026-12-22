/**
 * CAIXA SEM INTERNET — a caixa verdadeira (modo app instalada) no Chrome: vende com a rede cortada,
 * fecha e reabre sem rede, a ligação volta e tudo sobe uma só vez, mesmo com a resposta do servidor
 * perdida a meio. No fim compara vendas, valores e stock com a base de dados.
 *
 * Uso: node qa/visual/caixa-offline.mjs   (depois de seed-empresa)
 */
import fs from 'node:fs';
import path from 'node:path';
import { API, call, db, ok, Report, sleep } from '../lib.mjs';
import { abrirChrome } from './chrome.mjs';

const OUT = path.resolve('qa/out/visual/offline'); fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')); const POS = process.env.QA_POS ?? 'http://localhost:5174';
const R = new Report('caixa-offline'); const c = await db(S.A.schema);
const codigo = (await c.query(`SELECT code FROM nexus_public.companies WHERE "schemaName" = $1`, [S.A.schema])).rows[0].code;
const l = await ok('POST', '/auth/login', { body: { email: 'gerente-sup1@grupo-kwanza.qa.test', password: S.pass } }); const t = l.tokens ?? l;
if (!(await call('GET', '/cashbox/session/current', { token: t.accessToken })).body?.id) await ok('POST', '/cashbox/session/open', { token: t.accessToken, body: { openingFloat: 10000 } });
const faturas = async () => (await c.query(`SELECT id, number, gross_total::float AS t FROM invoices WHERE created_at >= $1 ORDER BY created_at`, [inicio])).rows;
const stock = async () => Object.fromEntries((await c.query(`SELECT p.name AS n, COALESCE(SUM(s.quantity),0)::float AS q FROM products p LEFT JOIN stock_items s ON s.product_id = p.id GROUP BY p.id, p.name`)).rows.map((r) => [r.n, r.q]));
const inicio = (await c.query('SELECT now() AS n')).rows[0].n; const antes = await stock();

const chrome = await abrirChrome();
const cx = await chrome.pagina({ w: 1366, h: 768, sessao: { 'nexus.pos.access': t.accessToken, 'nexus.pos.refresh': t.refreshToken, 'lps.phoneLater': '1' }, local: { 'nexus.pos.company': codigo }, inicio: 'window.__NDOMBAXI_NATIVE__=true;', browserContextId: await chrome.contexto() });
const rede = (ligada) => cx.s('Network.setBlockedURLs', { urls: ligada ? [] : [`${API}/*`, `${API.replace('127.0.0.1', 'localhost')}/*`] });
await cx.ir(`${POS}/`); const pronta = `document.querySelectorAll('button.vtile:not([disabled])').length>5&&!document.querySelector('.vclosed')`;
R.check('OF-1', 'a caixa abre com internet e guarda o catálogo', await cx.esperar(pronta, 40_000) !== null); await sleep(4000); // memória interna
const vendido = {}; const valores = []; const num = (s) => Number(String(s ?? '').replace(/[^\d,]/g, '').replace(',', '.'));
/** Uma venda pela interface: dois produtos, finalizar, emitir, fechar o talão. */
async function vender(n) {
  const nomes = await cx.ev(`(()=>{const b=[...document.querySelectorAll('button.vtile:not([disabled])')];return [${n % 5},${(n % 5) + 5}].map((i)=>{const x=b[i];x.click();return x.querySelector('b,.vt-name,.nm')?.textContent??x.textContent})})()`);
  await sleep(150); const linhas = await cx.ev(`[...document.querySelectorAll('.vline .vl-name,.vline-main .vl-name')].map((e)=>e.firstChild.textContent.trim())`);
  const total = num(await cx.ev(`document.querySelector('.vtotal b')?.textContent`)); const t0 = Date.now();
  await cx.ev(`document.querySelector('.vfinal').click()`); if (await cx.esperar(`document.querySelector('.vfin-emit:not([disabled])')`, 5000) === null) return null;
  await cx.ev(`document.querySelector('.vfin-emit').click()`); if (await cx.esperar(`document.querySelector('.receipt-layer')`, 12_000) === null) return null;
  const ms = Date.now() - t0; const provisorio = await cx.ev(`/provis[óo]ri/i.test(document.querySelector('.receipt-layer').innerText)`);
  if (!fs.existsSync(path.join(OUT, 'talao.jpg'))) await cx.foto(path.join(OUT, 'talao.jpg'));
  await cx.ev(`document.querySelector('.receipt-layer').click()`); await cx.esperar(`!document.querySelector('.receipt-layer')`, 3000);
  valores.push(total); for (const x of (linhas?.length ? linhas : nomes)) vendido[x] = (vendido[x] ?? 0) + 1;
  return { ms, provisorio, total };
}
const pendentes = async () => { await cx.ev(`[...document.querySelectorAll('.vtop-m:not(.vtop-m-mob) > button')].find((b)=>b.textContent.includes('Documentos')).click()`); await sleep(250); const x = await cx.ev(`/Por enviar \\((\\d+)\\)/.exec(document.querySelector('.vtop-drop')?.innerText??'')?.[1]??'0'`); await cx.ev(`document.body.click()`); await cx.ev(`[...document.querySelectorAll('.vtop-m:not(.vtop-m-mob) > button.on')].forEach((b)=>b.click())`); return Number(x); };

/* 1 · A internet cai */
await rede(false); const v = []; for (let i = 0; i < 5; i++) v.push(await vender(i));
R.check('OF-2', '5 vendas seguidas sem internet, com talão provisório', v.every((x) => x?.provisorio), v.map((x) => (x ? `${x.ms} ms` : 'FALHOU')).join(', '));
await sleep(500); const p1 = await pendentes(); R.check('OF-3', 'a caixa diz quantas estão por enviar', p1 === 5, p1);
R.check('OF-4', 'nada chegou ao servidor entretanto', (await faturas()).length === 0, (await faturas()).length);

/* 2 · Desliga e volta a ligar o computador, ainda sem internet */
await cx.ir('about:blank'); await cx.ir(`${POS}/`); const reabriu = await cx.esperar(pronta, 40_000);
R.check('OF-5', 'reabre sem internet, com os produtos e o turno', reabriu !== null, `${reabriu} ms`); await cx.foto(path.join(OUT, 'reaberta-sem-rede.jpg'));
const p2 = reabriu === null ? -1 : await pendentes(); R.check('OF-6', 'as 5 vendas continuam guardadas', p2 === 5, p2);
const v6 = reabriu === null ? null : await vender(5); R.check('OF-7', 'e continua a vender', !!v6?.provisorio, v6 ? `${v6.ms} ms` : 'FALHOU');

/* 3 · A ligação volta, mas a primeira resposta perde-se pelo caminho */
let perdidas = 0; cx.quando('Fetch.requestPaused', (e) => { const perder = perdidas < 1 && e.request.method === 'POST' && e.responseStatusCode >= 200 && e.responseStatusCode < 300; if (perder) perdidas++; void cx.s(perder ? 'Fetch.failRequest' : 'Fetch.continueRequest', perder ? { requestId: e.requestId, errorReason: 'ConnectionReset' } : { requestId: e.requestId }); });
await cx.s('Fetch.enable', { patterns: [{ urlPattern: '*/pos/invoices*', requestStage: 'Response' }] });
const t1 = Date.now(); await rede(true); let f = []; for (let i = 0; i < 120 && f.length < 6; i++) { await sleep(500); f = await faturas(); } const subiu = Date.now() - t1;
await sleep(6000); f = await faturas();
R.check('OF-8', 'as 6 vendas sobem sozinhas', f.length >= 6, `${f.length} em ${(subiu / 1000).toFixed(1)} s`);
R.check('OF-9', 'mesmo com uma resposta perdida, nenhuma se repete', f.length === 6 && perdidas === 1, `${f.length} faturas, ${perdidas} resposta perdida`);
R.check('OF-10', 'os números fiscais são únicos', new Set(f.map((x) => x.number)).size === f.length, f.map((x) => x.number).join(', '));
const soma = (a) => Math.round(a.reduce((x, y) => x + y, 0) * 100) / 100; R.check('OF-11', 'o valor é o que a caixa mostrou', soma(f.map((x) => x.t)) === soma(valores), `${soma(f.map((x) => x.t))} / ${soma(valores)}`);
const depois = await stock(); const errados = Object.entries(vendido).filter(([n, q]) => n in antes && Math.abs(antes[n] - depois[n] - q) > 0.001).map(([n, q]) => `${n}: saiu ${antes[n] - depois[n]}, vendido ${q}`);
R.check('OF-12', 'o stock desceu exatamente o que se vendeu', !errados.length && Object.keys(vendido).some((n) => n in antes), errados.join('; ') || `${Object.keys(vendido).length} produtos`);
const p3 = await pendentes(); R.check('OF-13', 'nada fica por enviar', p3 === 0, p3);
const v7 = await vender(6); await sleep(1500); R.check('OF-14', 'com internet volta à fatura normal', !!v7 && !v7.provisorio && (await faturas()).length === 7, `${(await faturas()).length}`);
R.check('OF-15', 'sem erros de programa', !cx.erros.length, cx.erros.slice(0, 2).join(' | '));

await chrome.fechar(); await c.end(); const s = R.summary();
fs.writeFileSync('qa/out/visual/offline.json', JSON.stringify(s, null, 1));
fs.writeFileSync('qa/out/visual/offline.md', [`## Caixa sem internet: ${s.passed}/${s.total} provas passaram`, '', ...s.rows.map((r) => `- ${r.pass ? '✅' : '❌'} ${r.id} ${r.desc}${r.evidence ? ` — ${r.evidence}` : ''}`)].join('\n'));
process.exit(s.failed ? 1 : 0);
