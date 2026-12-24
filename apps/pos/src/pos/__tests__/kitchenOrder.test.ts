import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linesFromOrder, parseRecalled } from '../kitchenOrder';
import { park, resume } from '../parkedSales';

const cat = [{ code: 'FRANGO', id: '1' }, { code: 'CUCA', id: '2' }, { code: 'PEIXE', id: '3' }];

test('o mesmo prato lançado duas vezes é uma só linha', () => {
  const r = linesFromOrder([{ productCode: 'CUCA', quantity: '2' }, { productCode: 'FRANGO', quantity: 1 }, { productCode: 'CUCA', quantity: '3.000' }], cat);
  assert.deepEqual(r.lines.map((l) => [l.product.code, l.quantity]), [['CUCA', 5], ['FRANGO', 1]]); assert.equal(r.missing.length, 0);
});
test('quantidades com decimais mantêm-se (1,5 kg não passa a 1)', () => {
  assert.equal(linesFromOrder([{ productCode: 'PEIXE', quantity: '1.500' }], cat).lines[0]?.quantity, 1.5);
  assert.equal(linesFromOrder([{ productCode: 'PEIXE', quantity: '0.250' }], cat).lines[0]?.quantity, 0.25);
});
test('artigo fora do catálogo é avisado, nunca desaparece da conta', () => {
  const r = linesFromOrder([{ productCode: 'FRANGO', quantity: 1 }, { productCode: 'SOPA', description: 'Sopa do dia', quantity: 1 }], cat);
  assert.deepEqual(r.missing, ['Sopa do dia']);
});
test('o pedido acompanha a venda suspensa e volta com ela', () => {
  const order = { id: 'o1', label: 'Mesa 4' };
  const p = park([], { lines: [1], customerId: null, order }, 's1', 1); assert.deepEqual(p.list[0]?.order, order);
  const r = resume(p.list, 's1', { lines: [2], customerId: null, order: null }, 'troca', 2);
  assert.deepEqual(r.sale?.order, order); assert.equal(r.list[0]?.order ?? null, null);
});
test('memória estragada não rebenta a caixa', () => { for (const x of [null, '', '{', '{"a":1}', '"x"']) assert.equal(parseRecalled(x), null); });
