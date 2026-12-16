import type React from 'react';
import { useLayoutEffect } from 'react';

/**
 * Entrar / criar conta SEM scroll e sem nada escondido: se o conteúdo (passo, mensagem de erro,
 * pré-visualização do documento…) não couber na altura do ecrã, o formulário encolhe só o necessário
 * (CSS zoom), em qualquer tamanho de 240×320 a 8K. Recalcula ao mudar o ecrã e o conteúdo.
 */
export function useAuthFit(ref: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current; const box = el?.parentElement;
    if (!el || !box) return;
    let raf = 0; let last = '';
    const fit = () => {
      const form = el.querySelector<HTMLElement>('.kw-auth-form');
      if (!form) return;
      const card = el.querySelector<HTMLElement>('.kw-auth-card');
      // Medida natural (sem encolher nem cortar).
      form.style.zoom = ''; el.style.maxHeight = 'none'; if (card) card.style.overflow = 'visible';
      const cs = getComputedStyle(box);
      const avail = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const excess = el.scrollHeight - avail;
      const fh = form.offsetHeight;
      const k = excess > 0 && fh > 0 ? Math.max(0.4, (fh - excess - 2) / fh) : 1;
      const z = k < 0.999 ? k.toFixed(4) : '';
      form.style.zoom = z; el.style.maxHeight = ''; if (card) card.style.overflow = '';
      last = z;
    };
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); };
    fit();
    const ro = new ResizeObserver(later); ro.observe(box);
    const mo = new MutationObserver(later); mo.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener('load', later, true);
    window.addEventListener('resize', later);
    void last;
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); el.removeEventListener('load', later, true); window.removeEventListener('resize', later); };
  }, [ref]);
}
