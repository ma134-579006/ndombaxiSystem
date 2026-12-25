import { useEffect, useRef } from 'react';
import { createWedge } from './wedge';

/**
 * Leitor de código de barras USB ou Bluetooth sem abrir nem tocar em nada: enquanto `enabled`,
 * apanha um pass lido em qualquer sítio do ecrã, esteja o cursor onde estiver, e chama `onPass`.
 * O que o leitor escreveu num campo (e-mail, PIN…) é desfeito, e o Enter ou Tab que ele envia
 * no fim não chega a ninguém.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;
const fieldOf = (el: EventTarget | null): Field | null => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null);

/** Escreve no campo como se fosse a pessoa (o React só vê assim). */
function setValue(el: Field, value: string) {
  if (el.value === value) return;
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function usePassWedge(enabled: boolean, onPass: (code: string) => void) {
  const cb = useRef(onPass);
  cb.current = onPass;
  useEffect(() => {
    if (!enabled) return;
    const wedge = createWedge();
    let before: { el: Field; value: string } | null = null;
    let last = 0, timer = 0, muteUntil = 0, ready: string | null = null;
    const fire = () => {
      window.clearTimeout(timer);
      const code = ready; ready = null; wedge.reset();
      if (!code) return;
      if (before) setValue(before.el, before.value);
      before = null;
      cb.current(code);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || (e.ctrlKey && !e.altKey)) return; // atalhos (colar…) não são o leitor
      const now = Date.now();
      const end = e.key === 'Enter' || e.key === 'Tab';
      if (end && (ready || now < muteUntil)) { e.preventDefault(); e.stopImmediatePropagation(); if (ready) { muteUntil = 0; fire(); } return; }
      if (end) { wedge.reset(); before = null; last = 0; return; }
      // Começo de uma leitura (ou de alguém a escrever): lembra o que o campo tinha.
      const el = fieldOf(document.activeElement);
      if (now - last > 350 || (before && before.el !== el)) before = el ? { el, value: el.value } : null;
      last = now;
      const code = wedge.push({ key: e.key, code: e.code, at: now });
      window.clearTimeout(timer);
      if (code) {
        ready = code;
        // Leitores sem Enter no fim: espera um instante e segue. O Enter que chegue a seguir já não conta.
        timer = window.setTimeout(() => { muteUntil = Date.now() + 400; fire(); }, 90);
      } else if (ready) timer = window.setTimeout(fire, 90);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', onKey, true); };
  }, [enabled]);
}
