import type { ReactNode } from 'react';
import { NIF_KINDS, cleanNif, nifKindOf, type NifKind } from '../nif';

/** Tipo de NIF + número, com o teclado certo no telemóvel (o do BI tem letras). */
export function NifFields({ id, wrap, group, kind, value, onKind, onValue, required, after }: {
  id: string; wrap: string; group?: string; kind: NifKind; value: string;
  onKind(k: NifKind): void; onValue(v: string): void; required?: ReactNode; after?: ReactNode;
}) {
  const now = NIF_KINDS.find((k) => k.id === kind) ?? NIF_KINDS[0];
  const field = (
    <div className={wrap}>
      <input id={id} type="text" inputMode={kind === 'COMPANY' ? 'numeric' : 'text'} autoCapitalize="characters" autoComplete="off" spellCheck={false}
        placeholder={now.example} value={value}
        onChange={(e) => {
          const v = cleanNif(e.target.value);
          onValue(v);
          // Colado ou escrito no tipo errado: muda-se o tipo em vez de recusar o número.
          const real = nifKindOf(v);
          if (real && real !== kind) onKind(real);
        }} />
      <label htmlFor={id}>{kind === 'COMPANY' ? 'NIF da empresa' : 'NIF pessoal'} {required}</label>
    </div>
  );
  return (
    <>
      <div className={wrap}>
        <select id={`${id}-kind`} value={kind} onChange={(e) => onKind(e.target.value as NifKind)}>
          {NIF_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
        <label htmlFor={`${id}-kind`}>Tipo de NIF</label>
      </div>
      {group ? <div className={group}>{field}{after}</div> : field}
    </>
  );
}
