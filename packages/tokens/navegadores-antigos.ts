/**
 * iPHONES E COMPUTADORES ANTIGOS (Safari do iOS 11 ao 14, Chrome até ao 84): dá-lhes as funções que não têm.
 * Sem isto o LPS Kwanza nem abria antes do iOS 13.4 (faltava o ResizeObserver). Cada peça só entra onde falta:
 * num navegador atual este ficheiro não muda nada. Tem de ser o PRIMEIRO import da app (corre antes do resto).
 * Provado no motor verdadeiro do Safari 11.1, 12.0, 12.1 e 13.0: qa/safari-antigo.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Qualquer = any;

function por(alvo: Qualquer, nome: string, valor: unknown): void {
  if (alvo && !(nome in alvo)) { try { Object.defineProperty(alvo, nome, { value: valor, configurable: true, writable: true }); } catch { /* fica como está */ } }
}

function funcoes(W: Qualquer): void {
  por(W, 'globalThis', W);
  por(W, 'queueMicrotask', (f: () => void) => { void Promise.resolve().then(f); });
  por(Object, 'fromEntries', (pares: Iterable<[PropertyKey, unknown]>) => { const o: Qualquer = {}; for (const [k, v] of Array.from(pares)) o[k] = v; return o; });
  por(Array.prototype, 'flat', function flat(this: Qualquer[], nivel = 1): Qualquer[] {
    return Array.prototype.reduce.call(this, (r: Qualquer, x: Qualquer) => { if (Array.isArray(x) && nivel >= 1) r.push(...(x as Qualquer).flat(nivel - 1)); else r.push(x); return r; }, []) as Qualquer[];
  });
  por(Array.prototype, 'flatMap', function flatMap(this: Qualquer[], f: Qualquer, eu?: unknown) { return (Array.prototype.map.call(this, f, eu) as Qualquer).flat(); });
  por(Array.prototype, 'at', function at(this: Qualquer[], i: number) { const n = Math.trunc(i) || 0; return this[n < 0 ? this.length + n : n]; });
  por(String.prototype, 'at', function at(this: string, i: number) { const n = Math.trunc(i) || 0; return this[n < 0 ? this.length + n : n]; });
  por(String.prototype, 'trimStart', function trimStart(this: string) { return this.replace(/^\s+/, ''); });
  por(String.prototype, 'trimEnd', function trimEnd(this: string) { return this.replace(/\s+$/, ''); });
  por(String.prototype, 'replaceAll', function replaceAll(this: string, de: Qualquer, para: Qualquer) {
    return de instanceof RegExp ? this.replace(de, para) : this.replace(new RegExp(String(de).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), typeof para === 'function' ? para : () => String(para));
  });
  por(String.prototype, 'matchAll', function matchAll(this: string, re: RegExp) {
    const r = new RegExp(re.source, re.flags); const todos: RegExpExecArray[] = []; let m: RegExpExecArray | null;
    while ((m = r.exec(this))) { todos.push(m); if (m[0] === '') r.lastIndex++; }
    return todos[Symbol.iterator]();
  });
  por(Promise, 'allSettled', (lista: Iterable<unknown>) => Promise.all(Array.from(lista).map((p) => Promise.resolve(p).then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason })))));
  por(Promise.prototype, 'finally', function depois(this: Promise<unknown>, f: () => unknown) { return this.then((v) => Promise.resolve(f()).then(() => v), (e) => Promise.resolve(f()).then(() => { throw e; })); });
  const E = W.Element?.prototype;
  por(E, 'toggleAttribute', function toggleAttribute(this: Element, nome: string, por2?: boolean) { const liga = por2 === undefined ? !this.hasAttribute(nome) : por2; if (liga) this.setAttribute(nome, ''); else this.removeAttribute(nome); return liga; });
  por(E, 'replaceChildren', function replaceChildren(this: Element, ...n: (Node | string)[]) { while (this.firstChild) this.removeChild(this.firstChild); this.append(...n); });
}

/** Tamanho de um elemento a mudar: revê a cada mudança da página ou da janela, uma vez por quadro. */
function tamanhos(W: Qualquer): void {
  if ('ResizeObserver' in W) return;
  const todos = new Set<Qualquer>(); let pedido = 0;
  const ver = () => { pedido = 0; todos.forEach((o) => o.ver()); };
  const pedir = () => { if (!pedido) pedido = requestAnimationFrame(ver); };
  let ligado = false;
  const ligar = () => {
    if (ligado) return; ligado = true;
    W.addEventListener('resize', pedir); W.addEventListener('orientationchange', pedir); document.addEventListener('load', pedir, true); document.addEventListener('transitionend', pedir, true);
    new MutationObserver(pedir).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
  };
  W.ResizeObserver = class {
    private alvos = new Map<Element, string>();
    constructor(private aviso: (e: Qualquer[], o: Qualquer) => void) {}
    ver() {
      const mudou: Qualquer[] = [];
      this.alvos.forEach((antes, el) => { const r = el.getBoundingClientRect(); const k = `${r.width}x${r.height}`; if (k !== antes) { this.alvos.set(el, k); const c = { inlineSize: r.width, blockSize: r.height }; mudou.push({ target: el, contentRect: r, borderBoxSize: [c], contentBoxSize: [c] }); } });
      if (mudou.length) this.aviso(mudou, this);
    }
    observe(el: Element) { this.alvos.set(el, ''); todos.add(this); ligar(); pedir(); }
    unobserve(el: Element) { this.alvos.delete(el); }
    disconnect() { this.alvos.clear(); todos.delete(this); }
  };
}

/** Um elemento a entrar no ecrã (fotografias e listas que carregam ao rolar): revê ao rolar, uma vez por quadro. */
function visiveis(W: Qualquer): void {
  if ('IntersectionObserver' in W) return;
  const todos = new Set<Qualquer>(); let pedido = 0; let ligado = false;
  const pedir = () => { if (!pedido) pedido = requestAnimationFrame(() => { pedido = 0; todos.forEach((o) => o.ver()); }); };
  const ligar = () => { if (ligado) return; ligado = true; W.addEventListener('scroll', pedir, { capture: true, passive: true }); W.addEventListener('resize', pedir); document.addEventListener('load', pedir, true); new MutationObserver(pedir).observe(document.documentElement, { childList: true, subtree: true }); };
  W.IntersectionObserver = class {
    private alvos = new Map<Element, boolean | null>(); private limites: number[]; private folga: number[];
    constructor(private aviso: (e: Qualquer[], o: Qualquer) => void, private op: Qualquer = {}) {
      this.limites = ([] as number[]).concat(op.threshold ?? 0); const f = String(op.rootMargin ?? '0px').trim().split(/\s+/);
      this.folga = [f[0], f[1] ?? f[0], f[2] ?? f[0], f[3] ?? f[1] ?? f[0]].map((x) => parseFloat(x) * (/%$/.test(x) ? W.innerHeight / 100 : 1) || 0);
    }
    ver() {
      const raiz: DOMRect | null = this.op.root?.getBoundingClientRect?.() ?? null; const [ci, di, ba, es] = this.folga; const agora: Qualquer[] = [];
      const R = { t: (raiz ? raiz.top : 0) - ci, r: (raiz ? raiz.right : W.innerWidth) + di, b: (raiz ? raiz.bottom : W.innerHeight) + ba, l: (raiz ? raiz.left : 0) - es };
      this.alvos.forEach((antes, el) => {
        const r = el.getBoundingClientRect(); const w = Math.min(r.right, R.r) - Math.max(r.left, R.l), h = Math.min(r.bottom, R.b) - Math.max(r.top, R.t);
        const area = r.width * r.height; const parte = w >= 0 && h >= 0 ? (area ? (w * h) / area : 1) : 0; const minimo = Math.min(...this.limites);
        const dentro = (r.width > 0 || r.height > 0) && w >= 0 && h >= 0 && parte >= minimo;
        if (dentro !== antes) { this.alvos.set(el, dentro); agora.push({ target: el, isIntersecting: dentro, intersectionRatio: parte, boundingClientRect: r, intersectionRect: r, rootBounds: null, time: performance.now() }); }
      });
      if (agora.length) this.aviso(agora, this);
    }
    observe(el: Element) { this.alvos.set(el, null); todos.add(this); ligar(); pedir(); }
    unobserve(el: Element) { this.alvos.delete(el); }
    disconnect() { this.alvos.clear(); todos.delete(this); }
    takeRecords() { return []; }
  };
}

/** Antes do iOS 13 não há eventos «pointer»: o dedo passa a criá-los (teclado no ecrã, mapa, deslizar). */
function dedo(W: Qualquer): void {
  if (W.PointerEvent || !('ontouchstart' in W)) return;
  const nomes: Record<string, string> = { touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup', touchcancel: 'pointercancel' };
  Object.keys(nomes).forEach((t) => document.addEventListener(t, (e: Qualquer) => {
    for (const d of Array.from(e.changedTouches as ArrayLike<Qualquer>)) {
      const p: Qualquer = new MouseEvent(nomes[t], { bubbles: true, cancelable: true, view: W, clientX: d.clientX, clientY: d.clientY, screenX: d.screenX, screenY: d.screenY, button: 0, buttons: t === 'touchend' ? 0 : 1 });
      for (const [k, v] of [['pointerId', d.identifier + 2], ['pointerType', 'touch'], ['isPrimary', d.identifier === e.touches[0]?.identifier || e.touches.length === 0], ['width', 1], ['height', 1], ['pressure', t === 'touchend' ? 0 : 0.5]] as const) Object.defineProperty(p, k, { value: v });
      d.target.dispatchEvent(p); if (p.defaultPrevented && e.cancelable) e.preventDefault();
    }
  }, { capture: true, passive: false }));
}

/** O espaço (`gap`) entre peças lado a lado só chegou ao Safari no iOS 14.5: aí entra uma folha de estilos à parte. */
function semEspacos(): boolean {
  const d = document.createElement('div'); d.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
  d.appendChild(document.createElement('div')); d.appendChild(document.createElement('div')); (document.body ?? document.documentElement).appendChild(d);
  const sem = d.scrollHeight !== 1; d.remove(); return sem;
}
/** Chama-se depois de a página ter <body>. `folha`: a que o Vite gera em scripts/vite-navegadores-antigos.ts. */
export function estilosAntigos(folha = `${(import.meta as Qualquer).env?.BASE_URL ?? '/'}antigo.css`): void {
  if (!semEspacos()) return;
  document.documentElement.classList.add('nav-antigo');
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = folha;
  document.head.insertBefore(l, document.head.querySelector('link[rel="stylesheet"],style')); // primeiro: as margens próprias de cada peça ganham
}

if (typeof window !== 'undefined') { funcoes(window); tamanhos(window); visiveis(window); dedo(window); }
