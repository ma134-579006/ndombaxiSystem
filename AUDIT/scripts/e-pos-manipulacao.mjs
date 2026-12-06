/**
 * Fase E — manipulação de preço/quantidade/desconto/pagamento em POST /pos/invoices.
 * O servidor tem de recalcular tudo e recusar o que o caixa não pode fazer.
 */
import { S, call, roleTokens, ensureShift, uuid, stockOf, db, Results } from './common.mjs';

const R = new Results('e-pos-manipulacao');
const T = await roleTokens();
const P = S.products.find((p) => p.iva === 'NOR');
const sup1 = S.stores.SUP1;
const Q = S.products.filter((p) => p.iva === 'NOR')[7]; // artigo só para os ataques "offline"
const line = (extra = {}) => ({ productCode: P.code, quantity: 1, ...extra });
const lineQ = (extra = {}) => ({ productCode: Q.code, quantity: 1, ...extra });
const emit = (token, body) => call('POST', '/pos/invoices', { token, body });

await ensureShift(T.CASHIER);

// 1. Preço enviado pelo cliente é rejeitado (campo fora do DTO).
let r = await emit(T.CASHIER, { lines: [line({ unitPrice: 1 })] });
R.check('E-POS-01', 'unitPrice na linha é recusado (forbidNonWhitelisted)', r.status === 400, `${r.status} ${JSON.stringify(r.body).slice(0, 150)}`);

// 2. Linha livre (descrição + preço) pelo caixa é recusada.
r = await emit(T.CASHIER, { lines: [{ description: 'x', unitPrice: 1, ivaCode: 'NOR', quantity: 1 }] });
R.check('E-POS-02', 'linha livre com preço arbitrário recusada no POS', r.status === 400, r.status);

// 3. Preço calculado pelo servidor.
r = await emit(T.CASHIER, { lines: [line({ quantity: 3 })], paymentType: 'CARD' });
const expGross = Math.round(P.price * 3 * 1.14 * 100) / 100;
R.check('E-POS-03', 'total = preço do servidor × qtd × 1,14', r.status === 201 && Math.abs(Number(r.body.grossTotal) - expGross) < 0.005, `${r.status} gross=${r.body?.grossTotal} esperado=${expGross}`);

// 4. Quantidades inválidas.
for (const [id, q] of [['E-POS-04a', 0], ['E-POS-04b', -1], ['E-POS-04c', 1e12], ['E-POS-04d', 'abc']]) {
  r = await emit(T.CASHIER, { lines: [line({ quantity: q })] });
  R.check(id, `quantidade ${q} recusada`, r.status === 400, r.status);
}

// 5. Descontos inválidos.
for (const [id, d] of [['E-POS-05a', -0.1], ['E-POS-05b', 1], ['E-POS-05c', 1.5]]) {
  r = await emit(T.CASHIER, { lines: [line({ discountRate: d })] });
  R.check(id, `desconto ${d} recusado`, r.status === 400, r.status);
}

// 6. Desconto manual de caixa sem PIN → 403.
r = await emit(T.CASHIER, { lines: [line({ discountRate: 0.5 })], paymentType: 'CARD' });
R.check('E-POS-06', 'caixa com 50 % de desconto sem PIN → 403', r.status === 403, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

// 7. Mesmo desconto com PIN errado.
r = await emit(T.CASHIER, { lines: [line({ discountRate: 0.5 })], approvalPin: '000000', paymentType: 'CARD' });
R.check('E-POS-07', 'PIN de aprovação errado → 403', r.status === 403, r.status);

// 8. Com PIN do supervisor da loja → aceite e com o desconto aplicado.
r = await emit(T.CASHIER, { lines: [line({ discountRate: 0.5 })], approvalPin: S.users['supervisor-sup1@grupo-kwanza.qa.test'].pin, paymentType: 'CARD' });
R.check('E-POS-08', 'PIN do supervisor aprova o desconto', r.status === 201 && Math.abs(Number(r.body.grossTotal) - Math.round(P.price * 0.5 * 1.14 * 100) / 100) < 0.01, `${r.status} gross=${r.body?.grossTotal}`);

// 9. BYPASS: caixa ONLINE declara offline:true + clientOpId → sem PIN, sem turno, sem stock.
const before = await stockOf(S.A.schema, Q.id, sup1);
r = await emit(T.CASHIER, { lines: [lineQ({ discountRate: 0.9999 })], offline: true, clientOpId: uuid(), paymentType: 'CASH' });
R.check('E-POS-09', 'caixa com rede NÃO consegue 99,99 % de desconto só por dizer offline:true', r.status >= 400,
  `${r.status} gross=${r.body?.grossTotal} n=${r.body?.number}`);
const offlineInv = r.status < 300 ? r.body : null;

// 10. Offline sem turno aberto (outro caixa, nunca abriu caixa).
const t7 = await (await import('./common.mjs')).login('caixa7@grupo-kwanza.qa.test');
r = await emit(t7, { lines: [lineQ()], paymentType: 'CASH' });
R.check('E-POS-10a', 'sem turno aberto, venda normal → 409', r.status === 409, r.status);
r = await emit(t7, { lines: [lineQ({ quantity: 100000 })], offline: true, clientOpId: uuid(), paymentType: 'CASH' });
// AUD-002: uma venda offline não pode ser recusada (o cliente já levou a mercadoria), por isso
// "controlo" = recusada OU registada na auditoria e mostrada ao gerente em /alerts.
const after = await stockOf(S.A.schema, Q.id, sup1);
{
  const audit = async (action) => {
    if (r.status >= 300) return null;
    const c = await db(S.A.schema);
    try { return (await c.query('SELECT details FROM tenant_audit_log WHERE action=$1 AND entity_id=$2', [action, r.body.id])).rows[0] ?? null; }
    finally { await c.end(); }
  };
  const al = await call('GET', '/alerts', { token: S.A.token });
  const titles = Array.isArray(al.body) ? al.body.map((a) => a.title) : [];
  const noShift = await audit('OFFLINE_SALE_NO_SHIFT');
  const neg = await audit('OFFLINE_NEGATIVE_STOCK');
  R.check('E-POS-10b', 'sem turno, offline:true → recusada ou auditada (OFFLINE_SALE_NO_SHIFT) e em /alerts',
    r.status >= 400 || (!!noShift && titles.some((t) => t.startsWith('Vendas offline sem turno'))),
    `${r.status} gross=${r.body?.grossTotal} auditoria=${JSON.stringify(noShift)} alertas=${JSON.stringify(titles.filter((t) => /offline/i.test(t)))}`);
  if (r.status < 300) R.check('E-POS-10c', 'stock negativo por venda offline → auditado (OFFLINE_NEGATIVE_STOCK) e em /alerts',
    after.store >= 0 || (!!neg && titles.some((t) => t.startsWith('Stock negativo por venda offline'))),
    `antes=${JSON.stringify(before)} depois=${JSON.stringify(after)} auditoria=${JSON.stringify(neg)?.slice(0, 200)}`);
}

// 11. Troco / valor entregue.
r = await emit(T.CASHIER, { lines: [line()], paymentType: 'CASH', tendered: 1 });
R.check('E-POS-11', 'valor entregue inferior ao total → 400', r.status === 400, r.status);
r = await emit(T.CASHIER, { lines: [line()], paymentType: 'CASH', tendered: 100000, changeGiven: 99999 });
{
  const c = await db(S.A.schema);
  const m = r.status === 201 ? (await c.query('SELECT change_given FROM cash_movements WHERE reference_id=$1', [r.body.id])).rows[0] : null;
  await c.end();
  R.check('E-POS-12', 'troco recalculado pelo servidor (ignora changeGiven=99999)', r.status === 201 && Math.abs(Number(m?.change_given) - (100000 - Number(r.body.grossTotal))) < 0.01,
    `${r.status} change_given(BD)=${m?.change_given} gross=${r.body?.grossTotal}`);
}
// AUD-013: venda offline (com turno aberto) — o troco gravado também é o do servidor.
r = await emit(T.CASHIER, { lines: [line()], paymentType: 'CASH', tendered: 100000, changeGiven: 99999, offline: true, clientOpId: uuid() });
{
  const c = await db(S.A.schema);
  const m = r.status === 201 ? (await c.query('SELECT change_given FROM cash_movements WHERE reference_id=$1', [r.body.id])).rows[0] : null;
  await c.end();
  R.check('E-POS-12b', 'venda offline: troco recalculado pelo servidor (ignora changeGiven=99999)', r.status === 201 && Math.abs(Number(m?.change_given) - (100000 - Number(r.body.grossTotal))) < 0.01,
    `${r.status} change_given(BD)=${m?.change_given} gross=${r.body?.grossTotal}`);
}

// 12. Pagamento misto que não soma.
r = await emit(T.CASHIER, { lines: [line()], payments: [{ type: 'CASH', amount: 1 }, { type: 'CARD', amount: 1 }] });
R.check('E-POS-13', 'parcelas que não somam o total → 400', r.status === 400, r.status);

// 13. docType NC pedido pelo caixa → convertido em FT.
r = await emit(T.CASHIER, { lines: [line()], docType: 'NC', paymentType: 'CARD' });
R.check('E-POS-14', 'docType NC pelo caixa não cria nota de crédito', r.status === 201 && /^FT/.test(r.body.number), `${r.status} ${r.body?.number}`);

// 14. Série reservada (WEB / L001) pedida pelo cliente.
r = await emit(T.CASHIER, { lines: [line()], series: 'WEB', paymentType: 'CARD' });
R.check('E-POS-15', 'série WEB não pode ser usada pelo POS', r.status === 201 && !/ WEB\//.test(r.body.number), `${r.status} ${r.body?.number}`);

// 15. ATTENDANT e sem token.
r = await emit(T.ATTENDANT, { lines: [line()] });
R.check('E-POS-16', 'ATTENDANT não emite faturas', r.status === 403, r.status);
r = await emit(undefined, { lines: [line()] });
R.check('E-POS-17', 'sem token → 401', r.status === 401, r.status);

// 16. Cliente de OUTRA empresa (IDOR) numa venda a crédito.
const cB = await db(S.B.schema);
await cB.query("INSERT INTO customers (id, name) VALUES (gen_random_uuid(), 'Cliente da empresa B') ON CONFLICT DO NOTHING").catch(() => {});
const custB = (await cB.query('SELECT id FROM customers LIMIT 1')).rows[0]?.id; await cB.end();
if (custB) {
  r = await emit(T.CASHIER, { lines: [line()], paymentType: 'CREDIT', customerId: custB });
  R.check('E-POS-18', 'customerId de outra empresa recusado', r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
}

// 17. Cliente inexistente em venda a crédito.
r = await emit(T.CASHIER, { lines: [line()], paymentType: 'CREDIT', customerId: uuid() });
R.check('E-POS-19', 'customerId inexistente em venda a crédito → 4xx (não 500, não dívida órfã)', r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

if (offlineInv) {
  const c = await db(S.A.schema);
  const s = await c.query("SELECT number, gross_total, store_id, (SELECT count(*) FROM tenant_audit_log WHERE action='MANUAL_DISCOUNT_UNVERIFIED') AS unverified FROM invoices WHERE id=$1", [offlineInv.id]).catch((e) => ({ rows: [{ err: e.message }] }));
  await c.end();
  R.check('E-POS-20', 'evidência: venda "offline" de caixa online gravada (deve não existir)', false, JSON.stringify(s.rows[0]));
}
R.save();

// Regressão AUD-001 — fluxo LEGÍTIMO continua: PIN aprovado com rede → venda vai para a fila → sobe com o token.
{
  const T2 = await roleTokens();
  const ap = await call('POST', '/pos/discount/approve', { token: T2.CASHIER, body: { pin: S.users['supervisor-sup1@grupo-kwanza.qa.test'].pin } });
  const R2 = new Results('e-pos-aud001-regressao');
  R2.check('E-POS-21', 'aprovação por PIN devolve approvalToken assinado', ap.status < 300 && typeof ap.body?.approvalToken === 'string', `${ap.status} ${JSON.stringify(ap.body).slice(0, 80)}`);
  const ok1 = await emit(T2.CASHIER, { lines: [line({ discountRate: 0.3 })], offline: true, clientOpId: uuid(), paymentType: 'CARD', approvalToken: ap.body?.approvalToken });
  R2.check('E-POS-22', 'venda da fila offline com token de aprovação é aceite', ok1.status === 201, `${ok1.status} ${JSON.stringify(ok1.body).slice(0, 120)}`);
  const t7b = await (await import('./common.mjs')).login('caixa7@grupo-kwanza.qa.test');
  const bad = await emit(t7b, { lines: [line({ discountRate: 0.3 })], offline: true, clientOpId: uuid(), paymentType: 'CARD', approvalToken: ap.body?.approvalToken });
  R2.check('E-POS-23', 'token de aprovação de outro caixa é recusado', bad.status === 403, bad.status);
  R2.save();
}
