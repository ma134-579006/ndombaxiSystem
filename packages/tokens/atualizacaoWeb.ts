/**
 * AS APPS DO NAVEGADOR ATUALIZAM-SE SOZINHAS: o LPS Kwanza e a Loja online instalados pelo Chrome, pelo Safari ou pelo Edge, e o
 * painel e a caixa abertos no navegador. Ninguém carrega em nada, e ninguém vê a página piscar.
 *
 * Cada publicação muda o nome do ficheiro principal (assets/index-XXXX.js). A app pergunta de minuto a minuto, ao sair e ao voltar
 * a ela, se já há outro. Havendo, espera por um momento em que ninguém esteja a olhar: a app em segundo plano ou 10 minutos sem uso.
 * Ao abrir de novo a app vem sempre a versão publicada (o HTML nunca fica guardado).
 *
 * O que não pode acontecer:
 *   • perder o que a pessoa estava a escrever (foi ao banco copiar a referência e voltou) ou uma janela aberta;
 *   • recarregar sem internet, ou para uma publicação ainda a meio → ecrã em branco;
 *   • recarregar em ciclo, se o servidor anunciar uma versão que depois não entrega.
 * Tem de funcionar no Chrome 64 e no Safari 11: sem AbortController a pergunta segue na mesma, só não se corta.
 * Provado em motores verdadeiros, antigos e atuais, e na app instalada pelo Chrome: qa/atualizar-web.mjs.
 */
const TEMPO = 8_000, PARADO = 10 * 60_000, CADA = 60_000;
const GUARDA = 'ndombaxi.autoupdate.reloads', MAX = 3, JANELA = 60_000;
const NOME = /assets\/index-([\w-]+)\.js/;

const emUso = (): string | null => {
  for (const s of Array.from(document.querySelectorAll('script[src]')) as HTMLScriptElement[]) { const m = NOME.exec(s.src); if (m) return m[1]; }
  return null;
};

/** Uma pergunta ao servidor que nunca fica presa: a rede ainda a ligar, ao voltar do segundo plano, deixava-a pendurada. */
function pede(url: string, method = 'GET'): Promise<Response> {
  const c = typeof AbortController === 'function' ? new AbortController() : null;
  return new Promise((ok, mal) => {
    const t = setTimeout(() => { c?.abort(); mal(new Error('sem resposta')); }, TEMPO);
    fetch(url, { method, cache: 'no-store', ...(c ? { signal: c.signal } : {}) }).then((r) => { clearTimeout(t); if (r.ok) ok(r); else mal(new Error(`HTTP ${r.status}`)); }, (e) => { clearTimeout(t); mal(e); });
  });
}

/** No máximo 3 recargas por minuto. */
function podeRepetir(): boolean {
  try {
    const agora = Date.now(), antes = (JSON.parse(sessionStorage.getItem(GUARDA) || '[]') as number[]).filter((t) => agora - t < JANELA);
    if (antes.length >= MAX) return false;
    antes.push(agora); sessionStorage.setItem(GUARDA, JSON.stringify(antes)); return true;
  } catch { return true; }
}

/** Nada a meio: um campo com texto escrito ou uma janela aberta seguram a atualização. */
function nadaAMeio(): boolean {
  const el = document.activeElement as (HTMLElement & { value?: string }) | null;
  if (el && (((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && String(el.value ?? '') !== '') || (el.isContentEditable && (el.textContent ?? '').trim() !== ''))) return false;
  return !document.querySelector('dialog[open], [role="dialog"], .modal');
}

export function atualizarSozinha(o: { podeRecarregar?: () => boolean } = {}): void {
  const atual = emUso(); if (!atual) return;
  const pode = o.podeRecarregar ?? nadaAMeio;
  let nova: string | null = null, aRecarregar = false, aPerguntar = false, uso = Date.now();

  const recarrega = async (): Promise<void> => {
    if (aRecarregar || !nova || !pode() || navigator.onLine === false) return;
    aRecarregar = true;
    try {
      // A publicação já lá está inteira? (senão ficava o ecrã em branco)
      const r = await pede(`/assets/index-${nova}.js`, 'HEAD');
      if (!/javascript/i.test(r.headers.get('content-type') ?? 'javascript') || !pode() || !podeRepetir()) { aRecarregar = false; return; }
      location.reload();
    } catch { aRecarregar = false; }
  };
  const pergunta = async (): Promise<void> => {
    if (aPerguntar || aRecarregar) return; aPerguntar = true;
    try {
      const m = NOME.exec(await (await pede(`/?_v=${Date.now()}`)).text());
      if (m) nova = m[1] !== atual ? m[1] : null;
    } catch { /* sem rede: fica para a próxima */ } finally { aPerguntar = false; }
    if (nova && document.visibilityState === 'hidden') void recarrega();
  };

  setTimeout(() => { void pergunta(); }, 5_000);
  setInterval(() => { void pergunta(); }, CADA);
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, () => { uso = Date.now(); }, { passive: true, capture: true });
  // Ao sair da app aplica-se logo; se ainda não se sabia da versão nova, é a altura de perguntar.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && nova) void recarrega(); else void pergunta(); });
  window.addEventListener('online', () => { void pergunta(); });
  // Voltar atrás para uma página que o navegador guardou inteira (Safari): pode ser de há dias.
  window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) void pergunta(); });
  setInterval(() => { if (nova && Date.now() - uso >= PARADO) void recarrega(); }, 30_000);
  // Um ecrã que ainda não se tinha aberto já não existe na publicação nova: recarrega já (sem isto a página partia).
  window.addEventListener('vite:preloadError', () => { if (aRecarregar || navigator.onLine === false || !podeRepetir()) return; aRecarregar = true; location.reload(); });
}
