/**
 * Posição do aparelho para o painel. Pede ao mesmo tempo a leitura de ALTA PRECISÃO (GPS) e a
 * de REDE (Wi-Fi/IP, com cache): num PC o pedido de alta precisão costuma dar TIMEOUT, enquanto
 * a de rede responde logo. Fica com a melhor que chegar: termina quando chega a `target` metros
 * ou no fim de `maxWaitMs` com a melhor que houver. Só falha se a permissão for recusada ou se
 * nenhuma das duas responder.
 */
export interface Fix { lat: number; lng: number; accuracy: number }
export type GeoFail = 'unsupported' | 'denied' | 'unavailable';

export function bestPosition(opts: { target?: number; maxWaitMs?: number; onProgress?: (f: Fix) => void } = {}): Promise<Fix> {
  const target = opts.target ?? 30;
  const maxWait = opts.maxWaitMs ?? 12_000;
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { reject(Object.assign(new Error('unsupported'), { kind: 'unsupported' as GeoFail })); return; }
    let best: Fix | null = null;
    let done = false;
    let pending = 2; // rede + alta precisão (a 1.ª leitura do watch conta)
    let watchId = -1;
    const finish = (err?: GeoFail) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      try { navigator.geolocation.clearWatch(watchId); } catch { /* */ }
      if (best) resolve(best);
      else reject(Object.assign(new Error(err ?? 'unavailable'), { kind: err ?? 'unavailable' }));
    };
    const take = (p: GeolocationPosition) => {
      const f = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy || 99_999 };
      if (!best || f.accuracy < best.accuracy) { best = f; opts.onProgress?.(f); }
      if (best.accuracy <= target) finish();
    };
    const failed = (e: GeolocationPositionError) => {
      if (e.code === e.PERMISSION_DENIED) { finish('denied'); return; }
      if (--pending <= 0 && !best) finish('unavailable');
    };
    const timer = window.setTimeout(() => finish(), maxWait);
    // Rede (rápida, aceita cache de 2 min) e GPS (sem cache) em paralelo.
    navigator.geolocation.getCurrentPosition(take, failed, { enableHighAccuracy: false, timeout: maxWait, maximumAge: 120_000 });
    watchId = navigator.geolocation.watchPosition(take, failed, { enableHighAccuracy: true, timeout: maxWait, maximumAge: 0 });
  });
}

export const geoFailKind = (e: unknown): GeoFail => ((e as { kind?: GeoFail })?.kind ?? 'unavailable');
