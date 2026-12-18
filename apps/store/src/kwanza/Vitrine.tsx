import { AdReel, type ReelItem } from '../ads/AdReel';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './vitrine.css';
import { I, P, Pic } from '../members/parts';
import type { CatalogProduct } from '../api/types';
import { kw, session } from './api';
import { track } from './ranking';

/* Montra do LPS Kwanza: topo com pesquisa, cartazes, faixa de categorias, lojas e «como funciona».
   Desenho, cores, textos e cartazes do LPS Kwanza. */

const still = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Índice que avança sozinho; pára com o rato/foco em cima, com o separador escondido e com movimento reduzido. */
function useRotate(n: number, ms: number) {
  const [i, setI] = useState(0);
  const [hold, setHold] = useState(false);
  useEffect(() => { if (i >= n) setI(0); }, [i, n]);
  useEffect(() => {
    if (n < 2 || hold || still()) return;
    const t = window.setInterval(() => { if (!document.hidden) setI((x) => (x + 1) % n); }, ms);
    return () => window.clearInterval(t);
  }, [n, hold, ms]);
  return { i: n ? i % n : 0, setI, hold: setHold };
}

/** Reduz a fotografia (máx. 1024 px, JPEG) antes de enviar: rápido em dados móveis. */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.decoding = 'async'; img.src = url; await img.decode();
    const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d'); if (!g) throw new Error('canvas');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

/** A câmara só aparece se o servidor tiver IA de visão configurada. A resposta vale 5 min; uma falha de rede
 *  volta a perguntar na próxima montagem (ex.: mudar de página), sem recarregar o site. */
let lensOk: { p: Promise<boolean>; at: number } | null = null;
function useLensAvailable() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let on = true;
    if (!lensOk || Date.now() - lensOk.at > 5 * 60_000) lensOk = { at: Date.now(), p: kw.visualStatus().then((r) => r.available, () => { lensOk = null; return false; }) };
    void lensOk.p.then((v) => { if (on) setOk(v); });
    return () => { on = false; };
  }, []);
  return ok;
}

export interface LensResult { query: string; keywords: string[]; category: string | null; thumb: string }
/**
 * Pesquisa por imagem (como o Google Lens): no telemóvel abre a câmara ou a galeria; no computador, escolher
 * ficheiro (ou colar/arrastar para o campo). A IA identifica o produto e a pesquisa corre sozinha.
 */
export function LensButton({ cats, onResult, onError, className = '', paste = false }: { cats: string[]; onResult(r: LensResult): void; onError(msg: string): void; className?: string; /** Só uma instância na página escuta o Ctrl+V. */ paste?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const job = useRef(0); // «Cancelar» invalida a pesquisa em curso (a resposta tardia é ignorada)
  const run = useCallback(async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const id = ++job.current;
    let thumb = '';
    try {
      thumb = await shrink(file);
      if (id !== job.current) return;
      setBusy(thumb);
      const r = await kw.visual(thumb, cats.filter((c) => c.length <= 60).slice(0, 120));
      if (id === job.current) onResult({ ...r, thumb });
    } catch (e) {
      if (id === job.current) onError(thumb ? (e instanceof Error && e.message ? e.message : 'Não consegui pesquisar pela imagem.') : 'Esta imagem não pôde ser lida. Usa JPG ou PNG.');
    } finally { if (id === job.current) setBusy(null); if (input.current) input.current.value = ''; }
  }, [cats, onResult, onError]);
  const cancel = useCallback(() => { job.current++; setBusy(null); }, []);
  const ready = useLensAvailable();
  useEffect(() => {
    if (!busy) return undefined;
    cancelBtn.current?.focus();
    // Janela modal: Esc cancela e o Tab não sai dela (o único controlo é «Cancelar»).
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); else if (e.key === 'Tab') { e.preventDefault(); cancelBtn.current?.focus(); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [busy, cancel]);
  // Colar uma imagem (Ctrl+V) pesquisa — SÓ no início, na pesquisa e nas lojas, e nunca dentro de outros
  // campos/formulários (documentos de identidade, comprovativos…): esses ficam como estão.
  useEffect(() => {
    if (!paste || !ready) return undefined;
    const onPaste = (e: ClipboardEvent) => {
      if (!/^#?\/?(busca|loja\/|$)/.test(location.hash)) return;
      const t = e.target as HTMLElement | null;
      const field = t?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
      if (field && !field.matches('#kk-q, .kv-find-q input')) return;
      const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); void run(f); }
    };
    window.addEventListener('paste', onPaste); return () => window.removeEventListener('paste', onPaste);
  }, [run, paste, ready]);
  if (!ready) return null;
  return (
    <>
      <button type="button" className={`kv-lens ${className}`} onClick={() => input.current?.click()} aria-label="Pesquisar por imagem" title="Pesquisar por imagem (tirar foto ou escolher)" disabled={!!busy}><I d={P.camera} size={19} /></button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void run(e.target.files?.[0])} />
      {busy ? (
        <div className="kv-lens-busy" role="status" aria-live="polite">
          <div className="kv-lens-card" role="dialog" aria-modal="true" aria-label="Pesquisa por imagem"><img src={busy} alt="" /><span className="kv-lens-scan" aria-hidden="true" /><b>A procurar este produto…</b>
            <button ref={cancelBtn} type="button" className="kv-lens-cancel" onClick={cancel}>Cancelar</button></div>
        </div>
      ) : null}
    </>
  );
}

export interface HeroSlide { id: string; image: string | null; caption: string; href?: string }
export function HeroSearch({ slides, cats, popular, onSearch, onType, lens }: { slides: HeroSlide[]; cats: string[]; popular: string[]; onSearch(q: string, cat?: string): void; onType(q: string): void; lens: React.ReactNode }) {
  const [q, setQ] = useState('');
  const { i, setI } = useRotate(slides.length, 6000);
  // A 1.ª foto chega primeiro (prioridade alta); as vizinhas só depois dela, para não disputarem a rede.
  // Sem foto no 1.º destaque (arte), as vizinhas podem carregar logo.
  const [ready, setReady] = useState(() => !slides[0]?.image);
  return (
    <section className="kv-hero" aria-label="Pesquisar no LPS Kwanza">
      {slides.map((s, k) => (
        <div key={s.id} className={`kv-hero-bg${k === i ? ' on' : ''}${s.image ? '' : ' art'}`} aria-hidden="true">
          {s.image && (k === i || (ready && (k === (i + 1) % slides.length || k === (i + slides.length - 1) % slides.length)))
            ? <img src={s.image} alt="" decoding="async" {...(k === i ? { fetchpriority: 'high', onLoad: () => setReady(true), onError: () => setReady(true) } : {})} />
            : null}
        </div>
      ))}
      <div className="kv-hero-in">
        <h1>Compra às lojas de Angola, <em>num só sítio</em>.</h1>
        {/* Sem botão «Pesquisar»: os resultados aparecem enquanto se escreve (ou ao escolher a categoria). */}
        <form className="kv-find" role="search" onSubmit={(e) => { e.preventDefault(); onSearch(q.trim()); }}>
          <label className="kv-find-q"><I d={P.search} size={18} /><input type="search" value={q} onChange={(e) => { setQ(e.target.value); onType(e.target.value); }} placeholder="Que produto procuras?" aria-label="Produto" enterKeyHint="search" />{lens}</label>
          <label className="kv-find-c"><I d={P.grid} size={17} />
            <select value="" onChange={(e) => { if (e.target.value) onSearch(q.trim(), e.target.value); }} aria-label="Categoria"><option value="">Todas as categorias</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          </label>
        </form>
        {popular.length ? <div className="kv-pop"><span>Populares:</span>{popular.map((c) => <button key={c} onClick={() => onSearch('', c)}>{c}</button>)}</div> : null}
      </div>
      {slides[i]?.caption ? <small className="kv-hero-cap" key={slides[i].id}>{slides[i].href ? <a href={slides[i].href} target="_blank" rel="noopener noreferrer">{slides[i].caption}</a> : slides[i].caption}</small> : null}
      {slides.length > 1 ? <div className="kv-dots">{slides.map((s, k) => <button key={s.id} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Imagem ${k + 1}`} />)}</div> : null}
    </section>
  );
}

export interface Poster { id: string; image: string | null; title: string; subtitle?: string | null; cta?: string | null; tone?: string; photo?: string; onClick(): void;
  /** Cartaz «montra»: produtos reais COM fotografia (imagem, nome e preço). */
  shots?: { img: string; name: string; price: string }[] }
/** Cartaz: imagem inteira, ou composto (texto + fotografia). */
export function PosterCard({ p, tabIndex }: { p: Poster; tabIndex?: number }) {
  return (
    // Cartazes com fotografia: foto real a toda a largura (sem molduras inclinadas — aspeto profissional).
    <button className={`kv-poster t-${p.photo && !p.shots?.length && !p.image ? 'photo' : p.tone || 'blue'}${p.image ? ' img' : ''}`} onClick={p.onClick} tabIndex={tabIndex} aria-label={p.title}>
      {p.image ? <img src={p.image} alt="" loading="lazy" /> : (
        <>
          <span className="kv-poster-t"><strong>{p.title}</strong>{p.subtitle ? <small>{p.subtitle}</small> : null}{p.cta ? <em>{p.cta} <I d={P.next} size={14} /></em> : null}</span>
          {p.shots?.length ? (
            <span className="kv-shots" aria-hidden="true">
              {p.shots.map((s, i) => (
                <span key={s.img + i} className="kv-shot" style={{ '--i': i } as React.CSSProperties}>
                  <img src={s.img} alt="" loading="lazy" />
                  <span className="kv-shot-tx"><b>{s.name}</b><i>{s.price}</i></span>
                </span>
              ))}
            </span>
          ) : p.photo ? <span className="kv-poster-bg" aria-hidden="true"><img src={p.photo} alt="" loading={p.id === 'showcase' ? 'eager' : 'lazy'} /></span> : null}
        </>
      )}
    </button>
  );
}

export function PromoCarousel({ posters }: { posters: Poster[] }) {
  const { i, setI, hold } = useRotate(posters.length, 5200);
  const [full, setFull] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement | null>(null);
  const touch = useRef<number | null>(null);
  const n = posters.length;
  const step = useCallback((d: number) => setI((x) => (x + d + n) % n), [n, setI]);
  useEffect(() => { const d = dlg.current; if (!d || !d.showModal) return; if (full && !d.open) d.showModal(); if (!full && d.open) d.close(); }, [full]);
  if (!n) return null;
  return (
    <section className="kv-promo" aria-roledescription="carrossel" aria-label="Publicidade" onMouseEnter={() => hold(true)} onMouseLeave={() => hold(false)} onFocus={() => hold(true)} onBlur={() => hold(false)}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => { const s = touch.current; touch.current = null; if (s == null) return; const d = e.changedTouches[0].clientX - s; if (Math.abs(d) > 40) step(d < 0 ? 1 : -1); }}>
      <div className="kv-promo-track" style={{ transform: `translateX(-${i * 100}%)` }}>
        {posters.map((p, k) => (
          <div className="kv-promo-it" key={p.id} aria-hidden={k !== i}>
            {p.image ? <img className="kv-promo-blur" src={p.image} alt="" aria-hidden="true" loading="lazy" /> : null}
            <PosterCard p={p} tabIndex={k === i ? 0 : -1} />
          </div>
        ))}
      </div>
      {n > 1 ? (
        <>
          <button className="kv-arrow l" onClick={() => step(-1)} aria-label="Anterior"><I d={P.back} size={20} /></button>
          <button className="kv-arrow r" onClick={() => step(1)} aria-label="Seguinte"><I d={P.next} size={20} /></button>
          <div className="kv-dots">{posters.map((p, k) => <button key={p.id} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Anúncio ${k + 1}`} />)}</div>
        </>
      ) : null}
      {posters[i]?.image ? (
        <button className="kv-full" onClick={() => setFull(posters[i].image)} aria-label="Ver em ecrã inteiro">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
        </button>
      ) : null}
      <dialog ref={dlg} className="kv-lightbox" onClose={() => setFull(null)} onClick={() => setFull(null)} aria-label="Anúncio em ecrã inteiro">
        {full ? <><img src={full} alt="" /><button aria-label="Fechar"><I d={P.close} size={22} /></button></> : null}
      </dialog>
    </section>
  );
}

/**
 * PUBLICIDADE — UM SÓ CARROSSEL: primeiro os cartazes (imagem/montra), depois os vídeos
 * (publicidade e tutoriais), e volta ao início. Mesma moldura para todos, barras de
 * progresso no topo (uma por anúncio), setas, deslizar no telemóvel e transição suave.
 * Os cartazes ficam ~6,5 s; cada vídeo passa até ao fim (o seguinte já está a carregar).
 */
/** Poupança de dados ligada ou rede lenta: não pré-carrega o vídeo seguinte. */
const saveData = () => { try { const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection; return !!c?.saveData || /(^|-)2g|3g/.test(c?.effectiveType ?? ''); } catch { return false; } };
type Slide = { kind: 'poster'; key: string; p: Poster } | { kind: 'video'; key: string; v: ReelItem };
const POSTER_MS = 6500;

export function AdStage({ posters, videos }: { posters: Poster[]; videos: ReelItem[] }) {
  // Vídeos que não carregaram (sem rede, ficheiro em falta): saem do carrossel e voltam a ser
  // tentados daqui a 30 s — nunca um ciclo de pedidos falhados.
  const [bad, setBad] = useState<Record<string, true>>({});
  useEffect(() => {
    if (!Object.keys(bad).length) return;
    const t = window.setTimeout(() => setBad({}), 30_000);
    return () => window.clearTimeout(t);
  }, [bad]);
  const slides = useMemo<Slide[]>(() => [
    ...posters.map((p) => ({ kind: 'poster' as const, key: `p:${p.id}`, p })),
    ...videos.filter((v) => !!v.video && !bad[v.id]).map((v) => ({ kind: 'video' as const, key: `v:${v.id}`, v })),
  ], [posters, videos, bad]);
  const n = slides.length;
  // O anúncio atual é o que o TRILHO mostra (posição real do scroll), identificado pela chave:
  // se a lista mudar (novos anúncios, vídeo que falhou), o carrossel fica no mesmo anúncio.
  const [curKey, setCurKey] = useState<string | null>(null);
  const idx = Math.max(0, curKey ? slides.findIndex((s) => s.key === curKey) : 0);
  // Marcador que acompanha o dedo durante o gesto (o anúncio só «muda» quando o trilho assenta).
  const [live, setLive] = useState<number | null>(null);
  const mark = live ?? idx;
  const cur = slides[idx];
  const [prog, setProg] = useState(0);
  const [hover, setHover] = useState(false); // rato por cima
  const [kbd, setKbd] = useState(false); // foco de teclado lá dentro
  const [drag, setDrag] = useState(false); // a pessoa está a deslizar com o dedo/rato
  const hold = hover || kbd || drag;
  const [visible, setVisible] = useState(true);
  const box = useRef<HTMLElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  const spent = useRef(0); // tempo já mostrado do cartaz atual (não volta a 0 ao pausar)
  const pending = useRef<number | null>(null); // destino de um clique enquanto o trilho desliza

  /** Índice do anúncio no centro do trilho (só no eixo horizontal). */
  const nearest = useCallback(() => {
    const t = track.current;
    if (!t || !t.clientWidth) return 0;
    return Math.max(0, Math.min(n - 1, Math.round(t.scrollLeft / t.clientWidth)));
  }, [n]);
  /** Desliza o trilho até ao anúncio k (com volta ao início depois do último). */
  // Anúncio para leitores de ecrã: só quando é a pessoa a mudar (a rotação automática não fala).
  const [said, setSaid] = useState('');
  const go = useCallback((k: number, user = false) => {
    const t = track.current;
    if (!t || !n) return;
    const to = ((k % n) + n) % n;
    if (user) setSaid(`Anúncio ${to + 1} de ${n}`);
    spent.current = 0; setProg(0);
    setCurKey(slides[to].key);
    // Já está nesse anúncio: não há scroll (nem scrollend), por isso nada fica pendente.
    if (Math.abs(t.scrollLeft - to * t.clientWidth) < 2) { pending.current = null; setLive(null); return; }
    pending.current = to;
    setLive(to);
    // Desliza só para o vizinho; um salto maior (dar a volta do último ao primeiro, marcador
    // distante) é direto — atravessar o carrossel inteiro a deslizar parece amador.
    const from = Math.round(t.scrollLeft / t.clientWidth);
    const smooth = !still() && Math.abs(to - from) <= 1;
    t.scrollTo({ left: to * t.clientWidth, behavior: (smooth ? 'smooth' : 'instant') as ScrollBehavior });
  }, [n, slides]);
  const next = useCallback(() => go((pending.current ?? idx) + 1), [go, idx]);

  // Deslizar com o dedo/rato/teclado é NATIVO (scroll-snap): o navegador distingue rolar a página
  // (vertical) de mudar de anúncio (horizontal) — rolar a página nunca muda nem recomeça o anúncio.
  useEffect(() => {
    const t = track.current;
    if (!t) return;
    let raf = 0; let settle = 0;
    // scrollend (Baseline 2025); sem ele, espera 140 ms sem scroll.
    const hasEnd = typeof window !== 'undefined' && Object.prototype.hasOwnProperty.call(Window.prototype, 'onscrollend');
    const debounce = () => { window.clearTimeout(settle); settle = window.setTimeout(settled, 140); };
    const settled = () => {
      const byHand = pending.current === null; // gesto da pessoa (não um scrollTo nosso)
      pending.current = null;
      setLive(null);
      setDrag(false);
      const k = nearest();
      if (byHand && slides[k]) setSaid(`Anúncio ${k + 1} de ${slides.length}`);
      setCurKey((old) => {
        if (slides[k] && old !== slides[k].key) { spent.current = 0; setProg(0); return slides[k].key; }
        return old;
      });
    };
    const onScroll = () => {
      if (pending.current !== null) { if (!hasEnd) debounce(); return; }
      // Gesto da pessoa: a rotação automática espera que ele assente (nunca salta a meio do dedo).
      setDrag(true);
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const k = nearest(); setLive((old) => old === k ? old : k); });
      if (!hasEnd) debounce();
    };
    t.addEventListener('scroll', onScroll, { passive: true });
    if (hasEnd) t.addEventListener('scrollend', settled);
    return () => { t.removeEventListener('scroll', onScroll); t.removeEventListener('scrollend', settled); cancelAnimationFrame(raf); window.clearTimeout(settle); };
  }, [nearest, slides]);

  // A lista mudou (vídeo que falhou e saiu, anúncios novos): o trilho volta a mostrar o anúncio
  // atual. Se o atual saiu, fica o que ocupa agora aquela posição (sem saltar para o início).
  useLayoutEffect(() => {
    const t = track.current;
    if (!t || !n || !t.clientWidth) return;
    if (curKey && !slides.some((s) => s.key === curKey)) {
      const k = Math.min(n - 1, Math.max(0, Math.round(t.scrollLeft / t.clientWidth)));
      spent.current = 0; setProg(0);
      setCurKey(slides[k].key);
      setLive(null);
      // Marcado como nosso (pending): o assentar deste salto não é anunciado como gesto da pessoa.
      if (Math.abs(t.scrollLeft - k * t.clientWidth) > 2) { pending.current = k; t.scrollTo({ left: k * t.clientWidth, behavior: 'instant' as ScrollBehavior }); }
      else pending.current = null;
      return;
    }
    if (pending.current === null && Math.abs(t.scrollLeft - idx * t.clientWidth) > 2) {
      pending.current = idx;
      t.scrollTo({ left: idx * t.clientWidth, behavior: 'instant' as ScrollBehavior });
    }
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mudou a largura (rodar o telemóvel, redimensionar): mantém o mesmo anúncio enquadrado.
  // Registado uma só vez; só reage a mudanças REAIS de largura (o disparo inicial e as alturas
  // não contam), para não cortar o deslizar suave das setas e dos marcadores.
  const idxRef = useRef(idx);
  idxRef.current = pending.current ?? idx;
  useEffect(() => {
    const t = track.current;
    if (!t || typeof ResizeObserver === 'undefined') return;
    let w = t.clientWidth;
    // 'instant': o CSS tem scroll-behavior smooth, e uma animação aqui podia mudar de anúncio.
    const ro = new ResizeObserver(() => {
      if (t.clientWidth === w) return;
      w = t.clientWidth;
      const to = idxRef.current;
      if (Math.abs(t.scrollLeft - to * w) <= 2) return;
      pending.current = to; // salto nosso: não é anunciado como gesto da pessoa
      t.scrollTo({ left: to * w, behavior: 'instant' as ScrollBehavior });
    });
    ro.observe(t);
    return () => ro.disconnect();
  }, []);

  // Fora de vista: pára (poupa dados e bateria) — e continua de onde estava ao voltar.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Cartaz: avança sozinho ao fim de POSTER_MS (com barra de progresso). Vídeo: avança quando termina.
  useEffect(() => {
    if (!cur || cur.kind !== 'poster' || n < 2 || hold || !visible || still()) return;
    let raf = 0; let last = performance.now();
    const tick = (t: number) => {
      if (!document.hidden) spent.current += t - last;
      last = t;
      const p = Math.min(1, spent.current / POSTER_MS);
      setProg(p);
      if (p >= 1) { next(); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cur, n, hold, visible, next]);

  // «#/tutorial»: vai ao 1.º vídeo e mostra-o.
  useEffect(() => {
    const first = slides.findIndex((s) => s.kind === 'video');
    const focus = () => {
      if (Date.now() - tutorialAt > 5000 || first < 0) return;
      tutorialAt = 0;
      go(first);
      box.current?.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'center' });
    };
    focus();
    window.addEventListener('kv:tutorial', focus);
    return () => window.removeEventListener('kv:tutorial', focus);
  }, [slides, go]);

  if (!n || !cur) return null;
  // Próximo vídeo: pré-carrega enquanto o anúncio atual está no ecrã (sem esperas ao trocar).
  const after = slides[(idx + 1) % n];
  return (
    <section ref={box} id="kv-tutorial" className="kv-stage" aria-roledescription="carrossel" aria-label="Publicidade"
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(true); }} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(false); }}
      onFocus={(e) => { if ((e.target as HTMLElement).matches?.(':focus-visible')) setKbd(true); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKbd(false); }}>
      {n > 1 ? (
        <>
          <button type="button" className="kv-arrow l" onClick={() => go((pending.current ?? idx) - 1, true)} aria-label="Anúncio anterior"><I d={P.back} size={20} /></button>
          <button type="button" className="kv-arrow r" onClick={() => go((pending.current ?? idx) + 1, true)} aria-label="Anúncio seguinte"><I d={P.next} size={20} /></button>
        </>
      ) : null}
      <div ref={track} className="kv-stage-view" tabIndex={0} role="group" aria-label="Anúncios">
        {slides.map((s, k) => (
          <div key={s.key} className={`kv-stage-it${k === idx ? ' on' : ''}`} role="group" aria-roledescription="anúncio" aria-label={`${k + 1} de ${n}`}>
            {s.kind === 'poster' ? (
              <>
                {s.p.image ? <img className="kv-promo-blur" src={s.p.image} alt="" aria-hidden="true" loading="lazy" /> : null}
                <PosterCard p={s.p} tabIndex={k === idx ? 0 : -1} />
              </>
            ) : k === idx ? (
              <AdReel items={[s.v]} variant="banner" eyebrow="Publicidade · LPS Kwanza" embedded
                onEnded={n > 1 ? next : undefined} onProgress={setProg}
                onFailed={() => setBad((b) => ({ ...b, [s.v.id]: true }))} />
            ) : <div className="kv-stage-ph" aria-hidden="true" />}
          </div>
        ))}
      </div>
      {after?.kind === 'video' && after.key !== cur.key && prog > 0.5 && !saveData() ? <video className="kv-stage-pre" src={after.v.video} preload="auto" muted playsInline aria-hidden="true" tabIndex={-1} /> : null}
      {n > 1 ? (
        <div className="kv-stage-bars" role="group" aria-label="Escolher anúncio">
          {slides.map((s, k) => (
            <button key={s.key} type="button" aria-current={k === mark ? 'true' : undefined} className={s.kind === 'video' ? 'is-video' : undefined}
              aria-label={`Anúncio ${k + 1} de ${n}${s.kind === 'video' ? ' (vídeo)' : ''}`} onClick={() => go(k, true)}>
              <b style={{ transform: `scaleX(${k < mark ? 1 : k === mark && mark === idx ? prog : 0})` }} />
            </button>
          ))}
        </div>
      ) : null}
      <p className="kv-sr" role="status" aria-live="polite">{said}</p>
    </section>
  );
}

export function SecHead({ icon, title, sub, more }: { icon: string; title: string; sub?: string; more?: () => void }) {
  return <header className="kv-sec-h"><div><h2><I d={icon} size={17} />{title}</h2>{sub ? <small>{sub}</small> : null}</div>{more ? <button onClick={more}>Ver todos <I d={P.next} size={14} /></button> : null}</header>;
}

export function CatStrip({ items, onPick }: { items: Array<{ name: string; n: number; pic: React.ReactNode }>; onPick(name: string): void }) {
  return <div className="kv-cats">{items.map((c) => <button key={c.name} className="kv-cat" onClick={() => onPick(c.name)}><span className="kv-cat-ic">{c.pic}</span><b>{c.name}</b>{c.n ? <small>{c.n} {c.n === 1 ? 'produto' : 'produtos'}</small> : null}</button>)}</div>;
}

/** Logótipo ATUAL da empresa (o do painel dela); sem logótipo → foto de um produto da loja. */
export function ShopLogo({ logo, img }: { logo?: string; img: CatalogProduct }) {
  const [bad, setBad] = useState(false);
  return logo && !bad ? <img className="kv-shop-logo" src={logo} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} /> : <Pic p={img} />;
}
export function Shops({ items, onPick }: { items: Array<{ code: string; name: string; n: number; img: CatalogProduct; logo?: string }>; onPick(code: string): void }) {
  return <div className="kv-shops">{items.map((s) => <button key={s.code} className="kv-shop" onClick={() => onPick(s.code)}><span><ShopLogo key={s.logo} logo={s.logo} img={s.img} /></span><b>{s.name}</b><i>Empresa</i><small>{s.n} {s.n === 1 ? 'produto' : 'produtos'}</small><em>Ver loja</em></button>)}</div>;
}

export function HowItWorks({ buyer, onStart }: { buyer: boolean; onStart(): void }) {
  const steps: Array<[string, string, string]> = [[P.search, 'Procura', 'Produtos de várias empresas'], [P.share, 'Partilha', 'A tua ligação de associado'], [P.card, 'Recebe', 'Comissão de cada venda']];
  return (
    <section className="kv-how kw-reveal">
      <ol>{steps.map(([ic, t, d], k) => <li key={t}><span><I d={ic} size={22} /></span><b>{k + 1}. {t}</b><small>{d}</small></li>)}</ol>
      <button onClick={onStart}>{buyer ? 'Ser associado' : 'Ir para o mercado'} <I d={P.next} size={15} /></button>
    </section>
  );
}

/* ───────────── modo claro/escuro e botões flutuantes ───────────── */
export type Theme = 'light' | 'dark';
const THEME_KEY = 'ndx:kwanza_theme';
export function useTheme(): [Theme, (t: Theme) => void] {
  const [t, setT] = useState<Theme>(() => { try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } });
  const set = useCallback((x: Theme) => { setT(x); try { localStorage.setItem(THEME_KEY, x); } catch { /* sem armazenamento */ } }, []);
  return [t, set];
}
export function ThemeButton({ theme, onChange }: { theme: Theme; onChange(t: Theme): void }) {
  const dark = theme === 'dark';
  return (
    <button type="button" className="kk-strip-btn" onClick={() => onChange(dark ? 'light' : 'dark')} aria-label={dark ? 'Mudar para modo claro' : 'Mudar para modo escuro'}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {dark ? <path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" /> : <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />}
      </svg>
      <span className="kk-hide-xs">{dark ? 'Claro' : 'Escuro'}</span>
    </button>
  );
}

/** Partilhar a página e voltar ao topo. */
export function PageTools({ onCopied }: { onCopied(): void }) {
  const [down, setDown] = useState(false);
  useEffect(() => { const on = () => setDown(window.scrollY > 500); on(); window.addEventListener('scroll', on, { passive: true }); return () => window.removeEventListener('scroll', on); }, []);
  const share = async () => {
    try {
      if (navigator.share) { await navigator.share({ title: document.title, url: location.href }); return; }
      await navigator.clipboard.writeText(location.href); onCopied();
    } catch { /* cancelado */ }
  };
  return (
    <div className="kv-tools">
      {down ? <button onClick={() => window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' })} aria-label="Voltar ao topo"><I d={P.up} size={20} /></button> : null}
      <button onClick={() => void share()} aria-label="Partilhar esta página"><I d={P.share} size={19} /></button>
    </div>
  );
}

/* ───────────── logótipo ─────────────
   O K abre-se numa curva de rio (o Kwanza) e num caminho para cima; nome em duas cores e
   as três acções do marketplace por baixo. */
export function KwLogo() {
  return (
    <span className="kv-logo">
      <svg className="kv-logo-m" width="46" height="46" viewBox="0 0 48 48" aria-hidden="true">
        <rect width="48" height="48" rx="11" fill="#fff" />
        <path d="M12 9.5h6.4v29H12z" fill="#0b2a6f" />
        <path d="M19.4 24.6C24 23.4 28.6 18 29.6 9.5h7.1c-.8 9.6-5.6 16.2-12.1 18.6z" fill="#0b2a6f" />
        <path d="M22.2 27.2c5.2-.5 10 2.6 14.8 11.3h-7.6c-2.8-5.2-5.5-7.7-9.2-8.4z" fill="#f0a500" />
      </svg>
      <span className="kv-logo-t"><b><span>LPS</span>Kwanza</b>
        <svg className="kv-logo-a" viewBox="0 0 120 6" preserveAspectRatio="none" aria-hidden="true"><path d="M1 5C34 .6 86 .6 119 3.6" fill="none" stroke="#f0a500" strokeWidth="1.8" strokeLinecap="round" /></svg>
        <small>Compra<i /> Partilha<i /> Ganha</small>
      </span>
    </span>
  );
}

/** Senha com botão para mostrar. */
export function PassField({ value, onChange, autoComplete }: { value: string; onChange(v: string): void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return (
    <span className="kv-pass">
      <input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} />
      <button type="button" onClick={() => setShow((x) => !x)} aria-label={show ? 'Esconder senha' : 'Mostrar senha'} aria-pressed={show}><I d={P.eye} size={18} /></button>
    </span>
  );
}

/* ───────────── guardados (neste aparelho) ───────────── */
export const PHOTOS: HeroSlide[] = [
  { id: 'namibe-porto', image: '/kwanza-fotos/namibe-porto.webp', caption: 'Porto comercial de Moçâmedes · Paulo César Santos, CC0', href: 'https://commons.wikimedia.org/wiki/File:Commercial_port_of_Namibe,_2009.JPG' },
  { id: 'namibe-marginal', image: '/kwanza-fotos/namibe-marginal.webp', caption: 'Marginal de Moçâmedes · Paulo César Santos, CC0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_of_Namibe.JPG' },
  { id: 'namibe-baia', image: '/kwanza-fotos/namibe-baia.webp', caption: 'Baía de Moçâmedes · David Stanley, CC BY 2.0', href: 'https://commons.wikimedia.org/wiki/File:Namibe_Waterfront_(19432713306).jpg' },
  { id: 'namibe-cinema', image: '/kwanza-fotos/namibe-cinema.webp', caption: 'Cine Moçâmedes · Anatoly Tkachuk, CC BY-SA 4.0', href: 'https://commons.wikimedia.org/wiki/File:Cinema_in_Namibe,_Angola.jpg' },
  { id: 'baia', image: '/kwanza-fotos/baia-luanda.webp', caption: 'Baía de Luanda · Fabio Vanin, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_Avenida_4_de_Fevreiro_Luanda_March_2013_05_(cropped).JPG' },
  { id: 'ponte', image: '/kwanza-fotos/ponte-kwanza.webp', caption: 'Rio Kwanza · Patyfessora, CC BY-SA 4.0', href: 'https://commons.wikimedia.org/wiki/File:Bridge_over_Kwanza_River.jpg' },
  { id: 'marginal', image: '/kwanza-fotos/marginal-luanda.webp', caption: 'Marginal de Luanda · Fabio Vanin, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_Avenida_4_de_Fevreiro_Luanda_March_2013_01.JPG' },
  { id: 'belas-shopping', image: '/kwanza-fotos/belas-shopping.webp', caption: 'Belas Shopping, Luanda · L.Willms, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Luanda-Sul_Talatona_Belas-Shopping_19.JPG' },
  { id: 'palmeiras-luanda', image: '/kwanza-fotos/palmeiras-luanda.webp', caption: 'Marginal de Luanda · Fabio Vanin, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_Avenida_4_de_Fevreiro_Luanda_March_2013_(cropped).JPG' },
  { id: 'banco-nacional', image: '/kwanza-fotos/banco-nacional.webp', caption: 'Baixa de Luanda · Fabio Vanin, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_Avenida_4_de_Fevreiro_Luanda_March_2013_14.JPG' },
  { id: 'torres-luanda', image: '/kwanza-fotos/torres-luanda.webp', caption: 'Luanda · Fabio Vanin, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:Marginal_Avenida_4_de_Fevreiro_Luanda_March_2013_03_(cropped).JPG' },
  { id: 'lubango', image: '/kwanza-fotos/lubango.webp', caption: 'Lubango · Erik Kristensen, CC BY 2.0', href: 'https://commons.wikimedia.org/wiki/File:Lubango_sight.jpg' },
  { id: 'frescos', image: '/kwanza-fotos/frescos.webp', caption: 'Frescos · Bdx, CC0', href: 'https://commons.wikimedia.org/wiki/File:Rimi_supermarket_at_Kaunas_Mega_mall,_2025,_produce_section.jpg' },
  { id: 'calcado', image: '/kwanza-fotos/calcado.webp', caption: 'Calçado · Tomascastelazo, CC BY-SA 4.0', href: 'https://commons.wikimedia.org/wiki/File:Shoes_in_a_spanish_shoe_store.jpg' },
  { id: 'galeria', image: '/kwanza-fotos/galeria.webp', caption: 'Galeria comercial · Andre Carrotflower, CC BY-SA 3.0', href: 'https://commons.wikimedia.org/wiki/File:MarketArcadeInterior.JPG' },
];
const SAVED_KEY = 'ndx:kwanza_saved';
const readSaved = (): string[] => { try { const v: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : []; } catch { return []; } };
/** Com sessão, os guardados ficam também na conta (Favoritos): ao entrar junta os do aparelho com os da conta. */
let pushTimer: number | undefined;
function pushSaved(codes: string[]) {
  const s = session.get(); if (!s) return;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => { void kw.saveFavorites(s.token, codes).catch(() => undefined); }, 600);
}
export async function syncSaved(token: string): Promise<void> {
  try {
    const remote = await kw.favorites(token);
    const local = readSaved();
    const all = [...new Set([...local, ...remote])].slice(0, 200);
    localStorage.setItem(SAVED_KEY, JSON.stringify(all));
    window.dispatchEvent(new Event('kwanza:saved'));
    if (all.length !== remote.length || all.some((x) => !remote.includes(x))) await kw.saveFavorites(token, all);
  } catch { /* fica só no aparelho */ }
}
/** Categorias de interesse do associado (para a prateleira «Para si»), guardadas também no aparelho. */
const LIKES_KEY = 'ndx:kwanza_interests';
export const readLikes = (): string[] => { try { const v: unknown = JSON.parse(localStorage.getItem(LIKES_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 60) : []; } catch { return []; } };
export const writeLikes = (v: string[]) => { try { localStorage.setItem(LIKES_KEY, JSON.stringify(v)); } catch { /* */ } window.dispatchEvent(new Event('kwanza:likes')); };
export function useLikes(): string[] {
  const [v, setV] = useState<string[]>(readLikes);
  useEffect(() => { const on = () => setV(readLikes()); window.addEventListener('kwanza:likes', on); return () => window.removeEventListener('kwanza:likes', on); }, []);
  return v;
}
export function useSaved(): [string[], (code: string) => void] {
  const [v, setV] = useState<string[]>(readSaved);
  useEffect(() => { const on = () => setV(readSaved()); window.addEventListener('kwanza:saved', on); window.addEventListener('storage', on); return () => { window.removeEventListener('kwanza:saved', on); window.removeEventListener('storage', on); }; }, []);
  const toggle = useCallback((code: string) => {
    const now = readSaved();
    const next = now.includes(code) ? now.filter((x) => x !== code) : [code, ...now].slice(0, 200);
    if (!now.includes(code)) { const [c, pc] = code.split('::'); if (c && pc) track('SAVE', { companyCode: c, productCode: pc, category: null }); }
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(next)); } catch { /* sem armazenamento */ }
    pushSaved(next);
    window.dispatchEvent(new Event('kwanza:saved'));
  }, []);
  return [v, toggle];
}
export function SaveButton({ code, name }: { code: string; name: string }) {
  const [saved, toggle] = useSaved();
  const on = saved.includes(code);
  return <button type="button" className={`kv-save${on ? ' on' : ''}`} onClick={() => toggle(code)} aria-pressed={on} aria-label={`${on ? 'Retirar dos guardados' : 'Guardar'}: ${name}`}><I d={P.heart} size={18} /></button>;
}

/** Lugar dos produtos enquanto a lista não chega. */
export function Skeleton({ n = 6 }: { n?: number }) {
  return <div className="kk-grid kv-skel" role="status" aria-label="A carregar">{Array.from({ length: n }, (_, i) => <div key={i}><i /><b /><b /></div>)}</div>;
}

/* ───────────── vídeo tutorial (publicidade VIDEO, guardado no R2) ───────────── */
let tutorialAt = 0;
/** `#/tutorial` (ligação partilhada pela IA ou pelo suporte) → a página inicial vai ao vídeo (válido 5 s; também se já lá estiver). */
export const askTutorialFocus = () => { tutorialAt = Date.now(); window.dispatchEvent(new Event('kv:tutorial')); };

/** Publicidade e tutoriais em vídeo: carrossel automático, a toda a largura. */
export function VideoAds({ items }: { items: ReelItem[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const go = () => {
      if (Date.now() - tutorialAt > 5000) return;
      tutorialAt = 0;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      box.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    };
    go();
    window.addEventListener('kv:tutorial', go);
    return () => window.removeEventListener('kv:tutorial', go);
  }, []);
  return <div ref={box} id="kv-tutorial" className="kv-reel"><AdReel items={items} variant="banner" eyebrow="Publicidade · LPS Kwanza" /></div>;
}

export function VideoTutorial({ src, poster, title, subtitle, cta, onCta }: { src: string; poster: string | null; title: string; subtitle: string; cta: string; onCta(): void }) {
  const box = useRef<HTMLElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  // Entrada suave própria: a secção chega depois da publicidade (assíncrona), quando o observador
  // geral do .kw-reveal já correu — sem isto ficava invisível (opacidade 0).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { el.classList.add('in'); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { el.classList.add('in'); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const go = () => {
      if (Date.now() - tutorialAt > 5000) return;
      box.current?.classList.add('in');
      tutorialAt = 0;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      box.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    };
    go();
    window.addEventListener('kv:tutorial', go);
    return () => window.removeEventListener('kv:tutorial', go);
  }, []);
  const play = () => { const v = vid.current; if (!v) return; setStarted(true); void v.play().catch(() => undefined); };
  const steps: Array<[string, string]> = [['NIF ou BI', 'confirmado nas Finanças'], ['Documento', 'fotografia ou PDF'], ['Pronto', 'conta criada em minutos']];
  return (
    <section ref={box} id="kv-tutorial" className="kv-vt kw-reveal" aria-labelledby="kv-vt-t">
      <div className="kv-vt-copy">
        <span className="kv-vt-eye"><i aria-hidden="true" />Tutorial em vídeo</span>
        <h2 id="kv-vt-t">{title}</h2>
        {subtitle ? <p>{subtitle}</p> : null}
        <ol className="kv-vt-steps">{steps.map(([t, d], k) => <li key={t}><b>{k + 1}</b><span><strong>{t}</strong><small>{d}</small></span></li>)}</ol>
        <div className="kv-vt-act">
          <button type="button" className="kv-vt-cta" onClick={onCta}>{cta}<I d={P.next} size={15} /></button>
          {!playing ? <button type="button" className="kv-vt-ghost" onClick={play}>Ver o vídeo</button> : null}
        </div>
      </div>
      <div className="kv-vt-stage">
        <div className="kv-vt-phone">
          <video ref={vid} src={src} poster={poster ?? undefined} preload={poster ? 'none' : 'metadata'} playsInline controls={started}
            onPlay={() => { setPlaying(true); setStarted(true); }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
            aria-label={`Vídeo: ${title}`} />
          {!started ? (
            <button type="button" className="kv-vt-play" onClick={play} aria-label="Reproduzir o vídeo tutorial">
              <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" /></svg>
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
