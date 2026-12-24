import test from 'node:test';
import assert from 'node:assert/strict';
import { RetryGuard } from '../retry';

const guard = () => { let n = 0, t = 0; const g = new RetryGuard(() => `op${++n}`, () => t); return { g, passa: (ms: number) => { t += ms; } }; };
const PARTE = '/restaurant/orders/1/split-invoice', itens = { items: [{ itemId: 'a', quantity: 1 }], paymentType: 'CASH', tendered: 1000 };

test('a resposta não chegou: carregar outra vez leva o mesmo número', () => {
  const { g } = guard(), a = g.begin('POST', PARTE, itens); g.doubt(a);
  assert.equal(g.begin('POST', PARTE, itens)?.id, a?.id);
  assert.equal(g.begin('POST', PARTE, { ...itens, paymentType: 'CARD', tendered: undefined })?.id, a?.id, 'mudou só a forma de pagar');
});
test('o servidor respondeu: a seguinte, mesmo igual, é outra (cada amigo paga a sua cerveja)', () => {
  const { g } = guard(), a = g.begin('POST', PARTE, itens); g.settle(a);
  assert.notEqual(g.begin('POST', PARTE, itens)?.id, a?.id);
});
test('outro pedido não apanha o número do que ficou em dúvida', () => {
  const { g } = guard(), a = g.begin('POST', PARTE, itens); g.doubt(a);
  assert.notEqual(g.begin('POST', PARTE, { ...itens, items: [{ itemId: 'a', quantity: 2 }] })?.id, a?.id);
  assert.notEqual(g.begin('POST', '/restaurant/orders/2/split-invoice', itens)?.id, a?.id);
});
test('passados uns minutos já é outra operação', () => {
  const { g, passa } = guard(), a = g.begin('POST', '/receivables/1/payment', { amount: 500 }); g.doubt(a); passa(4 * 60_000);
  assert.notEqual(g.begin('POST', '/receivables/1/payment', { amount: 500 })?.id, a?.id);
});
test('leituras e escritas que se podem repetir seguem sem número', () => {
  const { g } = guard();
  assert.equal(g.begin('GET', '/receivables/1/payment'), null); assert.equal(g.begin('PATCH', '/pos/products/1', { unitPrice: 5 }), null); assert.equal(g.begin('POST', '/auth/login', {}), null);
  assert.ok(g.begin('POST', '/erp/stock/entry?x=1', { quantity: 5 }));
});
