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
  // A janela abre JÁ, ainda no toque do operador: se esperássemos pela autorização do navegador
  // para ver os ecrãs, o toque deixava de contar e o navegador bloqueava a janela (o interruptor
  // «Ativar publicidade» não ligava). Depois de aberta, passa para o 2.º ecrã se houver.
  win = window.open(displayUrl(), 'lps-ecra-cliente', 'popup,width=1280,height=800');
  if (!win) return 'O navegador bloqueou a janela. Permita janelas pop-up para a caixa e tente de novo.';
  void moveToSecondScreen(win);
  return null;
}

/** Leva a janela do cliente para o ecrã secundário (API de gestão de janelas, se autorizada). */
async function moveToSecondScreen(w: Window): Promise<void> {
  try {
    const gsd = (window as unknown as { getScreenDetails?: () => Promise<{ screens: ScreenLike[] }> }).getScreenDetails;
    if (!gsd) return;
    const d = await gsd.call(window);
    // Sem 2.º ecrã ligado: fica na janela normal (pode ser arrastada para o ecrã do cliente).
    const t = d.screens.find((s) => !s.isPrimary);
    if (!t || w.closed) return;
    w.moveTo(t.availLeft ?? t.left, t.availTop ?? t.top);
    w.resizeTo(t.width, t.height);
  } catch { /* sem autorização: a janela fica onde abriu */ }
}

export async function closeCustomerScreen(): Promise<void> {
  const b = bridge();
  if (b) { await b.close().catch(() => undefined); return; }
  if (win && !win.closed) win.close();
  win = null;
}
