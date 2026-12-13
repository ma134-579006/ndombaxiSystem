import { useEffect, useId, useRef, useState } from 'react';
import './resend-code.css';

/**
 * Botão «Reenviar código» com contagem decrescente (15 s por omissão), igual em todas as apps.
 * Fica desativado enquanto conta (com barra de progresso) e anuncia o estado a leitores de ecrã.
 * `onResend` devolve uma promessa: o botão mostra «A reenviar…» e reinicia a contagem no fim.
 */
export function ResendCode({ onResend, seconds = 15, label = 'Reenviar código', startKey }: {
  onResend(): Promise<unknown> | void;
  seconds?: number;
  label?: string;
  /** Muda este valor para reiniciar a contagem (ex.: quando o primeiro envio acontece). */
  startKey?: unknown;
}) {
  const [until, setUntil] = useState(() => Date.now() + seconds * 1000);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const first = useRef(true);
  const sid = useId();
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setUntil(Date.now() + seconds * 1000); setSent(false);
  }, [startKey, seconds]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (left <= 0) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [left]);
  const click = async () => {
    setBusy(true);
    try { await onResend(); setSent(true); }
    finally { setBusy(false); setNow(Date.now()); setUntil(Date.now() + seconds * 1000); }
  };
  const pct = left > 0 ? Math.min(100, ((seconds - (until - now) / 1000) / seconds) * 100) : 100;
  return (
    <div className="rc-wrap">
      <button type="button" className={`rc-btn${left > 0 ? ' rc-wait' : ''}`} disabled={busy || left > 0} onClick={() => void click()}
        style={{ ['--rc-pct' as string]: `${pct}%` }} aria-describedby={sid}>
        <svg className={`rc-ic${busy ? ' rc-spin' : ''}`} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 3v6h-6" />
        </svg>
        <span>{busy ? 'A reenviar…' : left > 0 ? `${label} em ${left} s` : label}</span>
      </button>
      <span id={sid} className="rc-status" role="status" aria-live="polite">
        {sent && left > 0 ? 'Código reenviado. Verifique o e-mail (e a pasta Spam) ou o WhatsApp.' : left > 0 ? 'Não recebeu? Pode pedir outro código daqui a pouco.' : 'Não recebeu o código? Peça outro.'}
      </span>
    </div>
  );
}
