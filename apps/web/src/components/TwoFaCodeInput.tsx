import { useEffect, useState } from 'react';

/**
 * Campo(s) do código da verificação em 2 passos.
 * Com `channel === 'BOTH'` o servidor enviou DOIS códigos diferentes (um por e-mail e outro por
 * WhatsApp): mostra dois campos e devolve os 12 dígitos (primeiro o do e-mail, depois o do WhatsApp).
 */
export function TwoFaCodeInput({ channel, emailTo, waTo, value, onChange, onEnter, inputClass, autoFocus }: {
  channel: string; emailTo?: string; waTo?: string; value: string; onChange(v: string): void; onEnter?(): void; inputClass: string; autoFocus?: boolean;
}) {
  const [em, setEm] = useState('');
  const [wa, setWa] = useState('');
  useEffect(() => { if (!value) { setEm(''); setWa(''); } }, [value]);
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const key = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); if (value.length === twoFaLen(channel)) onEnter?.(); } };
  if (channel !== 'BOTH') {
    return <input className={inputClass} value={value} onChange={(e) => onChange(digits(e.target.value))} placeholder="000000" inputMode="numeric"
      autoComplete="one-time-code" maxLength={6} autoFocus={autoFocus} aria-label="Código de verificação" onKeyDown={key} />;
  }
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
        <span>Código do <b>e-mail</b>{emailTo ? ` (${emailTo})` : ''}</span>
        <input className={inputClass} value={em} onChange={(e) => { const v = digits(e.target.value); setEm(v); onChange(v + wa); }} placeholder="000000"
          inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus={autoFocus} onKeyDown={key} />
      </label>
      <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
        <span>Código do <b>WhatsApp</b>{waTo ? ` (${waTo})` : ''}</span>
        <input className={inputClass} value={wa} onChange={(e) => { const v = digits(e.target.value); setWa(v); onChange(em + v); }} placeholder="000000"
          inputMode="numeric" autoComplete="off" maxLength={6} onKeyDown={key} />
      </label>
    </div>
  );
}

/** Dígitos esperados para o pedido (12 com os 2 códigos, 6 com um só). */
export const twoFaLen = (channel: string | undefined) => (channel === 'BOTH' ? 12 : 6);
