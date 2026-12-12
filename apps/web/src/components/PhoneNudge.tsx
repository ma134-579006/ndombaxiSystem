import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { aoPhone } from '../phone';

/** Pedido para o perfil pôr o cursor no telemóvel (lido e apagado pelo cartão «Telemóvel e avisos»). */
export const FOCUS_PHONE_KEY = 'lps.focusPhone';
const LATER_KEY = 'lps.phoneNudgeLater';
const LATER_MS = 60 * 60_000; // «Mais tarde» esconde só durante 1 hora

/**
 * AVISO PERMANENTE enquanto a conta não tiver telemóvel (obrigatório): aparece no topo do painel
 * em todas as páginas até o número ser guardado. «Adicionar agora» leva ao perfil, ao campo certo.
 * (Além disto, o servidor envia lembretes por email a cada 3 dias até o número ser adicionado.)
 */
export function PhoneNudge({ enabled, onGo }: { enabled: boolean; onGo(): void }) {
  const [missing, setMissing] = useState(false);
  const [later, setLater] = useState(() => {
    try { return Number(sessionStorage.getItem(LATER_KEY) || 0) > Date.now(); } catch { return false; }
  });
  const check = useCallback(() => {
    if (!enabled) { setMissing(false); return; }
    api.preferences.notify().then((r) => setMissing(r.supported && !aoPhone(r.phone ?? ''))).catch(() => undefined);
  }, [enabled]);
  useEffect(() => {
    check();
    const on = () => check();
    window.addEventListener('lps:phone-saved', on);
    const t = window.setInterval(check, 10 * 60_000);
    return () => { window.removeEventListener('lps:phone-saved', on); window.clearInterval(t); };
  }, [check]);
  useEffect(() => {
    if (!later) return;
    const t = window.setTimeout(() => setLater(false), LATER_MS);
    return () => window.clearTimeout(t);
  }, [later]);
  if (!missing || later) return null;
  return (
    <div className="phone-nudge no-print" role="status">
      <span className="phone-nudge-ic" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M11 18h2" /></svg>
      </span>
      <p><b>Adicione o seu número de telemóvel.</b> É obrigatório: recebe os avisos por WhatsApp, recupera a conta e pode entrar com ele.</p>
      <button type="button" className="btn sm" onClick={() => { try { sessionStorage.setItem(FOCUS_PHONE_KEY, '1'); } catch { /* */ } onGo(); }}>Adicionar agora</button>
      <button type="button" className="phone-nudge-later" onClick={() => { try { sessionStorage.setItem(LATER_KEY, String(Date.now() + LATER_MS)); } catch { /* */ } setLater(true); }}>Mais tarde</button>
    </div>
  );
}
