/** Localização GPS de alta precisão (mesma fonte do Google Maps no telemóvel). */

/** `source`: GPS (alta precisão), NETWORK (Wi-Fi/antenas) ou MANUAL (o cliente confirmou no mapa). */
/** Precisão de um ponto confirmado no mapa (igual a MANUAL_ACCURACY no servidor). */
export const MANUAL_ACCURACY = 15;
export interface GeoFix { lat: number; lng: number; accuracy: number; source?: 'GPS' | 'NETWORK' | 'MANUAL' }

/** Acima disto pede-se ao cliente que confirme o ponto no mapa (Wi-Fi/antenas: ±100 m a km). */
export const CONFIRM_ACCURACY = 50;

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

/** Aparelho, navegador e app (para dizer ONDE se liga a localização). */
function platform(): { os: 'ios' | 'android' | 'mac' | 'windows' | 'other'; browser: 'safari' | 'chrome' | 'edge' | 'firefox' | 'samsung' | 'opera' | 'other'; app: 'windows' | 'mobile' | null } {
  if (typeof navigator === 'undefined') return { os: 'other', browser: 'other', app: null };
  const w = window as unknown as { ndombaxi?: { version?: unknown }; Capacitor?: { isNativePlatform?: () => boolean } };
  const ua = navigator.userAgent || '';
  const iPadOS = /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  const os = /iPhone|iPad|iPod/.test(ua) || iPadOS ? 'ios' : /Android/.test(ua) ? 'android' : /Macintosh|Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : 'other';
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'edge' : /SamsungBrowser/.test(ua) ? 'samsung' : /OPR\/|Opera/.test(ua) ? 'opera'
    : /Firefox|FxiOS/.test(ua) ? 'firefox' : /Chrome|CriOS|Chromium/.test(ua) ? 'chrome' : /Safari/.test(ua) ? 'safari' : 'other';
  const app = w.ndombaxi?.version ? 'windows' : w.Capacitor?.isNativePlatform?.() ? 'mobile' : null;
  return { os, browser, app };
}

/**
 * O caminho EXATO para ligar a localização no aparelho e navegador em uso (iPhone/iPad, Android,
 * Windows, Mac; Safari, Chrome, Edge, Firefox, Samsung, Opera; apps LPS). kind: denied/unavailable/timeout.
 */
export function geoHelp(kind: GeoErrorKind): string {
  const { os, browser, app } = platform();
  const appName = typeof location !== 'undefined' && /kwanza/i.test(location.pathname + location.hash) ? 'LPS Kwanza' : 'LPS Loja';
  if (kind === 'denied') {
    if (app === 'mobile' && os === 'ios') return `No iPhone/iPad: Definições › ${appName} › Localização › «Ao usar a app» e «Localização exata». Depois toque em «Ativar GPS».`;
    if (app === 'mobile') return `Definições do telemóvel › Apps › ${appName} › Permissões › Localização › Permitir (e «Usar localização precisa»). Depois toque em «Ativar GPS».`;
    if (app === 'windows') return 'Definições do Windows › Privacidade e segurança › Localização › ligar «Serviços de localização» e «Permitir que as aplicações de ambiente de trabalho acedam à sua localização».';
    if (os === 'ios') {
      const b = browser === 'chrome' ? 'Chrome' : browser === 'firefox' ? 'Firefox' : browser === 'edge' ? 'Edge' : 'Sites do Safari';
      return `No iPhone/iPad: Definições › Privacidade e segurança › Serviços de localização › ligar, e em «${b}» escolher «Ao usar a app» com «Localização exata». Depois recarregue e toque em «Permitir».`;
    }
    if (os === 'android') {
      if (browser === 'samsung') return 'Samsung Internet: menu › Definições › Sites e transferências › Permissões do site › Localização › permitir este site. Confirme a localização ligada no telemóvel.';
      if (browser === 'firefox') return 'Firefox: toque no cadeado › Permissões › Localização › Permitir. Confirme a localização ligada no telemóvel.';
      return 'Toque no cadeado ao lado do endereço › Permissões › Localização › Permitir, e confirme a localização ligada no telemóvel (Definições › Localização). Depois recarregue.';
    }
    if (os === 'mac') {
      const b = browser === 'safari' ? 'Safari › Definições › Sites › Localização › Permitir' : 'o cadeado ao lado do endereço › Localização › Permitir';
      return `No Mac: Definições do Sistema › Privacidade e segurança › Serviços de localização › ligar para o navegador; e em ${b}. Depois recarregue.`;
    }
    if (browser === 'firefox') return 'Firefox: ícone à esquerda do endereço › Permissões › Aceder à sua localização › retirar o bloqueio, e recarregue. No Windows: Definições › Privacidade › Localização ligada.';
    return 'Clique no cadeado ao lado do endereço › Localização › Permitir, e recarregue. No Windows: Definições › Privacidade › Localização ligada.';
  }
  if (kind === 'unsupported') return MSG.unsupported;
  if (app === 'windows') return 'O Windows não deu a posição: ligue a localização do Windows (Definições › Privacidade › Localização).';
  if (os === 'ios' || os === 'android') return kind === 'timeout'
    ? 'O GPS está a demorar: vá para perto de uma janela ou ao ar livre e tente de novo.'
    : 'Não foi possível obter a posição: ligue a localização do telemóvel (modo «preciso») e tente de novo.';
  return 'Não foi possível obter a posição deste computador: ligue a localização do sistema e o Wi-Fi, e tente de novo.';
}
const DENIED_HOW = () => geoHelp('denied');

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
      if (quickFailed && gpsFailed && !best) finish(null, new GeoError(kindOf(err), geoHelp(kindOf(err))));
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
      navigator.geolocation.getCurrentPosition((p) => finish({ ...toFix(p), source: 'NETWORK' }), (err) => finish(null, err.code === err.PERMISSION_DENIED ? new GeoError('denied', DENIED_HOW()) : new GeoError(kindOf(err), geoHelp(kindOf(err)))),
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
    }, maxWait);
    // 1) Rede: aparece logo (± dezenas/centenas de metros) — o GPS vai afinando por cima.
    navigator.geolocation.getCurrentPosition((p) => take({ ...toFix(p), source: 'NETWORK' }, false), (err) => { quickFailed = true; failed(err); },
      { enableHighAccuracy: false, maximumAge: 60000, timeout: Math.min(10000, maxWait) });
    // 2) GPS de alta precisão, sem cache.
    id = navigator.geolocation.watchPosition(
      // O watch de alta precisão também pode devolver Wi-Fi/antenas: acima de 100 m não é GPS.
      (pos) => { const f = toFix(pos); take({ ...f, source: f.accuracy <= 100 ? 'GPS' : 'NETWORK' }); },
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
  // Igual ao servidor: o ponto do mapa não pode ir para longe da última posição medida.
  if (f.source === 'MANUAL') return distanceM(prev, f) <= Math.min(5000, Math.max(3000, 3 * prev.accuracy));
  // Igual ao servidor: o ponto confirmado no mapa só cede a um GPS bom (≤ 30 m) ou a uma
  // deslocação real com leitura boa (≤ 50 m, mais longe do que ela + 30 m).
  if (prev.source === 'MANUAL') return f.accuracy <= 30 || (f.accuracy <= 50 && distanceM(prev, f) > f.accuracy + 30);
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
      onError?.(new GeoError(kind, geoHelp(kind)));
    },
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
  );
  return () => { try { navigator.geolocation.clearWatch(id); } catch { /* */ } };
}
