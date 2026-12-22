import React, { useCallback, useEffect, useRef, useState } from 'react';
import { UiIcon } from '../components/UiIcon';
import { api, ApiError } from '../api/client';
import type { OrderLocation, PublicWebcam, PublicWebcamsResult, OrderMessage, OrderStatus, WebOrder, WebOrderDetail } from '../api/types';
import { IconCpu, IconTruck } from '../components/Icons';
import { Modal } from '../components/ui';
import { confirmDialog, toast } from '../components/feedback';
import { LiveMap } from '../components/LiveMap';
import { Compass, useNavigation } from '../components/RouteCompass';
import { PublicCams, PublicCamView } from '../components/PublicCams';
import { formatDate, formatKz, statusLabel } from '../format';
import { pollEvery, stopPoll } from '../poll';
import { takeDeepRef } from '../deeplink';

const CHATTABLE = ['PAID', 'SHIPPED', 'DELIVERED'];

const FILTERS: { key: '' | OrderStatus; label: string }[] = [
  { key: '', label: 'Todas' },
  { key: 'PENDING', label: 'Pendentes' },
  { key: 'PAID', label: 'Pagas' },
  { key: 'SHIPPED', label: 'Expedidas' },
  { key: 'DELIVERED', label: 'Entregues' },
  { key: 'CANCELLED', label: 'Canceladas' },
];

const STATUS_TONE: Record<string, string> = {
  PENDING: 'var(--warning)',
  PAID: 'var(--primary)',
  SHIPPED: 'var(--violet, #a855f7)',
  DELIVERED: 'var(--success)',
  CANCELLED: 'var(--muted)',
};

/** Nome da forma de pagamento (a encomenda guarda o código). */
const PAY_LABEL: Record<string, string> = { CASH: 'Numerário na entrega', BANK_TRANSFER: 'Transferência bancária', TRANSFER: 'Transferência bancária', REFERENCE: 'Pagamento por referência', MULTICAIXA_EXPRESS: 'Multicaixa Express', EXPRESS: 'Multicaixa Express', CARD: 'Cartão' };

function OrderBadge({ status }: { status: string }) {
  const color = STATUS_TONE[status] ?? 'var(--muted)';
  return (
    <span className="badge" style={{ color, borderColor: color }}>
      <span className="dot" /> {statusLabel(status)}
    </span>
  );
}

export function Orders() {
  const [orders, setOrders] = useState<WebOrder[]>([]);
  const [filter, setFilter] = useState<'' | OrderStatus>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detail, setDetail] = useState<WebOrderDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showGeo, setShowGeo] = useState(false);
  const [trash, setTrash] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());

  const trashRef = useRef(false);
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      setOrders(await api.orders.list(trashRef.current));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Falha ao carregar encomendas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // TEMPO REAL: novas encomendas e mudanças de estado da COZINHA (Pronto)
    // aparecem sem recarregar. Se houver um detalhe aberto, atualiza-o também
    // — assim o gate "aguarda a cozinha" levanta sozinho quando ficar Pronto.
    const t = pollEvery(() => {
      void load({ silent: true });
      setDetail((cur) => {
        if (cur) { api.orders.get(cur.id).then(setDetail).catch(() => undefined); }
        return cur;
      });
    }, 10000);
    return () => stopPoll(t);
  }, [load]);

  const open = async (id: string) => {
    setDetailLoading(true);
    setActionError(null);
    setShowGeo(false);
    try {
      setDetail(await api.orders.get(id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Falha ao abrir a encomenda.');
    } finally {
      setDetailLoading(false);
    }
  };  // Veio de um aviso (e-mail/WhatsApp) com «?s=orders&ref=<encomenda>»: abre logo o detalhe.
  useEffect(() => {
    const ref = takeDeepRef('orders');
    if (ref && /^[0-9a-f-]{36}$/i.test(ref)) void open(ref);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps


  const act = async (fn: () => Promise<unknown>) => {
    if (!detail) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      const fresh = await api.orders.get(detail.id);
      setDetail(fresh);
      await load();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : 'A operação falhou.');
    } finally {
      setBusy(false);
    }
  };

  const filtered = filter ? orders.filter((o) => o.status === filter) : orders;
  const ids = [...sel].filter((id) => filtered.some((o) => o.id === id));
  const toggle = (id: string) => setSel((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const switchTrash = (v: boolean) => { trashRef.current = v; setTrash(v); setSel(new Set()); void load(); };
  const bulk = async (action: 'seen' | 'unseen' | 'hide' | 'restore', list = ids) => {
    if (!list.length) return;
    if (action === 'hide') {
      const done = orders.filter((o) => list.includes(o.id) && (o.status === 'DELIVERED' || o.status === 'CANCELLED')).length;
      if (!done) { toast.warning('Só é possível eliminar encomendas entregues ou canceladas.'); return; }
      if (!(await confirmDialog({ message: `Eliminar ${done} encomenda(s) da lista?${done < list.length ? ` ${list.length - done} por terminar ficam.` : ''}`, confirmLabel: 'Eliminar', danger: true }))) return;
    }
    try {
      const r = await api.orders.bulk(list, action);
      if (action === 'hide') toast.success(`${r.updated} encomenda(s) eliminada(s)`);
      else if (action === 'restore') toast.success(`${r.updated} encomenda(s) restaurada(s)`);
      setSel(new Set()); await load({ silent: true });
    } catch (e) { setError(e instanceof ApiError ? e.message : 'A operação falhou.'); }
  };
  const isNew = (o: WebOrder) => !o.admin_seen_at;
  const unseen = orders.filter(isNew).length;

  return (
    <div className="vd-page">
      <div className="vd-head">
        <p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>Encomendas online</span><span className="sep">/</span><span>{trash ? 'Eliminadas' : 'Todas'}</span></p>
        {!trash && unseen ? <span className="vd-badge warn">{unseen} nova(s)</span> : null}
        <span className="spacer" />
        <button className="vd-btn outline" onClick={() => switchTrash(!trash)}>{trash ? 'Voltar às encomendas' : 'Eliminadas'}</button>
      </div>

      {error ? <div className="vd-err" role="alert">{error}</div> : null}

      <div className="vd-card vd-filters">
        <div className="vd-seg od-seg" role="tablist" aria-label="Estado">
          {FILTERS.map((f) => {
            const n = f.key ? orders.filter((o) => o.status === f.key).length : orders.length;
            return <button key={f.label} role="tab" aria-selected={filter === f.key} className={filter === f.key ? 'on' : ''} onClick={() => { setFilter(f.key); setSel(new Set()); }}>{f.label}{n ? <span className="od-n">{n}</span> : null}</button>;
          })}
        </div>
      </div>

      <div className="vd-card vd-tablecard">
        {ids.length ? (
          <div className="vd-bulk">
            <strong>{ids.length} selecionada(s)</strong><span className="spacer" />
            <button className="vd-btn plain sm" onClick={() => setSel(new Set())}>Limpar</button>
            {trash ? <button className="vd-btn sm" onClick={() => void bulk('restore')}>Restaurar</button> : (
              <>
                <button className="vd-btn outline sm" onClick={() => void bulk('seen')}>Marcar como vistas</button>
                <button className="vd-btn outline sm" onClick={() => void bulk('unseen')}>Marcar como novas</button>
                <button className="vd-btn danger sm" onClick={() => void bulk('hide')}>Eliminar</button>
              </>
            )}
          </div>
        ) : null}
        {loading ? <div className="vd-empty">A carregar…</div> : filtered.length === 0 ? (
          <div className="vd-empty"><IconTruck size={36} /><div>{trash ? 'Sem encomendas eliminadas.' : 'Sem encomendas.'}</div></div>
        ) : (
          <div className="vd-tablewrap">
            <table className="vd-table od-table">
              <thead>
                <tr>
                  <th className="ctr"><input type="checkbox" aria-label="Selecionar todas" checked={filtered.length > 0 && filtered.every((o) => sel.has(o.id))} onChange={(e) => setSel(e.target.checked ? new Set(filtered.map((o) => o.id)) : new Set())} /></th>
                  <th>Encomenda</th><th>Cliente</th><th>Local</th><th>Data</th><th className="num">Total</th><th className="ctr">Estado</th><th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((o) => (
                  <tr key={o.id} className={`${isNew(o) && !trash ? 'od-new' : ''}${sel.has(o.id) ? ' od-sel' : ''}`}>
                    <td className="ctr"><input type="checkbox" checked={sel.has(o.id)} onChange={() => toggle(o.id)} aria-label={`Selecionar ${o.order_number}`} /></td>
                    <td><button className="vd-link od-num" onClick={() => void open(o.id)}>{isNew(o) && !trash ? <i className="od-dot" aria-label="Nova" /> : null}{o.order_number}</button></td>
                    <td>{o.customer_name || 'Cliente'}</td>
                    <td>{[o.province, o.municipality].filter(Boolean).join(', ') || '—'}</td>
                    <td>{formatDate(o.created_at)}</td>
                    <td className="num"><strong>{formatKz(o.gross_total)}</strong></td>
                    <td className="ctr"><OrderBadge status={o.status} /></td>
                    <td className="ctr">
                      <div className="vd-opts od-acts">
                        {trash ? <button className="vd-btn outline sm" onClick={() => void bulk('restore', [o.id])}>Restaurar</button> : (
                          <>
                            <button className="od-ic" title={isNew(o) ? 'Marcar como vista' : 'Marcar como nova'} aria-label={isNew(o) ? 'Marcar como vista' : 'Marcar como nova'} onClick={() => void bulk(isNew(o) ? 'seen' : 'unseen', [o.id])}>
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{isNew(o) ? <path d="M20 6 9 17l-5-5" /> : <circle cx="12" cy="12" r="5" />}</svg>
                            </button>
                            {o.status === 'DELIVERED' || o.status === 'CANCELLED' ? (
                              <button className="od-ic danger" title="Eliminar" aria-label="Eliminar" onClick={() => void bulk('hide', [o.id])}>
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M21 6h-5V4.33A2.42 2.42 0 0 0 13.5 2h-3A2.42 2.42 0 0 0 8 4.33V6H3a1 1 0 0 0 0 2h1v11a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V8h1a1 1 0 0 0 0-2zM10 4.33c0-.16.21-.33.5-.33h3c.29 0 .5.17.5.33V6h-4zM18 19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V8h12z" /><path d="M9 17a1 1 0 0 0 1-1v-4a1 1 0 0 0-2 0v4a1 1 0 0 0 1 1z" /><path d="M15 17a1 1 0 0 0 1-1v-4a1 1 0 0 0-2 0v4a1 1 0 0 0 1 1z" /></svg>
                              </button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detailLoading ? (
        <Modal title="Encomenda" onClose={() => setDetail(null)}>
          <div className="loading">A carregar…</div>
        </Modal>
      ) : detail ? (
        <Modal title={detail.order_number} onClose={() => setDetail(null)} wide={showGeo}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <OrderBadge status={detail.status} />
            <strong style={{ fontSize: 18 }}>{formatKz(detail.gross_total)}</strong>
          </div>

          <div className="kv"><span className="k">Cliente</span><span className="v">{detail.customer_name || '—'}</span></div>
          <div className="kv"><span className="k">Telefone</span><span className="v">{detail.customer_phone || '—'}</span></div>
          <div className="kv"><span className="k">NIF</span><span className="v">{detail.customer_tax_id || '—'}</span></div>
          <div className="kv">
            <span className="k">Morada</span>
            <span className="v">{[detail.shipping_address, detail.neighborhood, detail.municipality, detail.province].filter(Boolean).join(', ') || '—'}</span>
          </div>
          <div className="kv"><span className="k">Pagamento</span><span className="v">{(detail.payment_method && PAY_LABEL[detail.payment_method]) || detail.payment_method || '—'}</span></div>
          {detail.payment_reference ? (
            <div className="kv"><span className="k">Referência</span>
              <span className="v">{detail.payment_entity ? `Ent. ${detail.payment_entity} · ` : ''}{detail.payment_reference}</span></div>
          ) : null}
          {/* Cozinha (restauração): tempo estimado dado pelo cozinheiro. */}
          {detail.kitchen_status && detail.kitchen_status !== 'NEW' ? (
            <div className="kv"><span className="k">Cozinha</span>
              <span className="v">{detail.kitchen_status === 'READY' ? 'Pronto para entregar'
                : `Em preparação${detail.prep_eta_min ? ` · ~${detail.prep_eta_min} min` : ''}`}</span></div>
          ) : null}

          <div style={{ borderTop: '1px solid var(--border)', margin: '12px 0', paddingTop: 10 }}>
            <strong style={{ fontSize: 14 }}>Artigos</strong>
            {detail.items.map((it) => (
              <div className="kv" key={it.id}>
                <span className="k">{Number(it.quantity)}× {it.description}</span>
                <span className="v">{formatKz(it.gross_amount)}</span>
              </div>
            ))}
          </div>

          {actionError ? <div className="banner danger" style={{ marginBottom: 12 }}>{actionError}</div> : null}

          {/* GATE DA COZINHA: enquanto o pedido está em preparação (a cozinha
              aceitou mas ainda NÃO clicou "Pronto"), o responsável NÃO pode
              expedir/entregar. Só avança quando a cozinha marcar Pronto. */}
          {detail.kitchen_status === 'PREPARING' ? (
            <div className="banner warning" style={{ marginBottom: 12 }}>
              {/* Conteúdo num único span: o .banner é flex e nós de texto soltos
                  viram itens flex — o <strong> era empurrado p/ a direita ("Pro nto"). */}
              <span>
                A cozinha está a preparar este pedido. Só poderá continuar (expedir/entregar)
                quando o cozinheiro marcar <strong>Pronto</strong>.
              </span>
            </div>
          ) : null}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {/* Só 2 passos (loja online e loja dos associados): 1) «Marcar como paga» — emite a
                fatura e LIBERA logo a taxa do associado; 2) «Marcar como entregue». */}
            {detail.status === 'PENDING' ? (
              <button className="btn success lg" disabled={busy} onClick={() => act(() => api.orders.pay(detail.id))}>
                <UiIcon e="check" size={18} /> Marcar como paga
              </button>
            ) : null}
            {/* Discreto (não é um 3.º botão): o cliente que nunca paga tem de poder ser cancelado
                para libertar o stock reservado. */}
            {detail.status === 'PENDING' ? (
              <button type="button" className="btn ghost sm" style={{ alignSelf: 'center' }} disabled={busy}
                onClick={() => { if (window.confirm('Cancelar esta encomenda? O stock reservado volta a ficar disponível.')) act(() => api.orders.cancel(detail.id)); }}>
                Cancelar encomenda
              </button>
            ) : null}
            {detail.status === 'PAID' || detail.status === 'SHIPPED' ? (
              <button className="btn success lg" disabled={busy || detail.kitchen_status === 'PREPARING'} onClick={() => act(() => api.orders.deliver(detail.id))}>
                <UiIcon e="box" size={18} /> Marcar como entregue
              </button>
            ) : null}
            {detail.status === 'PAID' ? <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Paga — taxa do associado liberada</span> : null}
            {detail.invoice_id && !detail.invoice ? <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Fatura emitida</span> : null}
          </div>
          {detail.invoice ? <OrderInvoice inv={detail.invoice} /> : null}

          <div style={{ marginTop: 12 }}>
            <button className="btn ghost" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setShowGeo((v) => !v)}>
              {showGeo ? 'Ocultar localização' : 'Ver localização do cliente (GPS em tempo real)'}
            </button>
            {showGeo ? <LiveOrderMap orderId={detail.id} /> : null}
          </div>

          {CHATTABLE.includes(detail.status) ? (
            <OrderChat orderId={detail.id} />
          ) : (
            <div className="muted" style={{ fontSize: 12, marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              A conversa com o cliente abre depois de a encomenda ser <strong>paga/aprovada</strong>.
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}

/** Há quanto tempo foi a última leitura GPS (texto curto). */
function sinceLabel(iso: string | null): string {
  if (!iso) return 'sem leitura';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 10) return 'agora mesmo';
  if (s < 60) return `há ${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  return `há ${h} h`;
}

/** Distância aproximada em metros entre duas coordenadas (para o trajeto). */
function metersBetween(a: [number, number], b: [number, number]): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Localização do cliente AO VIVO (entrega). Atualiza a cada 4 s e desenha o mapa
 * próprio (LiveMap) com marcador, precisão GPS e o trajeto desde que se abriu.
 * Antes era um iframe do Google Maps que ficava BRANCO nas aplicações.
 */
function LiveOrderMap({ orderId }: { orderId: string }) {
  const [loc, setLoc] = useState<OrderLocation | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [trail, setTrail] = useState<[number, number][]>([]);
  const [copied, setCopied] = useState(false);
  const [, force] = useState(0); // re-render p/ atualizar "há X min"
  // Caminho + bússola a partir deste aparelho até ao cliente.
  const { nav, start, stop } = useNavigation(loc?.lat != null && loc?.lng != null ? { lat: loc.lat, lng: loc.lng } : null);
  // Automático: assim que há a posição do cliente, traça o caminho a partir deste
  // aparelho (a permissão do GPS é pedida/usada sem ser preciso tocar em nada).
  const autoNav = useRef(false);
  const hasClient = loc?.lat != null && loc?.lng != null;
  useEffect(() => {
    if (!hasClient || autoNav.current) return;
    autoNav.current = true;
    start();
  }, [hasClient, start]);
  // Câmaras PÚBLICAS perto do cliente — pedidas automaticamente quando há GPS
  // (e de novo se o cliente se afastar ~1 km). Só aparecem se o serviço
  // estiver activo no Super Admin › Integrações.
  const [pub, setPub] = useState<PublicWebcamsResult | null>(null);
  const [pubOpen, setPubOpen] = useState<PublicWebcam | null>(null);
  const pubKey = loc?.lat != null && loc?.lng != null ? `${loc.lat.toFixed(2)},${loc.lng.toFixed(2)}` : null;
  useEffect(() => {
    if (!pubKey) return;
    let alive = true;
    const [la, ln] = pubKey.split(',').map(Number);
    // auto: começa em 10 km e alarga sozinho até encontrar as câmaras mais próximas.
    api.cameras.publicNearby(la, ln, 10, true).then((r) => { if (alive) setPub(r); }).catch(() => { if (alive) setPub(null); });
    return () => { alive = false; };
  }, [pubKey]);

  useEffect(() => {
    let alive = true;
    setTrail([]);
    const tick = () => {
      api.orders.location(orderId).then((r) => {
        if (!alive) return;
        setLoc(r); setErr(null);
        if (r.lat != null && r.lng != null) {
          const pt: [number, number] = [r.lat, r.lng];
          // Só junta ao trajeto quando o cliente se moveu (> 5 m); guarda os últimos 120 pontos.
          setTrail((t) => (t.length && metersBetween(t[t.length - 1], pt) < 5 ? t : [...t.slice(-119), pt]));
        }
      }).catch((e) => { if (alive) setErr(e instanceof ApiError ? e.message : 'Falha ao obter localização.'); });
    };
    tick();
    const t = pollEvery(tick, 4000);
    const c = pollEvery(() => force((n) => n + 1), 1000);
    return () => { alive = false; stopPoll(t); stopPoll(c); };
  }, [orderId]);

  if (err) return <div className="banner danger" style={{ marginTop: 10 }}>{err}</div>;
  if (!loc) return <div className="loading" style={{ marginTop: 10 }}>A obter localização…</div>;

  if (loc.lat == null || loc.lng == null) {
    return (
      <div className="loc-empty">
        <span className="ic" aria-hidden>⌖</span>
        <div>
          <strong>{loc.consent ? 'À espera do sinal GPS do cliente' : 'Localização não partilhada'}</strong>
          {loc.consent
            ? 'A posição aparece aqui assim que o cliente tiver a loja aberta com o GPS ligado.'
            : 'O cliente não autorizou a partilha da localização GPS nesta encomenda. Use a morada de entrega abaixo ou contacte-o.'}
        </div>
      </div>
    );
  }

  const q = `${loc.lat.toFixed(6)},${loc.lng.toFixed(6)}`;
  const dir = `https://www.google.com/maps/dir/?api=1&destination=${q}`;
  const waze = `https://waze.com/ul?ll=${q}&navigate=yes`;
  const fresh = !!loc.updatedAt && Date.now() - new Date(loc.updatedAt).getTime() < 15000;
  const address = [loc.shippingAddress, loc.neighborhood, loc.municipality, loc.province].filter(Boolean).join(', ');
  const copy = async () => {
    try { await navigator.clipboard.writeText(q); setCopied(true); setTimeout(() => setCopied(false), 1800); }
    catch { toast.info(q); }
  };

  return (
    <div className="loc-card">
      <div className="loc-head">
        <h4>Localização do cliente</h4>
        <span className={`loc-pill${fresh ? ' live' : ''}`}><i />{fresh ? 'Ao vivo' : 'Última posição'}</span>
        {/* Qualidade do ponto, bem visível: confirmado pelo cliente no mapa, ou aproximado (Wi-Fi/antenas). */}
        {loc.source === 'MANUAL'
          ? <span className="loc-q ok">Ponto confirmado pelo cliente</span>
          : loc.accuracy != null && loc.accuracy > 50
            ? <span className="loc-q warn">Localização aproximada ±{Math.round(loc.accuracy)} m</span>
            : null}
        <span className="loc-meta">
          Atualizado {sinceLabel(loc.updatedAt)}{loc.source !== 'MANUAL' && loc.accuracy != null ? ` · precisão ±${Math.round(loc.accuracy)} m` : ''}
        </span>
      </div>
      <div className="loc-body">
        <LiveMap lat={loc.lat} lng={loc.lng} accuracy={loc.accuracy} trail={trail} live={fresh}
          start={nav.start} route={nav.route} fitKey={nav.fitKey}
          cameras={(pub?.items ?? []).map((w) => ({ id: `pub:${w.id}`, name: w.title, lat: w.lat, lng: w.lng, kind: 'public' as const }))}
          onCamera={(id) => setPubOpen(pub?.items.find((w) => `pub:${w.id}` === id) ?? null)} />
        {nav.active && nav.start ? (
          <Compass from={nav.start} to={{ lat: loc.lat, lng: loc.lng }} heading={nav.heading}
            distance={nav.distance} duration={nav.duration} mode={nav.mode} />
        ) : null}
      </div>
      <div className="loc-info">
        <div><span className="k">Cliente</span><span className="v">{loc.customerName || '—'}</span></div>
        <div><span className="k">Telefone</span><span className="v">{loc.customerPhone ? <a href={`tel:${loc.customerPhone}`}>{loc.customerPhone}</a> : '—'}</span></div>
        <div><span className="k">Morada de entrega</span><span className="v">{address || '—'}</span></div>
        <div><span className="k">Coordenadas</span><span className="v">{q}</span></div>
      </div>
      {nav.error ? <div className="banner danger" style={{ margin: '0 16px 10px' }}>{nav.error}</div> : null}
      {pub ? (
        <PublicCams result={pub} from={{ lat: loc.lat, lng: loc.lng }} onOpen={setPubOpen} />
      ) : null}
      {pubOpen ? (
        <Modal title={`Câmara pública · ${pubOpen.title}`} onClose={() => setPubOpen(null)} wide>
          <PublicCamView cam={pubOpen} />
        </Modal>
      ) : null}
      <div className="loc-actions">
        <button type="button" className={`btn${nav.active ? ' on' : ''}`} onClick={() => (nav.active ? stop() : start())}>
          {nav.active ? (nav.start ? 'Parar caminho' : 'A localizar este aparelho…') : 'Traçar caminho até ao cliente'}
        </button>
        <a className="btn ghost" href={dir} target="_blank" rel="noreferrer">Como chegar (Google Maps)</a>
        <a className="btn ghost" href={waze} target="_blank" rel="noreferrer">Abrir no Waze</a>
        <button type="button" className="btn ghost" onClick={() => void copy()}>{copied ? 'Copiado' : 'Copiar coordenadas'}</button>
      </div>
    </div>
  );
}

/** Conversa com o cliente da encomenda (a IA responde quando ninguém está online). */
function OrderChat({ orderId }: { orderId: string }) {
  const [messages, setMessages] = useState<OrderMessage[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try { setMessages(await api.orders.messages(orderId)); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao carregar a conversa.'); }
  }, [orderId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setErr(null);
    try {
      await api.orders.reply(orderId, body);
      setText('');
      await load();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível enviar.'); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
      <strong style={{ fontSize: 14 }}>Conversa com o cliente</strong>
      {err ? <div className="banner danger" style={{ margin: '8px 0' }}>{err}</div> : null}
      <div ref={scroller} style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, margin: '10px 0' }}>
        {messages == null ? <span className="muted" style={{ fontSize: 13 }}>A carregar…</span>
          : messages.length === 0 ? <span className="muted" style={{ fontSize: 13 }}>Ainda sem mensagens. Escreve para iniciar.</span>
          : messages.map((m) => {
            const staff = m.sender_type === 'STAFF';
            const ai = m.sender_type === 'ASSISTANT';
            return (
              <div key={m.id} style={{ alignSelf: staff ? 'flex-end' : 'flex-start', maxWidth: '82%' }}>
                <div style={{
                  background: staff ? 'var(--primary)' : ai ? 'var(--surface-2)' : 'var(--surface)',
                  color: staff ? '#fff' : 'var(--text)',
                  border: staff ? 'none' : '1px solid var(--border)',
                  borderRadius: 12, padding: '8px 12px', fontSize: 14, lineHeight: 1.45, whiteSpace: 'pre-wrap',
                }}>
                  <div style={{ fontSize: 11, fontWeight: 700, opacity: .8, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 5 }}>
                    {ai ? <IconCpu size={12} /> : null}{m.sender_name}{ai ? ' · IA' : ''}
                  </div>
                  {m.body}
                </div>
              </div>
            );
          })}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }}
          placeholder="Responder ao cliente…"
          style={{ flex: 1, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '11px 13px', color: 'var(--text)', fontSize: 14 }}
        />
        <button className="btn" onClick={send} disabled={busy || !text.trim()}>Enviar</button>
      </div>
    </div>
  );
}


/**
 * Fatura da encomenda no detalhe: número certificado pelo Cegid Vendus (o que
 * chega à AGT), estado da comunicação, anulação no caixa (NC) e PDF original.
 */
function OrderInvoice({ inv }: { inv: NonNullable<WebOrderDetail['invoice']> }) {
  const [busy, setBusy] = useState(false);
  const ext = inv.external;
  const pending = !!ext && !ext.number;
  const openPdf = async () => {
    if (!ext) return;
    setBusy(true);
    try {
      const url = URL.createObjectURL(await api.fiscalEngine.pdf(ext.id));
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch (e) { toast.error(e instanceof ApiError ? e.message : 'PDF indisponível'); }
    finally { setBusy(false); }
  };
  return (
    <div className="card" style={{ marginTop: 12, padding: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div className="muted" style={{ fontSize: 12 }}>{ext ? (ext.agtNumber ? 'Fatura · Nº AGT' : 'Fatura (Cegid Vendus)') : 'Fatura'}</div>
        <b translate="no">{ext ? (ext.agtNumber ?? ext.number ?? inv.number) : inv.number}</b>
        {ext && (ext.agtNumber || ext.number) ? <span className="muted" style={{ fontSize: 12 }} translate="no"> · {[ext.agtNumber ? ext.number : null, inv.number].filter(Boolean).join(' · ')}</span> : null}
        <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
          {inv.annulled ? <span className="pill off">Anulada</span> : <span className="pill on">Emitida</span>}
          {pending ? <span className="pill">A comunicar ao Vendus…</span> : ext && !ext.agtNumber ? <span className="pill">Nº AGT pendente</span> : null}
          {inv.creditNotes ? <span className="muted" style={{ fontSize: 12 }}>NC: <span translate="no">{inv.creditNotes}</span></span> : null}
        </div>
      </div>
      {ext?.hasPdf ? <button className="btn sm" disabled={busy} onClick={() => void openPdf()}>PDF da fatura</button> : null}
    </div>
  );
}
