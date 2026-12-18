/**
 * GPS na app WINDOWS: o Electron não tem localização no Windows sem uma chave da Google, por
 * isso a app pede a posição ao serviço de localização do próprio Windows (ponte `ndombaxi.geo`)
 * e este módulo põe-na por baixo de `navigator.geolocation`. Assim a bússola de rota, as Câmaras,
 * o GodsEye e o KwanzaTrust funcionam sem mudar uma linha. No site e no Android não faz nada.
 */
type Fix = { lat: number; lon: number; acc: number; alt: number | null; ts: number };
type Result = { ok: true; fix: Fix } | { ok: false; code: 1 | 2 | 3; message: string };
type Bridge = { get(o?: { maxAgeMs?: number; timeoutMs?: number }): Promise<Result>; openSettings?(): Promise<void> };

const ERR = { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as const;

function toPosition(f: Fix): GeolocationPosition {
  const coords = {
    latitude: f.lat, longitude: f.lon, accuracy: f.acc, altitude: f.alt, altitudeAccuracy: null, heading: null, speed: null,
    toJSON() { return { latitude: f.lat, longitude: f.lon, accuracy: f.acc, altitude: f.alt, altitudeAccuracy: null, heading: null, speed: null }; },
  };
  return { coords, timestamp: f.ts, toJSON() { return { coords: coords.toJSON(), timestamp: f.ts }; } } as unknown as GeolocationPosition;
}
function toError(code: 1 | 2 | 3, message: string): GeolocationPositionError {
  return { code, message, ...ERR } as unknown as GeolocationPositionError;
}

export function installDesktopGeo(): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  const bridge = (window as unknown as { ndombaxi?: { geo?: Bridge } }).ndombaxi?.geo;
  if (!bridge?.get) return;
  let settingsOpened = false;
  const ask = (o: PositionOptions | undefined, maxAge: number): Promise<Result> =>
    bridge.get({ maxAgeMs: o?.maximumAge ?? maxAge, timeoutMs: o?.timeout != null && Number.isFinite(o.timeout) ? Math.max(1000, o.timeout) : 20_000 })
      .catch(() => ({ ok: false as const, code: 2 as const, message: 'Não foi possível ler a localização do Windows.' }))
      .then((r) => {
        // Localização do Windows desligada: abre as definições certas UMA vez por sessão.
        if (!r.ok && r.code === 1 && !settingsOpened) { settingsOpened = true; void bridge.openSettings?.().catch(() => undefined); }
        return r;
      });

  const watches = new Map<number, number>();
  let seq = 0;
  const geo: Geolocation = {
    getCurrentPosition(ok, fail, o) {
      void ask(o, 0).then((r) => (r.ok ? ok(toPosition(r.fix)) : fail?.(toError(r.code, r.message))));
    },
    watchPosition(ok, fail, o) {
      const id = ++seq;
      let lastTs = -1;
      let lastErr = 0;
      let busy = false; // nunca dois pedidos ao mesmo tempo (o anterior pode esperar até ao timeout)
      const tick = () => {
        if (busy) return;
        busy = true;
        void ask(o, 5000).then((r) => {
          busy = false;
          if (!watches.has(id)) return;
          if (r.ok) { lastErr = 0; if (r.fix.ts !== lastTs) { lastTs = r.fix.ts; ok(toPosition(r.fix)); } }
          else { lastTs = -1; if (r.code !== lastErr) { lastErr = r.code; fail?.(toError(r.code, r.message)); } } // o mesmo erro só uma vez; ao recuperar, volta a entregar a posição
        });
      };
      watches.set(id, window.setInterval(tick, 3000));
      tick();
      return id;
    },
    clearWatch(id) {
      const t = watches.get(id);
      if (t != null) { window.clearInterval(t); watches.delete(id); }
    },
  };
  try {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, get: () => geo });
  } catch { /* navegador sem suporte: fica o original */ }
}
