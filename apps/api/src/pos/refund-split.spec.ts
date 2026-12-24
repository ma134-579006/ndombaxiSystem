import { splitRefund } from './refund-split';

describe('splitRefund: o dinheiro volta por onde entrou', () => {
  const misto = [{ type: 'CASH', amount: 1375 }, { type: 'CARD', amount: 1375 }];

  it('anular uma venda mista só tira da gaveta a parte em dinheiro', () => {
    expect(splitRefund(misto, [], 2750)).toEqual([{ type: 'CASH', amount: 1375 }, { type: 'CARD', amount: 1375 }]);
  });
  it('uma devolução parcial começa na maior parcela', () => {
    expect(splitRefund([{ type: 'CASH', amount: 100 }, { type: 'CARD', amount: 900 }], [], 350)).toEqual([{ type: 'CARD', amount: 350 }]);
    expect(splitRefund([{ type: 'CASH', amount: 100 }, { type: 'CARD', amount: 900 }], [], 950)).toEqual([{ type: 'CARD', amount: 900 }, { type: 'CASH', amount: 50 }]);
  });
  it('conta o que já foi devolvido: devolver aos poucos e anular o resto dá a venda certa', () => {
    const a = splitRefund(misto, [], 500), b = splitRefund(misto, a, 1000), c = splitRefund(misto, [...a, ...b], 1250), total = new Map<string, number>();
    for (const p of [...a, ...b, ...c]) total.set(p.type, (total.get(p.type) ?? 0) + p.amount);
    expect(Object.fromEntries(total)).toEqual({ CASH: 1375, CARD: 1375 });
  });
  it('com um só meio de pagamento fica tudo como antes', () => {
    expect(splitRefund([{ type: 'CARD', amount: 684.05 }], [], 684.05)).toEqual([{ type: 'CARD', amount: 684.05 }]);
    expect(splitRefund([{ type: 'CREDIT', amount: 616 }], [], 462)).toEqual([{ type: 'CREDIT', amount: 462 }]);
  });
  it('sem registo do pagamento sai em dinheiro; nada a devolver não devolve nada', () => {
    expect(splitRefund([], [], 300)).toEqual([{ type: 'CASH', amount: 300 }]);
    expect(splitRefund(misto, [], 0)).toEqual([]);
  });
  it('os cêntimos somam sempre o valor devolvido', () => {
    const r = splitRefund([{ type: 'CASH', amount: 333.33 }, { type: 'CARD', amount: 333.34 }, { type: 'TRANSFER', amount: 333.33 }], [{ type: 'CARD', amount: 0.01 }], 999.99);
    expect(Math.round(r.reduce((s, p) => s + p.amount, 0) * 100) / 100).toBe(999.99);
  });
});
