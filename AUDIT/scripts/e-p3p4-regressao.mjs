/**
 * Regressão dos P3/P4: AUD-007 (custo a caixa/atendente) e AUD-008 (idempotência ligada à operação).
 */
import { S, call, roleTokens, uuid, Results } from './common.mjs';

const R = new Results('e-p3p4-regressao');
const T = await roleTokens();

// AUD-007
const costOf = (body) => {
  const rows = Array.isArray(body) ? body : body?.items ?? [];
  return { n: rows.length, withCost: rows.filter((p) => p && 'cost_price' in p).length };
};
for (const role of ['ATTENDANT', 'CASHIER']) {
  const a = costOf((await call('GET', '/pos/products?limit=50', { token: T[role] })).body);
  const b = costOf((await call('GET', '/pos/products/changes?limit=50', { token: T[role] })).body);
  R.check(`P3-007-${role}`, `${role} não recebe cost_price em /pos/products(/changes)`, a.n > 0 && a.withCost === 0 && b.withCost === 0, { products: a, changes: b });
}
{
  const a = costOf((await call('GET', '/pos/products?limit=50', { token: T.STORE_MANAGER })).body);
  R.check('P3-007-GERENTE', 'gerente continua a receber cost_price', a.n > 0 && a.withCost === a.n, a);
}

// AUD-008
{
  const op = uuid();
  const h = { 'X-Client-Op-Id': op };
  const first = await call('POST', '/pos/customers', { token: T.CASHIER, headers: h, body: { name: `Cliente idem ${op.slice(0, 8)}` } });
  const again = await call('POST', '/pos/customers', { token: T.CASHIER, headers: h, body: { name: `Cliente idem ${op.slice(0, 8)}` } });
  R.check('P3-008-REENVIO', 'reenvio da mesma operação devolve a resposta guardada', first.status < 300 && again.status === first.status && again.body?.id === first.body?.id,
    `${first.status}/${again.status} ${first.body?.id}/${again.body?.id}`);
  const other = await call('POST', '/cashbox/session/open', { token: T.SHIFT_SUPERVISOR, headers: h, body: { openingFloat: 1 } });
  R.check('P3-008-OUTRA-ROTA', 'mesmo UUID noutra rota → 409, sem devolver a resposta guardada', other.status === 409 && !JSON.stringify(other.body).includes(first.body?.id ?? '§'),
    `${other.status} ${JSON.stringify(other.body).slice(0, 160)}`);
}

R.save();
