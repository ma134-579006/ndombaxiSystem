import { ownMarkup, salePrice, splitLine, totalMarkup } from './kwanza-price';

describe('LPS Kwanza: preço com a comissão do associado', () => {
  it('2 000 Kz com 5%: o cliente paga 2 100, a empresa recebe 2 000 e o associado 100', () => {
    const mk = totalMarkup(5, 0);
    expect(salePrice(2000, mk)).toBe(2100);
    expect(splitLine(2100, 5, mk)).toEqual({ base: 2000, amount: 100, markupAmount: 0 });
  });
  it('com margem própria de 10%: 2 300, e o associado recebe 300 (nunca a comissão a dobrar)', () => {
    const mk = totalMarkup(5, ownMarkup(true, 10, 50));
    expect(salePrice(2000, mk)).toBe(2300);
    expect(splitLine(2300, 5, mk)).toEqual({ base: 2000, amount: 300, markupAmount: 200 });
  });
  it('a margem respeita a empresa', () => {
    expect(ownMarkup(false, 10, null)).toBe(0);
    expect(ownMarkup(true, 40, 20)).toBe(20);
    expect(ownMarkup(true, null, 20)).toBe(0);
  });
  it('sem acréscimo cobrado, a comissão sai do valor da empresa', () => {
    expect(splitLine(2000, 5, 0)).toEqual({ base: 2000, amount: 100, markupAmount: 0 });
  });
  it('em qualquer valor e quantidade, empresa + associado = o que o cliente pagou', () => {
    for (const base of [1, 99.99, 850, 2000, 17850, 123456.78]) for (const pct of [0, 1, 5, 7.5, 33.33, 90]) for (const own of [0, 2.5, 100]) for (const q of [1, 3, 17]) {
      const mk = totalMarkup(pct, own);
      const gross = Math.round(salePrice(base, mk) * q * 100) / 100;
      const s = splitLine(gross, pct, mk);
      expect(Math.abs(gross - s.base - (mk > 0 ? s.amount : 0))).toBeLessThan(0.006);
      expect(Math.abs(s.base - base * q)).toBeLessThanOrEqual(0.01 * q);
    }
  });
});
