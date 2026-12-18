import { useEffect, type RefObject } from 'react';

/**
 * Ecrã bloqueado: o cursor fica SEMPRE no campo do PIN/senha, para o operador saber onde
 * escrever e para o passe lido pelo leitor USB (que «escreve» o código e carrega Enter
 * sozinho) cair no sítio certo. Volta a focar quando o campo perde o foco, quando a janela
 * volta a ficar ativa (exceto em toque) e quando se carrega numa tecla com o foco noutro sítio.
 * Os botões do próprio cartão (passe, terminar sessão) continuam a funcionar.
 */
export function useLockFocus(active: boolean, ref: RefObject<HTMLInputElement | null>, root = '.lock-screen') {
  useEffect(() => {
    if (!active) return;
    const focus = () => {
      const el = ref.current;
      if (!el || el.disabled || document.activeElement === el) return;
      el.focus({ preventScroll: true });
    };
    // Em ecrãs tácteis não se volta a focar ao tocar (abria o teclado virtual a cada toque);
    // o leitor do passe e o teclado físico continuam a ir para o campo (keydown abaixo).
    let touch = false;
    const onPointer = (e: PointerEvent) => { touch = e.pointerType === 'touch' || e.pointerType === 'pen'; };
    const soon = () => { if (!touch) window.setTimeout(focus, 0); };
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      // Um botão do ecrã de bloqueio pode ter o foco (clique/Tab); o resto do painel não.
      if (t && t !== ref.current && !(t.closest(root) && t.tagName === 'BUTTON')) soon();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace') && document.activeElement !== ref.current) {
        const a = document.activeElement as HTMLElement | null;
        if (e.key === 'Enter' && a?.tagName === 'BUTTON' && a.closest(root)) return; // Enter num botão = carregar nele
        focus();
      }
    };
    const onBlur = (e: FocusEvent) => {
      const to = e.relatedTarget as HTMLElement | null;
      if (to && to.closest(root) && to.tagName === 'BUTTON') return;
      soon();
    };
    const el = ref.current;
    const t0 = window.setTimeout(focus, 60);
    const t1 = window.setTimeout(focus, 400); // depois das animações de entrada
    el?.addEventListener('blur', onBlur);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('focus', soon);
    document.addEventListener('visibilitychange', soon);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.clearTimeout(t0); window.clearTimeout(t1);
      el?.removeEventListener('blur', onBlur);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('focus', soon);
      document.removeEventListener('visibilitychange', soon);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [active, ref, root]);
}
