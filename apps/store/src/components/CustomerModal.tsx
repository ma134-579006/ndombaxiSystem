import React, { useEffect, useRef, useState } from 'react';
import { UserAvatar } from './UserAvatar';
import { InvoiceButton } from './InvoiceButton';
import { api, ApiError } from '../api/client';
import { GOOGLE_CLIENT_ID } from '../config';
import { setSession, clearSession, shownEmail } from '../store/customer';
import type { CustomerProfile, CustomerSession, MyClinical, MyPrescriptionDetail, MyOrderRow } from '../api/types';
import { formatKz } from '../format';
import { IconClose, IconPin, IconStore } from './Icons';
import { TermsCheck, TermsDialog, useTerms } from '../kwanza/Terms';
import { getHighAccuracyPosition, GeoError } from '../store/geo';

const GIS_SRC = 'https://accounts.google.com/gsi/client';

function loadGis(): Promise<void> {
  return new Promise((resolve, reject) => {
    const w = window as unknown as { google?: { accounts?: { id?: unknown } } };
    if (w.google?.accounts?.id) return resolve();
    const existing = document.querySelector(`script[src="${GIS_SRC}"]`) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('gis')));
      return;
    }
    const s = document.createElement('script');
    s.src = GIS_SRC; s.async = true; s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('gis'));
    document.head.appendChild(s);
  });
}

const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pendente', PAID: 'Pago', SHIPPED: 'Enviado', DELIVERED: 'Entregue', CANCELLED: 'Cancelado',
};

export function CustomerModal({
  code, session, onClose, onOpenOrder, businessType,
}: {
  code: string;
  session: CustomerSession | null;
  onClose(): void;
  onOpenOrder(orderId: string): void;
  businessType?: string;
}) {
  const clinic = businessType === 'CLINIC';
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="mh">
          <h3>{session ? (clinic ? 'A minha área' : 'A minha conta') : 'A sua conta'}</h3>
          <span className="spacer" />
          <button className="icon-x" onClick={onClose}><IconClose size={22} /></button>
        </div>
        <div className="mb">
          {session
            ? <Account code={code} session={session} onClose={onClose} onOpenOrder={onOpenOrder} clinic={clinic} />
            : <Login code={code} onClose={onClose} />}
        </div>
      </div>
    </div>
  );
}

function Login({ code, onClose }: { code: string; onClose(): void }) {
  // CRIAR CONTA (por omissão): sem código e sem formulário obrigatório — só o
  // GPS tem de ficar ativo (é por ele que a loja entrega). ENTRAR numa conta que
  // já existe (outro telemóvel) continua a pedir o código ou o Google: entregar
  // uma conta só por alguém saber o email expunha moradas e encomendas.
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [more, setMore] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const gbtn = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_ID.includes('.apps.googleusercontent.com')) return;
    let alive = true;
    loadGis().then(() => {
      if (!alive) return;
      const g = (window as unknown as { google?: any }).google;
      if (!g?.accounts?.id) return;
      g.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async (resp: { credential?: string }) => {
          if (!resp.credential) return;
          setBusy(true); setErr(null);
          try {
            setSession(code, await api.authGoogle(code, resp.credential));
            onClose();
          } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha no login com Google.'); }
          finally { setBusy(false); }
        },
      });
      if (gbtn.current) {
        g.accounts.id.renderButton(gbtn.current, { theme: 'outline', size: 'large', width: 300, text: 'continue_with' });
      }
    }).catch(() => { /* GIS indisponível — fica só o email */ });
    return () => { alive = false; };
  }, [code, onClose, mode]);

  const terms = useTerms();
  const signup = async () => {
    setErr(null);
    if (!terms.ok) return;
    if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) { setErr('O email não parece válido (ou deixe-o em branco).'); return; }
    setBusy(true);
    try {
      // ÚNICO passo obrigatório: autorizar a localização (entrega).
      setStep('A ativar o GPS…');
      try {
        await getHighAccuracyPosition();
      } catch (e) {
        const kind = e instanceof GeoError ? e.kind : 'unavailable';
        setErr(kind === 'denied'
          ? 'Para criar a conta é obrigatório ativar o GPS. Ligue a localização do telemóvel e toque em «Permitir».'
          : kind === 'unsupported'
            ? 'Este aparelho não tem GPS disponível. Use um telemóvel com localização para criar a conta.'
            : 'Não conseguimos obter a sua localização. Ligue o GPS (localização) do telemóvel e tente de novo.');
        return;
      }
      setStep('A criar a conta…');
      setSession(code, await api.authQuick(code, {
        name: name.trim() || undefined, phone: phone.trim() || undefined, email: email.trim() || undefined,
      }));
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível criar a conta.');
    } finally { setBusy(false); setStep(null); }
  };

  const [remember, setRemember] = useState(true);
  useEffect(() => { try { const m = localStorage.getItem('ndx:store_remember_email'); if (m && !email) setEmail(m); } catch { /* */ } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const login = async () => {
    setErr(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setErr('Indique o email da sua conta.'); return; }
    setBusy(true);
    try {
      if (!codeSent) {
        await api.authEmailCode(code, email.trim(), true);
        setCodeSent(true);
        return;
      }
      if (!/^\d{6}$/.test(otp.trim())) { setErr('Indique o código de 6 dígitos que recebeu por email.'); return; }
      try { if (remember) localStorage.setItem('ndx:store_remember_email', email.trim()); else localStorage.removeItem('ndx:store_remember_email'); } catch { /* */ }
      setSession(code, await api.authEmail(code, email.trim(), undefined, true, otp.trim()), remember);
      onClose();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível entrar.'); }
    finally { setBusy(false); }
  };

  const switchTo = (m: 'signup' | 'login') => { setMode(m); setErr(null); setCodeSent(false); setOtp(''); };
  const googleOn = GOOGLE_CLIENT_ID.includes('.apps.googleusercontent.com');

  return (
    <>
      <div className="seg-tabs" role="tablist">
        <button role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'on' : ''} onClick={() => switchTo('signup')}>Criar conta</button>
        <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => switchTo('login')}>Já tenho conta</button>
      </div>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}

      {mode === 'signup' ? (
        <>
          <div className="gps-hero">
            <span className="gps-ic" aria-hidden><IconPin size={22} /></span>
            <div>
              <strong>Só precisa de ativar o GPS</strong>
              <span>É por ele que a loja lhe entrega a encomenda. Não pedimos código nem formulários.</span>
            </div>
          </div>
          {more ? (
            <>
              <div className="field"><label>Nome (opcional)</label>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Como o devemos tratar" autoComplete="name" /></div>
              <div className="field"><label>Telefone (opcional)</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="9XX XXX XXX" inputMode="tel" autoComplete="tel" /></div>
              <div className="field"><label>Email (opcional — para entrar noutro telemóvel)</label>
                <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="o-seu-email@exemplo.com" inputMode="email" autoComplete="email" /></div>
            </>
          ) : (
            <button type="button" className="link-btn" onClick={() => setMore(true)}>+ Acrescentar nome ou telefone (opcional)</button>
          )}
          <TermsCheck id="cm-terms" terms={terms} label="termo de utilização e tratamento de dados" />
          <button className="btn lg block" onClick={() => void signup()} disabled={busy || !terms.ok}>
            <IconPin size={18} /> {busy ? (step ?? 'Um momento…') : 'Ativar GPS e criar conta'}
          </button>
          {googleOn ? (
            <>
              <div className="or-sep"><span>ou</span></div>
              <div ref={gbtn} className={terms.ok ? undefined : 'kv-terms-off'} aria-disabled={!terms.ok} style={{ display: 'flex', justifyContent: 'center', minHeight: 44 }} />
            </>
          ) : null}
        </>
      ) : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Já criou conta <strong>neste telemóvel</strong>? Continua aberta — não precisa de entrar. Noutro aparelho, entre com o email da conta.
          </p>
          {googleOn ? (
            <>
              <div ref={gbtn} style={{ display: 'flex', justifyContent: 'center', minHeight: 44, marginBottom: 4 }} />
              <div className="or-sep"><span>ou com email</span></div>
            </>
          ) : null}
          <div className="field"><label>Email</label>
            <input value={email} onChange={(e) => { setEmail(e.target.value); setCodeSent(false); setOtp(''); }} placeholder="o-seu-email@exemplo.com" inputMode="email" disabled={codeSent} /></div>
          {codeSent ? (
            <div className="field"><label>Código enviado para {email.trim()}</label>
              <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6 dígitos" inputMode="numeric" autoComplete="one-time-code" autoFocus /></div>
          ) : null}
          <label className="remember-me"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Lembrar-me</label>
          <button className="btn lg block" onClick={() => void login()} disabled={busy}>
            {busy ? 'Um momento…' : !codeSent ? 'Continuar' : 'Entrar'}
          </button>
          {codeSent ? (
            <button type="button" className="btn ghost block" style={{ marginTop: 8 }} onClick={() => { setCodeSent(false); setOtp(''); setErr(null); }} disabled={busy}>
              Cancelar
            </button>
          ) : null}
        </>
      )}
      <TermsDialog open={terms.open} onClose={terms.close} kind="cliente" />
    </>
  );
}

/** Editor do PERFIL do cliente — preenche uma vez e o checkout não pede de novo. */
function ProfileEditor({ code, token }: { code: string; token: string }) {
  const [p, setP] = useState<CustomerProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.myProfile(code, token).then((r) => { if (alive) { setP(r); if (!(r.province && r.municipality && r.neighborhood)) setOpen(true); } }).catch(() => undefined);
    return () => { alive = false; };
  }, [code, token]);

  if (!p) return null;
  const set = (k: keyof CustomerProfile, v: string) => setP({ ...p, [k]: v });
  const complete = !!(p.province && p.municipality && p.neighborhood);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.updateProfile(code, token, {
        name: p.name ?? undefined, phone: p.phone ?? undefined, address: p.address ?? undefined,
        province: p.province ?? undefined, municipality: p.municipality ?? undefined,
        neighborhood: p.neighborhood ?? undefined, taxId: p.taxId ?? undefined,
      });
      setP(r); setMsg('Dados guardados'); setOpen(false);
    } catch { setMsg('Não foi possível guardar.'); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 16 }}>
      <div className="acct-head" style={{ padding: 0, border: 'none' }}>
        <h4 style={{ margin: 0 }}>Os meus dados</h4>
        <span style={{ flex: 1 }} />
        <button className="btn ghost" onClick={() => setOpen((o) => !o)}>{open ? 'Fechar' : complete ? 'Editar' : 'Preencher'}</button>
      </div>
      {!open ? (
        <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
          {complete ? `${p.neighborhood}, ${p.municipality}, ${p.province}${p.phone ? ` · ${p.phone}` : ''}` : 'Preenche os teus dados de entrega — assim não os repetes em cada compra.'}
        </p>
      ) : (
        <div style={{ marginTop: 8 }}>
          {msg ? <div className="banner success" style={{ marginBottom: 10, fontSize: 13 }}><div>{msg}</div></div> : null}
          <div className="field"><label>Nome</label><input value={p.name ?? ''} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="field"><label>Telefone</label><input value={p.phone ?? ''} onChange={(e) => set('phone', e.target.value)} placeholder="9XX XXX XXX" inputMode="tel" /></div>
          <div className="field"><label>Província</label><input value={p.province ?? ''} onChange={(e) => set('province', e.target.value)} placeholder="Luanda" /></div>
          <div className="field"><label>Município</label><input value={p.municipality ?? ''} onChange={(e) => set('municipality', e.target.value)} placeholder="Belas" /></div>
          <div className="field"><label>Bairro</label><input value={p.neighborhood ?? ''} onChange={(e) => set('neighborhood', e.target.value)} placeholder="Talatona" /></div>
          <div className="field"><label>Morada (opcional)</label><input value={p.address ?? ''} onChange={(e) => set('address', e.target.value)} placeholder="Rua, nº, referência" /></div>
          <div className="field"><label>NIF (opcional)</label><input value={p.taxId ?? ''} onChange={(e) => set('taxId', e.target.value)} placeholder="NIF para factura" /></div>
          <button className="btn lg block" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : 'Guardar dados'}</button>
        </div>
      )}
    </div>
  );
}

const RX_ST: Record<string, string> = { ISSUED: 'Por dispensar', DISPENSED: 'Dispensada', CANCELLED: 'Cancelada' };
const APPT_ST: Record<string, string> = { SCHEDULED: 'Marcada', DONE: 'Realizada', CANCELLED: 'Cancelada', NO_SHOW: 'Faltou' };
const EXAM_ST: Record<string, string> = { REQUESTED: 'Pedido', COLLECTED: 'Colhido', IN_LAB: 'No laboratório', DONE: 'Concluído', DELIVERED: 'Entregue' };

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));

/** Abre uma janela imprimível (o utilizador escolhe "Guardar como PDF"). */
function printDoc(title: string, bodyHtml: string) {
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>
      *{box-sizing:border-box;} body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111;margin:0;padding:32px;max-width:720px;}
      h1{font-size:20px;margin:0 0 2px;} .sub{color:#555;font-size:13px;margin:0 0 18px;}
      .hd{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1a6;padding-bottom:12px;margin-bottom:16px;}
      .badge{font-size:12px;color:#1a6;font-weight:800;border:1px solid #1a6;border-radius:6px;padding:3px 8px;}
      table{width:100%;border-collapse:collapse;margin-top:8px;} th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #ddd;font-size:13px;vertical-align:top;}
      th{color:#555;font-weight:700;font-size:12px;text-transform:uppercase;}
      .row{margin:6px 0;font-size:14px;} .lbl{color:#666;} .foot{margin-top:26px;color:#888;font-size:11px;border-top:1px solid #eee;padding-top:10px;}
      @media print{body{padding:0;}}
    </style></head><body>${bodyHtml}
    <div class="foot">Documento gerado pelo Portal do Paciente · LPS Vendas</div>
    <script>window.onload=function(){setTimeout(function(){window.print();},250);}<\/script></body></html>`);
  w.document.close();
}

function printPrescription(d: MyPrescriptionDetail) {
  const p = d.prescription;
  const rows = d.items.map((it) => `<tr><td><strong>${esc(it.medication)}</strong></td>
    <td>${esc(it.dosage || '—')}</td><td>${esc(it.posology || '—')}</td>
    <td>${esc(it.route || '—')}</td><td>${esc(it.duration || '—')}</td><td>${Number(it.quantity)}</td></tr>`).join('');
  printDoc(`Receita ${p.number}`, `
    <div class="hd"><div><h1>Receita médica</h1><p class="sub">${esc(p.number)} · ${esc(p.issued)}</p></div><span class="badge">AGT · LPS Vendas</span></div>
    <div class="row"><span class="lbl">Paciente:</span> <strong>${esc(p.patient_name || '—')}</strong></div>
    <div class="row"><span class="lbl">Médico:</span> ${esc(p.professional || '—')}</div>
    <table><thead><tr><th>Medicamento</th><th>Dose</th><th>Posologia</th><th>Via</th><th>Duração</th><th>Qtd</th></tr></thead><tbody>${rows}</tbody></table>
    ${p.notes ? `<div class="row" style="margin-top:14px"><span class="lbl">Observações:</span> ${esc(p.notes)}</div>` : ''}`);
}

function printExam(e: { exam_type: string; status: string; result_text: string | null; requested: string }, patientName: string) {
  printDoc(`Exame ${e.exam_type}`, `
    <div class="hd"><div><h1>Resultado de exame</h1><p class="sub">${esc(e.requested)}</p></div><span class="badge">LPS Vendas</span></div>
    <div class="row"><span class="lbl">Paciente:</span> <strong>${esc(patientName)}</strong></div>
    <div class="row"><span class="lbl">Exame:</span> ${esc(e.exam_type)}</div>
    <div class="row"><span class="lbl">Estado:</span> ${esc(EXAM_ST[e.status] ?? e.status)}</div>
    <div class="row" style="margin-top:14px"><span class="lbl">Resultado / laudo:</span><br>${e.result_text ? esc(e.result_text) : '<em>Ainda sem resultado.</em>'}</div>`);
}

/** "A minha saúde" — consultas, receitas e resultados de exames do paciente. */
function MyHealth({ code, token }: { code: string; token: string }) {
  const [data, setData] = useState<MyClinical | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.myClinical(code, token)
      .then((d) => { if (alive) setData(d); })
      .catch((e) => { if (alive) setErr(e instanceof ApiError ? e.message : 'Falha ao carregar a sua saúde.'); });
    return () => { alive = false; };
  }, [code, token]);

  const downloadRx = async (id: string) => {
    try { printPrescription(await api.myPrescription(code, id, token)); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao abrir a receita.'); }
  };

  if (err) return <div className="banner danger" style={{ marginTop: 14 }}>{err}</div>;
  if (!data) return <p className="muted" style={{ marginTop: 14 }}>A carregar a sua saúde…</p>;
  if (!data.patient) {
    return (
      <div className="banner" style={{ marginTop: 14, background: 'var(--soft, #f3f6fb)', padding: 12, borderRadius: 10 }}>
        <strong>A minha saúde</strong>
        <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
          Ainda não encontrámos a sua ficha clínica. Marque uma consulta com este e-mail e o seu histórico aparece aqui.
        </p>
      </div>
    );
  }
  const { appointments, prescriptions, exams } = data;
  return (
    <div style={{ marginTop: 16 }}>
      <h4 style={{ margin: '0 0 8px' }}>A minha saúde</h4>

      <div className="hx-block">
        <div className="hx-ttl">Consultas ({appointments.length})</div>
        {appointments.length === 0 ? <p className="muted" style={{ fontSize: 13, margin: 0 }}>Sem consultas.</p>
          : appointments.slice(0, 6).map((a) => (
            <div key={a.id} className="hx-row">
              <div><strong>{a.when_label}</strong>{a.professional ? ` · ${a.professional}` : ''}<div className="muted" style={{ fontSize: 12 }}>{a.reason || 'consulta'}</div></div>
              <span className="status-pill">{APPT_ST[a.status] ?? a.status}</span>
            </div>
          ))}
      </div>

      <div className="hx-block">
        <div className="hx-ttl">Receitas ({prescriptions.length})</div>
        {prescriptions.length === 0 ? <p className="muted" style={{ fontSize: 13, margin: 0 }}>Sem receitas.</p>
          : prescriptions.slice(0, 6).map((r) => (
            <div key={r.id} className="hx-row">
              <div><strong>{r.number}</strong> · {r.item_count} medicamento(s)<div className="muted" style={{ fontSize: 12 }}>{r.professional || '—'} · {r.issued}</div></div>
              <span className="status-pill">{RX_ST[r.status] ?? r.status}</span>
              <button className="btn ghost sm" title="Descarregar / imprimir" onClick={() => void downloadRx(r.id)}>Imprimir</button>
            </div>
          ))}
      </div>

      <div className="hx-block">
        <div className="hx-ttl">Exames & resultados ({exams.length})</div>
        {exams.length === 0 ? <p className="muted" style={{ fontSize: 13, margin: 0 }}>Sem exames.</p>
          : exams.slice(0, 6).map((e) => (
            <div key={e.id} className="hx-row">
              <div><strong>{e.exam_type}</strong><div className="muted" style={{ fontSize: 12 }}>{e.requested}{e.result_text && ['DONE', 'DELIVERED'].includes(e.status) ? ` · ${e.result_text.slice(0, 60)}` : ''}</div></div>
              <span className="status-pill">{EXAM_ST[e.status] ?? e.status}</span>
              {['DONE', 'DELIVERED'].includes(e.status)
                ? <button className="btn ghost sm" title="Descarregar / imprimir resultado" onClick={() => printExam(e, data.patient?.name ?? '—')}>Imprimir</button>
                : null}
            </div>
          ))}
      </div>
    </div>
  );
}

function Account({
  code, session, onClose, onOpenOrder, clinic,
}: {
  code: string;
  session: CustomerSession;
  onClose(): void;
  onOpenOrder(orderId: string): void;
  clinic?: boolean;
}) {
  const [orders, setOrders] = useState<MyOrderRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.myOrders(code, session.token)
      .then((o) => { if (alive) setOrders(o); })
      .catch((e) => { if (alive) setErr(e instanceof ApiError ? e.message : 'Falha ao carregar encomendas.'); });
    return () => { alive = false; };
  }, [code, session.token]);

  return (
    <>
      <div className="acct-head">
        <UserAvatar name={session.customer.name} email={session.customer.email} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800 }}>{session.customer.name}</div>
          <div className="muted" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis' }}>{shownEmail(session.customer.email) || 'Conta neste telemóvel'}</div>
        </div>
        <button className="btn ghost" onClick={() => { clearSession(code); onClose(); }}>Sair</button>
      </div>

      {clinic ? <MyHealth code={code} token={session.token} /> : null}

      <ProfileEditor code={code} token={session.token} />

      <h4 style={{ margin: '18px 0 8px' }}>{clinic ? 'As minhas compras na farmácia' : 'As minhas encomendas'}</h4>
      {err ? <div className="banner danger">{err}</div>
        : orders == null ? <p className="muted">A carregar…</p>
        : orders.length === 0 ? <p className="muted">Ainda não tens encomendas nesta loja.</p>
        : (
          <div className="my-orders">
            {orders.map((o) => (
              <div key={o.id} className="mo-row">
                <button className="mo" onClick={() => onOpenOrder(o.id)}>
                  <div style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{o.order_number}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{new Date(o.created_at).toLocaleDateString('pt-PT')}</div>
                  </div>
                  <span className={`status-pill st-${o.status}`}>{STATUS_LABEL[o.status] ?? o.status}</span>
                  <strong>{formatKz(Number(o.gross_total))}</strong>
                </button>
                {o.invoice_number ? <InvoiceButton code={code} orderId={o.id} number={o.invoice_number} annulled={o.invoice_annulled} /> : null}
              </div>
            ))}
          </div>
        )}
    </>
  );
}
