/**
 * PORTAS DE ENTRADA do sistema: por onde alguém de fora consegue bater. Na internet só está aberta a porta
 * 443 (HTTPS); lá dentro, cada entrada tem o seu nome, para o agente dizer ao Super Admin por ONDE tentaram.
 *  • `auto`     — o sistema pode fechá-la sozinho por uns minutos, num ataque vindo de muitos endereços
 *                 (só entradas que não param vendas nem impedem ninguém de trabalhar);
 *  • `closable` — o Super Admin pode fechá-la. O login do próprio Super Admin nunca fecha.
 */
export interface Door { id: string; label: string; match: RegExp; closable: boolean; auto: boolean; closed: string }

const SHUT = 'Esta entrada está fechada por uns minutos por segurança. Tente mais tarde.';
export const DOORS: Door[] = [
  { id: 'login-super', label: 'Login do Super Admin', match: /^\/auth\/super-admin(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'login', label: 'Login do painel e da caixa', match: /^\/auth\/login(\/|$)/, closable: true, auto: false, closed: 'O login está fechado por uns minutos por segurança. Quem já entrou continua a trabalhar.' },
  { id: 'senha', label: 'Recuperação de palavra-passe', match: /^\/(?:auth\/(?:forgot|reset)-password|kwanza\/auth\/recover)(\/|$)/, closable: true, auto: true, closed: SHUT },
  { id: 'registo', label: 'Registo de empresas', match: /^\/onboarding\/register(-simple)?(\/|$)/, closable: true, auto: true, closed: SHUT },
  { id: 'kwanza-registo', label: 'Registo no LPS Kwanza', match: /^\/kwanza\/(?:auth\/register|nif)(\/|$)/, closable: true, auto: true, closed: SHUT },
  { id: 'kwanza-login', label: 'Login do LPS Kwanza', match: /^\/kwanza\/auth(\/|$)/, closable: true, auto: false, closed: 'O login do LPS Kwanza está fechado por uns minutos por segurança.' },
  { id: 'assistentes', label: 'Assistente do LPS Kwanza', match: /^\/kwanza\/assistant(\/|$)/, closable: true, auto: true, closed: 'O assistente está em pausa por uns minutos. Volte já a seguir.' },
  { id: 'chat-site', label: 'Chat do site', match: /^\/public\/support(\/|$)/, closable: true, auto: true, closed: 'O chat está em pausa por uns minutos. Volte já a seguir.' },
  { id: 'loja-login', label: 'Entrada de clientes na Loja online', match: /^\/store\/[^/]+\/auth(\/|$)/, closable: true, auto: true, closed: SHUT },
  { id: 'loja', label: 'Loja online', match: /^\/store(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'kwanza', label: 'LPS Kwanza', match: /^\/kwanza(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'super', label: 'Área do Super Admin', match: /^\/super-admin(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'site', label: 'Página inicial do site', match: /^\/(?:public|downloads|onboarding|health)(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'avisos', label: 'Avisos do WhatsApp e dos pagamentos', match: /^\/webhooks(\/|$)/, closable: false, auto: false, closed: SHUT },
  { id: 'painel', label: 'Painel das empresas e caixa', match: /^\/(?:ai|alerts|audit|auth|backup|cameras|cashbox|cashflow|chat|clinic|commissions|company|config-lists|dashboard|devices|ecommerce|erp|expenses|fiscal|fiscal-engine|hotel|hr|integrations|inventory|leave|migration|notifications|passes|payables|payments|pharmacy|platform-backup|pos|profit|promotions|push|receivables|reconciliation|replication|reports|restaurant|service-orders|site|staff|subscription|sync|vertical)(\/|$)/, closable: false, auto: false, closed: SHUT },
];
/** Bateram num endereço que não existe em nenhuma das nossas apps. */
export const NO_DOOR: Door = { id: 'nenhuma', label: 'Endereço que não existe no sistema', match: /^/, closable: false, auto: false, closed: SHUT };
const BY_ID = new Map([...DOORS, NO_DOOR].map((d) => [d.id, d]));
export const doorById = (id: string | null | undefined): Door => BY_ID.get(id ?? '') ?? NO_DOOR;
export const doorOf = (path: string): Door => DOORS.find((d) => d.match.test(path)) ?? NO_DOOR;
/** Porta escrita pela pessoa («registo», «login do kwanza»…) → a porta certa, só se não houver dúvida. */
export function findDoor(text: string): Door | null {
  const clean = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); const t = clean(text).trim(); if (!t) return null;
  const exact = DOORS.find((d) => d.id === t || clean(d.label) === t); if (exact) return exact;
  const words = t.split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(porta|entrada|fechar|fecha|abrir|abre|dos?|das?|pela|para)$/.test(w)); if (!words.length) return null;
  const hits = DOORS.filter((d) => { const l = `${clean(d.label)} ${d.id}`; return words.every((w) => l.includes(w)); });
  return hits.length === 1 ? hits[0] : hits.find((d) => d.closable && hits.filter((x) => x.closable).length === 1) ?? null;
}
