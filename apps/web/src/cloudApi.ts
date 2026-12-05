/**
 * SERVIDORES DA API NA NUVEM, por ordem de preferência, com troca AUTOMÁTICA.
 *
 * Os dois usam a MESMA base de dados e os mesmos segredos (uma sessão iniciada vale
 * nos dois). A app verifica o /health de minuto a minuto:
 *  - PREFERE o Render. Quando ele sai da suspensão, a app volta SOZINHA para ele, mas só depois de
 *    2 verificações seguidas boas e só se for MESMO o servidor deste projeto: serviço «ndombaxi-api»
 *    do «LPS Vendas», base de dados ligada e a mesma impressão digital do projeto (`project`) que o Railway.
 *  - Se o Render estiver suspenso/em baixo, usa o Railway (sem esperar).
 * O último servidor bom fica guardado no aparelho para o arranque seguinte; num aparelho novo
 * arranca no Railway (sempre ativo) para os primeiros pedidos nunca falharem.
 *
 * Mantenha este ficheiro IGUAL em apps/web, apps/pos e apps/store.
 */
const RENDER = 'https://ndombaxi-api-bwwr.onrender.com';
const RAILWAY = 'https://api-production-eb240263.up.railway.app';

/** Ordem de preferência: Render primeiro (quando ativo e verificado), Railway de reserva. */
export const CLOUD_APIS = [RENDER, RAILWAY];
/** Servidor de referência (sempre ativo): arranque em aparelhos novos e origem da impressão digital. */
const ANCHOR = RAILWAY;

/** Endereços que significam «a nuvem» (atuais e antigos): seguem a troca automática. */
export const CLOUD_HOSTS = [
  ...CLOUD_APIS.map((u) => new URL(u).host),
  'ndombaxi-api-3nmz.onrender.com',
  'lpsvendas-api.onrender.com',
];

const KEY = 'lps.api.cloud';
const FP_KEY = 'lps.api.project';

/** Evento lançado em `window` quando a app passa a usar outro servidor. */
export const CLOUD_API_CHANGED = 'lps:cloud-api-changed';

/** Servidor a usar no arranque: o último que respondeu neste aparelho, ou o de referência. */
export function rememberedCloudApi(): string {
  try {
    const v = localStorage.getItem(KEY);
    if (v && CLOUD_APIS.includes(v)) return v;
  } catch { /* sem armazenamento */ }
  return ANCHOR;
}

interface Health { ok: boolean; project: string | null }

/** Lê o /health e confirma que é o servidor do LPS Vendas, com a base de dados ligada. */
async function health(base: string): Promise<Health> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`${base}/health`, { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) return { ok: false, project: null }; // 503 «Service Suspended» do Render, 404 do Railway sem serviço…
    const j = (await r.json().catch(() => null)) as { status?: string; service?: string; system?: string; db?: boolean; project?: string | null } | null;
    const ok = j?.status === 'ok' && j.service === 'ndombaxi-api' && j.system === 'LPS Vendas' && j.db === true;
    return { ok, project: typeof j?.project === 'string' ? j.project : null };
  } catch {
    return { ok: false, project: null };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Escolhe o servidor (função pura, exportada para testes).
 * `known`: impressão digital do projeto já confirmada neste aparelho (quando o Railway não responde).
 */
export function pickCloudApi(h: Record<string, Health>, known: string | null): string | null {
  const anchor = h[ANCHOR];
  const ref = anchor?.ok && anchor.project ? anchor.project : known;
  for (const c of CLOUD_APIS) {
    const x = h[c];
    if (!x?.ok) continue;
    if (c === ANCHOR) return c;
    // Outro servidor (Render): só se provar que é deste projeto. Sem referência nenhuma, não arrisca.
    if (ref && x.project === ref) return c;
  }
  return null;
}

/**
 * Vigia os servidores e chama `onChange` quando o servidor a usar muda.
 * Verifica ao arrancar, de 60 em 60 s e quando a rede volta.
 */
export function watchCloudApi(current: () => string, onChange: (next: string) => void): void {
  if (typeof window === 'undefined') return;
  let busy = false;
  let streak: { to: string; n: number } | null = null;
  // Servidores em baixo (ex.: Render suspenso) só voltam a ser verificados de 10 em 10 min: não se gasta
  // o tráfego deles nem se impede o Render de adormecer. O de referência (Railway) é sempre verificado.
  const lastDown = new Map<string, number>();
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      const all = await Promise.all(CLOUD_APIS.map(async (c) => {
        const d = lastDown.get(c);
        if (c !== ANCHOR && c !== current() && d && now - d < 10 * 60_000) return [c, { ok: false, project: null }] as const;
        const x = await health(c);
        if (x.ok) lastDown.delete(c); else lastDown.set(c, now);
        return [c, x] as const;
      }));
      const h = Object.fromEntries(all) as Record<string, Health>;
      let known: string | null = null;
      try { known = localStorage.getItem(FP_KEY); } catch { /* sem armazenamento */ }
      const a = h[ANCHOR];
      if (a?.ok && a.project && a.project !== known) { try { localStorage.setItem(FP_KEY, a.project); } catch { /* sem armazenamento */ } }
      const next = pickCloudApi(h, a?.ok && a.project ? a.project : known);
      if (!next || next === current()) { streak = null; return; }
      // Trocar só após 2 verificações seguidas a pedir a MESMA troca: voltar ao preferido (Render) e também
      // sair de um servidor que falhou uma vez (ex.: arranque a frio do Render > 8 s) — sem oscilações.
      // Exceção: o servidor atual não está na lista (endereço antigo) → troca já.
      if (CLOUD_APIS.includes(current())) {
        streak = streak?.to === next ? { to: next, n: streak.n + 1 } : { to: next, n: 1 };
        if (streak.n < 2) return;
      }
      streak = null;
      try { localStorage.setItem(KEY, next); } catch { /* sem armazenamento */ }
      onChange(next);
      // Avisa quem já pediu dados ao servidor antigo, para voltar a pedir.
      window.dispatchEvent(new Event(CLOUD_API_CHANGED));
    } finally {
      busy = false;
    }
  };
  void check();
  window.setInterval(() => void check(), 60_000);
  window.addEventListener('online', () => void check());
}
