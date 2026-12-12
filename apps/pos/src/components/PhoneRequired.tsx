import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { aoPhone } from '../phone';

const LATER_KEY = 'lps.phoneNudgeLater';
const LATER_MS = 60 * 60_000; // «Mais tarde» volta a perguntar ao fim de 1 hora

/**
 * TELEMÓVEL OBRIGATÓRIO na caixa: quem ainda não tem número vê este pedido ao entrar (e de hora a
 * hora se escolher «Mais tarde») até o guardar. Confirma-se com o PIN da caixa (uma sessão
 * aberta não chega para pôr o número de outra pessoa). O número serve para avisos por WhatsApp, recuperar o PIN e entrar.
 */
export function PhoneRequired() {
  const [need, setNeed] = useState(false);
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const dlg = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    let live = true;
    const check = () => {
      try { if (Number(sessionStorage.getItem(LATER_KEY) || 0) > Date.now()) return; } catch { /* */ }
      api.preferences.notify().then((r) => { if (live && r.supported && !aoPhone(r.phone ?? '')) setNeed(true); }).catch(() => undefined);
    };
    const t0 = window.setTimeout(check, 2500); // depois de a caixa abrir
    const t = window.setInterval(check, 15 * 60_000);
    return () => { live = false; window.clearTimeout(t0); window.clearInterval(t); };
  }, []);
  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (need && !d.open) d.showModal();
    if (!need && d.open) d.close();
  }, [need]);

  const later = () => { try { sessionStorage.setItem(LATER_KEY, String(Date.now() + LATER_MS)); } catch { /* */ } setNeed(false); };
  const save = async () => {
    setErr(null);
    const p = aoPhone(phone);
    if (!p) { setErr('Escreva um telemóvel de 9 dígitos (ex.: 923 456 789).'); return; }
    if (!/^\d{4,8}$/.test(pin)) { setErr('Confirme com o seu PIN da caixa.'); return; }
    setBusy(true);
    try {
      await api.preferences.setNotify({ phone: p, password: pin });
      setOk(true);
      window.setTimeout(() => setNeed(false), 1200);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); }
    finally { setBusy(false); }
  };

  return (
    <dialog ref={dlg} className="phone-req" aria-labelledby="phone-req-t" onCancel={(e) => { e.preventDefault(); later(); }}>
      <div className="phone-req-ic" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M11 18h2" /></svg>
      </div>
      <h2 id="phone-req-t">Adicione o seu telemóvel</h2>
      <p>É obrigatório. Recebe os avisos por WhatsApp, recupera o PIN e pode entrar na caixa com o número.</p>
      {ok ? <div className="phone-req-ok" role="status">Telemóvel guardado.</div> : (
        <>
          {err ? <div className="phone-req-err" role="alert">{err}</div> : null}
          <label htmlFor="phone-req-n">Telemóvel / WhatsApp (9 dígitos)</label>
          <input id="phone-req-n" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="923 456 789" value={phone}
            onChange={(e) => setPhone(e.target.value)} />
          <label htmlFor="phone-req-p">PIN da caixa (para confirmar)</label>
          <input id="phone-req-p" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
          <div className="phone-req-actions">
            <button type="button" className="phone-req-later" onClick={later}>Mais tarde</button>
            <button type="button" className="phone-req-save" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : 'Guardar'}</button>
          </div>
        </>
      )}
    </dialog>
  );
}
