/**
 * QA — OS RELATÓRIOS BATEM CERTO COM O QUE SE VENDEU (API e base locais, nunca produção).
 *
 * Um dia com tudo o que costuma estragar contas: venda paga em dinheiro e cartão, devolução de um artigo, venda mista anulada,
 * venda fiada com parte paga e parte devolvida, e fiada anulada. No fim:
 *   RL-TURNO  o fecho do turno mostra os artigos vendidos (sem os contar a dobrar na venda mista) e o dinheiro certo
 *   RL-*      cada relatório do painel, da contabilidade, das comissões e do fluxo de caixa dá o mesmo total (ver relatorios.mjs)
 *   RL-SAFT   o SAF-T do mês não desconta duas vezes a venda anulada
 * Uso: node qa/relatorios-certos.mjs     Saída: qa/out/relatorios-certos.json
 */
import fs from 'node:fs';
import { call, ok, db, uuid, Report, round2 } from './lib.mjs';
import { cruzaRelatorios } from './relatorios.mjs';

process.on('uncaughtException', (e) => { console.error('FAIL ', e?.message ?? e); process.exit(1); });
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')), R = new Report('relatorios-certos');
const mail = (n) => `${n}@grupo-kwanza.qa.test`, entra = async (n) => (await ok('POST', '/auth/login/staff', { body: { email: mail(n), pin: S.users[mail(n)].pin } })).accessToken;

const c = await db(S.A.schema), dono = S.A.token, caixa = await entra('caixa1'), gerente = await entra('gerente-sup1');
const ja = await call('GET', '/cashbox/session/current', { token: caixa }); if (ja.body?.id) await call('POST', '/cashbox/session/close', { token: caixa, body: { countedCash: 0 } });
await ok('POST', '/cashbox/session/open', { token: caixa, body: { openingFloat: 1000, deviceKey: `qa-rl-${uuid()}` } });
const [a, b] = S.products.slice(6, 8).map((x) => x.code); let gaveta = 1000; const vendidos = {};
const vende = async (linhas, paga) => {
  const lines = linhas.map(([productCode, quantity]) => ({ productCode, quantity }));
  if (paga === 'misto') { // para saber o total, pergunta-se primeiro com um pagamento que não chega
    const nao = await call('POST', '/pos/invoices', { token: caixa, body: { lines, payments: [{ type: 'CASH', amount: 1 }, { type: 'CARD', amount: 1 }], clientOpId: uuid() } }), total = Number(/total da venda \(([\d.]+)\)/.exec(nao.body?.message ?? '')?.[1]), cash = round2(total * 0.4);
    paga = { payments: [{ type: 'CASH', amount: cash }, { type: 'CARD', amount: round2(total - cash) }], cash };
  }
  const { cash, ...corpo } = paga, v = await ok('POST', '/pos/invoices', { token: caixa, body: { lines, clientOpId: uuid(), ...corpo } });
  for (const [x, n] of linhas) vendidos[x] = (vendidos[x] ?? 0) + n;
  gaveta = round2(gaveta + (cash ?? (corpo.paymentType === 'CASH' ? Number(v.grossTotal) : 0))); return { ...v, cash };
};
const devolve = (v, x, n) => ok('POST', `/pos/invoices/${v.id}/return`, { token: gerente, body: { items: [{ productCode: x, quantity: n }], reason: 'QA', clientOpId: uuid() } }), anula = (v) => ok('POST', `/pos/invoices/${v.id}/cancel`, { token: gerente, body: { reason: 'QA' } });

await vende([[a, 1]], { paymentType: 'CASH' });
const parte = await vende([[a, 3], [b, 2]], { paymentType: 'CASH' }); gaveta = round2(gaveta - Number((await devolve(parte, a, 1)).refundTotal));
await vende([[a, 1], [b, 1]], 'misto');
const mista = await vende([[a, 2], [b, 1]], 'misto'); await anula(mista); gaveta = round2(gaveta - mista.cash);
await anula(await vende([[b, 1]], { paymentType: 'CARD' }));
const cliente = (await ok('POST', '/pos/customers', { token: caixa, body: { name: 'Cliente dos relatórios', phone: `9${String(Date.now()).slice(-8)}` } })).id;
const fiada = await vende([[a, 2], [b, 2]], { paymentType: 'CREDIT', customerId: cliente }), conta = (await c.query('SELECT id FROM receivables WHERE invoice_id = $1', [fiada.id])).rows[0];
if (conta) await ok('POST', `/receivables/${conta.id}/payment`, { token: gerente, body: { amount: round2(Number(fiada.grossTotal) / 4), method: 'TRANSFER' } });
await devolve(fiada, a, 1); await anula(await vende([[a, 1]], { paymentType: 'CREDIT', customerId: cliente }));

const fecho = await ok('POST', '/cashbox/session/close', { token: caixa, body: { countedCash: gaveta } });
R.check('RL-TURNO-1', 'a caixa fecha certa com vendas mistas anuladas', Math.abs(Number(fecho.difference ?? 0)) < 0.01, `contado ${gaveta}, diferença ${fecho.difference}`);
const lista = fecho.products ?? fecho.productsSold ?? [], qt = (x) => Number(lista.find((l) => (l.product_code ?? l.productCode ?? l.code) === x)?.qty ?? NaN);
R.check('RL-TURNO-2', 'o fecho não conta os artigos da venda mista a dobrar', qt(a) === vendidos[a] && qt(b) === vendidos[b], `vendidos ${JSON.stringify(vendidos)}, no fecho ${qt(a)} e ${qt(b)}`);

let n = 0; const q = async (sql) => (await c.query(sql)).rows;
const t = await cruzaRelatorios({ q, S: `"${S.A.schema}"`,
  get: async (url) => { const r = await call('GET', url, { token: dono }); if (r.status >= 300) { R.check(`RL-${++n}`, `responde: ${url}`, false, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`); return null; } return r.body; },
  confere: (nome, certo, visto, folga = 0.02) => R.check(`RL-${++n}`, nome.replace(/: .*/, ' certo'), Math.abs(Number(certo) - Number(visto)) <= folga, `devia ser ${certo}, mostra ${visto}`),
  exige: (nome, bom, ex) => R.check(`RL-${++n}`, nome.replace(/: .*/, ' certa'), bom, ex) });

// SAF-T do mês: crédito − débito = o que se vendeu sem IVA (só documentos do próprio LPS).
const hoje = new Date(Date.now() + 3_600_000), ano = hoje.getUTCFullYear(), mes = hoje.getUTCMonth() + 1;
const xml = String((await call('GET', `/pos/saft?year=${ano}&month=${mes}`, { token: dono })).body), num = (k) => Number(new RegExp(`<${k}>([\\d.]+)</${k}>`).exec(xml)?.[1] ?? NaN);
const m = (await c.query(`SELECT ((SELECT COALESCE(SUM(net_total), 0) FROM invoices WHERE doc_type IN ('FT','FS') AND status = 'N' AND to_char(invoice_date, 'YYYY-MM') = $1) - (SELECT COALESCE(SUM(nc.net_total), 0) FROM invoices nc JOIN invoices o ON o.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND o.status = 'N' AND to_char(nc.invoice_date, 'YYYY-MM') = $1))::float AS v`, [`${ano}-${String(mes).padStart(2, '0')}`])).rows[0].v;
R.check('RL-SAFT', 'o SAF-T não desconta duas vezes a venda anulada', Math.abs(round2(num('TotalCredit') - num('TotalDebit')) - m) < 0.05, `crédito ${num('TotalCredit')} − débito ${num('TotalDebit')}, vendido ${m} (total com IVA ${t.bruto})`);
await c.end();
const sum = R.summary(); fs.mkdirSync('qa/out', { recursive: true }); fs.writeFileSync('qa/out/relatorios-certos.json', JSON.stringify(sum, null, 2));
console.log(`\n${sum.passed}/${sum.total} PASS`); process.exit(sum.failed ? 1 : 0);
