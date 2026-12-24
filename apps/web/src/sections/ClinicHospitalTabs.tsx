import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type {
  ClinicAdmission, ClinicBed, ClinicClaim, ClinicExamRow, ClinicInsurer, ClinicMedication,
  ClinicPatientRecord, ClinicPrescriptionDetail, ClinicPrescriptionRow, ClinicProfessional, ClinicTriageRow, ClinicVitalsRow,
} from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import { IconPlus, IconSearch } from '../components/Icons';
import { amount } from '../components/PayForm';
import { UiIcon } from '../components/UiIcon';
import { Modal } from '../components/ui';
import { localIso } from '../format';
import { fmtDay, fmtDT, KZ, money, PatientPick, ProfessionalPick, why, type Act, type Person } from './clinicShared';

/** `ver` muda depois de cada cobrança: as listas voltam a carregar. */
interface TabProps { manager: boolean; ver: number; onPay(a: Act): void }

/** Lista que se carrega ao abrir, depois de cada mudança e, com `every`, sozinha enquanto a página estiver à vista. */
function useRows<T>(get: () => Promise<T[]>, ver = 0, every = 0): [T[] | null, () => Promise<void>] {
  const [rows, setRows] = useState<T[] | null>(null);
  const load = useCallback(async (quiet = false) => {
    try { setRows(await get()); } catch (e) { setRows((r) => r ?? []); if (!quiet) why(e, 'Não foi possível carregar a lista.'); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load, ver]);
  useEffect(() => {
    if (!every) return undefined;
    const again = () => { if (!document.hidden) void load(true); };
    const t = window.setInterval(again, every); document.addEventListener('visibilitychange', again);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', again); };
  }, [load, every]);
  return [rows, () => load()];
}
/** Uma ação de cada vez: dois toques seguidos não dão duas altas nem dispensam a receita duas vezes. */
function useAct(after: () => Promise<void>): [boolean, (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>] {
  const [busy, setBusy] = useState(false);
  return [busy, async (fn, ok) => {
    if (busy) return false; setBusy(true);
    try { await fn(); if (ok) toast.success(ok); return true; } catch (e) { why(e); return false; } finally { setBusy(false); await after(); }
  }];
}
const Loading = () => <div className="card"><div className="loading">A carregar…</div></div>;
/** Folha para imprimir ou guardar (cabeçalho da empresa, tabela e rodapé, como os outros documentos). */
const printSheet = async (a: { title: string; subtitle?: string; summary: [string, string][]; tables: { heading?: string; columns: string[]; rows: string[][] }[] }) => {
  try { await (await import('../pdf/printDoc')).printReportPdf(a); } catch { toast.error('Não foi possível gerar o documento.'); }
};

// ── EMERGÊNCIA (triagem de Manchester) ─────────────────────────
/** `max`: minutos que cada cor pode esperar pelo primeiro atendimento. */
const RISKS: Array<{ id: string; label: string; color: string; max: number }> = [
  { id: 'RED', label: 'Emergente', color: '#e5484d', max: 0 },
  { id: 'ORANGE', label: 'Muito urgente', color: '#f76b15', max: 10 },
  { id: 'YELLOW', label: 'Urgente', color: '#f5d90a', max: 60 },
  { id: 'GREEN', label: 'Pouco urgente', color: '#30a46c', max: 120 },
  { id: 'BLUE', label: 'Não urgente', color: '#0091ff', max: 240 },
];
const riskOf = (id: string) => RISKS.find((r) => r.id === id) ?? RISKS[3];
const TRIAGE_ST: Record<string, string> = { WAITING: 'Em espera', IN_CARE: 'Em atendimento', OBSERVATION: 'Em observação' };
const mins = (m: number) => (m < 60 ? `${Math.max(0, m)} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

export function EmergencyTab() {
  const [rows, load] = useRows<ClinicTriageRow>(() => api.clinic.emergency(), 0, 10_000);
  const [busy, act] = useAct(load);
  const [adding, setAdding] = useState(false); const [admit, setAdmit] = useState<ClinicTriageRow | null>(null);
  const go = async (r: ClinicTriageRow, status: string) => {
    if (status === 'DECEASED' && !(await confirmDialog({ title: 'Registar o óbito?', message: `${r.patient_name}. O episódio fecha-se e fica registado quem o escreveu.`, confirmLabel: 'Registar óbito', cancelLabel: 'Voltar', danger: true }))) return;
    if (status === 'DISCHARGED' && r.status === 'WAITING' && !(await confirmDialog({ title: 'Saiu sem ser atendido?', message: `${r.patient_name} sai da fila de emergência.`, confirmLabel: 'Tirar da fila', cancelLabel: 'Voltar' }))) return;
    await act(() => api.clinic.triageStatus(r.id, status), status === 'DISCHARGED' && r.status !== 'WAITING' ? `Alta dada a ${r.patient_name}.` : undefined);
  };
  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Fila de emergência</h3>
        <span className="spacer" />
        <button className="btn" onClick={() => setAdding(true)}><IconPlus size={16} /> Nova chegada</button>
      </div>
      {!rows ? <Loading /> : <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? <div className="empty" style={{ padding: 26 }}><p>Sem episódios de emergência ativos.</p></div>
          : rows.map((r) => {
            const risk = riskOf(r.risk), late = r.status === 'WAITING' && r.wait_min > risk.max;
            return (
              <div key={r.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                  <strong style={{ fontSize: 14 }}><span className="fx-dot" style={{ background: risk.color, marginRight: 8 }} />{r.patient_name}</strong>
                  <div className="muted" style={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>
                    {r.complaint || 'sem queixa registada'} · <span style={late ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>{r.status === 'WAITING' ? 'espera há' : 'chegou há'} {mins(r.wait_min)}{late && risk.max ? ` (máximo ${mins(risk.max)})` : ''}</span>
                    {r.professional ? ` · ${r.professional}` : ''}{r.room ? ` · sala ${r.room}` : ''}
                  </div>
                </div>
                <select className="vd-in" style={{ width: 'auto' }} aria-label={`Risco de ${r.patient_name}`} value={r.risk} disabled={busy} onChange={(e) => void act(() => api.clinic.triageStatus(r.id, r.status, e.target.value), 'Risco alterado.')}>
                  {RISKS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                <span className="pill off">{TRIAGE_ST[r.status] ?? r.status}</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {r.status === 'WAITING' ? <><button className="btn sm" disabled={busy} onClick={() => void go(r, 'IN_CARE')}>Atender</button><button className="btn sm ghost" disabled={busy} onClick={() => void go(r, 'DISCHARGED')}>Saiu</button></>
                    : <>{r.status === 'IN_CARE' ? <button className="btn sm ghost" disabled={busy} onClick={() => void go(r, 'OBSERVATION')}>Observação</button> : <button className="btn sm ghost" disabled={busy} onClick={() => void go(r, 'IN_CARE')}>Atender</button>}
                      <button className="btn sm ghost" disabled={busy} onClick={() => setAdmit(r)}>Internar</button><button className="btn sm" disabled={busy} onClick={() => void go(r, 'DISCHARGED')}>Alta</button><button className="btn sm ghost" disabled={busy} onClick={() => void go(r, 'DECEASED')}>Óbito</button></>}
                </div>
              </div>
            );
          })}
      </div>}
      {adding ? <TriageModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); void load(); }} /> : null}
      {admit ? <AdmitModal triage={admit} onClose={() => setAdmit(null)} onDone={() => { setAdmit(null); void load(); }} /> : null}
    </>
  );
}

function TriageModal({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [who, setWho] = useState<Person | null>(null);
  const [f, setF] = useState({ complaint: '', risk: 'GREEN', room: '', professional: '' });
  const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (!who) { toast.warning('Indique o paciente.'); return; }
    if (await act(() => api.clinic.triage({ patientId: who.id || undefined, patientName: who.id ? undefined : who.name, ...f }), 'Chegada registada na triagem.')) onDone();
  };
  return (
    <Modal title="Triagem — nova chegada" onClose={onClose}>
      <form id="tri-f" onSubmit={(e) => void save(e)}>
        <PatientPick value={who} onPick={setWho} free />
        <div className="field"><label htmlFor="tri-q">Queixa principal</label><input id="tri-q" maxLength={500} autoComplete="off" value={f.complaint} onChange={(e) => setF({ ...f, complaint: e.target.value })} placeholder="ex.: dor torácica" /></div>
        <fieldset className="field" style={{ border: 0, margin: '0 0 12px', padding: 0, minWidth: 0 }}><legend style={{ padding: 0, marginBottom: 6 }}>Classificação de risco (Manchester)</legend>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {RISKS.map((r) => (
              <button key={r.id} type="button" className="btn sm ghost" aria-pressed={f.risk === r.id} onClick={() => setF({ ...f, risk: r.id })}
                style={{ gap: 7, ...(f.risk === r.id ? { borderColor: r.color, boxShadow: `inset 0 0 0 1px ${r.color}`, fontWeight: 700 } : {}) }}>
                <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 99, background: r.color, flex: 'none' }} />{r.label}
              </button>
            ))}
          </div></fieldset>
        <div className="grid-2">
          <div className="field"><label htmlFor="tri-s">Sala (opcional)</label><input id="tri-s" maxLength={40} autoComplete="off" value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} /></div>
          <ProfessionalPick label="Profissional (opcional)" none="Por atribuir" value={f.professional} onChange={(v) => setF({ ...f, professional: v })} />
        </div>
      </form>
      <button type="submit" form="tri-f" className="btn lg block" disabled={busy}>{busy ? 'A registar…' : 'Registar chegada'}</button>
    </Modal>
  );
}

// ── INTERNAÇÃO (leitos) ────────────────────────────────────────
const WARDS: [string, string, string][] = [['ENFERMARIA', 'Enfermaria', 'bed'], ['UTI', 'UTI', 'heart'], ['ISOLAMENTO', 'Isolamento', 'barrier'], ['QUARTO', 'Quarto privado', 'door']];
const wardOf = (id: string) => WARDS.find((w) => w[0] === id) ?? WARDS[0];
const BED_LABEL: Record<string, string> = { FREE: 'Livre', OCCUPIED: 'Ocupado', CLEANING: 'Em limpeza', MAINTENANCE: 'Em manutenção', BLOCKED: 'Bloqueado' };
/** Quanto já soma o internamento: o dia começado conta, como na alta. */
const soFar = (b: ClinicBed): number => { const before = Number(b.accrued ?? 0), since = Date.parse(b.rate_since || b.admitted_at || ''); return before + Math.max(before ? 0 : 1, Math.ceil((Date.now() - (Number.isNaN(since) ? Date.now() : since)) / 86_400_000)) * Number(b.admitted_rate ?? b.daily_rate); };
const admissionAct = (a: { id: string; number: string; total: string | number; patient_id?: string | null; patient_name: string | null }): Act => ({
  title: `Internação ${a.number} — ${a.patient_name ?? 'Paciente'}`, gross: Number(a.total), patientId: a.patient_id ?? null, bill: (p) => api.clinic.invoiceAdmission(a.id, p),
});

export function BedsTab({ manager, ver, onPay }: TabProps) {
  const [beds, loadBeds] = useRows<ClinicBed>(() => api.clinic.beds(), ver);
  const [past, loadPast] = useRows<ClinicAdmission>(() => api.clinic.admissions(), ver);
  const load = async () => { await Promise.all([loadBeds(), loadPast()]); };
  const [busy, act] = useAct(load);
  const [form, setForm] = useState<ClinicBed | true | null>(null); const [admitting, setAdmitting] = useState<ClinicBed | null>(null); const [moving, setMoving] = useState<ClinicBed | null>(null);

  const discharge = async (b: ClinicBed, outcome: 'DISCHARGED' | 'DECEASED') => {
    const dead = outcome === 'DECEASED';
    if (!(await confirmDialog({ title: dead ? 'Registar o óbito?' : 'Dar alta?', message: `${b.admitted_patient}, leito ${b.code}. As diárias fecham-se agora (até aqui ${KZ(soFar(b))}) e o leito passa a limpeza.`, confirmLabel: dead ? 'Registar óbito' : 'Dar alta', cancelLabel: 'Voltar', danger: dead }))) return;
    let r: { days: number; total: number } | null = null;
    await act(async () => { r = await api.clinic.discharge(b.admission_id!, outcome); toast.success(`Internação fechada: ${r.days} diária${r.days === 1 ? '' : 's'}, ${KZ(r.total)}.`); });
    // Na alta, cobrar é o passo seguinte; quem fechar a janela encontra a internação em «Por faturar».
    const done = r as { days: number; total: number } | null;
    if (done && !dead && done.total > 0) onPay(admissionAct({ id: b.admission_id!, number: b.admission_number ?? b.code, total: done.total, patient_id: b.admitted_patient_id, patient_name: b.admitted_patient }));
  };
  const status = (b: ClinicBed, s: string, ok: string) => act(() => api.clinic.bedStatus(b.id, s), ok);
  const closed = (past ?? []).filter((a) => a.status !== 'ADMITTED');

  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Mapa de leitos</h3>
        <span className="spacer" />
        {manager ? <button className="btn ghost" onClick={() => setForm(true)}><IconPlus size={16} /> Novo leito</button> : null}
      </div>
      {!beds ? <Loading /> : beds.length === 0 ? (
        <div className="card"><div className="empty"><p>{manager ? 'Sem leitos. Crie o primeiro (ex.: ENF-01, UTI-01).' : 'Sem leitos. A gerência cria-os aqui.'}</p></div></div>
      ) : (
        <div className="pgrid">
          {beds.map((b) => {
            const occupied = !!b.admission_id, ward = wardOf(b.ward);
            const tone = occupied ? 'var(--warning)' : b.status === 'FREE' ? 'var(--success, #30a46c)' : 'var(--muted, #888)';
            return (
              <div key={b.id} className="pcard" style={{ textAlign: 'left' }}>
                <div className="thumb ui-thumb"><UiIcon e={ward[2]} size={24} /></div>
                <div className="pinfo">
                  <div className="pname"><span className="fx-dot" style={{ background: tone }} />{b.code} <span className="muted" style={{ fontWeight: 400 }}>· {ward[1]}{b.room ? ` · ${b.room}` : ''}</span></div>
                  {occupied ? <>
                    <div style={{ fontSize: 13.5, fontWeight: 600, overflowWrap: 'anywhere' }}>{b.admitted_patient}</div>
                    <div className="pcode">desde {fmtDT(b.admitted_at)}{b.admitted_by ? ` · ${b.admitted_by}` : ''} · até agora {KZ(soFar(b))}</div>
                  </> : <div className="pcode">{BED_LABEL[b.status] ?? b.status} · diária {KZ(b.daily_rate)}</div>}
                  <div className="pfoot" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                    {occupied ? <>
                      <button className="btn sm" disabled={busy} onClick={() => void discharge(b, 'DISCHARGED')}>Alta</button>
                      <button className="btn sm ghost" disabled={busy} onClick={() => setMoving(b)}>Mudar de leito</button>
                      <button className="btn sm ghost" disabled={busy} onClick={() => void discharge(b, 'DECEASED')}>Óbito</button>
                    </> : b.status === 'FREE' ? <>
                      <button className="btn sm" disabled={busy} onClick={() => setAdmitting(b)}>Internar</button>
                      <button className="btn sm ghost" disabled={busy} onClick={() => void status(b, 'MAINTENANCE', `Leito ${b.code} em manutenção.`)}>Manutenção</button>
                    </> : <button className="btn sm" disabled={busy} onClick={() => void status(b, 'FREE', `Leito ${b.code} livre.`)}>{b.status === 'CLEANING' ? 'Já está limpo' : 'Já está pronto'}</button>}
                    {manager && !occupied ? <button className="btn sm ghost" disabled={busy} onClick={() => setForm(b)}>Editar</button> : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {closed.length > 0 ? (
        <>
          <div className="content-head"><h3 style={{ margin: 0 }}>Internações fechadas</h3></div>
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {closed.slice(0, 50).map((a) => (
              <div key={a.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <strong style={{ fontSize: 13.5 }}>{a.number}</strong> <span className="muted">· {a.patient_name ?? '—'}</span>
                  <div className="muted" style={{ fontSize: 12 }}>{a.bed_label ?? '—'} · {a.status === 'DECEASED' ? 'óbito' : 'alta'} {fmtDT(a.discharged_at)}{a.days ? ` · ${a.days} diária${a.days === 1 ? '' : 's'}` : ''} · {KZ(a.total)}</div>
                </div>
                {a.billed ?? a.invoice_id ? <span className="pill on">Faturada</span>
                  : Number(a.total) > 0 ? <button className="btn sm" onClick={() => onPay(admissionAct(a))}>Faturar</button>
                  : <span className="muted" style={{ fontSize: 12 }}>sem valor</span>}
              </div>
            ))}
          </div>
        </>
      ) : null}
      {form ? <BedForm row={form === true ? null : form} onClose={() => setForm(null)} onDone={() => { setForm(null); void load(); }} /> : null}
      {admitting ? <AdmitModal bed={admitting} onClose={() => setAdmitting(null)} onDone={() => { setAdmitting(null); void load(); }} /> : null}
      {moving ? <MoveModal from={moving} free={(beds ?? []).filter((b) => b.status === 'FREE' && !b.admission_id)} onClose={() => setMoving(null)} onDone={() => { setMoving(null); void load(); }} /> : null}
    </>
  );
}

function BedForm({ row, onClose, onDone }: { row: ClinicBed | null; onClose(): void; onDone(): void }) {
  const [f, setF] = useState({ code: row?.code ?? '', ward: row?.ward ?? 'ENFERMARIA', room: row?.room ?? '', rate: row && Number(row.daily_rate) > 0 ? String(Number(row.daily_rate)) : '' });
  const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); const dto = { ward: f.ward, room: f.room.trim(), dailyRate: amount(f.rate) };
    if (await act(() => (row ? api.clinic.updateBed(row.id, dto) : api.clinic.createBed({ code: f.code.trim(), ...dto })), row ? 'Leito alterado.' : 'Leito criado.')) onDone();
  };
  const remove = async () => {
    if (!row || !(await confirmDialog({ title: `Retirar o leito ${row.code}?`, message: 'Deixa de aparecer no mapa. As internações antigas ficam guardadas.', confirmLabel: 'Retirar', cancelLabel: 'Voltar', danger: true }))) return;
    if (await act(() => api.clinic.updateBed(row.id, { isActive: false }), 'Leito retirado.')) onDone();
  };
  return (
    <Modal title={row ? `Leito ${row.code}` : 'Novo leito'} onClose={onClose}>
      <form id="bed-f" onSubmit={(e) => void save(e)}>
        <div className="grid-2">
          <div className="field"><label htmlFor="bed-c">Código</label><input id="bed-c" required maxLength={20} readOnly={!!row} autoComplete="off" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="ENF-01" /></div>
          <div className="field"><label htmlFor="bed-w">Ala</label><select id="bed-w" value={f.ward} onChange={(e) => setF({ ...f, ward: e.target.value })}>{WARDS.map((w) => <option key={w[0]} value={w[0]}>{w[1]}</option>)}</select></div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="bed-r">Sala/quarto (opcional)</label><input id="bed-r" maxLength={40} autoComplete="off" value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} /></div>
          <div className="field"><label htmlFor="bed-d">Diária (Kz, c/ IVA)</label><input id="bed-d" value={f.rate} onChange={(e) => setF({ ...f, rate: money(e.target.value) })} inputMode="decimal" autoComplete="off" placeholder="0" /></div>
        </div>
      </form>
      <button type="submit" form="bed-f" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : row ? 'Guardar' : 'Criar leito'}</button>
      {row ? <button type="button" className="btn ghost block" style={{ marginTop: 8 }} disabled={busy} onClick={() => void remove()}>Retirar este leito</button> : null}
    </Modal>
  );
}

/** Internar: do mapa (o leito já está escolhido) ou da emergência (o doente já está escolhido, falta o leito). */
function AdmitModal({ bed, triage, onClose, onDone }: { bed?: ClinicBed; triage?: ClinicTriageRow; onClose(): void; onDone(): void }) {
  const [who, setWho] = useState<Person | null>(triage ? { id: triage.patient_id ?? '', name: triage.patient_name } : null);
  const [free, setFree] = useState<ClinicBed[] | null>(bed ? [bed] : null);
  const [f, setF] = useState({ bedId: bed?.id ?? '', professional: triage?.professional ?? '', reason: triage?.complaint ?? '' });
  const [busy, act] = useAct(async () => undefined);
  useEffect(() => { if (!bed) api.clinic.beds().then((b) => setFree(b.filter((x) => x.status === 'FREE' && !x.admission_id))).catch((e) => { why(e); onClose(); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = free?.find((b) => b.id === f.bedId);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (!who) { toast.warning('Escolha o paciente.'); return; }
    if (await act(async () => { const r = await api.clinic.admit({ patientId: who.id || undefined, patientName: who.id ? undefined : who.name, bedId: f.bedId, triageId: triage?.id, professional: f.professional, reason: f.reason }); toast.success(`Internação ${r.number}: leito ${chosen?.code} ocupado.`); })) onDone();
  };
  return (
    <Modal title={bed ? `Internar — leito ${bed.code}` : `Internar ${triage?.patient_name ?? ''}`} onClose={onClose}>
      {!free ? <div className="loading">A ver os leitos livres…</div> : free.length === 0 ? <div className="empty"><p>Não há leitos livres. Em «Internação» veja se algum já está limpo.</p></div> : <>
        <form id="adm-f" onSubmit={(e) => void save(e)}>
          {triage ? null : <PatientPick value={who} onPick={setWho} />}
          {bed ? null : <div className="field"><label htmlFor="adm-b">Leito</label><select id="adm-b" required value={f.bedId} onChange={(e) => setF({ ...f, bedId: e.target.value })}><option value="">— escolher —</option>{free.map((b) => <option key={b.id} value={b.id}>{b.code} · {wardOf(b.ward)[1]} · {KZ(b.daily_rate)}/dia</option>)}</select></div>}
          <ProfessionalPick label="Médico responsável" none="Por atribuir" only={['MEDICO']} value={f.professional} onChange={(v) => setF({ ...f, professional: v })} />
          <div className="field"><label htmlFor="adm-r">Motivo / diagnóstico</label><input id="adm-r" maxLength={500} autoComplete="off" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
          {chosen ? <p className="muted" style={{ fontSize: 12.5 }}>Diária: <strong>{KZ(chosen.daily_rate)}</strong>. Fica este preço até à alta, mesmo que o do leito mude.</p> : null}
        </form>
        <button type="submit" form="adm-f" className="btn lg block" disabled={busy}>{busy ? 'A internar…' : 'Internar paciente'}</button>
      </>}
    </Modal>
  );
}

function MoveModal({ from, free, onClose, onDone }: { from: ClinicBed; free: ClinicBed[]; onClose(): void; onDone(): void }) {
  const [bedId, setBedId] = useState(''); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await act(async () => { const r = await api.clinic.transferBed(from.admission_id!, bedId); toast.success(`${from.admitted_patient} passou para ${r.bedLabel}.`); })) onDone(); };
  return (
    <Modal title={`Mudar ${from.admitted_patient} de leito`} onClose={onClose}>
      {free.length === 0 ? <div className="empty"><p>Não há outro leito livre.</p></div> : <>
        <form id="mov-f" onSubmit={(e) => void save(e)}>
          <div className="field"><label htmlFor="mov-b">Do {from.code} para</label><select id="mov-b" required value={bedId} onChange={(e) => setBedId(e.target.value)}><option value="">— escolher —</option>{free.map((b) => <option key={b.id} value={b.id}>{b.code} · {wardOf(b.ward)[1]} · {KZ(b.daily_rate)}/dia</option>)}</select></div>
          <p className="muted" style={{ fontSize: 12.5 }}>Os dias já passados ficam ao preço do leito {from.code}; daqui em diante conta o preço do novo. O {from.code} passa a limpeza.</p>
        </form>
        <button type="submit" form="mov-f" className="btn lg block" disabled={busy}>{busy ? 'A mudar…' : 'Mudar de leito'}</button>
      </>}
    </Modal>
  );
}

// ── RECEITAS MÉDICAS (a farmácia dispensa por validade) ────────
const RX_LABEL: Record<string, string> = { ISSUED: 'Por dispensar', DISPENSED: 'Dispensada', CANCELLED: 'Cancelada' };
const owesRx = (r: ClinicPrescriptionRow) => r.status === 'DISPENSED' && !!r.has_billable && !r.invoice_id;
const rxLine = (it: { dosage: string | null; posology: string | null; route: string | null; duration: string | null }) => [it.dosage, it.posology, it.route, it.duration].filter(Boolean).join(' · ');
const printRx = (d: ClinicPrescriptionDetail) => {
  const p = d.prescription; const extra = (l: string, v: string | null | undefined): [string, string][] => (v ? [[l, v]] : []);
  return printSheet({ title: `Receita médica ${p.number}`, summary: [['Paciente', p.patient_name ?? '—'], ...extra('Nascimento', p.birth_date ? fmtDay(p.birth_date.slice(0, 10)) : null), ...extra('Alergias', p.allergies), ['Médico', p.professional ?? '—'], ...extra('Especialidade', p.specialty), ...extra('N.º da ordem', p.license_number), ['Data', fmtDT(p.issued_at)], ...extra('Notas', p.notes)],
    tables: [{ columns: ['Medicamento', 'Dose', 'Como tomar', 'Via', 'Duração', 'Qtd.'], rows: d.items.map((i) => [i.medication, i.dosage ?? '', i.posology ?? '', i.route ?? '', i.duration ?? '', String(Number(i.quantity))]) }] });
};

export function PrescriptionsTab({ manager, ver, onPay }: TabProps) {
  const [rows, load] = useRows<ClinicPrescriptionRow>(() => api.clinic.prescriptions(), ver);
  const [busy, act] = useAct(load);
  const [show, setShow] = useState<'' | 'ISSUED' | 'OWED'>(''); const [creating, setCreating] = useState(false); const [d, setD] = useState<ClinicPrescriptionDetail | null>(null);
  const open = async (id: string) => { try { setD(await api.clinic.prescription(id)); } catch (e) { why(e); } };
  const rxAct = (x: ClinicPrescriptionDetail): Act => ({ title: `Receita ${x.prescription.number}`, gross: x.total ?? 0, patientId: x.prescription.patient_id, phone: x.prescription.patient_phone, noCover: true, bill: (p) => api.clinic.invoicePrescription(x.prescription.id, p) });
  const dispense = async () => {
    if (!d || !(await confirmDialog({ title: `Dispensar a receita ${d.prescription.number}?`, message: 'Os medicamentos saem do stock da farmácia, primeiro os que acabam a validade mais cedo.', confirmLabel: 'Dispensar', cancelLabel: 'Voltar' }))) return;
    if (await act(() => api.clinic.dispense(d.prescription.id), 'Receita dispensada.')) { setD(null); if ((d.total ?? 0) > 0) onPay(rxAct(d)); }
  };
  const cancel = async () => {
    if (!d || !(await confirmDialog({ title: `Cancelar a receita ${d.prescription.number}?`, message: 'A farmácia deixa de a poder dispensar.', confirmLabel: 'Cancelar receita', cancelLabel: 'Voltar', danger: true }))) return;
    if (await act(() => api.clinic.cancelPrescription(d.prescription.id), 'Receita cancelada.')) setD(null);
  };
  const list = (rows ?? []).filter((r) => (show === 'ISSUED' ? r.status === 'ISSUED' : show === 'OWED' ? owesRx(r) : true));
  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Receitas médicas</h3>
        <span className="spacer" />
        <button className="btn" onClick={() => setCreating(true)}><IconPlus size={16} /> Nova receita</button>
      </div>
      {rows?.length ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {([['', 'Todas'], ['ISSUED', 'Por dispensar'], ['OWED', 'Por faturar']] as const).map(([k, l]) => <button key={k} className={`chip${show === k ? ' active' : ''}`} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}
      </div> : null}
      {!rows ? <Loading /> : <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {list.length === 0 ? <div className="empty" style={{ padding: 26 }}><p>{rows.length ? 'Nenhuma receita nesta lista.' : 'Sem receitas. Emita a primeira.'}</p></div>
          : list.map((r) => (
            <button key={r.id} type="button" className="list-row rc-open" style={{ width: '100%', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }} onClick={() => void open(r.id)}>
              <span style={{ flex: '1 1 200px', minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>{r.number}</strong> <span className="muted">· {r.patient_name ?? '—'}</span>
                <span className="muted" style={{ fontSize: 12, display: 'block' }}>{r.professional ?? '—'} · {r.item_count} medicamento{r.item_count === 1 ? '' : 's'} · {fmtDT(r.issued_at)}</span>
              </span>
              <span className={`pill ${r.status === 'DISPENSED' ? 'on' : 'off'}`}>{RX_LABEL[r.status] ?? r.status}</span>
              {r.status === 'DISPENSED' && r.invoice_id ? <span className="pill on">Faturada</span> : owesRx(r) ? <span className="pill off">Por faturar</span> : null}
            </button>
          ))}
      </div>}
      {creating ? <NewPrescriptionModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); void load(); }} /> : null}
      {d ? (
        <Modal title={`Receita ${d.prescription.number}`} onClose={() => setD(null)}>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>{d.prescription.patient_name ?? '—'} · {d.prescription.professional ?? '—'} · {RX_LABEL[d.prescription.status] ?? d.prescription.status}</p>
          {d.prescription.allergies ? <p style={{ color: 'var(--danger)', fontWeight: 600, fontSize: 13, marginTop: 0 }}>Alergias: {d.prescription.allergies}</p> : null}
          <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 12 }}>
            {d.items.map((it) => {
              const short = d.prescription.status === 'ISSUED' && !!it.product_code && Number(it.product_stock ?? 0) < Number(it.quantity);
              return (
                <div key={it.id} className="list-row" style={{ padding: '9px 14px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ fontSize: 13.5 }}>{it.medication}</strong>
                    <div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{rxLine(it) || 'sem posologia'}{it.product_code ? '' : ' · compra-se fora'}</div>
                    {short ? <div style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 600 }}>Só há {Number(it.product_stock ?? 0)} em stock</div> : null}
                  </div>
                  <span className="muted" style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{Number(it.quantity)} un</span>
                </div>
              );
            })}
          </div>
          {d.prescription.notes ? <p className="muted" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{d.prescription.notes}</p> : null}
          {d.prescription.status === 'ISSUED' ? <button className="btn lg block" disabled={busy} onClick={() => void dispense()}>{busy ? 'A dispensar…' : 'Dispensar na farmácia'}</button>
            : d.prescription.status === 'DISPENSED' ? (d.prescription.invoice_id ? <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>Receita faturada.</p>
              : (d.total ?? 0) > 0 ? <button className="btn lg block" onClick={() => { const a = rxAct(d); setD(null); onPay(a); }}>Faturar {KZ(d.total ?? 0)}</button>
              : <p className="muted" style={{ fontSize: 12.5, textAlign: 'center' }}>Nada a faturar: os medicamentos compram-se fora ou não têm preço.</p>) : null}
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button className="btn ghost" style={{ flex: 1 }} onClick={() => void printRx(d)}>Imprimir receita</button>
            {manager && d.prescription.status === 'ISSUED' ? <button className="btn ghost" style={{ flex: 1 }} disabled={busy} onClick={() => void cancel()}>Cancelar receita</button> : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

interface RxItemDraft { key: number; productId?: string; medication: string; dosage: string; posology: string; route: string; duration: string; quantity: string }

function NewPrescriptionModal({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [who, setWho] = useState<Person | null>(null); const [professional, setProfessional] = useState('');
  const [items, setItems] = useState<RxItemDraft[]>([]); const [notes, setNotes] = useState('');
  const [q, setQ] = useState(''); const [meds, setMeds] = useState<ClinicMedication[] | null>(null); const [busy, setBusy] = useState(false);
  /** O paciente é alérgico a alguma coisa do que se receitou: quem decide é o médico. */
  const [allergy, setAllergy] = useState<string | null>(null);
  const t = q.trim();
  useEffect(() => {
    if (t.length < 2) { setMeds(null); return undefined; } let alive = true;
    const h = window.setTimeout(() => { api.clinic.medications(t).then((r) => { if (alive) setMeds(r); }).catch((e) => { if (alive) why(e, 'Não foi possível procurar.'); }); }, 300);
    return () => { alive = false; window.clearTimeout(h); };
  }, [t]);
  const add = (medication: string, productId?: string) => {
    if (productId && items.some((i) => i.productId === productId)) { toast.info('Esse medicamento já está na receita.'); return; }
    setItems([...items, { key: Date.now(), productId, medication, dosage: '', posology: '', route: 'Oral', duration: '', quantity: '1' }]); setQ(''); setMeds(null); setAllergy(null);
  };
  const patch = (k: number, p: Partial<RxItemDraft>) => setItems(items.map((x) => (x.key === k ? { ...x, ...p } : x)));
  const save = async (allergyOk: boolean) => {
    if (busy) return; if (!who) { toast.warning('Escolha o paciente.'); return; } if (!items.length) { toast.warning('Junte pelo menos um medicamento.'); return; }
    setBusy(true); setAllergy(null);
    try {
      const r = await api.clinic.createPrescription({ patientId: who.id || undefined, patientName: who.id ? undefined : who.name, professional, notes, allergyOk, items: items.map(({ key: _k, quantity, ...i }) => ({ ...i, quantity: Number(quantity) || 1 })) });
      toast.success(`Receita ${r.number} emitida.`); onDone();
    } catch (e) { if (e instanceof ApiError && e.status === 409 && (e.data as { code?: string } | undefined)?.code === 'ALLERGY') setAllergy(e.message); else why(e, 'Falha ao emitir.'); } finally { setBusy(false); }
  };
  const F: [keyof RxItemDraft, string, string, number, number][] = [['dosage', 'Dose', '500 mg', 80, 110], ['posology', 'Como tomar', '1 de 8 em 8 horas', 200, 160], ['route', 'Via', 'Oral', 40, 80], ['duration', 'Duração', '7 dias', 60, 90]];
  return (
    <Modal title="Nova receita médica" onClose={onClose}>
      <PatientPick value={who} onPick={(p) => { setWho(p); setAllergy(null); }} />
      <ProfessionalPick label="Médico" none="— escolher —" only={['MEDICO']} value={professional} onChange={setProfessional} />
      <div className="card" style={{ padding: '2px 12px', marginBottom: 8 }}>
        <div className="row"><IconSearch size={18} /><input type="search" aria-label="Procurar medicamento" autoComplete="off" style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none', padding: '10px 0', color: 'var(--text)' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Procurar medicamento na farmácia…" /></div>
      </div>
      {meds ? <ul className="payf-l" style={{ marginBottom: 10 }} aria-label="Medicamentos encontrados">
        {meds.slice(0, 8).map((m) => <li key={m.id}><button type="button" onClick={() => add(m.name, m.id)}><strong>{m.name}</strong><span>{m.active_ingredient ? `${m.active_ingredient} · ` : ''}{Number(m.stock_qty) > 0 ? `${Number(m.stock_qty)} em stock` : 'esgotado'}{m.next_expiry ? ` · validade ${fmtDay(m.next_expiry.slice(0, 10))}` : ''}{m.requires_prescription ? ' · só com receita' : ''}</span></button></li>)}
        <li><button type="button" onClick={() => add(t)}><strong>Escrever «{t}»</strong><span>compra-se fora, não sai do stock</span></button></li>
      </ul> : null}
      <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 12 }}>
        {items.length === 0 ? <div className="empty" style={{ padding: 14 }}><p>Sem medicamentos. Procure acima.</p></div>
          : items.map((it) => (
            <div key={it.key} className="list-row" style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
              <div style={{ flexBasis: '100%', display: 'flex', alignItems: 'center', gap: 8 }}><strong style={{ fontSize: 13.5, flex: 1, minWidth: 0 }}>{it.medication}{it.productId ? '' : ' (compra-se fora)'}</strong><button type="button" className="btn sm ghost" onClick={() => { setItems(items.filter((x) => x.key !== it.key)); setAllergy(null); }}>Tirar</button></div>
              {F.map(([k, l, ph, max, w]) => <label key={k} className="vd-f" style={{ flex: `1 1 ${w}px`, minWidth: 0 }}><span>{l}</span><input autoComplete="off" maxLength={max} value={String(it[k])} placeholder={ph} onChange={(e) => patch(it.key, { [k]: e.target.value })} /></label>)}
              <label className="vd-f" style={{ flex: '0 1 80px', minWidth: 0 }}><span>Qtd.</span><input inputMode="numeric" autoComplete="off" value={it.quantity} onChange={(e) => patch(it.key, { quantity: e.target.value.replace(/[^\d]/g, '').slice(0, 4) })} /></label>
            </div>
          ))}
      </div>
      <div className="field"><label htmlFor="rx-n">Notas (opcional)</label><input id="rx-n" maxLength={1000} autoComplete="off" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      {allergy ? <div role="alert" style={{ marginBottom: 12 }}><p className="payf-e" style={{ marginBottom: 8 }}>{allergy}</p><button type="button" className="btn ghost" disabled={busy} onClick={() => void save(true)}>Receitar na mesma</button></div> : null}
      <button type="button" className="btn lg block" onClick={() => void save(false)} disabled={busy}>{busy ? 'A emitir…' : 'Emitir receita'}</button>
    </Modal>
  );
}

// ── PROFISSIONAIS DE SAÚDE ─────────────────────────────────────
const CAT_LABEL: Record<string, string> = {
  MEDICO: 'Médico', ENFERMEIRO: 'Enfermeiro', TECNICO: 'Técnico', RECECAO: 'Receção',
  LABORATORIO: 'Laboratório', FARMACIA: 'Farmácia', ADMIN: 'Administração', OUTRO: 'Outro',
};

export function ProfessionalsTab({ manager }: { manager: boolean }) {
  const [rows, load] = useRows<ClinicProfessional>(() => api.clinic.professionals());
  const [busy, act] = useAct(load); const [form, setForm] = useState<ClinicProfessional | true | null>(null);
  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Profissionais de saúde</h3>
        <span className="spacer" />
        {manager ? <button className="btn" onClick={() => setForm(true)}><IconPlus size={16} /> Novo profissional</button> : null}
      </div>
      {!rows ? <Loading /> : <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? <div className="empty" style={{ padding: 26 }}><p>Sem profissionais registados.</p></div>
          : rows.map((p) => (
            <div key={p.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
                <div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                  {CAT_LABEL[p.category] ?? p.category}
                  {p.specialty ? ` · ${p.specialty}` : ''}{p.license_number ? ` · n.º da ordem ${p.license_number}` : ''}
                  {p.office ? ` · consultório ${p.office}` : ''}{p.schedule ? ` · ${p.schedule}` : ''}
                </div>
              </div>
              {p.category === 'MEDICO' ? (manager ? <button className={`btn sm ${p.on_call ? '' : 'ghost'}`} aria-pressed={p.on_call} disabled={busy} onClick={() => void act(() => api.clinic.updateProfessional(p.id, { onCall: !p.on_call }))}>{p.on_call ? 'De plantão' : 'Fora de plantão'}</button>
                : <span className={`pill ${p.on_call ? 'on' : ''}`}>{p.on_call ? 'De plantão' : 'Fora de plantão'}</span>) : null}
              {manager ? <button className="btn sm ghost" onClick={() => setForm(p)}>Editar</button> : null}
            </div>
          ))}
      </div>}
      {form ? <ProfessionalForm row={form === true ? null : form} onClose={() => setForm(null)} onDone={() => { setForm(null); void load(); }} /> : null}
    </>
  );
}

function ProfessionalForm({ row, onClose, onDone }: { row: ClinicProfessional | null; onClose(): void; onDone(): void }) {
  const [f, setF] = useState({ name: row?.name ?? '', category: row?.category ?? 'MEDICO', licenseNumber: row?.license_number ?? '', specialty: row?.specialty ?? '', office: row?.office ?? '', schedule: row?.schedule ?? '', userId: row?.user_id ?? '' });
  const [busy, act] = useAct(async () => undefined);
  // Conta de acesso: liga o profissional a um funcionário — é isso que lhe dá acesso
  // aos dados clínicos (prontuário, receitas). Sem ligação, não entra no sistema.
  const [users, setUsers] = useState<{ id: string; name: string; email: string }[]>([]);
  useEffect(() => { api.staff.listUsers().then((u) => setUsers(u.filter((x) => x.is_active))).catch(() => undefined); }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); const dto = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]));
    if (await act(() => (row ? api.clinic.updateProfessional(row.id, dto) : api.clinic.createProfessional(Object.fromEntries(Object.entries(dto).filter(([, v]) => v)))), row ? 'Profissional alterado.' : 'Profissional registado.')) onDone();
  };
  const remove = async () => {
    if (!row || !(await confirmDialog({ title: `Retirar ${row.name}?`, message: 'Deixa de aparecer nas listas e de ver os dados clínicos. As consultas e receitas antigas mantêm o nome.', confirmLabel: 'Retirar', cancelLabel: 'Voltar', danger: true }))) return;
    if (await act(() => api.clinic.updateProfessional(row.id, { isActive: false }), 'Profissional retirado.')) onDone();
  };
  const text = (k: keyof typeof f, label: string, max: number, ph = '') => <div className="field"><label htmlFor={`pf-${k}`}>{label}</label><input id={`pf-${k}`} maxLength={max} autoComplete="off" value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  return (
    <Modal title={row ? row.name : 'Novo profissional'} onClose={onClose}>
      <form id="pf-f" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="pf-name">Nome</label><input id="pf-name" required maxLength={120} autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="grid-2">
          <div className="field"><label htmlFor="pf-cat">Categoria</label><select id="pf-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CAT_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></div>
          {text('licenseNumber', 'N.º da ordem / carteira', 40)}
        </div>
        <div className="grid-2">{text('specialty', 'Especialidade', 80, 'ex.: Pediatria')}{text('office', 'Consultório', 40, 'ex.: 2')}</div>
        {text('schedule', 'Horário', 120, 'ex.: 2.ª a 6.ª, 08h às 16h')}
        <div className="field"><label htmlFor="prof-user">Conta de acesso (funcionário)</label>
          <select id="prof-user" value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
            <option value="">— Sem conta (não entra no sistema) —</option>
            {f.userId && !users.some((u) => u.id === f.userId) ? <option value={f.userId}>Conta atual</option> : null}
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.email}</option>)}
          </select>
          <small className="muted">Médicos, enfermeiros, técnicos, laboratório e farmácia com conta ligada veem os dados clínicos. Quando houver pelo menos um profissional ligado, a receção e o caixa deixam de ver prontuários, notas e receitas.</small>
        </div>
      </form>
      <button type="submit" form="pf-f" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : row ? 'Guardar' : 'Registar profissional'}</button>
      {row ? <button type="button" className="btn ghost block" style={{ marginTop: 8 }} disabled={busy} onClick={() => void remove()}>Retirar da equipa</button> : null}
    </Modal>
  );
}

// ── EXAMES ─────────────────────────────────────────────────────
const EXAM_LABEL: Record<string, string> = { REQUESTED: 'Pedido', COLLECTED: 'Colhido', IN_LAB: 'No laboratório', DONE: 'Concluído', DELIVERED: 'Entregue', CANCELLED: 'Cancelado' };
const EXAM_NEXT: Record<string, { id: string; label: string }> = {
  REQUESTED: { id: 'COLLECTED', label: 'Colher' }, COLLECTED: { id: 'IN_LAB', label: 'Enviar ao lab.' },
  IN_LAB: { id: 'DONE', label: 'Concluir' }, DONE: { id: 'DELIVERED', label: 'Entregar' },
};
const examAct = (r: ClinicExamRow): Act => ({ title: `${r.exam_type} — ${r.patient_name ?? 'Paciente'}`, gross: Number(r.fee), patientId: r.patient_id ?? null, bill: (p) => api.clinic.invoiceExam(r.id, p) });

export function ExamsTab({ ver, onPay }: Pick<TabProps, 'ver' | 'onPay'>) {
  const [rows, load] = useRows<ClinicExamRow>(() => api.clinic.exams(), ver);
  const [busy, act] = useAct(load); const [creating, setCreating] = useState(false); const [result, setResult] = useState<ClinicExamRow | null>(null); const [price, setPrice] = useState<ClinicExamRow | null>(null);
  const advance = async (r: ClinicExamRow) => { const next = EXAM_NEXT[r.status]; if (!next) return; if (next.id === 'DONE') { setResult(r); return; } await act(() => api.clinic.updateExam(r.id, { status: next.id })); };
  const cancel = async (r: ClinicExamRow) => { if (await confirmDialog({ title: 'Cancelar o exame?', message: `${r.exam_type}, ${r.patient_name ?? 'paciente'}.`, confirmLabel: 'Cancelar exame', cancelLabel: 'Voltar', danger: true })) await act(() => api.clinic.updateExam(r.id, { status: 'CANCELLED' }), 'Exame cancelado.'); };
  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Exames</h3>
        <span className="spacer" />
        <button className="btn" onClick={() => setCreating(true)}><IconPlus size={16} /> Pedir exame</button>
      </div>
      {!rows ? <Loading /> : <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? <div className="empty" style={{ padding: 26 }}><p>Sem exames.</p></div>
          : rows.map((r) => {
            const done = r.status === 'DONE' || r.status === 'DELIVERED', off = r.status === 'CANCELLED';
            return (
              <div key={r.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <strong style={{ fontSize: 13.5 }}>{r.exam_type}</strong> <span className="muted">· {r.patient_name ?? '—'}</span>
                  <div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{r.requested_by ? `pedido por ${r.requested_by} · ` : ''}{fmtDT(r.requested_at)}{Number(r.fee) > 0 ? ` · ${KZ(r.fee)}` : ' · sem preço'}{r.result_text ? ` · ${r.result_text.slice(0, 60)}${r.result_text.length > 60 ? '…' : ''}` : ''}</div>
                </div>
                <span className={`pill ${done ? 'on' : off ? '' : 'off'}`}>{EXAM_LABEL[r.status] ?? r.status}</span>
                {off ? null : <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {EXAM_NEXT[r.status] ? <button className="btn sm ghost" disabled={busy} onClick={() => void advance(r)}>{EXAM_NEXT[r.status].label}</button> : null}
                  {done ? <button className="btn sm ghost" onClick={() => setResult(r)}>Resultado</button> : null}
                  {r.billed ?? r.invoice_id ? <span className="pill on">Faturado</span> : Number(r.fee) > 0 ? <button className="btn sm" onClick={() => onPay(examAct(r))}>Faturar</button> : <button className="btn sm ghost" onClick={() => setPrice(r)}>Pôr preço</button>}
                  {!done && !(r.billed ?? r.invoice_id) && r.status !== 'IN_LAB' ? <button className="btn sm ghost" disabled={busy} onClick={() => void cancel(r)}>Cancelar</button> : null}
                </div>}
              </div>
            );
          })}
      </div>}
      {creating ? <NewExamModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); void load(); }} /> : null}
      {result ? <ExamResultModal row={result} onClose={() => setResult(null)} onDone={() => { setResult(null); void load(); }} /> : null}
      {price ? <ExamPriceModal row={price} onClose={() => setPrice(null)} onDone={() => { setPrice(null); void load(); }} /> : null}
    </>
  );
}

/** Escrever o resultado (conclui o exame) ou ver, corrigir e imprimir o que já está escrito. */
function ExamResultModal({ row, onClose, onDone }: { row: ClinicExamRow; onClose(): void; onDone(): void }) {
  const done = row.status === 'DONE' || row.status === 'DELIVERED'; const [text, setText] = useState(row.result_text ?? ''); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await act(() => api.clinic.updateExam(row.id, { status: done ? row.status : 'DONE', resultText: text.trim() }), done ? 'Resultado guardado.' : 'Exame concluído.')) onDone(); };
  return (
    <Modal title={`${row.exam_type} — ${row.patient_name ?? 'Paciente'}`} onClose={onClose}>
      <form id="ex-r" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="ex-t">Resultado / laudo</label><textarea id="ex-t" rows={9} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} style={{ width: '100%', resize: 'vertical' }} />{done ? null : <small className="muted">Pode concluir já e escrever o resultado depois.</small>}</div>
      </form>
      <button type="submit" form="ex-r" className="btn lg block" disabled={busy || (done && text.trim() === (row.result_text ?? ''))}>{busy ? 'A guardar…' : done ? 'Guardar resultado' : 'Concluir exame'}</button>
      {done && row.result_text ? <button type="button" className="btn ghost block" style={{ marginTop: 8 }} onClick={() => void printSheet({ title: `Resultado — ${row.exam_type}`, summary: [['Paciente', row.patient_name ?? '—'], ['Pedido por', row.requested_by ?? '—'], ['Data do pedido', fmtDT(row.requested_at)], ['Concluído', fmtDT(row.done_at)]], tables: [{ columns: ['Resultado'], rows: row.result_text!.split(/\n+/).filter((l) => l.trim()).map((l) => [l]) }] })}>Imprimir resultado</button> : null}
    </Modal>
  );
}

function ExamPriceModal({ row, onClose, onDone }: { row: ClinicExamRow; onClose(): void; onDone(): void }) {
  const [v, setV] = useState(''); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await act(() => api.clinic.updateExam(row.id, { fee: amount(v) }), 'Preço guardado.')) onDone(); };
  return (
    <Modal title={row.exam_type} onClose={onClose}>
      <form id="ex-p" onSubmit={(e) => void save(e)}><div className="field"><label htmlFor="ex-v">Preço (Kz, c/ IVA)</label><input id="ex-v" autoFocus value={v} inputMode="decimal" autoComplete="off" onChange={(e) => setV(money(e.target.value))} /></div></form>
      <button type="submit" form="ex-p" className="btn lg block" disabled={busy || amount(v) <= 0}>{busy ? 'A guardar…' : 'Guardar'}</button>
    </Modal>
  );
}

function NewExamModal({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [who, setWho] = useState<Person | null>(null); const [f, setF] = useState({ examType: '', requestedBy: '', fee: '' }); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (!who) { toast.warning('Escolha o paciente.'); return; }
    if (await act(() => api.clinic.requestExam({ patientId: who.id || undefined, patientName: who.id ? undefined : who.name, examType: f.examType.trim(), requestedBy: f.requestedBy, fee: amount(f.fee) }), 'Exame pedido.')) onDone();
  };
  return (
    <Modal title="Pedir exame" onClose={onClose}>
      <form id="ex-n" onSubmit={(e) => void save(e)}>
        <PatientPick value={who} onPick={setWho} />
        <div className="field"><label htmlFor="en-t">Tipo de exame</label><input id="en-t" required maxLength={160} autoComplete="off" value={f.examType} onChange={(e) => setF({ ...f, examType: e.target.value })} placeholder="ex.: Hemograma completo, raio-X ao tórax" /></div>
        <div className="grid-2">
          <ProfessionalPick label="Pedido por" none="— escolher —" value={f.requestedBy} onChange={(v) => setF({ ...f, requestedBy: v })} />
          <div className="field"><label htmlFor="en-v">Preço (Kz, c/ IVA)</label><input id="en-v" value={f.fee} onChange={(e) => setF({ ...f, fee: money(e.target.value) })} inputMode="decimal" autoComplete="off" placeholder="0" /></div>
        </div>
      </form>
      <button type="submit" form="ex-n" className="btn lg block" disabled={busy}>{busy ? 'A pedir…' : 'Pedir exame'}</button>
    </Modal>
  );
}

// ── CONVÉNIOS / SEGUROS ────────────────────────────────────────
const CLAIM_ST: Record<string, string> = { PENDING: 'Por faturar', SUBMITTED: 'À espera de pagamento', PAID: 'Recebido', REJECTED: 'Recusado', PATIENT: 'Pago pelo paciente' };
const ACT_L: Record<string, string> = { CONSULTATION: 'Consulta', EXAM: 'Exame', ADMISSION: 'Internação', PRESCRIPTION: 'Receita' };
const METHODS: [string, string][] = [['TRANSFER', 'Transferência'], ['CARD', 'Multicaixa (TPA)'], ['EXPRESS', 'Multicaixa Express'], ['REFERENCE', 'Referência'], ['CASH', 'Numerário']];
const isOpen = (c: ClinicClaim) => c.status !== 'PAID' && c.status !== 'PATIENT';

export function InsurersTab({ manager, ver, onPay }: TabProps) {
  const [insurers, loadI] = useRows<ClinicInsurer>(() => api.clinic.insurers(), ver); const [claims, loadC] = useRows<ClinicClaim>(() => api.clinic.claims(), ver);
  const load = async () => { await Promise.all([loadI(), loadC()]); }; const [busy, act] = useAct(load);
  const [form, setForm] = useState<ClinicInsurer | true | null>(null); const [assign, setAssign] = useState(false); const [all, setAll] = useState(false);
  const [paid, setPaid] = useState<ClinicClaim | null>(null); const [bill, setBill] = useState<{ i: ClinicInsurer; n: number; total: number } | null>(null);
  const sum = (f: (c: ClinicClaim) => boolean) => (claims ?? []).filter(f).reduce((s, c) => s + Number(c.covered), 0);
  const shown = (claims ?? []).filter((c) => all || isOpen(c));
  const refuse = async (c: ClinicClaim) => { if (await confirmDialog({ title: `${c.insurer_name} recusou?`, message: `${KZ(c.covered)} de ${c.patient_name ?? 'paciente'} deixam de ser pedidos ao convénio. Depois pode cobrar esse valor ao paciente.`, confirmLabel: 'Marcar como recusado', cancelLabel: 'Voltar', danger: true })) await act(() => api.clinic.claimStatus(c.id, 'REJECTED'), 'Marcado como recusado.'); };
  return (
    <>
      <div className="content-head" style={{ marginTop: 0 }}>
        <h3 style={{ margin: 0 }}>Convénios e seguros</h3>
        <span className="spacer" />
        <button className="btn ghost" disabled={!insurers?.length} onClick={() => setAssign(true)}>Convénio de um paciente</button>
        {manager ? <button className="btn" onClick={() => setForm(true)}><IconPlus size={16} /> Novo convénio</button> : null}
      </div>
      {!insurers || !claims ? <Loading /> : <>
        <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          {([['Convénios ativos', String(insurers.length)], ['Por faturar aos convénios', KZ(sum((c) => c.status === 'PENDING'))], ['Faturado, à espera', KZ(sum((c) => c.status === 'SUBMITTED'))]] as const).map(([l, v]) => <div key={l} className="card" style={{ padding: '12px 14px' }}><div className="muted" style={{ fontSize: 12.5 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 800 }}>{v}</div></div>)}
        </div>
        <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 14 }}>
          {insurers.length === 0 ? <div className="empty" style={{ padding: 22 }}><p>Sem convénios. Registe o primeiro (ex.: ENSA Saúde, 80%).</p></div>
            : insurers.map((i) => {
              const mine = claims.filter((c) => c.insurer_id === i.id && c.status === 'PENDING'), total = mine.reduce((s, c) => s + Number(c.covered), 0);
              return (
                <div key={i.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <strong style={{ fontSize: 13.5 }}>{i.name}</strong>{i.plan ? <span className="muted"> · {i.plan}</span> : null}
                    <div className="muted" style={{ fontSize: 12 }}>cobre {Number(i.coverage_pct)}% · {i.nif ? `NIF ${i.nif}` : 'falta o NIF'}{total > 0 ? ` · ${KZ(total)} por faturar` : ''}</div>
                  </div>
                  {manager && total > 0 ? <button className="btn sm" disabled={busy} onClick={() => { if (i.nif) setBill({ i, n: mine.length, total }); else { toast.warning('Escreva primeiro o NIF: a fatura sai em nome do convénio.'); setForm(i); } }}>Faturar ao convénio</button> : null}
                  {manager ? <button className="btn sm ghost" onClick={() => setForm(i)}>Editar</button> : null}
                </div>
              );
            })}
        </div>
        <div className="content-head"><h4 style={{ margin: 0 }}>Contas dos convénios</h4><span className="spacer" />{claims.some((c) => !isOpen(c)) ? <button className="btn sm ghost" aria-pressed={all} onClick={() => setAll(!all)}>{all ? 'Só as abertas' : 'Ver também as fechadas'}</button> : null}</div>
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {shown.length === 0 ? <div className="empty" style={{ padding: 18 }}><p>{claims.length ? 'Nada em aberto.' : 'Ainda nada. Ao faturar um ato de um paciente com convénio, a parte coberta aparece aqui.'}</p></div>
            : shown.map((c) => (
              <div key={c.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{c.insurer_name}</strong> <span className="muted">· {c.patient_name ?? '—'}</span>
                  <div className="muted" style={{ fontSize: 12 }}>{ACT_L[c.source_type] ?? 'Ato clínico'} de {fmtDay(c.created_at)} · total {KZ(c.gross_total)} · convénio {KZ(c.covered)}{Number(c.copay) > 0 ? ` · paciente ${KZ(c.copay)}` : ''}{c.claim_invoice_number ? ` · fatura ${c.claim_invoice_number}` : ''}</div>
                </div>
                <span className={`pill ${isOpen(c) ? 'off' : 'on'}`}>{CLAIM_ST[c.status] ?? c.status}</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {c.status === 'SUBMITTED' ? <button className="btn sm" disabled={busy} onClick={() => setPaid(c)}>Recebido</button> : null}
                  {c.status === 'PENDING' || c.status === 'SUBMITTED' ? <button className="btn sm ghost" disabled={busy} onClick={() => void refuse(c)}>Recusado</button> : null}
                  {c.status === 'REJECTED' ? <button className="btn sm" onClick={() => onPay({ title: `Parte recusada — ${c.patient_name ?? 'Paciente'}`, gross: Number(c.covered), patientId: c.patient_id ?? null, noCover: true, bill: (p) => api.clinic.invoiceClaim(c.id, p) })}>Cobrar ao paciente</button> : null}
                </div>
              </div>
            ))}
        </div>
      </>}
      {form ? <InsurerForm row={form === true ? null : form} onClose={() => setForm(null)} onDone={() => { setForm(null); void load(); }} /> : null}
      {assign ? <AssignInsurerModal insurers={insurers ?? []} onClose={() => setAssign(false)} onDone={() => setAssign(false)} /> : null}
      {paid ? <ClaimPaidModal row={paid} onClose={() => setPaid(null)} onDone={() => { setPaid(null); void load(); }} /> : null}
      {bill ? <BillInsurerModal {...bill} onClose={() => setBill(null)} onDone={() => { setBill(null); void load(); }} /> : null}
    </>
  );
}

function BillInsurerModal({ i, n, total, onClose, onDone }: { i: ClinicInsurer; n: number; total: number; onClose(): void; onDone(): void }) {
  const [due, setDue] = useState(() => localIso(new Date(Date.now() + 30 * 86_400_000))); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await act(async () => { const r = await api.clinic.invoiceInsurer(i.id, due); toast.success(`Fatura ${r.invoiceNumber} de ${KZ(r.grossTotal)} em nome de ${i.name}.`); })) onDone(); };
  return (
    <Modal title={`Faturar a ${i.name}`} onClose={onClose}>
      <form id="bi-f" onSubmit={(e) => void save(e)}>
        <p style={{ marginTop: 0 }}>Uma fatura a crédito com {n} ato{n === 1 ? '' : 's'}, no valor de <strong>{KZ(total)}</strong>. Fica na conta corrente do convénio até ser paga.</p>
        <div className="field"><label htmlFor="bi-d">Vence a</label><input id="bi-d" type="date" required min={localIso()} value={due} onChange={(e) => setDue(e.target.value)} /></div>
      </form>
      <button type="submit" form="bi-f" className="btn lg block" disabled={busy}>{busy ? 'A faturar…' : `Faturar ${KZ(total)}`}</button>
    </Modal>
  );
}

function ClaimPaidModal({ row, onClose, onDone }: { row: ClinicClaim; onClose(): void; onDone(): void }) {
  const [method, setMethod] = useState('TRANSFER'); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (await act(() => api.clinic.claimStatus(row.id, 'PAID', method), 'Pagamento registado.')) onDone(); };
  return (
    <Modal title={`${row.insurer_name} pagou`} onClose={onClose}>
      <form id="cp-f" onSubmit={(e) => void save(e)}><p style={{ marginTop: 0 }}>{KZ(row.covered)}, de {row.patient_name ?? 'paciente'}{row.claim_invoice_number ? ` (fatura ${row.claim_invoice_number})` : ''}.</p>
        <div className="field"><label htmlFor="cp-m">Como pagou</label><select id="cp-m" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div></form>
      <button type="submit" form="cp-f" className="btn lg block" disabled={busy}>{busy ? 'A registar…' : 'Registar pagamento'}</button>
    </Modal>
  );
}

function InsurerForm({ row, onClose, onDone }: { row: ClinicInsurer | null; onClose(): void; onDone(): void }) {
  const [f, setF] = useState({ name: row?.name ?? '', plan: row?.plan ?? '', nif: row?.nif ?? '', pct: row ? String(Number(row.coverage_pct)) : '80' }); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); const dto = { name: f.name.trim(), plan: f.plan.trim(), nif: f.nif.trim().toUpperCase(), coveragePct: Math.min(100, Number(f.pct.replace(',', '.')) || 0) };
    if (await act(() => (row ? api.clinic.updateInsurer(row.id, dto) : api.clinic.createInsurer(dto)), row ? 'Convénio alterado.' : 'Convénio registado.')) onDone();
  };
  const remove = async () => {
    if (!row || !(await confirmDialog({ title: `Retirar ${row.name}?`, message: 'Os pacientes deste convénio passam a pagar tudo. As contas que já existem ficam para receber.', confirmLabel: 'Retirar', cancelLabel: 'Voltar', danger: true }))) return;
    if (await act(() => api.clinic.updateInsurer(row.id, { isActive: false }), 'Convénio retirado.')) onDone();
  };
  return (
    <Modal title={row ? row.name : 'Novo convénio / seguro'} onClose={onClose}>
      <form id="in-f" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="in-n">Nome</label><input id="in-n" required maxLength={120} autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ex.: ENSA Saúde" /></div>
        <div className="grid-2">
          <div className="field"><label htmlFor="in-p">Plano (opcional)</label><input id="in-p" maxLength={80} autoComplete="off" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })} placeholder="ex.: Ouro" /></div>
          <div className="field"><label htmlFor="in-c">Cobertura (%)</label><input id="in-c" required value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value.replace(/[^\d,.]/g, '').slice(0, 5) })} inputMode="decimal" autoComplete="off" /></div>
        </div>
        <div className="field"><label htmlFor="in-i">NIF do convénio</label><input id="in-i" maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} value={f.nif} onChange={(e) => setF({ ...f, nif: e.target.value })} /><small className="muted">Preciso para lhe faturar a parte coberta.</small></div>
      </form>
      <button type="submit" form="in-f" className="btn lg block" disabled={busy}>{busy ? 'A guardar…' : row ? 'Guardar' : 'Registar convénio'}</button>
      {row ? <button type="button" className="btn ghost block" style={{ marginTop: 8 }} disabled={busy} onClick={() => void remove()}>Retirar este convénio</button> : null}
    </Modal>
  );
}

function AssignInsurerModal({ insurers, onClose, onDone }: { insurers: ClinicInsurer[]; onClose(): void; onDone(): void }) {
  const [who, setWho] = useState<Person | null>(null); const [now, setNow] = useState<string | null | undefined>(undefined); const [insurerId, setInsurerId] = useState(''); const [busy, act] = useAct(async () => undefined);
  useEffect(() => { setNow(undefined); if (!who) return undefined; let alive = true; api.clinic.coverage(who.id).then((c) => { if (!alive) return; setNow(c.insurer); setInsurerId(insurers.find((i) => i.name === c.insurer)?.id ?? ''); }).catch((e) => { if (alive) why(e); }); return () => { alive = false; }; }, [who]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (e: React.FormEvent) => { e.preventDefault(); if (!who) { toast.warning('Escolha o paciente.'); return; } if (await act(() => api.clinic.assignInsurer(who.id, insurerId || null), 'Convénio do paciente atualizado.')) onDone(); };
  return (
    <Modal title="Convénio de um paciente" onClose={onClose}>
      <form id="as-f" onSubmit={(e) => void save(e)}>
        <PatientPick value={who} onPick={setWho} />
        {who && now !== undefined ? <div className="field"><label htmlFor="as-i">Convénio</label><select id="as-i" value={insurerId} onChange={(e) => setInsurerId(e.target.value)}><option value="">Sem convénio (paga tudo)</option>{insurers.map((i) => <option key={i.id} value={i.id}>{i.name}{i.plan ? ` ${i.plan}` : ''} ({Number(i.coverage_pct)}%)</option>)}</select></div> : null}
      </form>
      <button type="submit" form="as-f" className="btn lg block" disabled={busy || !who || now === undefined}>{busy ? 'A guardar…' : 'Guardar'}</button>
    </Modal>
  );
}

// ── PRONTUÁRIO ELETRÓNICO (modal, aberto da lista de pacientes) ─
const vitalsLine = (v: ClinicVitalsRow) => [
  v.temperature_c ? `${String(Number(v.temperature_c)).replace('.', ',')} °C` : null, v.systolic && v.diastolic ? `TA ${v.systolic}/${v.diastolic}` : null,
  v.heart_rate ? `pulso ${v.heart_rate}` : null, v.resp_rate ? `resp. ${v.resp_rate}` : null, v.spo2 ? `SpO₂ ${v.spo2}%` : null,
  v.weight_kg ? `${String(Number(v.weight_kg)).replace('.', ',')} kg` : null, v.height_cm ? `${Number(v.height_cm)} cm` : null,
].filter(Boolean).join(' · ') || 'registo';

export function PatientRecordModal({ patientId, onClose }: { patientId: string; onClose(): void }) {
  const [rec, setRec] = useState<ClinicPatientRecord | null>(null); const [vitals, setVitals] = useState(false);
  const load = useCallback(async () => { try { setRec(await api.clinic.patientRecord(patientId)); } catch (e) { why(e, 'Falha ao carregar o prontuário.'); onClose(); } }, [patientId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  const p = rec?.patient as Record<string, string | null> | undefined; const s = (v: unknown) => (v == null || v === '' ? null : String(v));
  return (
    <Modal title={`Prontuário — ${p?.name ?? '…'}`} onClose={onClose}>
      {!rec ? <div className="loading">A carregar…</div> : vitals ? <VitalsForm patientId={patientId} onClose={() => setVitals(false)} onDone={() => { setVitals(false); void load(); }} /> : (
        <>
          <div className="card" style={{ marginBottom: 10, fontSize: 13 }}>
            <div className="muted" style={{ fontSize: 12 }}>{[p?.sex, p?.blood_type, p?.birth_date ? `nasc. ${fmtDay(String(p.birth_date).slice(0, 10))}` : null, p?.insurer ? `convénio ${p.insurer}` : null].filter(Boolean).join(' · ') || 'sem dados pessoais'}</div>
            {p?.allergies ? <div style={{ color: 'var(--danger)', fontWeight: 600, marginTop: 4 }}>Alergias: {p.allergies}</div> : null}
            {p?.chronic_conditions ? <div className="muted" style={{ marginTop: 2 }}>Crónicas: {p.chronic_conditions}</div> : null}
            {p?.continuous_meds ? <div className="muted" style={{ marginTop: 2 }}>Medicação contínua: {p.continuous_meds}</div> : null}
            <button className="btn sm" style={{ marginTop: 10 }} onClick={() => setVitals(true)}>Registar sinais vitais</button>
          </div>
          <RecordSection title="Sinais vitais" rows={rec.vitals.map((v) => ({ id: v.id, main: vitalsLine(v), sub: fmtDT(v.recorded_at), more: v.notes }))} />
          <RecordSection title="Consultas" rows={rec.consultations.map((c) => ({ id: String(c.id), main: s(c.diagnosis) ?? s(c.symptoms) ?? 'Consulta', sub: `${c.professional ?? '—'} · ${fmtDT(String(c.created_at))}`, more: [s(c.diagnosis) && s(c.symptoms) ? `Queixa: ${s(c.symptoms)}` : null, s(c.prescription) ? `Tratamento: ${s(c.prescription)}` : null, s(c.notes)].filter(Boolean).join('\n') }))} />
          <RecordSection title="Receitas" rows={rec.prescriptions.map((r) => ({ id: String(r.id), main: `${r.number} · ${r.item_count} medicamento${Number(r.item_count) === 1 ? '' : 's'}`, sub: `${r.professional ?? '—'} · ${fmtDT(String(r.issued_at))} · ${RX_LABEL[String(r.status)] ?? r.status}` }))} />
          <RecordSection title="Exames" rows={rec.exams.map((e) => ({ id: String(e.id), main: String(e.exam_type), sub: `${EXAM_LABEL[String(e.status)] ?? e.status} · ${fmtDT(String(e.requested_at))}`, more: s(e.result_text) }))} />
          <RecordSection title="Internações" rows={rec.admissions.map((a) => ({ id: String(a.id), main: `${a.number} · ${a.bed_label ?? '—'}`, sub: `${fmtDT(String(a.admitted_at))}${a.discharged_at ? ` a ${fmtDT(String(a.discharged_at))}` : ' · internado'}`, more: s(a.reason) }))} />
          {!rec.vitals.length && !rec.consultations.length && !rec.prescriptions.length && !rec.exams.length && !rec.admissions.length ? <div className="empty"><p>Ainda sem registos clínicos.</p></div> : null}
        </>
      )}
    </Modal>
  );
}

function RecordSection({ title, rows }: { title: string; rows: Array<{ id: string; main: string; sub: string; more?: string | null }> }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 10 }}>
      <div style={{ padding: '8px 14px', fontWeight: 700, fontSize: 13, borderBottom: '1px solid var(--border, #0002)' }}>{title} ({rows.length})</div>
      {rows.slice(0, all ? undefined : 6).map((r) => (
        <div key={r.id} className="list-row" style={{ padding: '8px 14px' }}>
          <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ fontSize: 13 }}>{r.main}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>{r.sub}</div>
            {r.more ? <div style={{ fontSize: 12.5, marginTop: 3, whiteSpace: 'pre-line' }}>{r.more}</div> : null}
          </div>
        </div>
      ))}
      {rows.length > 6 && !all ? <button type="button" className="btn sm ghost" style={{ margin: '4px 14px 10px' }} onClick={() => setAll(true)}>Ver as {rows.length}</button> : null}
    </div>
  );
}

const VITALS: [string, string, string, string][] = [
  ['temperatureC', 'Temperatura (°C)', '36,5', 'decimal'], ['heartRate', 'Pulso (por minuto)', '72', 'numeric'], ['systolic', 'Tensão máxima', '120', 'numeric'], ['diastolic', 'Tensão mínima', '80', 'numeric'],
  ['respRate', 'Respiração (por minuto)', '16', 'numeric'], ['spo2', 'Oxigénio (SpO₂, %)', '98', 'numeric'], ['weightKg', 'Peso (kg)', '70', 'decimal'], ['heightCm', 'Altura (cm)', '170', 'numeric'],
];
function VitalsForm({ patientId, onClose, onDone }: { patientId: string; onClose(): void; onDone(): void }) {
  const [f, setF] = useState<Record<string, string>>({}); const [notes, setNotes] = useState(''); const [busy, act] = useAct(async () => undefined);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); const v = Object.fromEntries(Object.entries(f).filter(([, x]) => x.trim()).map(([k, x]) => [k, Number(x.replace(',', '.'))]));
    if (!Object.keys(v).length) { toast.warning('Escreva pelo menos uma medição.'); return; }
    if (await act(() => api.clinic.addVitals({ patientId, ...v, notes }), 'Sinais vitais registados.')) onDone();
  };
  return (
    <form onSubmit={(e) => void save(e)}>
      <div className="grid-2">{VITALS.map(([k, l, ph, m], i) => <div key={k} className="field"><label htmlFor={`vt-${k}`}>{l}</label><input id={`vt-${k}`} autoFocus={i === 0} inputMode={m as 'decimal' | 'numeric'} autoComplete="off" value={f[k] ?? ''} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value.replace(m === 'decimal' ? /[^\d.,]/g : /[^\d]/g, '').slice(0, 5) })} /></div>)}</div>
      <div className="field"><label htmlFor="vt-n">Notas</label><input id="vt-n" maxLength={500} autoComplete="off" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn lg ghost" onClick={onClose}>Voltar</button><button type="submit" className="btn lg" style={{ flex: 1 }} disabled={busy}>{busy ? 'A guardar…' : 'Guardar'}</button></div>
    </form>
  );
}
