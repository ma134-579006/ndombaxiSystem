import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { PharmacyBatch } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { IconSearch } from '../components/Icons';
import { toast } from '../components/feedback';
import { Modal } from '../components/ui';
import { MANAGERS } from './clinicShared';

// Validade vem como AAAA-MM-DD ou ISO completo → DD/MM/AAAA (antes dava "Invalid Date").
const fmtDate = (s: string) => { const v = String(s || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : '—'; };

/**
 * Farmácia — controlo de validade (lotes), no padrão de listagem de referência:
 * migalhas + filtros (prazo, estado, pesquisa) + tabela paginada + resumo.
 * A gerência abate aqui o lote que já não se pode vender: sai do stock e da lista.
 */
export function Pharmacy() {
  const [kpi, setKpi] = useState<{ expiring: number; expired: number; prescription: number; lowStock: number } | null>(null);
  const [days, setDays] = useState(30);
  const [state, setState] = useState<'ALL' | 'EXPIRED' | 'SOON' | 'OK'>('ALL');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PharmacyBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [out, setOut] = useState<PharmacyBatch | null>(null);
  const { user } = useAuth(); const manager = MANAGERS.includes(user?.role ?? '');

  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await api.pharmacy.expiring(days)); } catch { setRows([]); } finally { setLoading(false); }
  }, [days]);
  const loadKpi = useCallback(() => { api.pharmacy.metrics().then(setKpi).catch(() => undefined); }, []);
  useEffect(() => { loadKpi(); }, [loadKpi]);
  useEffect(() => { void load(); }, [load]);

  const lvl = (b: PharmacyBatch) => (b.days_left < 0 ? 'EXPIRED' : b.days_left <= 7 ? 'SOON' : 'OK');
  const term = q.trim().toLowerCase();
  const shown = rows.filter((b) => (state === 'ALL' || lvl(b) === state)
    && (!term || `${b.product_name} ${b.product_code ?? ''} ${b.active_ingredient ?? ''} ${b.batch_code ?? ''}`.toLowerCase().includes(term)));
  const perPage = 20;
  const pageCount = Math.max(1, Math.ceil(shown.length / perPage));
  const cur = Math.min(page, pageCount);
  const pageRows = shown.slice((cur - 1) * perPage, cur * perPage);
  const stores = new Set(rows.map((b) => b.warehouse_id ?? '')).size > 1; // com uma só loja a coluna não diz nada
  const canClear = manager && pageRows.some((b) => lvl(b) === 'EXPIRED');

  return (
    <div className="vd-page">
      <div className="vd-head">
        <p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>Farmácia</span><span className="sep">/</span><span>Validade e lotes</span></p>
        <span className="spacer" />
      </div>

      <form className="vd-card vd-filters" onSubmit={(e) => { e.preventDefault(); setPage(1); }}>
        <div className="vd-frow" style={{ alignItems: 'center' }}>
          <div className="vd-seg" role="tablist" aria-label="Prazo">
            {[15, 30, 60, 90].map((d) => (
              <button key={d} type="button" role="tab" aria-selected={days === d} className={days === d ? 'on' : ''} onClick={() => { setDays(d); setPage(1); }}>{d} dias</button>
            ))}
          </div>
          <div className="vd-seg" role="tablist" aria-label="Estado">
            {([['ALL', 'Todos'], ['EXPIRED', 'Expirados'], ['SOON', '≤ 7 dias'], ['OK', 'Dentro do prazo']] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={state === k} className={state === k ? 'on' : ''} onClick={() => { setState(k); setPage(1); }}>{l}</button>
            ))}
          </div>
          <label className="vd-f grow"><input className="vd-in" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Pesquisar por produto, código, princípio ativo ou lote" aria-label="Pesquisar lotes" /></label>
          <button type="submit" className="vd-btn outline"><IconSearch size={15} /> Pesquisar</button>
        </div>
      </form>

      <div className="vd-card vd-tablecard">
        <div className="vd-tbar">
          <span>{shown.length.toLocaleString('pt-PT')} registos</span>
          <span className="spacer" />
          {kpi ? (
            <div className="vd-sum">
              <span>A expirar <b>{kpi.expiring}</b></span>
              <span>Expirados <b style={kpi.expired ? { color: 'var(--danger)' } : undefined}>{kpi.expired}</b></span>
              <span>Exigem receita <b>{kpi.prescription}</b></span>
              <span>Stock baixo <b>{kpi.lowStock}</b></span>
            </div>
          ) : null}
        </div>
        {loading ? <div className="loading">A carregar…</div> : pageRows.length === 0 ? (
          <div className="vd-empty">Sem lotes.</div>
        ) : (
          <div className="vd-tablewrap">
            <table className="vd-table">
              <thead><tr>
                <th>Produto</th><th>Código</th><th>Princípio ativo</th><th>Lote</th>{stores ? <th>Loja</th> : null}<th className="num">Quantidade</th><th>Validade</th><th className="ctr">Estado</th>{canClear ? <th aria-label="Ações" /> : null}
              </tr></thead>
              <tbody>
                {pageRows.map((b, i) => {
                  const l = lvl(b);
                  return (
                    <tr key={b.id} style={{ animationDelay: `${Math.min(i, 12) * 18}ms` }}>
                      <td><strong>{b.product_name}</strong></td>
                      <td>{b.product_code || '—'}</td>
                      <td>{b.active_ingredient || '—'}</td>
                      <td>{b.batch_code || '—'}</td>
                      {stores ? <td>{b.store_name || '—'}</td> : null}
                      <td className="num">{Number(b.quantity).toLocaleString('pt-PT')}</td>
                      <td>{fmtDate(b.expiry_date)}</td>
                      <td className="ctr">
                        <span className={`vd-badge${l === 'EXPIRED' ? ' bad' : l === 'SOON' ? ' warn' : ''}`}>
                          {l === 'EXPIRED' ? 'Expirado' : b.days_left === 0 ? 'Expira hoje' : `${b.days_left} dia(s)`}
                        </span>
                      </td>
                      {canClear ? <td className="num">{l === 'EXPIRED' && b.warehouse_id ? <button className="vd-btn sm outline" onClick={() => setOut(b)}>Abater</button> : null}</td> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && shown.length > 0 ? (
          <div className="vd-foot">
            <span>Página {cur} de {pageCount}</span>
            <span className="spacer" />
            {pageCount > 1 ? (
              <div className="vd-pager">
                <button onClick={() => setPage(cur - 1)} disabled={cur <= 1}>Anterior</button>
                <button className="on">{cur}</button>
                <button onClick={() => setPage(cur + 1)} disabled={cur >= pageCount}>Seguinte</button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {out ? <ClearLot lot={out} onClose={() => setOut(null)} onDone={() => { setOut(null); void load(); loadKpi(); }} /> : null}
    </div>
  );
}

/** Abater um lote caducado: a quantidade vem preenchida com o que falta sair. */
function ClearLot({ lot, onClose, onDone }: { lot: PharmacyBatch; onClose(): void; onDone(): void }) {
  const max = Number(lot.quantity) || 0, [qty, setQty] = useState(String(max).replace('.', ',')), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const save = async () => {
    const q = Number(qty.replace(/\s/g, '').replace(',', '.'));
    if (!(q > 0) || q > max) { setErr(`Indique uma quantidade entre 1 e ${max.toLocaleString('pt-PT')}.`); return; }
    setBusy(true); setErr(null);
    try { await api.inventory.writeOff(lot.product_id, lot.warehouse_id!, q, 'Caducado', lot.id); toast.success('Lote abatido do stock.'); onDone(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível abater o lote.'); setBusy(false); }
  };
  return (
    <Modal title="Abater lote caducado" onClose={onClose} footer={<>
      {err ? <div className="banner danger" style={{ margin: 0 }} role="alert">{err}</div> : null}
      <button className="btn lg block danger" onClick={() => void save()} disabled={busy}>{busy ? 'A abater…' : 'Abater do stock'}</button>
    </>}>
      <p><strong>{lot.product_name}</strong></p>
      <p className="muted">Lote {lot.batch_code || 'sem código'}, validade {fmtDate(lot.expiry_date)}{lot.store_name ? `, ${lot.store_name}` : ''}. Fica registado na auditoria.</p>
      <div className="field"><label htmlFor="lot-qty">Quantidade a retirar</label>
        <input id="lot-qty" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} autoComplete="off" /></div>
    </Modal>
  );
}
