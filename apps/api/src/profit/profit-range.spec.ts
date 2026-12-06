import { ProfitService } from './profit.service';

/** AUD-006: o período dos relatórios de lucro é em dias de LUANDA (UTC+1), não no fuso do servidor. */
describe('ProfitService.range — dias de Luanda', () => {
  const range = (from?: string, to?: string) =>
    (new ProfitService(null as never) as unknown as { range(f?: string, t?: string): { from: Date; to: Date } }).range(from, to);

  it('o dia 2026-12-06 vai de 05/12 23:00 UTC a 06/12 22:59:59.999 UTC', () => {
    const r = range('2026-12-06', '2026-12-06');
    expect(r.from.toISOString()).toBe('2026-12-05T23:00:00.000Z');
    expect(r.to.toISOString()).toBe('2026-12-06T22:59:59.999Z');
  });

  it('uma venda às 00:30 de Luanda (23:30 UTC da véspera) conta nesse dia', () => {
    const r = range('2026-12-06', '2026-12-06');
    const venda = new Date('2026-12-05T23:30:00Z');
    expect(venda >= r.from && venda <= r.to).toBe(true);
  });

  it('sem datas: últimos 30 dias até hoje', () => {
    const r = range();
    expect(Math.round((r.to.getTime() - r.from.getTime()) / 86400000)).toBe(30);
  });
});
