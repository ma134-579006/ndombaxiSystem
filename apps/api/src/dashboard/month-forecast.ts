/**
 * PREVISÃO DO MÊS: o que ainda se espera vender até ao fim do mês.
 *
 * Conta simples, que o dono consegue refazer à mão: a média de cada dia da semana nas últimas
 * 8 semanas (as recentes pesam mais), somada pelos dias que faltam. Um domingo fechado conta zero.
 * Uma venda fora do normal não estraga a média: cada dia vale no máximo 3 vezes o dia típico.
 * Sem 2 semanas completas de vendas não há previsão — antes nenhum número do que um inventado.
 */
export interface DaySales { day: string; net: number; gross: number }
export interface MonthForecast {
  /** Já há histórico suficiente? */
  ready: boolean;
  /** Quantos dias faltam para haver previsão (0 quando já há; null se ainda não há vendas). */
  readyIn: number | null;
  /** Dias do mês que ainda faltam, sem contar hoje. */
  daysLeft: number;
  /** O que se espera vender daqui até ao fim do mês (inclui o resto do dia de hoje). */
  restNet: number;
  restGross: number;
}

export const FORECAST_WINDOW = 56;
export const FORECAST_MIN_DAYS = 14;
const HALF_LIFE = 21;
const DAY = 86_400_000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const cents = (n: number) => Math.round(n * 100) / 100;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Média de cada dia da semana (0 = domingo): dias recentes pesam mais, picos ficam limitados. */
function weekdayMeans(days: { ms: number; v: number }[], today: number): number[] {
  return Array.from({ length: 7 }, (_, w) => {
    const same = days.filter((d) => new Date(d.ms).getUTCDay() === w);
    if (!same.length) return 0;
    const sold = same.map((d) => d.v).filter((v) => v > 0);
    const cap = sold.length >= 4 ? 3 * median(sold) : Infinity;
    let sum = 0, weight = 0;
    for (const d of same) { const p = 0.5 ** ((today - d.ms) / DAY / HALF_LIFE); sum += p * Math.min(d.v, cap); weight += p; }
    return Math.max(0, sum / weight);
  });
}

/**
 * @param sales vendas por dia (os dias em falta contam zero), com hoje incluído
 * @param today dia de hoje em Luanda, AAAA-MM-DD
 * @param olderSales já havia vendas antes da janela de 8 semanas?
 */
export function monthForecast(sales: DaySales[], today: string, olderSales: boolean): MonthForecast {
  const now = toMs(today);
  const [y, m] = today.split('-').map(Number);
  const daysLeft = Math.round((Date.UTC(y, m, 0) - now) / DAY);
  const start = now - FORECAST_WINDOW * DAY;
  const by = new Map(sales.map((s) => [s.day, s]));
  const known = sales.map((s) => toMs(s.day)).filter((ms) => ms >= start && ms <= now);
  if (!olderSales && !known.length) return { ready: false, readyIn: null, daysLeft, restNet: 0, restGross: 0 };
  const first = olderSales ? start : Math.min(...known);
  const complete = Math.round((now - first) / DAY); // dias inteiros até ontem
  if (complete < FORECAST_MIN_DAYS) return { ready: false, readyIn: FORECAST_MIN_DAYS - complete, daysLeft, restNet: 0, restGross: 0 };

  const rest = (field: 'net' | 'gross') => {
    const past = Array.from({ length: complete }, (_, i) => { const ms = first + i * DAY; return { ms, v: by.get(toDay(ms))?.[field] ?? 0 }; });
    const mean = weekdayMeans(past, now);
    let total = Math.max(0, mean[new Date(now).getUTCDay()] - (by.get(today)?.[field] ?? 0));
    for (let i = 1; i <= daysLeft; i++) total += mean[new Date(now + i * DAY).getUTCDay()];
    return cents(total);
  };
  return { ready: true, readyIn: 0, daysLeft, restNet: rest('net'), restGross: rest('gross') };
}
