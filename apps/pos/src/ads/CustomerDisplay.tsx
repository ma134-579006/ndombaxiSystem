import React, { useEffect, useRef, useState } from 'react';
import { API_URL } from '../config';
import { LOGO_WIDE } from '../brand';
import { formatKz } from '../format';
import { AdReel, type ReelItem } from './AdReel';
import { onCustomerState, readCustomerState, type CustomerState } from './customerBus';

/**
 * ECRÃ DO CLIENTE (PC tátil com 2 ecrãs: lado da caixa + lado do cliente).
 *  • Sem venda: publicidade do LPS Kwanza em ecrã inteiro (vídeos; sem vídeos, os cartazes).
 *  • Com produtos no carrinho: a publicidade continua à esquerda e à direita aparece o pedido
 *    em tempo real (linhas, desconto e TOTAL em grande) — a caixa envia cada alteração.
 *  • Venda paga: «Obrigado» com o total pago e o troco; depois volta à publicidade.
 * Não precisa de sessão: lê a publicidade pública e ouve a caixa do mesmo posto (customerBus).
 * Abre-se com `#/ecra-cliente` (a caixa abre-o no 2.º ecrã com «Ativar publicidade» no perfil).
 */
interface PublicAd { id: string; slot: string; title: string; subtitle: string; image: string | null; video?: string | null }
interface Poster { id: string; image: string; title: string; subtitle: string }

export const isCustomerDisplay = () => /^#\/ecra-cliente\b/.test(window.location.hash);

const abs = (u: string | null) => (!u ? null : /^https?:|^data:/.test(u) ? u : `${API_URL}${u.startsWith('/') ? '' : '/'}${u}`);
const METHOD: Record<string, string> = { CASH: 'Numerário', CARD: 'Cartão (TPA)', TRANSFER: 'Transferência', REFERENCE: 'Pagamento por referência', EXPRESS: 'Multicaixa Express', CREDIT: 'Crédito', MIXED: 'Vários meios' };

/** Cartazes (imagens) do LPS Kwanza em ciclo, quando não há vídeos. */
function PosterShow({ items }: { items: Poster[] }) {
  const [i, setI] = useState(0);
  useEffect(() => { if (items.length < 2) return; const t = window.setInterval(() => setI((x) => (x + 1) % items.length), 8000); return () => window.clearInterval(t); }, [items.length]);
  return (
    <div className="cd-posters">
      {items.map((p, k) => (
        <figure key={p.id} className={`cd-poster${k === i % items.length ? ' on' : ''}`} aria-hidden={k !== i % items.length}>
          <img src={p.image} alt="" />
          {p.title ? <figcaption><b>{p.title}</b>{p.subtitle ? <span>{p.subtitle}</span> : null}</figcaption> : null}
        </figure>
      ))}
    </div>
  );
}

function Ads({ vids, posters }: { vids: ReelItem[] | null; posters: Poster[] }) {
  if (vids && vids.length) return <AdReel items={vids} variant="screen" eyebrow="Publicidade" />;
  if (posters.length) return <PosterShow items={posters} />;
  return (
    <div className="cd-idle">
      <img src={LOGO_WIDE} alt="LPS Vendas" />
      <p>{vids === null ? 'A carregar…' : 'Bem-vindo(a)'}</p>
    </div>
  );
}

export function CustomerDisplay() {
  const [vids, setVids] = useState<ReelItem[] | null>(null);
  const [posters, setPosters] = useState<Poster[]>([]);
  const [needTap, setNeedTap] = useState(false);
  const [st, setSt] = useState<CustomerState>(() => readCustomerState() ?? { kind: 'idle' });
  const [bump, setBump] = useState(0);
  const listRef = useRef<HTMLOListElement | null>(null);

  // Publicidade do LPS Kwanza (a mesma da loja dos associados): vídeos + cartazes.
  useEffect(() => {
    document.title = 'LPS Vendas — Ecrã do cliente';
    document.documentElement.classList.add('ecra-cliente');
    let live = true;
    const load = async () => {
      try {
        const r = await fetch(`${API_URL}/kwanza/ads`, { cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const ads = (await r.json()) as PublicAd[];
        const v = ads.filter((a) => a.slot === 'VIDEO' && a.video).map((a) => ({ id: a.id, video: abs(a.video ?? null) as string, poster: abs(a.image), title: a.title, subtitle: a.subtitle }));
        const p = ads.filter((a) => a.image && !a.video).map((a) => ({ id: a.id, image: abs(a.image) as string, title: a.title, subtitle: a.subtitle }));
        if (!live) return;
        setVids((old) => (old && old.map((o) => o.video).join('|') === v.map((o) => o.video).join('|') ? old : v));
        setPosters((old) => (old.map((o) => o.image).join('|') === p.map((o) => o.image).join('|') ? old : p));
      } catch { if (live) setVids((old) => old ?? []); }
    };
    void load();
    const t = window.setInterval(() => void load(), 5 * 60_000); // novos anúncios entram sozinhos
    return () => { live = false; window.clearInterval(t); };
  }, []);

  // Carrinho da caixa em tempo real.
  useEffect(() => onCustomerState((s) => { setSt(s); setBump((b) => b + 1); }), []);
  // Venda paga: «Obrigado» durante 9 s e volta à publicidade.
  useEffect(() => { if (st.kind !== 'paid') return; const t = window.setTimeout(() => setSt({ kind: 'idle', store: st.store }), 9000); return () => window.clearTimeout(t); }, [st]);
  // A linha mais recente fica sempre à vista.
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [bump]);

  // Ecrã inteiro e ecrã sempre ligado (onde o navegador deixar).
  useEffect(() => {
    const full = async () => {
      if (document.fullscreenElement) return;
      try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); setNeedTap(false); }
      catch { setNeedTap(true); }
    };
    void full();
    let lock: { release(): Promise<void> } | null = null;
    const wake = async () => { try { lock = await (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { /* sem suporte */ } };
    void wake();
    const onVis = () => { if (!document.hidden) void wake(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); void lock?.release().catch(() => undefined); };
  }, []);
  const tapFull = () => { void document.documentElement.requestFullscreen().then(() => setNeedTap(false)).catch(() => setNeedTap(false)); };

  const cart = st.kind === 'cart' && st.lines.length ? st : null;
  const paid = st.kind === 'paid' ? st : null;

  return (
    <main className={`cd-root${cart ? ' has-cart' : ''}`} onPointerDown={needTap ? tapFull : undefined}>
      <section className="cd-ads" aria-label="Publicidade"><Ads vids={vids} posters={posters} /></section>

      {cart ? (
        <aside className="cd-cart" aria-live="polite" aria-label="O seu pedido">
          <header className="cd-cart-h">
            <img src={LOGO_WIDE} alt="" />
            <div><small>O seu pedido</small><b>{cart.store || 'LPS Vendas'}</b></div>
          </header>
          <ol className="cd-lines" ref={listRef}>
            {cart.lines.map((l, k) => (
              <li key={`${k}-${l.name}`} className={k === cart.lines.length - 1 ? 'new' : ''}>
                <span className="q">{l.qty % 1 ? l.qty.toLocaleString('pt-PT') : l.qty}×</span>
                <span className="n">{l.name}</span>
                <span className="v">{formatKz(l.total)}</span>
              </li>
            ))}
          </ol>
          <footer className="cd-sum">
            <div><span>{cart.count % 1 ? cart.count.toLocaleString('pt-PT') : cart.count} {cart.count === 1 ? 'artigo' : 'artigos'}</span>{cart.discount > 0 ? <span className="d">Poupa {formatKz(cart.discount)}</span> : null}</div>
            <div className="cd-total" key={cart.total}><small>Total a pagar</small><strong>{formatKz(cart.total)}</strong></div>
          </footer>
        </aside>
      ) : null}

      {paid ? (
        <div className="cd-paid" role="status">
          <div className="cd-paid-box">
            <span className="cd-check" aria-hidden="true"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24" /><path d="M15 27l7 7 15-16" /></svg></span>
            <h1>Obrigado pela preferência!</h1>
            <dl>
              <div><dt>Total pago</dt><dd>{formatKz(paid.total)}</dd></div>
              {paid.tendered ? <div><dt>Entregue</dt><dd>{formatKz(paid.tendered)}</dd></div> : null}
              {paid.change ? <div className="chg"><dt>Troco</dt><dd>{formatKz(paid.change)}</dd></div> : null}
            </dl>
            <p>{[paid.method ? METHOD[paid.method] ?? paid.method : '', paid.number].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
      ) : null}

      {needTap ? <div className="cd-tap" aria-hidden="true">Toque no ecrã para ecrã inteiro</div> : null}
    </main>
  );
}
