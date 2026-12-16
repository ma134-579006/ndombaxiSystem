/**
 * Canal CAIXA → ECRÃ DO CLIENTE (mesmo posto, 2 ecrãs). A caixa publica o estado do carrinho
 * e o ecrã do cliente mostra-o por cima da publicidade, em tempo real.
 *  • BroadcastChannel (Chrome, Edge, Firefox, Safari 15.4+ e a app Windows, que abre o ecrã
 *    do cliente na mesma origem);
 *  • localStorage + evento «storage» como recurso para navegadores antigos.
 * Só passa o que o cliente pode ver no ecrã dele: nomes, quantidades e valores.
 */
export interface CustomerLine { name: string; qty: number; total: number; discount?: number }
export type CustomerState =
  | { kind: 'idle'; store?: string }
  | { kind: 'cart'; store?: string; lines: CustomerLine[]; count: number; discount: number; total: number }
  | { kind: 'paid'; store?: string; total: number; tendered?: number; change?: number; number?: string; method?: string };

const CHANNEL = 'lps-ecra-cliente';
const KEY = 'lps.ecra-cliente.estado';
let bc: BroadcastChannel | null = null;
const channel = () => {
  if (bc) return bc;
  try { bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null; } catch { bc = null; }
  return bc;
};

let last = '';
/** Publica o estado (ignora repetições iguais). */
export function publishCustomerState(s: CustomerState) {
  const msg = JSON.stringify({ ...s, at: Date.now() });
  const body = JSON.stringify(s);
  if (body === last) return;
  last = body;
  channel()?.postMessage(msg);
  try { localStorage.setItem(KEY, msg); } catch { /* sem armazenamento */ }
}

/** Último estado conhecido (ao abrir o ecrã do cliente já com uma venda a decorrer). */
export function readCustomerState(): CustomerState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as CustomerState & { at?: number };
    // Estado com mais de 30 min não interessa (caixa fechada ou outra sessão).
    if (!v.at || Date.now() - v.at > 30 * 60_000) return null;
    return v;
  } catch { return null; }
}

/** Ouve a caixa. Devolve a função para deixar de ouvir. */
export function onCustomerState(cb: (s: CustomerState) => void): () => void {
  const parse = (raw: unknown) => { try { if (typeof raw === 'string') cb(JSON.parse(raw) as CustomerState); } catch { /* ignora */ } };
  const c = channel();
  const onMsg = (e: MessageEvent) => parse(e.data);
  const onStore = (e: StorageEvent) => { if (e.key === KEY) parse(e.newValue); };
  c?.addEventListener('message', onMsg);
  window.addEventListener('storage', onStore);
  return () => { c?.removeEventListener('message', onMsg); window.removeEventListener('storage', onStore); };
}
