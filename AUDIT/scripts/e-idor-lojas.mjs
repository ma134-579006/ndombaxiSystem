/**
 * Fase E — isolamento entre LOJAS da mesma empresa (multi-loja).
 * Caixa/gerente da loja SUP1 não podem ver/anular/devolver vendas da SUP2.
 */
import { S, call, ok, login, ensureShift, Results } from './common.mjs';

const R = new Results('e-idor-lojas');
const c2 = await login('caixa2@grupo-kwanza.qa.test');    // SUP2
const c1 = await login('caixa1@grupo-kwanza.qa.test');    // SUP1
const g1 = await login('gerente-sup1@grupo-kwanza.qa.test'); // gerente SUP1
const s1 = await login('supervisor-sup1@grupo-kwanza.qa.test');
await ensureShift(c2);
const P = S.products[3];
const inv2 = await ok('POST', '/pos/invoices', { token: c2, body: { lines: [{ productCode: P.code, quantity: 2 }], paymentType: 'CARD' } });

let x = await call('GET', `/pos/invoices/${inv2.id}`, { token: c1 });
R.check('E-LOJA-01', 'caixa SUP1 não lê venda da SUP2 (aceita 400 "Documento não encontrado")', [400, 403, 404].includes(x.status), x.status);
R.check('E-LOJA-01b', 'venda de outra loja responde 404 (AUD-011)', x.status === 404, x.status);
x = await call('GET', '/pos/invoices', { token: c1 });
R.check('E-LOJA-02', 'lista do caixa SUP1 não inclui venda da SUP2', !JSON.stringify(x.body).includes(inv2.id), x.status);
x = await call('POST', `/pos/invoices/${inv2.id}/return`, { token: s1, body: { items: [{ productCode: P.code, quantity: 1 }], reason: 'teste isolamento loja' } });
R.check('E-LOJA-03', 'supervisor SUP1 não devolve venda da SUP2', x.status === 404 || x.status === 403, `${x.status} ${JSON.stringify(x.body).slice(0, 140)}`);
x = await call('POST', `/pos/invoices/${inv2.id}/cancel`, { token: g1, body: { reason: 'teste isolamento loja' } });
R.check('E-LOJA-04', 'gerente SUP1 não anula venda da SUP2', x.status === 404 || x.status === 403, `${x.status} ${JSON.stringify(x.body).slice(0, 140)}`);
x = await call('POST', '/cashbox/session/open', { token: c1, body: { openingFloat: 0, storeId: S.stores.SUP2 } });
const cur = await call('GET', '/cashbox/session/current', { token: c1 });
R.check('E-LOJA-05', 'caixa SUP1 não abre turno noutra loja indicando storeId', (cur.body?.store_id ?? cur.body?.storeId ?? S.stores.SUP1) === S.stores.SUP1, JSON.stringify(cur.body).slice(0, 160));
x = await call('GET', '/cashbox/sessions', { token: g1 });
R.check('E-LOJA-06', 'gerente SUP1 só vê turnos da sua loja', !(JSON.stringify(x.body).includes(S.stores.SUP2)), `${x.status}`);
R.save();
