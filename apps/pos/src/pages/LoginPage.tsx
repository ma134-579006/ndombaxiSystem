import { KeyboardToggle } from '../keyboard/AutoKeyboard';
import { aoPhone } from '../phone';
import { ResetDeliveryNote, type ResetDelivery } from '../components/ResetDeliveryNote';
import { ResendCode } from '../components/ResendCode';
import { setRememberSession } from '../auth/sessionStore';
import React, { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import { LOGO_WIDE } from '../brand';
import { useAuth } from '../auth/AuthContext';
import { PasswordField } from '../components/PasswordField';
import { cachedPhoto, rememberPhoto } from '../photoCache';
import { LangPicker } from '../components/LangPicker';
import { PassButton, PassScanDialog } from '../pass/PassScanDialog';
import { usePassWedge } from '../pass/usePassWedge';
import {
  btnStyle, FacebookSquare, facebookToken, GoogleGlyph, googleToken, lookVars, useAuthPublic, useFitHeight, usePreloadSocial,
} from './vendusAuth';
import { BotaoInstalar } from '../instalar/Instalar';

export function LoginPage() {
  const { loginStaff, loginGoogle, loginFacebook, loginPass } = useAuth();
  const [passOpen, setPassOpen] = useState(false);
  const passLogin = async (code: string): Promise<string | void> => {
    try { await loginPass(code); }
    catch (e) {
      if (e instanceof ApiError && /verifica|two-factor/i.test(e.message)) return 'Esta conta tem verificação em 2 passos: entre com o e-mail e o PIN.';
      return e instanceof Error ? e.message : 'Não foi possível entrar com o pass.';
    }
  };
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('ndx:caixa_remember_email') ?? ''; } catch { return ''; } });
  const [remember, setRemember] = useState(() => { try { return !!localStorage.getItem('ndx:caixa_remember_email'); } catch { return false; } });
  const [pin, setPin] = useState('');
  const [emailRO, setEmailRO] = useState(true); // anti-autofill (editável após focar)
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  // Link de recuperação do PIN: ?reset=<token>&k=pin
  const resetToken = useMemo(() => {
    try { const p = new URLSearchParams(window.location.search); return p.get('k') === 'pin' ? p.get('reset') : null; }
    catch { return null; }
  }, []);
  // «Abrir caixa» a partir do painel do gestor: ?staff=<email>&nome=<nome>.
  // O perfil já vem identificado; pede-se APENAS o PIN (sem login tradicional).
  const handoff = useMemo(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      const em = (p.get('staff') || '').trim().toLowerCase();
      if (!em || !/^\S+@\S+\.\S+$/.test(em)) return null;
      return { email: em, name: (p.get('nome') || p.get('name') || '').trim() };
    } catch { return null; }
  }, []);

  // Passar o pass no leitor USB entra logo, sem abrir a janela e esteja o cursor onde estiver.
  usePassWedge(!passOpen && !loading && !resetToken && !handoff && !forgot, (code) => {
    setError(null); setLoading(true);
    void passLogin(code).then((m) => { if (m) setError(m); }).finally(() => setLoading(false));
  });

  const submit = async () => {
    setError(null);
    // E-mail OU telemóvel (9 dígitos) do funcionário.
    if (!/^\S+@\S+\.\S+$/.test(email.trim()) && !aoPhone(email)) { setError('Indica o teu e-mail ou telemóvel (9 dígitos).'); return; }
    if (!/^\d{4,8}$/.test(pin)) { setError('Digite o seu PIN de 6 dígitos.'); return; }
    try { if (remember) localStorage.setItem('ndx:caixa_remember_email', email.trim()); else localStorage.removeItem('ndx:caixa_remember_email'); } catch { /* */ }
    // "Lembrar-me" também mantém a sessão ao fechar e reabrir a Caixa.
    setRememberSession(remember);
    setLoading(true);
    try {
      await loginStaff(email, pin);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'E-mail/telemóvel ou PIN incorretos.');
      setPin('');
    } finally { setLoading(false); }
  };

  // Site (navegador) vs app; e app MÓVEL (Capacitor) vs DESKTOP (Electron). Em
  // cada uma o Google entra por uma porta diferente — o resto do fluxo é igual.
  const nw = window as unknown as {
    ndombaxi?: unknown; __NDOMBAXI_NATIVE__?: boolean;
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  const isNativeApp = window.location.protocol === 'ndombaxi:'
    || typeof nw.ndombaxi !== 'undefined'
    || nw.__NDOMBAXI_NATIVE__ === true
    || !!nw.Capacitor?.isNativePlatform?.();

  const pub = useAuthPublic();
  const look = pub?.look;
  usePreloadSocial(pub?.facebookAppId ?? null);
  const fitRef = useFitHeight<HTMLDivElement>();
  const g = look?.google; const f = look?.facebook;
  const showGoogle = g?.enabled !== false;
  // Sem App ID publicado (Facebook Login por configurar no Super Admin) o botão não aparece:
  // antes aparecia e só dava erro ao carregar.
  const showFacebook = f?.enabled !== false && !isNativeApp && !!pub?.facebookAppId;

  const startSocial = async (kind: 'google' | 'facebook') => {
    setError(null);
    try {
      const t = kind === 'google' ? await googleToken() : await facebookToken(pub?.facebookAppId ?? null);
      if (!t) { setError(`Entrada com ${kind === 'google' ? 'Google' : 'Facebook'} cancelada.`); return; }
      setLoading(true);
      if (kind === 'google') await loginGoogle(t); else await loginFacebook(t);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível entrar.');
    } finally { setLoading(false); }
  };

  return (
    <div className="va" style={lookVars(look)}>
      <div className="va-login">
        <div className="va-col" ref={fitRef}>
          <img className="va-logo" src={LOGO_WIDE} alt="LPS Vendas" />
          <div className="va-card">
            {resetToken ? (
              <>
                <h1 className="va-h1">Novo PIN</h1>
                <PinResetView token={resetToken} />
              </>
            ) : handoff ? (
              <OpenCashHandoff email={handoff.email} name={handoff.name} />
            ) : forgot ? (
              <ForgotPinView defaultEmail={email} />
            ) : (
              <>
                <h1 className="va-h1">Entrar na Caixa</h1>
                {error ? <div className="auth-error" role="alert">{error}</div> : null}

                <label className="va-label" htmlFor="ndx_field_acct">E-mail ou telemóvel:</label>
                <input className="va-input" value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="E-mail ou telemóvel (9 dígitos)" inputMode="email" type="text"
                  autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                  name="ndx_field_acct" id="ndx_field_acct" aria-label="E-mail ou telemóvel do funcionário"
                  data-lpignore="true" data-1p-ignore data-form-type="other" data-bwignore="true"
                  readOnly={emailRO} onFocus={() => setEmailRO(false)} onPointerDown={() => setEmailRO(false)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />

                <div className="va-row va-mt">
                  <label className="va-label">PIN:</label>
                  <a className="va-label va-link-sm" onClick={() => setForgot(true)}>Recuperar PIN</a>
                </div>
                <PasswordField value={pin} onChange={setPin} placeholder="PIN" digitsOnly
                  inputMode="numeric" maxLength={8} autoComplete="off" onEnter={() => void submit()} />

                <label className="va-remember"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Lembrar-me</label>
                <KeyboardToggle />

                <button className="va-btn" onClick={() => void submit()} disabled={loading}>
                  {loading ? 'A entrar…' : 'Iniciar Sessão'}
                </button>
                <PassButton onClick={() => setPassOpen(true)} disabled={loading} />
                <PassScanDialog open={passOpen} onClose={() => setPassOpen(false)} onCode={passLogin} />
              </>
            )}
          </div>

          {!resetToken && !handoff && !forgot && (showGoogle || showFacebook) ? (
            <>
              <div className="va-or"><span>Ou</span></div>
              {showGoogle ? (
                <button type="button" className="va-social g" style={btnStyle(g, true)} disabled={loading} onClick={() => void startSocial('google')}>
                  <GoogleGlyph />{g?.label || 'Entrar com Google'}
                </button>
              ) : null}
              {showFacebook ? (
                <button type="button" className="va-social f" style={btnStyle(f, true)} disabled={loading} onClick={() => void startSocial('facebook')}>
                  <FacebookSquare />{f?.label || 'Entrar com Facebook'}
                </button>
              ) : null}
            </>
          ) : null}

          {!resetToken && !handoff && !forgot ? <BotaoInstalar /> : null}
          {forgot ? <p className="va-back"><a onClick={() => setForgot(false)}>&lt; Voltar</a></p> : null}
          <div className="va-foot-tools"><LangPicker variant="topbar" /></div>
        </div>
      </div>
    </div>
  );
}

/**
 * «Abrir caixa» a partir do painel do gestor/gerente: o perfil já chega
 * identificado pela URL; pede-se APENAS o PIN. Sem escolher empresa nem digitar
 * o e-mail — entra direto na caixa com o próprio perfil. Bonito e responsivo.
 */
function OpenCashHandoff({ email, name }: { email: string; name: string }) {
  const { loginStaff, loginPass } = useAuth();
  const [passOpen, setPassOpen] = useState(false);
  const passLogin = async (code: string): Promise<string | void> => {
    try { await loginPass(code); }
    catch (e) {
      if (e instanceof ApiError && /verifica|two-factor/i.test(e.message)) return 'Esta conta tem verificação em 2 passos: entre com o PIN.';
      return e instanceof Error ? e.message : 'Não foi possível entrar com o pass.';
    }
  };
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Foto do perfil: a guardada neste aparelho e, se não houver, a do servidor
  // (lista pública de operadores da empresa da URL, a mesma do ecrã de PIN).
  const [photo, setPhoto] = useState<string | null>(() => cachedPhoto(email));
  useEffect(() => {
    // Mostra já a guardada, mas confirma SEMPRE no servidor (foto mudada no painel aparece aqui).
    const company = new URLSearchParams(window.location.search).get('empresa') ?? '';
    if (!company) return;
    let alive = true;
    const nm = (name || '').trim().toLowerCase();
    const local = email.split('@')[0].toLowerCase();
    api.operators(company).then((r) => {
      const op = r.operators.find((o) => o.name.trim().toLowerCase() === nm) ?? r.operators.find((o) => o.name.trim().toLowerCase() === local);
      if (alive && op?.photo_url) { setPhoto(op.photo_url); rememberPhoto(email, op.photo_url); }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [email, name]); // eslint-disable-line react-hooks/exhaustive-deps
  const initials = (name || email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join('') || '?';

  usePassWedge(!passOpen && !loading, (code) => {
    setError(null); setLoading(true);
    void passLogin(code).then((m) => { if (m) setError(m); }).finally(() => setLoading(false));
  });

  const submit = async () => {
    setError(null);
    if (!/^\d{4,8}$/.test(pin)) { setError('Digite o seu PIN de 6 dígitos.'); return; }
    setLoading(true);
    try {
      await loginStaff(email, pin);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'PIN incorreto.');
      setPin('');
    } finally { setLoading(false); }
  };

  const otherAccount = () => { try { window.location.assign(window.location.pathname); } catch { /* */ } };

  return (
    <>
      <div className="handoff-card">
        {photo ? <img className="handoff-avatar" src={photo} alt="" style={{ objectFit: 'cover' }} /> : <div className="handoff-avatar" aria-hidden>{initials}</div>}
        <h1 className="va-h1" style={{ marginBottom: 2 }}>Abrir caixa</h1>
        <div className="handoff-name">{name || email}</div>
        {name ? <div className="handoff-email">{email}</div> : null}
      </div>

      {error ? <div className="auth-error">{error}</div> : null}

      <label className="auth-label">PIN da caixa</label>
      <PasswordField value={pin} onChange={setPin} placeholder="••••" digitsOnly
        inputMode="numeric" maxLength={8} autoComplete="off" onEnter={() => void submit()} />
      <KeyboardToggle />

      <button className="va-btn" onClick={() => void submit()} disabled={loading}>
        {loading ? 'A entrar…' : 'Entrar na caixa'}
      </button>
      <PassButton onClick={() => setPassOpen(true)} disabled={loading} />
      <PassScanDialog open={passOpen} onClose={() => setPassOpen(false)} onCode={passLogin} />

      <div className="auth-sublinks" style={{ justifyContent: 'center', marginTop: 14 }}>
        <a onClick={otherAccount}>Entrar com outra conta</a>
      </div>
    </>
  );
}

/** Pede o e-mail e envia o link de recuperação do PIN. */
/** "Recuperar PIN" dentro do cartão (como o "Recuperar Password" do Vendus). */
function ForgotPinView({ defaultEmail }: { defaultEmail?: string }) {
  const [email, setEmail] = useState(defaultEmail && (/@/.test(defaultEmail) || aoPhone(defaultEmail)) ? defaultEmail : '');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [warn, setWarn] = useState<string | null>(null);
  const [via, setVia] = useState<'EMAIL' | 'WHATSAPP'>('EMAIL');
  const [chans, setChans] = useState<{ email: boolean; whatsapp: boolean; sms?: boolean } | null>(null);
  const [delivery, setDelivery] = useState<ResetDelivery | null>(null);
  useEffect(() => {
    let live = true;
    api.recoveryChannels().then((c) => { if (!live) return; setChans(c); if (!c.email && c.whatsapp) setVia('WHATSAPP'); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const submit = async () => {
    // E-mail OU telemóvel (9 dígitos), como no login.
    if (!/^\S+@\S+\.\S+$/.test(email.trim()) && !aoPhone(email)) { setWarn('Indica o e-mail ou o telemóvel (9 dígitos) da conta.'); return; }
    setBusy(true); setWarn(null); setDelivery(null);
    try {
      const r = await api.forgotPin(email.trim().toLowerCase(), undefined, via);
      if (!(r.channelConfigured ?? r.emailConfigured)) setWarn(via === 'WHATSAPP' ? 'O WhatsApp ainda não está configurado. Escolhe o e-mail ou pede ao gestor para repor o teu PIN.' : 'O envio de e-mail ainda não está configurado. Escolhe o WhatsApp ou pede ao gestor para repor o teu PIN (Funcionários → Gerir acesso).');
      else if (r.delivery) { setDelivery(r.delivery); setDone(r.delivery.status !== 'FAILED'); }
      else setDone(true);
    } catch (e) { setDelivery({ status: 'FAILED', error: (e as Error).message || 'Sem ligação ao servidor.' }); }
    finally { setBusy(false); }
  };
  return (
    <>
      <h1 className="va-h1">Recuperar PIN</h1>
      {warn ? <div className="auth-error">{warn}</div> : null}
      {delivery ? <ResetDeliveryNote delivery={delivery} email={email.trim().toLowerCase()} poll={api.forgotStatus} /> : null}
      {done ? (delivery ? null : (
        <div className="va-ok">{via === 'WHATSAPP'
          ? 'Enviámos o link por WhatsApp (válido 1 hora).'
          : 'Enviámos um link para definir um novo PIN (válido 1 hora).'}</div>
      )) : (
        <>
          <label className="va-label" htmlFor="va-forgot-pin">E-mail ou telemóvel:</label>
          <input id="va-forgot-pin" className="va-input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail ou telemóvel" type="text" autoComplete="username"
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
          <ViaPicker via={via} setVia={setVia} chans={chans} />
          <KeyboardToggle />
          <button className="va-btn" onClick={() => void submit()} disabled={busy}>{busy ? 'A enviar…' : 'Recuperar PIN'}</button>
        </>
      )}
      {done ? <ResendCode label="Reenviar link" onResend={() => api.forgotPin(email.trim().toLowerCase(), undefined, via).then((r) => { if (r.delivery) setDelivery(r.delivery); }).catch(() => undefined)} /> : null}
      <p className="va-muted">{via === 'WHATSAPP' ? 'Receberá uma mensagem WhatsApp do LPS Vendas no telemóvel registado na sua conta.' : 'Receberá um e-mail do LPS Vendas com instruções para definir um novo PIN.'}</p>
    </>
  );
}

/** Define o novo PIN (6 dígitos) a partir do token do e-mail. */
function PinResetView({ token }: { token: string }) {
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const submit = async () => {
    setErr(null);
    if (!/^\d{6}$/.test(pin)) { setErr('O PIN tem de ter 6 dígitos.'); return; }
    if (pin !== confirm) { setErr('Os PIN não coincidem.'); return; }
    setBusy(true);
    try { await api.resetPin(token, pin); setOk(true); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível. Pede um novo link.'); }
    finally { setBusy(false); }
  };
  if (ok) {
    return (
      <div className="banner success">
        <div>PIN definido. Já podes <a style={{ color: 'var(--primary-text, var(--primary))', cursor: 'pointer', fontWeight: 700 }} onClick={() => location.assign(location.pathname)}>entrar na caixa</a>.</div>
      </div>
    );
  }
  return (
    <>
      {err ? <div className="auth-error">{err}</div> : null}
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Define o teu novo PIN da caixa (6 dígitos).</p>
      <label className="auth-label">Novo PIN</label>
      <PasswordField value={pin} onChange={setPin} digitsOnly inputMode="numeric" maxLength={6} placeholder="••••••" />
      <label className="auth-label">Confirmar PIN</label>
      <PasswordField value={confirm} onChange={setConfirm} digitsOnly inputMode="numeric" maxLength={6} placeholder="••••••" />
      <KeyboardToggle />
      <button className="auth-btn" onClick={() => void submit()} disabled={busy}>{busy ? 'A guardar…' : 'Definir PIN'}</button>
    </>
  );
}

/** Escolha do canal de recuperação (só ativa os que o Super Admin configurou). */
function ViaPicker({ via, setVia, chans }: { via: 'EMAIL' | 'WHATSAPP'; setVia: (v: 'EMAIL' | 'WHATSAPP') => void; chans: { email: boolean; whatsapp: boolean; sms?: boolean } | null }) {
  const opt = (v: 'EMAIL' | 'WHATSAPP', label: string, on: boolean) => (
    <label>
      <input type="radio" name="va-via" value={v} checked={via === v} disabled={!on} onChange={() => setVia(v)} />
      <span>{label}{!on ? <><br /><small>não configurado</small></> : null}</span>
    </label>
  );
  return (
    <fieldset className="va-via">
      <legend>Receber o link por:</legend>
      {opt('EMAIL', 'E-mail', chans?.email ?? true)}
      {opt('WHATSAPP', chans?.sms ? 'SMS e WhatsApp' : 'WhatsApp', chans?.whatsapp ?? true)}
    </fieldset>
  );
}
