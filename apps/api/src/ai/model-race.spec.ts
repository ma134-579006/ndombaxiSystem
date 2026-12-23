import { ModelHealth, race } from './model-race';
const depois = <T>(ms: number, v: T | Error, s?: AbortSignal) => new Promise<T>((ok, no) => { const t = setTimeout(() => (v instanceof Error ? no(v) : ok(v)), ms); s?.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }); });

describe('corrida entre modelos', () => {
  it('o primeiro responde depressa: não se gasta a quota de mais nenhum', async () => { const usados: string[] = []; expect(await race(['a', 'b'], (c, s) => { usados.push(c); return depois(5, c, s); }, { gapMs: 60 })).toBe('a'); expect(usados).toEqual(['a']); });
  it('o primeiro está lento: responde o segundo e o lento é cancelado', async () => {
    const cancelado: string[] = [], tarde: string[] = []; const t = Date.now(); const r = await race(['lento', 'rapido'], (c, s) => { s.addEventListener('abort', () => cancelado.push(c)); return depois(c === 'lento' ? 5000 : 10, c, s); }, { gapMs: 40, onLate: (c) => tarde.push(c) });
    expect(r).toBe('rapido'); expect(Date.now() - t).toBeLessThan(1000); expect(cancelado).toEqual(['lento']); expect(tarde).toEqual(['lento']);
  });
  it('uma falha passa logo ao seguinte, sem esperar', async () => { const falhas: string[] = []; const t = Date.now(); expect(await race(['sem-quota', 'bom'], (c, s) => depois(2, c === 'bom' ? c : new Error('429 quota'), s), { gapMs: 3000, onFail: (c) => falhas.push(c) })).toBe('bom'); expect(Date.now() - t).toBeLessThan(1000); expect(falhas).toEqual(['sem-quota']); });
  it('todos falham: devolve o último erro', async () => { await expect(race(['a', 'b', 'c'], (c, s) => depois(1, new Error(`falhou ${c}`), s), { gapMs: 5 })).rejects.toThrow(/falhou/); });
  it('nunca mais do que o limite ao mesmo tempo', async () => { let vivos = 0, pico = 0; await race(['a', 'b', 'c', 'd', 'e'], async (c, s) => { vivos++; pico = Math.max(pico, vivos); try { return await depois(c === 'a' ? 120 : 4000, c, s); } finally { vivos--; } }, { gapMs: 10, maxAtOnce: 2 }); expect(pico).toBe(2); });
  it('a pessoa fechou a conversa: pára tudo', async () => { const c = new AbortController(); const p = race(['a'], (x, s) => depois(5000, x, s), { gapMs: 10, signal: c.signal }); setTimeout(() => c.abort(), 10); await expect(p).rejects.toThrow('aborted'); });
});
describe('memória dos modelos', () => {
  const L = ['a', 'b', 'c'].map((key) => ({ key })), ids = (h: ModelHealth, now: number) => h.order(L, 8000, now).map((x) => x.key);
  it('sem quota vai para o fim e volta sozinho', () => { const h = new ModelHealth(), t = 1e12; h.fail('a', 'respondeu 429: rate limit', t); expect(ids(h, t)).toEqual(['b', 'c', 'a']); expect(ids(h, t + 61_000)).toEqual(['a', 'b', 'c']); h.fail('a', '429 quota per day', t); expect(ids(h, t + 61_000)).toEqual(['b', 'c', 'a']); });
  it('quem demora demais perde a vez para os rápidos, e recupera-a quando melhora', () => { const h = new ModelHealth(), t = 1e12; h.slow('a', 20_000); expect(ids(h, t)).toEqual(['b', 'c', 'a']); for (let i = 0; i < 6; i++) h.ok('a', 900); expect(ids(h, t)).toEqual(['a', 'b', 'c']); });
});
