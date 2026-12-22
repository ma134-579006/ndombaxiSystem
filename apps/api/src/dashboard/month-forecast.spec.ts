import { monthForecast, type DaySales } from './month-forecast';

const D = 86_400_000;
const day = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * D).toISOString().slice(0, 10);
/** Vendas dos `n` dias antes de `today`, com o valor de cada dia da semana (0 = domingo). */
const history = (today: string, n: number, value: (weekday: number, ago: number) => number): DaySales[] =>
  Array.from({ length: n }, (_, i) => { const d = day(today, -(i + 1)); const v = value(new Date(`${d}T00:00:00Z`).getUTCDay(), i + 1); return { day: d, gross: v, net: v / 1.14 }; })
    .filter((s) => s.gross !== 0);

describe('Previsão do mês', () => {
  const today = '2026-12-22'; // terça-feira; faltam 9 dias

  it('vendas iguais todos os dias: dias que faltam × média, com o resto de hoje', () => {
    const f = monthForecast([...history(today, 56, () => 1000), { day: today, gross: 400, net: 350 }], today, true);
    expect(f).toMatchObject({ ready: true, daysLeft: 9, restGross: 9600 });
    expect(f.restNet).toBeCloseTo(10 * (1000 / 1.14) - 350, 1);
  });

  it('respeita o dia da semana: sábado forte e domingo fechado', () => {
    const f = monthForecast(history(today, 56, (w) => (w === 0 ? 0 : w === 6 ? 5000 : 1000)), today, true);
    // hoje (ter) + qua, qui, sex, sáb(5000), dom(0), seg, ter, qua, qui
    expect(f.restGross).toBe(8 * 1000 + 5000);
  });

  it('hoje já vendeu mais do que o costume: não desconta nos dias seguintes', () => {
    const f = monthForecast([...history(today, 56, () => 1000), { day: today, gross: 9000, net: 8000 }], today, true);
    expect(f.restGross).toBe(9000);
  });

  it('loja a crescer: as semanas recentes pesam mais do que a média simples', () => {
    const f = monthForecast(history(today, 56, (_w, ago) => (ago <= 21 ? 2000 : 1000)), today, true);
    expect(f.restGross).toBeGreaterThan(10 * 1375);
    expect(f.restGross).toBeLessThan(10 * 2000);
  });

  it('uma venda fora do normal não estraga a previsão', () => {
    const f = monthForecast(history(today, 56, (_w, ago) => (ago === 7 ? 500_000 : 1000)), today, true);
    expect(f.restGross).toBeLessThan(14_000);
  });

  it('menos de 2 semanas: não inventa, diz quantos dias faltam', () => {
    expect(monthForecast(history(today, 9, () => 1000), today, false)).toMatchObject({ ready: false, readyIn: 5, restGross: 0 });
    expect(monthForecast(history(today, 14, () => 1000), today, false).ready).toBe(true);
  });

  it('empresa sem vendas: nada para mostrar', () => {
    expect(monthForecast([], today, false)).toMatchObject({ ready: false, readyIn: null });
  });

  it('último dia do mês, fevereiro e ano bissexto', () => {
    expect(monthForecast(history('2026-12-31', 56, () => 1000), '2026-12-31', true)).toMatchObject({ daysLeft: 0, restGross: 1000 });
    expect(monthForecast([], '2028-02-10', false).daysLeft).toBe(19);
    expect(monthForecast([], '2026-02-10', false).daysLeft).toBe(18);
  });

  it('loja que deixou de vender e dias só com devoluções: nunca fica negativa', () => {
    expect(monthForecast([], today, true)).toMatchObject({ ready: true, restGross: 0 });
    expect(monthForecast(history(today, 56, () => -200), today, true).restGross).toBe(0);
  });
});
