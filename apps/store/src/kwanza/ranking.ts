import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { API_URL } from '../config';
import type { Listing } from './api';

/*
 * LPS KWANZA — ORDENAÇÃO «ESTILO FACEBOOK», no aparelho.
 * Etapas (as que a Meta descreve para o feed): inventário → sinais → previsões → pontuação → diversidade.
 *  - Sinais globais vêm do servidor (GET /kwanza/signals): tendência recente com decaimento,
 *    gostos/não gostos, avaliações e a localização das lojas.
 *  - Sinais pessoais ficam SÓ no telemóvel: o histórico do que o cliente viu/gostou/comprou
 *    (afinidade por categoria e por loja) e a posição do GPS — nunca são enviados.
 *  - O mesmo produto vendido por várias empresas ou associados agrupa-se: no feed aparece a
 *    melhor oferta (mais perto, melhor preço, melhor avaliada) e as outras ficam em «Outras ofertas».
 */

type Kind = 'VIEW' | 'LIKE' | 'SAVE' | 'SHARE' | 'CART' | 'BUY';
type Sig = [number, number, number, number, number]; // tendência, gostos, não gostos, média, nº avaliações
interface Signals { products: Record<string, Sig>; geo: Record<string, [number, number]> }

const LS_VID = 'kw.vid', LS_AFF = 'kw.aff', LS_GEO = 'kw.geo';
const AFF_W: Record<Kind, number> = { VIEW: 1, LIKE: 3, SAVE: 3, SHARE: 4, CART: 5, BUY: 8 };
/** Meia-vida da afinidade pessoal: 14 dias. */
const AFF_HALF = 14 * 86400_000;

const ls = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
};

/* ── visitante anónimo (só para não contar duas vezes a mesma interação) ── */
function visitor(): string {
  let v = ls.get(LS_VID);
  if (!v || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    v = Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
    ls.set(LS_VID, v);
  }
  return v;
}

/* ── interações: fila enviada em lotes ── */
let queue: Array<{ c: string; p: string; k: Kind }> = [];
let timer: number | null = null;
function flush() {
  if (timer !== null) { window.clearTimeout(timer); timer = null; }
  if (!queue.length) return;
  const items = queue.splice(0, 50);
  const body = JSON.stringify({ visitor: visitor(), items });
  const url = `${API_URL}/kwanza/events`;
  try {
    // keepalive: o lote chega mesmo quando a página é fechada.
    void fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => undefined);
  } catch { /* sem rede: perde-se só a estatística */ }
  if (queue.length) timer = window.setTimeout(flush, 1000);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

/** Afinidade pessoal guardada no aparelho: categoria e loja → pontos com decaimento. */
interface Aff { t: number; cat: Record<string, number>; co: Record<string, number> }
function readAff(): Aff {
  try { const a = JSON.parse(ls.get(LS_AFF) || 'null') as Aff | null; if (a && a.cat && a.co) return a; } catch { /* corrompido */ }
  return { t: Date.now(), cat: {}, co: {} };
}
function decay(a: Aff): Aff {
  const k = Math.pow(0.5, (Date.now() - a.t) / AFF_HALF);
  if (k > 0.999) return a;
  const f = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([x, v]) => [x, v * k] as const).filter(([, v]) => v > 0.05));
  return { t: Date.now(), cat: f(a.cat), co: f(a.co) };
}
let aff = decay(readAff());
let affVer = 0;
const affSubs = new Set<() => void>();

/** Regista uma interação com um produto (estatística global + afinidade pessoal no aparelho). */
export function track(kind: Kind, l: Pick<Listing, 'companyCode' | 'productCode' | 'category'>) {
  if (!l?.companyCode || !l.productCode) return;
  // A compra é registada pelo servidor no checkout (não se aceita do aparelho); aqui conta só para a afinidade local.
  if (kind !== 'BUY') {
    queue.push({ c: l.companyCode.slice(0, 60), p: l.productCode.slice(0, 80), k: kind });
    if (queue.length >= 20) flush(); else if (timer === null) timer = window.setTimeout(flush, 8000);
  }
  aff = decay(aff);
  const w = AFF_W[kind];
  if (l.category) aff.cat[l.category] = (aff.cat[l.category] ?? 0) + w;
  aff.co[l.companyCode] = (aff.co[l.companyCode] ?? 0) + w;
  ls.set(LS_AFF, JSON.stringify(aff));
  // A vista não reordena a página aberta; as ações fortes sim (na próxima pintura).
  if (kind !== 'VIEW') { affVer++; affSubs.forEach((f) => f()); }
}

/* ── sinais globais (60 s em memória) ── */
let sig: Signals | null = null;
let sigAt = 0;
let sigLoading: Promise<void> | null = null;
const sigSubs = new Set<() => void>();
function loadSignals() {
  if (sigLoading || (sig && Date.now() - sigAt < 60_000)) return;
  sigLoading = fetch(`${API_URL}/kwanza/signals`).then((r) => (r.ok ? r.json() : null)).then((v: Signals | null) => {
    if (v && v.products && v.geo) { sig = v; sigAt = Date.now(); sigSubs.forEach((f) => f()); }
  }).catch(() => undefined).finally(() => { sigLoading = null; });
}

/* ── GPS: só com autorização; a posição fica no aparelho ── */
type GeoState = { on: boolean; pos: [number, number] | null; busy: boolean; denied: boolean };
let geo: GeoState = { on: ls.get(LS_GEO) === 'on', pos: null, busy: false, denied: false };
const geoSubs = new Set<() => void>();
const setGeo = (g: Partial<GeoState>) => { geo = { ...geo, ...g }; geoSubs.forEach((f) => f()); };
function locate() {
  if (!('geolocation' in navigator)) { setGeo({ on: false, denied: true }); return; }
  setGeo({ busy: true });
  navigator.geolocation.getCurrentPosition(
    (p) => setGeo({ busy: false, denied: false, pos: [Math.round(p.coords.latitude * 1000) / 1000, Math.round(p.coords.longitude * 1000) / 1000] }),
    () => { ls.set(LS_GEO, 'off'); setGeo({ on: false, busy: false, denied: true, pos: null }); },
    { enableHighAccuracy: false, maximumAge: 10 * 60_000, timeout: 15_000 },
  );
}
/** Liga/desliga «Perto de mim». Ligar pede a autorização do GPS ao sistema. */
export function setNearMe(on: boolean) {
  ls.set(LS_GEO, on ? 'on' : 'off');
  setGeo({ on, pos: on ? geo.pos : null });
  if (on) locate();
}
export function useNearMe(): GeoState {
  const g = useSyncExternalStore((f) => { geoSubs.add(f); return () => { geoSubs.delete(f); }; }, () => geo);
  useEffect(() => { if (geo.on && !geo.pos && !geo.busy) locate(); }, []);
  return g;
}

/** Distância em km (Haversine). */
export function km(a: [number, number], b: [number, number]): number {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Nome normalizado: agrupa o mesmo produto vendido por várias lojas/associados. */
const keyCache = new Map<string, string>();
export function sameKey(name: string): string {
  // Guardado: com milhares de produtos o mesmo nome era normalizado a cada atualização da lista.
  const hit = keyCache.get(name);
  if (hit !== undefined) return hit;
  if (keyCache.size > 20_000) keyCache.clear();
  const k = sameKeyRaw(name);
  keyCache.set(name, k);
  return k;
}
function sameKeyRaw(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b(de|da|do|das|dos|e|com|para|o|a|os|as)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface RankCtx { sig: Signals | null; aff: Aff; likes: string[]; pos: [number, number] | null }
type Item = { listing: Listing; imageUrl?: string | null; category?: string | null };

/** Distância (km) da loja deste produto, se houver GPS e a loja tiver localização. */
export function distanceOf(l: Listing, ctx: Pick<RankCtx, 'sig' | 'pos'>): number | null {
  const g = ctx.pos && ctx.sig?.geo[l.companyCode];
  return g && ctx.pos ? km(ctx.pos, g) : null;
}

/** Pontuação de relevância de um produto para ESTE cliente (maior = primeiro). */
export function score(p: Item, ctx: RankCtx): number {
  const l = p.listing;
  const s = ctx.sig?.products[`${l.companyCode}::${l.productCode}`];
  const [trend, up, down, avg, n] = s ?? [0, 0, 0, 0, 0];
  let v = 0;
  v += 1.2 * Math.log1p(trend);                         // tendência recente (decai com o tempo)
  v += 0.8 * Math.log1p(l.sold ?? 0);                   // vendas
  v += 0.35 * Math.log1p(l.views ?? 0);                 // visualizações
  v += 1.6 * ((up + 1) / (up + down + 2) - 0.5);        // gostos vs não gostos (suavizado)
  v += 0.6 * (((avg * n) + 3.5 * 3) / (n + 3) - 3.5);   // avaliação bayesiana (poucas avaliações pesam pouco)
  if (p.imageUrl) v += 0.6;                             // aspeto profissional
  if (!l.inStock) v -= 2.5;                             // sem stock desce
  if (l.listPrice && l.listPrice > l.grossPrice) v += 0.4 * Math.min(1, (1 - l.grossPrice / l.listPrice) * 2);
  const cat = p.category ?? l.category;
  if (cat) {
    v += 0.9 * Math.log1p(ctx.aff.cat[cat] ?? 0);        // afinidade pessoal à categoria
    if (ctx.likes.includes(cat)) v += 0.8;              // interesses escolhidos no registo
  }
  v += 0.4 * Math.log1p(ctx.aff.co[l.companyCode] ?? 0); // loja onde já comprou/gostou
  const d = distanceOf(l, ctx);
  if (d !== null) v += 2.2 * Math.exp(-d / 10);         // proximidade: 0 km → +2,2; 10 km → +0,8
  return v;
}

/**
 * Ordena para o feed: pontuação → agrupamento do mesmo produto (fica a melhor oferta à frente;
 * as outras vão para o fim) → diversidade (nunca mais de 2 seguidos da mesma loja).
 */
export function rankFeed<T extends Item & { name: string }>(list: T[], ctx: RankCtx): T[] {
  const scored = list.map((p) => ({ p, s: score(p, ctx) })).sort((a, b) => b.s - a.s);
  const seen = new Set<string>();
  const first: typeof scored = [], rest: typeof scored = [];
  for (const x of scored) { const k = sameKey(x.p.name); if (k && seen.has(k)) rest.push(x); else { seen.add(k); first.push(x); } }
  // Diversidade: depois de 2 seguidos da mesma loja, vai buscar o primeiro de outra loja entre os 8
  // seguintes. Marca os já usados em vez de os tirar da lista (tirar e procurar na lista inteira
  // crescia ao quadrado: com 2000+ produtos de uma loja a página parava).
  const out: T[] = [];
  const used = new Uint8Array(first.length);
  let head = 0;
  while (out.length < first.length) {
    while (used[head]) head++;
    const a = out[out.length - 1]?.listing.companyCode, b = out[out.length - 2]?.listing.companyCode;
    let i = head;
    if (a && a === b) {
      for (let k = head, seen8 = 0; k < first.length && seen8 < 8; k++) {
        if (used[k]) continue;
        if (first[k].p.listing.companyCode !== a) { if (seen8 > 0) i = k; break; }
        seen8++;
      }
    }
    used[i] = 1;
    out.push(first[i].p);
  }
  // Com fotografia primeiro; sem fotografia aparecem no fim.
  const all = [...out, ...rest.map((x) => x.p)];
  return [...all.filter((p) => !!p.imageUrl), ...all.filter((p) => !p.imageUrl)];
}

/** Outras ofertas do mesmo produto (outras lojas/associados), da melhor para a pior. */
export function otherOffers<T extends Item & { name: string; code: string }>(list: T[], current: { name: string; code: string }, ctx: RankCtx): T[] {
  const k = sameKey(current.name);
  if (!k) return [];
  return list.filter((p) => p.code !== current.code && sameKey(p.name) === k)
    .map((p) => ({ p, s: score(p, ctx) - 0.002 * p.listing.grossPrice / 100 }))
    .sort((a, b) => b.s - a.s).map((x) => x.p);
}

/** Contexto de ordenação reativo (sinais, afinidade, interesses e GPS). */
export function useRankCtx(likes: string[]): RankCtx {
  const s = useSyncExternalStore((f) => { sigSubs.add(f); return () => { sigSubs.delete(f); }; }, () => sig);
  const ver = useSyncExternalStore((f) => { affSubs.add(f); return () => { affSubs.delete(f); }; }, () => affVer);
  const g = useNearMe();
  useEffect(() => { loadSignals(); const t = window.setInterval(loadSignals, 60_000); return () => window.clearInterval(t); }, []);
  const likesKey = likes.join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ sig: s, aff, likes, pos: g.on ? g.pos : null }), [s, ver, likesKey, g.on, g.pos]);
}
