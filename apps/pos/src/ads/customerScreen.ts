/**
 * Abre / fecha o ECRÃ DO CLIENTE no segundo monitor (PC tátil de 2 ecrãs).
 *  • App Windows (Electron): janela sem moldura, em ecrã inteiro, no ecrã secundário.
 *  • Navegador (Chrome/Edge): API de gestão de janelas (getScreenDetails) para abrir
 *    a janela no ecrã secundário; o próprio ecrã do cliente põe-se em ecrã inteiro.
 * A preferência «Ativar publicidade» é do operador (guardada por conta neste posto).
 */
type Bridge = { customerDisplay?: { open(): Promise<{ ok: boolean; error?: string }>; close(): Promise<void> } };
const bridge = () => (window as unknown as { ndombaxi?: Bridge }).ndombaxi?.customerDisplay;

const KEY = (userId: string) => `lps.publicidade.cliente:${userId}`;
export const adsEnabled = (userId?: string | null) => { if (!userId) return false; try { return localStorage.getItem(KEY(userId)) === '1'; } catch { return false; } };
export const setAdsEnabled = (userId: string, on: boolean) => { try { if (on) localStorage.setItem(KEY(userId), '1'); else localStorage.removeItem(KEY(userId)); } catch { /* sem armazenamento */ } };

let win: Window | null = null;

export const displayUrl = () => `${window.location.origin}${window.location.pathname}${window.location.search}#/ecra-cliente`;

interface ScreenLike { left: number; top: number; width: number; height: number; isPrimary?: boolean; availLeft?: number; availTop?: number }

/** Abre (ou traz para a frente). Devolve uma mensagem quando não foi possível. */
export async function openCustomerScreen(): Promise<string | null> {
  const b = bridge();
  if (b) {
    const r = await b.open().catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return r.ok ? null : r.error ?? 'Não foi possível abrir o ecrã do cliente.';
  }
  if (win && !win.closed) { win.focus(); return null; }
  let target: ScreenLike | null = null;
  try {
    const gsd = (window as unknown as { getScreenDetails?: () => Promise<{ screens: ScreenLike[] }> }).getScreenDetails;
    if (gsd) {
      const d = await gsd.call(window);
      target = d.screens.find((s) => !s.isPrimary) ?? null;
      if (!target) return 'Só há um ecrã ligado. Ligue o ecrã do cliente (o do lado do cliente) e tente de novo.';
    }
  } catch { /* sem permissão: abre no ecrã atual */ }
  const f = target
    ? `popup,left=${target.availLeft ?? target.left},top=${target.availTop ?? target.top},width=${target.width},height=${target.height}`
    : 'popup,width=1280,height=800';
  win = window.open(displayUrl(), 'lps-ecra-cliente', f);
  if (!win) return 'O navegador bloqueou a janela. Permita janelas pop-up para a caixa e tente de novo.';
  return null;
}

export async function closeCustomerScreen(): Promise<void> {
  const b = bridge();
  if (b) { await b.close().catch(() => undefined); return; }
  if (win && !win.closed) win.close();
  win = null;
}
