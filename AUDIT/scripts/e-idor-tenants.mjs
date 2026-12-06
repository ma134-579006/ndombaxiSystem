/**
 * Fase E — BOLA/IDOR entre empresas. Cria objetos na empresa B e tenta lê-los /
 * alterá-los / anulá-los com tokens da empresa A (admin e caixa). Tudo tem de dar
 * 403/404 e os objetos de B têm de ficar intactos (verificado na BD de B).
 */
import { S, call, ok, roleTokens, ensureShift, db, uuid, Results } from './common.mjs';

const R = new Results('e-idor-tenants');
const A = await roleTokens();
const B = S.B.token;

// Objetos na empresa B.
const prodB = await ok('POST', '/pos/products', { token: B, body: { code: `B${Date.now() % 1e8}`, name: 'Produto B', ivaCode: 'NOR', unitPrice: 1000, costPrice: 500, stockQty: 0 } });
const custB = await ok('POST', '/pos/customers', { token: B, body: { name: 'Cliente B (QA)', email: `b${Date.now()}@clientes.qa.test` } });
await call('POST', '/erp/stock/entry', { token: B, body: { productId: prodB.id, warehouseId: (await ok('GET', '/staff/stores', { token: B }))[0].id, quantity: 50, unitCost: 500 } });
await ensureShift(B);
const invB = await ok('POST', '/pos/invoices', { token: B, body: { lines: [{ productCode: prodB.code, quantity: 1 }], paymentType: 'CARD' } });
const usersB = await ok('GET', '/staff/users', { token: B });
const userB = usersB[0];

const probes = [
  ['GET', `/pos/invoices/${invB.id}`],
  ['POST', `/pos/invoices/${invB.id}/cancel`, { reason: 'ataque IDOR entre empresas' }],
  ['POST', `/pos/invoices/${invB.id}/return`, { items: [{ productCode: prodB.code, quantity: 1 }], reason: 'ataque IDOR' }],
  ['PATCH', `/pos/products/${prodB.id}`, { unitPrice: 1 }],
  ['DELETE', `/pos/products/${prodB.id}`],
  ['PATCH', `/pos/customers/${custB.id}`, { name: 'alterado por A' }],
  ['DELETE', `/pos/customers/${custB.id}`],
  ['PATCH', `/staff/users/${userB.id}`, { name: 'alterado por A' }],
  ['POST', `/staff/users/${userB.id}/set-pin`, { pin: '123456' }],
  ['POST', '/erp/stock/entry', { productId: prodB.id, warehouseId: uuid(), quantity: 1, unitCost: 1 }],
];
let n = 0;
for (const [m, u, body] of probes) {
  for (const role of ['COMPANY_ADMIN', 'CASHIER']) {
    const x = await call(m, u, { token: A[role], body });
    n++;
    R.check(`E-IDOR-${String(n).padStart(2, '0')}`, `${role}@A ${m} ${u.replace(/[0-9a-f-]{36}/g, ':idB')} recusado`, x.status === 403 || x.status === 404 || x.status === 400, `${x.status} ${JSON.stringify(x.body).slice(0, 140)}`);
  }
}

// Estado de B intacto.
const c = await db(S.B.schema);
const inv = (await c.query('SELECT status FROM invoices WHERE id=$1', [invB.id])).rows[0];
const nc = (await c.query("SELECT count(*)::int n FROM invoices WHERE doc_type='NC'")).rows[0].n;
const p = (await c.query('SELECT unit_price, is_active FROM products WHERE id=$1', [prodB.id])).rows[0];
const cu = (await c.query('SELECT name FROM customers WHERE id=$1', [custB.id])).rows[0];
const us = (await c.query('SELECT name FROM users WHERE id=$1', [userB.id])).rows[0];
await c.end();
R.check('E-IDOR-90', 'fatura de B continua emitida e sem NC', inv && inv.status !== 'CANCELLED' && nc === 0, JSON.stringify({ inv, nc }));
R.check('E-IDOR-91', 'produto de B intacto', Number(p.unit_price) === 1000 && p.is_active, JSON.stringify(p));
R.check('E-IDOR-92', 'cliente de B intacto', cu?.name === 'Cliente B (QA)', JSON.stringify(cu));
R.check('E-IDOR-93', 'utilizador de B intacto', us?.name !== 'alterado por A', JSON.stringify(us));

// Listagens de A não mostram dados de B.
const listA = await ok('GET', '/pos/invoices', { token: A.COMPANY_ADMIN });
const arr = listA.items ?? listA;
R.check('E-IDOR-94', 'lista de faturas de A não contém a de B', !JSON.stringify(arr).includes(invB.id), `n=${arr.length}`);
const cs = await ok('GET', `/pos/customers?q=Cliente B`, { token: A.COMPANY_ADMIN });
R.check('E-IDOR-95', 'pesquisa de clientes de A não devolve clientes de B', !JSON.stringify(cs).includes(custB.id), '');

// Token adulterado (tenantSchema de B com assinatura de A) → 401.
const [h, pl, sig] = A.COMPANY_ADMIN.split('.');
const payload = JSON.parse(Buffer.from(pl, 'base64url').toString());
payload.tenantSchema = S.B.schema;
const forged = `${h}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`;
const f = await call('GET', '/pos/invoices', { token: forged });
R.check('E-IDOR-96', 'JWT com tenantSchema trocado → 401', f.status === 401, f.status);
const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.offline`;
const g = await call('GET', '/pos/invoices', { token: none });
R.check('E-IDOR-97', 'token offline (alg none) da Caixa não é aceite pela API', g.status === 401, g.status);
R.save();
