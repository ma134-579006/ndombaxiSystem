import React, { useState } from 'react';

/**
 * «Filtros» no telemóvel: a lista aparece logo e os filtros abrem quando são precisos
 * (antes ocupavam o ecrã todo e era preciso passar por eles para ver o primeiro registo).
 * No computador o botão não existe. Quem esconde os campos é o CSS, pelo aria-expanded
 * (acabamento.css, «Filtros no telemóvel»).
 */
export function FilterToggle({ active = 0 }: { active?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className="vd-btn outline flt-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
      Filtros{active > 0 ? ` (${active})` : ''}
    </button>
  );
}
