/**
 * Ligações diretas dos avisos (e-mail/WhatsApp): «/?s=<página>&ref=<registo>» ou «&chat=<conversa>».
 * O App guarda o registo pedido aqui; a página certa lê-o UMA vez (takeDeepRef) e abre-o.
 */
const KEY = 'lps.deepRef';

export function saveDeepRef(section: string, ref: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ s: section, ref, at: Date.now() })); } catch { /* modo privado */ }
}

/** Registo pedido para esta página (e só uma vez; expira ao fim de 10 min).
 *  O React (modo estrito) pode chamar duas vezes seguidas: a 2.ª leitura, nos 5 s seguintes, devolve o mesmo. */
const recentRefs = new Map<string, { ref: string | null; at: number }>();
export function takeDeepRef(section: string): string | null {
  const hit = recentRefs.get(section);
  if (hit && Date.now() - hit.at < 5000) return hit.ref;
  const ref = readDeepRef(section);
  if (ref) recentRefs.set(section, { ref, at: Date.now() });
  return ref;
}
function readDeepRef(section: string): string | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null') as { s: string; ref: string; at: number } | null;
    if (!v || v.s !== section || Date.now() - v.at > 600_000) return null;
    sessionStorage.removeItem(KEY);
    return /^[\w-]{1,80}$/.test(v.ref) ? v.ref : null;
  } catch { return null; }
}

const PENDING = 'lps.pendingLink';
/** Chaves da sessão do painel (auth/AuthContext.tsx). */
const SESSION_KEYS = ['ndombaxi.web.access', 'ndombaxi.web.refresh', 'ndombaxi.web.session_start', 'ndombaxi.web.shadow', 'ndombaxi.web.prevaccess', 'ndombaxi.web.prevrefresh'];

/**
 * Link de um aviso (e-mail/WhatsApp): «/?s=<página>[&ref|&chat=<registo>][&telemovel=1]».
 * Corre ANTES do painel arrancar: guarda o destino, TERMINA a sessão desta janela (o link pede
 * SEMPRE login — quem tiver o link sem a conta não entra) e limpa o endereço. Depois do login,
 * `takePendingLink` leva exatamente à página/registo do aviso.
 */
export function captureNotificationLink(): void {
  try {
    const q = new URLSearchParams(window.location.search);
    const s = q.get('s');
    const tel = q.get('telemovel') === '1';
    if (!s && !tel) return;
    const ref = q.get('chat') || q.get('ref') || '';
    sessionStorage.setItem(PENDING, JSON.stringify({ s: s && /^[a-z0-9_-]{2,40}$/i.test(s) ? s : 'profile', ref, tel, at: Date.now() }));
    for (const k of SESSION_KEYS) sessionStorage.removeItem(k);
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  } catch { /* sem armazenamento */ }
}

/** Destino pendente de um aviso (lido uma vez, depois do login; expira em 30 min).
 *  Idempotente na mesma página (o React pode correr o inicializador duas vezes). */
let taken: { v: string | null } | null = null;
export function takePendingLink(): string | null {
  if (taken) return taken.v;
  taken = { v: readPending() };
  return taken.v;
}
function readPending(): string | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(PENDING) || 'null') as { s: string; ref: string; tel: boolean; at: number } | null;
    sessionStorage.removeItem(PENDING);
    if (!v || Date.now() - v.at > 30 * 60_000) return null;
    if (v.tel) sessionStorage.setItem('lps.focusPhone', '1');
    if (v.ref) saveDeepRef(v.s, v.ref);
    return v.s;
  } catch { return null; }
}

/** Há um aviso à espera do login? (abre logo o ecrã de login, sem passar pela página inicial). */
export function hasPendingLink(): boolean {
  try { return !!sessionStorage.getItem(PENDING); } catch { return false; }
}
