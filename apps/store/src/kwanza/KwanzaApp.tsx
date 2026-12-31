import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ResendCode } from '../components/ResendCode';
import '../members/members.css';
import './kikolo.css';
import { ApiError } from '../api/client';
import { API_URL, PUBLIC_ORIGIN } from '../config';
import type { CatalogProduct } from '../api/types';
import { formatDateTime } from '../format';
import { readFileProgress } from '../transfer';
import { BRAND, I, KLoader, Mark, P, Pic, kz, listResume, useInfinite, useReveal } from '../members/parts';
import { Search, type SearchState } from '../members/Search';
import { distanceOf, otherOffers, rankFeed, setNearMe, track, useNearMe, useRankCtx } from './ranking';
import { ShareDialog, type ShareItem } from './Share';
import { Messages, NotesBell } from './Inbox';
import { PostEditor } from './PostEditor';
import { AffModal, ShareBar } from './Affiliate';
import { VerifyProgress, type VerifyState } from './VerifyProgress';
import { Claims, ProductSocial } from './Trust';
import { HelpBot } from './Help';
import { CodeBox, TwoFaCard, askLen, codeAsk, leftText, useNow, type CodeAsk } from './Security';
import { CartDrawer, Checkout, ORDER_LABEL, Orders, cart, useCart } from './Shop';
import { turn } from './rodizio';
import { askTutorialFocus, AdStage, CatStrip, HeroSearch, HowItWorks, KwLogo, LensButton, type LensResult, PHOTOS, PassField, SaveButton, Skeleton, useSaved, PageTools, PosterCard, SecHead, ShopLogo, Shops, ThemeButton, useTheme, type HeroSlide, type Poster, syncSaved, writeLikes, readLikes, useLikes } from './Vitrine';
import { banners as loadBanners, platformAds as loadPlatformAds, KW_PLATFORM_CODE, KW_PROVINCES, kw, type PlatformAd, session, shareLink, shopLink, withPct, type Affiliation, type Associate, type Dashboard, type KBanner, type Listing, type PayoutAccount } from './api';
import { KW_TERMS_VERSION, TermsCheck, TermsDialog, useTerms } from './Terms';
import { useAuthFit } from '../authFit';
import { GoogleKw, googleOn } from './GoogleKw';
import { ChatHeads } from './ChatHeads';
import { DownloadIcon, InstallButton, InstallHost } from '../install/WebAppInstall';
import { enablePush } from '../pushClient';
import './acabamento.css'; // a seguir a todas as outras folhas

/* LPS Kwanza — marketplace de associados com a estrutura do Kikolo Online (cabeçalho por cima
   do anúncio, carrosséis, faixa de ofertas, categorias, descobertas do dia, página de produto com
   barra de compra fixa, carrinho em gaveta, área do associado com menu lateral). Marca, cores,
   imagens e textos são do LPS Kwanza. */

/** Produto do marketplace no formato dos cartões (código = empresa::produto). */
type MP = CatalogProduct & { listing: Listing };
const toMP = (l: Listing): MP => ({
  code: `${l.companyCode}::${l.productCode}${l.associate ? `::${l.associate.code}` : ''}`, name: l.name, description: l.description, ivaCode: '' as never, netPrice: l.grossPrice, grossPrice: l.grossPrice,
  inStock: l.inStock, imageUrl: l.imageUrl, gallery: l.gallery, category: l.category, listPrice: l.listPrice ?? undefined,
  promo: l.listPrice && l.listPrice > l.grossPrice ? { name: 'Promoção', percent: Math.round((1 - l.grossPrice / l.listPrice) * 100), endsAt: null } : undefined,
  sold: l.sold, views: l.views, listing: l,
});
/** Comissão: sempre sobre o preço da EMPRESA (o acréscimo do associado é dele por inteiro, à parte) — igual ao servidor. */
const com = (l: Listing, pct?: number) => Math.round((l.basePrice ?? l.grossPrice) * (pct ?? l.commissionPct)) / 100;
/** Produtos diferentes: o mesmo produto publicado por dois associados conta uma vez. */
const oneEach = (ps: MP[]) => [...new Map(ps.map((p) => [`${p.listing.companyCode}::${p.listing.productCode}`, p] as const)).values()];
const distinct = (ps: MP[]) => oneEach(ps).length;
const off = (l: Listing) => (l.listPrice && l.listPrice > l.grossPrice ? Math.round((1 - l.grossPrice / l.listPrice) * 100) : 0);

type Route =
  | { n: 'home' } | { n: 'search'; s: SearchState } | { n: 'shop'; c: string } | { n: 'shared'; id: string } | { n: 'product'; c: string; p: string; a?: string; q?: number }
  | { n: 'login' } | { n: 'register' } | { n: 'recover' } | { n: 'claims' } | { n: 'cart' } | { n: 'orders' } | { n: 'saved' }
  | { n: 'panel' } | { n: 'sales' } | { n: 'market'; t?: 'mine' } | { n: 'affs' } | { n: 'withdraw' } | { n: 'accounts' } | { n: 'profile' } | { n: 'prefs' } | { n: 'msgs'; c?: string };
const parse = (h: string): Route => {
  const [path, qs] = h.replace(/^#\/?/, '').split('?'); const s = path.split('/').filter(Boolean).map(decodeURIComponent); const q = new URLSearchParams(qs ?? '');
  switch (s[0]) {
    case 'busca': return { n: 'search', s: { q: q.get('q') ?? '', cat: q.get('cat') ?? undefined, promo: q.get('promo') === '1', any: q.get('kw')?.split(',').filter(Boolean) } };
    case 'p': return s[1] && s[2] ? { n: 'product', c: s[1], p: s[2], a: s[3] || undefined, q: Math.min(99, Math.max(0, Number(q.get('q')) || 0)) || undefined } : { n: 'home' };
    case 'loja': return s[1] ? { n: 'shop', c: s[1] } : { n: 'home' };
    case 's': return s[1] && /^[A-Za-z0-9_-]{6,16}$/.test(s[1]) ? { n: 'shared', id: s[1] } : { n: 'home' };
    case 'reclamacoes': return { n: 'claims' };
    case 'carrinho': return { n: 'cart' }; case 'compras': return { n: 'orders' };
    case 'guardados': return { n: 'saved' };
    case 'entrar': return { n: 'login' }; case 'registar': return { n: 'register' }; case 'recuperar': return { n: 'recover' };
    case 'painel': return { n: 'panel' }; case 'vendas': return { n: 'sales' }; case 'mercado': return s[1] === 'meus' ? { n: 'market', t: 'mine' } : { n: 'market' }; case 'afiliacoes': return { n: 'affs' };
    case 'saques': return { n: 'withdraw' }; case 'contas': return { n: 'accounts' }; case 'perfil': return { n: 'profile' }; case 'preferencias': return { n: 'prefs' };
    case 'mensagens': return { n: 'msgs', c: s[1] || undefined };
    case 'tutorial': askTutorialFocus(); return { n: 'home' };
    default: return { n: 'home' };
  }
};
const hashOf = (r: Route): string => {
  switch (r.n) {
    case 'search': { const q = new URLSearchParams(); if (r.s.q) q.set('q', r.s.q); if (r.s.cat) q.set('cat', r.s.cat); if (r.s.promo) q.set('promo', '1'); if (r.s.any?.length) q.set('kw', r.s.any.join(',')); const x = q.toString(); return `#/busca${x ? `?${x}` : ''}`; }
    case 'product': return `#/p/${encodeURIComponent(r.c)}/${encodeURIComponent(r.p)}${r.a ? `/${encodeURIComponent(r.a)}` : ''}`;
    case 'shop': return `#/loja/${encodeURIComponent(r.c)}`;
    case 'shared': return `#/s/${encodeURIComponent(r.id)}`;
    case 'claims': return '#/reclamacoes';
    case 'cart': return '#/carrinho'; case 'orders': return '#/compras';
    case 'saved': return '#/guardados';
    case 'login': return '#/entrar'; case 'register': return '#/registar'; case 'recover': return '#/recuperar';
    case 'panel': return '#/painel'; case 'sales': return '#/vendas'; case 'market': return r.t === 'mine' ? '#/mercado/meus' : '#/mercado'; case 'affs': return '#/afiliacoes'; case 'withdraw': return '#/saques'; case 'accounts': return '#/contas'; case 'profile': return '#/perfil'; case 'prefs': return '#/preferencias';
    case 'msgs': return r.c ? `#/mensagens/${encodeURIComponent(r.c)}` : '#/mensagens';
    default: return '#/';
  }
};
/** Última lista pública, para a montra abrir já; é sempre trocada pela do servidor. */
const LIST_KEY = 'ndx:kwanza_list';
const cachedList = (): Listing[] | null => { try { const v = JSON.parse(localStorage.getItem(LIST_KEY) ?? 'null') as { at: number; l: Listing[] } | null; return v && Array.isArray(v.l) && v.l.length && Date.now() - v.at < 86_400_000 ? v.l : null; } catch { return null; } };
const keepList = (l: Listing[]) => { try { const j = JSON.stringify({ at: Date.now(), l }); if (j.length < 1_500_000) localStorage.setItem(LIST_KEY, j); else localStorage.removeItem(LIST_KEY); } catch { /* sem espaço */ } };
const PRIVATE = new Set(['panel', 'sales', 'market', 'affs', 'withdraw', 'accounts', 'profile', 'prefs', 'msgs']);
// Fora do componente: a mesma referência em cada render (o índice de pesquisa não é refeito).
const POP = (x: CatalogProduct) => (x as MP).listing?.views ?? 0;
const BY_SHOP = { label: 'Loja', of: (x: CatalogProduct) => (x as MP).listing?.companyName ?? '' };
const adSrc = (u: string) => (/^https:\/\//.test(u) ? u : `${API_URL}${u}`);
/** Rato/trackpad: só aí a 2.ª fotografia do cartão (ao passar por cima) vale o download; em ecrãs táteis e navegadores antigos não se pede. */
const CAN_HOVER = typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const bannerSrc = (b: KBanner) => (b.image ? `${API_URL}${b.image}` : null);

/** Posição no ecrã dos cartões de um produto. */
const cardTops = (code: string): number[] => Array.from(document.querySelectorAll<HTMLElement>('.kk-card[data-code]')).filter((e) => e.dataset.code === code).map((e) => e.getBoundingClientRect().top);

export function KwanzaApp() {
  const [route, setRoute] = useState<Route>(() => parse(location.hash));
  const [sess, setSess] = useState(() => session.get());
  const [list, setListRaw] = useState<Listing[] | null>(() => (session.get() ? null : cachedList()));
  const lastJson = useRef('');
  // Dados iguais não voltam a desenhar a página.
  const setList = useCallback((l: Listing[]) => { const j = JSON.stringify(l); if (j === lastJson.current) return; lastJson.current = j; setListRaw(l); if (!session.get()) keepList(l); }, []);
  const [ads, setAds] = useState<KBanner[]>([]);
  const [own, setOwn] = useState<PlatformAd[]>([]);
  const [q, setQ] = useState('');
  const [toast, setToast] = useState<{ id: number; t: string } | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useTheme();
  // Voltar ao sítio exato da lista: guarda-se a posição de cada página ao sair dela e repõe-se ao voltar.
  const places = useRef(new Map<string, { y: number; code?: string; top: number }>());
  const forward = useRef(false);
  const restore = useRef<{ y: number; code?: string; top: number } | null>(null);
  /** Abre uma página nova e marca-a no histórico como aberta a partir do LPS Kwanza. */
  const push = useCallback((h: string, code?: string) => {
    // O cartão em que se clicou (o mesmo produto pode aparecer em mais do que uma secção: conta o que está à vista).
    const top = code ? cardTops(code).find((t) => t > -200 && t < window.innerHeight) : undefined;
    places.current.set(location.hash || '#/', { y: window.scrollY, code: top === undefined ? undefined : code, top: top ?? 0 });
    forward.current = true;
    location.hash = h;
    history.replaceState({ ...(history.state as object | null), kwIn: true }, '');
    window.scrollTo({ top: 0 });
  }, []);
  useEffect(() => {
    const on = () => {
      restore.current = forward.current ? null : places.current.get(location.hash || '#/') ?? null;
      listResume.on = restore.current !== null;
      forward.current = false;
      setRoute(parse(location.hash));
    };
    window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on);
  }, []);
  useLayoutEffect(() => {
    const to = restore.current; restore.current = null; listResume.on = false;
    if (!to) return undefined;
    // A página ainda se ajusta (imagens, anúncios, nova ordem das recomendações): acerta-se durante um
    // instante pelo produto em que se clicou, e pára logo que a pessoa mexa na página.
    const start = Date.now(); let raf = 0;
    const stop = () => { cancelAnimationFrame(raf); for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.removeEventListener(e, stop); };
    const step = () => {
      const near = to.code ? cardTops(to.code).map((t) => t - to.top).sort((m, n) => Math.abs(m) - Math.abs(n))[0] : undefined;
      const first = Date.now() === start || Math.abs(window.scrollY - to.y) > window.innerHeight * 4;
      const y = first || near === undefined || Math.abs(near) > window.innerHeight * 4 ? to.y : window.scrollY + near;
      if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
      if (Date.now() - start < 1500) raf = requestAnimationFrame(step); else stop();
    };
    for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.addEventListener(e, stop, { passive: true });
    step();
    return stop;
  }, [route]);
  useEffect(() => { const on = () => setSess(session.get()); window.addEventListener('kwanza:session', on); return () => window.removeEventListener('kwanza:session', on); }, []);
  // Altura real do cabeçalho: o anúncio do início sobe por baixo dele (como no Kikolo).
  useEffect(() => {
    const h = document.querySelector('.kk-head'); if (!h) return;
    const set = () => document.documentElement.style.setProperty('--kk-head', `${Math.round(h.getBoundingClientRect().height)}px`);
    set(); const ro = new ResizeObserver(set); ro.observe(h); return () => ro.disconnect();
  });
  // Associados veem todos os produtos; clientes sem sessão só os que já têm associado.
  useEffect(() => {
    lastJson.current = '';
    setListRaw(sess ? null : cachedList());
    // Falha de rede/servidor: continua a carregar e tenta outra vez (antes mostrava
    // «Ainda sem produtos», como se o marketplace estivesse vazio).
    let retry = 0;
    const first = () => kw.market(sess?.token).then(setList).catch(() => { retry = window.setTimeout(first, 5_000); });
    void first();
    // Tempo real: preços, stock e publicações voltam a ser lidos sozinhos (sem recarregar a página).
    const again = () => { if (document.visibilityState === 'visible') kw.market(sess?.token).then(setList).catch(() => undefined); };
    const t = window.setInterval(again, 45_000);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => { window.clearInterval(t); window.clearTimeout(retry); document.removeEventListener('visibilitychange', again); window.removeEventListener('focus', again); };
  }, [sess?.token, setList]);
  // Notificações deste aparelho (telemóvel/computador), como as do Facebook.
  useEffect(() => { if (sess?.token) void enablePush(kw.pushKey, (sub) => kw.pushSubscribe(sess.token, sub)); }, [sess?.token]);
  // Mensagens por ler (associado), em tempo real.
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!sess) { setUnread(0); return; }
    const get = () => { if (document.visibilityState === 'visible') kw.chats(sess.token).then((c) => setUnread(c.reduce((a, x) => a + (x.unread || 0), 0))).catch(() => undefined); };
    get(); const t = window.setInterval(get, 15_000); window.addEventListener('focus', get);
    return () => { window.clearInterval(t); window.removeEventListener('focus', get); };
  }, [sess?.token]);
  // Publicidade em tempo real: a do LPS Kwanza a cada 10 s (e ao voltar à página); a das empresas a cada 60 s.
  useEffect(() => {
    let n = 0;
    const get = () => {
      if (document.visibilityState !== 'visible') return;
      void loadPlatformAds().then((x) => setOwn((o) => (JSON.stringify(o) === JSON.stringify(x) ? o : x))).catch(() => undefined);
      if (n++ % 6 === 0) void loadBanners().then(setAds).catch(() => undefined);
    };
    get(); const t = window.setInterval(get, 10_000);
    const vis = () => { if (document.visibilityState === 'visible') { n = 0; get(); } };
    document.addEventListener('visibilitychange', vis);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, []);
  useEffect(() => {
    const l = route.n === 'product' ? list?.find((x) => x.companyCode === route.c && x.productCode === route.p && (!route.a || x.associate?.code === route.a)) : null;
    document.title = l ? `${l.name} — LPS Kwanza` : 'LPS Kwanza — Marketplace de associados';
  }, [route, list]);
  const go = useCallback((r: Route, code?: string) => { const h = hashOf(r); setDrawer(false); if (location.hash === h) { setRoute(r); window.scrollTo({ top: 0 }); } else push(h, code); }, [push]);
  /**
   * Troca a página SEM deixar a anterior no histórico. Ao entrar (ou criar conta), o ecrã de entrada
   * sai do histórico: o «Voltar» (do ecrã ou do telemóvel) nunca leva de novo ao login.
   */
  const replaceTo = useCallback((r: Route) => {
    const h = hashOf(r);
    setDrawer(false);
    history.replaceState({ ...(history.state as object | null), kwIn: true }, '', h);
    setRoute(parse(h));
    window.scrollTo({ top: 0 });
  }, []);
  /** Página anterior; quem chegou por uma ligação partilhada (sem página anterior no LPS Kwanza) vai para o início. */
  const back = useCallback(() => { if ((history.state as { kwIn?: boolean } | null)?.kwIn) history.back(); else go({ n: 'home' }); }, [go]);
  // Pesquisa automática: os resultados aparecem enquanto se escreve (sem botão). Na página de pesquisa a
  // ligação é substituída (não enche o histórico a cada letra) e a página não volta a montar.
  const typed = useRef(false);
  const live = useCallback((s: SearchState) => {
    const r: Route = { n: 'search', s }; const h = hashOf(r);
    if (location.hash.startsWith('#/busca')) { history.replaceState(history.state, '', h); setRoute(r); }
    else push(h);
  }, [push]);
  const type = useCallback((v: string) => { typed.current = true; setQ(v); }, []);
  useEffect(() => {
    if (!typed.current) return undefined;
    const t = window.setTimeout(() => {
      typed.current = false;
      const v = q.trim();
      if (route.n === 'search') { if (v !== route.s.q || route.s.any) live({ q: v, cat: route.s.cat, promo: route.s.promo }); return; }
      if (!v) return;
      live({ q: v });
      // Quem escreveu no campo grande do início continua a escrever no campo do topo.
      requestAnimationFrame(() => { const el = document.getElementById('kk-q') as HTMLInputElement | null; if (el && document.activeElement !== el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    }, 220);
    return () => window.clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (typed.current) return;
    // Mantém o que está a ser escrito (ex.: espaço no fim) se já corresponde à pesquisa.
    if (route.n === 'search') setQ((cur) => (cur.trim() === route.s.q ? cur : route.s.q)); else if (route.n === 'home') setQ('');
  }, [route]);
  const [lensThumb, setLensThumb] = useState<string | null>(null);
  const onLens = useCallback((r: LensResult) => {
    typed.current = false; setLensThumb(r.thumb); setQ(r.query);
    go({ n: 'search', s: { q: r.query, any: [...r.keywords, ...(r.category ? [r.category] : [])] } });
  }, [go]);
  const flash = useCallback((t: string) => { const id = Date.now(); setToast({ id, t }); window.setTimeout(() => setToast((x) => (x?.id === id ? null : x)), 2600); }, []);
  const products = useMemo(() => (list ?? []).map(toMP), [list]);
  // Ordenação estilo Facebook (sinais globais + histórico/GPS só no aparelho); a pesquisa por texto reordena por cima.
  const rctx = useRankCtx(useLikes());
  const ranked = useMemo(() => rankFeed(products, rctx), [products, rctx]);
  const cats = useMemo(() => { const m = new Map<string, { n: number; img: MP }>(); for (const p of oneEach(products)) if (p.category) { const c = m.get(p.category); if (c) c.n++; else m.set(p.category, { n: 1, img: p }); } return [...m.entries()].sort((a, b) => b[1].n - a[1].n); }, [products]);
  const catNames = useMemo(() => cats.map(([n]) => n), [cats]);
  const open = useCallback((p: CatalogProduct) => { const [c, pc, a] = p.code.split('::'); go({ n: 'product', c, p: pc, a }, p.code); }, [go]);
  const [saved] = useSaved();
  const card = (p: CatalogProduct, hot?: boolean) => <KCard p={p as MP} hot={hot} onOpen={() => open(p)} />;
  const adGo = useCallback((b: KBanner) => {
    if (!b.link) { go({ n: 'search', s: { q: b.companyName } }); return; }
    if (b.link.kind === 'url') { window.open(b.link.value, '_blank', 'noopener'); return; }
    if (b.link.kind === 'product') go({ n: 'product', c: b.companyCode, p: b.link.value });
    else go({ n: 'search', s: { q: b.link.value } });
  }, [go]);
  // Sessão expirada → volta a entrar.
  useEffect(() => { if (sess) kw.me(sess.token).catch((e) => { if (e instanceof ApiError && e.status === 401) session.clear(); }); }, [sess?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!sess) return; void syncSaved(sess.token); kw.interests(sess.token).then(writeLikes).catch(() => undefined); }, [sess?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  const needLogin = PRIVATE.has(route.n) && !sess;
  // Com sessão aberta, o ecrã de entrada não volta a aparecer (ex.: «Voltar» do telemóvel numa página antiga).
  const authPage = route.n === 'login' || route.n === 'register' || route.n === 'recover';
  useEffect(() => { if (sess && authPage) replaceTo({ n: 'panel' }); }, [sess, authPage, replaceTo]);
  let body: React.ReactNode;
  if (needLogin || route.n === 'login') body = <Login onDone={() => replaceTo(route.n === 'login' ? { n: 'panel' } : route)} go={go} />;
  else if (route.n === 'register') body = <Register onDone={() => replaceTo({ n: 'panel' })} go={go} cats={cats.map(([n]) => n)} />;
  else if (route.n === 'recover') body = <Recover go={go} flash={flash} />;
  else if (route.n === 'cart') body = <Checkout go={go} flash={flash} />;
  else if (route.n === 'orders') body = <Orders go={go} />;
  else if (route.n === 'saved') {
    const mine = products.filter((p) => saved.includes(p.code));
    body = list === null ? <KLoader overlay={false} /> : <div className="kk-wrap kv-page"><section className="kv-sec"><SecHead icon={P.heart} title="Guardados" sub={`${mine.length} ${mine.length === 1 ? 'produto' : 'produtos'}`} />{mine.length ? <div className="kk-grid">{mine.map((p) => <div key={p.code}>{card(p)}</div>)}</div> : <div className="kk-empty">Ainda não guardou produtos</div>}</section></div>;
  }
  else if (route.n === 'claims') body = <div className="kk-page"><div className="kk-wrap"><Claims companies={[...new Map((list ?? []).map((l) => [l.companyCode, { code: l.companyCode, name: l.companyName }])).values()]} /></div></div>;
  else if (route.n === 'search') body = list === null ? <KLoader overlay={false} /> : <div className="kk-page"><div className="kk-wrap"><>{route.s.any?.length && lensThumb ? <div className="kv-lens-head"><img src={lensThumb} alt="Imagem pesquisada" /><span><b>Pesquisa pela imagem</b><small>Produtos parecidos com a tua fotografia</small></span><button type="button" className="kw-btn" onClick={() => { setLensThumb(null); go({ n: 'search', s: { q: '' } }); }}>Limpar</button></div> : null}<Search products={ranked} state={route.s} card={card} onState={(s) => go({ n: 'search', s })} popularity={POP} group={BY_SHOP} catMenu={false} /></></div></div>;
  else if (route.n === 'shared') body = list === null ? <KLoader overlay={false} /> : <SharedRoute key={route.id} id={route.id} products={products} card={card} go={go} />;
  else if (route.n === 'shop') body = list === null ? <KLoader overlay={false} /> : <ShopRoute key={route.c} code={route.c} products={products} card={card} go={go} flash={flash} />;
  else if (route.n === 'product') body = <ProductRoute key={`${route.c}/${route.p}/${route.a ?? ''}/${route.q ?? ''}`} route={route} list={list} sess={sess} go={go} flash={flash} card={card} products={products} />;
  else if (PRIVATE.has(route.n) && sess && sess.associate.mustChangePassword) body = <FirstPassword token={sess.token} onDone={(token) => { const s = session.get(); if (s) { const n = { ...s, token, associate: { ...s.associate, mustChangePassword: false } }; session.set(n, !!localStorage.getItem('ndombaxi.kwanza.session')); setSess(n); } flash('Senha definida. Bem-vindo ao LPS Kwanza!'); }} />;
  else if (PRIVATE.has(route.n) && sess) body = <Area route={route.n as AreaTab} mine={route.n === 'market' && route.t === 'mine'} chat={route.n === 'msgs' ? route.c : undefined} go={go} token={sess.token} me={sess.associate} flash={flash} products={products} ads={ads} />;
  else body = <Home products={list === null ? null : products} cats={cats} own={own} ads={ads} adGo={adGo} go={go} card={card} buyer={!sess} onType={type} lens={<LensButton cats={catNames} onResult={onLens} onError={flash} className="on-hero" />} />;

  // Entrar / criar conta / recuperar: UM ecrã só, sem barra nem rodapé e sem scroll da página.
  if (needLogin || route.n === 'login' || route.n === 'register' || route.n === 'recover') {
    return (
      <div className="kw-root kw-authscreen">
        <header className="kv-as-head"><button onClick={() => go({ n: 'home' })} aria-label={BRAND}><KwLogo /></button></header>
        <main className="kw-as-main">
          <button className="kw-as-back" onClick={() => go({ n: 'home' })} aria-label="Voltar ao marketplace"><I d={P.back} size={20} /></button>
          {body}
        </main>
        {toast ? <div key={toast.id} className="kw-toast" role="status"><span className="kw-toast-ic"><I d={P.check} size={16} /></span>{toast.t}<i className="kw-toast-bar" /></div> : null}
        {sess && route.n !== 'msgs' ? <ChatHeads token={sess.token} /> : null}
        <InstallHost app="kwanza" />
      </div>
    );
  }

  // Modo escuro nas páginas públicas da montra (início, pesquisa e produto).
  const canDark = route.n === 'home' || route.n === 'search' || route.n === 'shop' || route.n === 'product' || route.n === 'saved';
  const dark = canDark && theme === 'dark';
  return (
    <div className={`kw-root kk${dark ? ' kk-dark' : ''}${route.n === 'home' ? ' kk-home' : ''}`}>
      <Header sess={sess} go={go} q={q} setQ={type} lens={<LensButton cats={catNames} onResult={onLens} onError={flash} paste />} route={route.n === 'search' ? (route.s.promo ? 'promo' : 'search') : route.n} cats={cats} showCats={route.n !== 'home'} onCart={() => setDrawer(true)} unread={unread} theme={canDark ? <ThemeButton theme={theme} onChange={setTheme} /> : null} />
      {BACK.has(route.n) || (sess && AREA.has(route.n)) ? <BackBar onBack={BACK.has(route.n) ? back : undefined} menu={!!sess && AREA.has(route.n)} title={route.n === 'product' ? list?.find((x) => x.companyCode === route.c && x.productCode === route.p)?.name : route.n === 'shop' ? list?.find((x) => x.companyCode === route.c)?.companyName : undefined} /> : null}
      <main className="kk-main" key={route.n === 'search' ? 'search' : hashOf(route)}>{body}</main>
      {toast ? <div key={toast.id} className="kw-toast" role="status"><span className="kw-toast-ic"><I d={P.check} size={16} /></span>{toast.t}<i className="kw-toast-bar" /></div> : null}
      {drawer ? <CartDrawer onClose={() => setDrawer(false)} onCart={() => go({ n: 'cart' })} /> : null}
      {route.n !== 'msgs' ? <MsgFab sess={!!sess} unread={unread} go={go} lifted={route.n === 'product'} /> : null}
      {sess && route.n !== 'msgs' ? <ChatHeads token={sess.token} lifted={route.n === 'product'} /> : null}
      <InstallHost app="kwanza" />
      {SCROLLS.has(route.n) ? <PageTools lifted={route.n === 'product'} onCopied={() => flash('Ligação copiada')} /> : null}
      <Footer go={go} sess={!!sess} />
    </div>
  );
}

/** Páginas de produtos: têm a seta para voltar ao topo. */
const SCROLLS = new Set<Route['n']>(['home', 'search', 'shop', 'shared', 'saved', 'product']);
/** Páginas da área do associado (têm o menu lateral; no telemóvel abre-se pelo botão «Menu» da barra). */
const AREA = new Set<Route['n']>(['panel', 'sales', 'market', 'affs', 'withdraw', 'accounts', 'profile', 'prefs', 'msgs']);

/**
 * Só estas páginas têm «Voltar»: abrem-se a partir de outra (um produto, uma loja, o carrinho…) e
 * voltar é mesmo o que se quer. A área do associado não tem: navega-se pelo menu, e o «Voltar» levava
 * de novo ao ecrã de entrada.
 */
const BACK = new Set<Route['n']>(['product', 'shop', 'shared', 'cart', 'orders', 'saved', 'claims']);

/** Barra «Voltar» (páginas de BACK) ou só «Menu» (área do associado no telemóvel): presa por baixo do cabeçalho. */
function BackBar({ onBack, title, menu }: { onBack?: () => void; title?: string; menu?: boolean }) {
  return (
    <div className={`kk-backbar${onBack ? '' : ' kk-backbar-menu'}`}>
      <div className="kk-wrap">
        {onBack ? <button type="button" className="kk-back" onClick={onBack}><I d={P.back} size={18} /> Voltar</button> : null}
        {title ? <span className="kk-backbar-t" aria-hidden="true">{title}</span> : null}
        {menu ? <button type="button" className="kk-back kk-backbar-m" onClick={() => window.dispatchEvent(new Event('kwanza:menu'))}><I d={P.filter} size={17} /> Menu</button> : null}
      </div>
    </div>
  );
}

/* ───────────── cabeçalho (faixa de topo + logótipo, pesquisa e carrinho) ───────────── */
function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', on); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', on); document.removeEventListener('keydown', key); };
  }, [open, close]);
  return ref;
}
function Drop({ label, icon, children, align = 'right', className = '', name }: { label: React.ReactNode; icon?: string; children(close: () => void): React.ReactNode; align?: 'left' | 'right'; className?: string; name?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutside(open, close);
  return (
    <div className={`kk-drop ${className}`} ref={ref}>
      <button type="button" className="kk-strip-btn" aria-expanded={open} aria-label={name} onClick={() => setOpen((o) => !o)}>{icon ? <I d={icon} size={17} /> : null}{label}</button>
      {open ? <div className={`kk-menu ${align}`} role="menu">{children(close)}</div> : null}
    </div>
  );
}

function Header({ sess, go, q, setQ, lens, route, cats, showCats, onCart, unread, theme }: {
  sess: ReturnType<typeof session.get>; go(r: Route): void; q: string; setQ(v: string): void; lens: React.ReactNode; route: string;
  cats: Array<[string, { n: number; img: MP }]>; showCats: boolean; onCart(): void; unread: number; theme: React.ReactNode;
}) {
  const n = useCart().reduce((s, i) => s + i.qty, 0);
  const nSaved = useSaved()[0].length;
  return (
    <header className={`kk-head${sess ? '' : ' guest'}`}>
      <div className="kk-strip">
        <div className="kk-wrap kk-strip-in">
          <span className="kk-strip-l">
            <button type="button" className="kk-strip-btn" onClick={() => go({ n: sess ? 'panel' : 'register' })}>Central do Associado</button>
            <button type="button" className="kk-strip-btn" onClick={() => go({ n: 'orders' })}>Minhas compras</button>
          </span>
          <span className="kk-strip-r">
            {theme}
            {sess ? <span className="kk-bell"><NotesBell token={sess.token} /><span className="kk-hide-sm">Notificações</span></span> : null}
            <Drop icon={P.help} name="Ajuda" label={<span className="kk-hide-xs">Ajuda</span>}>{(close) => <>
              <button role="menuitem" onClick={() => { close(); go({ n: 'orders' }); }}>Minhas compras</button>
              <button role="menuitem" onClick={() => { close(); go({ n: 'claims' }); }}>Reclamações</button>
              <button role="menuitem" onClick={() => { close(); go({ n: 'claims' }); }}>Devoluções e reembolsos</button>
            </>}</Drop>
            <Drop icon={P.globe} name="Idioma: Português (AO)" label={<><span className="kk-hide-xs">Português (AO)</span><span className="kk-caret" aria-hidden="true">▾</span></>}>{(close) => <button role="menuitem" className="on" onClick={close}>Português (AO)</button>}</Drop>
            {sess ? (
              <Drop className="kk-me" label={<span className="kk-avatar">{sess.associate.photoUrl ? <img src={sess.associate.photoUrl} alt="" /> : <b>{sess.associate.name.slice(0, 1).toUpperCase()}</b>}</span>}>{(close) => <>
                <button role="menuitem" onClick={() => { close(); go({ n: 'panel' }); }}>Minha conta</button>
                <button role="menuitem" onClick={() => { close(); go({ n: 'sales' }); }}>Minhas vendas</button>
                <button role="menuitem" onClick={() => { close(); go({ n: 'msgs' }); }}>Mensagens</button>
                <button role="menuitem" onClick={() => { close(); go({ n: 'orders' }); }}>Minhas compras</button>
                <button role="menuitem" onClick={() => { close(); session.clear(); go({ n: 'home' }); }}>Sair</button>
              </>}</Drop>
            ) : <button type="button" className="kk-strip-btn" onClick={() => go({ n: 'login' })}><I d={P.user} size={17} /> Entrar</button>}
          </span>
        </div>
      </div>
      <div className="kk-wrap kk-bar">
        <button className="kk-logo" onClick={() => go({ n: 'home' })} aria-label={BRAND}><KwLogo /></button>
        {theme ? <span className="kv-bar-theme">{theme}</span> : null}
        <nav className="kv-nav" aria-label="Principal">
          <button className={route === 'home' ? 'on' : ''} aria-current={route === 'home' ? 'page' : undefined} onClick={() => go({ n: 'home' })}>Início</button>
          <button className={route === 'search' ? 'on' : ''} aria-current={route === 'search' ? 'page' : undefined} onClick={() => go({ n: 'search', s: { q: '' } })}>Explorar</button>
          <button className={route === 'promo' ? 'on' : ''} aria-current={route === 'promo' ? 'page' : undefined} onClick={() => go({ n: 'search', s: { q: '', promo: true } })}>Promoções</button>
          <InstallButton className="kap-open kap-nav"><DownloadIcon /> Instalar app</InstallButton>
        </nav>
        {/* Pesquisa automática ao escrever; a câmara pesquisa por imagem (tirar foto, escolher ou colar). */}
        <form className="kk-search" role="search" onSubmit={(e) => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); }}>
          <I d={P.search} size={18} />
          <input id="kk-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); } }} placeholder="Buscar produtos…" aria-label="Pesquisar produtos, marcas e muito mais" enterKeyHint="search" autoComplete="off" />
          {q ? <button type="button" className="kv-q-clear" onClick={() => { setQ(''); document.getElementById('kk-q')?.focus(); }} aria-label="Limpar pesquisa"><I d={P.close} size={16} /></button> : null}
          {lens}
        </form>
        {!sess ? <><button type="button" className="kv-enter" onClick={() => go({ n: 'login' })}><I d={P.user} size={16} /> Entrar</button><button type="button" className="kv-join" onClick={() => go({ n: 'register' })}>Criar conta</button></> : null}
        {sess ? <button type="button" className="kk-cart kk-h-msgs" onClick={() => go({ n: 'msgs' })} aria-label={`Mensagens${unread ? ` (${unread} por ler)` : ''}`}><I d={P.chat} size={26} />{unread ? <em>{unread > 99 ? '99+' : unread}</em> : null}</button> : null}
        <InstallButton className="kk-cart kap-bar" label="Instalar app"><DownloadIcon /></InstallButton>
        <button type="button" className={`kk-cart kv-saved${route === 'saved' ? ' on' : ''}`} onClick={() => go({ n: 'saved' })} aria-label={`Guardados${nSaved ? ` (${nSaved})` : ''}`}><I d={P.heart} size={25} />{nSaved ? <em>{nSaved > 99 ? '99+' : nSaved}</em> : null}</button>
        <button type="button" className="kk-cart" onClick={onCart} aria-label={`Carrinho${n ? ` (${n})` : ''}`}><I d={P.cart} size={27} />{n ? <em>{n > 99 ? '99+' : n}</em> : null}</button>
      </div>
      {showCats && cats.length ? (
        <div className="kk-catbar"><div className="kk-wrap">
          <Drop align="left" className="kk-catdrop" label={<><I d={P.grid} size={16} /> Categorias <I d={P.next} size={14} /></>}>{(close) => cats.map(([name, c]) => (
            <button key={name} role="menuitem" onClick={() => { close(); go({ n: 'search', s: { q: '', cat: name } }); }}><span>{name}</span><small>{c.n}</small></button>
          ))}</Drop>
        </div></div>
      ) : null}
    </header>
  );
}

/* ───────────── botão flutuante de mensagens (como o de conversa do Kikolo) ───────────── */
function MsgFab({ sess, unread, go, lifted }: { sess: boolean; unread: number; go(r: Route): void; lifted: boolean }) {
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState<{ q?: string } | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutside(open, close);
  // Outras páginas abrem o assistente já com a pergunta (ex.: «Eliminar conta» no Perfil).
  useEffect(() => { const on = (e: Event) => setHelp({ q: (e as CustomEvent<string>).detail }); window.addEventListener('kwanza:help', on); return () => window.removeEventListener('kwanza:help', on); }, []);
  return (
    <div className={`kk-fab${lifted ? ' up' : ''}`} ref={ref}>
      {help ? <HelpBot start={help.q} onClose={() => setHelp(null)} /> : null}
      {open ? (
        <div className="kk-fab-menu" role="menu">
          <b>LPS Kwanza</b>
          <button role="menuitem" onClick={() => { close(); setHelp({}); }}><I d={P.help} size={18} /> Assistente (ajuda)</button>
          {sess ? <button role="menuitem" onClick={() => { close(); go({ n: 'msgs' }); }}><I d={P.chat} size={18} /> Mensagens com as empresas{unread ? <em>{unread}</em> : null}</button> : null}
          <button role="menuitem" onClick={() => { close(); go({ n: 'orders' }); }}><I d={P.box} size={18} /> Minhas compras</button>
          <button role="menuitem" onClick={() => { close(); go({ n: 'claims' }); }}><I d={P.flag} size={18} /> Reclamações e devoluções</button>
          {!sess ? <button role="menuitem" onClick={() => { close(); go({ n: 'login' }); }}><I d={P.user} size={18} /> Entrar para falar com as empresas</button> : null}
        </div>
      ) : null}
      <button className="kk-fab-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Mensagens${unread ? ` (${unread} por ler)` : ''}`}>
        <I d={open ? P.close : P.chat} size={28} />{unread && !open ? <em>{unread > 99 ? '99+' : unread}</em> : null}
      </button>
    </div>
  );
}

/* ───────────── rodapé ───────────── */
function Footer({ go, sess }: { go(r: Route): void; sess: boolean }) {
  return (
    <footer className="kk-foot">
      <div className="kk-wrap kk-foot-in">
        <div className="kk-foot-brand"><KwLogo /><p>© {new Date().getFullYear()} {BRAND}. Todos os direitos reservados.</p></div>
        <div><h4>LPS Kwanza</h4><button onClick={() => go({ n: 'home' })}>Marketplace</button><button onClick={() => go({ n: 'search', s: { q: '' } })}>Todos os produtos</button><button onClick={() => go({ n: sess ? 'panel' : 'register' })}>Central do Associado</button></div>
        <div><h4>Consumidor</h4><button onClick={() => go({ n: 'orders' })}>Minhas compras</button><button onClick={() => go({ n: 'claims' })}>Reclamações</button><button onClick={() => go({ n: 'claims' })}>Devoluções e reembolsos</button></div>
        <div><h4>Associados</h4><button onClick={() => go({ n: 'market' })}>Mercado de Associados</button><button onClick={() => go({ n: 'withdraw' })}>Transações (Saques)</button><button onClick={() => go({ n: 'profile' })}>Perfil</button></div>
        <div><h4>Aplicação</h4><InstallButton className="kap-open"><DownloadIcon /> Instalar o LPS Kwanza</InstallButton><small className="kk-foot-note">Android · iPhone · Windows · Mac, direto do navegador</small></div>
      </div>
    </footer>
  );
}

/* ───────────── cartão de produto ───────────── */
function KCard({ p, onOpen, hot, aff }: { p: MP; onOpen(): void; hot?: boolean; aff?: boolean }) {
  const l = p.listing; const d = off(l);
  const pics = [...new Set([p.imageUrl, ...(p.gallery ?? [])].filter((x): x is string => !!x))];
  const seller = l.associate?.name ?? l.companyName;
  return (
    <article className={`kk-card kc${aff ? ' aff' : ''}`} data-code={p.code}>
      <SaveButton code={p.code} name={p.name} />
      <button className="kk-card-img kc-img" onClick={onOpen} aria-label={p.name} tabIndex={-1}>
        <Pic p={p} />
        {pics[1] && CAN_HOVER ? <img className="kc-alt" src={pics[1]} alt="" loading="lazy" decoding="async" /> : null}
        <span className="kc-tags">
          {hot ? <span className="kc-tag hot"><I d={P.bolt} size={11} />Em alta</span> : null}
          {d > 0 ? <span className="kc-tag off">-{d}%</span> : null}
          {!p.inStock ? <span className="kc-tag out">Esgotado</span> : null}
        </span>
        {p.category || pics.length > 1 ? <span className="kc-strip">{p.category ? <span className="kc-strip-t">{p.category}</span> : <span />}{pics.length > 1 ? <span className="kc-strip-n" title={`${pics.length} fotografias`}><I d={P.doc} size={11} />{pics.length}</span> : null}</span> : null}
      </button>
      <button className="kk-card-body kc-body" onClick={onOpen}>
        {aff ? <>
          {l.affiliation === 'RESTRICTED' ? <span className="kk-card-restr"><I d={P.close} size={13} /> Afiliação Restrita</span> : null}
          <span className="kc-price"><b className="com">{kz(com(l))}</b><small>comissão</small></span>
          <h3>{p.name}</h3>
          <span className="kc-meta"><span>Venda {kz(l.associate ? l.grossPrice : withPct(l.grossPrice, l.commissionPct))}</span><span>{l.commissionPct}%</span></span>
        </> : <>
          <span className="kc-price"><b>{kz(l.grossPrice)}</b>{d > 0 && l.listPrice ? <s>{kz(l.listPrice)}</s> : null}</span>
          <h3>{p.name}</h3>
          <span className="kc-meta"><span className="kc-seller"><I d={P.bag} size={12} />{seller}</span></span>
        </>}
        <span className="kc-stats">
          {/* Só o que já aconteceu: uma fila de zeros em cada cartão só dizia que ninguém comprou. */}
          {l.sold ? <span>{l.sold === 1 ? '1 vendido' : `${l.sold} vendidos`}</span> : null}
          {l.views ? <span title="Visualizações"><I d={P.eye} size={13} />{l.views}</span> : null}
          {(l.associates ?? 0) > 1 ? <span title="Associados"><I d={P.user} size={13} />{l.associates}</span> : null}
        </span>
      </button>
    </article>
  );
}

/* ───────────── prateleira horizontal com setas ───────────── */
function KShelf({ items, render }: { items: MP[]; render(p: MP): React.ReactNode }) {
  const track = useRef<HTMLDivElement | null>(null);
  const [edge, setEdge] = useState({ l: true, r: false });
  const upd = useCallback(() => { const t = track.current; if (!t) return; setEdge({ l: t.scrollLeft <= 4, r: t.scrollLeft + t.clientWidth >= t.scrollWidth - 4 }); }, []);
  useEffect(() => { upd(); }, [items, upd]);
  const move = (dir: number) => { const t = track.current; if (t) t.scrollBy({ left: dir * t.clientWidth * 0.9, behavior: 'smooth' }); };
  return (
    <div className="kk-shelf">
      {!edge.l ? <button className="kk-arrow l" onClick={() => move(-1)} aria-label="Anteriores"><I d={P.back} size={18} /></button> : null}
      <div className="kk-shelf-track" ref={track} onScroll={upd}>{items.map((p) => <div className="kk-shelf-item" key={p.code}>{render(p)}</div>)}</div>
      {!edge.r ? <button className="kk-arrow r" onClick={() => move(1)} aria-label="Seguintes"><I d={P.next} size={18} /></button> : null}
    </div>
  );
}

/* ───────────── carrossel de anúncios (imagem inteira; pontos por baixo) ───────────── */
interface Ad { id: string; image: string | null; title?: string; subtitle?: string | null; cta?: string | null; onClick(): void }
function AdCarousel({ ads, className = '', interval = 4500 }: { ads: Ad[]; className?: string; interval?: number }) {
  const [i, setI] = useState(0); const [paused, setPaused] = useState(false); const touch = useRef<number | null>(null);
  const n = ads.length;
  useEffect(() => { if (i >= n) setI(0); }, [n, i]);
  useEffect(() => {
    if (n < 2 || paused) return;
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % n), interval); return () => window.clearInterval(t);
  }, [n, paused, interval]);
  if (!n) return null;
  return (
    <div className={`kk-car ${className}`} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; setPaused(true); }}
      onTouchEnd={(e) => { const s = touch.current; touch.current = null; setPaused(false); if (s == null) return; const dx = e.changedTouches[0].clientX - s; if (Math.abs(dx) > 40) setI((x) => (x + (dx < 0 ? 1 : -1) + n) % n); }}>
      <div className="kk-car-track" style={{ transform: `translateX(-${i * 100}%)` }}>
        {ads.map((a, k) => (
          <button key={a.id} className={`kk-ad${a.image ? '' : ' txt'}`} onClick={a.onClick} aria-hidden={k !== i} tabIndex={k === i ? 0 : -1} aria-label={a.title ?? 'Anúncio'}>
            {a.image ? <img src={a.image} alt="" loading={k === 0 ? 'eager' : 'lazy'} /> : null}
            {!a.image ? <span className="kk-ad-txt"><strong>{a.title}</strong>{a.subtitle ? <small>{a.subtitle}</small> : null}{a.cta ? <em>{a.cta}</em> : null}</span> : null}
          </button>
        ))}
      </div>
      {n > 1 ? <div className="kk-car-dots">{ads.map((a, k) => <button key={a.id} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Anúncio ${k + 1}`} />)}</div> : null}
    </div>
  );
}

/* ───────────── início ───────────── */
/** Categorias do marketplace sempre visíveis (como no Kikolo); com produtos, usam a foto de um deles. */
// Ícones de linha próprios (o mesmo traço dos ícones da app), em vez de emojis.
const BASE_CATS: Array<[string, string, string, string]> = [
  ['Alimentos e Bebidas', '#ffe9d6', '#c2410c', 'M3 10h18l-1.6 9.2A2 2 0 0 1 17.4 21H6.6a2 2 0 0 1-2-1.8zM8 10l3-6M16 10l-3-6M9 14v3M12 14v3M15 14v3'],
  ['Casa e Cozinha', '#e6f0ff', '#1d4ed8', 'M3 10.5L12 3l9 7.5M5 9.5V20h5v-6h4v6h5V9.5'],
  ['Electrónicos', '#ede7ff', '#6d28d9', 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2'],
  ['Beleza e Cuidado Pessoal', '#ffe4ef', '#be185d', 'M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11zM9.5 14.5a2.5 2.5 0 0 0 2.5 2.5'],
  ['Moda e Calçado', '#fff3d6', '#b45309', 'M8.5 3L3 6l2 4.5 2.5-1.2V21h9V9.3l2.5 1.2L21 6l-5.5-3a3.5 3.5 0 0 1-7 0z'],
  ['Bebés', '#e3f7ff', '#0369a1', 'M10 2h4v3h-4zM9 5h6l1 3v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V8zM8 12h3M8 16h3'],
  ['Saúde', '#e4f8ec', '#15803d', 'M3 12h4l2.5-5 4 10 2.5-5H21'],
  ['Desporto', '#e8f5e9', '#166534', 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9.5 17h5'],
  ['Papelaria', '#fff8e1', '#a16207', 'M16 3l5 5L9 20l-6 1 1-6zM14 5l5 5'],
  ['Ferramentas', '#eceff1', '#334155', 'M15 3.5a5 5 0 0 0-5 6.4L3.6 16.3a1.9 1.9 0 0 0 2.7 2.7l6.4-6.4a5 5 0 0 0 6.4-5l-2.9 2.9-2.8-.9-.9-2.8z'],
  ['Animais', '#fbe9e7', '#c2410c', 'M4 11.5a1.5 1.8 0 1 0 3 0 1.5 1.8 0 1 0-3 0zM7.5 7a1.5 1.8 0 1 0 3 0 1.5 1.8 0 1 0-3 0zM13.5 7a1.5 1.8 0 1 0 3 0 1.5 1.8 0 1 0-3 0zM17 11.5a1.5 1.8 0 1 0 3 0 1.5 1.8 0 1 0-3 0zM12 13c-2.8 0-4.8 3-4.8 5a2 2 0 0 0 2.2 2c1 0 1.6-.4 2.6-.4s1.6.4 2.6.4a2 2 0 0 0 2.2-2c0-2-2-5-4.8-5z'],
  ['Acessórios para Veículos', '#e8eaf6', '#3730a3', 'M5 17H3v-5l2.2-5h13.6L21 12v5h-2M3 12h18M5 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0zM15 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0zM9 17h6'],
];
/** Ícone de categoria (traço, 24×24). */
const CatIcon = ({ d, size = 30 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
/* A publicidade muda de hora a hora: em cada hora avança para os produtos seguintes, até todos terem aparecido. */
const HOUR = 3600_000;
const hourNow = () => Math.floor(Date.now() / HOUR);
/** Hora atual (número da hora); muda sozinha, sem recarregar a página. */
function useHour(): number {
  const [h, setH] = useState(hourNow);
  useEffect(() => { const t = window.setInterval(() => setH(hourNow()), 5000); return () => window.clearInterval(t); }, []);
  return h;
}
/** Tempo que falta para a próxima troca (minutos, segundos). */
function useHourLeft(): [string, string] {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  const s = Math.floor((HOUR - (now % HOUR)) / 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return [p(Math.min(59, Math.floor(s / 60))), p(s % 60)];
}
const hasPhoto = (p: { imageUrl?: unknown }) => typeof p.imageUrl === 'string' && !!p.imageUrl;
/** Com fotografia primeiro, sem fotografia no fim; dentro de cada grupo a ordem mantém-se. */
const photosFirst = <T extends { imageUrl?: unknown }>(a: T[]): T[] => [...a.filter(hasPhoto), ...a.filter((p) => !hasPhoto(p))];
/** Ordem fixa e misturada (não junta os produtos da mesma loja); não depende da ordem recebida. */
function mixed<T extends { code: string }>(a: T[]): T[] {
  const h = (t: string) => { let x = 2166136261; for (let i = 0; i < t.length; i++) x = Math.imul(x ^ t.charCodeAt(i), 16777619); return x >>> 0; };
  return a.map((p) => [h(p.code), p] as const).sort((x, y) => x[0] - y[0] || x[1].code.localeCompare(y[1].code)).map(([, p]) => p);
}

/** Cartazes de origem (até haver publicidade no Super Admin): texto próprio e fotos reais dos produtos. */
function Home({ products, cats, own, ads, adGo, go, card, buyer, onType, lens }: {
  products: MP[] | null; cats: Array<[string, { n: number; img: MP }]>; own: PlatformAd[]; ads: KBanner[]; adGo(b: KBanner): void; go(r: Route): void;
  card(p: CatalogProduct, hot?: boolean): React.ReactNode; buyer: boolean; onType(q: string): void; lens: React.ReactNode;
}) {
  const list = products ?? [];
  const hour = useHour();
  const promos = useMemo(() => {
    const all = mixed(list.filter((p) => off(p.listing) > 0));
    return [...turn(all.filter(hasPhoto), 18, hour), ...all.filter((p) => !hasPhoto(p))].slice(0, 18);
  }, [list, hour]);
  // Montra: primeiro os que têm fotografia (aspeto profissional), depois os mais vendidos.
  const likes = useLikes();
  const ctx = useRankCtx(likes);
  const ranked = useMemo(() => rankFeed(list, ctx), [list, ctx]);
  const forYou = useMemo(() => (likes.length ? ranked.filter((p) => p.category && likes.includes(p.category)).slice(0, 18) : []), [ranked, likes]);
  const top = useMemo(() => ranked.slice(0, 18), [ranked]);
  const geo = useNearMe();
  // Perto de si: lojas com localização até 30 km, da mais perto para a mais longe.
  const near = useMemo(() => (ctx.pos ? ranked.map((p) => ({ p, d: distanceOf(p.listing, ctx) })).filter((x): x is { p: MP; d: number } => x.d !== null && x.d <= 30).sort((a, b) => a.d - b.d).map((x) => x.p).slice(0, 18) : []), [ranked, ctx]);
  const companies = useMemo(() => { const m = new Map<string, { name: string; n: number; img: MP }>(); for (const p of oneEach(list)) { const c = m.get(p.listing.companyCode); if (c) c.n++; else m.set(p.listing.companyCode, { name: p.listing.companyName, n: 1, img: p }); } return [...m.entries()].map(([code, c]) => ({ code, ...c })).sort((a, b) => b.n - a.n); }, [list]);
  const recent = useMemo(() => photosFirst(list), [list]);
  const [shown, sentinel] = useInfinite(list.length, 24, list.length);
  useReveal(`${list.length}-${shown}`);
  const picks = useMemo(() => {
    const all = mixed(list);
    return [...turn(all.filter(hasPhoto), 18, hour), ...all.filter((p) => !hasPhoto(p))].slice(0, 18);
  }, [list, hour]);
  const [mm, ss] = useHourLeft();
  const all = () => go({ n: 'search', s: { q: '' } });
  const follow = (a: PlatformAd) => () => { if (a.link.startsWith('#/')) go(parse(a.link)); else if (a.link) window.open(a.link, '_blank', 'noopener'); else all(); };
  const poster = (a: PlatformAd): Poster => ({ id: a.id, image: a.image ? adSrc(a.image) : null, title: a.title, subtitle: a.subtitle, cta: a.buttonLabel, tone: a.tone, onClick: follow(a) });
  // Anúncios com vídeo vão todos para o carrossel de vídeos (qualquer posição); os restantes por posição.
  const slot = (k: PlatformAd['slot']) => own.filter((a) => a.slot === k && !a.video);
  // Publicidade das empresas: só com imagem, e de hora a hora passa a vez às seguintes.
  const co: Poster[] = turn(ads.filter((b) => !!b.image), 10, hour).map((b) => ({ id: b.id, image: bannerSrc(b), title: b.title, subtitle: b.subtitle, cta: b.buttonLabel, tone: 'navy', onClick: () => adGo(b) }));
  const defaults: Poster[] = [
    { id: 'd2', image: null, tone: 'blue', photo: '/kwanza-fotos/frescos.webp', title: 'Vende sem stock', subtitle: 'Partilha a tua ligação e recebe comissão por cada venda.', cta: buyer ? 'Ser associado' : 'Ir para o mercado', onClick: () => go(buyer ? { n: 'register' } : { n: 'market' }) },
    { id: 'd3', image: null, tone: 'wine', photo: '/kwanza-fotos/calcado.webp', title: 'Promoções das lojas', subtitle: 'Produtos com desconto.', cta: 'Ver promoções', onClick: () => go({ n: 'search', s: { q: '', promo: true } }) },
  ];
  // Primeiro os do LPS Kwanza, depois os das empresas; os de origem só quando há poucos.
  const main = [...slot('MAIN').map(poster), ...co.slice(0, 8)];
  // Carrossel de publicidade: SÓ produtos, vídeos e imagens de vendas — nunca fotografias de cidades.
  const base = main.length >= 2 ? main : [...main, ...defaults.slice(0, promos.length ? 2 : 1)];
  // 1.º cartaz: MONTRA com produtos reais que têm fotografia (muda de hora a hora).
  const withPhoto = useMemo(() => turn(mixed(list.filter(hasPhoto)), 4, hour), [list, hour]);
  const showcase: Poster | null = withPhoto.length >= 2 ? {
    id: 'showcase', image: null, tone: 'show', title: 'Novidades nas lojas',
    subtitle: 'Produtos com fotografia, prontos a comprar e a partilhar.', cta: 'Ver produtos',
    shots: withPhoto.map((p) => ({ img: p.imageUrl as string, name: p.name, price: kz(p.grossPrice) })),
    onClick: all,
  } : null;
  const posters = showcase ? [showcase, ...base] : base;
  // OFERTA DA HORA: descontos com fotografia, um de cada vez (sem descontos → um destaque com fotografia).
  const deal = useMemo(() => {
    const pics = mixed(list.filter((p) => hasPhoto(p) && p.inStock));
    const cut = pics.filter((p) => off(p.listing) > 0);
    return turn(cut.length ? cut : pics, 1, hour)[0] ?? null;
  }, [list, hour]);
  const mids = [...slot('MID').map(poster), ...co.slice(8, 10)];
  // Publicidade e tutoriais em vídeo: TODOS os ativos da posição VIDEO (guardados no R2),
  // em carrossel automático (sem botão de play).
  const reel = own.filter((a) => !!a.video).map((a) => ({
    id: a.id, video: a.video as string, poster: a.image ? adSrc(a.image) : null, title: a.title, subtitle: a.subtitle,
    cta: a.buttonLabel || (a.link ? 'Saber mais' : (buyer ? 'Criar conta grátis' : 'Ir para o mercado')),
    onCta: a.link ? follow(a) : () => go(buyer ? { n: 'register' } : { n: 'market' }),
  }));
  const hero: HeroSlide[] = slot('HERO').map((a) => ({ id: a.id, image: a.image ? adSrc(a.image) : null, caption: a.title }));
  const catItems = [
    ...cats.slice(0, 12).map(([name, c]) => ({ name, n: c.n, pic: <Pic p={c.img} /> as React.ReactNode })),
    ...(cats.length < 6 ? BASE_CATS.filter(([n]) => !cats.some(([c]) => c === n)).slice(0, 12 - cats.length).map(([name, bg, fg, d]) => ({ name, n: 0, pic: <i className="kk-emoji" style={{ background: bg, color: fg }}><CatIcon d={d} /></i> as React.ReactNode })) : []),
  ];
  const pickCat = (name: string) => go({ n: 'search', s: cats.some(([c]) => c === name) ? { q: '', cat: name } : { q: name } });
  return (
    <div className="kk-wrap kv-page">
      <HeroSearch slides={hero.length ? hero : PHOTOS} cats={cats.map(([n]) => n)} popular={cats.slice(0, 5).map(([n]) => n)} onSearch={(q, cat) => go({ n: 'search', s: { q, cat } })} onType={onType} lens={lens} />
      {/* Publicidade: cartazes e vídeos num só carrossel (imagens → vídeos → repete) */}
      <AdStage posters={posters} videos={reel} />
      {deal ? <DealOfDay p={deal} left={[mm, ss]} onOpen={() => { const [c, pc, a] = deal.code.split('::'); go({ n: 'product', c, p: pc, a }); }} onMore={() => go({ n: 'search', s: { q: '', promo: true } })} /> : null}
      <section className="kv-sec kw-reveal"><CatStrip items={catItems} onPick={pickCat} /></section>
      {products === null ? <Skeleton /> : !list.length ? <div className="kk-empty">Ainda sem produtos no marketplace</div> : (
        <>
          {forYou.length >= 2 ? <section className="kv-sec kw-reveal"><SecHead icon={P.heart} title="Para si" sub={likes.slice(0, 3).join(' · ')} more={() => go({ n: 'search', s: { q: '', cat: forYou[0].category ?? undefined } })} /><KShelf items={forYou} render={(p) => card(p)} /></section> : null}
          <section className="kv-sec kw-reveal"><SecHead icon={P.star} title="Em destaque" sub="Mais procurados" more={all} /><KShelf items={top} render={(p) => card(p, true)} /></section>
          <section className="kv-sec kw-reveal kv-near-sec">
            <header className="kv-sec-h"><div><h2><I d={P.pin} size={17} />Perto de si</h2>{geo.on && ctx.pos ? <small>{near.length ? `${distinct(near)} produtos até 30 km` : 'Sem lojas até 30 km'}</small> : null}</div>
              <button type="button" className={`kv-near${geo.on ? ' on' : ''}`} aria-pressed={geo.on} aria-label={geo.on ? 'Desligar a localização' : 'Usar a minha localização'} disabled={geo.busy} onClick={() => setNearMe(!geo.on)}><I d={P.pin} size={15} />{geo.busy ? 'A localizar…' : geo.on ? 'Ligada' : geo.denied ? 'Bloqueada' : 'Ativar'}</button>
            </header>
            {near.length ? <KShelf items={near} render={(p) => card(p)} /> : null}
          </section>
          {mids.length ? <div className="kv-mids">{mids.map((p) => <PosterCard key={p.id} p={p} />)}</div> : null}
          <section className="kv-sec kw-reveal">
            <SecHead icon={P.bolt} title={promos.length >= 4 ? 'Promoções' : 'Escolhas da hora'} sub={promos.length >= 4 ? 'Preços reduzidos pelas lojas' : undefined} more={() => go({ n: 'search', s: promos.length >= 4 ? { q: '', promo: true } : { q: '' } })} />
            {promos.length >= 4 ? null : <p className="kv-count">Muda em <b>{mm}</b> : <b>{ss}</b></p>}
            <KShelf items={promos.length >= 4 ? promos : picks} render={(p) => card(p)} />
          </section>
          <section className="kv-sec kw-reveal"><SecHead icon={P.bag} title="Lojas em destaque" sub="Empresas no LPS Kwanza" /><Shops items={companies.slice(0, 12).map((c) => ({ ...c, logo: `${API_URL}/kwanza/media/c/${encodeURIComponent(c.code)}` }))} onPick={(c) => go({ n: 'shop', c })} /></section>
          <section className="kv-sec"><SecHead icon={P.clock} title="Produtos recentes" sub="Publicados há menos tempo" more={all} />
            <div className="kk-grid">{recent.slice(0, shown).map((p) => <div key={p.code}>{card(p)}</div>)}</div>
            {shown < list.length ? <div ref={sentinel} className="kk-more-load"><KLoader overlay={false} /></div> : null}
          </section>
        </>
      )}
      <HowItWorks buyer={buyer} onStart={() => go(buyer ? { n: 'register' } : { n: 'market' })} />
    </div>
  );
}

/* ───────────── produto do marketplace ───────────── */
/** Produto aberto pela lista ou pela ligação de um associado (o cliente sem conta vê-o sempre). */
function ProductRoute({ route, list, sess, go, flash, card, products }: { route: { c: string; p: string; a?: string; q?: number }; list: Listing[] | null; sess: ReturnType<typeof session.get>; go(r: Route): void; flash(t: string): void; card(p: CatalogProduct): React.ReactNode; products: MP[] }) {
  const inList = list?.find((l) => l.companyCode === route.c && l.productCode === route.p && (route.a ? l.associate?.code === route.a.toUpperCase() : true)) ?? null;
  const [fetched, setFetched] = useState<Listing | null | undefined>(undefined);
  useEffect(() => {
    // O código do associado da ligação fica guardado (30 dias, o último clique ganha).
    if (route.a && /^[A-Za-z0-9]{6}$/.test(route.a)) { try { localStorage.setItem(`kw.ref.${route.c}.${route.p}`, JSON.stringify({ a: route.a.toUpperCase(), at: Date.now() })); } catch { /* sem armazenamento */ } }
    if (list === null || inList) return;
    kw.listing(route.c, route.p, route.a).then(setFetched).catch(() => setFetched(null));
  }, [list === null, !!inList]); // eslint-disable-line react-hooks/exhaustive-deps
  const l = inList ?? fetched ?? null;
  return <Product listing={l} loading={list === null || (!inList && fetched === undefined)} refCode={route.a?.toUpperCase()} qty={route.q} sess={sess} go={go} flash={flash} card={card} products={products} />;
}
const savedRef = (c: string, p: string): string | null => {
  try { const v = JSON.parse(localStorage.getItem(`kw.ref.${c}.${p}`) || 'null') as { a: string; at: number } | null; return v && Date.now() - v.at < 30 * 86400000 ? v.a : null; } catch { return null; }
};
const PAY_ICONS: Array<[string, string]> = [[P.card, 'Numerário na entrega'], [P.box, 'Transferência'], [P.phone, 'Multicaixa Express'], [P.doc, 'Referência']];

function Product({ listing: l, loading, refCode, qty, sess, go, flash, card, products }: { listing: Listing | null; loading: boolean; refCode?: string; qty?: number; sess: ReturnType<typeof session.get>; go(r: Route): void; flash(t: string): void; card(p: CatalogProduct): React.ReactNode; products: MP[] }) {
  const [img, setImg] = useState(0);
  const swipe = useRef<number | null>(null);
  const [aff, setAff] = useState<Affiliation | null | undefined>(undefined);
  const [mk, setMk] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [sharing, setSharing] = useState<ShareItem[] | null>(null);
  const viewed = useRef(false);
  useEffect(() => { if (l && !viewed.current) { viewed.current = true; void kw.view(l.companyCode, l.productCode).catch(() => undefined); track('VIEW', l); } }, [l]);
  const rctx = useRankCtx(useLikes());
  useEffect(() => {
    if (!sess || !l) { setAff(null); return; }
    kw.affiliations(sess.token).then((r) => { const f = r.find((x) => x.companyCode === l.companyCode && x.productCode === l.productCode) ?? null; setAff(f); setMk(f?.markupPct ? String(f.markupPct) : ''); }).catch(() => setAff(null));
  }, [sess?.token, l?.companyCode, l?.productCode]); // eslint-disable-line react-hooks/exhaustive-deps
  if (loading) return <KLoader overlay={false} />;
  if (!l) return <div className="kk-page"><div className="kk-wrap kk-empty">Produto indisponível</div></div>;
  const pics = [l.imageUrl, ...l.gallery].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
  // Publicação de um associado: o cliente compra pela ligação dele (comissão e preço próprio atribuídos).
  const post = l.associate ? l : null;
  // A compra faz-se aqui no LPS Kwanza, com o associado que trouxe o cliente.
  const assocCode = post?.associate?.code ?? refCode ?? savedRef(l.companyCode, l.productCode);
  const mine = !!sess && assocCode === sess.associate.code;
  // Publicação de OUTRO associado: o associado com sessão vê e compra, mas não a edita (cada um edita só a sua).
  const othersPost = !!post && !!sess && post.associate!.code !== sess.associate.code;
  const addToCart = (andGo: boolean) => { cart.add(l, qty && qty > 1 ? qty : 1, mine ? null : assocCode ?? null); track('CART', l); if (andGo) go({ n: 'cart' }); else flash('Adicionado ao carrinho'); };
  const yt = l.videoUrl ? /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/i.exec(l.videoUrl)?.[1] : undefined;
  const pct = aff?.status === 'APPROVED' ? aff.commissionPct : l.commissionPct;
  const link = sess ? shareLink(l.companyCode, l.productCode, sess.associate.code) : '';
  const self = toMP(l).code;
  // O mesmo produto noutras lojas ou noutros associados (melhor oferta primeiro: perto, avaliada, preço).
  const offers = otherOffers(products, { code: self, name: l.name }, rctx).slice(0, 12);
  const similar = products.filter((p) => p.code !== self && p.category && p.category === l.category && !offers.includes(p)).slice(0, 12);
  const fromStore = products.filter((p) => p.code !== self && p.listing.companyCode === l.companyCode && !similar.includes(p)).slice(0, 12);
  const join = async () => {
    if (!sess) { go({ n: 'register' }); return; }
    setBusy(true);
    try { const r = await kw.affiliate(sess.token, l.companyCode, l.productCode); flash(r.status === 'APPROVED' ? 'Associado a este produto' : 'Pedido de afiliação enviado'); const all = await kw.affiliations(sess.token); setAff(all.find((x) => x.companyCode === l.companyCode && x.productCode === l.productCode) ?? null); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Não foi possível'); } finally { setBusy(false); }
  };
  const saveMk = async () => { if (!sess) return; try { const r = await kw.markup(sess.token, l.companyCode, l.productCode, mk ? Number(mk) : null); setMk(r.markupPct ? String(r.markupPct) : ''); flash('Preço próprio guardado'); } catch (e) { flash(e instanceof ApiError ? e.message : 'Não foi possível'); } };
  const copy = async () => { track('SHARE', l); try { await navigator.clipboard.writeText(link); flash('Ligação copiada'); } catch { window.prompt('Copie:', link); } };
  const d = off(l);
  return (
    <div className="kk-page kk-pdp">
      <div className="kk-wrap">
        <div className="kk-pdp-top">
          <div className="kk-gal">
            {pics.length > 1 ? <div className="kk-thumbs">{pics.map((u, i) => <button key={u} className={i === img ? 'on' : ''} onMouseEnter={() => setImg(i)} onClick={() => setImg(i)} aria-label={`Imagem ${i + 1}`}><img src={u} alt="" loading="lazy" /></button>)}</div> : null}
            <div className="kk-gal-main" onTouchStart={(e) => { swipe.current = e.touches[0].clientX; }}
              onTouchEnd={(e) => { const x0 = swipe.current; swipe.current = null; if (x0 == null || pics.length < 2) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) setImg((i) => (i + (dx < 0 ? 1 : -1) + pics.length) % pics.length); }}>
              {pics.length ? <img src={pics[img] ?? pics[0]} alt={l.name} /> : <Pic p={toMP(l)} />}
              {pics.length > 1 ? <>
                <button type="button" className="kk-gal-nav prev" aria-label="Imagem anterior" onClick={() => setImg((i) => (i - 1 + pics.length) % pics.length)}><I d={P.back} size={18} /></button>
                <button type="button" className="kk-gal-nav next" aria-label="Imagem seguinte" onClick={() => setImg((i) => (i + 1) % pics.length)}><I d={P.next} size={18} /></button>
                <span className="kk-gal-dots">{pics.map((u, i) => <i key={u} className={i === img ? 'on' : ''} />)}</span>
                <span className="kk-gal-n">{img + 1}/{pics.length}</span>
              </> : null}
            </div>
          </div>
          <div className="kk-info">
            <h1>{l.name}</h1>
            <div className="kk-info-meta">
              <span className="kk-chip"><I d={P.bag} size={14} /> {l.companyName}</span>
              {l.views ? <span className="kk-chip"><I d={P.eye} size={14} /> {l.views}</span> : null}
              {l.sold ? <span className="kk-chip">{l.sold} vendidos</span> : null}
              {l.inStock ? <span className="kk-chip kk-stock"><I d={P.box} size={14} /> {l.stockQty && l.stockQty > 0 ? `${l.stockQty} em stock` : 'Disponível'}</span> : <span className="kk-chip kk-stock out">Esgotado</span>}
            </div>
            <div className="kk-offer">
              {d > 0 ? <div className="kk-offer-h">-{d}%</div> : null}
              <div className="kk-offer-b">{d > 0 && l.listPrice ? <s>{kz(l.listPrice)}</s> : null}<b>{kz(l.grossPrice)}</b></div>
            </div>
            {!post ? (aff?.status === 'APPROVED'
              ? <div className="kk-aff-on"><I d={P.check} size={16} /> Associado · comissão de até {kz(com(l, pct))}</div>
              : aff === null || aff?.status === 'REJECTED'
                ? <button className="kk-btn-aff big" onClick={() => void join()} disabled={busy}><I d={P.share} size={18} /> {l.affiliation === 'RESTRICTED' ? 'Solicitar afiliação' : 'Afiliar-me e vender'} · comissão de até {kz(com(l, pct))}</button>
                : null) : null}
            <div className="kk-sold-by"><I d={P.pin} size={18} /> Vendido por: <b>{l.companyName}</b></div>
            <div className="kk-paybox"><h3>Formas de pagamento</h3><div className="kk-payicons">{PAY_ICONS.map(([ic, t]) => <span key={t}><I d={ic} size={20} /><small>{t}</small></span>)}</div></div>
            {post ? <div className="kk-post-by"><span className="kk-avatar big">{post.associate!.photoUrl ? <img src={post.associate!.photoUrl} alt="" /> : <b>{post.associate!.name.slice(0, 1).toUpperCase()}</b>}</span><div><small>Publicado por</small><b>{post.associate!.name}</b></div></div> : null}
            {post?.caption ? <p className="kk-cap">{post.caption}</p> : null}
            <div className="kk-buy-desk">
              {l.inStock ? <div className="kk-buybtns"><button className="kk-btn-add" onClick={() => addToCart(false)}><I d={P.cart} size={18} /> Adicionar ao carrinho</button><button className="kk-btn-buy" onClick={() => addToCart(true)}>Comprar</button></div> : <span className="kw-pill kw-st-CANCELLED">Esgotado</span>}
            </div>
            {sess ? <button className="kk-ghost" onClick={() => go({ n: 'msgs', c: l.companyCode })}><I d={P.chat} size={16} /> Falar com a empresa</button> : null}
            {/* Ferramentas do associado (afiliação, ligação, preço próprio, publicação). */}
            {othersPost ? <button className="kk-ghost" onClick={() => go({ n: 'product', c: l.companyCode, p: l.productCode, a: sess!.associate.code })}><I d={P.share} size={16} /> Ver a minha publicação deste produto</button>
              : !sess && post ? null : aff?.status === 'APPROVED' ? (
              <div className="kk-aff">
                <div className="kk-aff-row"><span>Comissão</span><b>{pct}% · {kz(com(l, pct))}{aff.negotiated ? ' · negociada' : ''}</b></div>
                <div className="kw-aff-link"><input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Ligação de associado" /></div>
                <ShareBar link={link} text={`${l.name} — ${kz(l.grossPrice)}`} flash={flash} />
                <button type="button" className="kk-ghost" onClick={() => setSharing([{ companyCode: l.companyCode, productCode: l.productCode, name: l.name, price: l.grossPrice, imageUrl: (l.postImages?.[0] ?? l.imageUrl) || null, companyName: l.companyName, category: l.category }])}><I d={P.share} size={16} /> Partilhar com imagem</button>
                <div className="kk-aff-acts">
                  <button className="kk-ghost" onClick={() => setEditing(true)}><I d={P.share} size={16} /> {aff.published ? 'Editar publicação' : 'Publicar no marketplace'}</button>
                </div>
                {l.allowMarkup ? <div className="kk-aff-mk"><label className="kw-f"><span>Preço próprio: de 0% a +{l.maxMarkupPct ?? 100}% (até {kz(Math.floor((l.basePrice ?? l.grossPrice) * (1 + (pct + (l.maxMarkupPct ?? 100)) / 100) * 100) / 100)})</span><input inputMode="decimal" value={mk} onChange={(e) => setMk(e.target.value.replace(/[^\d.]/g, ''))} /></label><button className="kk-ghost" onClick={() => void saveMk()}>Guardar</button></div> : null}
                {l.materials.length ? <div className="kw-mats"><b>Materiais de divulgação</b>{l.materials.map((m, i) => <a key={m} href={m} target="_blank" rel="noopener noreferrer"><I d={P.doc} size={14} /> Material {i + 1}</a>)}</div> : null}
              </div>
            ) : aff?.status === 'PENDING' ? <span className="kw-pill kw-st-PENDING">Pedido de afiliação em análise</span>
              : aff?.status === 'REJECTED' ? <span className="kw-pill kw-st-CANCELLED">Afiliação recusada</span>
              : l.affiliation === 'RESTRICTED' ? <span className="kk-card-restr"><I d={P.close} size={13} /> Afiliação Restrita</span> : null}
          </div>
        </div>
        {l.category || l.description || l.videoUrl || pics.length > 1 ? <section className="kk-box"><header className="kk-box-h"><h2>Detalhes</h2></header>
          <div className={`kk-desc${more ? ' open' : ''}`}>
            {l.category ? <p className="kk-desc-k"><span>Categoria:</span> {l.category}</p> : null}
            {l.description ? <p>{l.description}</p> : null}
            {l.videoUrl ? (yt ? <div className="kw-video"><iframe src={`https://www.youtube-nocookie.com/embed/${yt}`} title="Vídeo do produto" loading="lazy" allow="accelerometer; encrypted-media; picture-in-picture" allowFullScreen /></div>
              : <a className="kk-ghost" href={l.videoUrl} target="_blank" rel="noopener noreferrer"><I d={P.eye} size={16} /> Ver vídeo</a>) : null}
            {pics.slice(1, 4).map((u) => <img key={u} src={u} alt="" loading="lazy" className="kk-desc-img" />)}
          </div>
          {(l.description?.length ?? 0) > 280 || pics.length > 1 ? <div className="kk-desc-more"><button onClick={() => setMore((m) => !m)}>{more ? 'Ver menos' : 'Ver mais'}</button></div> : null}
        </section> : null}
        <section className="kk-box"><header className="kk-box-h"><h2>Loja</h2></header>
          <div className="kk-store"><CompanyLogo code={l.companyCode} /><div><b>{l.companyName}</b><small>{distinct(products.filter((p) => p.listing.companyCode === l.companyCode))} produtos no LPS Kwanza</small></div>
            <button className="kk-more" onClick={() => go({ n: 'shop', c: l.companyCode })}>Ver todos desta loja <I d={P.next} size={14} /></button></div>
        </section>
        <ProductSocial l={l} flash={flash} />
        {offers.length ? <section className="kk-box"><header className="kk-box-h"><h2>Outras ofertas deste produto</h2><small className="kk-box-n">{offers.length} {offers.length === 1 ? 'oferta' : 'ofertas'}</small></header><div className="kk-grid">{offers.map((p) => <div key={p.code}>{card(p)}</div>)}</div></section> : null}
        {similar.length ? <section className="kk-box"><header className="kk-box-h"><h2>Produtos similares</h2>{l.category ? <button className="kk-more" onClick={() => go({ n: 'search', s: { q: '', cat: l.category! } })}>Ver todos em {l.category} <I d={P.next} size={14} /></button> : null}</header><div className="kk-grid">{similar.map((p) => <div key={p.code}>{card(p)}</div>)}</div></section> : null}
        {fromStore.length ? <section className="kk-box"><header className="kk-box-h"><h2>Mais de {l.companyName}</h2><button className="kk-more" onClick={() => go({ n: 'shop', c: l.companyCode })}>Ver todos desta loja <I d={P.next} size={14} /></button></header><div className="kk-grid">{fromStore.map((p) => <div key={p.code}>{card(p)}</div>)}</div></section> : null}
      </div>
      {l.inStock ? (
        <div className="kk-buybar"><div className="kk-wrap kk-buybar-in">
          <b className="kk-buybar-price">{kz(l.grossPrice)}</b>
          <div className="kk-buybtns"><button className="kk-btn-add" onClick={() => addToCart(false)}><I d={P.cart} size={18} /> Adicionar ao carrinho</button><button className="kk-btn-buy" onClick={() => addToCart(true)}>Comprar</button></div>
        </div></div>
      ) : null}
      {sharing && sess ? <ShareDialog token={sess.token} items={sharing} flash={flash} onClose={() => setSharing(null)} /> : null}
      {editing && aff && sess && !othersPost ? <PostEditor token={sess.token} a={aff} onClose={() => setEditing(false)} onSaved={(m) => { setEditing(false); flash(m); void kw.affiliations(sess.token).then((r) => setAff(r.find((x) => x.companyCode === l.companyCode && x.productCode === l.productCode) ?? null)); }} /> : null}
    </div>
  );
}

/* ───────────── entrar / criar conta / recuperar ───────────── */
function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useAuthFit(ref);
  return <div className="kv-auth" ref={ref}><h1>{title}</h1><div className="kw-auth-card">{children}</div></div>;
}
function Login({ onDone, go }: { onDone(): void; go(r: Route): void }) {
  const [login, setLogin] = useState(() => { try { return localStorage.getItem('kw.remember_login') ?? ''; } catch { return ''; } }); const [pw, setPw] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  const [ask, setAsk] = useState<CodeAsk | null>(null); const [code, setCode] = useState('');
  // Conta existente ainda sem Google: entra uma vez com a senha e a conta Google fica ligada.
  const [link, setLink] = useState<{ credential: string; email: string } | null>(null);
  const send = async (resend = false) => {
    setErr(null); setBusy(true);
    try { if (remember) localStorage.setItem('kw.remember_login', login.trim()); else localStorage.removeItem('kw.remember_login'); } catch { /* */ }
    try {
      const s = await kw.login({ login, password: pw, twoFaCode: !resend && ask ? code : undefined, twoFaResend: resend || undefined });
      // Veio de «Entrar com Google» numa conta ainda sem Google: fica ligada (o e-mail fica confirmado).
      if (link) await kw.googleLink(s.token, link.credential).catch(() => undefined);
      session.set(s, remember); onDone();
    }
    catch (er) { const a = codeAsk(er); if (a) { setAsk(a); setCode(''); } else setErr(er instanceof ApiError ? er.message : 'Não foi possível entrar.'); }
    finally { setBusy(false); }
  };
  const submit = async (e: React.FormEvent) => { e.preventDefault(); await send(); };
  // Google: entra o associado com esse e-mail; sem conta, o registo abre já com o nome e o e-mail.
  const withGoogle = async (credential: string) => {
    setErr(null); setBusy(true);
    try {
      const r = await kw.google({ credential });
      if ('needsRegister' in r) { try { sessionStorage.setItem('kw.google', JSON.stringify({ email: r.email, name: r.name, credential })); } catch { /* */ } go({ n: 'register' }); return; }
      if ('needsLink' in r) { setLink({ credential, email: r.email }); setLogin(r.email); return; }
      session.set(r, remember); onDone();
    } catch (er) { setErr(codeAsk(er) ? 'Esta conta tem verificação em 2 passos: entre com o telefone ou email e a senha.' : er instanceof ApiError ? er.message : 'Não foi possível entrar com Google.'); }
    finally { setBusy(false); }
  };
  return (
    <AuthCard title="Entrar">
      {googleOn && !link ? <div className="kw-google-row"><GoogleKw onCredential={(c) => void withGoogle(c)} text="signin_with" /><div className="kw-or"><span>ou</span></div></div> : null}
      {link ? <div className="kw-google-ok"><I d={P.shield} size={14} /> {link.email} · senha para ligar a conta Google</div> : null}
      <form className="kw-auth-form" onSubmit={(e) => void submit(e)}>
        <label className="kw-f"><span>Telefone ou email</span><input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" inputMode="email" placeholder="9XX XXX XXX ou email" /></label>
        <label className="kw-f"><span>Senha</span><PassField value={pw} onChange={setPw} autoComplete="current-password" /></label>
        {ask ? <CodeBox ask={ask} code={code} setCode={setCode} busy={busy} onResend={() => void send(true)} onEnter={() => void send()} /> : null}
        <label className="kw-remember"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Lembrar-me</label>
        {err ? <div className="kw-err" role="alert">{err}</div> : null}
        <button className="kw-btn kw-btn-primary kw-block" disabled={busy || (!!ask && code.length !== askLen(ask))}>{busy ? 'Um momento…' : ask ? 'Confirmar código' : 'Entrar'}</button>
        <div className="kw-auth-links"><span>Esqueceu a senha? <button type="button" className="kw-link" onClick={() => go({ n: 'recover' })}>Recuperar</button></span><span>Não tem conta? <button type="button" className="kw-link" onClick={() => go({ n: 'register' })}>Criar conta</button></span></div>
      </form>
    </AuthCard>
  );
}
/** Cópia JPEG reduzida (lado maior ≤ max px) abaixo de `limit` bytes, para a leitura automática do documento. */
function shrinkJpeg(img: HTMLImageElement, max: number, limit: number): string | null {
  let side = max;
  for (let i = 0; i < 6; i++) {
    const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = cv.getContext('2d'); if (!ctx) return null;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
    for (const q of [0.8, 0.7, 0.6]) { const u = cv.toDataURL('image/jpeg', q); if (u.length * 0.75 <= limit) return u; }
    side = Math.round(side * 0.8);
  }
  return null;
}
/**
 * PDF do documento → fotografia da 1.ª página (JPEG): os modelos de visão da IA leem imagens, não PDF.
 * O PDF original continua a ser guardado; esta imagem serve só para a IA comparar com as Finanças.
 */
type PdfJs = typeof import('pdfjs-dist');
let pdfjsP: Promise<PdfJs> | null = null;
const loadPdfJs = (): Promise<PdfJs> => (pdfjsP ??= Promise.all([
  import('pdfjs-dist/legacy/build/pdf') as unknown as Promise<PdfJs>,
  import('pdfjs-dist/legacy/build/pdf.worker.min.js?url'),
]).then(([lib, w]) => { lib.GlobalWorkerOptions.workerSrc = (w as { default: string }).default; return lib; })
  .catch((e) => { pdfjsP = null; throw e; }));
async function pdfFirstPage(file: File): Promise<HTMLImageElement> {
  const lib = await loadPdfJs();
  // isEvalSupported: false — mitigação oficial da CVE-2024-4367 (fontes de PDF maliciosas a correr JS).
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const v0 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(4, 1800 / Math.max(v0.width, v0.height)) });
  const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
  const ctx = cv.getContext('2d'); if (!ctx) throw new Error('canvas');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  void doc.destroy();
  const img = new Image(); img.src = cv.toDataURL('image/jpeg', 0.92); await img.decode();
  return img;
}
/** Regra de preenchimento com estado em tempo real (cinzento → verde ✓ / vermelho). */
function Rule({ ok, touched, children }: { ok: boolean; touched: boolean; children: React.ReactNode }) {
  return <small className={`kv-rule${ok ? ' ok' : touched ? ' bad' : ''}`} aria-live="polite"><I d={ok ? P.check : touched ? P.close : P.info} size={13} />{children}</small>;
}
function Register({ onDone, go, cats }: { onDone(): void; go(r: Route): void; cats: string[] }) {
  const [f, setF] = useState({ nif: '', name: '', phone: '', email: '', password: '', password2: '', province: '', municipality: '' });
  const [likes, setLikes] = useState<string[]>([]);
  const toggleLike = (c: string) => setLikes((x) => (x.includes(c) ? x.filter((y) => y !== c) : [...x, c]));
  const [nifOk, setNifOk] = useState<{ name: string } | null>(null);
  // Ecrã de verificação (0–100 %): NIF nas Finanças e documento + criação da conta.
  const [vp, setVp] = useState<{ kind: 'nif' | 'doc'; state: VerifyState } | null>(null);
  const pendingSession = useRef<Parameters<typeof session.set>[0] | null>(null);
  const [nifBusy, setNifBusy] = useState(false);
  const [nifErr, setNifErr] = useState<string | null>(null);
  const [nifDown, setNifDown] = useState(false);
  const [doc, setDoc] = useState<{ url: string; name: string; pdf: boolean; ai?: string } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  // Termo de responsabilidade: tem de o abrir (ver) e marcar «Li e aceito» para o botão «Criar conta» ficar activo.
  const terms = useTerms();
  const STEPS = ['Identificação', 'Contacto e senha', 'Onde está e o que procura'];
  // Vindo de «Entrar com Google» (sem conta): nome e e-mail já preenchidos.
  const [gmail, setGmail] = useState<{ email: string; credential: string } | null>(null);
  const fromGoogle = (g: { email: string; name: string; credential: string }) => { setGmail({ email: g.email, credential: g.credential }); setF((x) => ({ ...x, email: g.email, name: x.name || g.name })); };
  useEffect(() => {
    try { const raw = sessionStorage.getItem('kw.google'); if (raw) { sessionStorage.removeItem('kw.google'); fromGoogle(JSON.parse(raw) as { email: string; name: string; credential: string }); } } catch { /* */ }
  }, []);
  const googleReg = async (credential: string) => {
    setErr(null);
    try {
      const r = await kw.google({ credential });
      if ('needsRegister' in r) fromGoogle({ ...r, credential });
      else if ('needsLink' in r) setErr('Já existe uma conta com este e-mail: entre com a senha.');
      else { session.set(r); onDone(); }
    } catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível usar a conta Google.'); }
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const checkNif = async () => {
    const v = f.nif.replace(/[\s.-]+/g, '');
    setNifErr(null);
    if (!/^[A-Za-z0-9]{6,15}$/.test(v)) { setNifErr('Escreva o NIF completo (pelo menos 6 caracteres, sem espaços).'); return; }
    setNifBusy(true); setVp({ kind: 'nif', state: { status: 'run' } });
    try {
      const r = await kw.nif(v);
      if (r.found) { setNifOk({ name: r.name }); setF((x) => ({ ...x, nif: r.nif, name: r.name, email: x.email || r.email || '' })); setVp({ kind: 'nif', state: { status: 'ok', text: 'NIF confirmado' } }); }
      // Finanças fora do ar: não é erro da pessoa → fecha o ecrã de progresso e segue com o nome escrito (confirmação automática depois).
      else if (r.reason === 'UNAVAILABLE') { setNifDown(true); setVp(null); }
      else { setNifErr(r.message); setNifDown(false); setVp({ kind: 'nif', state: { status: 'fail', text: r.message } }); }
    } catch { setNifDown(true); setVp(null); }
    finally { setNifBusy(false); }
  };
  const undoNif = () => { setNifOk(null); setF((x) => ({ ...x, name: '' })); setNifErr(null); };
  const pdfAi = useRef<Promise<string | undefined> | null>(null);
  const pickDoc = (file: File | undefined) => {
    setErr(null);
    if (!file) return;
    if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.type)) { setErr('Escolha uma fotografia (JPEG, PNG, WebP) ou um PDF.'); return; }
    const pdf = file.type === 'application/pdf';
    if (pdf && file.size > 5 * 1024 * 1024) { setErr('O PDF passa de 5 MB.'); return; }
    const rd = new FileReader();
    rd.onload = () => {
      const url = String(rd.result);
      if (pdf) {
        setDoc({ url, name: file.name, pdf });
        // A IA lê a 1.ª página como fotografia (sem isto o PDF não podia ser comparado com as Finanças).
        pdfAi.current = pdfFirstPage(file).then((img) => {
          const ai = shrinkJpeg(img, 1280, 170_000) ?? undefined;
          if (ai) setDoc((d) => (d && d.url === url ? { ...d, ai } : d));
          else throw new Error('pdf');
          return ai;
        }).catch(() => {
          // PDF protegido/corrompido: avisa já e pede uma fotografia (a IA precisa de ver o documento).
          setDoc((d) => (d && d.url === url ? null : d));
          setErr('Não conseguimos ler este PDF. Envie uma fotografia nítida da frente do documento.');
          return undefined;
        });
        return;
      }
      const img = new Image();
      img.onload = () => {
        const ai = shrinkJpeg(img, 1280, 170_000);
        if (file.size <= 4 * 1024 * 1024) { setDoc({ url, name: file.name, pdf, ai: ai ?? undefined }); return; }
        // Fotografia grande: reduz para 2400 px em JPEG (como o dabanda)
        const k = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
        const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
        const ctx = cv.getContext('2d'); if (!ctx) { setErr('Não foi possível ler a fotografia.'); return; }
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
        const out = cv.toDataURL('image/jpeg', 0.85);
        if (out.length * 0.75 > 5 * 1024 * 1024) { setErr('A fotografia passa de 5 MB.'); return; }
        setDoc({ url: out, name: file.name.replace(/\.[^.]+$/, '.jpg'), pdf: false, ai: ai ?? undefined });
      };
      img.onerror = () => setErr('Não foi possível ler a fotografia.');
      img.src = url;
    };
    rd.readAsDataURL(file);
  };
  const next = () => {
    setErr(null);
    if (step === 1) {
      if (!nifOk && !nifDown) { setErr('Confirme o NIF nas Finanças.'); return; }
      if (f.name.trim().length < 3) { setErr('Indique o nome completo.'); return; }
      if (!doc) { setErr('Envie a fotografia ou o PDF do documento de identidade.'); return; }
      setStep(2); return;
    }
    if (!/^9\d{8}$/.test(f.phone.replace(/\D/g, ''))) { setErr('Telemóvel: 9 dígitos, começa por 9.'); return; }
    if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) { setErr('Email inválido.'); return; }
    if (f.password.length < 6) { setErr('A senha tem de ter pelo menos 6 caracteres.'); return; }
    if (f.password !== f.password2) { setErr('As senhas não coincidem.'); return; }
    setStep(3);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step < 3) { next(); return; }
    if (!terms.ok) return;
    setErr(null); setBusy(true); setVp({ kind: 'doc', state: { status: 'run' } });
    const fail = (t: string) => { setErr(t); setVp({ kind: 'doc', state: { status: 'fail', text: t } }); };
    try {
      // PDF: espera pela fotografia da 1.ª página (a IA compara-a com os dados das Finanças).
      const ai = doc!.ai ?? (doc!.pdf && pdfAi.current ? await pdfAi.current : undefined);
      if (doc!.pdf && !ai) { fail('Não conseguimos ler este PDF. Envie uma fotografia nítida da frente do documento.'); setBusy(false); return; }
      // A conta só entra depois de o ecrã mostrar 100 % (ver onClose do VerifyProgress).
      pendingSession.current = (await kw.register({ name: f.name.trim(), phone: f.phone.replace(/\D/g, ''), email: f.email || undefined, password: f.password, taxId: f.nif.replace(/[\s.-]+/g, ''), province: f.province || undefined, municipality: f.municipality.trim() || undefined, interests: likes, document: doc!.url, documentAi: ai, acceptTerms: true, termsVersion: KW_TERMS_VERSION, googleCredential: gmail && f.email.trim().toLowerCase() === gmail.email ? gmail.credential : undefined }));
      session.save(pendingSession.current); // conta criada: a sessão fica já gravada (mesmo que feche a página agora)
      setVp({ kind: 'doc', state: { status: 'ok', text: 'Documento confirmado — conta criada' } });
    } catch (er) { fail(er instanceof ApiError ? er.message : 'Não foi possível criar a conta.'); }
    finally { setBusy(false); }
  };
  return (
    <>
    <AuthCard title="Criar conta">
      {vp ? <VerifyProgress
        title={vp.kind === 'nif' ? 'A confirmar o NIF nas Finanças' : 'A verificar o seu documento'}
        stages={vp.kind === 'nif' ? ['A contactar as Finanças (AGT)', 'A confirmar o NIF', 'A obter o nome oficial'] : ['A preparar o documento', 'A ler o documento com IA', 'A comparar com os dados das Finanças', 'A criar a sua conta']}
        expectMs={vp.kind === 'nif' ? 5_000 : 14_000}
        state={vp.state}
        onClose={() => { const s0 = pendingSession.current; pendingSession.current = null; setVp(null); if (s0) { session.set(s0); onDone(); } }}
      /> : null}
      <form className="kw-auth-form kv-reg" onSubmit={(e) => void submit(e)} noValidate>
        <div className="kv-steps3" aria-label={`Passo ${step} de 3`}><span>Passo {step} de 3</span><b>{STEPS[step - 1]}</b><span className="kv-steps3-bar">{[1, 2, 3].map((i) => <i key={i} className={i <= step ? 'on' : ''} />)}</span></div>
        {step === 1 ? (
          <div className="kv-step" key="1">
            {googleOn && !gmail ? <div className="kw-google-row"><GoogleKw onCredential={(c) => void googleReg(c)} text="signup_with" /><div className="kw-or"><span>ou</span></div></div> : null}
            {gmail ? <div className="kw-google-ok"><I d={P.check} size={14} /> {gmail.email}</div> : null}
            <h2 className="kv-reg-t">Dados de quem se associa</h2>
            <label className="kw-f"><span>NIF</span>
              <span className="kv-nif"><input value={f.nif} onChange={(e) => { setNifErr(null); setF({ ...f, nif: e.target.value }); }} readOnly={!!nifOk} inputMode="text" autoComplete="off" placeholder="Ex.: 5417123456 ou o nº do BI" aria-invalid={!!nifErr} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && !nifOk) { e.preventDefault(); void checkNif(); } }} />
                {nifOk ? null : <button type="button" className="kv-nif-btn" onClick={() => void checkNif()} disabled={nifBusy || !f.nif.trim()}>{nifBusy ? <><i className="kv-spin" aria-hidden="true" />A confirmar…</> : 'Confirmar'}</button>}
              </span>
            </label>
            {nifErr ? <div className="kv-field-err" role="alert">{nifErr}</div> : null}
            {nifOk ? (
              <div className="kv-nif-ok" role="status">
                <span className="kv-nif-ico" aria-hidden="true"><I d={P.check} size={16} /></span>
                <div><small>NIF confirmado nas Finanças</small><b>{nifOk.name}</b><button type="button" className="kw-link" onClick={undoNif}>Não é este? Alterar o NIF</button></div>
              </div>
            ) : nifDown ? (
              <>
                <div className="kv-nif-wait" role="status">
                  <span className="kv-nif-ico" aria-hidden="true"><I d={P.clock} size={16} /></span>
                  <div><small>Finanças (AGT) temporariamente fora do ar</small><b>Pode continuar</b><span>Escreva o nome como está no documento. Confirmamos o NIF automaticamente assim que as Finanças voltarem.</span></div>
                </div>
                <label className="kw-f"><span>Nome completo</span><input value={f.name} onChange={set('name')} autoComplete="name" /></label>
              </>
            ) : null}
            <div className="kw-f"><span>Documento de identidade</span>
              <label className={`kv-upload${doc ? ' has' : ''}`}>
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.pdf" onChange={(e) => { pickDoc(e.target.files?.[0]); e.target.value = ''; }} />
                {doc && !doc.pdf ? <img src={doc.url} alt="" /> : <span className="kv-upload-ico" aria-hidden="true">{doc ? <b>PDF</b> : <I d={P.doc} size={22} />}</span>}
                <span className="kv-upload-txt"><strong>{doc ? doc.name : 'Tirar fotografia ou escolher ficheiro'}</strong><span>{doc ? 'Trocar' : 'BI ou passaporte · fotografia ou PDF até 5 MB'}</span></span>
              </label>
              {doc ? <button type="button" className="kw-link kv-upload-rm" onClick={() => setDoc(null)}>Retirar documento</button> : null}
            </div>
          </div>
        ) : step === 2 ? (
          <div className="kv-step" key="2">
            <h2 className="kv-reg-t">Contacto e senha</h2>
            <label className="kw-f"><span>Número de telemóvel</span><span className="kv-tel"><em>+244</em><input value={f.phone} onChange={set('phone')} inputMode="tel" autoComplete="tel-national" placeholder="9XX XXX XXX" autoFocus /></span></label>
            <Rule ok={/^9\d{8}$/.test(f.phone.replace(/\D/g, ''))} touched={!!f.phone}>9 dígitos, começa por 9</Rule>
            <label className="kw-f"><span>Email</span><input type="email" value={f.email} onChange={set('email')} autoComplete="email" /></label>
            <label className="kw-f"><span>Criar senha</span><PassField value={f.password} onChange={(v) => setF({ ...f, password: v })} autoComplete="new-password" /></label>
            <Rule ok={f.password.length >= 6} touched={!!f.password}>Pelo menos 6 caracteres</Rule>
            <label className="kw-f"><span>Repetir a senha</span><PassField value={f.password2} onChange={(v) => setF({ ...f, password2: v })} autoComplete="new-password" /></label>
            <Rule ok={!!f.password2 && f.password === f.password2} touched={!!f.password2}>{f.password2 && f.password !== f.password2 ? 'As senhas não coincidem' : 'As duas senhas são iguais'}</Rule>
          </div>
        ) : (
          <div className="kv-step" key="3">
            <h2 className="kv-reg-t">Onde está e o que procura?</h2>
            <div className="kv-two">
              <label className="kw-f"><span>Província</span>
                <select value={f.province} onChange={set('province')} autoFocus><option value="">Escolher…</option>{KW_PROVINCES.map((x) => <option key={x}>{x}</option>)}</select>
              </label>
              <label className="kw-f"><span>Município</span><input value={f.municipality} onChange={set('municipality')} autoComplete="address-level2" disabled={!f.province} /></label>
            </div>
            {cats.length ? (
              <fieldset className="kv-likes">
                <legend>Que produtos lhe interessam? <small>Opcional</small></legend>
                <div className="kv-likes-act"><button type="button" className="kw-link" onClick={() => setLikes(cats)}>Todas</button><button type="button" className="kw-link" onClick={() => setLikes([])}>Limpar</button></div>
                <div className="kv-chips">{cats.map((c) => <label key={c} className={`kv-chip${likes.includes(c) ? ' on' : ''}`}><input type="checkbox" checked={likes.includes(c)} onChange={() => toggleLike(c)} /><span>{c}</span></label>)}</div>
              </fieldset>
            ) : null}
            <div className="kv-reg-sum">
              <span><small>Nome</small><b>{f.name}</b>{nifOk ? <em><I d={P.check} size={12} />Finanças</em> : null}</span>
              <span><small>Telemóvel</small><b>+244 {f.phone}</b></span>
              <span><small>Documento</small><b>{doc ? doc.name : '—'}</b></span>
            </div>
            <TermsCheck id="kv-terms-ok" terms={terms} />
          </div>
        )}
        {err ? <div className="kw-err" role="alert">{err}</div> : null}
        <div className="kv-auth-act">
          {step > 1 ? <button type="button" className="kv-back" onClick={() => { setErr(null); setStep((step - 1) as 1 | 2); }}><I d={P.back} size={15} /> Voltar</button> : null}
          <button className="kw-btn kw-btn-primary kw-block" disabled={busy || nifBusy || (step === 3 && !terms.ok)}>{busy ? (step === 3 ? 'A conferir o documento…' : 'Um momento…') : step < 3 ? <>Continuar <I d={P.next} size={15} /></> : 'Criar conta'}</button>
        </div>
        <div className="kw-auth-links"><span>Já tem conta? <button type="button" className="kw-link" onClick={() => go({ n: 'login' })}>Entrar</button></span></div>
      </form>
    </AuthCard>
    <TermsDialog open={terms.open} onClose={terms.close} />
    </>
  );
}
function Recover({ go, flash }: { go(r: Route): void; flash(t: string): void }) {
  const [login, setLogin] = useState(''); const [code, setCode] = useState(''); const [pw, setPw] = useState(''); const [step, setStep] = useState<1 | 2>(1); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [via, setVia] = useState<{ via: string | null; to: string | null; track?: string | null; sms?: boolean } | null>(null);
  const [ask, setAsk] = useState<CodeAsk | null>(null); const [tf, setTf] = useState('');
  // Estado real da mensagem por WhatsApp (webhook da Meta): enviada → entregue → lida, ou falhou.
  const [wa, setWa] = useState<{ status: string; error: string | null } | null>(null);
  const [waWait, setWaWait] = useState(false);
  useEffect(() => {
    setWa(null); setWaWait(false);
    const track = via?.track;
    if (!track) return;
    let stop = false; let timer = 0; const t0 = Date.now();
    const tick = async () => {
      if (stop) return;
      const r = await kw.deliveryStatus(track).catch(() => null);
      if (stop) return;
      if (r) setWa(r);
      if (r && ['DELIVERED', 'READ', 'FAILED'].includes(r.status)) return;
      if (Date.now() - t0 > 90_000) { setWaWait(true); return; }
      timer = window.setTimeout(() => void tick(), 3000);
    };
    timer = window.setTimeout(() => void tick(), 1500);
    return () => { stop = true; window.clearTimeout(timer); };
  }, [via]);
  // Por onde recebe o código: email ou WhatsApp do número da conta (se o WhatsApp não estiver ligado, segue por email).
  const [chan, setChan] = useState<'EMAIL' | 'WHATSAPP'>('EMAIL');
  const confirm = async (resend = false) => {
    setErr(null); setBusy(true);
    try { await kw.recoverConfirm({ login, code, password: pw, twoFaCode: !resend && ask ? tf : undefined, twoFaResend: resend || undefined }); flash('Senha alterada'); go({ n: 'login' }); }
    catch (er) { const a = codeAsk(er); if (a) { setAsk(a); setTf(''); } else setErr(er instanceof ApiError ? er.message : 'Não foi possível.'); }
    finally { setBusy(false); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step === 2) { await confirm(); return; }
    setErr(null); setBusy(true);
    try { const r = await kw.recover(login, chan); setVia({ via: r.via, to: r.to, track: r.track, sms: r.sms }); setStep(2); }
    catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível.'); } finally { setBusy(false); }
  };
  return (
    <AuthCard title="Recuperar a senha">
      <form className="kw-auth-form" onSubmit={(e) => void submit(e)}>
        <label className="kw-f"><span>Telefone ou email da conta</span><input value={login} onChange={(e) => setLogin(e.target.value)} disabled={step === 2} autoComplete="username" /></label>
        {step === 1 ? (
          <fieldset className="kw-chan"><legend>Receber o código por</legend>
            <label><input type="radio" name="kw-chan" checked={chan === 'EMAIL'} onChange={() => setChan('EMAIL')} /> Email</label>
            <label><input type="radio" name="kw-chan" checked={chan === 'WHATSAPP'} onChange={() => setChan('WHATSAPP')} /> WhatsApp</label>
          </fieldset>
        ) : null}
        {step === 2 ? (
          <>
            {wa?.status === 'FAILED' && !via?.sms
              ? <div className="kw-err" role="alert"><b>Mensagem não entregue no WhatsApp.</b> {wa.error ?? ''}</div>
              : <div className="kw-ok" role="status" aria-live="polite">{via?.via === 'WHATSAPP'
                ? `${wa?.status === 'READ' ? '✓✓ Código lido' : wa?.status === 'DELIVERED' ? '✓✓ Código entregue' : '✓ Código enviado'} por WhatsApp${via.to ? ` para ${via.to}` : ''}.${wa && ['DELIVERED', 'READ'].includes(wa.status) ? '' : waWait ? ' A Meta ainda não confirmou a entrega.' : via.track ? ' A confirmar a entrega…' : ''}`
                : `✓ Código enviado para o email ${via?.to ?? ''}. Veja também a pasta Spam/Promoções.`}{via?.sms ? ' Enviámos também por SMS para o telefone da conta.' : ''}</div>}
            <label className="kw-f"><span>{via?.via === 'WHATSAPP' ? 'Código recebido por WhatsApp' : 'Código recebido'}</span><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" /></label>
            <label className="kw-f"><span>Nova senha</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></label>
            {ask ? <CodeBox ask={ask} code={tf} setCode={setTf} busy={busy} onResend={() => void confirm(true)} onEnter={() => void confirm()} /> : null}
          </>
        ) : null}
        {step === 2 && !ask ? <ResendCode onResend={async () => { setErr(null); try { const r = await kw.recover(login, chan); setVia({ via: r.via, to: r.to, track: r.track, sms: r.sms }); } catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível reenviar.'); } }} /> : null}
        {err ? <div className="kw-err" role="alert">{err}</div> : null}
        <button className="kw-btn kw-btn-primary kw-block" disabled={busy}>{busy ? 'Um momento…' : step === 1 ? 'Enviar código' : 'Guardar nova senha'}</button>
        <div className="kw-auth-links"><button type="button" className="kw-link" onClick={() => go({ n: 'login' })}>Voltar a entrar</button></div>
      </form>
    </AuthCard>
  );
}


const Loader = () => <KLoader overlay={false} />;

/* ───────────── área do associado (menu lateral como no Kikolo) ───────────── */
type AreaTab = 'panel' | 'sales' | 'market' | 'affs' | 'withdraw' | 'accounts' | 'profile' | 'prefs' | 'msgs';
const STATE: Record<string, [string, string]> = { PENDING: ['Pendente', 'kw-st-PENDING'], AVAILABLE: ['Disponível', 'kw-st-PAID'], CANCELLED: ['Cancelada', 'kw-st-CANCELLED'], APPROVED: ['Aprovada', 'kw-st-PAID'], REJECTED: ['Recusada', 'kw-st-CANCELLED'], REQUESTED: ['Em análise', 'kw-st-PENDING'], PAID: ['Pago', 'kw-st-PAID'], REFUNDED: ['Reembolsado', 'kw-st-PAID'] };
const TITLES: Record<AreaTab, [string, string]> = {
  panel: ['Dashboard', P.grid], sales: ['Minhas vendas', P.bag], market: ['Mercado de Associados', P.share], affs: ['Minhas afiliações', P.share],
  withdraw: ['Histórico de transações', P.card], accounts: ['Contas bancárias', P.shield], profile: ['Meu Perfil', P.user], prefs: ['Preferências', P.heart], msgs: ['Mensagens', P.chat],
};

function AreaMenu({ route, go, onPick }: { route: AreaTab; go(r: Route): void; onPick?(): void }) {
  const [openG, setOpenG] = useState<Record<string, boolean>>({ v: true, p: true, m: true, c: true });
  const item = (k: AreaTab, label: string, ic: string, tag?: string) => (
    <button key={k} className={`kk-nav-i${route === k ? ' on' : ''}`} onClick={() => { onPick?.(); go({ n: k } as Route); }}><I d={ic} size={18} /><span>{label}</span>{tag ? <em>{tag}</em> : null}</button>
  );
  const group = (id: string, title: string, items: React.ReactNode) => (
    <div className="kk-nav-g" key={id}>
      <button className="kk-nav-gh" aria-expanded={openG[id]} onClick={() => setOpenG((g) => ({ ...g, [id]: !g[id] }))}><span>{title}</span><I d={openG[id] ? P.up : P.down} size={16} /></button>
      {openG[id] ? <div className="kk-nav-gb">{items}</div> : null}
    </div>
  );
  return (
    <nav className="kk-nav" aria-label="Área do associado">
      {group('v', 'VENDAS', <>{item('panel', 'Painel do associado', P.grid)}{item('sales', 'Minhas Vendas', P.card)}{item('market', 'Para Associados', P.share, 'Venda +')}{item('withdraw', 'Transações (Saques)', P.box)}</>)}
      {group('p', 'PRODUTOS', <>{item('affs', 'Minhas afiliações', P.bag)}</>)}
      {group('m', 'MENSAGENS', <>{item('msgs', 'Mensagens', P.chat)}</>)}
      {group('c', 'DEFINIÇÕES DA CONTA', <>{item('profile', 'Perfil', P.user)}{item('prefs', 'Preferências', P.heart)}{item('accounts', 'Contas bancárias', P.shield)}</>)}
      <button className="kk-nav-i out" onClick={() => { onPick?.(); session.clear(); go({ n: 'home' }); }}><I d={P.close} size={18} /><span>Terminar sessão</span></button>
    </nav>
  );
}

function Area({ route, mine, chat, go, token, me, flash, products, ads }: { route: AreaTab; mine?: boolean; chat?: string; go(r: Route): void; token: string; me: Associate; flash(t: string): void; products: MP[]; ads: KBanner[] }) {
  const [d, setD] = useState<Dashboard | null>(null);
  const [drawer, setDrawer] = useState(false);
  const load = useCallback(() => kw.dashboard(token).then(setD).catch(() => undefined), [token]);
  // Tempo real: vendas, estado das encomendas e saldo voltam a ser lidos sozinhos.
  useEffect(() => {
    void load();
    const again = () => { if (document.visibilityState === 'visible') void load(); };
    const t = window.setInterval(again, 8000);
    window.addEventListener('focus', again);
    return () => { window.clearInterval(t); window.removeEventListener('focus', again); };
  }, [load]);
  // «Menu» da barra fixa (telemóvel e tablet, onde o menu lateral não cabe).
  useEffect(() => { const on = () => setDrawer(true); window.addEventListener('kwanza:menu', on); return () => window.removeEventListener('kwanza:menu', on); }, []);
  const banner = ads.find((b) => b.image);
  let body: React.ReactNode;
  if (route === 'panel') body = <Panel d={d} go={go} products={products} banner={banner} />;
  else if (route === 'sales') body = <SalesT d={d} />;
  else if (route === 'market') body = <Market products={products} go={go} banner={banner} token={token} me={me} flash={flash} mine={!!mine} />;
  else if (route === 'affs') body = <Affs token={token} go={go} flash={flash} />;
  else if (route === 'withdraw') body = <Withdraw token={token} d={d} onDone={() => { void load(); flash('Pedido de saque enviado'); }} go={go} />;
  else if (route === 'accounts') body = <Accounts token={token} flash={flash} />;
  else if (route === 'msgs') body = <MsgsRoute token={token} chat={chat} go={go} />;
  else if (route === 'prefs') body = <Prefs token={token} products={products} go={go} flash={flash} />;
  else body = <Profile token={token} me={me} flash={flash} />;
  const [title, icon] = TITLES[route];
  return (
    <div className="kk-page"><div className="kk-wrap kk-area">
      <aside className="kk-side"><AreaMenu route={route} go={go} /></aside>
      <section className="kk-area-main">
        <h1 className="kk-ptitle"><span><I d={icon} size={20} /></span>{title}</h1>
        {body}
      </section>
      {drawer ? <><div className="kk-scrim" onClick={() => setDrawer(false)} /><div className="kk-drawer left" role="dialog" aria-label="Menu"><div className="kk-drawer-h"><b>Menu</b><button className="kk-x" onClick={() => setDrawer(false)} aria-label="Fechar"><I d={P.close} size={20} /></button></div><AreaMenu route={route} go={go} onPick={() => setDrawer(false)} /></div></> : null}
    </div></div>
  );
}

/** Conversas: empresas das afiliações aparecem para iniciar uma conversa nova. */
function MsgsRoute({ token, chat, go }: { token: string; chat?: string; go(r: Route): void }) {
  const [affs, setAffs] = useState<Affiliation[]>([]);
  useEffect(() => { kw.affiliations(token).then(setAffs).catch(() => undefined); }, [token]);
  // Só as empresas a que está associado (aprovado): com as outras fala pelo LPS Kwanza.
  const companies = useMemo(() => [...new Map(affs.filter((a) => a.status === 'APPROVED').map((a) => [a.companyCode, { code: a.companyCode, name: a.companyName }])).values()], [affs]);
  return <Messages token={token} company={chat} companies={companies} go={(c) => go({ n: 'msgs', c })} />;
}

/** Cartão branco da área do associado. */
function Sec({ title, action, children, className = '' }: { title?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`kk-card2 ${className}`}>
      {title || action ? <header className="kk-card2-h">{title ? <h3>{title}</h3> : null}{action}</header> : null}
      {children}
    </section>
  );
}
function Kpi({ label, value, sub, tone = '' }: { label: string; value: string; sub?: string; tone?: '' | 'main' | 'ok' | 'off' | 'warn' }) {
  return <div className={`kk-kpi ${tone}`}><b>{value}</b><span>{label}</span>{sub ? <small>{sub}</small> : null}</div>;
}

/** Calendário do mês (como no painel do Kikolo): hoje marcado, dias futuros esbatidos. */
/** Calendário do painel: escolhe um dia ou um intervalo (2 cliques) para filtrar o desempenho. */
type Range = { from: Date; to: Date } | null;
const dayKey = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
function MonthCal({ marks, sel, onSel }: { marks: Set<string>; sel: Range; onSel(r: Range): void }) {
  const [ref, setRef] = useState(() => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), 1); });
  const [anchor, setAnchor] = useState<Date | null>(null);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = new Date(ref); const wd = (start.getDay() + 6) % 7; start.setDate(1 - wd);
  const days = Array.from({ length: 42 }, (_, i) => { const x = new Date(start); x.setDate(start.getDate() + i); return x; });
  const label = ref.toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' });
  const pick = (x: Date) => {
    if (x > today) return;
    if (anchor && !(sel && sel.from.getTime() !== sel.to.getTime())) {
      const [a, b] = anchor <= x ? [anchor, x] : [x, anchor];
      onSel({ from: a, to: b }); setAnchor(null);
    } else { onSel({ from: x, to: x }); setAnchor(x); }
  };
  const inSel = (x: Date) => !!sel && x >= sel.from && x <= sel.to;
  return (
    <div className="kk-cal">
      <div className="kk-cal-h"><button type="button" onClick={() => setRef(new Date(ref.getFullYear(), ref.getMonth() - 1, 1))} aria-label="Mês anterior"><I d={P.back} size={16} /></button><b>{label}</b>
        <button type="button" onClick={() => setRef(new Date(ref.getFullYear(), ref.getMonth() + 1, 1))} disabled={ref.getFullYear() === today.getFullYear() && ref.getMonth() === today.getMonth()} aria-label="Mês seguinte"><I d={P.next} size={16} /></button></div>
      <div className="kk-cal-g" role="group" aria-label="Dias do mês">{['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((w) => <small key={w}>{w}</small>)}
        {days.map((x) => {
          const fut = x > today;
          const cls = `${x.getMonth() !== ref.getMonth() ? 'out ' : ''}${x.getTime() === today.getTime() ? 'today ' : ''}${fut ? 'future ' : ''}${inSel(x) ? 'sel ' : ''}${sel && (x.getTime() === sel.from.getTime() || x.getTime() === sel.to.getTime()) ? 'edge ' : ''}${marks.has(dayKey(x)) ? 'has' : ''}`;
          return <button type="button" key={x.toISOString()} className={cls} disabled={fut} aria-pressed={inSel(x)} aria-label={x.toLocaleDateString('pt-PT')} onClick={() => pick(x)}>{x.getDate()}</button>;
        })}</div>
      {sel ? <button type="button" className="kk-cal-clear" onClick={() => { onSel(null); setAnchor(null); }}>Limpar filtro</button> : null}
    </div>
  );
}

function Panel({ d, go, products, banner }: { d: Dashboard | null; go(r: Route): void; products: MP[]; banner?: KBanner }) {
  const [byViews, setByViews] = useState(true);
  const [sel, setSel] = useState<Range>(null);
  const marks = useMemo(() => new Set((d?.sales ?? []).filter((s) => s.state !== 'CANCELLED').map((s) => dayKey(new Date(s.date)))), [d]);
  const inRange = (iso: string) => { if (!sel) return true; const x = new Date(iso); const end = new Date(sel.to); end.setDate(end.getDate() + 1); return x >= sel.from && x < end; };
  const ranged = (d?.sales ?? []).filter((s) => inRange(s.date));
  const valid = (d?.sales ?? []).filter((s) => s.state !== 'CANCELLED');
  const rValid = ranged.filter((s) => s.state !== 'CANCELLED');
  const rLabel = sel ? (sel.from.getTime() === sel.to.getTime() ? sel.from.toLocaleDateString('pt-PT') : `${sel.from.toLocaleDateString('pt-PT')} – ${sel.to.toLocaleDateString('pt-PT')}`) : '';
  const since = (days: number) => valid.filter((s) => new Date(s.date).getTime() >= Date.now() - days * 86400000).reduce((a, s) => a + s.amount, 0);
  const today = (() => { const t = new Date(); t.setHours(0, 0, 0, 0); return valid.filter((s) => new Date(s.date) >= t).reduce((a, s) => a + s.amount, 0); })();
  const yesterday = (() => { const t = new Date(); t.setHours(0, 0, 0, 0); const y = new Date(t); y.setDate(t.getDate() - 1); return valid.filter((s) => { const x = new Date(s.date); return x >= y && x < t; }).reduce((a, s) => a + s.amount, 0); })();
  const trend = yesterday > 0 ? Math.round(((today - yesterday) / yesterday) * 100) : today > 0 ? 100 : 0;
  const total = (d?.withdrawn ?? 0) + (d?.balance ?? 0) + (d?.pending ?? 0);
  const ring = total > 0 ? (d?.withdrawn ?? 0) / total : 0;
  const top = [...products].sort((a, b) => (byViews ? (b.views ?? 0) - (a.views ?? 0) : com(b.listing) - com(a.listing))).slice(0, 8);
  const done = ranged.filter((s) => s.state === 'AVAILABLE');
  const cancelled = ranged.filter((s) => s.state === 'CANCELLED');
  return (
    <div className="kk-dash">
      {banner ? <img className="kk-dash-ad" src={bannerSrc(banner)!} alt="" /> : null}
      <Sec className="kk-bal">
        <div className="kk-bal-main">
          <div className="kk-stat"><span className="kk-stat-ic green"><I d={P.card} size={20} /></span><div><small>Saldo disponível</small><b>{kz(d?.balance ?? 0)}</b></div></div>
          {/* Sem saldo, «Solicitar saque» convidava a um pedido impossível: mostra o histórico. */}
          {(d?.balance ?? 0) > 0
            ? <button className="kk-btn-primary" onClick={() => go({ n: 'withdraw' })}>Solicitar saque</button>
            : <button className="kk-btn-primary kk-btn-quiet" onClick={() => go({ n: 'withdraw' })}>Ver transações</button>}
        </div>
        <div className="kk-bal-row">
          <div className="kk-stat"><span className="kk-stat-ic blue"><I d={P.clock} size={20} /></span><div><small>Vendas em processo</small><b>{kz(d?.pending ?? 0)}</b></div></div>
          <div className="kk-stat"><span className="kk-stat-ic soft"><I d={P.box} size={20} /></span><div><small>Saldo pendente</small><b>{kz(d?.requested ?? 0)}</b></div></div>
        </div>
        <div className="kk-bal-perf">
          <MonthCal marks={marks} sel={sel} onSel={setSel} />
          <div className="kk-perf">
            <h3>Desempenho de vendas{sel ? <span className="kk-perf-range">{rLabel}</span> : null}</h3>
            <div className="kk-perf-in">
              {sel ? (
                <div className="kk-perf-l">
                  <div><small>Comissões no período</small><b className="o">{kz(rValid.reduce((a, s) => a + s.amount, 0))}</b></div>
                  <div><small>Vendas no período</small><b className="o">{rValid.length}</b></div>
                  <div><small>Já disponível</small><b>{kz(done.reduce((a, s) => a + s.amount, 0))}</b></div>
                </div>
              ) : (
                <div className="kk-perf-l">
                  <div><small>Hoje <em className={trend < 0 ? 'down' : 'up'}>{trend}%</em></small><b className="o">{kz(today)}</b></div>
                  <div><small>Total últimos 7 dias</small><b className="o">{kz(since(7))}</b></div>
                  <div><small>Total últimos 30 dias</small><b>{kz(since(30))}</b></div>
                </div>
              )}
              <div className="kk-ring"><svg viewBox="0 0 120 120" width="150" height="150"><circle cx="60" cy="60" r="50" fill="none" stroke="var(--kk-ring)" strokeWidth="12" />{ring > 0 ? <circle cx="60" cy="60" r="50" fill="none" stroke="var(--kk-p)" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${ring * 314} 314`} transform="rotate(-90 60 60)" /> : null}</svg><div><b>{kz(d?.withdrawn ?? 0)}</b><small>Total já retirado</small></div></div>
            </div>
          </div>
        </div>
        <div className="kk-bal-sum">
          <div><span>Vendas completas :</span><b className="ok">{kz(done.reduce((a, s) => a + s.amount, 0))}</b></div>
          <div><span>Número de vendas{sel ? ` (${rLabel})` : ''} :</span><b>{rValid.length}</b></div>
          <div><span>Vendas canceladas :</span><b>{cancelled.length}</b></div>
        </div>
      </Sec>
      {d?.companies.length ? (
        <Sec title="Saldo por empresa">
          <div className="kk-rows">
            {d.companies.map((c) => (
              <div className="kk-row4" key={c.companyId}>
                <b>{c.companyName}</b>
                <span><small>Em processo</small>{kz(c.pending)}</span>
                <span><small>Disponível</small><b className="kk-p">{kz(c.balance)}</b></span>
                <span><small>Retirado</small>{kz(c.withdrawn)}</span>
              </div>
            ))}
          </div>
        </Sec>
      ) : null}
      <Sec title={<><I d={P.grid} size={18} /> Seus produtos com mais cliques</>} action={<label className="kk-toggle"><input type="checkbox" checked={!byViews} onChange={(e) => setByViews(!e.target.checked)} /><i aria-hidden="true" />{byViews ? 'Vistos agora' : 'Mais comissão'}</label>}>
        {top.length ? <div className="kk-grid tight">{top.map((p) => <div key={p.code}><KCard p={p} aff onOpen={() => { const [c, pc] = p.code.split('::'); go({ n: 'product', c, p: pc }); }} /></div>)}</div> : <div className="kk-empty">Sem produtos disponíveis</div>}
      </Sec>
    </div>
  );
}

function Market({ products, go, banner, token, me, flash, mine }: { products: MP[]; go(r: Route): void; banner?: KBanner; token: string; me: Associate; flash(t: string): void; mine: boolean }) {
  const [q, setQ] = useState('');
  const [affs, setAffs] = useState<Affiliation[] | null>(null);
  const [open, setOpen] = useState<MP | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [shop, setShop] = useState('');
  const [prog, setProg] = useState('');
  const loadAffs = useCallback(() => kw.affiliations(token).then(setAffs).catch(() => setAffs((x) => x ?? [])), [token]);
  useEffect(() => { void loadAffs(); }, [loadAffs]);
  // Índice das afiliações (antes: uma pesquisa na lista inteira por cada cartão, a cada toque — prendia com milhares).
  const affMap = useMemo(() => new Map((affs ?? []).map((a) => [`${a.companyCode}::${a.productCode}`, a])), [affs]);
  const affOf = (p: MP) => affMap.get(`${p.listing.companyCode}::${p.listing.productCode}`) ?? null;
  const term = q.trim().toLowerCase();
  // Cada produto da empresa uma vez (sem as publicações repetidas dos associados).
  const base = useMemo(() => { const m = new Map<string, MP>(); for (const p of products) { const k = `${p.listing.companyCode}::${p.listing.productCode}`; if (!m.has(k) || !p.listing.associate) m.set(k, p); } return [...m.values()]; }, [products]);
  // Empresas do marketplace (logótipo, nº de produtos e quantos já são meus) para escolher com um toque.
  const [talk, setTalk] = useState<string[]>([]);
  useEffect(() => { kw.talkable(token).then(setTalk).catch(() => undefined); }, [token, affs]);
  const coList = useMemo(() => {
    const m = new Map<string, { code: string; name: string; n: number; img: MP; mine: number }>();
    for (const p of base) { const k = p.listing.companyCode; const c = m.get(k); if (c) c.n++; else m.set(k, { code: k, name: p.listing.companyName, n: 1, img: p, mine: 0 }); }
    for (const a of affs ?? []) { const c = m.get(a.companyCode); if (c && a.status === 'APPROVED') c.mine++; }
    return [...m.values()].sort((x, y) => y.mine - x.mine || y.n - x.n || x.name.localeCompare(y.name));
  }, [base, affs]);
  const co = coList.find((c) => c.code === shop) ?? null;
  const rows = base.filter((p) => (!shop || p.listing.companyCode === shop) && (!mine || affOf(p)) && (!term || `${p.name} ${p.listing.companyName} ${p.category ?? ''}`.toLowerCase().includes(term)));
  const [shown, sentinel] = useInfinite(rows.length, 24, `${rows.length}-${term}-${mine}`);
  const keyOf = (p: MP) => `${p.listing.companyCode}::${p.listing.productCode}`;
  const toggle = (p: MP) => setPick((s0) => { const s1 = new Set(s0); const k = keyOf(p); if (s1.has(k)) s1.delete(k); else s1.add(k); return s1; });
  // Os que ainda se podem escolher: sem afiliação (Associar-me) ou aprovados por publicar (Sou associado).
  // «Sou associado»: todos os aprovados (publicados ou não) — para publicar e mudar a margem em lote.
  const free = rows.filter((p) => { const a = affOf(p); return mine ? a?.status === 'APPROVED' : !a; });
  const allOn = free.length > 0 && free.every((p) => pick.has(keyOf(p)));
  const toggleAll = () => setPick(allOn ? new Set() : new Set(free.map(keyOf)));
  useEffect(() => { setPick(new Set()); }, [mine, shop]);
  /** Publica as afiliações aprovadas ainda por publicar, mantendo preço, imagens e texto que já tenham. */
  // Rápido: uma operação por cada 500 produtos (antes, um pedido por produto, 3 de cada vez).
  const publishAll = async (list: Affiliation[]) => {
    let ok = 0; let bad = 0;
    for (let i = 0; i < list.length; i += 500) {
      setProg(`A publicar ${Math.min(i + 500, list.length)} de ${list.length}…`);
      const r = await kw.publishMany(token, list.slice(i, i + 500).map((a) => ({ companyCode: a.companyCode, productCode: a.productCode })), true);
      ok += r.ok; bad += r.skipped;
    }
    return { ok, bad };
  };
  const [margin, setMargin] = useState('');
  /** Margem (%) nos selecionados: o preço de venda = preço da empresa + margem (limite de cada empresa). */
  const applyMargin = async () => {
    const pctV = Number(margin.replace(',', '.'));
    if (!pick.size || busy || !Number.isFinite(pctV) || pctV < 0 || pctV > 100) { flash('Indique uma margem entre 0 e 100%'); return; }
    const items = [...pick].map((k) => { const [companyCode, productCode] = k.split('::'); return { companyCode, productCode }; });
    setBusy(true);
    try {
      let ok = 0; let capped = 0; let blocked = 0;
      for (let i = 0; i < items.length; i += 500) {
        setProg(`A aplicar margem ${Math.min(i + 500, items.length)} de ${items.length}…`);
        const r = await kw.markupMany(token, items.slice(i, i + 500), pctV);
        ok += r.ok; capped += r.capped; blocked += r.blocked;
      }
      flash([`Margem de ${pctV}% em ${ok} produto${ok === 1 ? '' : 's'}`, capped ? `${capped} no limite da empresa` : '', blocked ? `${blocked} sem margem permitida` : ''].filter(Boolean).join(' · '));
      setPick(new Set()); setMargin('');
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Não foi possível'); } finally { setProg(''); setBusy(false); await loadAffs(); }
  };
  const pickUnpub = (affs ?? []).filter((a) => pick.has(`${a.companyCode}::${a.productCode}`) && a.status === 'APPROVED' && !a.published).length;
  const joinMany = async (publish: boolean) => {
    const keys = [...pick]; if (!keys.length || busy) return;
    setBusy(true);
    try {
      const out: string[] = [];
      let target: Affiliation[];
      if (mine) target = (affs ?? []).filter((a) => pick.has(`${a.companyCode}::${a.productCode}`) && a.status === 'APPROVED' && !a.published);
      else {
        const items = keys.map((k) => { const [companyCode, productCode] = k.split('::'); return { companyCode, productCode }; });
        const res: Awaited<ReturnType<typeof kw.affiliateMany>> = [];
        for (let i = 0; i < items.length; i += 500) { setProg(`A associar ${Math.min(i + 500, items.length)} de ${items.length}…`); res.push(...await kw.affiliateMany(token, items.slice(i, i + 500))); }
        const ok = res.filter((x) => x.status === 'APPROVED').length; const pend = res.filter((x) => x.status === 'PENDING').length; const bad = res.filter((x) => x.error).length;
        if (ok) out.push(`${ok} associado${ok > 1 ? 's' : ''}`);
        if (pend) out.push(`${pend} a aguardar a empresa`);
        if (bad) out.push(`${bad} não aceite${bad > 1 ? 's' : ''}`);
        const fresh = publish ? await kw.affiliations(token) : [];
        target = fresh.filter((a) => pick.has(`${a.companyCode}::${a.productCode}`) && a.status === 'APPROVED' && !a.published);
      }
      if (publish || mine) { const r = await publishAll(target); if (r.ok) out.push(`${r.ok} publicado${r.ok > 1 ? 's' : ''}`); if (r.bad) out.push(`${r.bad} por publicar (a aguardar a empresa, tirados pela empresa ou indisponíveis)`); }
      flash(out.join(' · ') || 'Feito');
      setPick(new Set());
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Não foi possível'); } finally { setProg(''); setBusy(false); await loadAffs(); }
  };
  return (
    <div className="kk-dash">
      {banner ? <img className="kk-dash-ad" src={bannerSrc(banner)!} alt="" /> : null}
      <div className="kk-mk-btns">
        <button className="kk-ob" onClick={() => go({ n: 'sales' })}>Minhas Vendas</button>
        <button className={mine ? 'kk-ob' : 'kk-sb'} onClick={() => go({ n: 'market' })}>Associar-me</button>
        <button className={mine ? 'kk-sb' : 'kk-ob'} onClick={() => go({ n: 'market', t: 'mine' })}>Sou associado(a)</button>
        <button className="kk-ob" onClick={() => go({ n: 'withdraw' })}>Transações (Saques)</button>
      </div>
      <label className="kk-input"><I d={P.search} size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar produto" aria-label="Buscar produto" /></label>
      <div className="kv-coz" role="tablist" aria-label="Empresas">
        <button type="button" role="tab" aria-selected={!shop} className={`kv-co${!shop ? ' on' : ''}`} onClick={() => setShop('')}>
          <span className="kv-co-logo all"><I d={P.grid} size={20} /></span><b>Todas</b><small>{base.length} {base.length === 1 ? 'produto' : 'produtos'}</small>
        </button>
        {coList.map((c) => (
          <button key={c.code} type="button" role="tab" aria-selected={shop === c.code} className={`kv-co${shop === c.code ? ' on' : ''}`} onClick={() => setShop(shop === c.code ? '' : c.code)}>
            <span className="kv-co-logo"><ShopLogo logo={`${API_URL}/kwanza/media/c/${encodeURIComponent(c.code)}`} img={c.img} /></span>
            <b>{c.name}</b><small>{c.n} {c.n === 1 ? 'produto' : 'produtos'}</small>
            {c.mine ? <i className="kv-co-ok"><I d={P.check} size={11} />{c.mine}</i> : null}
          </button>
        ))}
      </div>
      {co ? (
        <div className="kv-co-head">
          <span className="kv-co-logo"><ShopLogo logo={`${API_URL}/kwanza/media/c/${encodeURIComponent(co.code)}`} img={co.img} /></span>
          <div><b>{co.name}</b><small>{co.n} {co.n === 1 ? 'produto' : 'produtos'}{co.mine ? ` · associado(a) a ${co.mine}` : ''}</small></div>
          {talk.includes(co.code)
            ? <button type="button" className="kk-ob" onClick={() => go({ n: 'msgs', c: co.code })}><I d={P.chat} size={15} /> Mensagem</button>
            : <button type="button" className="kk-ob" onClick={() => go({ n: 'msgs', c: KW_PLATFORM_CODE })}><I d={P.chat} size={15} /> Falar com o LPS Kwanza</button>}
        </div>
      ) : null}
      <div className="kv-bulk">
        <label className="kv-all"><input type="checkbox" checked={allOn} disabled={!free.length || busy} onChange={toggleAll} /> Selecionar todos ({free.length})</label>
      </div>
      <h2 className="kk-sub"><I d={P.star} size={20} /> {mine ? 'Produtos a que estou associado(a)' : 'Produtos'}</h2>
      {affs === null ? <KLoader overlay={false} /> : !rows.length ? <div className="kk-empty">Lista vazia</div> : <div className="kk-grid">{rows.slice(0, shown).map((p) => {
        const a = affOf(p); const k = keyOf(p);
        return (
          <div key={p.code} className={`kk-pickw${pick.has(k) ? ' on' : ''}`}>
            {(mine ? a?.status === 'APPROVED' : !a) ? <label className="kk-pick" title="Selecionar"><input type="checkbox" checked={pick.has(k)} onChange={() => toggle(p)} aria-label={`Selecionar ${p.name}`} /><span /></label> : null}
            {a ? <span className={`kk-pick-st ${a.status}`}>{a.status === 'APPROVED' ? 'Associado' : a.status === 'PENDING' ? 'Pendente' : 'Recusado'}</span> : null}
            <KCard p={p} aff onOpen={() => setOpen(p)} />
          </div>
        );
      })}</div>}
      {shown < rows.length ? <div ref={sentinel} className="kk-more-load"><KLoader overlay={false} /></div> : null}
      {pick.size ? (
        <div className="kk-pickbar" role="region" aria-label="Produtos selecionados">
          <b>{pick.size} selecionado{pick.size > 1 ? 's' : ''}</b>
          <button className="kk-ghost" onClick={() => setPick(new Set())}>Limpar</button>
          {busy ? <span role="status">{prog || 'Um momento…'}</span> : null}
          {!mine ? <button className="kk-ghost" disabled={busy} onClick={() => void joinMany(false)}>Só associar</button> : null}
          {mine ? (
            <span className="kk-pick-mk">
              <label><span>Margem</span><input type="number" inputMode="decimal" min={0} max={100} step="0.5" value={margin} onChange={(e) => setMargin(e.target.value)} placeholder="0" aria-label="Margem em percentagem" /><i>%</i></label>
              <button className="kk-ghost" disabled={busy || margin === ''} onClick={() => void applyMargin()}>Aplicar margem</button>
            </span>
          ) : null}
          {!mine || pickUnpub ? <button className="kk-btn-aff" disabled={busy} onClick={() => void joinMany(true)}>{mine ? `Publicar ${pickUnpub}` : `Associar e publicar ${pick.size}`}</button> : null}
        </div>
      ) : null}
      {open ? <AffModal l={open.listing} token={token} aff={affOf(open)} assocCode={me.code} flash={flash}
        onClose={() => setOpen(null)} onChanged={() => void loadAffs()}
        onOpenProduct={() => { const l = open.listing; setOpen(null); go({ n: 'product', c: l.companyCode, p: l.productCode }); }} /> : null}
    </div>
  );
}

/** Listas compridas (vendas, saques, afiliações): mostra 40 de cada vez e carrega as seguintes ao descer. */
function useChunk(total: number, key: string, step = 40): [number, React.ReactNode] {
  const [state, setState] = useState({ key, n: step });
  const n = state.key === key ? state.n : step;
  const ref = useRef<HTMLDivElement | null>(null);
  const more = useCallback(() => setState((c) => ({ key, n: (c.key === key ? c.n : step) + step })), [key, step]);
  useEffect(() => {
    const el = ref.current;
    if (!el || n >= total || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [n, total, more]);
  const rest = total - n;
  return [n, rest > 0 ? <div ref={ref} className="kk-more-row"><button type="button" className="kk-ghost" onClick={more}>Ver mais ({rest})</button></div> : null];
}

function Chunked<T>({ items, k, children }: { items: T[]; k: string; children(x: T): React.ReactNode }) {
  const [n, more] = useChunk(items.length, k);
  return <>{items.slice(0, n).map(children)}{more}</>;
}

function SalesT({ d }: { d: Dashboard | null }) {
  const [f, setF] = useState<'ALL' | 'PENDING' | 'AVAILABLE' | 'CANCELLED'>('ALL');
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const rows = (d?.sales ?? []).filter((s) => (f === 'ALL' || s.state === f) && (!term || `${s.companyName} ${s.orderNumber} ${s.product}`.toLowerCase().includes(term)));
  const [n, more] = useChunk(rows.length, `${f}|${term}`);
  if (!d) return <KLoader overlay={false} />;
  return (
    <div className="kk-dash">
      <div className="kk-filters">
        <select value={f} onChange={(e) => setF(e.target.value as typeof f)} aria-label="Estado"><option value="ALL">Todas as vendas</option><option value="PENDING">Em processo</option><option value="AVAILABLE">Disponíveis</option><option value="CANCELLED">Canceladas</option></select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Por encomenda, produto ou empresa" aria-label="Pesquisar vendas" />
      </div>
      {!rows.length ? <div className="kk-empty">{d.sales.length ? 'Nenhuma venda neste filtro' : 'Ainda sem vendas'}</div> : (
        <div className="kk-rows">
          {rows.slice(0, n).map((s, i) => (
            <div className="kk-sale" key={`${s.orderNumber}-${i}`}>
              <div className="kk-sale-m"><b>{s.product}</b><small>{s.companyName} · {s.quantity} un. · {formatDateTime(s.date)}</small>
                <span className="kk-sale-o">{s.orderNumber}{s.orderStatus ? <span className={`kw-ost kw-ost-${s.orderStatus}`}>{s.orderStatus === 'PENDING' && s.paymentClaimed ? 'Pagamento enviado' : ORDER_LABEL[s.orderStatus] ?? s.orderStatus}</span> : null}</span></div>
              <div className="kk-sale-r"><b>{kz(s.amount)}</b><span className={`kw-pill ${STATE[s.state][1]}`}>{STATE[s.state][0]}</span></div>
            </div>
          ))}
          {more}
        </div>
      )}
    </div>
  );
}

function Withdraw({ token, d, onDone, go }: { token: string; d: Dashboard | null; onDone(): void; go(r: Route): void }) {
  const [accs, setAccs] = useState<PayoutAccount[] | null>(null);
  const [open, setOpen] = useState(false);
  const [company, setCompany] = useState(''); const [amount, setAmount] = useState(''); const [acc, setAcc] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<CodeAsk | null>(null); const [tf, setTf] = useState('');
  const [claim, setClaim] = useState<string | null>(null); const [claimTx, setClaimTx] = useState(''); const [claimErr, setClaimErr] = useState<string | null>(null);
  const now = useNow();
  const [wn, wMore] = useChunk(d?.withdrawals.length ?? 0, 'w');
  useEffect(() => { kw.accounts(token).then((r) => { setAccs(r); if (r[0]) setAcc(r[0].id); }).catch(() => setAccs([])); }, [token]);
  useEffect(() => { const c = d?.companies.find((x) => x.balance > 0); if (c && !company) setCompany(c.companyCode); }, [d, company]);
  if (!d) return <KLoader overlay={false} />;
  const cur = d.companies.find((c) => c.companyCode === company);
  const frozenWhy = d.frozen?.[company];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); const a = Number(amount.replace(',', '.'));
    if (frozenWhy !== undefined) { setErr(`Saldo congelado por esta empresa: ${frozenWhy}`); return; }
    if (!cur) { setErr('Escolha a empresa.'); return; } if (!(a > 0) || a > cur.balance) { setErr('Valor inválido para o saldo desta empresa.'); return; } if (!acc) { setErr('Escolha a conta.'); return; }
    await send(a);
  };
  const send = async (a: number, resend = false) => {
    setErr(null); setBusy(true);
    try { await kw.withdraw(token, company, a, acc, !resend && ask ? tf : undefined, resend || undefined); setAmount(''); setOpen(false); setAsk(null); setTf(''); onDone(); }
    catch (er) { const x = codeAsk(er); if (x) { setAsk(x); setTf(''); } else setErr(er instanceof ApiError ? er.message : 'Não foi possível.'); }
    finally { setBusy(false); }
  };
  const complain = async (id: string) => {
    setClaimErr(null); setBusy(true);
    try { await kw.complainWithdrawal(token, id, claimTx.trim() || undefined); setClaim(null); setClaimTx(''); onDone(); }
    catch (er) { setClaimErr(er instanceof ApiError ? er.message : 'Não foi possível.'); } finally { setBusy(false); }
  };
  const banks = cur?.banks ?? [];
  const sameBank = (a: PayoutAccount) => !!a.bank && banks.some((b) => b.toLowerCase() === a.bank!.toLowerCase());
  return (
    <div className="kk-dash">
      <div className="kk-kpis">
        <Kpi tone="main" label="Saldo disponível" value={kz(d.balance)} />
        <Kpi label="Vendas em processo" value={kz(d.pending)} />
        <Kpi tone="warn" label="Saque em análise" value={kz(d.requested)} />
        <Kpi tone="ok" label="Total já retirado" value={kz(d.withdrawn)} />
      </div>
      <button className="kw-btn kw-btn-primary" onClick={() => setOpen((o) => !o)}>Fazer saque</button>
      {open ? (
        <Sec title="Fazer saque">
          <form className="kw-form2" onSubmit={(e) => void submit(e)}>
            <label className="kw-f"><span>Empresa que paga</span><select value={company} onChange={(e) => setCompany(e.target.value)}><option value="">Escolha</option>{d.companies.map((c) => <option key={c.companyCode} value={c.companyCode}>{c.companyName} — {kz(c.balance)}</option>)}</select></label>
            <label className="kw-f"><span>Valor (Kz)</span><div className="kw-amt"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} placeholder="0" />{cur && cur.balance > 0 ? <button type="button" onClick={() => setAmount(String(cur.balance))}>Tudo</button> : null}</div></label>
            {banks.length ? <div className="kw-f kw-f-wide"><span>Bancos de {cur?.companyName}</span><div className="kw-banks">{banks.map((b) => <span key={b} className={`kw-bank${accs?.some((a) => a.bank?.toLowerCase() === b.toLowerCase()) ? ' have' : ''}`}>{b}</span>)}</div></div> : null}
            <div className="kw-f kw-f-wide"><span>Conta para receber</span>{accs && accs.length ? <div className="kw-acc-pick">{accs.map((a) => <label key={a.id} className={`kw-acc-opt${acc === a.id ? ' on' : ''}`}><input type="radio" name="acc" checked={acc === a.id} onChange={() => setAcc(a.id)} /><span><b>{a.method}{a.bank ? ` · ${a.bank}` : ''}</b><small>{a.details} · {a.holder}</small>{sameBank(a) ? <em className="kw-same">Mesmo banco · recebe na hora</em> : null}</span></label>)}</div> : <button type="button" className="kk-ghost" onClick={() => go({ n: 'accounts' })}>+ Registar conta bancária</button>}</div>
            {ask ? <div className="kw-f kw-f-wide"><CodeBox ask={ask} code={tf} setCode={setTf} busy={busy} onResend={() => void send(Number(amount.replace(',', '.')), true)} onEnter={() => void send(Number(amount.replace(',', '.')))} /></div> : null}
            {frozenWhy !== undefined && !err ? <div className="kw-err kw-f-wide" role="alert">Saldo congelado por esta empresa: {frozenWhy}</div> : null}
            {err ? <div className="kw-err kw-f-wide" role="alert">{err}</div> : null}
            <div className="kw-f-wide kw-form-act"><button className="kk-btn-primary" disabled={busy || !accs?.length || !d.balance || (!!ask && tf.length !== askLen(ask))}>{busy ? 'A enviar…' : ask ? 'Confirmar saque' : 'Pedir saque'}</button></div>
          </form>
        </Sec>
      ) : null}
      {!d.withdrawals.length ? <div className="kk-empty">Sem transações</div> : (
        <div className="kk-rows">
          {d.withdrawals.slice(0, wn).map((w) => {
            const waiting = w.status === 'REQUESTED';
            const limit = w.extendedUntil ?? w.dueAt;
            const left = waiting && limit ? leftText(limit, now) : null;
            const late = waiting && !!w.dueAt && !left;
            return (
              <div className={`kk-sale kw-wd${late ? ' late' : ''}`} key={w.id}>
                <div className="kk-sale-m"><b>{w.companyName}</b><small>{w.method}{w.details ? ` · ${w.details}` : ''} · {formatDateTime(w.date)}</small>{w.note ? <small className={w.status === 'REJECTED' || (waiting && w.postponedAt) ? 'kw-reason' : undefined}>{w.status === 'REJECTED' ? `Motivo da recusa: ${w.note}` : waiting && w.postponedAt ? `Motivo do adiamento: ${w.note}` : w.note}</small> : null}
                  {waiting ? (
                    <div className="kw-sla">
                      {w.escalation === 'OPEN' ? <span className="kw-sla-chip esc">Reclamação enviada à equipa LPS Kwanza</span>
                        : w.escalation === 'NOTIFIED' ? <span className="kw-sla-chip esc">Empresa avisada{left ? ` · ${left} para pagar` : ''}</span>
                        : left ? <span className="kw-sla-chip">{w.postponedAt ? 'Adiado pela empresa' : 'Prazo da empresa'} · {left}</span> : <span className="kw-sla-chip late">Prazo ultrapassado</span>}
                      {(late || w.postponedAt) && !w.escalation ? <button type="button" className="kw-sla-btn" onClick={() => { setClaim(w.id); setClaimErr(null); }}>{w.postponedAt && !late ? 'Contestar o adiamento' : 'Reclamar'}</button> : null}
                    </div>
                  ) : null}
                  {w.status === 'REJECTED' ? (
                    <div className="kw-sla">
                      {w.escalation === 'OPEN' ? <span className="kw-sla-chip esc">Contestação enviada à equipa LPS Kwanza</span>
                        : w.escalation === 'NOTIFIED' ? <span className="kw-sla-chip esc">A equipa LPS Kwanza avisou a empresa</span>
                        : w.escalation === 'RESOLVED' ? <span className="kw-sla-chip">Contestação encerrada</span>
                        : <button type="button" className="kw-sla-btn" onClick={() => { setClaim(w.id); setClaimErr(null); setClaimTx(''); }}>Contestar a recusa</button>}
                    </div>
                  ) : null}
                  {w.status === 'REFUNDED' ? <small className="kw-sla-ok">Reembolsado pela equipa LPS Kwanza{w.refundRef ? ` · ref. ${w.refundRef}` : ''}</small> : null}
                  {claim === w.id ? (
                    <div className="kw-claim">
                      <textarea rows={2} maxLength={600} value={claimTx} onChange={(e) => setClaimTx(e.target.value)} placeholder={d.withdrawals.find((x) => x.id === claim)?.status === 'REJECTED' ? 'Porque não concorda com a recusa?' : 'Descreva o que aconteceu'} aria-label="Reclamação" />
                      {claimErr ? <div className="kw-err">{claimErr}</div> : null}
                      <div className="kw-tf-act"><button type="button" className="kw-btn" onClick={() => setClaim(null)}>Cancelar</button><button type="button" className="kw-btn kw-btn-primary" disabled={busy} onClick={() => void complain(w.id)}>Enviar reclamação</button></div>
                    </div>
                  ) : null}
                </div>
                <div className="kk-sale-r"><b>{kz(w.amount)}</b><span className={`kw-pill ${STATE[w.status]?.[1] ?? ''}`}>{STATE[w.status]?.[0] ?? w.status}</span>{w.proofUrl ? <a className="kw-link kw-proof" href={w.proofUrl} target="_blank" rel="noopener noreferrer" download={`comprovativo-${w.id}`}>Comprovativo</a> : null}</div>
              </div>
            );
          })}
          {wMore}
        </div>
      )}
    </div>
  );
}

function Affs({ token, go, flash }: { token: string; go(r: Route): void; flash(t: string): void }) {
  const [rows, setRows] = useState<Affiliation[] | null>(null);
  const [editing, setEditing] = useState<Affiliation | null>(null);
  const [f, setF] = useState<'ALL' | 'APPROVED' | 'PENDING' | 'REJECTED'>('ALL');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [sharing, setSharing] = useState<ShareItem[] | null>(null);
  useEffect(() => { kw.affiliations(token).then(setRows).catch(() => setRows([])); }, [token]);
  if (!rows) return <Loader />;
  const keyOf = (a: Affiliation) => `${a.companyCode}::${a.productCode}`;
  const shareable = rows.filter((a) => a.status === 'APPROVED');
  const allOn = shareable.length > 0 && shareable.every((a) => sel.has(keyOf(a)));
  const toggle = (a: Affiliation) => setSel((s) => { const n = new Set(s); const k = keyOf(a); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toItem = (a: Affiliation): ShareItem => ({ companyCode: a.companyCode, productCode: a.productCode, name: a.name, price: a.price ?? a.grossPrice, imageUrl: (a.postImages?.[0] ?? a.imageUrl) || null, companyName: a.companyName });
  // Partilha na ordem da lista (os 4 primeiros escolhidos são os da imagem).
  const startShare = () => { const items = shareable.filter((a) => sel.has(keyOf(a))).map(toItem); if (items.length) setSharing(items); };
  const count = (st?: string) => rows.filter((a) => !st || a.status === st).length;
  const term = q.trim().toLowerCase();
  const list = rows.filter((a) => (f === 'ALL' || a.status === f) && (!term || `${a.name} ${a.companyName}`.toLowerCase().includes(term)));
  const tabs: Array<[typeof f, string]> = [['ALL', 'Todas'], ['APPROVED', 'Aprovadas'], ['PENDING', 'Pendentes'], ['REJECTED', 'Recusadas']];
  return (
    <div className="kw-dash kw-sales">
      <div className="kw-sales-kpis">
        <Kpi tone="main" label="Produtos afiliados" value={String(count())} />
        <Kpi tone="ok" label="Aprovadas" value={String(count('APPROVED'))} />
        <Kpi tone="warn" label="Pendentes" value={String(count('PENDING'))} />
        <Kpi tone="off" label="Recusadas" value={String(count('REJECTED'))} />
      </div>
      <div className="kw-sales-bar">
        <div className="kw-sales-tabs" role="tablist" aria-label="Estado">
          {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={f === k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}<em>{count(k === 'ALL' ? undefined : k)}</em></button>)}
        </div>
        <label className="kw-sales-q"><I d={P.search} size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pesquisar produto ou empresa" aria-label="Pesquisar afiliações" /></label>
      </div>
      {shareable.length ? (
        <div className="kw-share-bar">
          <label className="kw-sel-all"><input type="checkbox" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(shareable.map(keyOf)))} /> Selecionar todos ({shareable.length})</label>
          <button type="button" className="kw-btn kw-btn-primary" disabled={!sel.size} onClick={startShare}><I d={P.share} size={16} /> Partilhar{sel.size ? ` (${sel.size})` : ''}</button>
        </div>
      ) : null}
      {!list.length ? (
        <div className="kw-empty"><p>{rows.length ? 'Nenhuma afiliação neste filtro' : 'Ainda não se associou a nenhum produto'}</p>{rows.length ? null : <button className="kw-btn kw-btn-primary" onClick={() => go({ n: 'search', s: { q: '' } })}>Ver mercado</button>}</div>
      ) : (
        <div className="kw-sales-list kw-list">
          <div className="kw-row kw-row-aff sel head" aria-hidden="true"><span /><span>Produto</span><span className="r">Preço</span><span className="r">Comissão</span><span className="c">Estado</span><span /></div>
          <Chunked items={list} k={`${f}|${term}`}>{(a) => (
            <div className="kw-row kw-row-aff sel" key={a.id}>
              <span className="kw-sel">{a.status === 'APPROVED' ? <input type="checkbox" checked={sel.has(keyOf(a))} onChange={() => toggle(a)} aria-label={`Escolher ${a.name} para partilhar`} /> : null}</span>
              <button className="kw-row-prod" onClick={() => go({ n: 'product', c: a.companyCode, p: a.productCode })}>
                <span className="kw-row-pic" data-letra={a.name.slice(0, 1).toUpperCase()} data-sem={a.imageUrl ? undefined : "1"}>{a.imageUrl ? <img src={a.imageUrl} alt="" loading="lazy" onError={(e) => { const p = e.currentTarget.parentElement; if (p) p.dataset.sem = "1"; }} /> : null}</span>
                <span className="kw-row-main"><b>{a.name}</b><small>{a.companyName}{a.markupPct ? ` · preço próprio +${a.markupPct}%` : ''}</small></span>
              </button>
              <div className="r"><small className="lbl">Preço</small>{kz(a.price ?? a.grossPrice)}{a.price > a.grossPrice ? <small className="kw-muted"> base {kz(a.grossPrice)}</small> : null}</div>
              <div className="r"><small className="lbl">Comissão</small><b className="kw-blue">{kz(Math.round(a.grossPrice * a.commissionPct) / 100)}</b><small className="kw-muted"> {a.commissionPct}%{a.negotiated ? ' · negociada' : ''}</small></div>
              <div className="c">{a.status === 'APPROVED' && a.published ? <span className="kw-pill kw-st-SHIPPED">Publicado</span> : <span className={`kw-pill ${STATE[a.status][1]}`}>{STATE[a.status][0]}</span>}</div>
              <div className="r">{a.status === 'APPROVED' ? <button className={`kw-btn kw-btn-sm${a.published ? '' : ' kw-btn-primary'}`} onClick={() => setEditing(a)}>{a.published ? 'Editar' : 'Publicar'}</button> : <button className="kw-btn kw-btn-sm" onClick={() => go({ n: 'product', c: a.companyCode, p: a.productCode })}>Ver</button>}</div>
            </div>
          )}</Chunked>
        </div>
      )}
      {sharing ? <ShareDialog token={token} items={sharing} flash={flash} onClose={() => setSharing(null)} /> : null}
      {editing ? <PostEditor token={token} a={editing} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); flash(m); void kw.affiliations(token).then(setRows); }} /> : null}
    </div>
  );
}

const BANKS = ['BFA', 'BAI', 'BIC', 'Millennium Atlântico', 'Standard Bank', 'BCI', 'BPC', 'BNI', 'Banco Económico', 'Banco Sol', 'Banco Keve', 'Banco Yetu', 'Outro'];
function Accounts({ token, flash }: { token: string; flash(t: string): void }) {
  const [rows, setRows] = useState<PayoutAccount[] | null>(null);
  const [f, setF] = useState({ method: 'Transferência bancária', bank: '', holder: '', details: '' }); const [err, setErr] = useState<string | null>(null);
  const load = () => kw.accounts(token).then(setRows).catch(() => setRows([]));
  useEffect(() => { void load(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async (e: React.FormEvent) => { e.preventDefault(); setErr(null); try { await kw.addAccount(token, { ...f, bank: f.method === 'Multicaixa Express' ? undefined : f.bank }); setF({ ...f, holder: '', details: '' }); void load(); flash('Conta registada'); } catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível.'); } };
  const n = rows?.length ?? 0;
  return (
    <div className="kw-dash kw-sales">
      <div className="kw-warn">Os dados bancários têm de estar em seu nome.</div>
      <Sec title="Contas registadas">
        {rows === null ? <Loader /> : !rows.length ? <div className="kw-empty">Sem contas</div> : (
          <div className="kw-acc-grid">
            {rows.map((a) => (
              <div className="kw-acc-card" key={a.id}>
                <span className="kw-acc-ic"><I d={a.method === 'Multicaixa Express' ? P.phone : P.card} size={18} /></span>
                <div className="kw-row-main"><b>{a.method}{a.bank ? ` · ${a.bank}` : ''}</b><small>{a.details}</small><small>{a.holder}</small></div>
                <button className="kw-x" aria-label="Eliminar conta" title="Eliminar conta" onClick={() => { if (window.confirm('Eliminar esta conta?')) void kw.removeAccount(token, a.id).then(load); }}><I d={P.trash} size={17} /></button>
              </div>
            ))}
          </div>
        )}
      </Sec>
      {n < 3 ? (
        <Sec title="Nova conta">
          <form className="kw-form2" onSubmit={(e) => void add(e)}>
            <label className="kw-f"><span>Receber por</span><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option>Transferência bancária</option><option>Multicaixa Express</option></select></label>
            {f.method !== 'Multicaixa Express' ? <label className="kw-f"><span>Banco</span><select value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })}><option value="">Escolha o banco</option>{BANKS.map((b) => <option key={b}>{b}</option>)}</select></label> : null}
            <label className="kw-f"><span>Titular</span><input value={f.holder} onChange={(e) => setF({ ...f, holder: e.target.value })} /></label>
            <label className="kw-f"><span>{f.method === 'Multicaixa Express' ? 'Número de telefone' : 'IBAN'}</span><input value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} /></label>
            {err ? <div className="kw-err kw-f-wide">{err}</div> : null}
            <div className="kw-f-wide kw-form-act"><button className="kw-btn kw-btn-primary">Registar conta</button></div>
          </form>
        </Sec>
      ) : null}
    </div>
  );
}

/* ───────────── Preferências: categorias que quero ver e favoritos ───────────── */
function Prefs({ token, products, go, flash }: { token: string; products: MP[]; go(r: Route): void; flash(t: string): void }) {
  const cats = useMemo(() => [...new Set(products.map((p) => p.category).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'pt')), [products]);
  const [likes, setLikes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved] = useSaved();
  useEffect(() => { kw.interests(token).then(setLikes).catch(() => setLikes(readLikes())); }, [token]);
  const toggle = (c: string) => setLikes((x) => (x ?? []).includes(c) ? (x ?? []).filter((y) => y !== c) : [...(x ?? []), c]);
  const save = async () => {
    if (!likes) return;
    setBusy(true);
    try { const v = await kw.saveInterests(token, likes); writeLikes(v); setLikes(v); flash('Preferências guardadas'); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Não foi possível guardar.'); }
    finally { setBusy(false); }
  };
  const all = [...new Set([...cats, ...(likes ?? [])])];
  return (
    <div className="kw-dash kw-sales kv-prefs">
      <Sec title="Categorias que quero ver">
        {likes === null ? <KLoader overlay={false} /> : all.length ? <>
          <div className="kv-likes-act"><button type="button" className="kw-link" onClick={() => setLikes(all)}>Todas</button><button type="button" className="kw-link" onClick={() => setLikes([])}>Limpar</button><small>{likes.length} de {all.length}</small></div>
          <div className="kv-chips">{all.map((c) => <label key={c} className={`kv-chip${likes.includes(c) ? ' on' : ''}`}><input type="checkbox" checked={likes.includes(c)} onChange={() => toggle(c)} /><span>{c}</span></label>)}</div>
          <div className="kv-prefs-act"><button className="kw-btn kw-btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'A guardar…' : 'Guardar'}</button></div>
        </> : <div className="kw-empty2">Sem categorias</div>}
      </Sec>
      <Sec title="Favoritos">
        <div className="kv-fav-row"><span><I d={P.heart} size={18} /><b>{saved.length}</b> {saved.length === 1 ? 'produto guardado' : 'produtos guardados'}</span><button className="kw-btn kw-btn-outline" onClick={() => go({ n: 'saved' })} disabled={!saved.length}>Ver favoritos</button></div>
      </Sec>
    </div>
  );
}

function Profile({ token, me, flash }: { token: string; me: Associate; flash(t: string): void }) {
  const [f, setF] = useState({ name: me.name, email: me.email ?? '', taxId: me.taxId ?? '', province: me.province ?? '', municipality: me.municipality ?? '', address: me.address ?? '', bio: me.bio ?? '' });
  const [photo, setPhoto] = useState<string | null>(me.photoUrl);
  const [pw, setPw] = useState({ current: '', next: '' }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [pwAsk, setPwAsk] = useState<CodeAsk | null>(null); const [pwCode, setPwCode] = useState(''); const [pwErr, setPwErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  // Qualquer fotografia do telemóvel: é reduzida aqui (≤ 640 px, WebP/JPEG) antes de enviar.
  const pick = (file?: File) => { if (!file) return; if (!file.type.startsWith('image/')) { setErr('Escolha uma imagem.'); return; } if (file.size > 15_000_000) { setErr('Imagem demasiado grande (máx. 15 MB).'); return; } setErr(null); void readFileProgress(file).then((d) => reduzirFoto(d)).then(setPhoto); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const a = await kw.saveProfile(token, { ...f, photoUrl: photo }); const s = session.get(); if (s) session.set({ ...s, associate: a }); flash('Perfil guardado'); }
    catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível guardar.'); } finally { setBusy(false); }
  };
  const changePw = async (e?: React.FormEvent) => {
    e?.preventDefault(); setPwErr(null);
    try {
      const r = await kw.password(token, pw.current, pw.next, pwAsk ? pwCode : undefined);
      // A senha nova corta as sessões antigas: guarda já a sessão nova devolvida.
      if (r.token) { const s = session.get(); if (s) session.set({ ...s, token: r.token }, !!localStorage.getItem('ndombaxi.kwanza.session')); }
      setPw({ current: '', next: '' }); setPwAsk(null); setPwCode(''); flash('Senha alterada'); }
    catch (er) { const a = codeAsk(er); if (a) { setPwAsk(a); setPwCode(''); } else setPwErr(er instanceof ApiError ? er.message : 'Não foi possível.'); }
  };
  return (
    <div className="kw-dash kw-sales">
      <div className="kw-hello">
        <span className="kw-hello-ph big">{photo ? <img src={photo} alt="" /> : <b>{me.name.slice(0, 1).toUpperCase()}</b>}</span>
        <div><strong>{me.name}</strong><small>Código {me.code} · {me.phone}</small></div>
        <div className="kw-hello-acts">
          <label className="kw-btn kw-hello-btn" style={{ cursor: 'pointer' }}>{photo ? 'Trocar foto' : 'Carregar foto'}<input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>
          {photo ? <button type="button" className="kw-btn kw-hello-ghost" onClick={() => setPhoto(null)}>Remover</button> : null}
        </div>
      </div>
      <Sec title="Dados pessoais">
        <form className="kw-form2" onSubmit={(e) => void save(e)}>
          <label className="kw-f"><span>Nome completo{me.taxIdVerified ? <em className="kv-fin">Finanças</em> : null}</span><input value={f.name} onChange={set('name')} readOnly={!!me.taxIdVerified} /></label>
          <label className="kw-f"><span>Email</span><input type="email" value={f.email} onChange={set('email')} /></label>
          <label className="kw-f"><span>NIF / BI{me.taxIdVerified ? <em className="kv-fin">Finanças</em> : null}</span><input value={f.taxId} onChange={set('taxId')} readOnly={!!me.taxIdVerified} /></label>
          <label className="kw-f"><span>Província</span><input value={f.province} onChange={set('province')} /></label>
          <label className="kw-f"><span>Município</span><input value={f.municipality} onChange={set('municipality')} /></label>
          <label className="kw-f"><span>Endereço</span><input value={f.address} onChange={set('address')} /></label>
          <label className="kw-f kw-f-wide"><span>Sobre mim</span><textarea value={f.bio} onChange={set('bio')} rows={3} maxLength={400} /></label>
          {err ? <div className="kw-err kw-f-wide">{err}</div> : null}
          <div className="kw-f-wide kw-form-act"><button className="kw-btn kw-btn-primary" disabled={busy}>{busy ? 'A guardar…' : 'Guardar perfil'}</button></div>
        </form>
      </Sec>
      <Sec title="Segurança">
        <form className="kw-form2" onSubmit={(e) => void changePw(e)}>
          <label className="kw-f"><span>Senha atual</span><input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" /></label>
          <label className="kw-f"><span>Nova senha</span><input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></label>
          {pwAsk ? <div className="kw-f-wide"><CodeBox ask={pwAsk} code={pwCode} setCode={setPwCode} onResend={() => void kw.twoFa.code(token).catch(() => undefined)} onEnter={() => void changePw()} /></div> : null}
          {pwErr ? <div className="kw-err kw-f-wide">{pwErr}</div> : null}
          <div className="kw-f-wide kw-form-act"><button className="kw-btn kw-btn-primary" disabled={!!pwAsk && pwCode.length !== askLen(pwAsk)}>{pwAsk ? 'Confirmar código' : 'Mudar senha'}</button></div>
        </form>
        <TwoFaCard token={token} email={me.email} phone={me.phone} />
      </Sec>
      <DeleteAccount token={token} />
    </div>
  );
}

/** Zona de perigo: eliminar a conta (senha + escrever ELIMINAR). */
function DeleteAccount({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState(''); const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const ok = pw.length > 0 && word.trim().toUpperCase() === 'ELIMINAR';
  const run = async (e: React.FormEvent) => {
    e.preventDefault(); if (!ok) return;
    setBusy(true); setErr(null);
    try { await kw.deleteAccount(token, pw, word); session.clear(); window.location.hash = '#/'; }
    catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível eliminar a conta.'); }
    finally { setBusy(false); }
  };
  return (
    <section className="kw-danger" id="eliminar-conta" aria-labelledby="kw-danger-t">
      <div className="kw-danger-h">
        <span className="kw-danger-ico" aria-hidden="true"><I d={P.trash} size={20} /></span>
        <div><h3 id="kw-danger-t">Eliminar conta</h3><p>Apaga os seus dados, publicações e afiliações. Não pode ser desfeito.</p><button type="button" className="kw-link kw-danger-help" onClick={() => window.dispatchEvent(new CustomEvent('kwanza:help', { detail: 'Como elimino a minha conta?' }))}><I d={P.help} size={14} /> Como eliminar a conta</button></div>
        {!open ? <button type="button" className="kw-btn kw-danger-btn" onClick={() => setOpen(true)}>Eliminar conta</button> : null}
      </div>
      {open ? (
        <form className="kw-danger-f" onSubmit={(e) => void run(e)}>
          <ul>
            <li>Nome, telefone, email, fotografia e documento são apagados.</li>
            <li>As publicações saem do LPS Kwanza e as afiliações terminam.</li>
            <li>As vendas e comissões já feitas ficam nas empresas, sem os seus dados.</li>
          </ul>
          <label className="kw-f"><span>Senha</span><PassField value={pw} onChange={setPw} autoComplete="current-password" /></label>
          <label className="kw-f"><span>Escreva <b>ELIMINAR</b></span><input value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
          {err ? <div className="kw-err" role="alert">{err}</div> : null}
          <div className="kw-danger-act">
            <button type="button" className="kw-btn" onClick={() => { setOpen(false); setPw(''); setWord(''); setErr(null); }}>Cancelar</button>
            <button className="kw-btn kw-danger-btn" disabled={!ok || busy}>{busy ? 'A eliminar…' : 'Eliminar definitivamente'}</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}


/** Reduz uma fotografia (data URL) para o perfil: lado maior ≤ 640 px, WebP (ou JPEG). */
function reduzirFoto(src: string, max = 640): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const k = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const ctx = c.getContext('2d'); if (!ctx) { resolve(src); return; }
        ctx.drawImage(img, 0, 0, c.width, c.height);
        let out = c.toDataURL('image/webp', 0.85);
        if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', 0.85);
        resolve(out.length < src.length ? out : src);
      } catch { resolve(src); }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

/** Primeiro acesso com a senha temporária dada pela empresa: define já a senha própria. */
function FirstPassword({ token, onDone }: { token: string; onDone(token: string): void }) {
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (f.next.length < 6) { setErr('A nova senha tem de ter pelo menos 6 caracteres.'); return; }
    if (f.next !== f.again) { setErr('As duas senhas não são iguais.'); return; }
    if (f.next === f.current) { setErr('Escolha uma senha diferente da temporária.'); return; }
    setBusy(true);
    try { const r = await kw.password(token, f.current, f.next); onDone(r.token ?? token); }
    catch (er) { setErr(er instanceof ApiError ? er.message : 'Não foi possível.'); } finally { setBusy(false); }
  };
  return (
    <div className="kk-page"><div className="kk-wrap" style={{ maxWidth: 460 }}>
      <form className="kw-form2" onSubmit={(e) => void save(e)} style={{ display: 'grid', gap: 12 }}>
        <h2 style={{ margin: 0 }}>Defina a sua senha</h2>
        <p style={{ margin: 0 }}>A sua conta foi criada pela empresa com uma senha temporária. Escolha agora a sua senha para continuar.</p>
        <label className="kw-f kw-f-wide"><span>Senha temporária</span><input type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="kw-f kw-f-wide"><span>Nova senha (mínimo 6)</span><input type="password" autoComplete="new-password" required minLength={6} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="kw-f kw-f-wide"><span>Repetir a nova senha</span><input type="password" autoComplete="new-password" required minLength={6} value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
        {err ? <div className="kw-err kw-f-wide">{err}</div> : null}
        <button className="kw-btn kw-btn-primary" disabled={busy}>{busy ? 'A guardar…' : 'Guardar e continuar'}</button>
      </form>
    </div></div>
  );
}

/** Página da loja: logótipo e dados da empresa + todos os produtos dela, com pesquisa e filtros. */
function ShopRoute({ code, products, card, go, flash }: { code: string; products: MP[]; card(p: CatalogProduct): React.ReactNode; go(r: Route): void; flash(t: string): void }) {
  const mine = useMemo(() => products.filter((p) => p.listing.companyCode === code), [products, code]);
  const [st, setSt] = useState<SearchState>({ q: '' });
  const name = mine[0]?.listing.companyName ?? code;
  const cats = useMemo(() => new Set(mine.map((p) => p.category).filter(Boolean)).size, [mine]);
  const off = useMemo(() => distinct(mine.filter((p) => (p.listPrice ?? 0) > p.grossPrice)), [mine]);
  const total = useMemo(() => distinct(mine), [mine]);
  const assoc = useMemo(() => new Set(mine.map((p) => p.listing.associate?.code).filter(Boolean)).size, [mine]);
  useEffect(() => { document.title = `${name} — LPS Kwanza`; }, [name]);
  const share = () => { const url = shopLink(code); void navigator.clipboard?.writeText(url).then(() => flash('Ligação da loja copiada'), () => undefined); };
  return (
    <div className="kk-page"><div className="kk-wrap">
      <section className="kv-shop-hero">
        <CompanyLogo code={code} />
        <div className="kv-shop-id"><h1>{name}</h1><p>Empresa no LPS Kwanza</p>
          <ul className="kv-shop-stats"><li><b>{total}</b> {total === 1 ? 'produto' : 'produtos'}</li><li><b>{cats}</b> {cats === 1 ? 'categoria' : 'categorias'}</li>{off ? <li><b>{off}</b> com desconto</li> : null}{assoc ? <li><b>{assoc}</b> {assoc === 1 ? 'associado' : 'associados'}</li> : null}</ul>
        </div>
        <div className="kv-shop-act">
          <label className="kv-shop-q"><I d={P.search} size={16} /><input type="search" value={st.q} onChange={(e) => setSt({ ...st, q: e.target.value, any: undefined })} placeholder={`Pesquisar em ${name}`} aria-label="Pesquisar nesta loja" onKeyDown={(e) => { if (e.key === 'Escape' && st.q) { e.preventDefault(); setSt({ q: '' }); } }} />{st.q ? <button type="button" className="kv-q-clear" onClick={() => setSt({ q: '' })} aria-label="Limpar pesquisa"><I d={P.close} size={16} /></button> : null}</label>
          <button type="button" className="kw-btn" onClick={share}><I d={P.share} size={16} /> Partilhar</button>
        </div>
      </section>
      {mine.length ? <Search products={mine} state={st} card={card} onState={setSt} popularity={POP} catMenu={false} />
        : <div className="kw-empty"><p>Esta loja ainda não tem produtos publicados.</p><button className="kw-btn kw-btn-primary" onClick={() => go({ n: 'search', s: { q: '' } })}>Ver todos os produtos</button></div>}
    </div></div>
  );
}

/** Logótipo ATUAL da empresa (o mesmo do painel da empresa); sem logótipo → ícone de loja. */
function CompanyLogo({ code }: { code: string }) {
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [code]);
  return <span className="kk-store-ic">{bad ? <I d={P.bag} size={22} /> : <img src={`${API_URL}/kwanza/media/c/${encodeURIComponent(code)}`} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />}</span>;
}

/** Oferta da hora: grande, com preço antigo, poupança e contagem até à próxima. */
function DealOfDay({ p, left, onOpen, onMore }: { p: MP; left: [string, string]; onOpen(): void; onMore(): void }) {
  const l = p.listing; const d = off(l); const save = d > 0 && l.listPrice ? l.listPrice - l.grossPrice : 0;
  return (
    <section className="kv-deal kw-reveal" aria-label="Oferta da hora">
      <button className="kv-deal-img" onClick={onOpen} tabIndex={-1} aria-hidden="true"><img src={p.imageUrl as string} alt="" loading="lazy" decoding="async" /></button>
      <div className="kv-deal-tx">
        <span className="kv-deal-tag"><I d={P.bolt} size={13} />{d > 0 ? 'Oferta da hora' : 'Destaque da hora'}</span>
        <h2>{p.name}</h2>
        <p className="kv-deal-shop">{l.companyName}</p>
        <div className="kv-deal-price">
          <b>{kz(l.grossPrice)}</b>
          {d > 0 && l.listPrice ? <><s>{kz(l.listPrice)}</s><span className="kv-deal-off">-{d}%</span></> : null}
        </div>
        {save > 0 ? <p className="kv-deal-save">Poupa {kz(save)}</p> : null}
        <div className="kv-deal-clock" aria-label={`Muda em ${left[0]} minutos`}>
          <small>Muda em</small>{left.map((v, i) => <span key={i}><b>{v}</b><i>{['min', 's'][i]}</i></span>)}
        </div>
        <div className="kv-deal-cta">
          <button className="kv-deal-go" onClick={onOpen}>Comprar agora</button>
          {d > 0 ? <button className="kv-deal-more" onClick={onMore}>Ver todas as promoções</button> : null}
        </div>
      </div>
    </section>
  );
}

/* ───────────── lista partilhada por um associado (#/s/<id>) ───────────── */
/** Produtos que um associado partilhou de uma vez: ficam com o código dele (comissão) durante 30 dias. */
function SharedRoute({ id, products, card, go }: { id: string; products: MP[]; card(p: CatalogProduct): React.ReactNode; go(r: Route): void }) {
  const [d, setD] = useState<Awaited<ReturnType<typeof kw.share>> | null | undefined>(undefined);
  useEffect(() => { kw.share(id).then(setD).catch(() => setD(null)); }, [id]);
  useEffect(() => {
    if (!d || !/^[A-Za-z0-9]{6}$/.test(d.associateCode)) return;
    for (const i of d.items) { try { localStorage.setItem(`kw.ref.${i.companyCode}.${i.productCode}`, JSON.stringify({ a: d.associateCode.toUpperCase(), at: Date.now() })); } catch { /* sem armazenamento */ } }
  }, [d]);
  if (d === undefined) return <KLoader overlay={false} />;
  if (!d) return <div className="kk-page"><div className="kk-wrap kk-empty"><p>Ligação indisponível</p><button className="kw-btn kw-btn-primary" onClick={() => go({ n: 'home' })}>Ir para o LPS Kwanza</button></div></div>;
  const by = new Map(products.map((p) => [`${p.listing.companyCode}::${p.listing.productCode}`, p] as const));
  // Os produtos da lista pública são os da empresa; a ligação do associado leva o código dele.
  const list = d.items.map((i) => by.get(`${i.companyCode}::${i.productCode}`)).filter((p): p is MP => !!p);
  return (
    <div className="kk-page"><div className="kk-wrap">
      <header className="kk-shared-h"><div><h1>{list.length} {list.length === 1 ? 'produto' : 'produtos'}</h1>{d.associateName ? <small>Partilhado por {d.associateName}</small> : null}</div></header>
      {list.length ? <div className="kk-grid">{list.map((p) => <div key={p.code}>{card(p)}</div>)}</div> : <div className="kk-empty">Estes produtos já não estão à venda</div>}
    </div></div>
  );
}
