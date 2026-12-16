import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { KwanzaAssociateAdmin, KwanzaAssociateEdit } from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import './kwanzaIdentity.css';

/** Super Admin → Associados LPS Kwanza: ver tudo, editar, bloquear, reativar, eliminar e associar pessoas. */
const TABS = [['ALL', 'Todos'], ['ACTIVE', 'Ativos'], ['BLOCKED', 'Bloqueados'], ['DELETED', 'Eliminados']] as const;
const ST: Record<string, [string, string]> = { ACTIVE: ['Ativo', 'match'], BLOCKED: ['Bloqueado', 'pending'], DELETED: ['Eliminado', 'mismatch'] };
const kz = (n: number) => `${n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kz`;
const err = (e: unknown, m = 'Operação falhou.') => toast.error(e instanceof ApiError ? e.message : m);

function Editor({ id, onClose, onChanged }: { id: string; onClose(): void; onChanged(): void }) {
  const [a, setA] = useState<KwanzaAssociateAdmin | null>(null);
  const [f, setF] = useState<KwanzaAssociateEdit>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.kwanzaAssociates.get(id).then((x) => { setA(x); setF({ name: x.name, phone: x.phone, email: x.email ?? '', taxId: x.taxId ?? '', taxIdVerified: x.taxIdVerified, province: x.province ?? '', municipality: x.municipality ?? '', address: x.address ?? '', bio: x.bio ?? '' }); }).catch((e) => { err(e, 'Falha ao carregar.'); onClose(); }), [id, onClose]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); toast.success(ok); onChanged(); await load(); } catch (e) { err(e); } finally { setBusy(false); } };
  const set = (k: keyof KwanzaAssociateEdit) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  if (!a) return <div className="ki-modal" role="dialog" aria-modal="true"><div className="ki-box">A carregar…</div></div>;
  const dead = a.status === 'DELETED';
  const block = async () => { if (await confirmDialog({ title: 'Bloquear associado', message: `${a.name} deixa de entrar e as sessões abertas terminam já.`, confirmLabel: 'Bloquear', danger: true })) await run(() => api.kwanzaAssociates.status(a.id, 'BLOCKED'), 'Associado bloqueado.'); };
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Eliminar conta', message: `Apaga os dados pessoais, publicações e afiliações de ${a.name}. As vendas e comissões ficam, sem dados pessoais. Não pode ser desfeito.`, confirmLabel: 'Eliminar', danger: true }))) return;
    setBusy(true); try { await api.kwanzaAssociates.remove(a.id); toast.success('Conta eliminada.'); onChanged(); onClose(); } catch (e) { err(e); } finally { setBusy(false); }
  };
  return (
    <div className="ki-modal" role="dialog" aria-modal="true" aria-label={`Associado ${a.name}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ki-box">
        <header><b>{a.name} <small className="ka-code">{a.code}</small></b><span className={`ki-st ${ST[a.status]?.[1] ?? ''}`}>{ST[a.status]?.[0] ?? a.status}</span><button className="btn ghost" onClick={onClose}>Fechar</button></header>
        <div className="ka-stats">
          <div><small>Afiliações</small><b>{a.stats.affiliations}</b></div>
          <div><small>Publicados</small><b>{a.stats.published}</b></div>
          <div><small>Vendas</small><b>{a.stats.sales}</b></div>
          <div><small>Comissões</small><b>{kz(a.stats.commissions)}</b></div>
          <div><small>Saques por pagar</small><b>{a.stats.openWithdrawals}</b></div>
        </div>
        <form className="ka-form" onSubmit={(e) => { e.preventDefault(); void run(() => api.kwanzaAssociates.edit(a.id, f), 'Dados guardados.'); }}>
          <label className="field"><span>Nome</span><input value={f.name ?? ''} onChange={set('name')} disabled={dead} /></label>
          <label className="field"><span>Telefone</span><input value={f.phone ?? ''} onChange={set('phone')} inputMode="tel" disabled={dead} /></label>
          <label className="field"><span>Email</span><input type="email" value={f.email ?? ''} onChange={set('email')} disabled={dead} /></label>
          <label className="field"><span>NIF / BI</span><input value={f.taxId ?? ''} onChange={set('taxId')} disabled={dead} /></label>
          <label className="field ka-check"><input type="checkbox" checked={!!f.taxIdVerified} onChange={(e) => setF({ ...f, taxIdVerified: e.target.checked })} disabled={dead} /><span>NIF confirmado nas Finanças</span></label>
          <label className="field"><span>Província</span><input value={f.province ?? ''} onChange={set('province')} disabled={dead} /></label>
          <label className="field"><span>Município</span><input value={f.municipality ?? ''} onChange={set('municipality')} disabled={dead} /></label>
          <label className="field"><span>Endereço</span><input value={f.address ?? ''} onChange={set('address')} disabled={dead} /></label>
          <label className="field ka-wide"><span>Sobre</span><textarea rows={2} value={f.bio ?? ''} onChange={set('bio')} disabled={dead} /></label>
          {!dead ? (
            <footer className="fx-actions ka-wide">
              <button type="button" className="btn ka-del" disabled={busy} onClick={() => void remove()}>Eliminar conta</button>
              {a.status === 'BLOCKED'
                ? <button type="button" className="btn ka-react" disabled={busy} onClick={() => void run(() => api.kwanzaAssociates.status(a.id, 'ACTIVE'), 'Associado reativado.')}>Reativar</button>
                : <button type="button" className="btn ghost ka-block" disabled={busy} onClick={() => void block()}>Bloquear</button>}
              <button className="btn primary" disabled={busy}>Guardar</button>
            </footer>
          ) : null}
        </form>
      </div>
    </div>
  );
}

function NewAssociate({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', taxId: '', province: '' });
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ code: string; name: string; temp: string } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { const r = await api.kwanzaAssociates.create({ name: f.name, phone: f.phone, email: f.email || undefined, taxId: f.taxId || undefined, province: f.province || undefined }); setMade({ code: r.associate.code, name: r.associate.name, temp: r.tempPassword }); onDone(); }
    catch (er) { err(er); } finally { setBusy(false); }
  };
  return (
    <div className="ki-modal" role="dialog" aria-modal="true" aria-label="Associar ao LPS Kwanza" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ki-box">
        <header><b>Associar ao LPS Kwanza</b><button className="btn ghost" onClick={onClose}>Fechar</button></header>
        {made ? (
          <div className="ka-made">
            <p><b>{made.name}</b> · código {made.code}</p>
            <p>Senha temporária (só aparece agora; troca-se no 1.º acesso):</p>
            <code className="ka-temp">{made.temp}</code>
            <button className="btn ghost" onClick={() => void navigator.clipboard?.writeText(made.temp).then(() => toast.success('Copiada.'))}>Copiar</button>
          </div>
        ) : (
          <form className="ka-form" onSubmit={(e) => void go(e)}>
            <label className="field"><span>Nome completo</span><input value={f.name} onChange={set('name')} required minLength={3} /></label>
            <label className="field"><span>Telefone</span><input value={f.phone} onChange={set('phone')} inputMode="tel" required placeholder="9XX XXX XXX" /></label>
            <label className="field"><span>Email</span><input type="email" value={f.email} onChange={set('email')} /></label>
            <label className="field"><span>NIF / BI</span><input value={f.taxId} onChange={set('taxId')} /></label>
            <label className="field"><span>Província</span><input value={f.province} onChange={set('province')} /></label>
            <footer className="fx-actions ka-wide"><button className="btn primary" disabled={busy}>{busy ? 'A criar…' : 'Associar'}</button></footer>
          </form>
        )}
      </div>
    </div>
  );
}

export function KwanzaAssociatesAdmin() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('ALL');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<KwanzaAssociateAdmin[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => { api.kwanzaAssociates.list(tab, q.trim() || undefined).then((r) => { setRows(r.rows); setCounts(r.counts); }).catch((e) => err(e, 'Falha ao carregar.')); }, [tab, q]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <div className="fx-wrap ki">
      <div className="ki-top">
        <div className="ki-tabs" role="tablist">
          {TABS.map(([k, l]) => { const n = k === 'ALL' ? total : counts[k] ?? 0; return <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <i>{n}</i> : null}</button>; })}
        </div>
        <input className="ki-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, telefone, email, código ou NIF" aria-label="Procurar" />
        <button className="btn primary" onClick={() => setAdding(true)}>Associar pessoa</button>
      </div>
      {rows === null ? <div className="fx-card">A carregar…</div> : rows.length === 0 ? <div className="fx-card ki-empty">Sem associados</div> : (
        <div className="ki-list">
          {rows.map((r) => (
            <button key={r.id} className="fx-card ki-row" onClick={() => setOpen(r.id)}>
              <span className="ki-who"><b>{r.name}</b><small>{r.code} · {/^\d{9}$/.test(r.phone) ? `+244 ${r.phone}` : r.phone.startsWith('eliminado') ? '—' : r.phone}{r.email ? ` · ${r.email}` : ''}</small></span>
              <span className="ki-nif"><small>NIF</small><b>{r.taxId ?? '—'}</b>{r.taxIdVerified ? <em>Finanças</em> : null}</span>
              <span className={`ki-st ${ST[r.status]?.[1] ?? ''}`}>{ST[r.status]?.[0] ?? r.status}</span>
              <small className="ki-date">{new Date(r.createdAt).toLocaleDateString('pt-AO')}</small>
            </button>
          ))}
        </div>
      )}
      {open ? <Editor id={open} onClose={() => setOpen(null)} onChanged={load} /> : null}
      {adding ? <NewAssociate onClose={() => setAdding(false)} onDone={load} /> : null}
    </div>
  );
}
