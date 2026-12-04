import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { KwanzaIdentityRow } from '../api/types';
import { toast } from '../components/feedback';
import './kwanzaIdentity.css';

/** Super Admin → Identidade LPS Kwanza (consulta): a conferência documento × NIF é automática. */
const TABS = [['ALL', 'Todos'], ['MATCH', 'Conferem'], ['PENDING', 'A confirmar'], ['MISMATCH', 'Bloqueados']] as const;
const LABEL: Record<string, string> = { PENDING: 'A confirmar', MATCH: 'Confere', MISMATCH: 'Não confere', UNCLEAR: 'Ilegível' };

export function KwanzaIdentityAdmin() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('ALL');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<KwanzaIdentityRow[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<{ row: KwanzaIdentityRow; doc: string | null } | null>(null);

  const load = useCallback(() => {
    api.kwanzaIdentity.list(tab, q.trim() || undefined).then((r) => { setRows(r.rows); setCounts(r.counts); }).catch((e) => toast.error(e instanceof ApiError ? e.message : 'Falha ao carregar.'));
  }, [tab, q]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);

  const view = async (row: KwanzaIdentityRow) => {
    setOpen({ row, doc: null });
    if (!row.hasDocument) return;
    try { const r = await api.kwanzaIdentity.document(row.id); setOpen({ row, doc: r.document }); } catch (e) { toast.error(e instanceof ApiError ? e.message : 'Sem documento.'); }
  };
  return (
    <div className="fx-wrap ki">
      <div className="ki-top">
        <div className="ki-tabs" role="tablist">
          {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k !== 'ALL' && counts[k] ? <i>{counts[k]}</i> : null}</button>)}
        </div>
        <input className="ki-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, telefone, código ou NIF" aria-label="Procurar" />
      </div>
      {rows === null ? <div className="fx-card">A carregar…</div> : rows.length === 0 ? <div className="fx-card ki-empty">Sem registos</div> : (
        <div className="ki-list">
          {rows.map((r) => (
            <button key={r.id} className="fx-card ki-row" onClick={() => void view(r)}>
              <span className="ki-who"><b>{r.name}</b><small>{r.code} · +244 {r.phone}{r.province ? ` · ${r.province}` : ''}</small></span>
              <span className="ki-nif"><small>NIF</small><b>{r.taxId ?? '—'}</b>{r.taxIdVerified ? <em>Finanças</em> : null}</span>
              <span className={`ki-st ${r.idCheckStatus.toLowerCase()}`}>{LABEL[r.idCheckStatus] ?? r.idCheckStatus}</span>
              <small className="ki-date">{new Date(r.createdAt).toLocaleDateString('pt-AO')}</small>
            </button>
          ))}
        </div>
      )}
      {open ? (
        <div className="ki-modal" role="dialog" aria-modal="true" aria-label={`Documento de ${open.row.name}`} onClick={(e) => { if (e.target === e.currentTarget) setOpen(null); }}>
          <div className="ki-box">
            <header><b>{open.row.name}</b><button className="btn ghost" onClick={() => setOpen(null)}>Fechar</button></header>
            <div className="ki-cmp">
              <div className="ki-doc">
                {!open.row.hasDocument ? <span>Sem documento</span>
                  : !open.doc ? <span>A carregar…</span>
                  : open.doc.startsWith('data:application/pdf') ? <a className="btn primary" href={open.doc} download={`documento-${open.row.code}.pdf`}>Descarregar PDF</a>
                  : <img src={open.doc} alt={`Documento de ${open.row.name}`} />}
              </div>
              <dl className="ki-data">
                <dt>Nome nas Finanças</dt><dd>{open.row.taxIdVerified ? open.row.name : '—'}</dd>
                <dt>NIF</dt><dd>{open.row.taxId ?? '—'}</dd>
                <dt>Leitura automática</dt><dd>{open.row.idCheckNote ?? '—'}</dd>
                <dt>Estado</dt><dd><span className={`ki-st ${open.row.idCheckStatus.toLowerCase()}`}>{LABEL[open.row.idCheckStatus]}</span>{open.row.status === 'BLOCKED' ? ' · conta bloqueada' : ''}</dd>
              </dl>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
