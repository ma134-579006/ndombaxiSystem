/** Localização GPS de alta precisão (mesma fonte do Google Maps no telemóvel). */

export interface GeoFix { lat: number; lng: number; accuracy: number }

export type GeoErrorKind = 'unsupported' | 'denied' | 'unavailable' | 'timeout';
export class GeoError extends Error {
  constructor(public kind: GeoErrorKind, message: string) { super(message); this.name = 'GeoError'; }
}

const MSG: Record<GeoErrorKind, string> = {
  unsupported: 'O seu dispositivo/navegador não suporta GPS. Use um telemóvel com localização.',
  denied: 'Precisamos da sua localização GPS para entregar. Ative o GPS e PERMITA o acesso à localização para concluir a encomenda.',
  unavailable: 'Não foi possível obter o sinal de GPS. Verifique se o GPS está ligado e tente ao ar livre.',
  timeout: 'Demorou a obter o GPS. Verifique o sinal e tente novamente.',
};

/** Precisão a partir da qual o ponto é bom para entregar (GPS ao ar livre: 5–20 m). */
export const GOOD_ACCURACY = 30;

/** App instalada (Capacitor) ou navegador: diz ONDE se desbloqueia a localização. */
const inApp = () => typeof window !== 'undefined' && !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
const DENIED_HOW = () => inApp()
  ? 'A localização está desligada para a app. Abra Definições do telemóvel → Apps → LPS Kwanza → Permissões → Localização → Permitir, e toque em «Ativar GPS».'
  : 'A localização está bloqueada neste site. Toque no cadeado ao lado do endereço → Permissões → Localização → Permitir, e toque em «Ativar GPS».';

const kindOf = (err: GeolocationPositionError): GeoErrorKind =>
  err.code === err.PERMISSION_DENIED ? 'denied' : err.code === err.TIMEOUT ? 'timeout' : 'unavailable';
const toFix = (pos: GeolocationPosition): GeoFix =>
  ({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? 99999 });

/**
 * Posição PRECISA para a entrega. Dois pedidos EM PARALELO: a posição de rede (Wi-Fi/antenas,
 * chega num instante) e o GPS de alta precisão (chega uns segundos depois — ou nunca, num
 * computador ou dentro de casa). Fica com a MELHOR: termina logo que chega a ±30 m, ou ao fim de
 * `maxWaitMs` com a melhor que houver. `onProgress` mostra a precisão a melhorar.
 * Recusa da permissão → erro imediato com o caminho para desbloquear; sem sinal nenhum → erro
 * assim que os dois pedidos falharem (sem esperar pelo fim do tempo).
 * Deve ser chamada dentro do gesto do utilizador ou ao abrir o ecrã que precisa dela.
 */
export function getPreciseFix(opts: { maxWaitMs?: number; target?: number; onProgress?: (f: GeoFix) => void } = {}): Promise<GeoFix> {
  const maxWait = opts.maxWaitMs ?? 12000;
  const target = opts.target ?? GOOD_ACCURACY;
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { reject(new GeoError('unsupported', MSG.unsupported)); return; }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      reject(new GeoError('unavailable', 'A localização só funciona em ligação segura (HTTPS).')); return;
    }
    let best: GeoFix | null = null;
    let done = false;
    let id = -1;
    let quickFailed = false;
    let gpsFailed = false;
    // `live`: leitura fresca do GPS (pode terminar). A de rede pode vir da cache: só mostra o
    // progresso e serve de reserva — nunca encerra sozinha com uma posição antiga.
    const take = (f: GeoFix, live = true) => {
      if (done) return;
      if (!best || f.accuracy < best.accuracy) { best = f; opts.onProgress?.(f); }
      if (live && f.accuracy <= target) finish(f);
    };
    const failed = (err: GeolocationPositionError) => {
      if (err.code === err.PERMISSION_DENIED) { finish(null, new GeoError('denied', DENIED_HOW())); return; }
      // Os dois pedidos falharam sem nenhuma leitura: diz já (não fica 12 s a «obter»).
      if (quickFailed && gpsFailed && !best) finish(null, new GeoError(kindOf(err), MSG[kindOf(err)]));
    };
    const finish = (f: GeoFix | null, e?: GeoError) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      try { navigator.geolocation.clearWatch(id); } catch { /* */ }
      if (f) resolve(f); else reject(e ?? new GeoError('timeout', MSG.timeout));
    };
    const timer = window.setTimeout(() => {
      if (best) { finish(best); return; }
      // Nenhuma leitura a tempo: uma última tentativa de rede (posição de há 2 min, no máximo).
      navigator.geolocation.getCurrentPosition((p) => finish(toFix(p)), (err) => finish(null, err.code === err.PERMISSION_DENIED ? new GeoError('denied', DENIED_HOW()) : new GeoError(kindOf(err), MSG[kindOf(err)])),
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
    }, maxWait);
    // 1) Rede: aparece logo (± dezenas/centenas de metros) — o GPS vai afinando por cima.
    navigator.geolocation.getCurrentPosition((p) => take(toFix(p), false), (err) => { quickFailed = true; failed(err); },
      { enableHighAccuracy: false, maximumAge: 60000, timeout: Math.min(10000, maxWait) });
    // 2) GPS de alta precisão, sem cache.
    id = navigator.geolocation.watchPosition(
      (pos) => take(toFix(pos)),
      (err) => {
        // Só o TIMEOUT conta como falha do GPS (sem sinal momentâneo, ele continua a tentar).
        if (err.code === err.TIMEOUT) gpsFailed = true;
        failed(err);
      },
      // Um pouco antes do fim: se a rede também falhou, o erro aparece sem esperar o tempo todo.
      { enableHighAccuracy: true, maximumAge: 0, timeout: Math.max(3000, maxWait - 1500) },
    );
  });
}

/** Compatibilidade: uma posição precisa (ver getPreciseFix). */
export function getHighAccuracyPosition(timeoutMs = 12000): Promise<GeoFix> {
  return getPreciseFix({ maxWaitMs: timeoutMs });
}

/** Distância em metros entre dois pontos (Haversine). */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Filtro para o acompanhamento em tempo real: só envia leituras que valem a pena — melhores do
 * que a última enviada, ou uma deslocação real (maior do que o erro das duas leituras), e nunca
 * pontos de antena (> 1,5 km) depois de já haver um bom.
 */
export function worthSending(prev: GeoFix | null, f: GeoFix, msSincePrev: number): boolean {
  if (!prev) return true;
  // Igual ao servidor: 10 min sem nada melhor → qualquer leitura (até de antena) é aceite.
  if (msSincePrev > 10 * 60_000) return true;
  if (f.accuracy > 1500 && prev.accuracy <= 1500) return false;
  if (f.accuracy < prev.accuracy * 0.7) return true;
  // Igual ao servidor (keepNewFix): deslocação real = leitura boa (≤ 150 m) mais longe do que as
  // duas margens de erro somadas.
  const moved = distanceM(prev, f) > Math.max(15, f.accuracy + prev.accuracy);
  if (moved && f.accuracy <= 150) return true;
  // Igual ao servidor (keepNewFix): passados 2 min aceita uma leitura razoável; 10 min, qualquer uma.
  return msSincePrev > 2 * 60_000 && f.accuracy <= Math.max(150, prev.accuracy * 4);
}

/**
 * Observa a posição em tempo real (alta precisão) e chama `onFix` a cada leitura.
 * Devolve uma função para parar. Usado depois da encomenda, enquanto ativa.
 */
export function watchHighAccuracy(onFix: (fix: GeoFix) => void, onError?: (e: GeoError) => void): () => void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError?.(new GeoError('unsupported', MSG.unsupported));
    return () => undefined;
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => onFix(toFix(pos)),
    (err) => {
      const kind: GeoErrorKind = err.code === err.PERMISSION_DENIED ? 'denied'
        : err.code === err.TIMEOUT ? 'timeout' : 'unavailable';
      onError?.(new GeoError(kind, MSG[kind]));
    },
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
  );
  return () => { try { navigator.geolocation.clearWatch(id); } catch { /* */ } };
}
