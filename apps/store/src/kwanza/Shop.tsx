import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { OrderMessage, PaymentMethod } from '../api/types';
import { notifyOnRise } from '../pushClient';
import '../kwanza/chatheads.css';
import { formatDateTime } from '../format';
import { CONFIRM_ACCURACY, distanceM, MANUAL_ACCURACY, GeoError, GOOD_ACCURACY, getPreciseFix, watchHighAccuracy, worthSending, type GeoFix } from '../store/geo';
import { PinMap } from '../components/PinMap';
import { readFileProgress } from '../transfer';
import { I, KLoader, P, kz } from '../members/parts';
import { kw, type KOrder, type Listing } from './api';
import { track } from './ranking';
import { InvoiceButton } from '../components/InvoiceButton';

/* ═══════════════ carrinho (no aparelho; sem conta) ═══════════════ */
export interface CartItem { companyCode: string; companyName: string; productCode: string; name: string; imageUrl: string | null; price: number; associateCode: string | null; qty: number }
const CART_KEY = 'kw.cart';
const ORDERS_KEY = 'kw.orders';
const BUYER_KEY = 'kw.buyer';
const read = <T,>(k: string, d: T): T => { try { const v = JSON.parse(localStorage.getItem(k) || 'null') as T | null; return v ?? d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* armazenamento indisponível */ } window.dispatchEvent(new Event('kw:cart')); };
const sameLine = (a: CartItem, b: { companyCode: string; productCode: string; associateCode: string | null }) => a.companyCode === b.companyCode && a.productCode === b.productCode && a.associateCode === b.associateCode;

export const cart = {
  items: (): CartItem[] => read<CartItem[]>(CART_KEY, []).filter((x) => x && x.productCode && x.qty > 0),
  add(l: Listing, qty = 1, associateCode: string | null = l.associate?.code ?? null) {
    const items = cart.items();
    const line = { companyCode: l.companyCode, productCode: l.productCode, associateCode };
    const cur = items.find((x) => sameLine(x, line));
    if (cur) { cur.qty = Math.min(999, cur.qty + qty); cur.price = l.grossPrice; }
    else items.push({ ...line, companyName: l.companyName, name: l.name, imageUrl: l.imageUrl, price: l.grossPrice, qty });
    write(CART_KEY, items);
  },
  set(i: CartItem, qty: number) { write(CART_KEY, cart.items().map((x) => (sameLine(x, i) ? { ...x, qty: Math.max(1, Math.min(999, qty)) } : x))); },
  price(i: CartItem, price: number) { write(CART_KEY, cart.items().map((x) => (sameLine(x, i) ? { ...x, price } : x))); },
  remove(i: CartItem) { write(CART_KEY, cart.items().filter((x) => !sameLine(x, i))); },
  clear(companyCode?: string) { write(CART_KEY, companyCode ? cart.items().filter((x) => x.companyCode !== companyCode) : []); },
};
export const myOrders = {
  tokens: (): string[] => read<string[]>(ORDERS_KEY, []).filter((t) => typeof t === 'string'),
  add(t: string) { const s = new Set([t, ...myOrders.tokens()]); try { localStorage.setItem(ORDERS_KEY, JSON.stringify([...s].slice(0, 100))); } catch { /* sem armazenamento */ } },
};
export function deviceId(): string {
  try { let d = localStorage.getItem('kw.device'); if (!d) { d = crypto.randomUUID(); localStorage.setItem('kw.device', d); } return d; } catch { return ''; }
}

/** Itens do carrinho (atualiza-se quando outro ecrã mexe no carrinho). */
export function useCart(): CartItem[] {
  const [items, setItems] = useState<CartItem[]>(cart.items);
  useEffect(() => {
    const up = () => setItems(cart.items());
    window.addEventListener('kw:cart', up); window.addEventListener('storage', up);
    return () => { window.removeEventListener('kw:cart', up); window.removeEventListener('storage', up); };
  }, []);
  return items;
}

/** Ponto confirmado no mapa, guardado na sessão do navegador (30 min): o checkout e «Meus Pedidos»
 *  usam o mesmo — o cliente não tem de o confirmar outra vez logo a seguir à compra. */
const PIN_KEY = 'kw.pin';
type SavedPin = { pin: GeoFix; ref: GeoFix | null; at: number };
function loadPin(): SavedPin | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(PIN_KEY) ?? 'null') as SavedPin | null;
    const ok = (g: GeoFix | null | undefined) => !!g && Number.isFinite(g.lat) && Number.isFinite(g.lng) && Number.isFinite(g.accuracy);
    if (!v || Date.now() - v.at >= 30 * 60_000 || v.pin?.source !== 'MANUAL' || !ok(v.pin)) return null;
    return { ...v, ref: ok(v.ref) ? v.ref : null };
  } catch { return null; }
}

/** GPS ligado automaticamente ao abrir o ecrã; sem localização não se continua. */
function useGps(auto = true) {
  const [fix, setFix] = useState<GeoFix | null>(() => loadPin()?.pin ?? null);
  const fixRef = useRef(fix);
  useEffect(() => { fixRef.current = fix; }, [fix]);
  // Leitura provisória enquanto o GPS afina (mostra a precisão a melhorar).
  const [rough, setRough] = useState<GeoFix | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Mapa para confirmar o ponto (posição aproximada: Wi-Fi/antenas).
  const [picking, setPicking] = useState(false);
  // Última posição MEDIDA (GPS/rede): o servidor limita o ponto do mapa a partir dela.
  const [measured, setMeasured] = useState<GeoFix | null>(() => loadPin()?.ref ?? null);
  const ask = useCallback(async () => {
    setBusy(true); setErr(null); setRough(null);
    try {
      const f = await getPreciseFix({ onProgress: setRough });
      setMeasured(f);
      // Nunca troca um ponto confirmado no mapa por uma leitura pior — a não ser que a medição
      // nova seja boa (worthSending) ou esteja longe dele (o cliente está noutro sítio).
      const old = fixRef.current;
      const keep = old?.source === 'MANUAL'
        && distanceM(old, f) <= Math.min(5000, Math.max(3000, 3 * f.accuracy))
        && !worthSending(old, f, 0);
      if (!keep) setFixTracked(f);
      else {
        // Ponto mantido: a referência guardada passa a ser esta medição (a mais recente).
        try { const v = loadPin(); if (v) sessionStorage.setItem(PIN_KEY, JSON.stringify({ ...v, ref: f })); } catch { /* ignora */ }
      }
    }
    catch (e) { setErr(e instanceof GeoError ? e.message : 'É obrigatório partilhar a localização GPS.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { if (auto) void ask(); }, [auto, ask]);
  /** O cliente confirmou o sítio exato no mapa: ponto preciso (fonte MANUAL). */
  const confirm = useCallback((p: { lat: number; lng: number }) => {
    const pin: GeoFix = { lat: p.lat, lng: p.lng, accuracy: MANUAL_ACCURACY, source: 'MANUAL' };
    setFix(pin); setErr(null);
    try { sessionStorage.setItem(PIN_KEY, JSON.stringify({ pin, ref: measured, at: Date.now() } satisfies SavedPin)); } catch { /* sem armazenamento: só nesta página */ }
  }, [measured]);
  const needsConfirm = !!fix && fix.source !== 'MANUAL' && fix.accuracy > CONFIRM_ACCURACY;
  // Quem substituir o ponto por uma medição (ex.: acompanhamento em «Meus Pedidos») apaga também
  // o ponto guardado na sessão — senão voltava ao reabrir a página.
  const setFixTracked = useCallback((f: GeoFix | null) => {
    if (f?.source !== 'MANUAL') { try { sessionStorage.removeItem(PIN_KEY); } catch { /* ignora */ } }
    fixRef.current = f;
    setFix(f);
  }, []);
  return { fix, rough, err, busy, ask, setFix: setFixTracked, measured, picking, pick: () => setPicking(true), unpick: () => setPicking(false), confirm, needsConfirm };
}

function GpsBar({ g }: { g: ReturnType<typeof useGps> }) {
  const map = g.picking && (g.fix || g.rough) ? (
    <PinMap lat={(g.fix ?? g.rough)!.lat} lng={(g.fix ?? g.rough)!.lng} accuracy={g.fix?.source === 'MANUAL' ? 30 : (g.fix ?? g.rough)!.accuracy}
      limitFrom={g.measured} onConfirm={g.confirm} onClose={g.unpick} />
  ) : null;
  if (g.fix) {
    const manual = g.fix.source === 'MANUAL';
    const weak = !manual && g.fix.accuracy > GOOD_ACCURACY * 3;
    return (
      <div className={`kw-gps ${weak ? 'weak' : 'ok'}`} role="status"><span><I d={P.pin} size={18} /></span>
        <div><b>{manual ? 'Ponto confirmado' : weak ? 'Localização aproximada' : 'Localização ativa'}</b>{manual ? null : <small>± {Math.round(g.fix.accuracy)} m</small>}</div>
        {g.needsConfirm ? <button type="button" className="kw-btn kw-btn-primary" onClick={g.pick}>Confirmar no mapa</button> : null}
        {manual ? <button type="button" className="kw-btn" onClick={g.pick}>Alterar</button> : null}
        {weak ? <button type="button" className="kw-btn" onClick={() => void g.ask()}>Melhorar</button> : null}
        {map}
      </div>
    );
  }
  return (
    <div className={`kw-gps${g.err ? ' bad' : ''}`} role={g.err ? 'alert' : 'status'}>
      <span><I d={P.pin} size={18} /></span>
      <div><b>{g.busy ? 'A obter a sua localização…' : 'Ative a localização GPS'}</b>{g.err ? <small>{g.err}</small> : g.busy && g.rough ? <small>± {Math.round(g.rough.accuracy)} m</small> : null}</div>
      {!g.busy ? <button type="button" className="kw-btn kw-btn-primary" onClick={() => void g.ask()}>Ativar GPS</button> : <i className="kw-spin" aria-hidden="true" />}
    </div>
  );
}

/* ═══════════════ gaveta do carrinho (abre do ícone do cabeçalho) ═══════════════ */
export function CartDrawer({ onClose, onCart }: { onClose(): void; onCart(): void }) {
  const items = useCart();
  const n = items.reduce((s, i) => s + i.qty, 0);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  return (
    <>
      <div className="kk-scrim" onClick={onClose} />
      <aside className="kk-drawer right kk-cartdrawer" role="dialog" aria-label="Carrinho">
        <div className="kk-drawer-h"><b>{n} {n === 1 ? 'item' : 'itens'}</b><button className="kk-x" onClick={onClose} aria-label="Fechar"><I d={P.close} size={20} /></button></div>
        {!items.length ? (
          <div className="kk-cd-empty"><I d={P.cart} size={64} /><p>O seu carrinho de compras está vazio</p></div>
        ) : (
          <div className="kk-cd-list">
            {items.map((i) => (
              <div className="kk-cd-row" key={`${i.companyCode}|${i.productCode}|${i.associateCode}`}>
                <div className="kk-cd-qty">
                  <button onClick={() => cart.set(i, i.qty + 1)} aria-label="Mais">+</button>
                  <b>{i.qty}</b>
                  <button onClick={() => (i.qty > 1 ? cart.set(i, i.qty - 1) : cart.remove(i))} aria-label="Menos">−</button>
                </div>
                <span className="kk-cd-pic">{i.imageUrl ? <img src={i.imageUrl} alt="" /> : null}</span>
                <div className="kk-cd-m"><b>{i.name}</b><small>{kz(i.price)} x {i.qty}</small><em>{kz(i.price * i.qty)}</em></div>
                <button className="kk-cd-x" onClick={() => cart.remove(i)} aria-label={`Remover ${i.name}`}><I d={P.close} size={16} /></button>
              </div>
            ))}
          </div>
        )}
        {items.length ? <div className="kk-cd-foot"><button className="kk-btn-outline-o" onClick={() => { onClose(); onCart(); }}>Ver o carrinho</button></div> : null}
      </aside>
    </>
  );
}

/* ═══════════════ carrinho (passo 1) + pagamento (passo 2) ═══════════════ */
export function Checkout({ go, flash }: { go(r: { n: 'orders' } | { n: 'home' }): void; flash(t: string): void }) {
  const items = useCart();
  const [step, setStep] = useState<1 | 2>(1);
  const g = useGps(step === 2 && items.length > 0);
  const saved = read<{ name: string; phone: string; address: string; province: string; municipality: string }>(BUYER_KEY, { name: '', phone: '', address: '', province: 'Luanda', municipality: '' });
  const [f, setF] = useState({ ...saved, delivery: 'DELIVERY' as 'DELIVERY' | 'PICKUP', notes: '' });
  const [methods, setMethods] = useState<Record<string, PaymentMethod[]>>({});
  const [pay, setPay] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const companies = useMemo(() => [...new Map(items.map((i) => [i.companyCode, i.companyName])).entries()], [items]);
  useEffect(() => {
    for (const [code] of companies) {
      if (methods[code]) continue;
      api.paymentMethods(code).then((m) => { setMethods((x) => ({ ...x, [code]: m })); setPay((x) => ({ ...x, [code]: x[code] ?? m[0]?.type ?? 'CASH' })); }).catch(() => setMethods((x) => ({ ...x, [code]: [] })));
    }
  }, [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  // O carrinho pode ter dias: ao abrir, os preços voltam a ser lidos (empresa, promoção e preço do associado),
  // para o total mostrado ser o que a empresa cobra.
  const [gone, setGone] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    void Promise.all(cart.items().map(async (i) => {
      try { return { i, l: await kw.listing(i.companyCode, i.productCode, i.associateCode ?? undefined) }; }
      catch (e) { return { i, l: null, missing: e instanceof ApiError && e.status === 404 }; }
    })).then((rs) => {
      if (!alive) return;
      const changed = rs.filter((r) => r.l && r.l.grossPrice !== r.i.price);
      for (const r of changed) cart.price(r.i, r.l!.grossPrice);
      setGone(rs.filter((r) => !r.l && r.missing).map((r) => r.i.name));
      if (changed.length) flash(changed.length === 1 ? `Preço atualizado: ${changed[0].i.name}` : `${changed.length} preços atualizados no carrinho`);
    });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const total = Math.round(items.reduce((s, i) => s + Math.round(i.price * i.qty * 100) / 100, 0) * 100) / 100;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (f.name.trim().length < 2) return setErr('Indique o seu nome.');
    if (f.phone.replace(/\D/g, '').length < 9) return setErr('Indique um número de telemóvel válido.');
    // Morada opcional: a localização GPS exata (obrigatória) chega para a entrega.
    let fix = g.fix;
    if (!fix) { await g.ask(); return setErr('É obrigatório partilhar a localização GPS para concluir a encomenda.'); }
    // Posição aproximada (Wi-Fi/antenas): o cliente confirma o sítio exato no mapa antes de enviar.
    if (g.needsConfirm) { g.pick(); return; }
    setBusy(true);
    // Leitura final antes de enviar: só substitui se for mais precisa (nunca piora o ponto).
    // Já com um ponto bom (ou confirmado no mapa) não espera; com um aproximado, tenta melhorar no máximo 6 s.
    if (fix.source !== 'MANUAL' && fix.accuracy > GOOD_ACCURACY * 2) { try { const nf = await getPreciseFix({ maxWaitMs: 6000 }); if (nf.accuracy <= fix.accuracy) fix = nf; } catch { /* usa a última posição */ } }
    try {
      write(BUYER_KEY, { name: f.name, phone: f.phone, address: f.address, province: f.province, municipality: f.municipality });
      // Uma encomenda por empresa e por associado (cada empresa entrega a sua).
      const groups = new Map<string, CartItem[]>();
      for (const i of items) { const k = `${i.companyCode}|${i.associateCode ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), i]); }
      let done = 0;
      for (const [, lines] of groups) {
        const r = await kw.checkout({
          companyCode: lines[0].companyCode, associateCode: lines[0].associateCode ?? undefined,
          lines: lines.map((l) => ({ productCode: l.productCode, quantity: l.qty })),
          name: f.name.trim(), phone: f.phone.trim(), address: f.delivery === 'DELIVERY' ? f.address.trim() : undefined, province: f.province || undefined, municipality: f.municipality || undefined,
          deliveryMethod: f.delivery, paymentMethod: pay[lines[0].companyCode], notes: f.notes.trim() || undefined,
          geoLat: fix!.lat, geoLng: fix!.lng, geoAccuracy: fix!.accuracy, geoSource: fix!.source,
          ...(fix!.source === 'MANUAL' && g.measured ? { geoRefLat: g.measured.lat, geoRefLng: g.measured.lng, geoRefAccuracy: g.measured.accuracy } : {}),
          geoConsent: true, device: deviceId(),
        });
        myOrders.add(r.token);
        for (const x of lines) track('BUY', { companyCode: x.companyCode, productCode: x.productCode, category: null });
        write(CART_KEY, cart.items().filter((x) => !lines.some((l) => sameLine(x, l))));
        done++;
      }
      flash(done > 1 ? `${done} encomendas feitas` : 'Encomenda feita');
      go({ n: 'orders' });
    } catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível concluir a encomenda.'); } finally { setBusy(false); }
  };

  const steps = (
    <div className="kk-steps" role="tablist" aria-label="Passos">
      <button role="tab" aria-selected={step === 1} className={step === 1 ? 'on' : ''} onClick={() => setStep(1)}>1. Carrinho</button>
      <button role="tab" aria-selected={step === 2} className={step === 2 ? 'on' : ''} onClick={() => items.length && setStep(2)} disabled={!items.length}>2. Pagamento</button>
    </div>
  );
  if (!items.length) return (
    <div className="kk-page"><div className="kk-wrap kk-shop">{steps}<div className="kk-cd-empty big"><I d={P.cart} size={72} /><p>O seu carrinho de compras está vazio</p><button className="kk-btn-primary" onClick={() => go({ n: 'home' })}>Ver produtos</button></div></div></div>
  );
  if (step === 1) return (
    <div className="kk-page"><div className="kk-wrap kk-shop">
      {steps}
      {gone.length ? <div className="kw-err" role="alert">Já não está à venda: {gone.join(', ')}. Retire do carrinho para continuar.</div> : null}
      <div className="kk-cartlist">
        {items.map((i) => (
          <div className="kk-cartrow" key={`${i.companyCode}|${i.productCode}|${i.associateCode}`}>
            <span className="kk-cartrow-pic">{i.imageUrl ? <img src={i.imageUrl} alt="" /> : null}</span>
            <div className="kk-cartrow-m">
              <div className="kk-cartrow-t"><b>{i.name}</b><button className="kk-cd-x" onClick={() => cart.remove(i)} aria-label={`Remover ${i.name}`}><I d={P.close} size={20} /></button></div>
              <small className="kk-cartrow-co">{i.companyName}</small>
              <div className="kk-cartrow-b"><span>{kz(i.price)} x {i.qty} <em>{kz(i.price * i.qty)}</em></span>
                <div className="kk-qty" role="group" aria-label={`Quantidade de ${i.name}`}>
                  <button type="button" className="minus" onClick={() => cart.set(i, i.qty - 1)} disabled={i.qty <= 1} aria-label="Menos">−</button>
                  <b>{i.qty}</b>
                  <button type="button" className="plus" onClick={() => cart.set(i, i.qty + 1)} aria-label="Mais">+</button>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="kk-sumcard">
        <div className="kk-sum-note"><span><I d={P.truck} size={22} /></span><p>Entrega feita pela equipa de cada empresa</p></div>
        <div className="kk-sum-line"><span>Subtotal:</span><b>{kz(total)}</b></div>
        <button className="kk-btn-orange" onClick={() => { setStep(2); window.scrollTo({ top: 0 }); }}>Continuar com a compra</button>
      </div>
    </div></div>
  );
  return (
    <div className="kk-page kk-pay"><div className="kk-wrap kk-shop">
      {steps}
      <form className="kk-paycard" onSubmit={(e) => void submit(e)}>
        <div className="kk-secure"><I d={P.shield} size={20} /> COMPRA SEGURA</div>
        <div className="kk-pay-items">
          {items.map((i) => (
            <div className="kk-pay-it" key={`${i.companyCode}|${i.productCode}|${i.associateCode}`}>
              <span className="kk-cartrow-pic sm">{i.imageUrl ? <img src={i.imageUrl} alt="" /> : null}</span>
              <div><b>{i.name}</b><small>Entregue pela {i.companyName}</small><em>{kz(i.price * i.qty)}{i.qty > 1 ? ` (${i.qty} un.)` : ''}</em></div>
            </div>
          ))}
        </div>
        <div className="kk-pay-f">
          <label className="kk-fl"><span>Nome completo</span><input value={f.name} onChange={set('name')} autoComplete="name" required minLength={2} maxLength={120} placeholder="Digite o seu nome completo" /></label>
          <label className="kk-fl"><span>Telefone ou WhatsApp</span><div className="kk-phone"><span aria-hidden="true">+244</span><input value={f.phone} onChange={set('phone')} inputMode="tel" autoComplete="tel" required placeholder="Digite o seu telefone" /></div></label>
          <h3 className="kk-pay-h">Endereço de entrega</h3>
          <div className="kk-seg2" role="radiogroup" aria-label="Entrega">
            <button type="button" role="radio" aria-checked={f.delivery === 'DELIVERY'} className={f.delivery === 'DELIVERY' ? 'on' : ''} onClick={() => setF({ ...f, delivery: 'DELIVERY' })}><I d={P.truck} size={16} /> Entregar na morada</button>
            <button type="button" role="radio" aria-checked={f.delivery === 'PICKUP'} className={f.delivery === 'PICKUP' ? 'on' : ''} onClick={() => setF({ ...f, delivery: 'PICKUP' })}><I d={P.bag} size={16} /> Levantar na loja</button>
          </div>
          {f.delivery === 'DELIVERY' ? <>
            <div className="kk-two">
              <label className="kk-fl"><span>Província</span><input value={f.province} onChange={set('province')} maxLength={80} /></label>
              <label className="kk-fl"><span>Município</span><input value={f.municipality} onChange={set('municipality')} maxLength={80} /></label>
            </div>
            <label className="kk-fl"><span>Detalhe da rua ou bairro</span><input value={f.address} onChange={set('address')} autoComplete="street-address" maxLength={300} placeholder="Detalhe o endereço onde vai receber a compra" /></label>
          </> : null}
          <GpsBar g={g} />
          <h3 className="kk-pay-h o">Pagar com :</h3>
          <p className="kk-pay-sub">Selecione a forma de pagamento desejada</p>
          {companies.map(([code, name]) => (
            <div key={code} className="kk-paygroup">
              {companies.length > 1 ? <small>{name}</small> : null}
              <div className="kk-paytiles" role="radiogroup" aria-label={`Pagamento ${name}`}>
                {(methods[code]?.length ? methods[code] : [{ type: 'CASH', label: 'Numerário na entrega' } as PaymentMethod]).map((m) => (
                  <button type="button" key={m.type} role="radio" aria-checked={pay[code] === m.type} className={pay[code] === m.type ? 'on' : ''} onClick={() => setPay({ ...pay, [code]: m.type })}>
                    <I d={PAY_ICON[m.type] ?? P.card} size={34} /><span>{m.label || PAY[m.type] || m.type}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <label className="kk-fl"><span>Observações</span><textarea rows={2} value={f.notes} onChange={set('notes')} maxLength={500} /></label>
        </div>
        <div className="kk-totals">
          <div><span>Total dos produtos:</span><b>{kz(total)}</b></div>
          <div><span>Entrega:</span><b>{f.delivery === 'PICKUP' ? 'Levantar na loja' : 'Combinada com a empresa'}</b></div>
          <div className="tot"><span>Total:</span><b>{kz(total)}</b></div>
        </div>
        {err ? <div className="kw-err" role="alert">{err}</div> : null}
        <button className="kk-btn-orange" disabled={busy || g.busy}>{busy ? 'A concluir…' : g.fix ? 'Comprar agora' : 'Ativar GPS e comprar'}</button>
      </form>
    </div></div>
  );
}
const PAY_ICON: Record<string, string> = { CASH: P.truck, BANK_TRANSFER: P.box, MULTICAIXA_EXPRESS: P.phone, REFERENCE: P.doc };
const PAY: Record<string, string> = { CASH: 'Numerário na entrega', BANK_TRANSFER: 'Transferência bancária', MULTICAIXA_EXPRESS: 'Multicaixa Express', REFERENCE: 'Pagamento por referência' };

/* ═══════════════ minhas compras (ativar GPS) ═══════════════ */
const STEPS: [string, string][] = [['PENDING', 'Encomenda feita'], ['PAID', 'Paga'], ['SHIPPED', 'Em entrega'], ['DELIVERED', 'Entregue']];
export const ORDER_LABEL: Record<string, string> = { PENDING: 'Encomenda feita', PAID: 'Paga', SHIPPED: 'Em entrega', DELIVERED: 'Entregue', CANCELLED: 'Cancelada' };

export function Timeline({ status, claimed }: { status: string; claimed?: boolean }) {
  if (status === 'CANCELLED') return <div className="kw-tl cancel"><span className="kw-pill kw-st-CANCELLED">Cancelada</span></div>;
  const at = Math.max(0, STEPS.findIndex(([k]) => k === status));
  return (
    <ol className="kw-tl" aria-label="Estado da encomenda">
      {STEPS.map(([k, l], i) => (
        <li key={k} className={i < at ? 'done' : i === at ? 'now' : ''}><i>{i < at ? <I d={P.check} size={12} /> : i + 1}</i><span>{i === 0 && claimed && at === 0 ? 'Pagamento enviado' : l}</span></li>
      ))}
    </ol>
  );
}

export function Orders({ go }: { go(r: { n: 'home' } | { n: 'cart' }): void }) {
  const g = useGps(true);
  const [list, setList] = useState<KOrder[] | null>(null);
  const [findF, setFindF] = useState({ phone: '', orderNumber: '' });
  const [findErr, setFindErr] = useState<string | null>(null);
  const load = useCallback(() => { const t = myOrders.tokens(); if (!t.length) { setList([]); return; } kw.orders(t).then(setList).catch(() => setList((x) => x ?? [])); }, []);
  // Tempo real: volta a ler o estado e envia a localização enquanto a entrega está ativa.
  // As compras aparecem logo (não esperam pelo GPS); o estado atualiza a cada 10 s.
  useEffect(() => {
    load();
    const tick = () => { if (document.visibilityState === 'visible') load(); };
    const t = window.setInterval(tick, 10_000);
    document.addEventListener('visibilitychange', tick); window.addEventListener('focus', tick);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', tick); window.removeEventListener('focus', tick); };
  }, [load]);
  // Tempo real da entrega: UMA observação contínua do GPS; só seguem leituras melhores ou
  // deslocações reais (nunca um ponto de antena por cima de um GPS bom).
  const sent = useRef<{ f: GeoFix; at: number } | null>(null);
  const { setFix } = g;
  useEffect(() => {
    if (!g.fix) return;
    // O ponto preciso obtido ao abrir é a base: o acompanhamento só o substitui por algo melhor.
    if (!sent.current) {
      const f0 = g.fix;
      sent.current = { f: f0, at: Date.now() };
      for (const o of listRef.current ?? []) if (['PENDING', 'PAID', 'SHIPPED'].includes(o.status)) void kw.orderLocation(o.token, { lat: f0.lat, lng: f0.lng, accuracy: f0.accuracy, source: f0.source }).catch(() => undefined);
    }
    let beatAt = Date.now(); // último envio (inclui o sinal de vida); `sent.at` é a última leitura NOVA
    const push = (f: GeoFix, beat = false) => {
      if (!beat) sent.current = { f, at: Date.now() };
      beatAt = Date.now();
      for (const o of listRef.current ?? []) if (['PENDING', 'PAID', 'SHIPPED'].includes(o.status)) void kw.orderLocation(o.token, { lat: f.lat, lng: f.lng, accuracy: f.accuracy, source: f.source }).catch(() => undefined);
    };
    const stop = watchHighAccuracy((f) => {
      const prev = sent.current;
      if (!worthSending(prev?.f ?? null, f, prev ? Date.now() - prev.at : 0)) return;
      setFix(f);
      push(f);
    });
    // Parado: repete o melhor ponto a cada minuto (a loja vê «atualizado agora»).
    const beat = window.setInterval(() => {
      const prev = sent.current;
      if (prev && !document.hidden && Date.now() - beatAt >= 60_000) push(prev.f, true);
    }, 15_000);
    return () => { stop(); window.clearInterval(beat); };
  }, [!!g.fix, setFix]); // eslint-disable-line react-hooks/exhaustive-deps
  const listRef = useRef<KOrder[] | null>(null); listRef.current = list;
  // Ponto confirmado no mapa: vai JÁ para as encomendas ativas (fonte MANUAL) e passa a ser a base.
  useEffect(() => {
    const f = g.fix;
    if (f?.source !== 'MANUAL' || sent.current?.f === f) return;
    sent.current = { f, at: Date.now() };
    for (const o of listRef.current ?? []) if (['PENDING', 'PAID', 'SHIPPED'].includes(o.status)) void kw.orderLocation(o.token, { lat: f.lat, lng: f.lng, accuracy: f.accuracy, source: 'MANUAL' }).catch(() => undefined);
  }, [g.fix]);
  const hasActive = !!list?.some((o) => ['PENDING', 'PAID', 'SHIPPED'].includes(o.status));
  // Encomendas que acabaram de aparecer na lista recebem a última posição enviada (as leituras
  // seguintes vêm do acompanhamento acima — nunca o mesmo ponto duas vezes).
  // Chave = encomendas ATIVAS (não só o tamanho da lista): uma que passe a ativa também recebe logo.
  const activeKey = (list ?? []).filter((o) => ['PENDING', 'PAID', 'SHIPPED'].includes(o.status)).map((o) => o.token).join(',');
  const sentTo = useRef(new Set<string>());
  useEffect(() => {
    const f = sent.current?.f;
    if (!f || !activeKey) return;
    for (const tk of activeKey.split(',')) {
      if (sentTo.current.has(tk)) continue;
      sentTo.current.add(tk);
      void kw.orderLocation(tk, { lat: f.lat, lng: f.lng, accuracy: f.accuracy, source: f.source }).catch(() => undefined);
    }
  }, [activeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const find = async (e: React.FormEvent) => {
    e.preventDefault(); setFindErr(null);
    try { const o = await kw.findOrder(findF.phone, findF.orderNumber); myOrders.add(o.token); setFindF({ phone: '', orderNumber: '' }); load(); }
    catch (er) { setFindErr(er instanceof ApiError ? er.message : 'Não foi possível procurar.'); }
  };
  return (
    <div className="kk-page"><div className="kk-wrap kk-shop">
      <h1 className="kk-ptitle"><span><I d={P.box} size={20} /></span>Meus Pedidos</h1>
      {!g.fix ? <div className="kw-orders-gate"><GpsBar g={g} /></div> : (
        <>
          {hasActive ? <GpsBar g={g} /> : null}
          <div className="kk-okpis">
            <div><b>{list?.length ?? 0}</b><span>Todos os Pedidos</span></div>
            <div><b>{list?.filter((x) => x.status === 'SHIPPED' || x.status === 'DELIVERED').length ?? 0}</b><span>Pacotes enviados</span></div>
            <div><b>{list?.filter((x) => x.status === 'PENDING' || x.status === 'PAID').length ?? 0}</b><span>Aguardando o envio</span></div>
            <div className="red"><b>{list?.filter((x) => x.status === 'CANCELLED').length ?? 0}</b><span>Cancelados</span></div>
          </div>
          {list === null ? <KLoader overlay={false} />
            : !list.length ? <div className="kw-shop-empty"><span><I d={P.box} size={34} /></span><b>Sem compras neste aparelho</b><button className="kw-btn kw-btn-primary" onClick={() => go({ n: 'home' })}>Ver produtos</button></div>
            : <div className="kw-orders">{list.map((o) => <OrderCard key={o.token} o={o} onChange={load} />)}</div>}
          <section className="kw-sec kw-find">
            <header className="kw-sec-h"><h3>Encontrar uma compra</h3></header>
            <form className="kw-form2 kw-sec-b" onSubmit={(e) => void find(e)}>
              <label className="kw-f"><span>Telefone da encomenda</span><input value={findF.phone} onChange={(e) => setFindF({ ...findF, phone: e.target.value })} inputMode="tel" required /></label>
              <label className="kw-f"><span>N.º da encomenda</span><input value={findF.orderNumber} onChange={(e) => setFindF({ ...findF, orderNumber: e.target.value })} required placeholder="WEB/2026/0001" /></label>
              {findErr ? <div className="kw-err kw-f-wide" role="alert">{findErr}</div> : null}
              <button className="kw-btn kw-btn-outline kw-f-wide">Procurar</button>
            </form>
          </section>
        </>
      )}
    </div></div>
  );
}

function OrderCard({ o, onChange }: { o: KOrder; onChange(): void }) {
  return (
    <article className="kw-order">
      <header className="kw-order-h">
        <div><b>{o.orderNumber}</b><small>{o.companyName} · {formatDateTime(o.date)}</small></div>
        <b className="kw-order-tot">{kz(o.total)}</b>
      </header>
      <Timeline status={o.status} claimed={o.paymentClaimed} />
      <div className="kw-order-items">
        {o.items.map((i) => <div key={i.productCode} className="kw-order-it"><span className="kw-cart-pic">{i.imageUrl ? <img src={i.imageUrl} alt="" /> : null}</span><span>{i.name}</span><small>{i.quantity} un.</small><b>{kz(i.total)}</b></div>)}
      </div>
      <div className="kw-order-meta">
        <span><I d={o.deliveryMethod === 'PICKUP' ? P.bag : P.truck} size={15} /> {o.deliveryMethod === 'PICKUP' ? 'Levantar na loja' : o.address || 'Entrega'}</span>
        {o.gpsAt && ['PENDING', 'PAID', 'SHIPPED'].includes(o.status) ? <span className="ok"><I d={P.pin} size={15} /> Localização partilhada {formatDateTime(o.gpsAt)}</span> : null}
      </div>
      {o.status === 'PENDING' && !o.paymentClaimed && o.paymentMethod && o.paymentMethod !== 'CASH' ? <PayBox o={o} onDone={onChange} /> : null}
      {o.status === 'PENDING' && (o.paymentMethod === 'CASH' || !o.paymentMethod) ? <div className="kw-order-note">Paga em numerário na entrega.</div> : null}
      {o.invoiced ? <div className="kw-order-inv"><InvoiceButton code={o.companyCode} orderId={o.orderId} className="kw-btn kw-btn-outline kw-btn-sm" /></div> : null}
      {o.status !== 'CANCELLED' ? <OrderChat o={o} /> : null}
    </article>
  );
}

/** Texto do assistente sem marcas de Markdown (**negrito**, `código`). */
const plain = (t: string) => t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/(^|\s)\*(\S[^*]*\S)\*/g, '$1$2');

/**
 * Conversa com a loja sobre a encomenda: a equipa responde no painel ou no próprio WhatsApp
 * (e o comprador também recebe as respostas no WhatsApp). Mensagem nova da loja → abre sozinha.
 */
function OrderChat({ o }: { o: KOrder }) {
  const [msgs, setMsgs] = useState<OrderMessage[]>([]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const seen = useRef<number | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const key = `kw.ochat.${o.orderId}`;
  const load = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    api.messages(o.companyCode, o.orderId).then((m) => {
      setMsgs(m);
      const fromShop = m.filter((x) => x.sender_type !== 'CUSTOMER').length;
      const before = seen.current;
      seen.current = notifyOnRise(seen.current, fromShop, o.companyName, 'message');
      let read = 0; try { read = Number(localStorage.getItem(key) ?? 0); } catch { /* */ }
      if ((before !== null && fromShop > before) || fromShop > read) setOpen(true);
    }).catch(() => undefined);
  }, [o.companyCode, o.orderId, o.companyName, key]);
  // Aberta: a cada 5 s. Fechada: só encomendas em curso, a cada 30 s (entregues leem uma vez).
  const live = o.status === 'PENDING' || o.status === 'PAID' || o.status === 'SHIPPED';
  useEffect(() => {
    load();
    if (!open && !live) return;
    const t = window.setInterval(load, open ? 5000 : 30000); return () => window.clearInterval(t);
  }, [load, open, live]);
  useEffect(() => {
    if (!open) return;
    body.current?.scrollTo({ top: body.current.scrollHeight });
    try { localStorage.setItem(key, String(msgs.filter((x) => x.sender_type !== 'CUSTOMER').length)); } catch { /* */ }
  }, [open, msgs, key]);
  const send = async () => {
    const b = text.trim(); if (!b || busy) return;
    setBusy(true); setErr(null);
    try { await api.sendMessage(o.companyCode, o.orderId, b); setText(''); load(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível enviar.'); }
    finally { setBusy(false); }
  };
  const unread = (() => { let read = 0; try { read = Number(localStorage.getItem(key) ?? 0); } catch { /* */ } return Math.max(0, msgs.filter((x) => x.sender_type !== 'CUSTOMER').length - read); })();
  return (
    <div className="kw-ochat">
      <button type="button" className="kw-btn kw-btn-outline kw-btn-sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <I d={P.chat} size={15} /> Conversa com {o.companyName}{unread && !open ? <em className="kw-ochat-n">{unread}</em> : null}
      </button>
      {open ? (
        <div className="kw-ochat-box">
          <div className="ch-win-b kw-ochat-b" ref={body}>
            {msgs.map((m) => (
              <div key={m.id} className={`ch-msg ${m.sender_type === 'CUSTOMER' ? 'me' : ''}`}>
                <span>{plain(m.body)}</span><small>{m.sender_type === 'CUSTOMER' ? '' : `${m.sender_name} · `}{formatDateTime(m.created_at)}</small>
              </div>
            ))}
          </div>
          {err ? <div className="ch-err" role="alert">{err}</div> : null}
          <div className="ch-win-f">
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void send(); }} placeholder="Escreva à loja" aria-label="Mensagem à loja" />
            <button type="button" className="ch-send" onClick={() => void send()} disabled={busy || !text.trim()} aria-label="Enviar"><I d={P.chat} size={16} /></button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Pagar a encomenda dentro do LPS Kwanza: referência, comprovativo de transferência ou Express. */
function PayBox({ o, onDone }: { o: KOrder; onDone(): void }) {
  const [m, setM] = useState<PaymentMethod | null>(null);
  const [ref, setRef] = useState<{ entity?: string; reference?: string; amount?: number; message?: string } | null>(null);
  const [file, setFile] = useState<{ name: string; mime: string; data: string } | null>(null);
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { api.paymentMethods(o.companyCode).then((ms) => setM(ms.find((x) => x.type === o.paymentMethod) ?? null)).catch(() => undefined); }, [o.companyCode, o.paymentMethod]);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); onDone(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível concluir.'); } finally { setBusy(false); } };
  const pick = async (fl: FileList | null) => {
    const x = fl?.[0]; if (!x) return;
    if (x.size > 4_000_000) { setErr('O comprovativo tem mais de 4 MB.'); return; }
    if (!/^(image\/|application\/pdf)/.test(x.type)) { setErr('Envie uma imagem ou PDF.'); return; }
    const data = await readFileProgress(x);
    setFile({ name: x.name, mime: x.type, data: data.replace(/^data:[^,]+,/, '') });
  };
  if (o.paymentMethod === 'REFERENCE') return (
    <div className="kw-paybox">
      {ref?.reference ? <div className="kw-refbox"><div><small>Entidade</small><b>{ref.entity}</b></div><div><small>Referência</small><b>{ref.reference}</b></div><div><small>Valor</small><b>{kz(ref.amount ?? o.total)}</b></div></div>
        : <button className="kw-btn kw-btn-primary" disabled={busy} onClick={() => void run(async () => { const r = await api.generateReference(o.companyCode, o.orderId); if (!r.available) throw new ApiError(400, r.message ?? 'Referência indisponível.'); setRef(r); })}>Gerar referência de pagamento</button>}
      {err ? <div className="kw-err" role="alert">{err}</div> : null}
    </div>
  );
  if (o.paymentMethod === 'MULTICAIXA_EXPRESS') return (
    <div className="kw-paybox">
      <label className="kw-f"><span>Telefone Multicaixa Express</span><input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="9XX XXX XXX" /></label>
      {err ? <div className="kw-err" role="alert">{err}</div> : null}
      <button className="kw-btn kw-btn-primary" disabled={busy || phone.replace(/\D/g, '').length < 9} onClick={() => void run(() => api.payExpress(o.companyCode, o.orderId, { expressPhone: phone.replace(/\D/g, '') }))}>Pagar {kz(o.total)}</button>
    </div>
  );
  return (
    <div className="kw-paybox">
      {m?.iban ? <div className="kw-refbox"><div><small>Banco</small><b>{m.bank_name ?? '—'}</b></div><div><small>IBAN</small><b className="mono">{m.iban}</b></div><div><small>Titular</small><b>{m.account_holder ?? '—'}</b></div><div><small>Valor</small><b>{kz(o.total)}</b></div></div> : null}
      <label className="kw-btn kw-btn-outline kw-file"><I d={P.doc} size={16} /> {file ? file.name : 'Escolher comprovativo'}<input type="file" accept="image/*,application/pdf" hidden onChange={(e) => { void pick(e.target.files); e.target.value = ''; }} /></label>
      {err ? <div className="kw-err" role="alert">{err}</div> : null}
      <button className="kw-btn kw-btn-primary" disabled={busy || !file} onClick={() => void run(() => api.uploadProof(o.companyCode, o.orderId, { methodType: o.paymentMethod ?? 'BANK_TRANSFER', amount: o.total, fileName: file!.name, fileMime: file!.mime, fileData: file!.data }))}>Enviar comprovativo</button>
    </div>
  );
}
