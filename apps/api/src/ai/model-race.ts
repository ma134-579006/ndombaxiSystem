/**
 * CORRIDA ENTRE MODELOS GRATUITOS. Um modelo gratuito pode estar lento, sobrecarregado ou sem quota, e quem pergunta não tem de
 * esperar por ele: se o primeiro não responde em `gapMs`, arranca o seguinte ao lado; se falha, arranca logo. Fica a primeira
 * resposta boa e as outras são canceladas. A memória (`ModelHealth`) evita tropeçar outra vez nos que falharam há pouco.
 */
export class ModelHealth {
  private readonly m = new Map<string, { ms: number | null; badUntil: number }>();
  private at(k: string) { let e = this.m.get(k); if (!e) { e = { ms: null, badUntil: 0 }; this.m.set(k, e); } return e; }
  ok(key: string, ms: number) { const e = this.at(key); e.ms = e.ms === null ? ms : e.ms * 0.6 + ms * 0.4; e.badUntil = 0; }
  /** Quota do dia: meia hora de descanso; por minuto ou sobrecarga: um minuto; modelo que já não existe: 12 horas. */
  fail(key: string, error: string, now = Date.now()) {
    const quota = /\b(429|413)\b|quota|resource_exhausted|rate.?limit|too large/i.test(error), day = /per.?day|daily|PerDay|\bRPD\b|\bTPD\b/i.test(error), gone = /\b(404|410)\b|not found|decommission|no longer|end of life/i.test(error);
    this.at(key).badUntil = now + (gone ? 12 * 3_600_000 : quota && day ? 30 * 60_000 : 60_000);
  }
  /** Desistimos dele por ser lento: conta como demora, não como avaria. */
  slow(key: string, ms: number) { const e = this.at(key); e.ms = Math.max(e.ms ?? 0, ms); }
  /** Mantém a ordem (do melhor para o mais leve) e só passa para o fim quem está em descanso ou se sabe que demora. */
  order<T extends { key: string }>(list: readonly T[], tooSlowMs: number, now = Date.now()): T[] {
    const rank = (c: T) => { const e = this.m.get(c.key); return !e ? 0 : e.badUntil > now ? 2 : (e.ms ?? 0) > tooSlowMs ? 1 : 0; };
    return list.map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c);
  }
  report() { return [...this.m].map(([key, e]) => ({ key, ms: e.ms === null ? null : Math.round(e.ms), resting: e.badUntil > Date.now() })); }
}

export interface RaceOptions<C> { gapMs: number; maxAtOnce?: number; signal?: AbortSignal; onOk?(c: C, ms: number): void; onFail?(c: C, error: unknown, ms: number): void; onLate?(c: C, ms: number): void }
export async function race<C, T>(list: readonly C[], run: (c: C, signal: AbortSignal) => Promise<T>, o: RaceOptions<C>): Promise<T> {
  if (!list.length) throw new Error('Sem modelos para perguntar.');
  return new Promise<T>((resolve, reject) => {
    const live = new Map<C, { ctrl: AbortController; t0: number }>(); let next = 0, over = false, last: unknown = null, timer: NodeJS.Timeout | null = null; const max = o.maxAtOnce ?? 3;
    const end = () => { over = true; if (timer) clearTimeout(timer); o.signal?.removeEventListener('abort', stop); for (const [c, x] of live) { o.onLate?.(c, Date.now() - x.t0); x.ctrl.abort(); } live.clear(); };
    const stop = () => { if (over) return; for (const x of live.values()) x.ctrl.abort(); live.clear(); end(); reject(new Error('aborted')); };
    const arm = () => { if (timer) clearTimeout(timer); timer = next < list.length && live.size < max ? setTimeout(start, o.gapMs) : null; };
    const start = () => {
      if (over || next >= list.length) return; const c = list[next++], ctrl = new AbortController(), t0 = Date.now(); live.set(c, { ctrl, t0 }); arm();
      run(c, ctrl.signal).then((r) => { if (over) return; live.delete(c); o.onOk?.(c, Date.now() - t0); end(); resolve(r); }, (e: unknown) => {
        if (over) return; live.delete(c); last = e; o.onFail?.(c, e, Date.now() - t0);
        if (next < list.length) start(); else if (!live.size) { end(); reject(last instanceof Error ? last : new Error(String(last))); }
      });
    };
    if (o.signal?.aborted) return stop(); o.signal?.addEventListener('abort', stop, { once: true }); start();
  });
}
