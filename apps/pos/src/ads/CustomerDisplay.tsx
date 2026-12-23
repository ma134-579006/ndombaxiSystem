import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { API_URL } from '../config';
import { LOGO_WIDE } from '../brand';
import { formatKz } from '../format';
import { AdReel } from './AdReel';
import { onCompany, onCustomerState, readCompany, readCustomerState, type CustomerState } from './customerBus';

/**
 * ECRÃ DO CLIENTE (PC tátil com 2 ecrãs: lado da caixa + lado do cliente).
 *  • Sem venda: publicidade DA EMPRESA desta caixa em ecrã inteiro (vídeos e imagens que o Super Admin
 *    associou a esta empresa), em sequência.
 *  • Com produtos no carrinho: a publicidade continua à esquerda e à direita aparece o pedido
 *    em tempo real (linhas, desconto e TOTAL em grande) — a caixa envia cada alteração.
 *  • Venda paga: «Obrigado» com o total pago e o troco; depois volta à publicidade.
 *  • Sem ninguém com sessão na caixa: boas-vindas. Ao entrar, sabe-se a empresa e aparece a publicidade
 *    DELA; ao sair ou ao entrar outra empresa, muda logo.
 * Não tem sessão própria: ouve a caixa (customerBus) e lê os anúncios públicos da empresa que entrou.
 * Abre-se com `#/ecra-cliente` (a caixa abre-o no 2.º ecrã com «Ativar publicidade» no perfil).
 */
interface PublicAd { id: string; slot: string; title: string; subtitle: string; image: string | null; video?: string | null; sortOrder?: number }

export const isCustomerDisplay = () => /^#\/ecra-cliente\b/.test(window.location.hash);

const abs = (u: string | null) => (!u ? null : /^https?:|^data:/.test(u) ? u : `${API_URL}${u.startsWith('/') ? '' : '/'}${u}`);
const METHOD: Record<string, string> = { CASH: 'Numerário', CARD: 'Cartão (TPA)', TRANSFER: 'Transferência', REFERENCE: 'Pagamento por referência', EXPRESS: 'Multicaixa Express', CREDIT: 'Crédito', MIXED: 'Vários meios' };

/** Um anúncio da empresa: vídeo (passa até ao fim) ou imagem (fica IMAGE_MS no ecrã). */
type Slide = { id: string; title: string; subtitle: string; video: string | null; image: string | null };
const IMAGE_MS = 9000;

/** Publicidade da empresa em sequência — vídeos e imagens misturados, pela ordem do painel. */
function AdShow({ slides }: { slides: Slide[] }) {
  const [i, setI] = useState(0);
  const n = slides.length;
  const cur = slides[i % n];
  const next = slides[(i + 1) % n];
  // Falhas seguidas (sem rede, ficheiro em falta): avança com calma e, se TODOS falharem, mostra o
  // ecrã de boas-vindas e tenta de novo daqui a 1 min — nunca fica a piscar em ciclo.
  const fails = useRef(new Set<string>());
  const wait = useRef<number | null>(null);
  const clearWait = () => { if (wait.current) { window.clearTimeout(wait.current); wait.current = null; } };
  useEffect(() => clearWait, []);
  const [resting, setResting] = useState(false);
  // Com internet lenta o 1.º vídeo demora: até lá fica o logótipo, nunca o ecrã preto.
  const [ready, setReady] = useState(false);
  const [round, setRound] = useState(0);
  // Anúncio que não carregou: até passar ao seguinte fica o logótipo, nunca o ecrã preto.
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => { setBad(null); }, [i, round]);
  const go = () => { clearWait(); fails.current.clear(); setI((x) => (x + 1) % n); };
  const failed = () => {
    if (cur) { fails.current.add(cur.id); setBad(cur.id); }
    clearWait();
    if (fails.current.size >= n) { setResting(true); return; }
    wait.current = window.setTimeout(() => { wait.current = null; setI((x) => (x + 1) % n); }, 3000);
  };
  useEffect(() => { if (!resting) return; const t = window.setTimeout(() => { fails.current.clear(); setResting(false); setRound((r) => r + 1); setI((x) => (x + 1) % n); }, 60_000); return () => window.clearTimeout(t); }, [resting, n]);
  useEffect(() => { clearWait(); setI(0); fails.current.clear(); setResting(false); }, [slides]);
  // Imagem: avança ao fim de IMAGE_MS (com uma só imagem fica parada).
  useEffect(() => {
    if (!cur || cur.video || n < 2 || resting) return;
    const t = window.setTimeout(go, IMAGE_MS);
    return () => window.clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, n, cur?.id, resting]);
  if (!cur) return null;
  if (resting) return <div className="cd-idle"><img src={LOGO_WIDE} alt="LPS Vendas" /><p>Bem-vindo(a)</p></div>;
  const solo = n < 2;
  return (
    <div className="cd-show" onPlayingCapture={() => { setReady(true); setBad(null); }}>
      {bad === cur.id || (!ready && cur.video && !cur.image) ? <div className="cd-idle cd-wait"><img src={LOGO_WIDE} alt="LPS Vendas" /><p>Bem-vindo(a)</p></div> : null}
      <div key={`${cur.id}:${i}:${round}`} className="cd-slide">
        {cur.video ? (
          <AdReel items={[{ id: cur.id, video: cur.video, poster: cur.image, title: cur.title, subtitle: cur.subtitle }]} variant="screen" eyebrow="Publicidade"
            onEnded={solo ? undefined : go} onFailed={failed} />
        ) : (
          <figure className="cd-poster on">
            <img className="cd-poster-bg" src={cur.image ?? ''} alt="" aria-hidden="true" />
            <img className="cd-poster-img" src={cur.image ?? ''} alt="" onError={failed} />
            {cur.title ? <figcaption><b>{cur.title}</b>{cur.subtitle ? <span>{cur.subtitle}</span> : null}</figcaption> : null}
          </figure>
        )}
      </div>
      {/* O próximo vídeo já vai carregando (transição sem espera). */}
      {next && next.id !== cur.id && next.video ? <video className="cd-pre" src={next.video} preload="auto" muted playsInline aria-hidden="true" tabIndex={-1} /> : null}
    </div>
  );
}

function Ads({ slides }: { slides: Slide[] | null }) {
  if (slides && slides.length) return <AdShow slides={slides} />;
  return (
    <div className="cd-idle">
      <img src={LOGO_WIDE} alt="LPS Vendas" />
      <p>{slides === null ? 'A carregar…' : 'Bem-vindo(a)'}</p>
    </div>
  );
}

/** Última publicidade conhecida desta empresa: aparece logo ao entrar, mesmo sem internet. */
const MEMO = 'lps.publicidade.empresa';
const remembered = (code: string): Slide[] | null => { try { const v = JSON.parse(localStorage.getItem(MEMO) ?? 'null') as { code?: string; slides?: Slide[] } | null; return v?.code === code && Array.isArray(v.slides) ? v.slides : null; } catch { return null; } };
const remember = (code: string, slides: Slide[]) => { try { localStorage.setItem(MEMO, JSON.stringify({ code, slides })); } catch { /* sem armazenamento */ } };

export function CustomerDisplay() {
  const [slides, setSlides] = useState<Slide[] | null>(null);
  const [needTap, setNeedTap] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(t); }, []);
  // O aviso de ecrã inteiro aparece só uns segundos (nunca fica por cima da publicidade).
  const [tapHint, setTapHint] = useState(true);
  useEffect(() => { if (!needTap) return; setTapHint(true); const t = window.setTimeout(() => setTapHint(false), 6000); return () => window.clearTimeout(t); }, [needTap]);
  const [st, setSt] = useState<CustomerState>(() => readCustomerState() ?? { kind: 'idle' });
  const listRef = useRef<HTMLOListElement | null>(null);

  // Empresa com sessão aberta na caixa (null = à espera que alguém entre).
  const [company, setCompany] = useState<string | null>(() => readCompany());
  useEffect(() => onCompany(setCompany), []);

  useEffect(() => {
    document.title = 'LPS Vendas — Ecrã do cliente';
    document.documentElement.classList.add('ecra-cliente');
  }, []);

  // Publicidade DA EMPRESA que entrou (escolhida pelo Super Admin ao carregar o vídeo/imagem).
  useEffect(() => {
    if (!company) { setSlides([]); return; }
    const code = company;
    let live = true;
    let t = 0;
    // Nunca fica no ecrã a publicidade da empresa anterior.
    setSlides(remembered(code));
    const load = async () => {
      let next = 5 * 60_000; // novos anúncios entram sozinhos
      try {
        const r = await fetch(`${API_URL}/kwanza/ads/empresa/${encodeURIComponent(code)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const ads = (await r.json()) as PublicAd[];
        const v: Slide[] = ads.filter((a) => a.video || a.image)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
          .map((a) => ({ id: a.id, title: a.title, subtitle: a.subtitle, video: abs(a.video ?? null), image: abs(a.image) }));
        if (!live) return;
        const sig = (x: Slide[]) => x.map((o) => `${o.id}|${o.video}|${o.image}`).join(',');
        setSlides((old) => (old && sig(old) === sig(v) ? old : v));
        remember(code, v);
      } catch {
        // Sem rede ou servidor a acordar: tenta outra vez daqui a pouco, sem esperar 5 minutos.
        if (live) setSlides((old) => old ?? []);
        next = 15_000;
      }
      if (live) t = window.setTimeout(() => void load(), next);
    };
    void load();
    return () => { live = false; window.clearTimeout(t); };
  }, [company]);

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
    const ro = new ResizeObserver(() => setBox(el.clientHeight * 10_000 + el.clientWidth)); // a letra segue a largura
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
      <section className="cd-ads" aria-label="Publicidade"><Ads slides={slides} /></section>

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
              <li key={`${k}-${l.name}`} className={`${k === cart.lines.length - 1 ? 'new' : ''}${l.qty === 1 ? ' um' : ''}`}>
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
