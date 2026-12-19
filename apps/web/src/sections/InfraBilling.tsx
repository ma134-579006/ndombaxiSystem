import React, { useEffect, useState } from 'react';
import { UiIcon } from '../components/UiIcon';
import { api, ApiError, type InfraProviderView } from '../api/client';
import { Modal } from '../components/ui';
import { toast } from '../components/feedback';

/**
 * SERVIDORES E PAGAMENTOS (Super Admin): contagem em tempo real até ao fim do período
 * (pagamento ou expiração) de cada serviço de que o sistema depende, % do período já gasto,
 * espaço da base de dados e estado ao vivo — com o botão que leva à página de pagamento.
 * Criado depois de 2026-12-07 (teste da Aiven acabou e o sistema parou sem aviso).
 */
export function InfraBilling() {
  const [list, setList] = useState<InfraProviderView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<InfraProviderView | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = () => api.infra.list().then((r) => { setList(r.providers); setErr(null); }).catch((e) => setErr(e instanceof ApiError ? e.message : 'Não foi possível ler.'));
  useEffect(() => {
    void load();
    const tick = window.setInterval(() => setNow(Date.now()), 1000); // contagem ao segundo
    const live = window.setInterval(() => void load(), 60_000); // estado dos servidores a cada minuto
    return () => { window.clearInterval(tick); window.clearInterval(live); };
  }, []);

  const [renewing, setRenewing] = useState<string | null>(null);
  const renewed = async (p: InfraProviderView) => {
    if (renewing) return;
    setRenewing(p.id);
    try { const r = await api.infra.renewed(p.id, p.periodEnd); setList(r.providers); toast.success('Período avançado um mês.'); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : 'Falhou.'); }
    finally { setRenewing(null); }
  };

  return (
    <div className="page">
      <div className="content-head"><h2>Servidores e pagamentos</h2></div>
      <p className="muted" style={{ marginTop: 0 }}>Tudo aquilo de que o sistema depende para estar ligado. Avisamos por e-mail a 7, 3 e 1 dias do fim de cada período e quando o disco da base de dados passa dos 80 %.</p>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}
      {!list ? <div className="card"><div className="loading">A ler o estado dos servidores…</div></div> : (
        <div className="infra-grid">
          {list.map((p) => <InfraCard key={p.id} p={p} now={now} onEdit={() => setEdit(p)} renewing={renewing === p.id} onRenewed={() => void renewed(p)} />)}
        </div>
      )}
      {edit ? <EditInfra p={edit} onClose={() => setEdit(null)} onSaved={(l) => { setList(l); setEdit(null); }} /> : null}
      <style>{CSS}</style>
    </div>
  );
}

function split(ms: number) {
  const s = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

function InfraCard({ p, now, onEdit, onRenewed, renewing }: { p: InfraProviderView; now: number; onEdit(): void; onRenewed(): void; renewing: boolean }) {
  const end = p.periodEnd ? new Date(p.periodEnd).getTime() : null;
  const start = p.periodStart ? new Date(p.periodStart).getTime() : end ? end - 30 * 86400_000 : null;
  const left = end != null ? end - now : null;
  const pct = end != null && start != null && end > start ? Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)) : null;
  const t = left != null ? split(left) : null;
  const tone = left == null ? 'muted' : left <= 0 ? 'danger' : left <= 3 * 86400_000 ? 'danger' : left <= 7 * 86400_000 ? 'warn' : 'ok';
  const st = p.live.status;
  const stLabel = st === 'OK' ? 'Ligado' : st === 'SUSPENDED' ? 'Suspenso' : st === 'DOWN' ? 'Em baixo' : '—';
  const money = p.monthlyCost > 0 ? `${p.currency === 'USD' ? 'US$' : p.currency} ${p.monthlyCost.toFixed(2)}/mês` : 'Grátis';
  return (
    <article className={`infra-card t-${tone}`}>
      <header>
        <div style={{ minWidth: 0 }}>
          <h3>{p.name}</h3>
          <p className="muted">{p.role}</p>
        </div>
        <span className={`infra-st s-${st.toLowerCase()}`} title={p.live.detail}>{stLabel}</span>
      </header>
      <div className="infra-plan"><b>{p.plan || 'Plano por indicar'}</b> · {money}</div>
      {t ? (
        <>
          <div className="infra-count">
            {left! <= 0 ? <span className="infra-over">EXPIRADO há {t.d} d {t.h} h — pague já</span> : (
              <>
                <span><b>{t.d}</b><small>dias</small></span>
                <span><b>{String(t.h).padStart(2, '0')}</b><small>h</small></span>
                <span><b>{String(t.m).padStart(2, '0')}</b><small>min</small></span>
                <span><b>{String(t.s).padStart(2, '0')}</b><small>s</small></span>
              </>
            )}
          </div>
          <div className="infra-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct ?? 0)} aria-label="Período já gasto">
            <i style={{ width: `${pct ?? 0}%` }} />
          </div>
          <div className="infra-meta"><span>{(pct ?? 0).toFixed(1)}% do período gasto</span><span>Fim: {new Date(end!).toLocaleString('pt-PT', { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
        </>
      ) : <div className="infra-nodate">Sem data de pagamento/expiração — <button type="button" className="btn ghost sm" onClick={onEdit}>indicar data</button></div>}
      {p.live.storagePct != null ? (
        <div style={{ marginTop: 10 }}>
          <div className="infra-meta"><span>Disco da base de dados</span><span>{p.live.storageUsedMb} MB de {p.storageLimitMb} MB ({p.live.storagePct}%)</span></div>
          <div className={`infra-bar ${p.live.storagePct >= 80 ? 'hot' : ''}`}><i style={{ width: `${p.live.storagePct}%` }} /></div>
        </div>
      ) : null}
      {p.live.detail ? <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>{p.live.detail}</p> : null}
      <footer>
        {p.billingUrl ? <a className={`btn ${tone === 'danger' ? 'danger' : ''}`} href={p.billingUrl} target="_blank" rel="noopener noreferrer"><UiIcon e="card" size={16} /> Pagar / atualizar fatura</a> : null}
        <button className="btn ghost" onClick={onRenewed} disabled={renewing} title="Já paguei: avança o período um mês">{renewing ? 'A guardar…' : <><UiIcon e="check" size={16} /> Paguei</>}</button>
        <button className="btn ghost" onClick={onEdit}>Editar</button>
        {p.dashboardUrl ? <a className="btn ghost" href={p.dashboardUrl} target="_blank" rel="noopener noreferrer">Abrir painel</a> : null}
      </footer>
    </article>
  );
}

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');

function EditInfra({ p, onClose, onSaved }: { p: InfraProviderView; onClose(): void; onSaved(l: InfraProviderView[]): void }) {
  const [plan, setPlan] = useState(p.plan);
  const [cost, setCost] = useState(String(p.monthlyCost));
  const [start, setStart] = useState(toLocal(p.periodStart));
  const [end, setEnd] = useState(toLocal(p.periodEnd));
  const [billing, setBilling] = useState(p.billingUrl);
  const [limit, setLimit] = useState(p.storageLimitMb == null ? '' : String(p.storageLimitMb));
  const [notes, setNotes] = useState(p.notes);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    const costN = Number(String(cost).replace(',', '.'));
    if (!Number.isFinite(costN) || costN < 0) { setErr('Custo mensal inválido (ex.: 5 ou 5.50).'); return; }
    if (limit && !(Number(limit) >= 1)) { setErr('Limite de disco inválido (MB).'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await api.infra.update(p.id, {
        plan: plan.trim(), monthlyCost: costN, billingUrl: billing.trim(), notes,
        // Só envia as datas que mudaram: mudar o fim reinicia os avisos (não repetir e-mails ao editar notas).
        ...(start !== toLocal(p.periodStart) ? { periodStart: start ? new Date(start).toISOString() : null } : {}),
        ...(end !== toLocal(p.periodEnd) ? { periodEnd: end ? new Date(end).toISOString() : null } : {}),
        storageLimitMb: limit ? Math.round(Number(limit)) : null,
      });
      onSaved(r.providers);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Editar — ${p.name.split(' — ')[0]}`} onClose={onClose}>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}
      <div className="field"><label>Plano</label><input value={plan} onChange={(e) => setPlan(e.target.value)} placeholder="ex.: Developer-1" /></div>
      <div className="grid-2">
        <div className="field"><label>Custo mensal (US$)</label><input value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" /></div>
        <div className="field"><label>Limite do disco (MB, só base de dados)</label><input value={limit} onChange={(e) => setLimit(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="ex.: 8192" /></div>
      </div>
      <div className="grid-2">
        <div className="field"><label>Início do período</label><input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></div>
        <div className="field"><label>Fim do período (pagar até / expira)</label><input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
      </div>
      <div className="field"><label>Página de pagamento (https://)</label><input value={billing} onChange={(e) => setBilling(e.target.value)} /></div>
      <div className="field"><label>Notas</label><input value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <button className="btn lg block" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : 'Guardar'}</button>
    </Modal>
  );
}

const CSS = `
.infra-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:14px}
.infra-card{background:var(--nx-surface,#fff);border:1px solid var(--nx-border,#e5e7eb);border-left:5px solid var(--nx-border,#e5e7eb);border-radius:14px;padding:14px 16px;min-width:0;display:flex;flex-direction:column}
.infra-card.t-ok{border-left-color:var(--nx-success,#16a34a)}.infra-card.t-warn{border-left-color:var(--nx-warning,#f59e0b)}.infra-card.t-danger{border-left-color:var(--nx-danger,#dc2626)}
.infra-card header{display:flex;gap:10px;justify-content:space-between;align-items:flex-start}
.infra-card h3{margin:0;font-size:15px;overflow-wrap:anywhere}.infra-card header p{margin:2px 0 0;font-size:12px}
.infra-st{flex:none;font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;background:#e5e7eb;color:#374151}
.infra-st.s-ok{background:var(--nx-success-soft,#dcfce7);color:var(--nx-success,#166534)}.infra-st.s-suspended,.infra-st.s-down{background:var(--nx-danger-soft,#fee2e2);color:var(--nx-danger,#991b1b)}
.infra-plan{margin:10px 0 8px;font-size:13px}
.infra-count{display:flex;gap:8px;flex-wrap:wrap}
.infra-count span{background:var(--nx-surface-2,#f3f4f6);border-radius:10px;padding:6px 10px;text-align:center;min-width:56px}
.infra-count b{display:block;font-size:22px;font-variant-numeric:tabular-nums;line-height:1.1}.infra-count small{font-size:11px;color:var(--nx-text-muted,#6b7280)}
.t-danger .infra-count b{color:var(--nx-danger,#dc2626)}.t-warn .infra-count b{color:var(--nx-warning,#b45309)}
.infra-over{color:var(--nx-danger,#dc2626);font-weight:800}
.infra-bar{height:8px;border-radius:99px;background:var(--nx-surface-2,#f3f4f6);overflow:hidden;margin-top:10px}
.infra-bar i{display:block;height:100%;background:var(--nx-success,#16a34a);transition:width .6s}
.t-warn .infra-bar i{background:var(--nx-warning,#f59e0b)}.t-danger .infra-bar i,.infra-bar.hot i{background:var(--nx-danger,#dc2626)}
.infra-meta{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--nx-text-muted,#6b7280);margin-top:4px}
.infra-nodate{font-size:13px;color:var(--nx-warning,#b45309);margin:6px 0}.infra-nodate a{cursor:pointer;text-decoration:underline}
.infra-card footer{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:12px}
@media (prefers-reduced-motion:reduce){.infra-bar i{transition:none}}
`;
