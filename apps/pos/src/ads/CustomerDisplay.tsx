import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(t); }, []);
  // O aviso de ecrã inteiro aparece só uns segundos (nunca fica por cima da publicidade).
  const [tapHint, setTapHint] = useState(true);
  useEffect(() => { if (!needTap) return; setTapHint(true); const t = window.setTimeout(() => setTapHint(false), 6000); return () => window.clearTimeout(t); }, [needTap]);
  const [st, setSt] = useState<CustomerState>(() => readCustomerState() ?? { kind: 'idle' });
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
  useEffect(() => onCustomerState((s) => setSt(s)), []);
  // Venda paga: «Obrigado» durante 9 s e volta à publicidade.
  useEffect(() => { if (st.kind !== 'paid') return; const t = window.setTimeout(() => setSt({ kind: 'idle', store: st.store }), 9000); return () => window.clearTimeout(t); }, [st]);
  // A linha mais recente fica sempre à vista.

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

  // O pedido só aparece com produtos lançados; quando o carrinho fica vazio, sai com animação.
  const live = st.kind === 'cart' && st.lines.length ? st : null;
  const [cart, setCart] = useState(live);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (live) { setCart(live); setLeaving(false); return; }
    setLeaving(true);
    const t = window.setTimeout(() => { setCart(null); setLeaving(false); }, 420);
    return () => window.clearTimeout(t);
  }, [live]);
  // SEM DESLOCAÇÃO no ecrã do cliente: se as linhas não cabem, as mais antigas juntam-se numa só
  // («+N artigos anteriores») e ficam à vista as mais recentes. Recalcula ao mudar o pedido ou o ecrã.
  const [fold, setFold] = useState(0);
  const [box, setBox] = useState(0);
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setBox(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!cart]);
  useLayoutEffect(() => { setFold(0); }, [cart, box]);
  useLayoutEffect(() => {
    const el = listRef.current;
    const n = cart?.lines.length ?? 0;
    if (el && el.scrollHeight > el.clientHeight + 1 && fold < n - 1) setFold((f) => f + 1);
  });
  const paid = st.kind === 'paid' ? st : null;
  const store = st.store || 'LPS Vendas';
  const hhmm = now.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
  const num = (v: number) => (v % 1 ? v.toLocaleString('pt-PT') : String(v));
  const units = cart ? cart.lines.reduce((a, l) => a + l.qty, 0) : 0;
  const gross = cart ? cart.total + cart.discount : 0;
  const kz = (v: number) => { const t = formatKz(v); const m = /^(.*?)\s*Kz$/.exec(t); return m ? <>{m[1]}<span className="cur">Kz</span></> : t; };

  return (
    <main className={`cd-root${live ? ' has-cart' : ''}`} onPointerDown={needTap ? tapFull : undefined}>
      <section className="cd-ads" aria-label="Publicidade"><Ads vids={vids} posters={posters} /></section>

      {cart ? (
        <aside className={`cd-cart${leaving ? ' out' : ''}`} aria-live="polite" aria-label="O seu pedido">
          <header className="cd-cart-h">
            <div className="cd-cart-who"><small><i aria-hidden="true" />O seu pedido</small><b>{store}</b></div>
            <time className="cd-clock" dateTime={now.toISOString()}>{hhmm}</time>
          </header>
          <ol className={`cd-lines${cart.lines.length > 4 ? ' dense' : ''}`} ref={listRef}>
            {fold > 0 ? (
              <li className="cd-more">
                <span className="q">+{fold + 1}</span>
                <span className="n"><b>{fold + 1} artigos anteriores</b></span>
                <span className="v">{formatKz(cart.lines.slice(0, fold + 1).reduce((a, l) => a + l.total, 0))}</span>
              </li>
            ) : null}
            {cart.lines.map((l, k) => (fold > 0 && k <= fold) ? null : (
              <li key={`${k}-${l.name}`} className={k === cart.lines.length - 1 ? 'new' : ''}>
                <span className="q">{num(l.qty)}<small>×</small></span>
                <span className="n"><b>{l.name}</b><small>{formatKz(l.qty ? l.total / l.qty : l.total)} / un.</small></span>
                <span className="v">{formatKz(l.total)}</span>
              </li>
            ))}
          </ol>
          <footer className="cd-sum">
            <dl className="cd-sum-rows">
              <div><dt>{cart.lines.length} {cart.lines.length === 1 ? 'artigo' : 'artigos'} · {num(units)} {units === 1 ? 'unidade' : 'unidades'}</dt><dd>{formatKz(gross)}</dd></div>
              {cart.discount > 0 ? <div className="d"><dt>Desconto</dt><dd>− {formatKz(cart.discount)}</dd></div> : null}
            </dl>
            <div className="cd-total"><small>Total a pagar</small><strong key={cart.total}>{kz(cart.total)}</strong></div>
            <div className="cd-powered"><img src={LOGO_WIDE} alt="LPS Vendas" /></div>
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

      {needTap && tapHint ? <div className="cd-tap" aria-hidden="true">Toque para ecrã inteiro</div> : null}
    </main>
  );
}
