import React, { useEffect, useRef, useState } from 'react';
import { I, P } from '../members/parts';

/**
 * Ecrã de verificação com percentagem de 0 a 100 % (conferir NIF, ler e comparar o documento, criar a conta).
 * O servidor não envia progresso: a percentagem avança pelo tempo esperado de cada passo (curva que abranda
 * perto dos 92 %) e só chega aos 100 % quando a resposta chega de facto — nunca mostra «100 %» antes do fim.
 */
export type VerifyState = { status: 'run' } | { status: 'ok'; text: string } | { status: 'fail'; text: string };

export function VerifyProgress({ title, stages, expectMs, state, onClose }: {
  title: string; stages: string[]; expectMs: number; state: VerifyState | null; onClose(): void;
}) {
  const [pct, setPct] = useState(0);
  const [slow, setSlow] = useState(false);
  const t0 = useRef(0);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const open = !!state;
  const status = state?.status;
  // Avanço pelo tempo enquanto corre.
  useEffect(() => {
    if (!open) { setPct(0); return undefined; }
    if (status !== 'run') return undefined;
    t0.current = performance.now();
    setSlow(false);
    // Ficou preso (rede muito lenta)? Ao fim de 30 s aparece «Fechar» — o ecrã nunca bloqueia a página.
    const stuck = window.setTimeout(() => setSlow(true), 30_000);
    let raf = 0;
    const tau = Math.max(600, expectMs / 2.3);
    const tick = (now: number) => {
      const p = 92 * (1 - Math.exp(-(now - t0.current) / tau));
      setPct((x) => Math.max(x, p));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); window.clearTimeout(stuck); };
  }, [open, status, expectMs]);
  // Resposta chegou: sobe aos 100 % (sucesso) e fecha sozinho; em falha fica parado e mostra o motivo.
  useEffect(() => {
    if (status === 'ok') {
      setPct(100);
      const t = window.setTimeout(() => close.current(), 1100);
      return () => window.clearTimeout(t);
    }
    if (status === 'fail') btn.current?.focus();
    return undefined;
  }, [status]);
  if (!state) return null;
  const done = status === 'ok';
  const fail = status === 'fail';
  const shown = Math.round(done ? 100 : pct);
  const at = done ? stages.length : Math.min(stages.length - 1, Math.floor((pct / 92) * stages.length));
  const R = 52, C = 2 * Math.PI * R;
  return (
    <div className="kv-vp" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => { if (e.key === 'Escape' && (fail || slow)) onClose(); }}>
      <div className={`kv-vp-card${done ? ' ok' : ''}${fail ? ' fail' : ''}`}>
        <div className="kv-vp-ring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown} aria-label={title}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r={R} className="kv-vp-track" />
            <circle cx="60" cy="60" r={R} className="kv-vp-bar" strokeDasharray={C} strokeDashoffset={C * (1 - shown / 100)} />
          </svg>
          <span className="kv-vp-num">{fail ? <I d={P.close} size={34} /> : done ? <I d={P.check} size={36} /> : <>{shown}<small>%</small></>}</span>
        </div>
        <h2>{fail ? 'Não foi possível confirmar' : done ? state.text : title}</h2>
        {fail ? <p className="kv-vp-msg" role="alert">{state.text}</p> : (
          <ol className="kv-vp-steps" aria-live="polite">
            {stages.map((s, i) => <li key={s} className={i < at ? 'done' : i === at && !done ? 'on' : ''}><i aria-hidden="true">{i < at ? <I d={P.check} size={12} /> : null}</i>{s}</li>)}
          </ol>
        )}
        {fail ? <button ref={btn} type="button" className="kv-vp-btn" onClick={onClose}>Voltar e corrigir</button> : null}
        {slow && status === 'run' ? <><p className="kv-vp-msg" style={{ background: '#fff8e6', color: '#7a5200' }}>Está a demorar mais do que o normal. Pode fechar e tentar de novo.</p><button type="button" className="kv-vp-btn" onClick={onClose}>Fechar</button></> : null}
      </div>
    </div>
  );
}
