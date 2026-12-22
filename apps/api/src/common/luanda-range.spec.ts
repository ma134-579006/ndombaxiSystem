import { luandaRange } from './luanda-date';

describe('luandaRange — o período de um relatório é sempre em dias de Luanda', () => {
  it('um dia vai da meia-noite à meia-noite de Luanda (23h UTC da véspera)', () => {
    const r = luandaRange('2026-12-22', '2026-12-22');
    expect(r.from.toISOString()).toBe('2026-12-21T23:00:00.000Z');
    expect(r.to.toISOString()).toBe('2026-12-22T22:59:59.999Z');
  });

  it('sem datas são os últimos 30 dias, com hoje — também à meia-noite e meia', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-22T23:30:00Z'));
    try { expect(luandaRange()).toMatchObject({ fromDay: '2026-11-24', toDay: '2026-12-23' }); } finally { jest.useRealTimers(); }
  });

  it('recusa datas que não existem', () => {
    for (const d of ['2026-02-31', 'ontem', '2026-13-01']) expect(() => luandaRange(d)).toThrow('Data inválida');
  });
});
