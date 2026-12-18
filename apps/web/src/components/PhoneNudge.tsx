import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { aoPhone } from '../phone';

/** Pedido para o perfil pôr o cursor no telemóvel (lido e apagado pelo cartão «Telemóvel e avisos»). */
export const FOCUS_PHONE_KEY = 'lps.focusPhone';

type Info = { phone: string | null; email: string | null; codeChannels: { email: boolean; whatsapp: boolean }; required: boolean };
type Chan = 'whatsapp' | 'email';
/**
 * Só quando NENHUM canal conseguiu enviar o código: deixa passar nesta sessão (volta na próxima).
 * É só a interface: no servidor o número continua «não confirmado» (phone_verified_at NULL).
 */
const SKIP_KEY = 'lps.phoneCodeSkip';
/** «Mais tarde»: só enquanto a Meta não aprovar o modelo do WhatsApp (depois é obrigatório). */
const LATER_KEY = 'lps.phoneLater';

/**
 * TELEMÓVEL OBRIGATÓRIO E CONFIRMADO: enquanto a conta não tiver um número confirmado por código
 * (WhatsApp ou e-mail), este diálogo fica por cima de tudo e não se fecha. «Mais tarde» só existe
 * enquanto a Meta não aprovar o modelo do WhatsApp (o código não chegaria a números novos).
 * Só sai confirmando o número ou terminando a sessão. Se o servidor não tiver nenhum canal para
 * enviar o código, pede só o número (como antes), para ninguém ficar trancado de fora.
 */
export function PhoneNudge({ enabled = true, onLogout }: { enabled?: boolean; onLogout(): void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState<'phone' | 'code' | 'ok'>('phone');
  const [phone, setPhone] = useState('');
  const [secret, setSecret] = useState('');
  const [chan, setChan] = useState<Chan>('whatsapp');
  const [code, setCode] = useState('');
  const [to, setTo] = useState('');
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement | null>(null);
  const shown = useRef(false);
  const [failed, setFailed] = useState<Chan[]>([]);

  const check = useCallback(() => {
    if (!enabled) { setInfo(null); return; }
    api.preferences.notify().then((r) => {
      const anyChan = r.codeChannels?.whatsapp || r.codeChannels?.email;
      const need = r.supported && (!aoPhone(r.phone ?? '') || (!r.phoneVerified && !!anyChan));
      const required = r.phoneRequired !== false;
      try { if (sessionStorage.getItem(SKIP_KEY) === '1' || (!required && sessionStorage.getItem(LATER_KEY) === '1')) { setInfo(null); return; } } catch { /* */ }
      if (!need) { shown.current = false; setInfo(null); return; }
      if (!shown.current) {
        shown.current = true;
        setPhone(aoPhone(r.phone ?? '') ?? '');
        setChan(r.codeChannels?.whatsapp ? 'whatsapp' : 'email');
        setStep('phone');
      }
      setInfo({ phone: r.phone, email: r.email, codeChannels: r.codeChannels ?? { email: false, whatsapp: false }, required });
    }).catch(() => undefined);
  }, [enabled]);
  useEffect(() => {
    const t0 = window.setTimeout(check, 1500);
    const on = () => check();
    window.addEventListener('lps:phone-saved', on);
    const t = window.setInterval(check, 10 * 60_000);
    return () => { window.clearTimeout(t0); window.removeEventListener('lps:phone-saved', on); window.clearInterval(t); };
  }, [check]);
  // Nunca por cima do ecrã de bloqueio: enquanto ele estiver aberto, o diálogo sai e volta depois.
  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (!info) { if (d.open) d.close(); return; }
    const sync = () => {
      const lock = !!document.querySelector('.lock-screen');
      if (lock && d.open) d.close();
      if (!lock && !d.open) d.showModal();
    };
    sync();
    // Reage logo que o ecrã de bloqueio aparece ou sai (evento do IdleLock).
    const on = () => window.setTimeout(sync, 0);
    window.addEventListener('lps:lock-change', on);
    return () => window.removeEventListener('lps:lock-change', on);
  }, [info]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  const msg = (e: unknown, d: string) => setErr(e instanceof ApiError ? e.message : d);
  const typed = aoPhone(phone);
  const changing = !!typed && typed !== aoPhone(info?.phone ?? '');
  const noCode = !!info && !info.codeChannels.whatsapp && !info.codeChannels.email;

  const send = async (via: Chan = chan) => {
    setErr(null);
    if (!typed) { setErr('Escreva um telemóvel de 9 dígitos (ex.: 923 456 789).'); return; }
    setBusy(true);
    try {
      if (noCode) {
        await api.preferences.setNotify({ phone: typed, password: secret || undefined });
        done();
        return;
      }
      const r = await api.preferences.sendPhoneCode({ phone: typed, channel: via, password: secret || undefined });
      setChan(r.sent); setTo(r.to); setCode(''); setWait(60); setStep('code');
    } catch (e) {
      msg(e, 'Não foi possível enviar o código.');
      // 400 do envio = o canal falhou (não um erro do número/senha, que vêm com outra mensagem).
      if (e instanceof ApiError && /Não foi possível enviar/.test(e.message)) setFailed((f) => (f.includes(via) ? f : [...f, via]));
    }
    finally { setBusy(false); }
  };
  const verify = async () => {
    setErr(null);
    if (!/^\d{6}$/.test(code)) { setErr('O código tem 6 dígitos.'); return; }
    setBusy(true);
    try { await api.preferences.verifyPhoneCode(code); done(); }
    catch (e) { msg(e, 'Não foi possível confirmar.'); }
    finally { setBusy(false); }
  };
  const done = () => {
    setStep('ok');
    window.setTimeout(() => { shown.current = false; setInfo(null); setSecret(''); window.dispatchEvent(new Event('lps:phone-saved')); }, 1200);
  };
  // O servidor não consegue enviar por nenhum canal: guarda o número sem código (ninguém fica trancado).
  const allFailed = !!info && (['whatsapp', 'email'] as Chan[]).filter((c) => info.codeChannels[c]).every((c) => failed.includes(c));
  const saveNoCode = async () => {
    setErr(null);
    if (!typed) { setErr('Escreva um telemóvel de 9 dígitos (ex.: 923 456 789).'); return; }
    setBusy(true);
    try {
      if (changing) await api.preferences.setNotify({ phone: typed, password: secret || undefined });
      try { sessionStorage.setItem(SKIP_KEY, '1'); } catch { /* */ }
      done();
    } catch (e) { msg(e, 'Não foi possível guardar.'); }
    finally { setBusy(false); }
  };
  const later = () => { try { sessionStorage.setItem(LATER_KEY, '1'); } catch { /* */ } shown.current = false; setInfo(null); };
  const other: Chan = chan === 'whatsapp' ? 'email' : 'whatsapp';
  const otherOk = !!info?.codeChannels[other];

  return (
    <dialog ref={dlg} className="phone-req" aria-labelledby="phone-req-t" onCancel={(e) => e.preventDefault()}>
      <div className="phone-req-ic" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M11 18h2" /></svg>
      </div>
      <h2 id="phone-req-t">{step === 'code' ? 'Código de confirmação' : info && !info.required ? 'Adicione o seu telemóvel' : 'Telemóvel obrigatório'}</h2>
      {step === 'ok' ? <div className="phone-req-ok" role="status">Telemóvel confirmado.</div> : null}
      {step !== 'ok' && err ? <div className="phone-req-err" role="alert">{err}</div> : null}
      {step === 'phone' && info ? (
        <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <label htmlFor="phone-req-n">Telemóvel / WhatsApp (9 dígitos)</label>
          <input id="phone-req-n" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="923 456 789" value={phone}
            onChange={(e) => setPhone(e.target.value)} required />
          {changing ? (
            <>
              <label htmlFor="phone-req-p">Senha atual ou PIN da caixa</label>
              <input id="phone-req-p" type="password" autoComplete="current-password" value={secret}
                onChange={(e) => setSecret(e.target.value)} />
            </>
          ) : null}
          {noCode ? null : (
            <fieldset className="phone-req-chan">
              <legend>Receber o código por</legend>
              <label className={info.codeChannels.whatsapp ? '' : 'off'}>
                <input type="radio" name="phone-req-c" value="whatsapp" checked={chan === 'whatsapp'} disabled={!info.codeChannels.whatsapp} onChange={() => setChan('whatsapp')} />
                <span>WhatsApp</span>
              </label>
              <label className={info.codeChannels.email ? '' : 'off'}>
                <input type="radio" name="phone-req-c" value="email" checked={chan === 'email'} disabled={!info.codeChannels.email} onChange={() => setChan('email')} />
                <span>E-mail{info.email ? <small>{info.email}</small> : null}</span>
              </label>
            </fieldset>
          )}
          <div className={`phone-req-actions${info && !info.required ? ' opt' : ''}`}>
            <button type="button" className="phone-req-later" onClick={onLogout}>Terminar sessão</button>
            {info && !info.required ? <button type="button" className="phone-req-later" onClick={later}>Mais tarde</button> : null}
            {allFailed && !noCode
              ? <button type="button" className="phone-req-save" disabled={busy} onClick={() => void saveNoCode()}>{busy ? 'A guardar…' : 'Guardar sem código'}</button>
              : <button type="submit" className="phone-req-save" disabled={busy}>{busy ? 'A enviar…' : noCode ? 'Guardar' : 'Enviar código'}</button>}
          </div>
        </form>
      ) : null}
      {step === 'code' ? (
        <form onSubmit={(e) => { e.preventDefault(); void verify(); }}>
          <p className="phone-req-to">{chan === 'whatsapp' ? 'WhatsApp' : 'E-mail'} · <b>{to}</b></p>
          <label htmlFor="phone-req-code">Código (6 dígitos)</label>
          <input id="phone-req-code" className="phone-req-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} autoFocus
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <div className="phone-req-links">
            <button type="button" disabled={busy || wait > 0} onClick={() => void send(chan)}>{wait > 0 ? `Reenviar (${wait}s)` : 'Reenviar'}</button>
            {otherOk ? <button type="button" disabled={busy || wait > 0} onClick={() => void send(other)}>{other === 'whatsapp' ? 'Por WhatsApp' : 'Por e-mail'}</button> : null}
            <button type="button" disabled={busy} onClick={() => { setErr(null); setStep('phone'); }}>Mudar número</button>
          </div>
          <div className={`phone-req-actions${info && !info.required ? ' opt' : ''}`}>
            <button type="button" className="phone-req-later" onClick={onLogout}>Terminar sessão</button>
            {info && !info.required ? <button type="button" className="phone-req-later" onClick={later}>Mais tarde</button> : null}
            <button type="submit" className="phone-req-save" disabled={busy || code.length !== 6}>{busy ? 'A confirmar…' : 'Confirmar'}</button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}
