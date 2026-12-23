/**
 * BLOQUEIO POR INATIVIDADE (painel e caixa): ao fim de 5 minutos sem ninguém mexer, o ecrã bloqueia. Uma só regra para as duas apps.
 *
 * O que conta como «alguém mexeu»: tecla, toque, clique, roda do rato e o rato a andar DE VERDADE.
 * O que NÃO conta, e antes contava (o relógio voltava a zero e o ecrã nunca bloqueava):
 *  • o «mousemove» que o Chrome inventa quando a página muda debaixo do rato parado (gráficos, listas que se atualizam);
 *  • o tremer de um rato óptico pousado; • uma lista que desliza sozinha; • uma tecla presa.
 * Computador que acorda, separador que volta: a hora real é conferida ANTES de se aceitar o primeiro gesto. (Antes, mexer o rato
 * ao acordar o portátil contava como atividade e o bloqueio não aparecia.)
 */
export const PARADO_MS = 5 * 60 * 1000;

/** Quanto se espera. As provas automáticas, neste computador, podem ENCURTAR a espera; nunca aumentá-la. */
export function tempoParado(): number {
  try {
    const n = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? Number(sessionStorage.getItem('lps.qa.parado')) : 0;
    if (n >= 1000 && n < PARADO_MS) return n;
  } catch { /* sem armazenamento */ }
  return PARADO_MS;
}

/** Última posição conhecida do rato. Vive fora do vigia: ele é rearmado (o utilizador é relido, desbloqueia-se) e, antes, esquecia-a e
 *  deitava fora o primeiro movimento seguinte. */
let rx = NaN; let ry = NaN;
const ATIVIDADE = 'lps:atividade';
/** Trabalho que não passa pelo teclado nem pelo rato (ex.: a câmara leu um código de barras). */
export const houveAtividade = (): void => { window.dispatchEvent(new Event(ATIVIDADE)); };

export interface Vigia { ms: number; inicio: number; aoMexer(quando: number): void; aoParar(ultimo: number): void }
/** Vigia a pessoa e avisa UMA vez quando ela parou. Devolve a função que desliga a vigia. */
export function vigiarInatividade(o: Vigia): () => void {
  let ultimo = Math.min(o.inicio, Date.now()); let fim = false; let relogio = 0; let gravado = 0;
  const conferir = (): boolean => {
    if (fim) return true;
    const agora = Date.now(); if (agora < ultimo) ultimo = agora; // acertaram o relógio do computador para trás
    if (agora - ultimo < o.ms) return false;
    fim = true; o.aoParar(ultimo); return true;
  };
  const mexeu = () => {
    if (conferir()) return; // já tinha passado o tempo: este gesto é de quem voltou, não de quem estava
    ultimo = Date.now();
    if (ultimo - gravado > 5000) { gravado = ultimo; o.aoMexer(ultimo); }
  };
  const gesto = (e: Event) => { if (e.isTrusted !== false && !(e as KeyboardEvent).repeat) mexeu(); };
  const rato = (e: MouseEvent) => {
    if (e.isTrusted === false) return;
    // Sem posição anterior vale o que o navegador diz que andou (0 nos «mousemove» inventados).
    const andou = Number.isNaN(rx) ? Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) : Math.abs(e.screenX - rx) + Math.abs(e.screenY - ry);
    if (!Number.isNaN(rx) && andou < 4) return;
    rx = e.screenX; ry = e.screenY;
    if (andou < 4) conferir(); else mexeu();
  };
  const voltou = () => { if (!document.hidden) conferir(); };
  const guardar = () => { if (!fim) o.aoMexer(ultimo); };
  const agendar = () => { relogio = window.setTimeout(() => { if (!conferir()) agendar(); }, Math.min(10_000, Math.max(200, o.ms - (Date.now() - ultimo)))); };

  // Na captura: uma janela que trave a propagação de um clique ou de uma tecla não esconde a atividade.
  const op = { capture: true, passive: true } as const;
  const gestos = ['pointerdown', 'mousedown', 'touchstart', 'touchmove', 'keydown', 'wheel'];
  gestos.forEach((t) => window.addEventListener(t, gesto, op));
  window.addEventListener('mousemove', rato, op);
  window.addEventListener(ATIVIDADE, mexeu);
  document.addEventListener('visibilitychange', voltou);
  ['focus', 'pageshow'].forEach((t) => window.addEventListener(t, voltou));
  window.addEventListener('pagehide', guardar);
  agendar();
  return () => {
    fim = true; window.clearTimeout(relogio);
    gestos.forEach((t) => window.removeEventListener(t, gesto, op));
    window.removeEventListener('mousemove', rato, op);
    window.removeEventListener(ATIVIDADE, mexeu);
    document.removeEventListener('visibilitychange', voltou);
    ['focus', 'pageshow'].forEach((t) => window.removeEventListener(t, voltou));
    window.removeEventListener('pagehide', guardar);
  };
}

/**
 * Põe o ecrã de bloqueio por cima de TUDO e deixa o resto sem resposta: janelas do sistema (PDF, termos, pass), assistente, avisos.
 * Antes ficava atrás de algumas delas, e via-se e mexia-se no trabalho com o ecrã «bloqueado». Devolve a função que o tira.
 */
export function porCimaDeTudo(d: HTMLDialogElement): () => void {
  const outras = () => [...document.querySelectorAll('dialog[open]')].filter((x) => x !== d && !d.contains(x));
  let conhecidas = new Set(outras());
  const olhar = () => {
    if (!d.isConnected) return;
    const L = outras(); const nova = L.some((x) => !conhecidas.has(x)); conhecidas = new Set(L);
    if (d.open && !nova) return;
    if (d.open) d.close(); // abriu-se outra janela depois do bloqueio: volta a subir
    d.showModal();
  };
  const naoSai = (e: Event) => e.preventDefault(); // Esc e gesto de voltar não desbloqueiam
  if (!d.open) d.showModal();
  const ob = new MutationObserver(olhar); ob.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
  d.addEventListener('cancel', naoSai); d.addEventListener('close', olhar);
  return () => { ob.disconnect(); d.removeEventListener('cancel', naoSai); d.removeEventListener('close', olhar); if (d.open) d.close(); };
}
