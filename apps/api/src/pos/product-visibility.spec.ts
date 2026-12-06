import { canSeeCost, hideCostFor } from './product-visibility';

describe('AUD-007 — custo do produto por papel', () => {
  const rows = [{ id: 'a', code: 'P1', unit_price: '100', cost_price: '60' }];

  it('caixa e atendente não recebem cost_price (lista e página)', () => {
    for (const role of ['CASHIER', 'ATTENDANT', undefined, 'INVENTADO']) {
      expect(hideCostFor(role, rows)[0]).not.toHaveProperty('cost_price');
      expect(hideCostFor(role, { items: rows, total: 1 }).items[0]).not.toHaveProperty('cost_price');
      expect(canSeeCost(role)).toBe(false);
    }
    expect(hideCostFor('CASHIER', rows)[0]).toMatchObject({ id: 'a', code: 'P1', unit_price: '100' });
  });

  it('supervisor para cima continua a ver o custo', () => {
    for (const role of ['SHIFT_SUPERVISOR', 'STORE_MANAGER', 'REGIONAL_MANAGER', 'COMPANY_ADMIN']) {
      expect(hideCostFor(role, rows)[0]).toHaveProperty('cost_price', '60');
    }
  });
});
