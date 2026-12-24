import React, { useCallback, useEffect, useState } from 'react';
import { InvoiceShareModal, type IssuedInvoice } from '../components/InvoiceShare';
import { api, ApiError } from '../api/client';
import type { ClinicAppointment, ClinicConsultationRow, ClinicPatient, ClinicPatientDetail } from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import { IconPlus, IconSearch } from '../components/Icons';
import { amount } from '../components/PayForm';
import { Modal } from '../components/ui';
import { localIso, luandaInput, luandaInstant, luandaWhen } from '../format';
import { BedsTab, EmergencyTab, ExamsTab, InsurersTab, PatientRecordModal, PrescriptionsTab, ProfessionalsTab } from './ClinicHospitalTabs';
import { ActPay, fmtDay, KZ, MANAGERS, money, PatientPick, ProfessionalPick, waPhone, why, type Act, type Person } from './clinicShared';

const todayISO = () => localIso();
const APPT: Record<string, { label: string; tone: string }> = {
  SCHEDULED: { label: 'Marcada', tone: 'var(--primary)' }, DONE: { label: 'Realizada', tone: 'var(--success)' },
  CANCELLED: { label: 'Cancelada', tone: 'var(--muted)' }, NO_SHOW: { label: 'Faltou', tone: 'var(--danger)' },
};
const hm = (s: string) => luandaWhen(s, { hour: '2-digit', minute: '2-digit' });

type ClinicTab = 'agenda' | 'patients' | 'emergency' | 'beds' | 'prescriptions' | 'professionals' | 'exams' | 'insurers';
const CLINIC_TABS: ClinicTab[] = ['agenda', 'patients', 'emergency', 'beds', 'prescriptions', 'professionals', 'exams', 'insurers'];
/** Cobrar uma consulta (na agenda, na ficha do paciente ou na lista «por faturar»). */
const consultAct = (c: { id: string; fee: string | number; patient_id?: string | null; patient_name?: string | null; professional?: string | null }, phone?: string | null): Act => ({
  title: `Consulta — ${c.patient_name || 'Paciente'}`, gross: Number(c.fee), patientId: c.patient_id ?? null, phone, bill: (p) => api.clinic.invoiceConsultation(c.id, p),
});

/** Clínica / Hospital (HIS) — agenda, pacientes/prontuário, emergência,
 *  internação (leitos), receitas (dispensa na farmácia), profissionais e exames. */
export function Clinic({ role }: { role?: string }) {
  const manager = MANAGERS.includes(role ?? '');
  const [tab, setTab] = useState<ClinicTab>('agenda');
  // Deep-link do Centro de Comando (num efeito — StrictMode-safe).
  useEffect(() => {
    try {
      const t = sessionStorage.getItem('ndx_clinic_tab');
      if (t && (CLINIC_TABS as string[]).includes(t)) { setTab(t as ClinicTab); sessionStorage.removeItem('ndx_clinic_tab'); }
    } catch { /* indisponível */ }
  }, []);
  const [issued, setIssued] = useState<{ inv: IssuedInvoice; phone: string | null } | null>(null);
  const [paying, setPaying] = useState<Act | null>(null);
  /** Muda depois de cada cobrança: os separadores do hospital voltam a carregar. */
  const [ver, setVer] = useState(0);
  const [kpi, setKpi] = useState<{ todayAppointments: number; todayConsultations: number; patients: number; revenue30: number; unbilled?: number } | null>(null);
  const [day, setDay] = useState(todayISO());
  const [appts, setAppts] = useState<ClinicAppointment[]>([]);
  const [patients, setPatients] = useState<ClinicPatient[]>([]);
  const [search, setSearch] = useState('');
  /** Marcação nova (`true`) ou a remarcar. */
  const [appt, setAppt] = useState<ClinicAppointment | true | null>(null);
  const [newPatient, setNewPatient] = useState(false);
  const [consultFor, setConsultFor] = useState<ClinicAppointment | null>(null);
  const [patientId, setPatientId] = useState<string | null>(null);
  const [recordFor, setRecordFor] = useState<string | null>(null);
  const [unbilled, setUnbilled] = useState<ClinicConsultationRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  const loadKpi = useCallback(async () => { try { setKpi(await api.clinic.metrics()); } catch { /* os números voltam na próxima */ } }, []);
  const loadAppts = useCallback(async () => { try { setAppts(await api.clinic.appointments(day)); } catch (e) { why(e, 'Não foi possível carregar a agenda.'); } }, [day]);
  const loadPatients = useCallback(async () => { try { setPatients(await api.clinic.patients(search || undefined)); } catch (e) { why(e, 'Não foi possível carregar os pacientes.'); } }, [search]);
  useEffect(() => { void loadKpi(); }, [loadKpi]);
  useEffect(() => { if (tab === 'agenda' && day) void loadAppts(); }, [tab, day, loadAppts]);
  // Pesquisa automática com 300 ms de espera (não dispara um pedido por cada tecla).
  useEffect(() => {
    if (tab !== 'patients') return undefined;
    const t = window.setTimeout(() => void loadPatients(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [tab, loadPatients, search]);
  const refresh = async () => { await loadKpi(); if (tab === 'agenda') await loadAppts(); if (tab === 'patients') await loadPatients(); };
  const act = async (fn: () => Promise<unknown>, ok: string) => { if (busy) return; setBusy(true); try { await fn(); toast.success(ok); } catch (e) { why(e); } finally { setBusy(false); await refresh(); } };
  const setStatus = async (a: ClinicAppointment, s: string) => {
    if (s === 'CANCELLED' && !(await confirmDialog({ title: 'Cancelar a marcação?', message: `${a.patient_name || 'Paciente'}, às ${hm(a.scheduled_at)}. Avise o paciente.`, confirmLabel: 'Cancelar marcação', cancelLabel: 'Voltar', danger: true }))) return;
    await act(() => api.clinic.appointmentStatus(a.id, s), s === 'CANCELLED' ? 'Marcação cancelada.' : s === 'NO_SHOW' ? 'Marcada como falta.' : 'Marcação reativada.');
  };
  const paid = async (inv: IssuedInvoice | null, phone: string | null) => { setPaying(null); setUnbilled(null); setVer((v) => v + 1); await refresh(); if (inv) setIssued({ inv, phone }); };
  const openUnbilled = async () => { try { setUnbilled(await api.clinic.unbilledConsultations()); } catch (e) { why(e); } };

  return (
    <div className="vd-home">
      <div className="content-head">
        <h2>Clínica / Hospital</h2>
        <span className="spacer" />
        {tab === 'agenda' ? <button className="btn" onClick={() => setAppt(true)}><IconPlus size={17} /> Marcação</button>
          : tab === 'patients' ? <button className="btn" onClick={() => setNewPatient(true)}><IconPlus size={17} /> Paciente</button>
          : null}
      </div>

      {kpi ? (
        <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 14 }}>
          {[
            { label: 'Marcações hoje', value: String(kpi.todayAppointments) },
            { label: 'Consultas hoje', value: String(kpi.todayConsultations) },
            { label: 'Pacientes', value: String(kpi.patients) },
            { label: 'Receita (30 dias)', value: KZ(kpi.revenue30) },
          ].map((k) => (
            <div key={k.label} className="card" style={{ padding: '12px 14px' }}>
              <div className="muted" style={{ fontSize: 12.5 }}>{k.label}</div>
              <div style={{ fontSize: 22, fontWeight: 800, margin: '2px 0' }}>{k.value}</div>
            </div>
          ))}
        </div>
      ) : null}
      {kpi?.unbilled ? <div className="banner warning" style={{ marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}><span style={{ flex: 1 }}><strong>{kpi.unbilled} consulta{kpi.unbilled === 1 ? '' : 's'} por faturar.</strong></span><button className="btn sm" onClick={() => void openUnbilled()}>Ver e faturar</button></div> : null}

      <div className="fx-tabs inv-tabs">
        <button className={tab === 'agenda' ? 'on' : ''} onClick={() => setTab('agenda')}>Agenda</button>
        <button className={tab === 'emergency' ? 'on' : ''} onClick={() => setTab('emergency')}>Emergência</button>
        <button className={tab === 'beds' ? 'on' : ''} onClick={() => setTab('beds')}>Internação</button>
        <button className={tab === 'patients' ? 'on' : ''} onClick={() => setTab('patients')}>Pacientes</button>
        <button className={tab === 'prescriptions' ? 'on' : ''} onClick={() => setTab('prescriptions')}>Receitas</button>
        <button className={tab === 'exams' ? 'on' : ''} onClick={() => setTab('exams')}>Exames</button>
        <button className={tab === 'insurers' ? 'on' : ''} onClick={() => setTab('insurers')}>Convénios</button>
        <button className={tab === 'professionals' ? 'on' : ''} onClick={() => setTab('professionals')}>Profissionais</button>
      </div>

      {tab === 'emergency' ? <EmergencyTab />
        : tab === 'beds' ? <BedsTab manager={manager} ver={ver} onPay={setPaying} />
        : tab === 'prescriptions' ? <PrescriptionsTab manager={manager} ver={ver} onPay={setPaying} />
        : tab === 'exams' ? <ExamsTab ver={ver} onPay={setPaying} />
        : tab === 'insurers' ? <InsurersTab manager={manager} ver={ver} onPay={setPaying} />
        : tab === 'professionals' ? <ProfessionalsTab manager={manager} />
        : tab === 'agenda' ? (
        <>
          <div className="card" style={{ padding: 10, marginBottom: 0 }}>
            <div className="field" style={{ margin: 0, maxWidth: 220 }}><label htmlFor="cl-dia">Dia</label><input id="cl-dia" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
          </div>
          {appts.length === 0 ? <div className="card empty" style={{ padding: 24 }}><p>Sem marcações neste dia.</p></div> : (
            <div className="rc-list">
              {appts.map((a) => {
                const st = APPT[a.status] ?? APPT.SCHEDULED; const open = a.status === 'SCHEDULED', past = Date.parse(a.scheduled_at) < Date.now(), owed = !!a.consultation_id && Number(a.fee) > 0 && !a.billed;
                return (
                  <div key={a.id} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                    <div className="rc-row rc-static" style={{ ['--sc' as string]: st.tone, border: 0 }}>
                      <span className="rc-time">{hm(a.scheduled_at)}</span>
                      <div className="rc-main">
                        <strong>{a.patient_name || 'Paciente'}{a.source === 'ONLINE' && open ? <span className="rc-tag">{a.to_confirm ? 'Online · por confirmar' : 'Online'}</span> : null}</strong>
                        <div className="muted">{a.reason || '—'}{a.professional ? ` · ${a.professional}` : ''}{a.patient_phone ? ` · ${a.patient_phone}` : ''}</div>
                      </div>
                      <span className="rc-state">{owed ? 'Por faturar' : st.label}</span>
                      {open ? <button className="btn sm success" onClick={() => setConsultFor(a)}>Atender</button> : owed ? <button className="btn sm" onClick={() => setPaying(consultAct({ id: a.consultation_id!, fee: a.fee!, patient_id: a.patient_id, patient_name: a.patient_name }, a.patient_phone))}>Faturar</button> : <span />}
                    </div>
                    {open || a.status === 'NO_SHOW' || a.status === 'CANCELLED' ? (
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', padding: '0 14px 12px' }}>
                        {a.to_confirm ? <button className="btn sm" disabled={busy} onClick={() => void act(() => api.clinic.updateAppointment(a.id, { confirm: true }), 'Marcação confirmada.')}>Confirmar</button> : null}
                        {open && a.patient_phone ? <a className="btn sm ghost" target="_blank" rel="noopener noreferrer" href={waPhone(a.patient_phone, `Olá ${a.patient_name ?? ''}! A sua consulta está marcada para ${luandaWhen(a.scheduled_at)}${a.professional ? ` com ${a.professional}` : ''}.`)}>Avisar por WhatsApp</a> : null}
                        {a.status !== 'CANCELLED' ? <button className="btn sm ghost" disabled={busy} onClick={() => setAppt(a)}>Remarcar</button> : null}
                        {open && past ? <button className="btn sm ghost" disabled={busy} onClick={() => void setStatus(a, 'NO_SHOW')}>Faltou</button> : null}
                        {a.status !== 'CANCELLED' ? <button className="btn sm ghost" disabled={busy} onClick={() => void setStatus(a, 'CANCELLED')}>Cancelar</button> : null}
                        {!open && localIso(new Date(Date.parse(a.scheduled_at))) >= todayISO() ? <button className="btn sm ghost" disabled={busy} onClick={() => void setStatus(a, 'SCHEDULED')}>Reativar</button> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="card toolbar-sticky" style={{ padding: '2px 12px', top: 52 }}>
            <div className="row"><IconSearch size={18} /><input type="search" aria-label="Procurar paciente" style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none', padding: '11px 0', color: 'var(--text)' }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Procurar por nome, telefone ou NIF…" /></div>
          </div>
          {patients.length === 0 ? <div className="card empty" style={{ padding: 24 }}><p>{search.trim() ? 'Nenhum paciente com esse nome, telefone ou NIF.' : 'Sem pacientes.'}</p></div> : (
            <div className="rc-list">
              {patients.map((p) => (
                <div key={p.id} className="rc-row rc-static" style={{ ['--sc' as string]: '#2563eb' }}>
                  <span className="rc-av">{(p.name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
                  <button className="rc-main rc-open" onClick={() => setPatientId(p.id)}>
                    <strong>{p.name}</strong>
                    <div className="muted">{[p.phone, p.sex, p.blood_type].filter(Boolean).join(' · ') || '—'}{p.allergies ? ` · Alergias: ${p.allergies}` : ''}</div>
                  </button>
                  <span />
                  <button className="btn sm ghost" onClick={() => setRecordFor(p.id)}>Prontuário</button>
                </div>
              ))}
              {patients.length >= 200 ? <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>A mostrar os primeiros 200. Procure pelo nome, telefone ou NIF.</p> : null}
            </div>
          )}
        </>
      )}

      {appt ? <AppointmentForm row={appt === true ? null : appt} day={day} onClose={() => setAppt(null)} onDone={async (d) => { setAppt(null); if (d && d !== day) setDay(d); else await refresh(); }} /> : null}
      {newPatient ? <PatientForm onClose={() => setNewPatient(false)} onDone={async (id) => { setNewPatient(false); await refresh(); setPatientId(id); }} /> : null}
      {consultFor ? <ConsultModal appointment={consultFor} onClose={() => setConsultFor(null)} onDone={async (a) => { setConsultFor(null); await refresh(); if (a) setPaying(a); }} /> : null}
      {patientId ? <PatientDetail id={patientId} onClose={() => { setPatientId(null); void refresh(); }} onPay={(a) => { setPatientId(null); setPaying(a); }} onRecord={() => { const i = patientId; setPatientId(null); setRecordFor(i); }} /> : null}
      {recordFor ? <PatientRecordModal patientId={recordFor} onClose={() => setRecordFor(null)} /> : null}
      {unbilled ? (
        <Modal title="Consultas por faturar" onClose={() => setUnbilled(null)}>
          {unbilled.length === 0 ? <div className="empty"><p>Está tudo faturado.</p></div> : <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {unbilled.map((c) => (
              <div key={c.id} className="list-row" style={{ padding: '10px 14px', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}><strong style={{ fontSize: 13.5 }}>{c.patient_name || 'Paciente'}</strong><div className="muted" style={{ fontSize: 12 }}>{fmtDay(c.created_at)}{c.professional ? ` · ${c.professional}` : ''}</div></div>
                <b>{KZ(c.fee)}</b><button className="btn sm" onClick={() => setPaying(consultAct(c))}>Faturar</button>
              </div>
            ))}
          </div>}
        </Modal>
      ) : null}
      {paying ? <ActPay act={paying} onClose={() => setPaying(null)} onDone={(inv, phone) => void paid(inv, phone)} /> : null}
      {issued ? <InvoiceShareModal inv={issued.inv} phone={issued.phone} onClose={() => setIssued(null)} /> : null}
    </div>
  );
}

/** Ficha nova ou, com `row`, a corrigir (antes não havia onde mudar um telefone ou juntar uma alergia). */
function PatientForm({ row, onClose, onDone }: { row?: ClinicPatient; onClose(): void; onDone(id: string): void }) {
  const [f, setF] = useState({ name: row?.name ?? '', phone: row?.phone ?? '', nif: row?.nif ?? '', birthDate: row?.birth_date?.slice(0, 10) ?? '', sex: row?.sex ?? '', bloodType: row?.blood_type ?? '', allergies: row?.allergies ?? '' });
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!f.name.trim()) { toast.warning('Indique o nome.'); return; }
    setBusy(true);
    try {
      if (row) { await api.clinic.updatePatient(row.id, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]))); toast.success('Ficha atualizada.'); onDone(row.id); return; }
      // Só o nome é obrigatório — os campos opcionais VAZIOS têm de ser OMITIDOS
      // (não enviados como "", que o backend @IsOptional @Length(1,…) rejeita).
      const r = await api.clinic.createPatient(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))); toast.success('Paciente registado.'); onDone(r.id);
    } catch (e2) { why(e2); } finally { setBusy(false); }
  };
  return (
    <Modal title={row ? 'Alterar ficha' : 'Novo paciente'} onClose={onClose}>
      <form id="cl-pac" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="cp-n">Nome</label><input id="cp-n" required maxLength={120} autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="grid-2">
          <div className="field"><label htmlFor="cp-t">Telefone</label><input id="cp-t" type="tel" maxLength={40} autoComplete="off" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div className="field"><label htmlFor="cp-f">NIF</label><input id="cp-f" maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} value={f.nif} onChange={(e) => setF({ ...f, nif: e.target.value })} /></div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="cp-d">Data de nascimento</label><input id="cp-d" type="date" max={todayISO()} value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} /></div>
          <div className="field"><label htmlFor="cp-s">Sexo</label>
            <select id="cp-s" value={f.sex} onChange={(e) => setF({ ...f, sex: e.target.value })}><option value="">—</option><option value="M">M</option><option value="F">F</option><option value="O">Outro</option></select></div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="cp-g">Grupo sanguíneo</label><select id="cp-g" value={f.bloodType} onChange={(e) => setF({ ...f, bloodType: e.target.value })}><option value="">Não sabe</option>{[...new Set([...['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'], ...(f.bloodType ? [f.bloodType] : [])])].map((g) => <option key={g}>{g}</option>)}</select></div>
          <div className="field"><label htmlFor="cp-a">Alergias</label><input id="cp-a" maxLength={400} autoComplete="off" value={f.allergies} onChange={(e) => setF({ ...f, allergies: e.target.value })} placeholder="ex.: penicilina, marisco" /></div>
        </div>
      </form>
      <button type="submit" form="cl-pac" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : row ? 'Guardar' : 'Registar'}</button>
    </Modal>
  );
}

/** Marcar ou remarcar. A hora é a de Angola, mesmo num computador com outro fuso. */
function AppointmentForm({ row, day, onClose, onDone }: { row: ClinicAppointment | null; day: string; onClose(): void; onDone(day: string | null): void }) {
  const at = luandaInput(row?.scheduled_at);
  const [who, setWho] = useState<Person | null>(row ? { id: row.patient_id ?? '', name: row.patient_name ?? 'Paciente' } : null);
  const [f, setF] = useState({ professional: row?.professional ?? '', date: at.slice(0, 10) || (day >= todayISO() ? day : todayISO()), time: at.slice(11, 16) || '09:00', reason: row?.reason ?? '' });
  const [busy, setBusy] = useState(false);
  /** O médico já tem alguém a essa hora: a pessoa decide se encaixa na mesma. */
  const [clash, setClash] = useState<string | null>(null);
  const send = async (overlap: boolean) => {
    if (busy) return; if (!who) { toast.warning('Escolha o paciente.'); return; }
    setBusy(true); setClash(null); const scheduledAt = luandaInstant(`${f.date}T${f.time}`);
    try {
      if (row) await api.clinic.updateAppointment(row.id, { scheduledAt, professional: f.professional, reason: f.reason, overlap });
      else await api.clinic.createAppointment({ patientId: who.id || undefined, patientName: who.id ? undefined : who.name, professional: f.professional || undefined, scheduledAt, reason: f.reason.trim() || undefined, overlap });
      toast.success(row ? 'Marcação alterada.' : 'Marcação criada.'); onDone(f.date);
    } catch (e) { if (e instanceof ApiError && e.status === 409 && /já tem uma marcação/.test(e.message)) setClash(e.message); else why(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={row ? `Remarcar — ${row.patient_name ?? 'Paciente'}` : 'Nova marcação'} onClose={onClose}>
      <form id="cl-marc" onSubmit={(e) => { e.preventDefault(); void send(false); }}>
        {row ? null : <PatientPick value={who} onPick={setWho} />}
        <div className="grid-2">
          <div className="field"><label htmlFor="cm-d">Data</label><input id="cm-d" type="date" required min={todayISO()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
          <div className="field"><label htmlFor="cm-h">Hora</label><input id="cm-h" type="time" required value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></div>
        </div>
        <ProfessionalPick value={f.professional} onChange={(v) => { setClash(null); setF({ ...f, professional: v }); }} />
        <div className="field"><label htmlFor="cm-m">Motivo</label><input id="cm-m" maxLength={300} autoComplete="off" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
        {clash ? <div role="alert" style={{ marginBottom: 12 }}><p className="payf-e" style={{ marginBottom: 8 }}>{clash}</p><button type="button" className="btn ghost" disabled={busy} onClick={() => void send(true)}>Marcar à mesma hora</button></div> : null}
      </form>
      <button type="submit" form="cl-marc" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : row ? 'Guardar' : 'Marcar'}</button>
    </Modal>
  );
}

function ConsultModal({ appointment, onClose, onDone }: { appointment: ClinicAppointment; onClose(): void; onDone(pay?: Act): void }) {
  const [f, setF] = useState({ symptoms: '', diagnosis: '', prescription: '', fee: '' });
  const [busy, setBusy] = useState(false);
  const [invoiceAfter, setInvoiceAfter] = useState(true);
  const fee = amount(f.fee);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true);
    try {
      const r = await api.clinic.createConsultation({
        appointmentId: appointment.id, patientId: appointment.patient_id ?? undefined, professional: appointment.professional ?? undefined,
        symptoms: f.symptoms.trim() || undefined, diagnosis: f.diagnosis.trim() || undefined, prescription: f.prescription.trim() || undefined, fee,
      });
      toast.success('Consulta registada.');
      // Cobrar é o passo seguinte, com o pagamento à vista: antes, se a fatura falhasse, a consulta ficava por cobrar sem ninguém saber.
      onDone(invoiceAfter && fee > 0 ? consultAct({ id: r.id, fee, patient_id: r.patientId, patient_name: appointment.patient_name, professional: appointment.professional }, appointment.patient_phone) : undefined);
    } catch (e2) { why(e2); setBusy(false); }
  };
  return (
    <Modal title={`Consulta — ${appointment.patient_name || 'Paciente'}`} onClose={onClose}>
      <form id="cl-cons" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="cc-s">Sintomas / queixa</label><textarea id="cc-s" maxLength={2000} value={f.symptoms} onChange={(e) => setF({ ...f, symptoms: e.target.value })} rows={2} style={{ width: '100%', resize: 'vertical' }} /></div>
        <div className="field"><label htmlFor="cc-d">Diagnóstico</label><textarea id="cc-d" maxLength={2000} value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} rows={2} style={{ width: '100%', resize: 'vertical' }} /></div>
        <div className="field"><label htmlFor="cc-p">Tratamento / indicações</label><textarea id="cc-p" maxLength={2000} value={f.prescription} onChange={(e) => setF({ ...f, prescription: e.target.value })} rows={2} style={{ width: '100%', resize: 'vertical' }} />
          <small className="muted">Os medicamentos passam-se em «Receitas», para a farmácia os dispensar.</small></div>
        <div className="field"><label htmlFor="cc-v">Valor da consulta (Kz, c/ IVA)</label><input id="cc-v" value={f.fee} onChange={(e) => setF({ ...f, fee: money(e.target.value) })} inputMode="decimal" autoComplete="off" placeholder="0" /></div>
        <label className="switch-row" style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 12px' }}>
          <input type="checkbox" checked={invoiceAfter} onChange={(e) => setInvoiceAfter(e.target.checked)} /> <span>Faturar (AGT) ao guardar</span>
        </label>
      </form>
      <button type="submit" form="cl-cons" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : invoiceAfter && fee > 0 ? 'Guardar e cobrar' : 'Guardar consulta'}</button>
    </Modal>
  );
}

function PatientDetail({ id, onClose, onPay, onRecord }: { id: string; onClose(): void; onPay(a: Act): void; onRecord(): void }) {
  const [d, setD] = useState<ClinicPatientDetail | null>(null); const [edit, setEdit] = useState(false);
  /** Consulta a que se está a pôr o valor. */
  const [fee, setFee] = useState<{ id: string; v: string } | null>(null); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setD(await api.clinic.patient(id)); } catch (e) { why(e); onClose(); } }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  if (!d) return <Modal title="Paciente" onClose={onClose}><div className="empty"><p>A carregar…</p></div></Modal>;
  const p = d.patient;
  if (edit) return <PatientForm row={p} onClose={() => setEdit(false)} onDone={() => { setEdit(false); void load(); }} />;
  const saveFee = async (e: React.FormEvent) => { e.preventDefault(); if (!fee || busy) return; setBusy(true); try { await api.clinic.updateConsultation(fee.id, { fee: amount(fee.v) }); setFee(null); await load(); } catch (e2) { why(e2); } finally { setBusy(false); } };
  return (
    <Modal title={p.name} onClose={onClose}>
      <div className="card" style={{ marginBottom: 10 }}>
        <div className="muted" style={{ fontSize: 12.5 }}>{[p.phone, p.sex, p.blood_type, p.birth_date ? `nasc. ${fmtDay(p.birth_date.slice(0, 10))}` : null, p.nif ? `NIF ${p.nif}` : null, p.insurer ? `convénio ${p.insurer}` : null].filter(Boolean).join(' · ') || '—'}</div>
        {p.allergies ? <div style={{ fontSize: 13, color: 'var(--danger)', fontWeight: 600, marginTop: 4 }}>Alergias: {p.allergies}</div> : null}
        {p.notes ? <div className="muted" style={{ fontSize: 12.5, marginTop: 4, overflowWrap: 'anywhere' }}>{p.notes}</div> : null}
        <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}><button className="btn sm ghost" onClick={() => setEdit(true)}>Alterar ficha</button><button className="btn sm ghost" onClick={onRecord}>Prontuário</button></div>
      </div>
      <strong style={{ fontSize: 14 }}>Histórico de consultas</strong>
      <div className="card" style={{ padding: 0, overflow: 'hidden', marginTop: 8 }}>
        {d.consultations.length === 0 ? <div className="empty" style={{ padding: 16 }}><p>Sem consultas registadas.</p></div>
          : d.consultations.map((c) => (
            <div key={c.id} className="list-row" style={{ padding: '10px 14px', display: 'block' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>{fmtDay(c.created_at)}</strong>
                {c.professional ? <span className="muted" style={{ fontSize: 12 }}>{c.professional}</span> : null}
                <span className="spacer" style={{ flex: 1 }} />
                {Number(c.fee) > 0 ? <span style={{ fontWeight: 700 }}>{KZ(c.fee)}</span> : null}
                {c.billed ? <span className="pill on">Faturada</span> : Number(c.fee) > 0 ? <button className="btn sm" onClick={() => onPay(consultAct({ ...c, patient_id: p.id, patient_name: p.name }, p.phone))}>Faturar</button> : null}
                {c.billed ? null : <button className="btn sm ghost" onClick={() => setFee({ id: c.id, v: Number(c.fee) > 0 ? String(Number(c.fee)) : '' })}>{Number(c.fee) > 0 ? 'Mudar valor' : 'Pôr valor'}</button>}
              </div>
              {fee?.id === c.id ? <form className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-end' }} onSubmit={(e) => void saveFee(e)}><div className="field" style={{ margin: 0, flex: 1 }}><label htmlFor="cf-v">Valor (Kz, c/ IVA)</label><input id="cf-v" autoFocus value={fee.v} inputMode="decimal" autoComplete="off" onChange={(e) => setFee({ ...fee, v: money(e.target.value) })} /></div><button type="submit" className="btn sm" disabled={busy}>Guardar</button><button type="button" className="btn sm ghost" onClick={() => setFee(null)}>Voltar</button></form> : null}
              {c.diagnosis ? <div className="muted" style={{ fontSize: 12.5, marginTop: 4, overflowWrap: 'anywhere' }}>{c.diagnosis}</div> : null}
              {c.prescription ? <div className="muted" style={{ fontSize: 12.5, marginTop: 2, overflowWrap: 'anywhere' }}>{c.prescription}</div> : null}
            </div>
          ))}
      </div>
    </Modal>
  );
}
