/**
 * Abre / fecha o ECRÃ DO CLIENTE no segundo monitor (PC tátil de 2 ecrãs).
 *  • App Windows (Electron): janela sem moldura, em ecrã inteiro, no ecrã secundário.
 *  • Navegador (Chrome/Edge): API de gestão de janelas (getScreenDetails) para abrir
 *    a janela no ecrã secundário; o próprio ecrã do cliente põe-se em ecrã inteiro.
 * A preferência «Ativar publicidade» é do operador (guardada por conta neste posto).
 */
type Bridge = { customerDisplay?: { open(): Promise<{ ok: boolean; error?: string }>; auto?(): Promise<{ ok: boolean; error?: string }>; swap?(): Promise<{ ok: boolean; error?: string }>; touch?(): Promise<{ ok: boolean; error?: string }>; close(): Promise<void>; lock?(locked: boolean): Promise<{ ok: boolean }> } };
const bridge = () => (window as unknown as { ndombaxi?: Bridge }).ndombaxi?.customerDisplay;

const KEY = (userId: string) => `lps.publicidade.cliente:${userId}`;
export const adsEnabled = (userId?: string | null) => { if (!userId) return false; try { return localStorage.getItem(KEY(userId)) === '1'; } catch { return false; } };
export const setAdsEnabled = (userId: string, on: boolean) => { try { localStorage.setItem(KEY(userId), on ? '1' : '0'); } catch { /* sem armazenamento */ } };

/** O operador já escolheu (ligado ou desligado)? */
const adsChosen = (userId: string) => { try { return localStorage.getItem(KEY(userId)) !== null; } catch { return true; } };

/** App Windows, operador que nunca escolheu: se os dois ecrãs mostram o mesmo, passa a publicidade para o do cliente. */
export async function autoCustomerScreen(userId: string): Promise<void> {
  const b = bridge();
  if (!b?.auto || adsChosen(userId)) return;
  const r = await b.auto().catch(() => ({ ok: false }));
  if (r.ok && !adsChosen(userId)) { setAdsEnabled(userId, true); window.dispatchEvent(new Event('lps:publicidade')); }
}

/** App Windows: a caixa bloqueou/desbloqueou. Bloqueada, os ecrãs voltam ao normal (toque em todo o lado). */
export function screenLock(locked: boolean): void { void bridge()?.lock?.(locked).catch(() => undefined); }

/** App Windows: dá para trocar os dois ecrãs a partir da Caixa. */
export const canSwapScreens = () => !!bridge()?.swap;
/** Troca os ecrãs («swap») ou abre o acerto do toque do Windows («touch»). Devolve a mensagem de erro. */
export async function screenAction(a: 'swap' | 'touch'): Promise<string | null> {
  const f = bridge()?.[a];
  if (!f) return 'Atualize a aplicação para trocar os ecrãs.';
  const r = await f().catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
  return r.ok ? null : r.error ?? 'Não foi possível.';
}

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
  // Ecrãs já conhecidos (autorização dada antes): sem 2.º ecrã não abre nada por cima da caixa.
  const t = known ? second(known) : null;
  if (known && !t) return 'Ecrã do cliente não detetado. Ligue o 2.º monitor (no Windows: Win+P → Expandir).';
  // A janela abre JÁ, ainda no toque do operador: se esperássemos pela autorização do navegador
  // para ver os ecrãs, o toque deixava de contar e o navegador bloqueava a janela (o interruptor
  // «Ativar publicidade» não ligava). Com os ecrãs conhecidos nasce logo no 2.º ecrã.
  const at = t ? `,left=${t.availLeft ?? t.left},top=${t.availTop ?? t.top},width=${t.width},height=${t.height}` : ',width=1280,height=800';
  win = window.open(displayUrl(), 'lps-ecra-cliente', `popup${at}`);
  if (!win) return 'O navegador bloqueou a janela. Permita janelas pop-up para a caixa e tente de novo.';
  void moveToSecondScreen(win);
  return null;
}

/** Ecrãs vistos da última vez (só quando o navegador já autorizou a gestão de janelas). */
let known: ScreenLike[] | null = null;
const second = (all: ScreenLike[]) => {
  const cur = all.find((s) => window.screenX >= s.left && window.screenX < s.left + s.width) ?? all.find((s) => s.isPrimary);
  return all.find((s) => s !== cur && !s.isPrimary) ?? all.find((s) => s !== cur) ?? null;
};
async function loadScreens(): Promise<void> {
  try {
    const st = await navigator.permissions.query({ name: 'window-management' as PermissionName });
    if (st.state !== 'granted') return;
    const gsd = (window as unknown as { getScreenDetails?: () => Promise<{ screens: ScreenLike[]; addEventListener(t: string, f: () => void): void }> }).getScreenDetails;
    if (!gsd) return;
    const d = await gsd.call(window);
    known = d.screens;
    d.addEventListener('screenschange', () => { known = d.screens; });
  } catch { /* navegador sem esta API */ }
}
if (typeof window !== 'undefined' && !bridge()) void loadScreens();

/** Leva a janela do cliente para o ecrã secundário (API de gestão de janelas, se autorizada). */
async function moveToSecondScreen(w: Window): Promise<void> {
  try {
    const gsd = (window as unknown as { getScreenDetails?: () => Promise<{ screens: ScreenLike[] }> }).getScreenDetails;
    if (!gsd) return;
    const d = await gsd.call(window);
    // Sem 2.º ecrã ligado: fica na janela normal (pode ser arrastada para o ecrã do cliente).
    known = d.screens;
    const t = second(d.screens);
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
