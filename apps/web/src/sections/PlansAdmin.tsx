import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { LandingConfig, PublicPlan } from '../api/types';
import { Modal } from '../components/ui';
import { IconCalendar, IconCheck, IconEdit, IconLedger, IconTag } from '../components/Icons';
import { formatKzShort } from '../format';

function kz(n: number): string {
  return formatKzShort(n);
}

/** Rótulo de duração legível a partir de meses + dias. */
function durationLabel(months: number, days: number): string {
  const parts: string[] = [];
  if (months) parts.push(`${months} ${months === 1 ? 'mês' : 'meses'}`);
  if (days) parts.push(`${days} ${days === 1 ? 'dia' : 'dias'}`);
  return parts.join(' e ') || '1 mês';
}

const lim = (n: number) => (n === -1 ? '∞' : String(n));

/** Super Admin edita planos (preço Kz, duração, limites, módulos) + conteúdo da landing. */
export function PlansAdmin() {
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const [cfg, setCfg] = useState<LandingConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PublicPlan | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, c] = await Promise.all([api.landingAdmin.listPlans(), api.landingAdmin.get()]);
      setPlans(p);
      setCfg(c);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Falha ao carregar.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const visible = plans.filter((p) => p.isPublic).length;

  return (
    <div className="fx-wide">
      <div className="content-head">
        <h2>Planos & Página inicial</h2>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}

      <div className="fx-stats">
        <div className="fx-stat"><span className="ic"><IconLedger size={20} /></span><div><div className="lb">Planos</div><div className="vl">{plans.length}</div><div className="sb">{visible} visível(is) na página inicial</div></div></div>
        <div className="fx-stat"><span className="ic"><IconCalendar size={20} /></span><div><div className="lb">Teste grátis</div><div className="vl">{cfg?.trialDays ?? '—'}<small>&nbsp;dias</small></div><div className="sb">para cada nova empresa</div></div></div>
        <div className="fx-stat"><span className="ic"><IconTag size={20} /></span><div><div className="lb">Marca</div><div className="vl" style={{ fontSize: 18 }}>{cfg?.brandName ?? '—'}</div><div className="sb">nome mostrado no site</div></div></div>
      </div>

      {/* PLANOS */}
      <div className="fx-card">
        <div className="fx-card-h">
          <div>
            <h3>Planos</h3>
            <p>Preços em Kwanzas, duração e limites. Toque num plano para o editar; as alterações aplicam-se a novas subscrições.</p>
          </div>
        </div>
        {loading ? (
          <div className="loading">A carregar…</div>
        ) : (
          <div className="fx-plans">
            {plans.map((p) => (
              <button key={p.id} type="button" className="fx-plan pl-plan" onClick={() => setEditing(p)} aria-label={`Editar plano ${p.name}`}>
                <span className="fx-plan-top">
                  <b>{p.name}</b>
                  <span className="pl-badges">
                    {p.highlight ? <span className="fx-badge" style={{ padding: '2px 9px', fontSize: 11 }}>Popular</span> : null}
                    {!p.isPublic ? <span className="fx-badge off" style={{ padding: '2px 9px', fontSize: 11 }}>Oculto</span> : null}
                  </span>
                </span>
                <span className="fx-plan-price">{p.priceKz > 0 ? kz(p.priceKz) : 'Sob consulta'}</span>
                <span className="fx-plan-per">{p.priceKz > 0 ? `por ${durationLabel(p.durationMonths, p.durationDays)}` : 'preço a combinar'}</span>
                <span className="fx-plan-lim">{lim(p.maxStores)} loja(s) · {lim(p.maxUsers)} utilizadores · {lim(p.maxProducts)} produtos</span>
                <span className="pl-edit"><IconEdit size={14} /> Editar</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* CONTEÚDO DA LANDING */}
      {cfg ? <LandingEditor cfg={cfg} onSaved={setCfg} /> : null}

      {editing ? (
        <PlanEditor plan={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />
      ) : null}
    </div>
  );
}

// ── Editor de um plano ──────────────────────────────────────
function PlanEditor({ plan, onClose, onSaved }: { plan: PublicPlan; onClose(): void; onSaved(): void }) {
  const [priceKz, setPriceKz] = useState(String(plan.priceKz));
  const [durationMonths, setDurationMonths] = useState(String(plan.durationMonths));
  const [durationDays, setDurationDays] = useState(String(plan.durationDays ?? 0));
  const [maxStores, setMaxStores] = useState(String(plan.maxStores));
  const [maxUsers, setMaxUsers] = useState(String(plan.maxUsers));
  const [maxProducts, setMaxProducts] = useState(String(plan.maxProducts));
  const [tagline, setTagline] = useState(plan.tagline ?? '');
  const [highlight, setHighlight] = useState(plan.highlight);
  const [isPublic, setIsPublic] = useState(plan.isPublic);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setSaving(true); setErr(null);
    try {
      await api.landingAdmin.updatePlan(plan.id, {
        priceKz: Number(priceKz) || 0,
        durationMonths: Math.max(0, Number(durationMonths) || 0),
        durationDays: Math.max(0, Number(durationDays) || 0),
        maxStores: Number(maxStores),
        maxUsers: Number(maxUsers),
        maxProducts: Number(maxProducts),
        tagline,
        highlight,
        isPublic,
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Editar plano — ${plan.name}`} onClose={onClose}>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}

      <h4 className="pl-sec">Preço e duração</h4>
      <div className="fx-grid">
        <div className="field">
          <label>Preço (Kz) — 0 = sob consulta</label>
          <input value={priceKz} onChange={(e) => setPriceKz(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" />
        </div>
        <div className="field">
          <label>Duração — meses</label>
          <input value={durationMonths} onChange={(e) => setDurationMonths(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="0" />
        </div>
        <div className="field">
          <label>Duração — dias (somam-se aos meses)</label>
          <input value={durationDays} onChange={(e) => setDurationDays(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="0" />
        </div>
      </div>
      <div className="fx-note">Acesso por período: <strong>{durationLabel(Number(durationMonths) || 0, Number(durationDays) || 0)}</strong></div>

      <h4 className="pl-sec">Limites <small>(-1 = ilimitado)</small></h4>
      <div className="fx-grid">
        <div className="field">
          <label>Nº de lojas</label>
          <input value={maxStores} onChange={(e) => setMaxStores(e.target.value)} inputMode="numeric" />
        </div>
        <div className="field">
          <label>Nº de utilizadores</label>
          <input value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} inputMode="numeric" />
        </div>
        <div className="field">
          <label>Nº de produtos</label>
          <input value={maxProducts} onChange={(e) => setMaxProducts(e.target.value)} inputMode="numeric" />
        </div>
      </div>

      <h4 className="pl-sec">Apresentação</h4>
      <div className="field">
        <label>Frase de apresentação</label>
        <input value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="ex.: O mais escolhido" />
      </div>
      <div className="switch-row">
        <span>Destacar como "mais popular"</span>
        <label className="switch"><input type="checkbox" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} /><span className="tk" /><span className="th" /></label>
      </div>
      <div className="switch-row">
        <span>Visível na página inicial</span>
        <label className="switch"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} /><span className="tk" /><span className="th" /></label>
      </div>
      <button className="btn lg block" style={{ marginTop: 14 }} onClick={save} disabled={saving}>
        {saving ? 'A guardar…' : 'Guardar plano'}
      </button>
    </Modal>
  );
}

// ── Editor do conteúdo da landing ───────────────────────────
function LandingEditor({ cfg, onSaved }: { cfg: LandingConfig; onSaved(c: LandingConfig): void }) {
  const [brandName, setBrandName] = useState(cfg.brandName);
  const [contactEmail, setContactEmail] = useState(cfg.contactEmail ?? '');
  const [contactPhone, setContactPhone] = useState(cfg.contactPhone ?? '');
  const [trialDays, setTrialDays] = useState(String(cfg.trialDays ?? 14));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Só o que o site usa: a cor, os textos do topo, as imagens e o rodapé são fixos desde que a página foi refeita.
  const save = async () => {
    setSaving(true); setErr(null); setSaved(false);
    try {
      const c = await api.landingAdmin.update({ brandName, contactEmail, contactPhone, trialDays: Math.max(1, Number(trialDays) || 14) });
      onSaved(c);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fx-card">
      <div className="fx-card-h">
        <div>
          <h3>Página inicial</h3>
          <p>Contactos que aparecem no site, no chat de suporte e a quem precisa de renovar o plano.</p>
        </div>
      </div>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}

      <div className="pl-form">
        <div className="fx-grid">
          <div className="field">
            <label htmlFor="pl-marca">Nome da marca</label>
            <input id="pl-marca" value={brandName} onChange={(e) => setBrandName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pl-tel">Telefone de contacto</label>
            <input id="pl-tel" type="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pl-mail">E-mail de contacto</label>
            <input id="pl-mail" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pl-dias">Teste grátis (dias)</label>
            <input id="pl-dias" type="number" min={1} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} />
          </div>
        </div>
        <div className="fx-note">Ao fim dos dias de teste, a empresa é bloqueada até renovar o plano.</div>
      </div>

      <div className="fx-save">
        <span className="muted" style={{ fontSize: 13 }}>
          {saved ? <><IconCheck size={15} /> Guardado.</> : 'As alterações só ficam visíveis no site depois de guardar.'}
        </span>
        <button className="btn lg" onClick={save} disabled={saving}>{saving ? 'A guardar…' : 'Guardar página inicial'}</button>
      </div>
    </div>
  );
}
