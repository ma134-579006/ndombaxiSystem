import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { confirmDialog, readFileProgress, runTransfer, shrinkImage, toast } from '../components/feedback';
import { Modal, Switch } from '../components/ui';
import { STORE_URL } from '../config';
import { useAuth } from '../auth/AuthContext';
import { AffiliatesCard, BannersCard, MembersCard } from './StoreMarketing';
import { Complaints, FreezeDialog, ReturnPolicy, Reviews, StoreLocation, type KFreeze } from './KwanzaTrust';
import { formatKz } from '../format';

const kz = (n: number | string) => formatKz(n);
const dt = (s: string | null) => (s ? new Date(s).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

interface KProduct { id: string; stock: number; canPublish: boolean; /** Preço 0 Kz: não aparece no marketplace nem na loja online. */ noPrice?: boolean; sellNoStock?: boolean; code: string; name: string; imageUrl: string | null; published: boolean; percent: number | null; mode: 'OPEN' | 'RESTRICTED'; allowMarkup: boolean; maxMarkupPct: number | null; materials: string[] }
interface KRequest { id: string; status: string; productCode: string; product: string | null; associate: string; phone: string; photoUrl: string | null; note: string | null; commissionPct: number | null; basePct: number; markupPct: number | null; date: string }
interface KAssociate { id: string; name: string; phone: string; code: string; photoUrl: string | null; sales: number; pending: number; available: number; paid: number; requested: number; balance: number }
interface KSale { orderNumber: string; product: string; quantity: number; amount: number; associate: string; code: string; date: string; state?: 'AVAILABLE' | 'PENDING' | 'CANCELLED' }
interface KWithdrawal { postponedAt?: string | null; id: string; name: string; code?: string; amount: number; method: string; details: string | null; status: string; note: string | null; proofUrl: string | null; date: string; dueAt?: string; escalation?: string | null; extendedUntil?: string | null; refundRef?: string | null }
/** Tempo que falta até `iso` (null se já passou). */
const left = (iso: string | null | undefined, now: number) => { if (!iso) return null; const s = Math.floor((new Date(iso).getTime() - now) / 1000); if (s <= 0) return null; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h} h ${String(m).padStart(2, '0')} min`; };
interface KChat { associateId: string; name: string; phone: string; photoUrl: string | null; last: string; at: string; unread: number }
interface KMsg { id: string; sender: 'ASSOCIATE' | 'COMPANY'; senderName: string; body: string; createdAt: string }

type Tab = 'products' | 'requests' | 'posts' | 'associates' | 'sales' | 'withdrawals' | 'banks' | 'complaints' | 'reviews' | 'policy' | 'chat' | 'own';
const TABS: Array<[Tab, string]> = [['products', 'Produtos'], ['requests', 'Pedidos'], ['posts', 'Publicações'], ['associates', 'Associados'], ['sales', 'Vendas'], ['withdrawals', 'Saques'], ['banks', 'Bancos'], ['complaints', 'Reclamações'], ['reviews', 'Avaliações'], ['policy', 'Devoluções'], ['chat', 'Mensagens'], ['own', 'Loja de associados']];
const ST: Record<string, [string, string]> = { PENDING: ['Pendente', 'warn'], APPROVED: ['Aprovada', ''], REJECTED: ['Recusada', 'mute'], REQUESTED: ['Por pagar', 'warn'], PAID: ['Pago', ''], REFUNDED: ['Reembolsado', 'mute'] };

/** LPS Kwanza — página própria no painel de cada empresa (marketplace central + loja de associados). */
export function Kwanza({ onGo }: { onGo?(section: string): void } = {}) {
  const { companyCode } = useAuth();
  const [tab, setTab] = useState<Tab>(() => { try { return (sessionStorage.getItem('ndombaxi.kwanza.tab') as Tab) || 'products'; } catch { return 'products'; } });
  const [stats, setStats] = useState<{ pub: number; ready: number; total: number; missing: string[]; missingNoPct: number; req: number; assoc: number; pay: number; unread: number } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [banned, setBanned] = useState<{ reason: string } | null>(null);
  const [posterBusy, setPosterBusy] = useState(false);
  const printMembers = async () => {
    if (!companyCode || posterBusy) return;
    setPosterBusy(true);
    try {
      const { downloadMembersPoster } = await import('../pdf/membersPoster');
      await runTransfer({ title: 'A gerar o cartaz em PDF', kind: 'generate', task: () => downloadMembersPoster(companyCode) });
    } catch { toast.error('Não foi possível gerar o PDF do cartaz.'); } finally { setPosterBusy(false); }
  };
  useEffect(() => { api.kwanza.banks().then((r) => setBanned(r.banned)).catch(() => undefined); }, []);
  const go = (t: Tab) => { setTab(t); try { sessionStorage.setItem('ndombaxi.kwanza.tab', t); } catch { /* */ } };
  const loadStats = useCallback(async () => {
    const [p, r, a, w, c] = await Promise.all([
      api.kwanza.products().catch(() => []) as Promise<KProduct[]>, api.kwanza.requests().catch(() => []) as Promise<KRequest[]>,
      api.kwanza.associates().catch(() => []) as Promise<KAssociate[]>, api.kwanza.withdrawals().catch(() => []) as Promise<KWithdrawal[]>,
      api.kwanza.chats().catch(() => []) as Promise<KChat[]>,
    ]);
    // Prontos = com preço e com stock (ou venda sem stock). Os prontos que não estão publicados não aparecem
    // aos associados: o cartão mostra-os, para o «520» não parecer o total de produtos da empresa.
    const missing = p.filter((x) => x.canPublish && !x.published);
    setStats({ pub: p.filter((x) => x.published).length, ready: p.filter((x) => x.canPublish).length, total: p.length,
      missing: missing.filter((x) => (x.percent ?? 0) > 0).map((x) => x.code), missingNoPct: missing.filter((x) => !((x.percent ?? 0) > 0)).length, req: r.filter((x) => x.status === 'PENDING').length, assoc: a.length, pay: w.filter((x) => x.status === 'REQUESTED').reduce((s, x) => s + x.amount, 0), unread: c.reduce((s, x) => s + x.unread, 0) });
  }, []);
  useEffect(() => { void loadStats(); }, [loadStats, tab]);
  const publishMissing = async () => {
    if (!stats?.missing.length || publishing) return;
    if (!(await confirmDialog({ message: `Publicar no LPS Kwanza os ${stats.missing.length.toLocaleString('pt-PT')} produtos prontos que ainda não estão no marketplace? Ficam com a comissão que já têm.` }))) return;
    setPublishing(true);
    try {
      const r = await api.kwanza.saveProducts({ codes: stats.missing, published: true });
      toast.success(`${(stats.missing.length - (r.skipped ?? 0)).toLocaleString('pt-PT')} produto(s) publicados no marketplace`);
      await loadStats();
    } catch (e) { toast.error(e instanceof ApiError ? e.message : 'Não foi possível publicar.'); } finally { setPublishing(false); }
  };
  // Notificação com ligação direta (ref "requests", "withdrawals" ou "chat:<associado>") abre o separador certo.
  const [chatWith, setChatWith] = useState<string | null>(null);
  const [freezeCode, setFreezeCode] = useState<string | null>(null);
  useEffect(() => {
    const apply = () => {
      try {
        const r = sessionStorage.getItem('ndombaxi.kwanza.ref'); if (!r) return;
        sessionStorage.removeItem('ndombaxi.kwanza.ref');
        if (r.startsWith('chat:')) { setChatWith(r.slice(5)); go('chat'); } else if (TABS.some((t) => t[0] === r)) go(r as Tab);
      } catch { /* sem armazenamento */ }
    };
    apply();
    window.addEventListener('ndombaxi:kwanza-ref', apply);
    return () => window.removeEventListener('ndombaxi:kwanza-ref', apply);
  }, []);
  const base = STORE_URL.replace(/\/$/, '');
  return (
    <div className="vd-page">
      <div className="vd-head">
        <p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>LPS Kwanza</span><span className="sep">/</span><span>{TABS.find((t) => t[0] === tab)?.[1]}</span></p>
        <span className="spacer" />
        <a className="vd-btn" href={`${base}/kwanza`} target="_blank" rel="noopener noreferrer">Abrir o marketplace</a>
        {companyCode ? <a className="vd-btn outline" href={`${base}/${companyCode}/associados`} target="_blank" rel="noopener noreferrer">Abrir a loja de associados</a> : null}
        {companyCode ? <button className="vd-btn outline" onClick={() => void printMembers()} disabled={posterBusy}>{posterBusy ? 'A gerar…' : 'Imprimir loja de associados (PDF)'}</button> : null}
      </div>
      {banned ? <div className="kz-ban" role="alert"><b>Empresa banida do LPS Kwanza</b><span>{banned.reason}. Os produtos estão fora do marketplace até a equipa do LPS Kwanza readmitir a empresa.</span></div> : null}
      <div className="kz-kpis">
        <button className="vd-card kz-kpi" onClick={() => go('products')}><span>Produtos no marketplace</span><b>{stats ? stats.pub.toLocaleString('pt-PT') : '—'}</b>{stats ? <small className="kz-kpi-sub">de {stats.ready.toLocaleString('pt-PT')} prontos · {stats.total.toLocaleString('pt-PT')} produtos</small> : null}</button>
        <button className="vd-card kz-kpi" onClick={() => go('requests')}><span>Pedidos pendentes</span><b className={stats?.req ? 'warn' : ''}>{stats?.req ?? '—'}</b></button>
        <button className="vd-card kz-kpi" onClick={() => go('associates')}><span>Associados a vender</span><b>{stats?.assoc ?? '—'}</b></button>
        <button className="vd-card kz-kpi" onClick={() => go('withdrawals')}><span>Saques por pagar</span><b className={stats?.pay ? 'warn' : ''}>{stats ? kz(stats.pay) : '—'}</b></button>
      </div>
      {stats && (stats.missing.length > 0 || stats.missingNoPct > 0) ? (
        <div className="vd-card kz-missing" role="status">
          <div>
            <b>{(stats.missing.length + stats.missingNoPct).toLocaleString('pt-PT')} produto(s) prontos não estão no marketplace</b>
            <span>Os associados não os veem.{stats.missingNoPct ? ` ${stats.missingNoPct.toLocaleString('pt-PT')} não têm comissão: defina-a em «Configurar».` : ''}</span>
          </div>
          {stats.missing.length ? <button className="vd-btn" disabled={publishing} onClick={() => void publishMissing()}>{publishing ? 'A publicar…' : `Publicar os ${stats.missing.length.toLocaleString('pt-PT')}`}</button> : null}
        </div>
      ) : null}
      <div className="vd-card vd-filters">
        <div className="vd-seg kz-seg" role="tablist" aria-label="LPS Kwanza">
          {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>{l}{k === 'requests' && stats?.req ? <i className="kz-dot">{stats.req}</i> : null}{k === 'chat' && stats?.unread ? <i className="kz-dot">{stats.unread}</i> : null}</button>)}
        </div>
      </div>
      {tab === 'products' ? <Products onChange={loadStats} onGo={onGo} /> : tab === 'requests' ? <Requests onChange={loadStats} /> : tab === 'posts' ? <Posts onChat={(id) => { setChatWith(id); go('chat'); }} /> : tab === 'associates' ? <Associates key={freezeCode ?? ''} freezeCode={freezeCode} onChat={(id) => { setChatWith(id); go('chat'); }} />
        : tab === 'complaints' ? <Complaints onChange={loadStats} onFreeze={(code) => { setFreezeCode(code); go('associates'); }} /> : tab === 'reviews' ? <Reviews /> : tab === 'policy' ? <div className="kz-stack"><ReturnPolicy /><StoreLocation /></div>
        : tab === 'sales' ? <Sales /> : tab === 'withdrawals' ? <Withdrawals onChange={loadStats} /> : tab === 'banks' ? <Banks /> : tab === 'chat' ? <Chats key={chatWith ?? ''} initial={chatWith} onChange={loadStats} />
        : <div className="kz-own"><MembersCard /><BannersCard /><AffiliatesCard /></div>}
    </div>
  );
}

function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await fn()); setError(null); } catch (e) { setError(e instanceof ApiError ? e.message : 'Falha ao carregar.'); } }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  return { data, error, load, setError };
}
const Empty = ({ t }: { t: string }) => <div className="vd-empty">{t}</div>;

/* ── produtos ── */
function Products({ onChange, onGo }: { onChange(): void; onGo?(section: string): void }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'pub' | 'off'>('all');
  const { data, error, load, setError } = useLoad(() => api.kwanza.products(q || undefined) as Promise<KProduct[]>, [q]);
  const [edit, setEdit] = useState<KProduct | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [bulk, setBulk] = useState<'sel' | 'all' | null>(null);
  const rows = useMemo(() => (data ?? []).filter((p) => filter === 'all' || (filter === 'pub' ? p.published : !p.published)), [data, filter]);
  // Catálogos grandes: desenha 200 de cada vez (a seleção abrange sempre todos).
  const [shown, setShown] = useState(200);
  useEffect(() => { setShown(200); }, [q, filter]);
  const unpublish = async () => {
    if (!(await confirmDialog({ message: `Retirar ${sel.size} produto(s) do marketplace?` }))) return;
    setBusy(true);
    try { await api.kwanza.saveProducts({ codes: [...sel], published: false }); setSel(new Set()); await load(); onChange(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Falhou.'); } finally { setBusy(false); }
  };
  // Tempo real: stock, preços e estado voltam a ser lidos sozinhos.
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') void load(); };
    const t = window.setInterval(again, 30_000);
    window.addEventListener('focus', again);
    return () => { window.clearInterval(t); window.removeEventListener('focus', again); };
  }, [load]);
  const addStock = (p: KProduct) => { try { sessionStorage.setItem('ndombaxi.products.stockFor', `${p.id}|${p.code}`); } catch { /* sem armazenamento */ } onGo?.('products'); };
  const toggle = (code: string) => setSel((s) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; });
  return (
    <>
      <form className="vd-card vd-filters" onSubmit={(e) => e.preventDefault()}>
        <div className="vd-frow" style={{ alignItems: 'center' }}>
          <div className="vd-seg" role="group" aria-label="Estado">
            {([['all', 'Todos'], ['pub', 'Publicados'], ['off', 'Não publicados']] as const).map(([k, l]) => <button type="button" key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}
          </div>
          <label className="vd-f grow"><input className="vd-in" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pesquisar por nome ou código" aria-label="Pesquisar produtos" /></label>
          <button type="button" className="vd-btn outline" disabled={!data?.length} onClick={() => setBulk('all')}>{q.trim() ? 'Configurar os da pesquisa' : 'Configurar todos'}</button>
        </div>
      </form>
      {error ? <div className="vd-err" role="alert">{error}</div> : null}
      <div className="vd-card vd-tablecard">
        {sel.size ? <div className="vd-bulk"><strong>{sel.size} selecionado(s)</strong><span className="spacer" /><button className="vd-btn plain sm" onClick={() => setSel(new Set())}>Limpar</button><button className="vd-btn sm" disabled={busy} onClick={() => setBulk('sel')}>Configurar selecionados</button><button className="vd-btn danger sm" disabled={busy} onClick={() => void unpublish()}>Retirar do marketplace</button></div> : null}
        {!data ? <div className="vd-empty">A carregar…</div> : !rows.length ? <Empty t="Sem produtos." /> : (
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th className="ctr"><input type="checkbox" aria-label="Selecionar todos" checked={rows.length > 0 && rows.every((r) => sel.has(r.code))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.code)) : new Set())} /></th><th>Produto</th><th className="ctr">Stock</th><th className="ctr">Marketplace</th><th className="ctr">Comissão</th><th className="ctr">Afiliação</th><th className="ctr">Preço próprio</th><th /></tr></thead>
            <tbody>{rows.slice(0, shown).map((p) => (
              <tr key={p.code}>
                <td className="ctr"><input type="checkbox" checked={sel.has(p.code)} onChange={() => toggle(p.code)} aria-label={`Selecionar ${p.name}`} /></td>
                <td><div className="kz-prod">{p.imageUrl ? <img src={p.imageUrl} alt="" /> : <span className="kz-noimg" />}<div><button className="vd-link" onClick={() => setEdit(p)}>{p.name}</button><span className="sub">{p.code}</span></div></div></td>
                <td className="ctr">{p.canPublish ? (p.stock > 0 ? p.stock.toLocaleString('pt-PT') : p.sellNoStock ? 'Venda sem stock' : 'Por encomenda') : <span className="vd-badge warn" style={{ whiteSpace: 'nowrap' }}>{p.noPrice ? 'Sem preço' : 'Sem stock'}</span>}</td>
                <td className="ctr"><span className={`vd-badge${p.published ? '' : ' mute'}`}>{p.published ? 'Publicado' : 'Não publicado'}</span></td>
                <td className="ctr">{p.percent ? `${p.percent}%` : '—'}</td>
                <td className="ctr">{p.mode === 'RESTRICTED' ? <span className="vd-badge warn">Restrita</span> : 'Aberta'}</td>
                <td className="ctr">{p.allowMarkup ? `até ${p.maxMarkupPct ?? 100}%` : '—'}</td>
                <td className="ctr">{p.canPublish ? <button className="vd-btn outline sm" onClick={() => setEdit(p)}>Configurar</button> : p.noPrice ? <span className="vd-muted" style={{ fontSize: 12.5 }}>Defina o preço</span> : <button className="vd-btn sm" onClick={() => addStock(p)}>Adicionar stock</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {rows.length ? <div className="vd-tbar" style={{ gap: 12, flexWrap: 'wrap' }}><span>{Math.min(shown, rows.length).toLocaleString('pt-PT')} de {rows.length.toLocaleString('pt-PT')} produtos</span>{rows.length > shown ? <button type="button" className="vd-btn outline sm" onClick={() => setShown((n) => n + 200)}>Mostrar mais</button> : null}</div> : null}
      </div>
      {edit ? <ProductEditor p={edit} onAddStock={() => addStock(edit)} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load(); onChange(); }} /> : null}
      {bulk ? <BulkEditor codes={bulk === 'sel' ? [...sel] : null} q={q.trim()} total={bulk === 'sel' ? sel.size : null} onClose={() => setBulk(null)} onSaved={() => { setBulk(null); setSel(new Set()); void load(); onChange(); }} /> : null}
    </>
  );
}

/** Configura de uma vez os produtos marcados (codes) ou todos (codes = null; com pesquisa, só os da pesquisa). */
/* «Comissão» e «Acréscimo máximo» confundiam-se: quem escrevia a comissão nova no acréscimo ficava com a antiga. */
const PctHint = ({ of }: { of: 'commission' | 'max' }) => <p className="kz-note">{of === 'commission' ? 'O que o associado ganha em cada venda.' : 'Não é a comissão: é o limite do que o associado pode somar ao preço por sua conta.'}</p>;

function BulkEditor({ codes, q, total, onClose, onSaved }: { codes: string[] | null; q: string; total: number | null; onClose(): void; onSaved(): void }) {
  const [f, setF] = useState({ published: '' as '' | 'yes' | 'no', percent: '', mode: '' as '' | 'OPEN' | 'RESTRICTED', markup: '' as '' | 'yes' | 'no', maxMarkupPct: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pct = f.percent.trim() ? Number(f.percent.replace(',', '.')) : undefined;
  const max = f.maxMarkupPct.trim() ? Number(f.maxMarkupPct.replace(',', '.')) : undefined;
  const nothing = !f.published && pct === undefined && !f.mode && !f.markup && max === undefined;
  const save = async () => {
    if (pct !== undefined && !(pct > 0 && pct <= 90)) { setErr('Comissão entre 0,01 e 90 %.'); return; }
    if (max !== undefined && !(max >= 0 && max <= 100)) { setErr('Acréscimo máximo entre 0 e 100 %.'); return; }
    const changes = [pct !== undefined ? `comissão ${pct}%` : '', max !== undefined ? `acréscimo máximo ${max}%${pct === undefined ? ' (a comissão não muda)' : ''}` : ''].filter(Boolean).join(' e ');
    if (!codes && !(await confirmDialog({ message: `${q ? `Aplicar a todos os produtos da pesquisa “${q}”?` : 'Aplicar a TODOS os produtos da empresa?'}${changes ? ` Fica: ${changes}.` : ''}` }))) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.kwanza.saveProducts({
        ...(codes ? { codes } : { all: true, q: q || undefined }),
        ...(f.published ? { published: f.published === 'yes' } : {}), ...(pct !== undefined ? { percent: pct } : {}), ...(f.mode ? { mode: f.mode } : {}),
        ...(f.markup ? { allowMarkup: f.markup === 'yes' } : {}), ...(max !== undefined ? { maxMarkupPct: max } : {}),
      });
      if (r.skipped) {
        const why = [r.skippedNoCommission ? `${r.skippedNoCommission} sem comissão` : '', r.skippedNoStock ? `${r.skippedNoStock} sem stock` : '', r.skippedNoPrice ? `${r.skippedNoPrice} sem preço` : ''].filter(Boolean).join(', ');
        toast.warning(`${(r.updated - r.skipped).toLocaleString('pt-PT')} publicados; ${r.skipped.toLocaleString('pt-PT')} ficaram fora${why ? ` (${why})` : ''}.`);
      } else toast.success(f.published === 'yes' ? `${r.updated.toLocaleString('pt-PT')} produto(s) publicados no marketplace` : `${r.updated.toLocaleString('pt-PT')} produto(s) configurados${changes ? `: ${changes}` : ''}`);
      onSaved();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); } finally { setBusy(false); }
  };
  return (
    <Modal title={codes ? `Configurar ${total} produto(s)` : q ? `Configurar os produtos de “${q}”` : 'Configurar todos os produtos'} onClose={onClose}>
      {err ? <div className="vd-err" style={{ marginBottom: 10 }} role="alert">{err}</div> : null}
      <div className="kz-form">
        <label className="vd-f"><span>Marketplace</span><select className="vd-in" value={f.published} onChange={(e) => setF({ ...f, published: e.target.value as typeof f.published })}><option value="">Não alterar</option><option value="yes">Publicar</option><option value="no">Retirar</option></select></label>
        {/* «Não alterar» com comissão nova parecia publicar: só mudava a %; os não publicados continuavam fora. */}
        {!f.published ? <p className="kz-note warn">«Não alterar»: os produtos que não estão publicados continuam fora do marketplace. Para os associados os verem, escolha «Publicar».</p> : null}
        <label className="vd-f"><span>Comissão do associado (%)</span><input className="vd-in" inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value.replace(/[^\d.,]/g, '') })} placeholder="Não alterar" /></label>
        <PctHint of="commission" />
        <label className="vd-f"><span>Afiliação</span><select className="vd-in" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as typeof f.mode })}><option value="">Não alterar</option><option value="OPEN">Aberta (qualquer associado)</option><option value="RESTRICTED">Restrita (a empresa aprova)</option></select></label>
        <label className="vd-f"><span>Venda no preço do associado</span><select className="vd-in" value={f.markup} onChange={(e) => setF({ ...f, markup: e.target.value as typeof f.markup })}><option value="">Não alterar</option><option value="yes">Permitir</option><option value="no">Não permitir</option></select></label>
        {f.markup !== 'no' ? <><label className="vd-f"><span>Acréscimo máximo (%)</span><input className="vd-in" inputMode="decimal" value={f.maxMarkupPct} onChange={(e) => setF({ ...f, maxMarkupPct: e.target.value.replace(/[^\d.,]/g, '') })} placeholder="Não alterar" /></label>
          <PctHint of="max" /></> : null}
        {max !== undefined && pct === undefined ? <p className="kz-note warn" role="status">A comissão não vai mudar. Para a mudar, preencha «Comissão do associado».</p> : null}
        <button className="vd-btn" disabled={busy || nothing} onClick={() => void save()}>{busy ? 'A guardar…' : 'Aplicar'}</button>
      </div>
    </Modal>
  );
}

function ProductEditor({ p, onClose, onSaved, onAddStock }: { p: KProduct; onClose(): void; onSaved(): void; onAddStock(): void }) {
  const [f, setF] = useState({ published: p.canPublish && (p.published || !p.percent), percent: p.percent == null ? '' : String(p.percent), mode: p.mode, allowMarkup: p.allowMarkup, maxMarkupPct: p.maxMarkupPct == null ? '' : String(p.maxMarkupPct), materials: p.materials.join('\n') });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.kwanza.saveProduct(p.code, { published: f.published, percent: f.percent ? Number(f.percent.replace(',', '.')) : null, mode: f.mode, allowMarkup: f.allowMarkup, maxMarkupPct: f.maxMarkupPct ? Number(f.maxMarkupPct.replace(',', '.')) : null, materials: f.materials.split(/\s+/).map((x) => x.trim()).filter(Boolean) });
      toast.success(f.published ? 'Publicado no LPS Kwanza' : 'Guardado'); onSaved();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); } finally { setBusy(false); }
  };
  return (
    <Modal title={p.name} onClose={onClose}>
      {err ? <div className="vd-err" style={{ marginBottom: 10 }}>{err}</div> : null}
      <div className="kz-form">
        {p.canPublish
          ? <div className="switch-row"><strong>Publicar no LPS Kwanza</strong><Switch checked={f.published} onChange={(v) => setF({ ...f, published: v })} /></div>
          : p.noPrice
            ? <div className="switch-row"><strong>Sem preço: defina o preço do produto para o publicar</strong></div>
            : <div className="switch-row"><strong>Sem stock</strong><button type="button" className="vd-btn sm" onClick={onAddStock}>Adicionar stock</button></div>}
        <label className="vd-f"><span>Comissão do associado (%)</span><input className="vd-in" inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value })} /></label>
        <PctHint of="commission" />
        <label className="vd-f"><span>Afiliação</span><select className="vd-in" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as 'OPEN' | 'RESTRICTED' })}><option value="OPEN">Aberta (qualquer associado)</option><option value="RESTRICTED">Restrita (a empresa aprova)</option></select></label>
        <div className="switch-row"><strong>Venda no teu preço</strong><Switch checked={f.allowMarkup} onChange={(v) => setF({ ...f, allowMarkup: v })} /></div>
        {f.allowMarkup ? <><label className="vd-f"><span>Acréscimo máximo (%)</span><input className="vd-in" inputMode="decimal" value={f.maxMarkupPct} onChange={(e) => setF({ ...f, maxMarkupPct: e.target.value })} /></label>
          <PctHint of="max" /></> : null}
        <label className="vd-f"><span>Materiais de divulgação (uma ligação por linha)</span><textarea className="vd-in" rows={3} value={f.materials} onChange={(e) => setF({ ...f, materials: e.target.value })} /></label>
        <button className="vd-btn" disabled={busy} onClick={() => void save()}>{busy ? 'A guardar…' : 'Guardar'}</button>
      </div>
    </Modal>
  );
}

/* ── pedidos de afiliação ── */
function Requests({ onChange }: { onChange(): void }) {
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const { data, error, load, setError } = useLoad(() => api.kwanza.requests() as Promise<KRequest[]>);
  const [pct, setPct] = useState<Record<string, string>>({});
  const rows = (data ?? []).filter((r) => filter === 'ALL' || r.status === 'PENDING');
  const decide = async (r: KRequest, status?: 'APPROVED' | 'REJECTED') => {
    const raw = pct[r.id];
    try { await api.kwanza.decide(r.id, { status, commissionPct: raw === undefined ? undefined : raw === '' ? null : Number(raw.replace(',', '.')) }); setPct((x) => { const n = { ...x }; delete n[r.id]; return n; }); toast.success(status === 'APPROVED' ? 'Afiliação aprovada' : status === 'REJECTED' ? 'Afiliação recusada' : 'Comissão negociada guardada'); await load(); onChange(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível.'); }
  };
  return (
    <>
      <div className="vd-card vd-filters"><div className="vd-seg">{([['PENDING', 'Pendentes'], ['ALL', 'Todos']] as const).map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div></div>
      {error ? <div className="vd-err">{error}</div> : null}
      <div className="vd-card vd-tablecard">
        {!data ? <div className="vd-empty">A carregar…</div> : !rows.length ? <Empty t={filter === 'PENDING' ? 'Sem pedidos pendentes.' : 'Sem pedidos.'} /> : (
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th>Associado</th><th>Produto</th><th>Data</th><th className="ctr">Estado</th><th className="ctr">% negociada</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><div className="kz-prod">{r.photoUrl ? <img src={r.photoUrl} alt="" className="round" /> : <span className="kz-av">{r.associate.slice(0, 1)}</span>}<div><strong>{r.associate}</strong><span className="sub">{r.phone}</span>{r.note ? <span className="sub">“{r.note}”</span> : null}</div></div></td>
                <td>{r.product ?? r.productCode}<span className="sub">base {r.basePct}%{r.markupPct ? ` · preço próprio +${r.markupPct}%` : ''}</span></td>
                <td>{dt(r.date)}</td>
                <td className="ctr"><span className={`vd-badge ${ST[r.status]?.[1] ?? ''}`}>{ST[r.status]?.[0] ?? r.status}</span></td>
                <td className="ctr"><input className="vd-in kz-pct" inputMode="decimal" placeholder={String(r.basePct)} value={pct[r.id] ?? (r.commissionPct == null ? '' : String(r.commissionPct))} onChange={(e) => setPct({ ...pct, [r.id]: e.target.value })} aria-label="Comissão negociada" /></td>
                <td className="ctr"><div className="kz-acts">
                  {r.status !== 'APPROVED' ? <button className="vd-btn sm" onClick={() => void decide(r, 'APPROVED')}>Aprovar</button> : null}
                  {r.status === 'PENDING' ? <button className="vd-btn danger sm" onClick={() => void decide(r, 'REJECTED')}>Recusar</button> : null}
                  {pct[r.id] !== undefined && r.status === 'APPROVED' ? <button className="vd-btn outline sm" onClick={() => void decide(r)}>Guardar %</button> : null}
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

/* ── associados ── */
function Associates({ onChat, freezeCode }: { onChat(id: string): void; freezeCode?: string | null }) {
  const { data, error, setError, load: reload } = useLoad(() => api.kwanza.associates() as Promise<KAssociate[]>);
  const [frozen, setFrozen] = useState<Map<string, KFreeze>>(new Map());
  const [freezing, setFreezing] = useState<KAssociate | null>(null);
  const [asked, setAsked] = useState(false);
  const loadFrozen = useCallback(() => { api.kwanza.freezes().then((f) => setFrozen(new Map(f.map((x) => [x.associateId, x])))).catch(() => undefined); }, []);
  useEffect(() => { loadFrozen(); const t = window.setInterval(loadFrozen, 10_000); return () => window.clearInterval(t); }, [loadFrozen]);
  // Vindo de uma reclamação: abre logo a janela de congelar desse associado.
  useEffect(() => { if (asked || !freezeCode || !data) return; const a = data.find((x) => x.code === freezeCode); setAsked(true); if (a) setFreezing(a); }, [asked, freezeCode, data]);
  const unfreeze = async (a: KAssociate) => {
    if (!(await confirmDialog({ message: `Descongelar o saldo de ${a.name}?` }))) return;
    try { await api.kwanza.unfreeze(a.id); toast.success('Saldo descongelado'); loadFrozen(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Falhou.'); }
  };
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  return (
    <>
      {error ? <div className="vd-err">{error}</div> : null}
      <div className="vd-card vd-filters" style={{ justifyContent: 'space-between' }}>
        <span className="sub">Associados que vendem os seus produtos no LPS Kwanza.</span>
        <button className="vd-btn sm" onClick={() => setAdding(true)}>+ Adicionar associado</button>
      </div>
      <div className="vd-card vd-tablecard">
        {!data ? <div className="vd-empty">A carregar…</div> : !data.length ? <Empty t="Ainda sem associados. Use «Adicionar associado» para criar um sem passar pelo registo do site." /> : (
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th>Associado</th><th className="ctr">Código</th><th className="ctr">Vendas</th><th className="num">Em processo</th><th className="num">A pagar</th><th className="num">Por pagar (pedido)</th><th className="num">Pago</th><th /></tr></thead>
            <tbody>{data.map((a) => <tr key={a.id}><td><div className="kz-prod">{a.photoUrl ? <img src={a.photoUrl} alt="" className="round" /> : <span className="kz-av">{a.name.slice(0, 1)}</span>}<div><strong>{a.name}</strong><span className="sub">{a.phone}</span></div></div></td><td className="ctr">{a.code}</td><td className="ctr">{a.sales}</td><td className="num">{kz(a.pending)}</td><td className="num"><strong>{kz(a.balance)}</strong></td><td className="num">{kz(a.requested)}</td><td className="num">{kz(a.paid)}</td><td className="ctr" style={{ whiteSpace: 'nowrap' }}>{frozen.has(a.id) ? <span className="vd-badge warn" title={frozen.get(a.id)!.reason}>Congelado</span> : null} <button className="vd-btn outline sm" onClick={() => setViewing(a.id)}>Ver ficha</button> <button className="vd-btn outline sm" onClick={() => onChat(a.id)}>Mensagem</button> {frozen.has(a.id) ? <button className="vd-btn plain sm" onClick={() => void unfreeze(a)}>Descongelar</button> : <button className="vd-btn danger sm" onClick={() => setFreezing(a)}>Congelar saldo</button>}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
      {freezing ? <FreezeDialog associateId={freezing.id} name={freezing.name} onClose={() => setFreezing(null)} onDone={() => { setFreezing(null); loadFrozen(); }} /> : null}
      {adding ? <NewAssociate onClose={() => setAdding(false)} onDone={() => { setAdding(false); void reload(); }} /> : null}
      {viewing ? <AssociateCard id={viewing} onClose={() => setViewing(null)} onChat={(id) => { setViewing(null); onChat(id); }} /> : null}
    </>
  );
}

/* ── novo associado (sem passar pelo registo do site) ── */
const novaSenha = () => { const c = 'abcdefghjkmnpqrstuvwxyz23456789'; const a = new Uint32Array(8); crypto.getRandomValues(a); return Array.from(a, (x) => c[x % c.length]).join(''); };
function NewAssociate({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', password: novaSenha() });
  const [doc, setDoc] = useState<{ name: string; data: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ name: string; code: string; login: string; password: string } | null>(null);
  // Um só pedido de cada vez: um duplo clique criava o associado e o 2.º pedido dizia «já existe».
  const enviando = useRef(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const pick = async (file?: File) => {
    if (!file) return;
    if (file.size > 2_000_000) { setErr('Documento até 2 MB (imagem ou PDF).'); return; }
    let data = await readFileProgress(file);
    if (data.startsWith('data:image/')) data = await shrinkImage(data, 1600, 0.85);
    setDoc({ name: file.name, data }); setErr(null);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (f.password.length < 1 || f.password.length > 8) { setErr('A senha temporária tem de ter de 1 a 8 caracteres.'); return; }
    if (enviando.current) return;
    enviando.current = true;
    setBusy(true);
    try {
      const a = await api.kwanza.createAssociate({ name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim() || undefined, document: doc?.data, password: f.password });
      setDone({ name: a.name, code: a.code, login: f.phone.trim(), password: f.password });
      toast.success('Associado criado');
    } catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível criar.'); } finally { setBusy(false); enviando.current = false; }
  };
  if (done) {
    return (
      <Modal title="Associado criado" onClose={onDone} footer={<button className="vd-btn" onClick={onDone}>Concluir</button>}>
        <p>Entregue estes dados a <strong>{done.name}</strong>. No primeiro acesso ao LPS Kwanza vai ter de trocar a senha.</p>
        <div className="vd-card" style={{ display: 'grid', gap: 6 }}>
          <div>Entrar com: <strong>{done.login}</strong></div>
          <div>Senha temporária: <strong style={{ letterSpacing: 1 }}>{done.password}</strong></div>
          <div>Código do associado: <strong>{done.code}</strong></div>
        </div>
        <button className="vd-btn outline sm" style={{ marginTop: 10 }} onClick={() => { void navigator.clipboard?.writeText(`LPS Kwanza — entrar com ${done.login} e a senha temporária ${done.password} (troque-a no 1.º acesso).`).then(() => toast.success('Copiado')); }}>Copiar dados</button>
      </Modal>
    );
  }
  return (
    <Modal title="Adicionar associado" onClose={onClose} footer={<><button className="vd-btn outline" type="button" onClick={onClose}>Cancelar</button><button className="vd-btn" form="kz-new-assoc" disabled={busy}>{busy ? 'A criar…' : 'Criar associado'}</button></>}>
      <form id="kz-new-assoc" className="kz-form" onSubmit={(e) => void save(e)}>
        <label className="vd-f"><span>Nome completo *</span><input className="vd-in" required minLength={3} maxLength={120} value={f.name} onChange={set('name')} autoComplete="off" /></label>
        <label className="vd-f"><span>Telefone *</span><input className="vd-in" required inputMode="tel" placeholder="9XX XXX XXX" value={f.phone} onChange={set('phone')} autoComplete="off" /></label>
        <label className="vd-f"><span>Email</span><input className="vd-in" type="email" value={f.email} onChange={set('email')} autoComplete="off" /></label>
        <label className="vd-f"><span>Documento (opcional)</span>
          <span className="vd-btn outline sm" style={{ cursor: 'pointer', justifySelf: 'start' }}>{doc ? 'Trocar documento' : 'Anexar documento'}</span>
          <input type="file" accept="image/*,application/pdf" hidden onChange={(e) => void pick(e.target.files?.[0])} />
          {doc ? <small className="sub">{doc.name}</small> : null}
        </label>
        <label className="vd-f"><span>Senha temporária * (1 a 8 caracteres)</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <input className="vd-in" required minLength={1} maxLength={8} value={f.password} onChange={set('password')} autoComplete="off" style={{ flex: 1 }} />
            <button type="button" className="vd-btn outline sm" onClick={() => setF({ ...f, password: novaSenha() })}>Gerar</button>
          </span>
          <small className="sub">O associado é obrigado a trocá-la no primeiro acesso.</small>
        </label>
        {err ? <div className="vd-err">{err}</div> : null}
      </form>
    </Modal>
  );
}

/* ── documento de identidade do associado (a empresa controla os seus associados) ── */
const ID_LABEL: Record<string, [string, string]> = {
  MATCH: ['Documento confere com as Finanças', 'ok'], MISMATCH: ['Documento NÃO confere', 'bad'],
  UNCLEAR: ['Documento ilegível', 'warn'], PENDING: ['Em verificação automática', 'warn'],
};
function IdDocument({ a }: { a: { id: string; name: string; code: string; taxId: string | null; taxIdVerified: boolean; idCheckStatus: string; idCheckNote?: string | null; hasDocument: boolean } }) {
  const [doc, setDoc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [label, tone] = ID_LABEL[a.idCheckStatus] ?? [a.idCheckStatus, ''];
  const show = async () => {
    setBusy(true); setErr(null);
    try { setDoc((await api.kwanza.associateDocument(a.id)).document); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível abrir o documento.'); }
    finally { setBusy(false); }
  };
  return (
    <section className="vd-card kz-iddoc" aria-label="Documento de identidade">
      <header><strong>Documento de identidade</strong><span className={`vd-badge ${tone}`}>{label}</span></header>
      <dl>
        <div><dt>NIF / BI</dt><dd>{a.taxId ?? '—'}{a.taxIdVerified ? ' · confirmado nas Finanças' : ''}</dd></div>
        <div><dt>Leitura automática (IA)</dt><dd>{a.idCheckNote || '—'}</dd></div>
      </dl>
      {!a.hasDocument ? <p className="sub" style={{ margin: 0 }}>Este associado não enviou documento.</p>
        : !doc ? <button className="vd-btn outline" onClick={() => void show()} disabled={busy}>{busy ? 'A abrir…' : 'Ver documento'}</button>
        : doc.startsWith('data:application/pdf') ? <a className="vd-btn" href={doc} download={`documento-${a.code}.pdf`}>Descarregar PDF do documento</a>
        : <img src={doc} alt={`Documento de identidade de ${a.name}`} className="kz-iddoc-img" />}
      {err ? <div className="vd-err">{err}</div> : null}
      <p className="sub" style={{ margin: 0 }}>Dados pessoais: use só para controlar o associado. Cada consulta fica registada.</p>
    </section>
  );
}

/* ── ficha do associado ── */
interface KAssocDetail {
  id: string; name: string; phone: string; email: string | null; code: string; photoUrl: string | null; taxId: string | null; taxIdVerified: boolean; idCheckStatus: string; idCheckNote?: string | null; hasDocument: boolean;
  province: string | null; municipality: string | null; address: string | null; bio: string | null; status: string; interests: string[]; since: string; addedByCompany: boolean; mustChangePassword: boolean;
  avgCommissionPct: number | null;
  products: { id: string; product: string; productCode: string; published: boolean; companyHidden: boolean; commissionPct: number; markupPct: number; basePrice: number; price: number; profitPerUnit: number }[];
  totals: KAssociate | null;
}
function AssociateCard({ id, onClose, onChat }: { id: string; onClose(): void; onChat(id: string): void }) {
  const { data, error } = useLoad(() => api.kwanza.associate(id) as Promise<KAssocDetail>, [id]);
  const a = data;
  return (
    <Modal title="Ficha do associado" wide onClose={onClose} footer={a ? <button className="vd-btn outline" onClick={() => onChat(a.id)}>Enviar mensagem</button> : undefined}>
      {error ? <div className="vd-err">{error}</div> : !a ? <div className="vd-empty">A carregar…</div> : (
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="kz-prod">{a.photoUrl ? <img src={a.photoUrl} alt="" className="round" style={{ width: 56, height: 56 }} /> : <span className="kz-av">{a.name.slice(0, 1)}</span>}
            <div><strong>{a.name}</strong><span className="sub">Código {a.code} · {a.phone}{a.email ? ` · ${a.email}` : ''}</span>
              <span className="sub">Desde {dt(a.since)}{a.addedByCompany ? ' · criado pela sua empresa' : ''}{a.mustChangePassword ? ' · ainda não trocou a senha temporária' : ''}</span></div></div>
          <div className="vd-card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <div><small className="sub">Taxa de lucro média</small><b>{a.avgCommissionPct == null ? '—' : `${a.avgCommissionPct}%`}</b></div>
            <div><small className="sub">Vendas</small><b>{a.totals?.sales ?? 0}</b></div>
            <div><small className="sub">Ganho (a pagar)</small><b>{kz(a.totals?.balance ?? 0)}</b></div>
            <div><small className="sub">Pago</small><b>{kz(a.totals?.paid ?? 0)}</b></div>
            <div><small className="sub">NIF / BI</small><b>{a.taxId ?? '—'}{a.taxIdVerified ? ' ✓' : ''}</b></div>
            <div><small className="sub">Localização</small><b>{[a.municipality, a.province].filter(Boolean).join(', ') || '—'}</b></div>
          </div>
          {a.bio ? <p style={{ margin: 0 }}>{a.bio}</p> : null}
          <IdDocument a={a} />
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th>Produto</th><th className="ctr">Estado</th><th className="num">Preço da empresa</th><th className="num">Preço do associado</th><th className="ctr">Comissão</th><th className="num">Lucro por unidade</th></tr></thead>
            <tbody>{a.products.length ? a.products.map((p) => (
              <tr key={p.id}><td>{p.product}<span className="sub">{p.productCode}</span></td>
                <td className="ctr"><span className={`vd-badge ${p.published ? 'ok' : p.companyHidden ? 'warn' : ''}`}>{p.published ? 'Publicado' : p.companyHidden ? 'Tirado pela empresa' : 'Não publicado'}</span></td>
                <td className="num">{kz(p.basePrice)}</td><td className="num">{kz(p.price)}{p.markupPct ? <span className="sub">+{p.markupPct}%</span> : null}</td>
                <td className="ctr">{p.commissionPct}%</td><td className="num"><strong>{kz(p.profitPerUnit)}</strong></td></tr>
            )) : <tr><td colSpan={6}><Empty t="Ainda sem produtos seus aprovados." /></td></tr>}</tbody>
          </table></div>
        </div>
      )}
    </Modal>
  );
}

/* ── publicações dos associados ── */
interface KPost {
  id: string; productCode: string; product: string; productImage: string | null; published: boolean; companyHidden: boolean; publishedAt: string | null;
  postImages: string[]; companyImages: string[]; videoUrl: string | null; caption: string | null;
  associate: { id: string; name: string; phone: string; code: string; photoUrl: string | null };
  basePrice: number; price: number; commissionPct: number; markupPct: number; profitPerUnit: number; sales: number; earned: number;
}
function Posts({ onChat }: { onChat(id: string): void }) {
  const { data, error, load, setError } = useLoad(() => api.kwanza.posts() as Promise<KPost[]>);
  const [filter, setFilter] = useState<'ALL' | 'ON' | 'OFF'>('ALL');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<string | null>(null);
  const rows = (data ?? []).filter((p) => (filter === 'ALL' || (filter === 'ON' ? p.published : !p.published))
    && (!q.trim() || `${p.product} ${p.productCode} ${p.associate.name} ${p.associate.code}`.toLowerCase().includes(q.trim().toLowerCase())));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const setPub = async (ids: string[], published: boolean) => {
    if (!published && !(await confirmDialog({ message: `Tirar ${ids.length === 1 ? 'esta publicação' : `${ids.length} publicações`} do marketplace? O associado não a pode voltar a publicar sem a sua autorização.` }))) return;
    if (!ids.length) { toast.warning('Nada para repor: só se repõe o que a empresa tirou.'); return; }
    try { for (const id of ids) await api.kwanza.updatePost(id, { published }); toast.success(published ? 'Reposto (fica no marketplace se o associado o tinha publicado)' : 'Publicação tirada do marketplace'); setSel(new Set()); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Falhou.'); }
  };
  const addImages = async (p: KPost, files: FileList | null) => {
    if (!files?.length) return;
    const room = 6 - p.companyImages.length;
    if (room <= 0) { toast.warning('Já tem 6 imagens da empresa nesta publicação.'); return; }
    try {
      const out: string[] = [];
      for (const f of Array.from(files).slice(0, room)) { const d = await readFileProgress(f); out.push(await shrinkImage(d, 1400, 0.85)); }
      await api.kwanza.updatePost(p.id, { companyImages: [...p.companyImages, ...out] });
      toast.success('Imagens juntadas à publicação'); await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Falhou.'); }
  };
  const removeImage = async (p: KPost, i: number) => {
    try { await api.kwanza.updatePost(p.id, { companyImages: p.companyImages.filter((_, k) => k !== i) }); await load(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Falhou.'); }
  };
  return (
    <>
      <div className="vd-card vd-filters" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="vd-seg">{([['ALL', 'Todas'], ['ON', 'No marketplace'], ['OFF', 'Fora do marketplace']] as const).map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
        <input className="vd-in" placeholder="Procurar produto ou associado…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: '1 1 220px', minWidth: 0 }} />
        {sel.size ? <span style={{ display: 'flex', gap: 8 }}>
          <button className="vd-btn danger sm" onClick={() => void setPub([...sel], false)}>Tirar do marketplace ({sel.size})</button>
          <button className="vd-btn outline sm" onClick={() => void setPub([...sel].filter((id) => rows.find((r) => r.id === id)?.companyHidden), true)}>Repor ({[...sel].filter((id) => rows.find((r) => r.id === id)?.companyHidden).length})</button>
        </span> : null}
      </div>
      {error ? <div className="vd-err">{error}</div> : null}
      {!data ? <div className="vd-card"><div className="vd-empty">A carregar…</div></div> : !rows.length ? <div className="vd-card"><Empty t="Ainda sem publicações dos associados." /></div> : (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))' }}>
          {rows.map((p) => {
            const imgs = [...p.postImages, ...p.companyImages];
            const cover = imgs[0] ?? p.productImage;
            return (
              <div key={p.id} className="vd-card" style={{ display: 'grid', gap: 10, alignContent: 'start', outline: sel.has(p.id) ? '2px solid var(--nx-primary, #2430e8)' : undefined }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} aria-label={`Selecionar ${p.product}`} />
                  <span className={`vd-badge ${p.published ? 'ok' : p.companyHidden ? 'warn' : ''}`}>{p.published ? 'No marketplace' : p.companyHidden ? 'Tirado pela empresa' : 'Não publicado'}</span>
                </label>
                {cover ? <img src={cover} alt="" style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 10 }} loading="lazy" /> : null}
                <div><strong>{p.product}</strong><span className="sub">{p.productCode} · {kz(p.price)}{p.markupPct ? ` (preço próprio +${p.markupPct}%)` : ''}</span></div>
                {p.caption ? <p className="sub" style={{ margin: 0 }}>{p.caption}</p> : null}
                <button className="kz-prod" style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer' }} onClick={() => setViewing(p.associate.id)}>
                  {p.associate.photoUrl ? <img src={p.associate.photoUrl} alt="" className="round" /> : <span className="kz-av">{p.associate.name.slice(0, 1)}</span>}
                  <div><strong>{p.associate.name}</strong><span className="sub">Comissão {p.commissionPct}% · lucro {kz(p.profitPerUnit)}/un. · {p.sales} vendas</span></div>
                </button>
                {p.companyImages.length ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {p.companyImages.map((src, i) => (
                      <span key={src.slice(-40) + i} style={{ position: 'relative' }}>
                        <img src={src} alt="" style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 8 }} />
                        <button aria-label="Tirar imagem" title="Tirar imagem" className="vd-btn plain sm" style={{ position: 'absolute', top: -8, right: -8, minWidth: 0, padding: '0 6px' }} onClick={() => void removeImage(p, i)}>×</button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="kz-acts" style={{ flexWrap: 'wrap' }}>
                  {p.published
                    ? <button className="vd-btn danger sm" onClick={() => void setPub([p.id], false)}>Tirar do marketplace</button>
                    : p.companyHidden ? <button className="vd-btn sm" onClick={() => void setPub([p.id], true)}>Repor no marketplace</button> : null}
                  <label className="vd-btn outline sm" style={{ cursor: 'pointer' }}>Juntar imagens<input type="file" accept="image/*" multiple hidden onChange={(e) => { void addImages(p, e.target.files); e.target.value = ''; }} /></label>
                  <button className="vd-btn plain sm" onClick={() => onChat(p.associate.id)}>Mensagem</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {viewing ? <AssociateCard id={viewing} onClose={() => setViewing(null)} onChat={(id) => { setViewing(null); onChat(id); }} /> : null}
    </>
  );
}

/* ── vendas por associados ── */
function Sales() {
  const { data, error } = useLoad(() => api.kwanza.sales() as Promise<KSale[]>);
  const sum = (k: KSale['state']) => (data ?? []).filter((x) => (x.state ?? 'PENDING') === k).reduce((s, x) => s + x.amount, 0);
  return (
    <>
      {error ? <div className="vd-err">{error}</div> : null}
      <div className="vd-card vd-tablecard">
        <div className="vd-tbar"><div className="vd-sum"><span>{data?.length ?? 0} linha(s)</span><span>Comissões confirmadas: <strong>{kz(sum('AVAILABLE'))}</strong></span><span>Por confirmar: <strong>{kz(sum('PENDING'))}</strong></span></div></div>
        {!data ? <div className="vd-empty">A carregar…</div> : !data.length ? <Empty t="Sem vendas por associados." /> : (
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th>Data</th><th>Encomenda</th><th>Produto</th><th>Associado</th><th className="ctr">Estado</th><th className="num">Comissão</th></tr></thead>
            <tbody>{data.map((s, i) => <tr key={`${s.orderNumber}-${i}`}><td>{dt(s.date)}</td><td><strong>{s.orderNumber}</strong></td><td>{s.product} × {s.quantity}</td><td>{s.associate}<span className="sub">{s.code}</span></td><td className="ctr"><span className={`vd-badge${s.state === 'AVAILABLE' ? '' : s.state === 'CANCELLED' ? ' warn' : ' mute'}`}>{s.state === 'AVAILABLE' ? 'Confirmada' : s.state === 'CANCELLED' ? 'Cancelada' : 'Por confirmar'}</span></td><td className="num">{s.state === 'CANCELLED' ? <s>{kz(s.amount)}</s> : kz(s.amount)}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

/* ── saques ── */
function Withdrawals({ onChange }: { onChange(): void }) {
  const { data, error, load, setError } = useLoad(() => api.kwanza.withdrawals() as Promise<KWithdrawal[]>);
  const [paying, setPaying] = useState<KWithdrawal | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
  // A empresa não recusa saques: adia uma vez, com motivo e nova data (até 7 dias depois do prazo).
  const [rejecting, setRejecting] = useState<KWithdrawal | null>(null);
  const [why, setWhy] = useState('');
  const [until, setUntil] = useState('');
  const [rules, setRules] = useState<{ postponeMaxDays: number; postponeReasonMin: number }>({ postponeMaxDays: 7, postponeReasonMin: 10 });
  useEffect(() => { api.kwanza.rules().then(setRules).catch(() => undefined); }, []);
  const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const reject = (w: KWithdrawal) => { setWhy(''); setUntil(localInput(new Date(new Date(w.dueAt ?? w.date).getTime() + 2 * 86_400_000))); setRejecting(w); };
  const doReject = async () => {
    if (!rejecting) return;
    try { await api.kwanza.postpone(rejecting.id, why.trim(), new Date(until).toISOString()); toast.success('Saque adiado'); setRejecting(null); await load(); onChange(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Não foi possível.'); setRejecting(null); }
  };
  return (
    <>
      {error ? <div className="vd-err">{error}</div> : null}
      <div className="vd-card vd-tablecard">
        {!data ? <div className="vd-empty">A carregar…</div> : !data.length ? <Empty t="Sem pedidos de saque." /> : (
          <div className="vd-tablewrap"><table className="vd-table">
            <thead><tr><th>Data</th><th>Associado</th><th className="num">Valor</th><th>Receber por</th><th>Prazo</th><th className="ctr">Estado</th><th /></tr></thead>
            <tbody>{data.map((w) => (
              <tr key={w.id} className={w.status === 'REQUESTED' && !left(w.extendedUntil ?? w.dueAt, now) ? 'kz-late' : ''}>
                <td>{dt(w.date)}</td><td><strong>{w.name}</strong>{w.code ? <span className="sub">Código {w.code}</span> : null}</td><td className="num"><strong>{kz(w.amount)}</strong></td>
                <td>{w.method}{w.details ? <span className="sub">{w.details}</span> : null}{w.note ? <span className="sub">{w.note}</span> : null}</td>
                <td>{w.status === 'REQUESTED' ? (() => { const l = left(w.extendedUntil ?? w.dueAt, now); return (
                  <span className={`kz-sla${l ? '' : ' late'}${w.escalation ? ' esc' : ''}`}>
                    <b>{l ?? 'Prazo ultrapassado'}</b>
                    <small>{w.escalation === 'NOTIFIED' ? `Aviso da equipa LPS Kwanza · até ${dt(w.extendedUntil ?? null)}` : w.escalation === 'OPEN' ? 'O associado reclamou à equipa LPS Kwanza' : `${w.postponedAt ? 'Adiado · ' : ''}até ${dt(w.dueAt ?? null)}`}</small>
                  </span>); })() : w.status === 'REJECTED' && w.escalation ? <span className="kz-sla esc"><b>Recusa contestada</b><small>{w.escalation === 'NOTIFIED' ? 'Aviso da equipa LPS Kwanza: reveja com o associado' : 'O associado contestou junto da equipa LPS Kwanza'}</small></span> : w.status === 'REFUNDED' ? <span className="kz-sla late"><b>Reembolsado pela plataforma</b>{w.refundRef ? <small>Ref. {w.refundRef}</small> : null}</span> : <span className="sub">—</span>}</td>
                <td className="ctr"><span className={`vd-badge ${ST[w.status]?.[1] ?? 'mute'}`}>{ST[w.status]?.[0] ?? 'Recusado'}</span>{w.proofUrl ? <a className="vd-link sub" href={w.proofUrl} target="_blank" rel="noopener noreferrer" download>Comprovativo</a> : null}</td>
                <td className="ctr">{w.status === 'REQUESTED' ? <div className="kz-acts"><button className="vd-btn sm" onClick={() => setPaying(w)}>Marcar como pago</button>{w.escalation === 'OPEN' || w.escalation === 'NOTIFIED' || w.postponedAt ? null : <button className="vd-btn outline sm" onClick={() => reject(w)}>Adiar</button>}</div> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {rejecting ? (
        <Modal title="Adiar saque" onClose={() => setRejecting(null)}>
          <div className="kz-reject">
            <p><b>{kz(rejecting.amount)}</b> · {rejecting.name}{rejecting.code ? ` (${rejecting.code})` : ''}</p>
            <div className="field"><label>Motivo do adiamento</label><textarea rows={3} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} autoFocus /></div>
            <div className="field"><label>Pagar até</label><input type="datetime-local" value={until} min={localInput(new Date(Date.now() + 3_600_000))} max={localInput(new Date(new Date(rejecting.dueAt ?? rejecting.date).getTime() + rules.postponeMaxDays * 86_400_000))} onChange={(e) => setUntil(e.target.value)} /></div>
            <div className="kz-acts" style={{ justifyContent: 'flex-end' }}><button className="vd-btn outline" onClick={() => setRejecting(null)}>Cancelar</button><button className="vd-btn" disabled={why.trim().length < rules.postponeReasonMin || !until} onClick={() => void doReject()}>Adiar saque</button></div>
          </div>
        </Modal>
      ) : null}
      {paying ? <Pay w={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); toast.success('Saque marcado como pago'); void load(); onChange(); }} /> : null}
    </>
  );
}

/** Bancos onde a empresa tem conta: o associado abre conta no mesmo banco e recebe na hora. */
function Banks() {
  const [sel, setSel] = useState<string[] | null>(null);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.kwanza.banks().then((r) => { setSel(r.banks); setCatalog(r.catalog); }).catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.')); }, []);
  if (!sel) return err ? <div className="vd-err">{err}</div> : <div className="vd-card vd-empty">A carregar…</div>;
  const all = [...new Set([...catalog, ...sel])];
  const toggle = (b: string) => setSel((s) => (s!.includes(b) ? s!.filter((x) => x !== b) : [...s!, b]));
  const save = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.kwanza.saveBanks(sel); setSel(r.banks); toast.success('Bancos guardados'); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); } finally { setBusy(false); }
  };
  return (
    <div className="vd-card kz-banks">
      {err ? <div className="vd-err">{err}</div> : null}
      <div className="kz-banks-h"><b>Bancos da empresa</b><span>{sel.length} selecionado{sel.length === 1 ? '' : 's'}</span></div>
      <div className="kz-bank-grid">
        {all.map((b) => (
          <button key={b} type="button" role="checkbox" aria-checked={sel.includes(b)} className={`kz-bank${sel.includes(b) ? ' on' : ''}`} onClick={() => toggle(b)}>
            <span className="kz-bank-ic">{b.replace(/^Banco\s+/i, '').slice(0, 2).toUpperCase()}</span><span>{b}</span>
          </button>
        ))}
      </div>
      <div className="kz-bank-add">
        <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Outro banco" maxLength={60} onKeyDown={(e) => { if (e.key === 'Enter' && other.trim().length >= 2) { setSel((s) => [...new Set([...s!, other.trim()])]); setOther(''); } }} />
        <button type="button" className="vd-btn outline" disabled={other.trim().length < 2} onClick={() => { setSel((s) => [...new Set([...s!, other.trim()])]); setOther(''); }}>Juntar</button>
        <span className="spacer" />
        <button type="button" className="vd-btn" disabled={busy} onClick={() => void save()}>{busy ? 'A guardar…' : 'Guardar bancos'}</button>
      </div>
    </div>
  );
}

function Pay({ w, onClose, onDone }: { w: KWithdrawal; onClose(): void; onDone(): void }) {
  const [note, setNote] = useState(''); const [proof, setProof] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const pick = (file?: File) => { if (!file) return; if (file.size > 2_000_000) { setErr('Ficheiro demasiado grande (máx. ~2 MB).'); return; } void readFileProgress(file).then(setProof); };
  const save = async () => { setBusy(true); setErr(null); try { await api.kwanza.pay(w.id, note || undefined, proof || undefined); onDone(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível.'); } finally { setBusy(false); } };
  return (
    <Modal title={`Pagar ${kz(w.amount)} a ${w.name}`} onClose={onClose}>
      {err ? <div className="vd-err" style={{ marginBottom: 10 }}>{err}</div> : null}
      <div className="kz-form">
        <div className="vd-card kz-payto"><span>{w.method}</span><strong>{w.details ?? '—'}</strong></div>
        <label className="vd-f"><span>Nota (opcional)</span><input className="vd-in" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></label>
        <label className="vd-btn outline" style={{ cursor: 'pointer', justifySelf: 'start' }}>{proof ? 'Trocar comprovativo' : 'Anexar comprovativo'}<input type="file" accept="image/*,application/pdf" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>
        {proof ? <span className="vd-badge">Comprovativo anexado</span> : null}
        <button className="vd-btn" disabled={busy} onClick={() => void save()}>{busy ? 'A guardar…' : 'Marcar como pago'}</button>
      </div>
    </Modal>
  );
}

/* ── mensagens com associados ── */
function Chats({ initial, onChange }: { initial: string | null; onChange(): void }) {
  const { data, load } = useLoad(() => api.kwanza.chats() as Promise<KChat[]>);
  const [cur, setCur] = useState<string | null>(null);
  const [wanted] = useState(initial);
  const [msgs, setMsgs] = useState<KMsg[]>([]);
  const [text, setText] = useState('');
  const body = useRef<HTMLDivElement | null>(null);
  const open = useCallback(async (id: string) => { setCur(id); setMsgs((await api.kwanza.chat(id)) as KMsg[]); void load(); onChange(); }, [load, onChange]);
  useEffect(() => { if (cur) return; if (wanted) void open(wanted); else if (data?.length) void open(data[0].associateId); }, [data, cur, open, wanted]);
  useEffect(() => { if (!cur) return; const t = window.setInterval(() => { void api.kwanza.chat(cur).then((m) => setMsgs(m as KMsg[])).catch(() => undefined); }, 6000); return () => window.clearInterval(t); }, [cur]);
  useEffect(() => { body.current?.scrollTo({ top: body.current.scrollHeight }); }, [msgs]);
  const send = async () => { if (!cur || !text.trim()) return; setMsgs((await api.kwanza.send(cur, text.trim())) as KMsg[]); setText(''); void load(); };
  const who = data?.find((c) => c.associateId === cur);
  return (
    <div className="vd-card kz-chat">
      <aside className="kz-chat-list">
        {!data ? <div className="vd-empty">A carregar…</div> : !data.length ? <Empty t="Sem conversas." /> : data.map((c) => (
          <button key={c.associateId} className={cur === c.associateId ? 'on' : ''} onClick={() => void open(c.associateId)}>
            {c.photoUrl ? <img src={c.photoUrl} alt="" /> : <span className="kz-av">{c.name.slice(0, 1)}</span>}
            <span className="kz-chat-who"><b>{c.name}</b><small>{c.last}</small></span>
            {c.unread ? <i className="kz-dot">{c.unread}</i> : null}
          </button>
        ))}
      </aside>
      <section className="kz-chat-main">
        {who ? <header><b>{who.name}</b><small>{who.phone}</small></header> : null}
        <div className="kz-chat-body" ref={body}>
          {msgs.map((m) => <div key={m.id} className={`kz-msg ${m.sender === 'COMPANY' ? 'me' : ''}`}><span>{m.body}</span><small>{dt(m.createdAt)}</small></div>)}
        </div>
        {cur ? <form className="kz-chat-comp" onSubmit={(e) => { e.preventDefault(); void send(); }}><input className="vd-in" value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva a mensagem…" aria-label="Mensagem" /><button className="vd-btn" disabled={!text.trim()}>Enviar</button></form> : null}
      </section>
    </div>
  );
}
