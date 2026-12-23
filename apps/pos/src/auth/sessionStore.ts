/**
 * Onde vive a sessão do login: SÓ em sessionStorage — morre ao fechar a janela/app,
 * e ao abrir de novo pede SEMPRE o login.
 *
 * Bug corrigido (2026-11-29, «abri a app e entrou direto no painel de admin sem
 * login»): o «Lembrar-me» chegou a guardar também a sessão em localStorage; quem
 * tinha o e-mail lembrado ficava com a caixa marcada e passava a entrar sem login.
 * O «Lembrar-me» volta a lembrar APENAS o e-mail (Login.tsx). As sessões que ficaram
 * guardadas no aparelho por essa versão são apagadas ao carregar este módulo.
 */
const FLAG = 'ndx:caixa_remember';
const PFX = 'ndx.pos.rm.';

function purgePersisted(): void {
  try {
    localStorage.removeItem(FLAG);
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith(PFX)) localStorage.removeItem(k); }
  } catch { /* sem armazenamento */ }
}
purgePersisted();

/** Mantido por compatibilidade: a sessão nunca é guardada para lá da janela. */
export function setRememberSession(_on: boolean): void { purgePersisted(); }
export function isRememberSession(): boolean { return false; }

/** Estado do ecrã de bloqueio (components/IdleLock): vive e morre com a sessão. */
export const LOCK_KEY = 'ndombaxi.pos.idle';

/** Mesmo contrato que sessionStorage (getItem/setItem/removeItem). */
export const sess = {
  getItem(k: string): string | null {
    try { return sessionStorage.getItem(k); } catch { return null; }
  },
  setItem(k: string, v: string): void {
    try { sessionStorage.setItem(k, v); } catch { /* */ }
  },
  removeItem(k: string): void {
    try { sessionStorage.removeItem(k); } catch { /* */ }
  },
};
