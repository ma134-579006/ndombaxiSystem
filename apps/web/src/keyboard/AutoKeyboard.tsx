import React, { useEffect, useRef } from 'react';
import { useKeyboard } from './KeyboardProvider';

/**
 * TECLADO VIRTUAL EM TODOS OS CAMPOS (PCs táteis sem teclado).
 *  • Só aparece com o cursor a piscar num campo onde se escreve; sai quando o campo perde o cursor,
 *    fica bloqueado ou desaparece do ecrã.
 *  • Escreve onde está o cursor (`insertText`), como um teclado verdadeiro: respeita o limite de
 *    letras, os campos numéricos e os formulários do React.
 *  • O campo sobe para cima do teclado, para nunca ficar tapado.
 *    Vale também para os `KeyboardInput` (data-kbi), que abrem o teclado por si.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;
const TYPES = new Set(['', 'text', 'email', 'password', 'tel', 'number', 'search', 'url']);
const asField = (n: EventTarget | Element | null): Field | null => {
  if (n instanceof HTMLTextAreaElement) return n.disabled ? null : n;
  if (n instanceof HTMLInputElement && !n.disabled && TYPES.has((n.getAttribute('type') ?? '').toLowerCase())) return n;
  return null;
};
const isNumeric = (el: Field) => /^(numeric|decimal|tel)$/.test(el.dataset.kbdMode ?? el.inputMode) || /^(number|tel)$/.test(el.type);

function edit(el: Field, cmd: 'insertText' | 'delete', text = ''): void {
  if (document.activeElement !== el || el.readOnly || el.disabled) return;
  if (document.execCommand(cmd, false, text)) return;
  // Navegador sem execCommand nos campos: escreve no fim, pelo caminho que o React ouve.
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const next = cmd === 'delete' ? el.value.slice(0, -1) : el.value + text;
  if (cmd === 'insertText' && el.maxLength > 0 && next.length > el.maxLength) return;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, next);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** ✓: passa ao próximo campo vazio do mesmo formulário; no último, faz o mesmo que a tecla Enter. */
function confirm(el: Field): void {
  if (el instanceof HTMLTextAreaElement) { edit(el, 'insertText', '\n'); return; }
  const scope = el.closest('form, dialog, [role="dialog"], .modal, .va-card, .va-form') ?? el.form;
  const all = scope ? [...scope.querySelectorAll('input, textarea')].map(asField).filter((x): x is Field => !!x && x.offsetParent !== null) : [];
  const next = all.slice(all.indexOf(el) + 1).find((x) => !x.value);
  if (el.value && next) { next.focus(); return; }
  const go = el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  if (go) el.form?.requestSubmit?.();
}

/** O que se desloca para o campo ficar à vista: a janela (modal) ou a página onde ele está. */
function mover(el: Field): HTMLElement | null {
  const root = document.getElementById('root');
  for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
    const p: HTMLElement | null = n.parentElement;
    if (!p || p === root || p === document.body || n instanceof HTMLDialogElement || getComputedStyle(p).position === 'fixed') return n;
  }
  return null;
}

export function AutoKeyboard() {
  const kbd = useKeyboard();
  const ref = useRef(kbd);
  ref.current = kbd;
  const { enabled } = kbd;

  useEffect(() => {
    if (!enabled) return;
    let cur: Field | null = null;
    let moved: HTMLElement | null = null;
    let timers: number[] = [];
    let seq = 0;

    const settle = () => { timers.forEach((t) => window.clearTimeout(t)); timers = []; if (moved) { moved.style.translate = ''; moved = null; } };
    // Quanto falta para o campo ficar acima do teclado. Compara com o próprio teclado (mesma escala,
    // mesmo com a página ampliada).
    const over = () => {
      const panel = document.querySelector('.kbd-overlay .kbd');
      return cur && panel ? cur.getBoundingClientRect().bottom + 14 - panel.getBoundingClientRect().top : 0;
    };
    const reveal = () => {
      if (!cur) return;
      if (moved) moved.style.translate = '';
      const need = over();
      if (need <= 0) { moved = null; return; }
      moved ??= mover(cur);
      if (!moved) return;
      moved.style.translate = `0 ${-Math.ceil(need)}px`;
      const rest = over(); // a deslocação pode contar noutra escala (cartão encolhido com zoom)
      if (Math.abs(rest) > 2 && need - rest > 1) moved.style.translate = `0 ${-Math.ceil(need * (need / (need - rest)))}px`;
    };
    const leave = () => {
      if (!cur) return;
      if (cur.dataset.kbdMode !== undefined) { cur.inputMode = cur.dataset.kbdMode; if (!cur.dataset.kbdMode) cur.removeAttribute('inputmode'); delete cur.dataset.kbdMode; }
      cur = null;
      settle();
    };
    const show = (el: Field) => {
      if (cur !== el) leave();
      cur = el;
      timers.forEach((t) => window.clearTimeout(t));
      timers = [0, 180, 420, 800].map((ms) => window.setTimeout(reveal, ms));
      if (el.dataset.kbi) return;
      const layout = isNumeric(el) ? 'numeric' : 'text';
      // Não abre o teclado do sistema por cima deste (o cursor continua a piscar).
      if (el.dataset.kbdMode === undefined) { el.dataset.kbdMode = el.getAttribute('inputmode') ?? ''; el.inputMode = 'none'; }
      ref.current.open({
        id: `auto-${++seq}`, layout,
        insert: (ch) => edit(el, 'insertText', ch),
        backspace: () => edit(el, 'delete'),
        clear: () => { if (document.activeElement === el) { el.select(); edit(el, 'delete'); } },
        submit: () => confirm(el),
      });
    };
    const focusIn = (e: Event) => {
      const el = asField(e.target);
      // Os campos de entrada começam só de leitura (contra o preenchimento automático) e abrem ao focar.
      if (el) window.setTimeout(() => { if (document.activeElement === el && !el.readOnly) show(el); }, 30);
    };
    const focusOut = (e: Event) => { if (cur && e.target === cur) { leave(); ref.current.scheduleClose(); } };
    // Escondeu o teclado e voltou a tocar no mesmo campo: abre outra vez.
    const press = (e: Event) => { const el = asField(e.target); if (el && document.activeElement === el && !el.readOnly && !ref.current.activeId) { if (el.dataset.kbi) { el.blur(); el.focus(); } else show(el); } };
    const watch = window.setInterval(() => {
      if (cur && (document.activeElement !== cur || cur.readOnly || cur.disabled)) { leave(); ref.current.close(); return; }
      // O ecrã mudou enquanto se escreve (um aviso, uma lista): o campo volta para cima do teclado.
      if (over() > 0) reveal();
      else if (moved && !ref.current.activeId) settle();
    }, 300);
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    document.addEventListener('pointerup', press);
    window.addEventListener('resize', reveal);
    focusIn({ target: document.activeElement } as unknown as Event);
    return () => {
      window.clearInterval(watch);
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
      document.removeEventListener('pointerup', press);
      window.removeEventListener('resize', reveal);
      leave();
    };
  }, [enabled]);

  return null;
}

/** Telemóveis e tablets já têm o seu próprio teclado. */
const hasOwnKeyboard = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** Caixinha dos ecrãs de entrada e de registo. Fica memorizada neste computador. */
export function KeyboardToggle({ className = 'va-remember' }: { className?: string }) {
  const kbd = useKeyboard();
  if (hasOwnKeyboard()) return null;
  return (
    <label className={`${className} va-kbd`}>
      <input type="checkbox" checked={kbd.enabled} onChange={(e) => kbd.setEnabled(e.target.checked)} /> Ativar teclado virtual
    </label>
  );
}
