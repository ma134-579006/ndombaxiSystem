/**
 * Fase C — fecho de caixa (esperado vs contado), stock (venda desconta 1×,
 * anulação/devolução repõe 1×, transferência), e vendas simultâneas do último artigo.
 */
import { S, call, ok, db, login, uuid, stockOf, Results } from './common.mjs';

const R = new Results('c-caixa-stock');
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// ── 1. Turno completo com movimentos conhecidos ──────────────
const cx = await login('caixa3@grupo-kwanza.qa.test'); // SUP3
const ger = await login('admin@grupo-kwanza.qa.test');
const cur = await call('GET', '/cashbox/session/current', { token: cx });
if (cur.body?.id) await call('POST', '/cashbox/session/close', { token: cx, body: { countedCash: 0 } });
await ok('POST', '/cashbox/session/open', { token: cx, body: { openingFloat: 5000 } });
const P = S.products.filter((p) => p.iva === 'NOR')[15];
const sale = (q, extra) => ok('POST', '/pos/invoices', { token: cx, body: { lines: [{ productCode: P.code, quantity: q }], ...extra } });
const s1 = await sale(2, { paymentType: 'CASH', tendered: 10000 });
const s2 = await sale(1, { paymentType: 'CARD' });
const s3 = await sale(3, { payments: [{ type: 'CASH', amount: 100 }, { type: 'CARD', amount: round2(P.price * 3 * 1.14 - 100) }], tendered: 100 });
await ok('POST', '/cashbox/session/movement', { token: cx, body: { type: 'CASH_IN', amount: 1000 } });
await ok('POST', '/cashbox/session/movement', { token: cx, body: { type: 'CASH_OUT', amount: 2500.5 } });
// Devolução parcial de 1 un. da venda s1 (numerário) por supervisor... caixa não pode; usa admin.
const ret = await call('POST', `/pos/invoices/${s1.id}/return`, { token: ger, body: { items: [{ productCode: P.code, quantity: 1 }], reason: 'devolução parcial QA' } });
R.check('C-CX-00', 'devolução parcial aceite', ret.status < 300, `${ret.status} ${JSON.stringify(ret.body).slice(0, 160)}`);
const refund = ret.status < 300 ? Number(ret.body.refundTotal ?? 0) : 0;
// A NC do admin entra no turno do CAIXA (onde está o dinheiro)? Lemos o que ficou na BD.
const c = await db(S.A.schema);
const sess = (await c.query("SELECT id FROM cash_sessions WHERE opened_by=(SELECT id FROM users WHERE email='caixa3@grupo-kwanza.qa.test') AND closed_at IS NULL")).rows[0];
const mv = (await c.query('SELECT type, payment_type, amount FROM cash_movements WHERE session_id=$1', [sess.id])).rows;
const refundInSession = mv.filter((m) => m.type === 'REFUND' && (m.payment_type ?? 'CASH') === 'CASH').reduce((a, m) => a + Number(m.amount), 0);
const expected = round2(5000 + Number(s1.grossTotal) + 100 + 1000 - 2500.5 - refundInSession);
const close = await ok('POST', '/cashbox/session/close', { token: cx, body: { countedCash: expected - 0.01 } });
const exp = Number(close.expected ?? close.expectedCash ?? close.summary?.expected);
const diff = Number(close.difference ?? close.summary?.difference);
R.check('C-CX-01', 'esperado = fundo + vendas numerário + reforço − sangria − reembolsos numerário', Math.abs(exp - expected) < 0.005,
  `API=${exp} oráculo=${expected} (s1=${s1.grossTotal}, parte numerário mista=100, refund turno=${refundInSession}, refund NC=${refund}) mov=${JSON.stringify(mv)}`);
R.check('C-CX-02', 'diferença = contado − esperado = −0,01 (QUEBRA)', Math.abs(diff + 0.01) < 0.005 && /QUEBRA/.test(JSON.stringify(close)), `diff=${diff} ${JSON.stringify(close).slice(0, 200)}`);
R.check('C-CX-03', 'reembolso da devolução em numerário saiu do turno onde a venda entrou', Math.abs(refundInSession - refund) < 0.005, `refund NC=${refund} no turno=${refundInSession}`);

// ── 2. Stock: venda desconta 1×, anulação repõe 1×, devolução parcial repõe só o devolvido ─
const g3 = S.stores.SUP3;
await ok('POST', '/cashbox/session/open', { token: cx, body: { openingFloat: 0 } });
const Q = S.products.filter((p) => p.iva === 'NOR')[16];
const st0 = await stockOf(S.A.schema, Q.id, g3);
const v = await ok('POST', '/pos/invoices', { token: cx, body: { lines: [{ productCode: Q.code, quantity: 4 }], paymentType: 'CARD', clientOpId: uuid() } });
const st1 = await stockOf(S.A.schema, Q.id, g3);
R.check('C-ST-01', 'venda de 4 desconta exatamente 4 (loja e global)', st0.store - st1.store === 4 && st0.global - st1.global === 4, `antes=${JSON.stringify(st0)} depois=${JSON.stringify(st1)}`);
// Reenvio idempotente (mesmo clientOpId) não desconta 2×.
const opId = uuid();
const v2a = await ok('POST', '/pos/invoices', { token: cx, body: { lines: [{ productCode: Q.code, quantity: 1 }], paymentType: 'CARD', clientOpId: opId } });
const v2b = await call('POST', '/pos/invoices', { token: cx, body: { lines: [{ productCode: Q.code, quantity: 1 }], paymentType: 'CARD', clientOpId: opId } });
const st2 = await stockOf(S.A.schema, Q.id, g3);
R.check('C-ST-02', 'reenvio com o mesmo clientOpId devolve a mesma fatura e não desconta 2×', v2b.body?.id === v2a.id && st1.store - st2.store === 1, `ids ${v2a.id} / ${v2b.body?.id} stock ${st1.store}→${st2.store}`);
const ret2 = await ok('POST', `/pos/invoices/${v.id}/return`, { token: ger, body: { items: [{ productCode: Q.code, quantity: 1 }], reason: 'devolução QA' } });
const st3 = await stockOf(S.A.schema, Q.id, g3);
R.check('C-ST-03', 'devolução parcial de 1 repõe exatamente 1', st3.store - st2.store === 1, `${st2.store}→${st3.store}`);
const ret2b = await call('POST', `/pos/invoices/${v.id}/return`, { token: ger, body: { items: [{ productCode: Q.code, quantity: 4 }], reason: 'devolver mais do que o vendido' } });
R.check('C-ST-04', 'devolver mais do que o restante (4 de 3) é recusado', ret2b.status >= 400, `${ret2b.status} ${JSON.stringify(ret2b.body).slice(0, 140)}`);
const can = await ok('POST', `/pos/invoices/${v.id}/cancel`, { token: ger, body: { reason: 'anulação QA após devolução parcial' } });
const st4 = await stockOf(S.A.schema, Q.id, g3);
R.check('C-ST-05', 'anulação após devolução parcial repõe só os 3 restantes', st4.store - st3.store === 3, `${st3.store}→${st4.store} ${JSON.stringify(can).slice(0, 120)}`);
const can2 = await call('POST', `/pos/invoices/${v.id}/cancel`, { token: ger, body: { reason: 'anulação repetida QA' } });
const st5 = await stockOf(S.A.schema, Q.id, g3);
R.check('C-ST-06', 'segunda anulação recusada e stock não sobe 2×', can2.status >= 400 && st5.store === st4.store, `${can2.status} ${st4.store}→${st5.store}`);
const ncs = (await c.query("SELECT number, gross_total FROM invoices WHERE doc_type='NC' AND source_invoice_id=$1", [v.id])).rows;
const ncSum = round2(ncs.reduce((a, x) => a + Number(x.gross_total), 0));
R.check('C-ST-07', 'NC parcial + NC da anulação = valor da venda (sem estorno a mais)', Math.abs(ncSum - Number(v.grossTotal)) < 0.005, `venda=${v.grossTotal} NCs=${JSON.stringify(ncs)}`);

// ── 3. Transferência de stock ─────────────────────────────────
const gs1 = await login('gerente-sup1@grupo-kwanza.qa.test');
const T0a = await stockOf(S.A.schema, Q.id, S.stores.SUP2), T0b = await stockOf(S.A.schema, Q.id, S.stores.SUP1);
let tr = await call('POST', '/inventory/transfer', { token: ger, body: { productId: Q.id, fromWarehouseId: S.stores.SUP2, toWarehouseId: S.stores.SUP1, quantity: 5 } });
const T1a = await stockOf(S.A.schema, Q.id, S.stores.SUP2), T1b = await stockOf(S.A.schema, Q.id, S.stores.SUP1);
R.check('C-TR-01', 'transferência de 5: origem −5, destino +5, global igual', tr.status < 300 && T0a.store - T1a.store === 5 && T1b.store - T0b.store === 5 && T1a.global === T0a.global, `${tr.status} SUP2 ${T0a.store}→${T1a.store} SUP1 ${T0b.store}→${T1b.store} global ${T0a.global}→${T1a.global}`);
tr = await call('POST', '/inventory/transfer', { token: ger, body: { productId: Q.id, fromWarehouseId: S.stores.SUP2, toWarehouseId: S.stores.SUP1, quantity: 1e9 } });
R.check('C-TR-02', 'transferir mais do que existe é recusado', tr.status >= 400, tr.status);
tr = await call('POST', '/inventory/transfer', { token: ger, body: { productId: Q.id, fromWarehouseId: S.stores.SUP2, toWarehouseId: S.stores.SUP1, quantity: -5 } });
R.check('C-TR-03', 'quantidade negativa recusada', tr.status === 400, tr.status);
const T2a = await stockOf(S.A.schema, Q.id, S.stores.SUP2);
tr = await call('POST', '/inventory/transfer', { token: gs1, body: { productId: Q.id, fromWarehouseId: S.stores.SUP2, toWarehouseId: S.stores.SUP1, quantity: 3 } });
const T3a = await stockOf(S.A.schema, Q.id, S.stores.SUP2);
R.check('C-TR-04', 'gerente da SUP1 NÃO retira stock da SUP2 (loja que não é a sua)', tr.status === 403 || T3a.store === T2a.store, `${tr.status} SUP2 ${T2a.store}→${T3a.store} ${JSON.stringify(tr.body).slice(0, 120)}`);

// ── 4. Vendas simultâneas do último artigo ────────────────────
const L = S.products.filter((p) => p.iva === 'NOR')[18];
await c.query('UPDATE stock_items SET quantity=1 WHERE product_id=$1', [L.id]);
await c.query('UPDATE products SET stock_qty=(SELECT COALESCE(SUM(quantity),0) FROM stock_items WHERE product_id=$1) WHERE id=$1', [L.id]);
const sellers = [];
for (const e of ['caixa3', 'caixa9']) { const t = await login(`${e}@grupo-kwanza.qa.test`); const cu = await call('GET', '/cashbox/session/current', { token: t }); if (!cu.body?.id) await ok('POST', '/cashbox/session/open', { token: t, body: { openingFloat: 0 } }); sellers.push(t); }
const res = await Promise.all(Array.from({ length: 10 }, (_, i) => call('POST', '/pos/invoices', { token: sellers[i % 2], body: { lines: [{ productCode: L.code, quantity: 1 }], paymentType: 'CARD' } })));
const okN = res.filter((x) => x.status === 201).length;
const after = await stockOf(S.A.schema, L.id, g3);
R.check('C-CONC-01', '10 vendas simultâneas do ÚLTIMO artigo: só 1 passa, stock 0 (nunca negativo)', okN === 1 && after.store === 0,
  `aceites=${okN} estados=${res.map((x) => x.status).join(',')} stock=${JSON.stringify(after)}`);
await c.end();
R.save();
