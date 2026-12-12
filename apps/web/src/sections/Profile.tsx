import { FOCUS_PHONE_KEY } from '../components/PhoneNudge';
import { LangChoice, IconGlobe } from '../components/LangPicker';
import React, { useEffect, useRef, useState } from 'react';
import { readFileProgress } from '../components/feedback';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type { DocumentIdentity } from '../api/types';
import { IconCheck, IconImage } from '../components/Icons';
import { openCaixaTerminal } from '../config';
import { UiIcon } from '../components/UiIcon';
import { UserAvatar } from '../components/UserAvatar';
import { rememberPhoto } from '../photoCache';
import { OwnPasswordForm, TwoFactorCard } from '../components/TwoFactorCard';
import type { MyNotify } from '../api/client';
import { aoPhone, fmtPhone } from '../phone';
import { PassPanel } from '../pass/PassCardView';
import { confirmDialog } from '../components/feedback';

/** Nível de cada papel (0 = mais poder), igual ao backend. */
const ROLE_LEVEL: Record<string, number> = {
  SUPER_ADMIN: 0, COMPANY_ADMIN: 1, REGIONAL_MANAGER: 2, STORE_MANAGER: 3,
  SHIFT_SUPERVISOR: 4, CASHIER: 5, ATTENDANT: 6,
};

/** Configurações da conta do gestor: foto, nome, NIF da empresa, alterar
 *  palavra-passe e PIN. Página bonita e 100% responsiva. */
export function Profile() {
  const { user, companyCode } = useAuth();
  const uid = user?.sub || '';
  // «Abrir caixa»: disponível para gestor/gerente/admin/supervisor (não atendente/operador).
  const isTenant = user?.subjectType === 'TENANT';
  const canOpenCash = isTenant && (ROLE_LEVEL[user?.role ?? ''] ?? 9) <= ROLE_LEVEL.SHIFT_SUPERVISOR;
  const openCash = () => openCaixaTerminal({
    staff: user?.email || '',
    nome: user?.name,
    empresa: companyCode || undefined,
  });
  const [name, setName] = useState(user?.name || '');
  const [photo, setPhoto] = useState<string | null>(null);
  const [brand, setBrand] = useState<DocumentIdentity | null>(null);
  const [twoFaOn, setTwoFaOn] = useState(false);
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Só envia a foto quando o utilizador a mudou (uma foto que não carregou nunca apaga a guardada).
  const photoChanged = useRef(false);

  useEffect(() => {
    api.branding().then(setBrand).catch(() => undefined);
    api.preferences.myPhoto().then((r) => { if (r.photoUrl) setPhoto(r.photoUrl); }).catch(() => undefined);
    api.staff.listUsers().then((list) => {
      const me = list.find((u) => u.id === uid);
      if (me) { setName(me.name); setPhoto((p) => me.photo_url ?? p); }
    }).catch(() => undefined);
  }, [uid]);

  const flash = (m: string) => { setMsg(m); setErr(null); setTimeout(() => setMsg(null), 3000); };
  const fail = (e: unknown) => setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.');

  const onPhoto = (f?: File) => {
    if (!f) return;
    if (f.size > 1_800_000) { setErr('Imagem demasiado grande (máx. ~1,8 MB).'); return; }
    void readFileProgress(f).then((data) => { photoChanged.current = true; setPhoto(data); });
  };

  const saveProfile = async () => {
    setErr(null); setBusy(true);
    try {
      const r = await api.preferences.setProfile({ name: name.trim() || undefined, photoUrl: photoChanged.current ? photo : undefined });
      photoChanged.current = false;
      if (r.photoUrl) setPhoto(r.photoUrl);
      rememberPhoto(user?.email, r.photoUrl ?? photo);
      window.dispatchEvent(new CustomEvent('lps:photo', { detail: r.photoUrl ?? photo }));
      flash('Perfil guardado.');
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const changePin = async () => {
    setErr(null);
    if (!/^\d{6}$/.test(pin)) { setErr('O PIN deve ter 6 dígitos.'); return; }
    setBusy(true);
    try { await api.staff.setPin(uid, pin); setPin(''); flash('PIN alterado.'); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <div>
      <div className="content-head"><h2>Configurações da conta</h2></div>
      <div className="acc-hero">
        <UserAvatar photo={photo} name={name || user?.name || user?.email || 'Utilizador'} email={user?.email} size={72} />
        <div className="acc-hero-tx">
          <strong>{name || user?.name || 'Utilizador'}</strong>
          <span>{user?.email}</span>
          <div className="acc-chips">
            <i>{(user?.role ?? '').replace(/_/g, ' ').toLowerCase()}</i>
            {companyCode ? <i>Empresa {companyCode}</i> : null}
          </div>
        </div>
      </div>
      {msg ? <div className="banner success">{msg}</div> : null}
      {err ? <div className="banner danger">{err}</div> : null}

      {canOpenCash ? (
        <div className="card" style={{ marginBottom: 16, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ width: 52, height: 52, borderRadius: 14, flex: 'none', display: 'grid', placeItems: 'center', fontSize: 26, background: 'linear-gradient(135deg, var(--primary), #7c4dff)', boxShadow: '0 6px 20px rgba(79,124,255,.35)', color: '#fff' }}><UiIcon e="cart" size={26} /></div>
          <div style={{ flex: 1, minWidth: 200 }}>
            <h3 style={{ margin: '0 0 2px' }}>Abrir caixa</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Entra no terminal de venda com o teu próprio perfil — só te pede o PIN, sem login tradicional.
              {' '}Define primeiro o teu PIN da caixa em <strong>Segurança</strong>.
            </p>
          </div>
          <button className="btn lg" onClick={openCash} style={{ flex: 'none' }}>Abrir caixa</button>
        </div>
      ) : null}

      <div className="card acc-lang" style={{ marginBottom: 16 }}>
        <h3 className="acc-h"><IconGlobe size={18} /> Idioma</h3>
        <LangChoice />
      </div>

      <div className="cols-2">
        {/* Perfil: foto + nome + email + NIF */}
        <div className="card">
          <h3 className="acc-h"><UiIcon e="👤" size={18} /> Perfil</h3>
          <div className="row" style={{ gap: 16, alignItems: 'center', marginBottom: 14 }}>
            <div style={{ width: 84, height: 84, borderRadius: 18, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--surface-2)', display: 'grid', placeItems: 'center', flex: 'none' }}>
              {photo ? <img src={photo} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <IconImage size={30} />}
            </div>
            <label className="btn ghost sm" style={{ cursor: 'pointer' }}>
              <IconImage size={15} /> {photo ? 'Trocar foto' : 'Adicionar foto'}
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onPhoto(e.target.files?.[0])} />
            </label>
          </div>
          <div className="field"><label>Nome</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="O seu nome" /></div>
          <div className="field"><label>Email (login)</label>
            <input value={user?.email || ''} disabled /></div>
          <div className="field"><label>NIF da empresa</label>
            <input value={brand?.nif || ''} disabled placeholder="—" />
            <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>O NIF define-se no registo da empresa. Para alterar, contacte o suporte.</p></div>
          <button className="btn lg block" onClick={saveProfile} disabled={busy}><IconCheck size={17} /> Guardar perfil</button>
        </div>

        {/* Segurança: password + PIN */}
        <div className="card">
          <h3 className="acc-h"><UiIcon e="🛡️" size={18} /> Segurança</h3>
          <OwnPasswordForm twoFa={twoFaOn} onDone={flash} />

          {isTenant ? (
            <>
              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '18px 0' }} />
              <div className="field"><label>PIN da caixa (6 dígitos)</label>
                <input inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="ex.: 123456" /></div>
              <button className="btn block" onClick={changePin} disabled={busy}>Alterar PIN</button>
            </>
          ) : null}
        </div>
      </div>

      {isTenant ? <NotifyCard /> : null}

      <div className="card" id="o-meu-pass" style={{ marginTop: 16, scrollMarginTop: 80 }}>
        <h3 className="acc-h"><UiIcon e="🪪" size={18} /> O meu pass</h3>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Cartão com QR code e código de barras para entrar no sistema e desbloquear o ecrã sem escrever a senha.</p>
        <PassPanel load={() => api.passes.me()} regenerate={() => api.passes.regenerateMe()}
          confirm={(m) => confirmDialog({ title: 'Gerar novo pass', message: m, confirmLabel: 'Gerar novo', danger: true })} />
      </div>

      <div style={{ marginTop: 16 }}>
        <TwoFactorCard email={user?.email} onStatus={(s) => setTwoFaOn(s.enabled)} />
      </div>
    </div>
  );
}

/** Telemóvel (obrigatório) e avisos: TODAS as notificações chegam ao email e ao WhatsApp do utilizador. */
function NotifyCard() {
  const [n, setN] = useState<MyNotify | null>(null);
  const [phone, setPhone] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let live = true;
    api.preferences.notify().then((r) => { if (live) { setN(r); setPhone(fmtPhone(r.phone)); } }).catch(() => {});
    return () => { live = false; };
  }, []);
  // Vindo do aviso «Adicione o seu telemóvel»: leva o utilizador a este cartão e põe o cursor no campo.
  useEffect(() => {
    if (!n?.supported) return;
    const go = () => {
      let want = false;
      try { want = sessionStorage.getItem(FOCUS_PHONE_KEY) === '1'; sessionStorage.removeItem(FOCUS_PHONE_KEY); } catch { /* */ }
      if (!want) return;
      box.current?.scrollIntoView({ block: 'center' });
      box.current?.querySelector('input')?.focus();
    };
    go();
    window.addEventListener('lps:focus-phone', go);
    return () => window.removeEventListener('lps:focus-phone', go);
  }, [n?.supported]);
  if (!n?.supported) return null;
  const missing = !aoPhone(n.phone ?? '');
  // Só o 1.º número dispensa confirmação; um antigo (mesmo inválido) pede a senha/PIN para mudar.
  const firstPhone = !/\d/.test(n.phone ?? '');
  const phoneChanged = (aoPhone(phone) ?? phone.trim()) !== (aoPhone(n.phone ?? '') ?? (n.phone ?? ''));
  const save = async () => {
    setErr(null); setMsg(null);
    if (!aoPhone(phone)) { setErr('Escreva um telemóvel de 9 dígitos (ex.: 923 456 789).'); return; }
    // Só se pede confirmação para MUDAR um número já guardado (o 1.º basta a sessão).
    if (!firstPhone && !pw) { setErr('Confirme com a sua senha atual ou o PIN da caixa.'); return; }
    setBusy(true);
    try {
      const r = await api.preferences.setNotify({ phone: aoPhone(phone) ?? '', password: pw || undefined });
      setN(r); setPhone(fmtPhone(r.phone)); setPw(''); setMsg('Telemóvel guardado.');
      window.dispatchEvent(new Event('lps:phone-saved'));
    }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); }
    finally { setBusy(false); }
  };
  return (
    <div ref={box} id="telemovel" className={`card notify-card${missing ? ' is-missing' : ''}`} style={{ marginTop: 16 }}>
      <h3 className="acc-h"><UiIcon e="🔔" size={18} /> Telemóvel e avisos</h3>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Todas as notificações do sistema chegam ao seu <b>email</b> e ao seu <b>WhatsApp</b>, mesmo quando não está no painel. O telemóvel serve também para entrar e para recuperar a senha ou o PIN.</p>
      {missing ? <div className="banner warn" style={{ marginBottom: 12 }}>Falta o seu número de telemóvel — é obrigatório.</div> : null}
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}
      {msg ? <div className="banner success" style={{ marginBottom: 12 }}>{msg}</div> : null}
      <div className="field"><label htmlFor="my-phone">Telemóvel / WhatsApp (9 dígitos)</label>
        <input id="my-phone" value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel-national" placeholder="923 456 789" required /></div>
      {phoneChanged ? (
        <div className="field"><label htmlFor="my-phone-pw">Senha atual ou PIN da caixa (para confirmar){firstPhone ? ' — se entra só com Google/Facebook, deixe vazio' : ''}</label>
          <input id="my-phone-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} /></div>
      ) : null}
      {phoneChanged ? <button className="btn" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : 'Guardar telemóvel'}</button> : null}
      <div className="notify-chans">
        <span className={`chip ${n.channels.email ? 'ok' : ''}`}>Email {n.channels.email ? 'ativo' : '— a configurar pelo administrador'}</span>
        <span className={`chip ${n.channels.whatsapp ? 'ok' : ''}`}>WhatsApp {n.channels.whatsapp ? 'ativo' : '— a configurar pelo administrador'}</span>
      </div>
    </div>
  );
}
