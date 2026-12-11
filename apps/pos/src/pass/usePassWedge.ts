import { useEffect, useRef } from 'react';
import { passFromScan } from './passCode';

/**
 * Leitor USB («keyboard wedge») sem abrir nada: enquanto `enabled`, apanha um pass lido
 * em qualquer sítio do ecrã (teclas muito rápidas + Enter) e chama `onPass`. Corre na
 * fase de captura e consome o Enter, para o leitor de produtos do caixa não o receber.
 */
export function usePassWedge(enabled: boolean, onPass: (code: string) => void) {
  const buf = useRef('');
  const last = useRef(0);
  const cb = useRef(onPass);
  cb.current = onPass;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      // Num campo de texto quem trata é o próprio campo (ex.: o do leitor do pass), exceto
      // os marcados com data-pass-wedge (o PIN/senha do ecrã de bloqueio, que tem o foco).
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) && !el.dataset.passWedge) return;
      const now = Date.now();
      const gap = now - last.current;
      last.current = now;
      if (e.key === 'Enter') {
        const code = passFromScan(buf.current);
        buf.current = '';
        if (code) { e.preventDefault(); e.stopImmediatePropagation(); cb.current(code); }
        return;
      }
      if (e.key.length === 1) {
        if (gap > 120) buf.current = '';
        buf.current += e.key;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled]);
}
