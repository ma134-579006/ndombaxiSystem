import { creditNoteLines } from './vendus-payload';

const items = [{ id: 11, reference: 'ARROZ', qty: 3 }, { id: 12, reference: 'LEITE', qty: 2 }, { id: 13, reference: 'ARROZ', qty: 1 }];

describe('linhas da nota de crédito no Vendus', () => {
  it('anular uma venda inteira credita todas as linhas', () => {
    expect(creditNoteLines(items, 'ALL').map((l) => [l.row, l.quantity])).toEqual([[1, 3], [2, 2], [3, 1]]);
  });
  it('anular depois de devolver em parte só credita o que falta', () => {
    expect(creditNoteLines(items, 'ALL', [{ row: 1, quantity: 1 }, { row: 2, quantity: 2 }]).map((l) => [l.row, l.quantity])).toEqual([[1, 2], [3, 1]]);
  });
  it('o mesmo artigo em duas linhas reparte-se pelas duas', () => {
    expect(creditNoteLines(items, [{ productCode: 'ARROZ', quantity: 4 }])).toEqual([
      { row: 1, vendusItemId: 11, reference: 'ARROZ', quantity: 3 }, { row: 3, vendusItemId: 13, reference: 'ARROZ', quantity: 1 }]);
    expect(creditNoteLines(items, [{ productCode: 'ARROZ', quantity: 1 }], [{ row: 1, quantity: 3 }])[0].row).toBe(3);
  });
  it('artigo que não está no documento é recusado', () => {
    expect(() => creditNoteLines(items, [{ productCode: 'SABAO', quantity: 1 }])).toThrow('SABAO');
  });
});
