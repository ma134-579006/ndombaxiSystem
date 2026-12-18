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

/** Aparelho e navegador (para dizer ONDE se liga a localização). */
function platform(): { os: 'ios' | 'android' | 'mac' | 'windows' | 'other'; browser: 'safari' | 'chrome' | 'edge' | 'firefox' | 'samsung' | 'opera' | 'other'; app: 'windows' | 'android' | null } {
  const w = window as unknown as { ndombaxi?: { version?: unknown }; __NDOMBAXI_NATIVE__?: boolean; Capacitor?: unknown };
  const ua = navigator.userAgent || '';
  const iPadOS = /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  const os = /iPhone|iPad|iPod/.test(ua) || iPadOS ? 'ios' : /Android/.test(ua) ? 'android' : /Macintosh|Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : 'other';
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'edge' : /SamsungBrowser/.test(ua) ? 'samsung' : /OPR\/|Opera/.test(ua) ? 'opera'
    : /Firefox|FxiOS/.test(ua) ? 'firefox' : /Chrome|CriOS|Chromium/.test(ua) ? 'chrome' : /Safari/.test(ua) ? 'safari' : 'other';
  const app = w.ndombaxi?.version ? 'windows' : w.__NDOMBAXI_NATIVE__ || w.Capacitor ? 'android' : null;
  return { os, browser, app };
}

/**
 * Mensagem quando o GPS falha, com o caminho EXATO para o aparelho e o navegador em uso
 * (iPhone/iPad, Android, Windows, Mac; Safari, Chrome, Edge, Firefox, Samsung, Opera; apps).
 * code: 1 = recusado, 2 = indisponível, 3 = demorou.
 */
export function geoHelp(code: number): string {
  const { os, browser, app } = platform();
  if (code === 1) {
    if (app === 'android') return 'A localização está desligada para a app: Definições › Apps › LPS Vendas › Permissões › Localização › Permitir (e «Usar localização precisa»).';
    if (app === 'windows') return 'Ligue a localização do Windows: Definições › Privacidade e segurança › Localização › ligar «Serviços de localização» e «Permitir que as aplicações de ambiente de trabalho acedam à sua localização».';
    if (os === 'ios') {
      const b = browser === 'chrome' ? 'Chrome' : browser === 'firefox' ? 'Firefox' : browser === 'edge' ? 'Edge' : 'Sites do Safari';
      return `No iPhone/iPad: Definições › Privacidade e segurança › Serviços de localização › ligar, e em «${b}» escolher «Ao usar a app» com «Localização exata». Depois recarregue a página e toque em «Permitir».`;
    }
    if (os === 'android') {
      if (browser === 'samsung') return 'No Samsung Internet: menu › Definições › Sites e transferências › Permissões do site › Localização › permitir este site. Confirme também a localização ligada no telemóvel.';
      if (browser === 'firefox') return 'No Firefox: toque no cadeado › Permissões › Localização › Permitir. Confirme também a localização ligada no telemóvel.';
      return 'No Android: toque no cadeado ao lado do endereço › Permissões › Localização › Permitir, e confirme a localização ligada no telemóvel (Definições › Localização). Depois recarregue.';
    }
    if (os === 'mac') {
      const b = browser === 'safari' ? 'Safari › Definições › Sites › Localização › Permitir' : 'o cadeado ao lado do endereço › Localização › Permitir';
      return `No Mac: Definições do Sistema › Privacidade e segurança › Serviços de localização › ligar para o navegador; e em ${b}. Depois recarregue.`;
    }
    if (browser === 'firefox') return 'No Firefox: clique no ícone à esquerda do endereço › Permissões › Aceder à sua localização › retirar o bloqueio, e recarregue. No Windows confirme também Definições › Privacidade › Localização ligada.';
    return 'O navegador bloqueou a localização: clique no cadeado ao lado do endereço › Localização › Permitir, e recarregue. No Windows confirme também Definições › Privacidade › Localização ligada.';
  }
  if (app === 'windows') return 'O Windows não deu a posição: confirme que a localização do Windows está ligada (Definições › Privacidade › Localização).';
  if (os === 'ios' || os === 'android') return code === 3
    ? 'O GPS está a demorar: vá para perto de uma janela ou ao ar livre e tente de novo.'
    : 'Não foi possível obter a posição: ligue a localização do telemóvel (modo «preciso») e tente de novo.';
  return 'Não foi possível obter a posição deste computador: confirme a localização do sistema ligada e o Wi-Fi ativo, e tente de novo.';
}
