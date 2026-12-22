/**
 * JANELAS <dialog> NOS NAVEGADORES QUE NÃO AS TÊM (iPhone e Mac até ao Safari 15.3, Firefox até ao 97).
 *
 * Nesses aparelhos `HTMLDialogElement` e `showModal()` não existem: qualquer ecrã com uma janela nativa
 * rebentava, e o conteúdo dela aparecia no meio da página. Aqui dá-se a mesma coisa que o navegador
 * daria: abrir por cima de tudo, fechar com ✕, Esc ou toque fora, e o foco volta ao botão de origem.
 * Onde o navegador já tem <dialog> não se faz nada.
 */
type Janela = HTMLElement & { returnValue?: string };

/* Pouca força de propósito (um atributo só): o estilo próprio de cada janela, que vem depois, manda. */
const ESTILO = `
dialog { display: block; }
dialog:not([open]) { display: none; }
[data-dlg] { position: absolute; left: 0; right: 0; width: -moz-fit-content; width: fit-content; height: -moz-fit-content; height: fit-content; max-width: calc(100% - 2em); margin: auto; padding: 1em; border: solid; background: #fff; color: #000; overflow: auto; }
[data-dlg=modal] { position: fixed; top: 0; bottom: 0; z-index: 2147483000; max-height: calc(100% - 2em); -webkit-overflow-scrolling: touch; }
dialog[data-dlg=modal][open] { box-shadow: 0 0 0 200vmax rgba(8, 18, 40, .55); }`;

export function instalarDialogos(): void {
  if (typeof document === 'undefined' || typeof (window as { HTMLDialogElement?: unknown }).HTMLDialogElement !== 'undefined') return;
  const css = document.createElement('style');
  css.textContent = ESTILO;
  document.head.insertBefore(css, document.head.firstChild);

  const abertas: Janela[] = [];
  const donos = new WeakMap<Janela, HTMLElement | null>();
  const topo = () => { while (abertas.length && !abertas[abertas.length - 1].isConnected) abertas.pop(); return abertas[abertas.length - 1]; };
  const abrir = (d: Janela, modal: boolean) => {
    if (d.hasAttribute('open')) { if (modal) throw new DOMException('A janela já está aberta.', 'InvalidStateError'); return; }
    d.setAttribute('data-dlg', modal ? 'modal' : 'solta'); d.setAttribute('open', '');
    if (!d.hasAttribute('role')) d.setAttribute('role', 'dialog');
    if (!modal) return;
    donos.set(d, document.activeElement as HTMLElement | null);
    d.setAttribute('aria-modal', 'true');
    abertas.push(d);
    const alvo = d.querySelector<HTMLElement>('[autofocus]') ?? d.querySelector<HTMLElement>('button, [href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])');
    if (alvo) alvo.focus(); else { d.tabIndex = -1; d.focus(); }
  };
  const fechar = (d: Janela, valor?: string) => {
    if (!d.hasAttribute('open')) return;
    d.removeAttribute('open'); d.removeAttribute('data-dlg'); d.removeAttribute('aria-modal');
    if (valor !== undefined) d.returnValue = valor;
    const k = abertas.indexOf(d); if (k >= 0) abertas.splice(k, 1);
    donos.get(d)?.focus?.();
    window.setTimeout(() => d.dispatchEvent(new Event('close')), 0);
  };

  // Aqui <dialog> é um elemento sem tipo: o que se acrescenta fica no protótipo dele.
  const proto = Object.getPrototypeOf(document.createElement('dialog')) as object;
  Object.defineProperties(proto, {
    open: { configurable: true, get(this: Janela) { return this.hasAttribute('open'); }, set(this: Janela, v: boolean) { if (v) this.setAttribute('open', ''); else this.removeAttribute('open'); } },
    show: { configurable: true, value(this: Janela) { abrir(this, false); } },
    showModal: { configurable: true, value(this: Janela) { abrir(this, true); } },
    close: { configurable: true, value(this: Janela, v?: string) { fechar(this, v); } },
  });
  const Tipo = function HTMLDialogElement() { throw new TypeError('Illegal constructor'); };
  Object.defineProperty(Tipo, 'prototype', { value: proto });
  (window as unknown as Record<string, unknown>).HTMLDialogElement = Tipo;

  // Com uma janela aberta, o resto da página não recebe toques: contam como toque fora, na própria janela.
  const fora = (e: Event) => {
    const d = topo(); const m = e as MouseEvent;
    if (!d || d.contains(e.target as Node)) return;
    e.preventDefault(); e.stopPropagation();
    d.dispatchEvent(new MouseEvent(e.type, { bubbles: true, cancelable: true, clientX: m.clientX, clientY: m.clientY }));
  };
  ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'].forEach((t) => document.addEventListener(t, fora, true));
  document.addEventListener('keydown', (e) => {
    const d = topo();
    if (!d) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (d.dispatchEvent(new Event('cancel', { cancelable: true }))) fechar(d);
    } else if (e.key === 'Tab') {
      const lista = [...d.querySelectorAll<HTMLElement>('button, [href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null && !(x as HTMLButtonElement).disabled);
      if (!lista.length) return;
      const i = lista.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey ? i <= 0 : i === lista.length - 1) { e.preventDefault(); lista[e.shiftKey ? lista.length - 1 : 0].focus(); }
    }
  }, true);
  // <form method="dialog">: fecha a janela em vez de recarregar a página.
  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    if ((f.getAttribute('method') ?? '').toLowerCase() !== 'dialog') return;
    e.preventDefault();
    const d = f.closest('dialog') as Janela | null; if (d) fechar(d);
  }, true);
}
