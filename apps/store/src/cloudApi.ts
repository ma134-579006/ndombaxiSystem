/**
 * SERVIDORES DA API NA NUVEM, por ordem de preferência, com troca AUTOMÁTICA.
 *
 * Os dois usam a MESMA base de dados e os mesmos segredos (uma sessão iniciada vale
 * nos dois). A app verifica o /health de minuto a minuto e usa sempre o PRIMEIRO que
 * responde: o Render quando está ativo; se for suspenso (ex.: limite de tráfego do
 * plano gratuito), passa sozinha para o Railway — e volta ao Render quando ele voltar.
 * O último servidor bom fica guardado no aparelho para o arranque seguinte.
 *
 * Mantenha este ficheiro IGUAL em apps/web, apps/pos e apps/store.
 */
export const CLOUD_APIS = [
  // Railway primeiro: é o servidor ATIVO (o Render está suspenso). Com o Render
  // em primeiro, cada visita nova fazia os primeiros pedidos (landing, downloads)
  // ao Render, que falhavam — e os botões de download ficavam em «Em breve».
  'https://api-production-eb240263.up.railway.app',
  'https://ndombaxi-api-bwwr.onrender.com',
];

/** Endereços que significam «a nuvem» (atuais e antigos): seguem a troca automática. */
export const CLOUD_HOSTS = [
  ...CLOUD_APIS.map((u) => new URL(u).host),
  'ndombaxi-api-3nmz.onrender.com',
  'lpsvendas-api.onrender.com',
];

const KEY = 'lps.api.cloud';

/** Evento lançado em `window` quando a app passa a usar outro servidor. */
export const CLOUD_API_CHANGED = 'lps:cloud-api-changed';

/** Servidor a usar no arranque: o último que respondeu neste aparelho, ou o preferido. */
export function rememberedCloudApi(): string {
  try {
    const v = localStorage.getItem(KEY);
    if (v && CLOUD_APIS.includes(v)) return v;
  } catch { /* sem armazenamento */ }
  return CLOUD_APIS[0];
}

async function healthy(base: string): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`${base}/health`, { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) return false; // 503 «Service Suspended» do Render, 404 do Railway sem serviço…
    const j = (await r.json().catch(() => null)) as { status?: string } | null;
    return j?.status === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Vigia os servidores e chama `onChange` quando o servidor a usar muda.
 * Verifica ao arrancar, de 60 em 60 s e quando a rede volta.
 */
export function watchCloudApi(current: () => string, onChange: (next: string) => void): void {
  if (typeof window === 'undefined') return;
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const c of CLOUD_APIS) {
        if (await healthy(c)) {
          if (c !== current()) {
            try { localStorage.setItem(KEY, c); } catch { /* sem armazenamento */ }
            onChange(c);
            // Avisa quem já pediu dados ao servidor antigo, para voltar a pedir.
            window.dispatchEvent(new Event(CLOUD_API_CHANGED));
          }
          return;
        }
      }
    } finally {
      busy = false;
    }
  };
  void check();
  window.setInterval(() => void check(), 60_000);
  window.addEventListener('online', () => void check());
}
