import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './adreel.css';

/**
 * CARROSSEL DE PUBLICIDADE EM VÍDEO (loja dos associados e ecrã do cliente da caixa).
 *
 *  • Começa sozinho (sem botão de play), sem som, e passa de vídeo em vídeo com
 *    transição suave; barras de progresso no topo, como as «stories».
 *  • Qualidade original: o ficheiro é o que foi carregado (vai tal e qual para o
 *    Cloudflare R2, sem recompressão) e o <video> mostra-o à resolução nativa.
 *  • Faixa da loja (banner): painel de texto à esquerda e vídeo à direita — o texto
 *    NUNCA tapa o vídeo; o vídeo aparece sempre inteiro (sem cortes), com contador,
 *    segmentos de progresso clicáveis e controlos discretos.
 *  • Ecrã do cliente (screen): ocupa o ecrã todo: quando o formato do vídeo é parecido com o do ecrã, enche
 *    (cover); quando é muito diferente (ex.: vídeo vertical de telemóvel num ecrã
 *    largo), o vídeo aparece inteiro e o resto do ecrã é preenchido com uma versão
 *    desfocada do próprio vídeo — nada fica cortado nem com barras pretas.
 *  • Duas camadas A/B: o próximo vídeo já está a carregar enquanto o atual passa.
 */
export interface ReelItem {
  id: string;
  video: string;
  poster?: string | null;
  title?: string;
  subtitle?: string;
  cta?: string;
  onCta?(): void;
}

type Variant = 'banner' | 'screen';

const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

export function AdReel({ items, variant = 'banner', eyebrow = 'Publicidade', id, labelledBy, onEnded, onProgress, embedded, onFailed }: {
  items: ReelItem[];
  variant?: Variant;
  eyebrow?: string;
  id?: string;
  labelledBy?: string;
  /** Dentro de outro carrossel: no fim do (único) vídeo avisa em vez de repetir. */
  onEnded?(): void;
  /** Progresso do vídeo atual (0–1), ~10×/s — para a barra do carrossel exterior. */
  onProgress?(p: number): void;
  /** Ocupa a caixa do carrossel exterior (sem cantos nem sombra próprios). */
  embedded?: boolean;
  /** Dentro de outro carrossel: o (único) vídeo não carregou — o exterior salta-o. */
  onFailed?(): void;
}) {
  const list = useMemo(() => items.filter((i) => !!i.video), [items]);
  const box = useRef<HTMLElement | null>(null);
  const media = useRef<HTMLDivElement | null>(null);
  const vids = [useRef<HTMLVideoElement | null>(null), useRef<HTMLVideoElement | null>(null)];
  const amb = useRef<HTMLCanvasElement | null>(null);
  const [layer, setLayer] = useState(0); // camada visível (0 | 1)
  const [idx, setIdx] = useState(0); // vídeo atual
  const [progress, setProgress] = useState(0);
  const [fit, setFit] = useState<'cover' | 'contain'>('cover');
  const [muted, setMuted] = useState(true);
  const [visible, setVisible] = useState(variant === 'screen');
  const [paused, setPaused] = useState(variant === 'banner' && reducedMotion());
  const [failed, setFailed] = useState<Record<string, true>>({});
  const failedRef = useRef<Record<string, true>>({});
  const retryRef = useRef<number | null>(null);
  useEffect(() => () => { if (retryRef.current) window.clearTimeout(retryRef.current); }, []);
  const n = list.length;
  const cur = list[idx % Math.max(1, n)];
  const nextIdx = n > 1 ? (idx + 1) % n : idx;

  const active = () => vids[layer].current;
  const standby = () => vids[1 - layer].current;

  // Encher ou mostrar inteiro (com fundo desfocado), conforme o formato do vídeo e da caixa.
  const decideFit = useCallback(() => {
    const v = active();
    const b = media.current ?? box.current;
    if (!v || !b || !v.videoWidth) return;
    const rv = v.videoWidth / v.videoHeight;
    const rb = b.clientWidth / Math.max(1, b.clientHeight);
    setFit(Math.abs(Math.log(rv / rb)) < 0.3 ? 'cover' : 'contain');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer]);

  // Visível no ecrã? (a faixa da loja pausa fora de vista; o ecrã do cliente está sempre visível)
  useEffect(() => {
    if (variant === 'screen') return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, [variant]);

  // Separador escondido → pausa (poupa dados e bateria).
  const [hidden, setHidden] = useState(typeof document !== 'undefined' && document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  const shouldPlay = n > 0 && visible && !hidden && !paused;

  // Primeiro vídeo na camada 0.
  useEffect(() => {
    const v = vids[0].current;
    if (!v || !list[0]) return;
    if (v.dataset.src !== list[0].video) { v.dataset.src = list[0].video; v.src = list[0].video; v.load(); }
    setIdx(0); setLayer(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.map((i) => i.video).join('|')]);

  // Toca / pausa a camada ativa.
  // Telemóveis e navegadores antigos só deixam tocar sozinho um vídeo SEM SOM e «inline» — e exigem
  // os ATRIBUTOS no HTML (o React só muda a propriedade `muted`). Se mesmo assim o navegador bloquear
  // (poupança de bateria/dados), o vídeo arranca no 1.º toque/tecla em qualquer sítio — sem botão.
  const shouldPlayRef = useRef(shouldPlay);
  shouldPlayRef.current = shouldPlay;
  const layerRef = useRef(layer);
  layerRef.current = layer;
  // Um só «à espera do 1.º gesto» de cada vez; toca a camada ATIVA nesse momento (nunca uma antiga).
  const gestureRef = useRef<(() => void) | null>(null);
  const EVTS = ['pointerdown', 'touchstart', 'keydown'] as const;
  const dropGesture = useCallback(() => {
    const g = gestureRef.current;
    if (g) EVTS.forEach((e) => document.removeEventListener(e, g, true));
    gestureRef.current = null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => dropGesture, [dropGesture]);
  const tryPlay = useCallback((v: HTMLVideoElement | null) => {
    if (!v || !shouldPlayRef.current) return;
    v.muted = muted;
    const blocked = (e: unknown) => (e as { name?: string } | null)?.name === 'NotAllowedError';
    const p = v.play();
    if (!p || typeof p.catch !== 'function') return;
    p.then(dropGesture, (e) => {
      if (!blocked(e)) return; // AbortError (vídeo trocado/pausado a meio): não mexe no som
      // Bloqueado com som → tenta sem som; bloqueado mesmo sem som → espera pelo 1.º gesto.
      v.muted = true; setMuted(true);
      const again = v.play();
      if (!again || typeof again.catch !== 'function') return;
      again.then(dropGesture, (e2) => {
        if (!blocked(e2) || gestureRef.current) return;
        const go = () => { dropGesture(); const cur = vids[layerRef.current].current; if (cur && shouldPlayRef.current) { cur.muted = true; void cur.play().catch(() => undefined); } };
        gestureRef.current = go;
        EVTS.forEach((ev) => document.addEventListener(ev, go, { capture: true, passive: true }));
      });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted]);
  useEffect(() => {
    const v = active();
    if (!v) return;
    if (shouldPlay) tryPlay(v);
    else v.pause();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPlay, layer, idx, muted]);
  const inlineMuted = useCallback((el: HTMLVideoElement | null) => {
    if (!el) return;
    el.setAttribute('muted', ''); el.setAttribute('playsinline', ''); el.setAttribute('webkit-playsinline', '');
    el.defaultMuted = true;
  }, []);

  // Prepara o próximo vídeo na camada escondida.
  useEffect(() => {
    const s = standby();
    const next = list[nextIdx];
    if (!s || !next || n < 2) return;
    if (s.dataset.src !== next.video) { s.dataset.src = next.video; s.src = next.video; s.preload = 'auto'; s.load(); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextIdx, layer, n]);

  const advance = useCallback((target?: number) => {
    if (n < 2) {
      if (onEnded && typeof target !== 'number') { onEnded(); return; }
      const v = active(); if (v) { v.currentTime = 0; void v.play().catch(() => undefined); } return;
    }
    if (typeof target === 'number' && target === idx) return;
    // Salta os que falharam (ficheiro em falta / formato não suportado).
    const bad = failedRef.current;
    let k = typeof target === 'number' ? ((target % n) + n) % n : (idx + 1) % n, guard = 0;
    while (bad[list[k].id] && guard++ < n) k = (k + 1) % n;
    if (bad[list[k].id]) {
      // Todos falharam (sem rede, R2 em baixo…): não insiste em ciclo — tenta de novo daqui a 30 s.
      if (!retryRef.current) retryRef.current = window.setTimeout(() => { retryRef.current = null; failedRef.current = {}; setFailed({}); const v = active(); if (v) { v.load(); } }, 30_000);
      return;
    }
    const s = standby();
    if (s && s.dataset.src !== list[k].video) { s.dataset.src = list[k].video; s.src = list[k].video; s.load(); }
    let done = false;
    const swap = () => {
      if (done) return; done = true;
      active()?.pause();
      setProgress(0);
      setIdx(k);
      setLayer((l) => 1 - l);
    };
    // O vídeo atual fica no ecrã até o seguinte ter imagem (nunca um ecrã vazio a meio).
    if (!s || s.readyState >= 2) swap();
    else { s.addEventListener('loadeddata', swap, { once: true }); window.setTimeout(swap, 5000); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, n, failed, list, layer, onEnded]);

  // Barra de progresso + fundo desfocado (amostra pequena do frame, ~6 por segundo).
  useEffect(() => {
    if (!shouldPlay) return;
    let raf = 0, lastAmb = 0, lastBar = 0;
    const ctx = amb.current?.getContext('2d', { alpha: false });
    // O desfoque/escurecer é feito aqui, numa imagem minúscula (32×18) — nunca com filtro CSS em ecrã inteiro.
    if (ctx) ctx.filter = 'blur(1.5px) saturate(1.3) brightness(.6)';
    const tick = (t: number) => {
      const v = active();
      // Pouco trabalho por segundo: o vídeo tem de ter o processador só para ele (senão perde quadros e «trava»).
      if (v && v.duration && t - lastBar > 250) { lastBar = t; const pr = Math.min(1, v.currentTime / v.duration); setProgress(pr); onProgress?.(pr); }
      if (ctx && v && v.readyState >= 2 && t - lastAmb > 1000) { lastAmb = t; try { ctx.drawImage(v, 0, 0, 32, 18); } catch { /* frame indisponível */ } }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPlay, layer]);

  useEffect(() => {
    const on = () => decideFit();
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [decideFit]);

  if (!n) return null;

  const onErr = (k: number) => () => {
    const it = list[k === layer ? idx : nextIdx];
    if (!it) return;
    failedRef.current = { ...failedRef.current, [it.id]: true };
    setFailed(failedRef.current);
    if (n < 2 && onFailed && k === layer) { onFailed(); return; }
    if (k === layer) advance();
  };

  const videos = (
    <>
      <canvas ref={amb} className="adr-amb" width={32} height={18} aria-hidden="true" />
      {[0, 1].map((k) => (
        <video key={k} ref={(el) => { vids[k].current = el; inlineMuted(el); }} className={`adr-v${k === layer ? ' on' : ''}`}
          width={1280} height={720} muted={muted || k !== layer} playsInline disablePictureInPicture
          preload={k === layer ? 'auto' : 'metadata'}
          onLoadedMetadata={k === layer ? decideFit : undefined}
          onPlaying={k === layer ? decideFit : undefined}
          autoPlay={k === layer && shouldPlay}
          onLoadedData={k === layer ? (e) => { if (e.currentTarget.paused) tryPlay(e.currentTarget); } : undefined}
          onCanPlay={k === layer ? (e) => { if (e.currentTarget.paused) tryPlay(e.currentTarget); } : undefined}
          onEnded={k === layer ? () => advance() : undefined}
          onError={onErr(k)}
          aria-hidden={k !== layer} tabIndex={-1} />
      ))}
    </>
  );
  const live = <span className="adr-live" aria-live="polite">{cur?.title ? `A mostrar: ${cur.title}` : ''}</span>;
  const pad = (x: number) => String(x).padStart(2, '0');

  if (variant === 'banner') {
    return (
      <section ref={box} id={id} className={`adr adr-banner${embedded ? ' adr-embedded' : ''}${paused ? ' is-paused' : ''}`}
        aria-roledescription="carrossel" aria-label={labelledBy ? undefined : eyebrow} aria-labelledby={labelledBy}>
        <div className="adr-panel">
          <div className="adr-top">
            <span className="adr-eye">{eyebrow}</span>
            {n > 1 ? <span className="adr-count" aria-hidden="true"><b>{pad((idx % n) + 1)}</b> / {pad(n)}</span> : null}
          </div>
          <div className="adr-body" key={cur?.id}>
            {cur?.title ? <h2>{cur.title}</h2> : null}
            {cur?.subtitle ? <p>{cur.subtitle}</p> : null}
            {cur?.cta && cur.onCta ? <button type="button" className="adr-cta" onClick={cur.onCta}>{cur.cta}<ArrowIc /></button> : null}
          </div>
          <div className="adr-foot">
            {n > 1 ? (
              <div className="adr-segs" role="tablist" aria-label="Vídeos">
                {list.map((it, k) => (
                  <button key={it.id} type="button" role="tab" aria-selected={k === idx} aria-label={`Vídeo ${k + 1}${it.title ? `: ${it.title}` : ''}`}
                    className="adr-seg" onClick={() => advance(k)}>
                    <b style={{ transform: `scaleX(${k < idx ? 1 : k === idx ? progress : 0})` }} />
                  </button>
                ))}
              </div>
            ) : <span />}
            <div className="adr-tools">
              <button type="button" className="adr-tool" onClick={() => setMuted((m) => !m)} aria-pressed={!muted} aria-label={muted ? 'Ligar o som' : 'Tirar o som'}>
                {muted ? <SoundOff /> : <SoundOn />}
              </button>
              <button type="button" className="adr-tool" onClick={() => setPaused((p) => !p)} aria-pressed={paused} aria-label={paused ? 'Continuar' : 'Pausar'}>
                {paused ? <PlayIc /> : <PauseIc />}
              </button>
              {n > 1 ? <button type="button" className="adr-tool" onClick={() => advance()} aria-label="Vídeo seguinte"><NextIc /></button> : null}
            </div>
          </div>
        </div>
        <div ref={media} className={`adr-media fit-${fit}`}>{videos}</div>
        {live}
      </section>
    );
  }

  return (
    <section ref={box} id={id} className={`adr adr-screen fit-${fit}`}
      aria-roledescription="carrossel" aria-label={labelledBy ? undefined : eyebrow} aria-labelledby={labelledBy}>
      {videos}
      <div className="adr-shade" aria-hidden="true" />
      {n > 1 ? (
        <div className="adr-bars" aria-hidden="true">
          {list.map((it, k) => <i key={it.id}><b style={{ transform: `scaleX(${k < idx ? 1 : k === idx ? progress : 0})` }} /></i>)}
        </div>
      ) : null}
      {cur?.title ? <div className="adr-lower"><b>{cur.title}</b>{cur.subtitle ? <span>{cur.subtitle}</span> : null}</div> : null}
      {live}
    </section>
  );
}

const Svg = ({ children }: { children: React.ReactNode }) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const SoundOff = () => <Svg><path d="M11 5 6 9H3v6h3l5 4z" /><path d="m22 9-6 6M16 9l6 6" /></Svg>;
const SoundOn = () => <Svg><path d="M11 5 6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></Svg>;
const PauseIc = () => <Svg><path d="M8 5v14M16 5v14" /></Svg>;
const PlayIc = () => <Svg><path d="M7 5v14l12-7z" fill="currentColor" /></Svg>;
const NextIc = () => <Svg><path d="M5 5v14l10-7zM19 5v14" /></Svg>;
const ArrowIc = () => <Svg><path d="M5 12h14M13 6l6 6-6 6" /></Svg>;
