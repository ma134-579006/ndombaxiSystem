/**
 * SERVIDORES DA API NA NUVEM, por ordem de preferência, com troca AUTOMÁTICA.
 *
 * Os dois usam a MESMA base de dados e os mesmos segredos (uma sessão iniciada vale
 * nos dois). A app verifica o /health de minuto a minuto:
 *  - PREFERE o Railway (sempre ativo). O Render é só RESERVA: usado apenas se o Railway falhar e se
 *    provar que é deste projeto (serviço «ndombaxi-api», base de dados ligada, mesma impressão digital).
 *  - O servidor atual EM BAIXO → troca IMEDIATA (sem esperar verificações). Um pedido que falhe por
 *    rede/502/503/504 pede uma verificação já e é repetido no outro servidor (`checkCloudNow`).
 * Arranca SEMPRE no Railway — nunca num servidor que ficou guardado e entretanto foi suspenso
 * (era a causa do «Sem ligação ao servidor» no telemóvel com o Render suspenso).
 *
 * Mantenha este ficheiro IGUAL em apps/web, apps/pos e apps/store.
 */
const RENDER = 'https://ndombaxi-api-bwwr.onrender.com';
const RAILWAY = 'https://api-production-eb240263.up.railway.app';

/** Ordem de preferência: Railway primeiro (sempre ativo), Render só de reserva. */
export const CLOUD_APIS = [RAILWAY, RENDER];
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

/** Servidor a usar no arranque: SEMPRE o de referência (Railway). Se estiver em baixo, a 1.ª verificação troca já. */
export function rememberedCloudApi(): string {
  try { localStorage.removeItem(KEY); } catch { /* sem armazenamento */ }
  return ANCHOR;
}

/** Verificação imediata (pedido falhado): devolve `true` se a app passou a usar outro servidor. */
let runCheck: (() => Promise<boolean>) | null = null;
export function checkCloudNow(): Promise<boolean> {
  return runCheck ? runCheck() : Promise.resolve(false);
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
  let inflight: Promise<boolean> | null = null;
  let streak: { to: string; n: number } | null = null;
  // Servidores em baixo (ex.: Render suspenso) só voltam a ser verificados de 10 em 10 min: não se gasta
  // o tráfego deles nem se impede o Render de adormecer. O de referência (Railway) é sempre verificado.
  const lastDown = new Map<string, number>();
  const check = (): Promise<boolean> => {
    if (!inflight) inflight = doCheck().finally(() => { inflight = null; });
    return inflight;
  };
  const doCheck = async (): Promise<boolean> => {
    {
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
      if (!next || next === current()) { streak = null; return false; }
      // O servidor atual NÃO responde → troca já (nunca deixar o utilizador «sem ligação» à espera).
      const currentDown = !h[current()]?.ok;
      // Servidor atual a responder: só troca (ex.: voltar ao Railway preferido) após 2 verificações
      // seguidas a pedir a MESMA troca — sem oscilações. Atual em baixo ou fora da lista → troca já.
      if (CLOUD_APIS.includes(current()) && !currentDown) {
        streak = streak?.to === next ? { to: next, n: streak.n + 1 } : { to: next, n: 1 };
        if (streak.n < 2) return false;
      }
      streak = null;
      try { localStorage.setItem(KEY, next); } catch { /* sem armazenamento */ }
      onChange(next);
      // Avisa quem já pediu dados ao servidor antigo, para voltar a pedir.
      window.dispatchEvent(new Event(CLOUD_API_CHANGED));
      return true;
    }
  };
  runCheck = check;
  void check();
  window.setInterval(() => void check(), 60_000);
  window.addEventListener('online', () => void check());
}
