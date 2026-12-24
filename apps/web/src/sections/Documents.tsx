import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { ManagerStore, ReportDocRow, SaleDetail } from '../api/types';
import { formatKz, luandaToday } from '../format';
import { invoicePdf, originalFiscalDoc } from '../components/InvoiceShare';
import { PdfDialog } from '../components/PdfDialog';
import { Modal } from '../components/ui';
import { IconPlus, IconSearch } from '../components/Icons';
import { FilterToggle } from '../components/FilterToggle';

/**
 * Documentos (faturação) no modelo do backoffice de referência:
 *   • lista em cartões — círculo com o tipo (FT/FR/FS/NC), número, cliente/NIF,
 *     valor e data à direita, estado;
 *   • painel de filtros à direita: Lojas, Data de emissão, Tipo, Estado,
 *     Intervalo de valores, "Aplicar filtro" / "Limpar filtro";
 *   • abrir um documento: detalhe com as linhas e 2.ª via em PDF.
 */
const DOC_LABEL: Record<string, string> = { FT: 'Fatura', FR: 'Fatura-Recibo', FS: 'Fatura Simplificada', NC: 'Nota de Crédito', ND: 'Nota de Débito', RC: 'Recibo' };
// Datas LOCAIS (toISOString converte para UTC e recuava um dia em Angola, UTC+1).
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => ymd(luandaToday());
const monthStart = () => { const d = luandaToday(); return ymd(new Date(d.getFullYear(), d.getMonth(), 1)); };
const fmtDT = (s: string) => { const d = new Date(s); return Number.isNaN(d.getTime()) ? s : d.toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const num = (s: string | number | null | undefined) => Number(s) || 0;

export function Documents({ onGo }: { onGo?: (section: string) => void } = {}) {
  const [rows, setRows] = useState<ReportDocRow[]>([]);
  const [stores, setStores] = useState<ManagerStore[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Filtros (rascunho no painel → aplicados com "Aplicar filtro").
  const [draft, setDraft] = useState({ storeId: '', register: '', from: monthStart(), to: today(), docType: '', status: '', min: '', max: '' });
  const [applied, setApplied] = useState(draft);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<{ row: ReportDocRow; detail: SaleDetail | null } | null>(null);
  // Fatura emitida pelo motor Vendus: o PDF ORIGINAL (Nº AGT + QR da AGT).
  const [orig, setOrig] = useState<Awaited<ReturnType<typeof originalFiscalDoc>>>(null);
  const [verOrig, setVerOrig] = useState<'' | 'ver' | 'imprimir'>('');
  const [origErro, setOrigErro] = useState(false);
  const [origTentativa, setOrigTentativa] = useState(0);
  useEffect(() => {
    setOrig(null); setOrigErro(false);
    const id = open?.row.id;
    if (!id) return;
    let vivo = true;
    originalFiscalDoc(id).then((d) => { if (vivo) setOrig(d); }).catch(() => { if (vivo) setOrigErro(true); });
    return () => { vivo = false; };
  }, [open?.row.id, origTentativa]);
  const carregarOrig = useCallback(() => api.fiscalEngine.pdf(orig!.id), [orig]);

  useEffect(() => { api.staff.listStores().then(setStores).catch(() => undefined); }, []);
  const load = useCallback(async (f = applied) => {
    setLoading(true); setError(null);
    try { setRows(await api.reports.documents({ from: f.from, to: f.to, storeId: f.storeId || undefined, docType: f.docType || undefined })); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível carregar os documentos.'); }
    finally { setLoading(false); }
  }, [applied]);
  useEffect(() => { void load(); }, [load]);

  const list = useMemo(() => {
    const lo = draftNum(applied.min), hi = draftNum(applied.max), term = q.trim().toLowerCase();
    return rows.filter((d) => {
      if (applied.status === 'VALID' && d.status === 'A') return false;
      if (applied.status === 'ANNULLED' && d.status !== 'A') return false;
      if (applied.register && d.register_name !== applied.register) return false;
      const g = num(d.gross_total);
      if (lo != null && g < lo) return false;
      if (hi != null && g > hi) return false;
      if (term && !`${d.number} ${d.customer_name ?? ''} ${d.customer_tax_id ?? ''} ${d.store_name ?? ''} ${d.register_name ?? ''} ${d.cashier_name ?? ''}`.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [rows, applied, q]);
  const registers = useMemo(() => [...new Set(rows.map((d) => d.register_name).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'pt')), [rows]);
  // Total líquido: vendas válidas menos devoluções. A nota de crédito de uma venda anulada não desconta outra vez (só ao ver as NC sozinhas).
  const total = list.filter((d) => d.status !== 'A' && !(d.of_annulled && applied.docType !== 'NC')).reduce((t, d) => t + (d.doc_type === 'NC' ? -1 : 1) * num(d.gross_total), 0);

  const openDoc = async (row: ReportDocRow) => {
    setOpen({ row, detail: null });
    if (!row.id) return;
    try { const detail = await api.sales.detail(row.id); setOpen({ row, detail }); } catch { /* fica sem linhas */ }
  };

  const exportCsv = () => {
    const esc = (v: unknown) => { const t = String(v ?? ''); return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const head = ['Documento', 'Tipo', 'Data', 'Cliente', 'NIF', 'Loja', 'Caixa', 'Vendedor', 'Base', 'IVA', 'Total', 'Estado'];
    const lines = list.map((d) => [d.number, d.doc_type, fmtDT(d.system_entry_date), d.customer_name ?? '', d.customer_tax_id ?? '', d.store_name ?? '', d.register_name ?? '', d.cashier_name ?? '',
      num(d.net_total).toFixed(2), num(d.iva_total).toFixed(2), num(d.gross_total).toFixed(2), d.status === 'A' ? 'Anulado' : 'Válido'].map(esc).join(';'));
    const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `documentos-${applied.from}-${applied.to}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  return (
    <div className="vd-page">
      <div className="vd-head">
        <p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>Documentos</span><span className="sep">/</span><span>Faturação</span></p>
        <span className="spacer" />
        <button className="vd-btn outline" onClick={exportCsv} disabled={list.length === 0}>Exportar CSV</button>
        {onGo ? <button className="vd-btn" onClick={() => onGo('documents-new')}><IconPlus size={16} /> Criar documento</button> : null}
      </div>
      {error ? <div className="vd-err" role="alert">{error}</div> : null}

      <div className="doc-layout">
        <div className="doc-main">
          <div className="vd-card doc-search">
            {/* Como no Vendus: lupa dentro do campo + botão «Pesquisar» (filtra ao escrever;
                o botão volta a pedir a lista ao servidor). */}
            <form className="doc-q" role="search" onSubmit={(e) => { e.preventDefault(); void load(); }}>
              <span className="doc-q-in">
                <IconSearch size={18} />
                <input className="vd-in" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Número, cliente, loja, caixa ou vendedor" aria-label="Pesquisar documentos" />
              </span>
              <button type="submit" className="vd-btn doc-q-btn">Pesquisar</button>
            </form>
            <div className="vd-sum">
              <FilterToggle active={[applied.storeId, applied.register, applied.docType, applied.status, applied.min, applied.max].filter(Boolean).length} />
              <span>Documentos <b>{list.length}</b></span>
              <span>Total <b>{formatKz(total)}</b></span>
              <span>Anulados <b className={list.some((d) => d.status === 'A') ? 'bad' : ''}>{list.filter((d) => d.status === 'A').length}</b></span>
            </div>
          </div>
          {loading ? <div className="vd-card vd-empty">A carregar documentos…</div>
            : list.length === 0 ? <div className="vd-card vd-empty">Sem documentos no período.</div>
            : (
              <ul className="doc-list">
                {list.map((d, i) => (
                  <li key={d.id ?? d.number} style={{ animationDelay: `${Math.min(i, 14) * 22}ms` }}>
                    <button className={`doc-item${d.status === 'A' ? ' off' : ''}`} onClick={() => void openDoc(d)}>
                      <span className={`doc-badge t-${d.doc_type}`}>{d.doc_type}</span>
                      <span className="doc-id">
                        <b>{d.number}</b>
                        <small>{d.customer_name || (d.customer_tax_id ? `NIF ${d.customer_tax_id}` : 'Consumidor final')}</small>
                        {d.store_name || d.register_name || d.cashier_name ? <small>{[d.store_name, d.register_name, d.cashier_name && `Vendido por ${d.cashier_name}`].filter(Boolean).join(' · ')}</small> : null}
                      </span>
                      <span className="doc-val">
                        <b className={d.doc_type === 'NC' ? 'neg' : ''}>{d.doc_type === 'NC' ? '−' : ''}{formatKz(num(d.gross_total))}</b>
                        <small>{fmtDT(d.system_entry_date)}</small>
                      </span>
                      {d.status === 'A' ? <span className="vd-tag bad">Anulado</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>

        <aside className="vd-card doc-filters" aria-label="Filtros">
          <p className="vd-sect">Filtro de Documentos</p>
          <label className="vd-f"><span>Lojas</span><select value={draft.storeId} onChange={(e) => setDraft({ ...draft, storeId: e.target.value })}>
            <option value="">Todas as lojas</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
          {registers.length || draft.register ? (
            <label className="vd-f"><span>Caixa</span><select value={draft.register} onChange={(e) => setDraft({ ...draft, register: e.target.value })}>
              <option value="">Todas as caixas</option>
              {(draft.register && !registers.includes(draft.register) ? [draft.register, ...registers] : registers).map((r) => <option key={r} value={r}>{r}</option>)}
            </select></label>
          ) : null}
          <div className="vd-f"><span>Data de emissão</span>
            <div className="vd-range">
              <input type="date" value={draft.from} max={draft.to} onChange={(e) => setDraft({ ...draft, from: e.target.value })} aria-label="De" />
              <span className="mid">até</span>
              <input type="date" value={draft.to} min={draft.from} onChange={(e) => setDraft({ ...draft, to: e.target.value })} aria-label="Até" />
            </div></div>
          <label className="vd-f"><span>Tipo de documento</span><select value={draft.docType} onChange={(e) => setDraft({ ...draft, docType: e.target.value })}>
            <option value="">Todos</option>
            {['FT', 'FR', 'FS', 'NC'].map((t) => <option key={t} value={t}>{t} — {DOC_LABEL[t]}</option>)}
          </select></label>
          <label className="vd-f"><span>Estado</span><select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            <option value="">Todos</option><option value="VALID">Válidos</option><option value="ANNULLED">Anulados</option>
          </select></label>
          <div className="vd-f"><span>Intervalo de valores</span>
            <div className="vd-range">
              <input inputMode="decimal" value={draft.min} onChange={(e) => setDraft({ ...draft, min: e.target.value })} placeholder="Min" aria-label="Valor mínimo" />
              <span className="mid">até</span>
              <input inputMode="decimal" value={draft.max} onChange={(e) => setDraft({ ...draft, max: e.target.value })} placeholder="Max" aria-label="Valor máximo" />
            </div></div>
          <button className="vd-btn block doc-apply" onClick={() => setApplied({ ...draft })}>Aplicar filtro</button>
          <button className="vd-clear block" onClick={() => { const d = { storeId: '', register: '', from: monthStart(), to: today(), docType: '', status: '', min: '', max: '' }; setDraft(d); setApplied(d); }}>✕ Limpar filtro</button>
        </aside>
      </div>

      {open ? (
        <Modal title={`${DOC_LABEL[open.row.doc_type] ?? open.row.doc_type} ${open.row.number}`} onClose={() => setOpen(null)}>
          <div className="doc-meta">
            <span>{fmtDT(open.row.system_entry_date)}</span>
            <span>{open.row.customer_name || (open.row.customer_tax_id ? `NIF ${open.row.customer_tax_id}` : 'Consumidor final')}</span>
            {open.row.store_name ? <span>Loja: {open.row.store_name}</span> : null}
            {open.row.register_name ? <span>Caixa: {open.row.register_name}</span> : null}
            {open.row.cashier_name ? <span>Vendido por: {open.row.cashier_name}</span> : null}
            {open.row.status === 'A' ? <span className="vd-tag bad">Anulado</span> : <span className="vd-tag ok">Válido</span>}
            {orig?.agt_number ? <span translate="no">Nº AGT {orig.agt_number}</span> : null}
          </div>
          {open.detail ? (
            <table className="vd-table doc-lines">
              <thead><tr><th>Artigo</th><th className="num">Qtd</th><th className="num">Preço</th><th className="num">Total</th></tr></thead>
              <tbody>
                {open.detail.items.map((it) => (
                  <tr key={`${it.productCode}-${it.description}`}><td>{it.description}</td><td className="num">{it.quantity}</td><td className="num">{formatKz(it.unitPrice)}</td><td className="num">{formatKz(it.total)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : <div className="vd-empty">A carregar linhas…</div>}
          <div className="doc-tot">
            <span>Base <b>{formatKz(num(open.row.net_total))}</b></span>
            <span>IVA <b>{formatKz(num(open.row.iva_total))}</b></span>
            <span>Total <b>{formatKz(num(open.row.gross_total))}</b></span>
          </div>
          {origErro ? (
            <div className="vd-empty" role="alert">
              Não foi possível confirmar se esta fatura tem original na AGT (sem ligação).{' '}
              <button className="vd-btn outline" onClick={() => setOrigTentativa((n) => n + 1)}>Tentar de novo</button>
            </div>
          ) : null}
          {open.row.id && !origErro ? (
            <div className="vd-actions">
              {orig ? <button className="vd-btn outline" disabled={!orig.has_pdf} title={orig.has_pdf ? undefined : 'A obter o PDF original do Cegid Vendus…'} onClick={() => setVerOrig('ver')}>Ver fatura original</button> : null}
              <button className="vd-btn outline" onClick={() => void invoicePdf(open.row.id!)}>Descarregar PDF</button>
              <button className="vd-btn" onClick={() => (orig?.has_pdf ? setVerOrig('imprimir') : void invoicePdf(open.row.id!))}>Imprimir 2.ª via</button>
            </div>
          ) : null}
        </Modal>
      ) : null}
      {open && orig && verOrig ? (
        <PdfDialog title={`${orig.agt_number ?? orig.number ?? open.row.number} · fatura original`} load={carregarOrig} autoPrint={verOrig === 'imprimir'} onClose={() => setVerOrig('')} />
      ) : null}
    </div>
  );
}

function draftNum(s: string): number | null {
  if (!s.trim()) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
