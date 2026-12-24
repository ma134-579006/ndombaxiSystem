import React, { useEffect, useId, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { ClinicActBill, ClinicPatient } from '../api/types';
import { PayForm, type PayInput } from '../components/PayForm';
import { toast } from '../components/feedback';
import { Modal } from '../components/ui';
import type { IssuedInvoice } from '../components/InvoiceShare';
import { formatKz, luandaWhen } from '../format';

export const KZ = (n: string | number) => formatKz(Number(n) || 0);
/** Data e hora de Angola; `—` se não houver. */
export const fmtDT = (s: string | null | undefined) => (s ? luandaWhen(s) : '—');
export const fmtDay = (s: string | null | undefined) => (s ? (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : luandaWhen(s, { dateStyle: 'short' })) : '—');
export const why = (e: unknown, fallback = 'Falha.') => toast.error(e instanceof ApiError ? e.message : fallback);
export const MANAGERS = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'REGIONAL_MANAGER', 'STORE_MANAGER'];
/** Só algarismos, vírgula, ponto e espaço: «12.500,50». */
export const money = (v: string) => v.replace(/[^\d.,\s]/g, '');
export const waPhone = (phone: string, text = '') => `https://wa.me/${phone.replace(/[^\d]/g, '').replace(/^(?!244)(\d{9})$/, '244$1')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

export interface Person { id: string; name: string; phone?: string | null; allergies?: string | null }
/**
 * Escolher o paciente: procura por nome, telefone ou NIF em TODAS as fichas. Antes era uma lista fechada com os primeiros 200
 * por ordem alfabética — numa clínica com mais fichas, metade dos pacientes não se conseguia escolher.
 * `free`: aceita também só o nome (quem chega à emergência sem ficha).
 */
export function PatientPick({ value, onPick, free, label = 'Paciente' }: { value: Person | null; onPick(p: Person | null): void; free?: boolean; label?: string }) {
  const id = useId(); const [q, setQ] = useState(''); const [found, setFound] = useState<ClinicPatient[] | null>(null); const [busy, setBusy] = useState(false); const t = q.trim();
  useEffect(() => {
    if (value || t.length < 2) { setFound(null); return undefined; } let alive = true;
    const h = window.setTimeout(() => { api.clinic.patients(t).then((r) => { if (alive) setFound(r.slice(0, 8)); }).catch((e) => { if (alive) why(e, 'Não foi possível procurar.'); }); }, 250);
    return () => { alive = false; window.clearTimeout(h); };
  }, [t, value]);
  const criar = async () => {
    if (busy) return; setBusy(true);
    try { const r = await api.clinic.createPatient({ name: t }); toast.success('Ficha criada. Complete-a depois em Pacientes.'); onPick({ id: r.id, name: t }); } catch (e) { why(e); } finally { setBusy(false); }
  };
  if (value) return (
    <div className="vd-f" style={{ marginBottom: 12 }}><span>{label}</span><div className="payf-who"><strong>{value.name}</strong><button type="button" className="vd-clear" onClick={() => { onPick(null); setQ(''); }}>Trocar</button></div>
      {value.allergies ? <small style={{ color: 'var(--danger)', fontWeight: 600 }}>Alergias: {value.allergies}</small> : null}</div>
  );
  return (
    <div style={{ marginBottom: 12 }}>
      <label className="vd-f" htmlFor={id}><span>{label}</span><input id={id} type="search" autoComplete="off" spellCheck={false} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, telefone ou NIF" /></label>
      {found ? <ul className="payf-l" style={{ marginTop: 6 }} aria-label="Pacientes encontrados">
        {found.map((p) => <li key={p.id}><button type="button" onClick={() => onPick({ id: p.id, name: p.name, phone: p.phone, allergies: p.allergies })}><strong>{p.name}</strong><span>{p.phone || p.nif || (p.birth_date ? fmtDay(p.birth_date.slice(0, 10)) : '')}</span></button></li>)}
        {free ? <li><button type="button" onClick={() => onPick({ id: '', name: t })}><strong>Sem ficha: «{t}»</strong><span>só o nome</span></button></li>
          : <li><button type="button" disabled={busy} onClick={() => void criar()}><strong>Criar ficha para «{t}»</strong><span>paciente novo</span></button></li>}
      </ul> : null}
    </div>
  );
}

/** Profissionais da casa, por nome (ou escrito à mão se ainda não houver nenhum registado). */
export function ProfessionalPick({ value, onChange, label = 'Profissional', only, none = 'Sem preferência' }: { value: string; onChange(v: string): void; label?: string; only?: string[]; none?: string }) {
  const id = useId(); const [list, setList] = useState<{ name: string; specialty: string | null; category: string }[] | null>(null);
  useEffect(() => { let alive = true; api.clinic.professionals().then((r) => { if (alive) setList(r.filter((x) => x.is_active !== false && (!only || only.includes(x.category)))); }).catch(() => { if (alive) setList([]); }); return () => { alive = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const known = !value || list?.some((p) => p.name === value);
  return (
    <div className="field"><label htmlFor={id}>{label}</label>
      {list?.length ? <select id={id} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{none}</option>{known ? null : <option value={value}>{value}</option>}{list.map((p) => <option key={p.name} value={p.name}>{p.name}{p.specialty ? ` — ${p.specialty}` : ''}</option>)}</select>
        : <input id={id} value={value} maxLength={120} autoComplete="off" onChange={(e) => onChange(e.target.value)} placeholder="Dr(a). …" />}
    </div>
  );
}

/** Um ato por cobrar (consulta, exame, internação, receita): o que é, quanto custa e de quem. */
export interface Act { title: string; gross: number; patientId: string | null; phone?: string | null; /** os medicamentos não levam convénio */ noCover?: boolean; bill(p: PayInput | Record<string, never>): Promise<ClinicActBill> }
/**
 * COBRAR UM ATO com o pagamento verdadeiro. Com convénio mostra a conta antes de cobrar: o paciente paga a coparticipação e a
 * parte coberta vai para a conta do convénio; se ele cobrir tudo, não há nada a receber do paciente.
 */
export function ActPay({ act, onClose, onDone }: { act: Act; onClose(): void; onDone(inv: IssuedInvoice | null, phone: string | null): void }) {
  const [cover, setCover] = useState<{ insurer: string; coveragePct: number } | null | undefined>(act.noCover || !act.patientId ? null : undefined); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (cover !== undefined || !act.patientId) return undefined; let alive = true;
    api.clinic.coverage(act.patientId).then((c) => { if (alive) setCover(c.insurer ? { insurer: c.insurer, coveragePct: Number(c.coveragePct) } : null); }).catch((e) => { if (alive) { why(e, 'Não foi possível ver o convénio.'); onClose(); } });
    return () => { alive = false; };
  }, [act.patientId]); // eslint-disable-line react-hooks/exhaustive-deps
  const covered = cover ? Math.round(act.gross * cover.coveragePct) / 100 : 0, copay = Math.round((act.gross - covered) * 100) / 100;
  const pay = async (p: PayInput | Record<string, never>) => {
    if (busy) return; setBusy(true);
    try {
      const r = await act.bill(p);
      toast.success(r.insurer && Number(r.covered) > 0 ? `Convénio ${r.insurer}: cobre ${KZ(r.covered ?? 0)}${r.invoiceNumber ? `; paciente ${KZ(r.copay ?? 0)} (fatura ${r.invoiceNumber})` : ' (100 %)'}.` : `Fatura ${r.invoiceNumber} emitida.`);
      onDone(r.invoiceId && r.invoiceNumber ? { id: r.invoiceId, number: r.invoiceNumber, total: Number(r.grossTotal ?? r.copay) || copay } : null, act.phone ?? null);
    } catch (e) { why(e, 'Falha ao faturar.'); } finally { setBusy(false); }
  };
  return (
    <Modal title={act.title} onClose={onClose}>
      {cover === undefined ? <div className="loading">A ver o convénio…</div> : <>
        {cover ? <div className="card" style={{ marginBottom: 12, display: 'grid', gap: 6, fontSize: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>Valor</span><b>{KZ(act.gross)}</b></div>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>{cover.insurer} ({cover.coveragePct}%)</span><b>− {KZ(covered)}</b></div>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>O paciente paga</span><b>{KZ(copay)}</b></div>
        </div> : null}
        {copay > 0 ? <PayForm total={copay} busy={busy} onPay={(p) => void pay(p)} />
          : <button type="button" className="btn lg" style={{ width: '100%' }} disabled={busy} onClick={() => void pay({})}>{busy ? 'A registar…' : `Pôr ${KZ(covered)} na conta do convénio`}</button>}
      </>}
    </Modal>
  );
}
