import React, { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import './adreel.css';
import { adsEnabled, autoCustomerScreen, closeCustomerScreen, openCustomerScreen, setAdsEnabled } from './customerScreen';

/**
 * «Ativar publicidade» (perfil do operador): no PC tátil de 2 ecrãs, abre no lado do
 * cliente a publicidade em vídeo publicada pelo Super Admin, enquanto a caixa trabalha
 * normalmente. Fica lembrado por operador neste posto e reabre sozinho ao entrar.
 */
export function AdsToggle() {
  const { user } = useAuth();
  const uid = user?.sub ?? null;
  const [on, setOn] = useState(() => adsEnabled(uid));
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    const sync = () => setOn(adsEnabled(uid));
    sync();
    window.addEventListener('lps:publicidade', sync);
    return () => window.removeEventListener('lps:publicidade', sync);
  }, [uid]);

  const toggle = async () => {
    if (!uid) return;
    setMsg(null);
    if (on) { setAdsEnabled(uid, false); setOn(false); await closeCustomerScreen(); return; }
    const err = await openCustomerScreen();
    if (err) { setMsg(err); return; }
    setAdsEnabled(uid, true); setOn(true);
  };

  return (
    <>
      <button type="button" role="menuitemcheckbox" aria-checked={on} className="acct2-item ads-tg" onClick={() => void toggle()}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="4" width="14" height="11" rx="2" /><path d="M8 19h4M10 15v4M18 8l4-2v10l-4-2z" /></svg>
        <span className="ads-tg-t">Ativar publicidade<small>Ecrã do cliente (2.º ecrã)</small></span>
        <span className={`ads-sw${on ? ' on' : ''}`} aria-hidden="true"><i /></span>
      </button>
      {msg ? <div className="ads-tg-msg" role="alert">{msg}</div> : null}
    </>
  );
}

/** Ao entrar na caixa: reabre o ecrã do cliente se o operador o tinha ligado. */
export function useAutoCustomerScreen() {
  const { user } = useAuth();
  const uid = user?.sub ?? null;
  useEffect(() => {
    if (!adsEnabled(uid)) { if (uid) void autoCustomerScreen(uid); return; }
    const native = !!(window as unknown as { ndombaxi?: { customerDisplay?: unknown } }).ndombaxi?.customerDisplay;
    if (native) { void openCustomerScreen(); return; }
    // No navegador, abrir uma janela precisa de um toque: abre ao primeiro toque na caixa.
    const once = () => { void openCustomerScreen(); };
    window.addEventListener('pointerdown', once, { once: true, capture: true });
    return () => window.removeEventListener('pointerdown', once, { capture: true });
  }, [uid]);
}
