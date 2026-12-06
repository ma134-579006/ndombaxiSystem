/**
 * Fase C — matemática das faturas. Oráculo INDEPENDENTE em inteiros (BigInt):
 *   net_linha  = ROUND_HALF_UP(qtd × preço × (1 − desconto), 2)
 *   iva_linha  = ROUND_HALF_UP(net_linha × taxa / 100, 2)
 *   bruto      = net + iva ; totais = soma das linhas (por taxa e global)
 * Compara com o motor (`computeInvoice` de @nexus/agt-xml) em casos fixos e
 * 20 000 casos aleatórios, e depois com faturas REAIS emitidas pela API (BD).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { S, call, ok, db, roleTokens, ensureShift, Results } from './common.mjs';

const require = createRequire(path.resolve('apps/api/package.json'));
const agt = require('@nexus/agt-xml');
const R = new Results('c-matematica-faturas');

// ── Oráculo decimal exato ─────────────────────────────────────
const dec = (x) => { // string/number → { m: BigInt, s: casas }
  const t = typeof x === 'string' ? x : (Number.isInteger(x) ? String(x) : x.toFixed(10).replace(/0+$/, '').replace(/\.$/, ''));
  const neg = t.startsWith('-'); const [i, f = ''] = t.replace('-', '').split('.');
  return { m: BigInt(i + f) * (neg ? -1n : 1n), s: f.length };
};
const roundHalfUp = (m, s) => { // valor m·10^-s → cêntimos (BigInt)
  if (s <= 2) return m * 10n ** BigInt(2 - s);
  const d = 10n ** BigInt(s - 2); const neg = m < 0n; const a = neg ? -m : m;
  const c = (a * 2n + d) / (2n * d); return neg ? -c : c;
};
const RATE = { NOR: 14n, INT: 7n, RED: 5n, ISE: 0n, OUT: 0n };
function oracleLine(q, p, d, code) {
  const Q = dec(q), P = dec(p), D = dec(d ?? 0);
  const one = 10n ** BigInt(D.s);
  const m = Q.m * P.m * (one - D.m);
  const net = roundHalfUp(m, Q.s + P.s + D.s);
  const iva = roundHalfUp(net * RATE[code], 4); // net(cent)·taxa/100 → s=2+2
  return { net, iva, gross: net + iva };
}
function oracle(lines) {
  const ls = lines.map((l) => oracleLine(l.quantity, l.unitPrice, l.discountRate, l.ivaCode));
  const net = ls.reduce((a, l) => a + l.net, 0n), iva = ls.reduce((a, l) => a + l.iva, 0n);
  return { lines: ls, net, iva, gross: net + iva };
}
const cents = (n) => BigInt(Math.round(Number(n) * 100));
const engine = (lines) => agt.computeInvoice(lines.map((l, i) => ({ productCode: `P${i}`, description: 'x', exemptionReason: ['ISE', 'OUT'].includes(l.ivaCode) ? 'M10' : undefined, ...l })));
function same(lines) {
  const o = oracle(lines); const e = engine(lines);
  const bad = e.lines.findIndex((l, i) => cents(l.netAmount) !== o.lines[i].net || cents(l.ivaAmount) !== o.lines[i].iva || cents(l.grossAmount) !== o.lines[i].gross);
  const tot = cents(e.totals.netTotal) === o.net && cents(e.totals.ivaTotal) === o.iva && cents(e.totals.grossTotal) === o.gross;
  return { ok: bad < 0 && tot, o, e };
}
const fmt = (c) => (Number(c) / 100).toFixed(2);

// ── Casos fixos ───────────────────────────────────────────────
const fixed = [
  ['C-01', 'qtd × preço simples', [{ quantity: 3, unitPrice: 158, ivaCode: 'NOR' }]],
  ['C-02', '0,1 + 0,2 (duas linhas)', [{ quantity: 1, unitPrice: 0.1, ivaCode: 'ISE' }, { quantity: 1, unitPrice: 0.2, ivaCode: 'ISE' }]],
  ['C-03', '0,01 com IVA 14 % (IVA 0,0014 → 0,00)', [{ quantity: 1, unitPrice: 0.01, ivaCode: 'NOR' }]],
  ['C-04', 'meio cêntimo exato 12 × 11828,65 × 0,875', [{ quantity: 12, unitPrice: 11828.65, discountRate: 0.125, ivaCode: 'NOR' }]],
  ['C-05', 'IVA a meio cêntimo (net 0,25 × 14 % = 0,035)', [{ quantity: 1, unitPrice: 0.25, ivaCode: 'NOR' }]],
  ['C-06', 'desconto 99,99 %', [{ quantity: 1, unitPrice: 1000, discountRate: 0.9999, ivaCode: 'NOR' }]],
  ['C-07', 'quantidade fracionária 0,333 kg', [{ quantity: 0.333, unitPrice: 2999.99, ivaCode: 'NOR' }]],
  ['C-08', 'valor grande 99 999 999 × 9 999,99', [{ quantity: 99999999, unitPrice: 9999.99, ivaCode: 'NOR' }]],
  ['C-09', 'taxas mistas 14/7/5/ISE/OUT', [
    { quantity: 2, unitPrice: 199.99, ivaCode: 'NOR' }, { quantity: 1, unitPrice: 55.55, ivaCode: 'INT' },
    { quantity: 3, unitPrice: 33.33, ivaCode: 'RED' }, { quantity: 1, unitPrice: 100, ivaCode: 'ISE' }, { quantity: 1, unitPrice: 7.77, ivaCode: 'OUT' }]],
  ['C-10', '1000 linhas de 0,07 (acumulação em float)', Array.from({ length: 1000 }, () => ({ quantity: 1, unitPrice: 0.07, ivaCode: 'NOR' }))],
  ['C-11', 'preço 0 (oferta)', [{ quantity: 1, unitPrice: 0, ivaCode: 'NOR' }]],
];
for (const [id, d, lines] of fixed) {
  const r = same(lines);
  R.check(id, d, r.ok, `motor: net=${r.e.totals.netTotal} iva=${r.e.totals.ivaTotal} bruto=${r.e.totals.grossTotal} | oráculo: ${fmt(r.o.net)}/${fmt(r.o.iva)}/${fmt(r.o.gross)}`);
}
// Entradas inválidas → erro.
for (const [id, d, l] of [
  ['C-20', 'desconto 100 % recusado', { quantity: 1, unitPrice: 10, discountRate: 1, ivaCode: 'NOR' }],
  ['C-21', 'desconto > 100 % recusado', { quantity: 1, unitPrice: 10, discountRate: 1.5, ivaCode: 'NOR' }],
  ['C-22', 'desconto negativo recusado', { quantity: 1, unitPrice: 10, discountRate: -0.1, ivaCode: 'NOR' }],
  ['C-23', 'quantidade 0 recusada', { quantity: 0, unitPrice: 10, ivaCode: 'NOR' }],
  ['C-24', 'preço negativo recusado', { quantity: 1, unitPrice: -10, ivaCode: 'NOR' }],
  ['C-25', 'ISE sem motivo de isenção recusado', { quantity: 1, unitPrice: 10, ivaCode: 'ISE', exemptionReason: undefined }],
]) {
  let threw = false;
  try { agt.computeInvoice([{ productCode: 'X', description: 'x', ...l }]); } catch { threw = true; }
  R.check(id, d, threw, threw ? 'lançou erro' : 'ACEITE');
}

// ── Fuzz 20 000 faturas aleatórias ────────────────────────────
let seed = 20261206;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const codes = ['NOR', 'NOR', 'NOR', 'INT', 'RED', 'ISE', 'OUT'];
let fails = 0; let firstFail = '';
for (let i = 0; i < 20000; i++) {
  const n = 1 + Math.floor(rnd() * 8);
  const lines = Array.from({ length: n }, () => ({
    quantity: rnd() < 0.7 ? 1 + Math.floor(rnd() * 50) : Math.round((0.001 + rnd() * 20) * 1000) / 1000,
    unitPrice: Math.round(rnd() * (rnd() < 0.1 ? 5_000_000 : 50_000) * 100) / 100,
    discountRate: rnd() < 0.4 ? Math.round(rnd() * 9999) / 10000 : 0,
    ivaCode: codes[Math.floor(rnd() * codes.length)],
  }));
  const r = same(lines);
  if (!r.ok) { fails++; if (!firstFail) firstFail = JSON.stringify(lines).slice(0, 300); }
}
R.check('C-30', '20 000 faturas aleatórias: motor = oráculo decimal (ao cêntimo)', fails === 0, `${fails} divergências ${firstFail}`);

// ── Faturas REAIS emitidas pela API vs oráculo ────────────────
const T = await roleTokens();
await ensureShift(T.SHIFT_SUPERVISOR);
const prods = S.products.slice(20, 26);
const lines = prods.map((p, i) => ({ productCode: p.code, quantity: [1, 2, 3, 0.5, 7, 1.25][i], ...(i % 2 ? { discountRate: [0.1, 0.125, 0.3333][i % 3] } : {}) }));
const inv = await call('POST', '/pos/invoices', { token: T.SHIFT_SUPERVISOR, body: { lines, paymentType: 'CARD' } });
R.check('C-40', 'venda com descontos de linha (supervisor) emitida', inv.status === 201, `${inv.status} ${JSON.stringify(inv.body).slice(0, 160)}`);
if (inv.status === 201) {
  const c = await db(S.A.schema);
  const items = (await c.query('SELECT quantity, unit_price, discount_rate, iva_code, net_amount, iva_amount, gross_amount FROM invoice_items WHERE invoice_id=$1 ORDER BY line_no', [inv.body.id]).catch(() => c.query('SELECT quantity, unit_price, discount_rate, iva_code, net_amount, iva_amount, gross_amount FROM invoice_items WHERE invoice_id=$1', [inv.body.id]))).rows;
  const head = (await c.query('SELECT net_total, iva_total, gross_total FROM invoices WHERE id=$1', [inv.body.id])).rows[0];
  await c.end();
  const o = oracle(items.map((it) => ({ quantity: it.quantity, unitPrice: it.unit_price, discountRate: it.discount_rate, ivaCode: it.iva_code })));
  const linesOk = items.every((it, i) => cents(it.net_amount) === o.lines[i].net && cents(it.iva_amount) === o.lines[i].iva && cents(it.gross_amount) === o.lines[i].gross);
  R.check('C-41', 'linhas gravadas na BD = oráculo', linesOk, JSON.stringify(items.map((x) => [x.quantity, x.unit_price, x.discount_rate, x.net_amount, x.iva_amount])).slice(0, 300));
  R.check('C-42', 'cabeçalho (net/iva/bruto) = soma das linhas = oráculo', cents(head.net_total) === o.net && cents(head.iva_total) === o.iva && cents(head.gross_total) === o.gross,
    `BD ${head.net_total}/${head.iva_total}/${head.gross_total} oráculo ${fmt(o.net)}/${fmt(o.iva)}/${fmt(o.gross)}`);
  // Preço do produto na BD = preço da linha (servidor não usou preço do cliente).
  const pr = prods.every((p, i) => Math.abs(Number(items[i].unit_price) - p.price) < 0.005);
  R.check('C-43', 'preço unitário da linha = preço do produto no servidor', pr, '');
}
// Valor extremo pela API: não pode dar 500.
const big = await ok('POST', '/pos/products', { token: T.COMPANY_ADMIN, body: { code: `BIG${Date.now() % 1e7}`, name: 'Serviço caro', ivaCode: 'NOR', unitPrice: 99_999_999.99, costPrice: 0, stockQty: 0, trackStock: false } }).catch((e) => ({ err: e.message }));
if (big.id) {
  const r = await call('POST', '/pos/invoices', { token: T.SHIFT_SUPERVISOR, body: { lines: [{ productCode: big.code, quantity: 99_999 }], paymentType: 'CARD' } });
  R.check('C-44', 'total acima de numeric(14,2) → 4xx (nunca 500)', r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
}
R.save();
