import { KeyboardToggle } from '../keyboard/AutoKeyboard';
import { aoPhone } from '../phone';
import { ResetDeliveryNote, type ResetDelivery } from '../components/ResetDeliveryNote';
import { TwoFaCodeInput, twoFaLen } from '../components/TwoFaCodeInput';
import { ResendCode } from '../components/ResendCode';
import { isRememberSession, setRememberSession } from '../auth/sessionStore';
import React, { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import { LOGO_WIDE } from '../brand';
import { useAuth } from '../auth/AuthContext';
import { PasswordField } from '../components/PasswordField';
import { openCaixaTerminal } from '../config';
import { LangPicker } from '../components/LangPicker';
import { PassButton, PassScanDialog } from '../pass/PassScanDialog';
import { usePassWedge } from '../pass/usePassWedge';
import {
  appKind, btnStyle, FacebookSquare, facebookToken, GoogleGlyph, googleToken, lookVars, useAuthPublic, usePreloadSocial, useFitHeight,
} from './vendusAuth';
import { BotaoInstalar } from '../instalar/Instalar';

/** Lista de empresas devolvida quando o e-mail existe em várias. */
interface CompanyChoice { code: string; name: string }
function choicesFrom(e: unknown): CompanyChoice[] | null {
  if (e instanceof ApiError && e.data && typeof e.data === 'object') {
    const d = e.data as { error?: string; companies?: CompanyChoice[] };
    if (d.error === 'ChooseCompany' && Array.isArray(d.companies) && d.companies.length) return d.companies;
  }
  return null;
}

/**
 * Login ÚNICO no estilo Vendus (fundo claro, cartão branco, botão em pílula,
 * "Ou", Google e Facebook): gestor de empresa E super admin entram no mesmo
 * formulário — o sistema descobre sozinho quem é. Cores, textos e botões
 * sociais vêm do Super Admin (Login & Registo).
 */
export function Login({ onBack, onRegister }: { onBack?: () => void; onRegister?: () => void }) {
  const { loginTenant, loginPlatform, loginGoogle, loginFacebook, loginPass } = useAuth();
  const pub = useAuthPublic();
  const fitRef = useFitHeight<HTMLDivElement>();
  const look = pub?.look;
  usePreloadSocial(pub?.facebookAppId ?? null);
  const resetToken = useMemo(() => {
    const p = new URLSearchParams(location.search);
    return p.get('k') !== 'pin' ? p.get('reset') : null;
  }, []);
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('ndx:remember_email') ?? ''; } catch { return ''; } });
  const [emailRO, setEmailRO] = useState(true); // anti-autofill (editável após focar)
  // "Lembrar-me": guarda o e-mail e mantém a sessão ao fechar e reabrir.
  const [remember, setRemember] = useState(() => { try { return !!localStorage.getItem('ndx:remember_email') || isRememberSession(); } catch { return false; } });
  const [password, setPassword] = useState('');
  const [twoFa, setTwoFa] = useState('');
  const [show2fa, setShow2fa] = useState(false);
  /** Código pedido pelo servidor (2FA por e-mail/WhatsApp): canal e destino mascarado. */
  const [sentTo, setSentTo] = useState<{ channel: string; to: string; emailTo?: string; waTo?: string } | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [, tickResend] = useState(0);
  useEffect(() => { if (!sentTo) return; const t = window.setInterval(() => tickResend((n) => n + 1), 1000); return () => window.clearInterval(t); }, [sentTo]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<CompanyChoice[] | null>(null);
  const [pending, setPending] = useState<{ kind: 'password' | 'google' | 'facebook'; token?: string } | null>(null);

  const social = async (kind: 'google' | 'facebook', token: string, companyCode?: string) => {
    setError(null); setLoading(true);
    setRememberSession(remember);
    try {
      if (kind === 'google') await loginGoogle(token, companyCode);
      else await loginFacebook(token, companyCode);
    } catch (e) {
      const c = choicesFrom(e);
      if (c) { setChoices(c); setPending({ kind, token }); return; }
      setError(e instanceof ApiError ? e.message : `Não foi possível entrar com ${kind === 'google' ? 'Google' : 'Facebook'}.`);
    } finally { setLoading(false); }
  };

  const startSocial = async (kind: 'google' | 'facebook') => {
    setError(null);
    try {
      const t = kind === 'google' ? await googleToken() : await facebookToken(pub?.facebookAppId ?? null);
      if (t) await social(kind, t);
      else setError(`Entrada com ${kind === 'google' ? 'Google' : 'Facebook'} cancelada.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível entrar.');
    }
  };

  /** Entra discernindo o perfil: 1) tenta como empresa (gestor) pelo e-mail;
   *  2) se não houver empresa, tenta como super admin (plataforma). */
  const submit = async (companyCode?: string, resend = false) => {
    setError(null); setChoices(null);
    const mail = email.trim().toLowerCase();
    if (!mail || !password) { setError('Indica o e-mail (ou telemóvel) e a password.'); return; }
    // Entrar com o TELEMÓVEL (9 dígitos) também é possível.
    const byPhone = !mail.includes('@') && !!aoPhone(mail);
    if (!byPhone && !/^\S+@\S+\.\S+$/.test(mail)) { setError('Escreva um e-mail válido ou o telemóvel (9 dígitos).'); return; }
    try { if (remember) localStorage.setItem('ndx:remember_email', mail); else localStorage.removeItem('ndx:remember_email'); } catch { /* storage indisponível */ }
    setRememberSession(remember);
    setLoading(true);
    const twoFaToken = resend ? undefined : (twoFa.trim() || undefined);
    // O servidor pediu o código da verificação em 2 passos (enviado por e-mail ou WhatsApp).
    const askCode = (e: unknown) => {
      const d = e instanceof ApiError ? (e.data as { error?: string; channel?: string; to?: string; emailTo?: string; waTo?: string } | undefined) : undefined;
      if (d?.error !== 'TwoFaRequired') return false;
      setSentTo({ channel: d.channel ?? 'EMAIL', to: d.to ?? '', emailTo: d.emailTo, waTo: d.waTo }); setShow2fa(true); setTwoFa(''); setResendAt(Date.now() + 30_000);
      return true;
    };
    try {
      await loginTenant({ companyCode, email: mail, password, twoFaToken, twoFaResend: resend || undefined });
    } catch (e) {
      const c = choicesFrom(e);
      if (c) { setChoices(c); setPending({ kind: 'password' }); setLoading(false); return; }
      if (askCode(e)) return;
      if (e instanceof ApiError && e.status === 401 && (e.data as { error?: string } | undefined)?.error === 'TwoFaInvalid') { setError(e.message); return; }
      // A conta da plataforma (Super Admin) só entra com o e-mail.
      if (byPhone) { setError(e instanceof ApiError ? e.message : 'Telemóvel ou password incorretos.'); return; }
      try {
        await loginPlatform({ email: mail, password, twoFaToken, twoFaResend: resend || undefined });
      } catch (pe) {
        if (askCode(pe)) return;
        if (pe instanceof ApiError && (pe.data as { error?: string } | undefined)?.error === 'TwoFaInvalid') { setError(pe.message); return; }
        setError(e instanceof ApiError ? e.message : 'E-mail ou password incorretos.');
      }
    } finally { setLoading(false); }
  };

  // ── Entrar com o pass (QR / código de barras) ──
  const [passOpen, setPassOpen] = useState(false);
  const [passCode, setPassCode] = useState<string | null>(null);
  const passLogin = async (code: string, resend = false): Promise<string | void> => {
    setError(null);
    try {
      await loginPass(code, resend ? undefined : (passCode === code ? twoFa.trim() || undefined : undefined), resend || undefined);
    } catch (e) {
      const d = e instanceof ApiError ? (e.data as { error?: string; channel?: string; to?: string; emailTo?: string; waTo?: string } | undefined) : undefined;
      if (d?.error === 'TwoFaRequired') {
        // A conta tem verificação em 2 passos: fecha o leitor e pede o código aqui.
        setPassCode(code); setSentTo(d.channel ? { channel: d.channel, to: d.to ?? '', emailTo: d.emailTo, waTo: d.waTo } : null); setShow2fa(true); setTwoFa(''); setResendAt(Date.now() + 30_000);
        setPassOpen(false);
        return;
      }
      return e instanceof ApiError ? e.message : 'Não foi possível entrar com o pass.';
    }
  };

  // Passar o pass no leitor USB entra logo, sem abrir a janela e esteja o cursor onde estiver.
  usePassWedge(!passOpen && !loading && !resetToken && !forgot, (code) => {
    setPassCode(null); setShow2fa(false); setLoading(true);
    void passLogin(code).then((m) => { if (m) setError(m); }).finally(() => setLoading(false));
  });

  const pickCompany = async (code: string) => {
    setChoices(null);
    if (pending && pending.kind !== 'password' && pending.token) await social(pending.kind, pending.token, code);
    else await submit(code);
    setPending(null);
  };

  // App instalada: a Caixa é outra app, não há "voltar ao site" e "criar conta"
  // abre o site no NAVEGADOR do sistema. O Facebook só existe no site.
  const k = appKind();
  const openSignupInBrowser = () => window.open('https://lpsvendas.com.de/', '_blank');
  const g = look?.google; const f = look?.facebook;
  const showGoogle = g?.enabled !== false;
  // Sem App ID publicado (Facebook Login por configurar) o botão não aparece.
  const showFacebook = f?.enabled !== false && !k.native && !!pub?.facebookAppId;

  return (
    <div className="va" style={lookVars(look)}>
      <div className="va-login">
        <div className="va-col" ref={fitRef}>
          <a onClick={onBack && !k.native ? onBack : undefined} aria-label="LPS Vendas">
            <img className="va-logo" src={LOGO_WIDE} alt="LPS Vendas" />
          </a>
          <div className="va-card">
            {resetToken ? (
              <>
                <h1 className="va-h1">Nova Password</h1>
                <ResetView token={resetToken} kind="pw" />
              </>
            ) : forgot ? (
              <ForgotView initialEmail={email} />
            ) : (
              <>
                <div className="va-card-gap" />
                {error ? <div className="va-error" role="alert">{error}</div> : null}
                {choices ? (
                  <div className="va-choices">
                    <p>Este e-mail existe em várias empresas — escolhe:</p>
                    {choices.map((c) => (
                      <button key={c.code} className="va-choice" onClick={() => void pickCompany(c.code)} disabled={loading}>{c.name}</button>
                    ))}
                  </div>
                ) : (
                  <>
                    <label className="va-label" htmlFor="ndx_field_acct">E-mail ou telemóvel:</label>
                    <input className="va-input" value={email} onChange={(e) => setEmail(e.target.value)}
                      placeholder="E-mail ou telemóvel (9 dígitos)" inputMode="email" type="text"
                      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                      name="ndx_field_acct" id="ndx_field_acct"
                      data-lpignore="true" data-1p-ignore data-form-type="other" data-bwignore="true"
                      readOnly={emailRO} onFocus={() => setEmailRO(false)} onPointerDown={() => setEmailRO(false)}
                      onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />

                    <div className="va-row va-mt">
                      <label className="va-label" htmlFor="ndx_field_secret">Password:</label>
                      <a className="va-label va-link-sm" onClick={() => setForgot(true)}>Recuperar Password</a>
                    </div>
                    <PasswordField id="ndx_field_secret" value={password} onChange={setPassword} placeholder="Password"
                      autoComplete="off" onEnter={() => void submit()} inputClass="va-input" wrapClass="va-pass" />

                    {show2fa ? (
                      <div className="va-2fa">
                        {sentTo ? (
                          <div className="va-2fa-h">
                            <span aria-hidden>{sentTo.channel === 'WHATSAPP' ? <WaGlyph /> : <MailGlyph />}</span>
                            <span><b>Verificação em 2 passos</b><small>{sentTo.channel === 'BOTH' ? 'Enviámos 2 códigos diferentes: um por e-mail e outro por WhatsApp. Introduza os dois.' : `Código enviado ${sentTo.channel === 'WHATSAPP' ? 'por WhatsApp' : 'por e-mail'} para ${sentTo.to}`}</small></span>
                          </div>
                        ) : <label className="va-label">Código 2FA:</label>}
                        <TwoFaCodeInput channel={sentTo?.channel ?? 'EMAIL'} emailTo={sentTo?.emailTo} waTo={sentTo?.waTo} value={twoFa} onChange={setTwoFa}
                          inputClass="va-input" autoFocus={!!sentTo} onEnter={() => void (passCode ? passLogin(passCode).then((m) => { if (m) setError(m); }) : submit())} />
                        {sentTo ? (
                          <button type="button" className="va-2fa-resend" disabled={loading || Date.now() < resendAt} onClick={() => void submit(undefined, true)}>
                            {Date.now() < resendAt ? `Reenviar código (${Math.ceil((resendAt - Date.now()) / 1000)} s)` : 'Reenviar código'}
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    <label className="va-remember"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Lembrar-me</label>
                    <KeyboardToggle />

                    <button className="va-btn" onClick={() => void (passCode && show2fa ? passLogin(passCode).then((m) => { if (m) setError(m); }) : submit())} disabled={loading}>
                      {loading ? 'A entrar…' : 'Iniciar Sessão'}
                    </button>
                    <PassButton onClick={() => { setPassCode(null); setShow2fa(false); setPassOpen(true); }} disabled={loading} />
                    <PassScanDialog open={passOpen} onClose={() => setPassOpen(false)} onCode={(c) => passLogin(c)} />
                    {k.native ? (
                      <p className="va-center">Não tem uma conta? <a onClick={openSignupInBrowser}>Criar Conta</a></p>
                    ) : onRegister ? (
                      <p className="va-center">Não tem uma conta? <a onClick={onRegister}>Criar Conta</a></p>
                    ) : null}
                  </>
                )}
              </>
            )}
          </div>

          {!resetToken && !forgot && (showGoogle || showFacebook) ? (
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

          {!resetToken && !forgot ? <BotaoInstalar /> : null}
          {forgot || resetToken ? (
            <p className="va-back">Fazer <a onClick={() => { setForgot(false); if (resetToken) location.assign(location.pathname); }}>Login</a>{onRegister && !k.native ? <> ou <a onClick={onRegister}>Criar Conta</a></> : null}</p>
          ) : onBack && !k.native ? (
            <p className="va-back"><a onClick={onBack}>&lt; Voltar ao Site</a></p>
          ) : null}
          <div className="va-foot-tools">
            {!k.native ? <a onClick={() => openCaixaTerminal()}>Entrar na Caixa</a> : null}
            <LangPicker variant="topbar" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** "Recuperar Password" (igual à página do Vendus): pede o e-mail e envia o link. */
function ForgotView({ initialEmail }: { initialEmail: string }) {
  const [email, setEmail] = useState(initialEmail);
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
      const r = await api.forgotPassword(email.trim().toLowerCase(), undefined, via);
      if (!(r.channelConfigured ?? r.emailConfigured)) setWarn(via === 'WHATSAPP' ? 'O WhatsApp ainda não está configurado. Escolhe o e-mail ou pede ao administrador.' : 'O envio de e-mail ainda não está configurado. Escolhe o WhatsApp ou pede ao administrador.');
      else if (r.delivery) { setDelivery(r.delivery); setDone(r.delivery.status !== 'FAILED'); }
      else setDone(true);
    } catch (e) { setDelivery({ status: 'FAILED', error: (e as Error).message || 'Sem ligação ao servidor.' }); }
    finally { setBusy(false); }
  };
  return (
    <>
      <h1 className="va-h1">Recuperar Password</h1>
      {warn ? <div className="va-error">{warn}</div> : null}
      {delivery ? <ResetDeliveryNote delivery={delivery} email={email.trim().toLowerCase()} poll={api.forgotStatus} /> : null}
      {done ? (delivery ? null : (
        <div className="va-ok">{via === 'WHATSAPP'
          ? 'Enviámos o link por WhatsApp (válido 1 hora).'
          : 'Enviámos um link para definir uma nova Password (válido 1 hora). Veja também a pasta Spam/Promoções.'}</div>
      )) : (
        <>
          <label className="va-label" htmlFor="va-forgot">E-mail ou telemóvel:</label>
          <input id="va-forgot" className="va-input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail ou telemóvel" type="text" autoComplete="username"
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
          <ViaPicker via={via} setVia={setVia} chans={chans} />
          <KeyboardToggle />
          <button className="va-btn" onClick={() => void submit()} disabled={busy}>{busy ? 'A enviar…' : 'Recuperar Password'}</button>
        </>
      )}
      {done ? <ResendCode label="Reenviar link" onResend={() => api.forgotPassword(email.trim().toLowerCase(), undefined, via).then((r) => { if (r.delivery) setDelivery(r.delivery); }).catch(() => undefined)} /> : null}
      <p className="va-muted">{via === 'WHATSAPP' ? 'Receberá uma mensagem WhatsApp do LPS Vendas no telemóvel registado na sua conta.' : 'Receberá um e-mail do LPS Vendas com instruções para definir uma nova Password.'}</p>
    </>
  );
}

/** Define a nova senha (ou PIN) a partir do token do e-mail. */
export function ResetView({ token, kind }: { token: string; kind: 'pw' | 'pin' }) {
  const [secret, setSecret] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<{ channel: string; to: string; emailTo?: string; waTo?: string } | null>(null);
  const isPin = kind === 'pin';
  const submit = async (resend = false) => {
    setErr(null);
    if (isPin ? !/^\d{6}$/.test(secret) : secret.length < 6) { setErr(isPin ? 'O PIN tem de ter 6 dígitos.' : 'A senha tem de ter pelo menos 6 caracteres.'); return; }
    if (secret !== confirm) { setErr('Os campos não coincidem.'); return; }
    setBusy(true);
    try { await api.resetPassword(token, secret, resend ? undefined : (code || undefined), resend || undefined); setOk(true); }
    catch (e) {
      const d = e instanceof ApiError ? (e.data as { error?: string; channel?: string; to?: string; emailTo?: string; waTo?: string } | undefined) : undefined;
      if (d?.error === 'TwoFaRequired') { setSentTo({ channel: d.channel ?? 'EMAIL', to: d.to ?? '', emailTo: d.emailTo, waTo: d.waTo }); setCode(''); }
      else setErr(e instanceof ApiError ? e.message : 'Não foi possível repor. Pede um novo link.');
    }
    finally { setBusy(false); }
  };
  if (ok) {
    return (
      <div className="banner success">
        <div>{isPin ? 'PIN' : 'Senha'} definido(a). Já podes <a style={{ color: 'var(--primary-text, var(--primary))', cursor: 'pointer', fontWeight: 700 }} onClick={() => location.assign(location.pathname)}>entrar</a>.</div>
      </div>
    );
  }
  return (
    <>
      {err ? <div className="auth-error">{err}</div> : null}
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Define a tua nova {isPin ? 'PIN da caixa (6 dígitos)' : 'palavra-passe'}.</p>
      <label className="auth-label">{isPin ? 'Novo PIN' : 'Nova senha'}</label>
      <PasswordField value={secret} onChange={setSecret} placeholder={isPin ? '000000' : '••••••••'}
        digitsOnly={isPin} inputMode={isPin ? 'numeric' : undefined} maxLength={isPin ? 6 : undefined} />
      <label className="auth-label">Confirmar</label>
      <PasswordField value={confirm} onChange={setConfirm} placeholder={isPin ? '000000' : '••••••••'}
        digitsOnly={isPin} inputMode={isPin ? 'numeric' : undefined} maxLength={isPin ? 6 : undefined} />
      <KeyboardToggle />
      {sentTo ? (
        <div className="auth-2fa sent">
          <div className="auth-2fa-h">
            <span className="auth-2fa-ic" aria-hidden>{sentTo.channel === 'WHATSAPP' ? <WaGlyph /> : <MailGlyph />}</span>
            <span><b>Verificação em 2 passos</b><small>{sentTo.channel === 'BOTH' ? 'Enviámos 2 códigos diferentes: um por e-mail e outro por WhatsApp. Introduza os dois.' : `Código enviado ${sentTo.channel === 'WHATSAPP' ? 'por WhatsApp' : 'por e-mail'} para ${sentTo.to}`}</small></span>
          </div>
          <TwoFaCodeInput channel={sentTo.channel} emailTo={sentTo.emailTo} waTo={sentTo.waTo} value={code} onChange={setCode} inputClass="auth-input auth-code" autoFocus onEnter={() => void submit()} />
          <button type="button" className="auth-2fa-resend" disabled={busy} onClick={() => void submit(true)}>Reenviar código</button>
        </div>
      ) : null}
      <button className="auth-btn" onClick={() => void submit()} disabled={busy || (!!sentTo && code.length !== twoFaLen(sentTo.channel))}>{busy ? 'A guardar…' : `Definir ${isPin ? 'PIN' : 'senha'}`}</button>
    </>
  );
}

/** Ícones do passo do código (traço simples). */
function MailGlyph() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>;
}
function WaGlyph() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20l1.2-4.2A8.5 8.5 0 1 1 20 11.5Z" /><path d="M9 9.5c.3 1.8 1.7 3.6 3.6 4.4l1.2-1.1 1.7.8-.3 1.4c-3.4.3-6.8-3-6.6-6.4l1.4-.3.8 1.6Z" /></svg>;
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
