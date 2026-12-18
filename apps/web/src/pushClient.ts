/**
 * Notificações do telemóvel e do computador (como as do Facebook): «Tens uma nova mensagem» /
 * «Tens uma nova notificação», com o logótipo e o nome, mesmo com o separador fechado.
 *
 *  - Navegador (Chrome, Edge, Firefox, Safari 16.4+, Android): Web Push com o service worker
 *    `/push-sw.js`; o servidor envia (ver api/src/common/notify/push.service.ts).
 *  - Apps (Windows/Electron e Android/Capacitor), onde não há Web Push: a própria app mostra a
 *    notificação do sistema quando os contadores sobem (`localNotify`).
 *
 * A autorização é pedida no primeiro toque/clique na página (os navegadores exigem um gesto).
 */
type Sub = PushSubscriptionJSON;
type W = Window & { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, { show?: (o: { title: string; body: string; url?: string }) => Promise<unknown>; requestPermission?: () => Promise<unknown> } | undefined> } };

const isApp = (): boolean => {
  const w = window as W;
  return /Electron/i.test(navigator.userAgent) || !!w.Capacitor?.isNativePlatform?.();
};

let pushOn = false;
/** Há Web Push ativo neste aparelho? (então as notificações vêm do servidor, não da página). */
export const pushActive = (): boolean => pushOn;

function keyBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Espera pelo primeiro gesto do utilizador e pede a autorização das notificações. */
function askOnGesture(): Promise<NotificationPermission> {
  return new Promise((resolve) => {
    const go = () => {
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      void Promise.resolve(Notification.requestPermission()).then(resolve, () => resolve('denied'));
    };
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
  });
}

/**
 * Liga as notificações deste aparelho à conta. `key()` devolve a chave pública do servidor e
 * `save(sub)` guarda a subscrição na conta com sessão. Repetir é seguro (atualiza).
 */
export async function enablePush(key: () => Promise<{ key: string }>, save: (s: Sub) => Promise<unknown>): Promise<void> {
  try {
    if (isApp()) {
      // Android 13+: a app pede a autorização das notificações do sistema.
      const p = (window as W).Capacitor?.Plugins?.LpsNotify;
      if (p?.requestPermission) await p.requestPermission().catch(() => undefined);
      else if ('Notification' in window && Notification.permission === 'default') void askOnGesture();
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    if (Notification.permission === 'denied') return;
    const reg = await navigator.serviceWorker.register('/push-sw.js', { scope: '/' });
    if (Notification.permission === 'default' && (await askOnGesture()) !== 'granted') return;
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const { key: k } = await key();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(k) as BufferSource });
    await save(sub.toJSON());
    pushOn = true;
  } catch { /* sem suporte ou sem rede: fica a notificação dentro da app */ }
}

/** Notificação do sistema mostrada pela própria app (Windows/Android) quando não há Web Push. */
export function localNotify(title: string, body: string, icon = '/logo.png', url?: string): void {
  if (pushOn) return;
  try {
    const p = (window as W).Capacitor?.Plugins?.LpsNotify;
    if (p?.show) { void p.show({ title, body, url }).catch(() => undefined); return; }
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, icon, tag: body });
    n.onclick = () => { window.focus(); if (url) location.href = url; n.close(); };
  } catch { /* sem notificações neste aparelho */ }
}

/** Contador que subiu → notificação (uma por subida). Devolve o valor para guardar. */
export function notifyOnRise(prev: number | null, next: number, title: string, kind: 'message' | 'notification', icon?: string): number {
  if (prev !== null && next > prev) localNotify(title, kind === 'message' ? 'Tens uma nova mensagem' : 'Tens uma nova notificação', icon);
  return next;
}

/**
 * Terminar sessão: este aparelho deixa de receber as notificações desta conta (num posto
 * partilhado, o próximo utilizador não vê os avisos do anterior). O serviço de push invalida a
 * subscrição e o servidor apaga-a no envio seguinte.
 */
export async function disablePush(): Promise<void> {
  pushOn = false;
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch { /* sem suporte */ }
}
