import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KWANZA_APP } from '../config';
import { isNativeApp } from '../native';
import { appleSplash } from './appleSplash';
import { nomesApple } from './nomesApple';
import { VideoAula } from './VideoAula';
import '../kwanza/apps.css';

/**
 * Instalar o LPS Kwanza e a Loja online como a Afro instala as suas apps: direto do navegador
 * (app web), sem ficheiros APK/EXE. Nada de «app de origem desconhecida» nem de permissões para
 * instalar apps: o próprio navegador instala, mete o ícone no ecrã principal / menu Iniciar / Dock,
 * e a app abre em janela própria. Atualiza-se sozinha (é sempre a versão do site).
 *  • Android, Windows, Mac e Linux com Chrome, Edge, Samsung ou Opera: o toque em «Instalar» abre LOGO
 *    a janela do navegador (sem passos nossos pelo meio); aceita-se e o ícone fica no aparelho.
 *  • iPhone e iPad: nenhum navegador deixa um site instalar-se com um botão (regra da Apple). Damos os
 *    passos certos, já com a seta a apontar o botão, para CADA navegador e versão (Safari 26 tem o Partilhar dentro de «···»; Chrome,
 *    Edge e Firefox do iOS 16.4+ também adicionam ao ecrã principal) e o botão «Mostrar onde tocar».
 *  • Mac: Safari 17+ «Adicionar à Dock»; Chrome/Edge «Instalar»; Firefox e Safari antigo → outro navegador.
 *  • Navegador dentro de outra app (Instagram, Facebook, TikTok…): «Abrir no Safari/Chrome» ou copiar a ligação.
 */
export type WebApp = 'kwanza' | 'loja';
type Os = 'android' | 'ios' | 'windows' | 'mac';

const APPS: Record<WebApp, { name: string; manifest: string; icon: string; /** Ícone para a Apple: 180 px, sem transparência. */ toque: string; theme: string; fundo: string; url: string }> = {
  kwanza: { name: 'LPS Kwanza', manifest: '/kwanza.webmanifest', icon: '/kwanza-icon-192.png', toque: '/kwanza-icon-180.png?v=6', theme: '#1a24c4', fundo: '#0a1445', url: 'https://loja.lpsvendas.com.de/kwanza' },
  loja: { name: 'LPS Loja', manifest: '/loja.webmanifest', icon: '/loja-icon-192.png', toque: '/apple-touch-icon.png?v=6', theme: '#0f62fe', fundo: '#f8fbff', url: 'https://loja.lpsvendas.com.de/' },
};

/**
 * Já está a correr como app instalada (web)? Então não se mostra nada de instalar.
 * No Android a app abre em ecrã inteiro (`fullscreen`). Lê-se UMA vez, ao abrir: um vídeo em ecrã
 * inteiro no navegador também responde `fullscreen` e não faz da página uma app.
 */
const RUNS_INSTALLED = (() => {
  if (typeof window === 'undefined') return false;
  const mode = (m: string) => !!window.matchMedia?.(`(display-mode: ${m})`).matches;
  return mode('standalone') || mode('window-controls-overlay') || (mode('fullscreen') && /android/i.test(navigator.userAgent))
    || (navigator as unknown as { standalone?: boolean }).standalone === true;
})();
export const isInstalledWebApp = () => RUNS_INSTALLED;

/**
 * A app instalada abre a COBRIR o ecrã. No telemóvel trata disso o manifesto (Android) e a Apple; no
 * computador a janela abria pequena, com o tamanho da última vez: aqui ocupa o ecrã todo ao arrancar.
 */
export function coverScreen(): void {
  if (!RUNS_INSTALLED || detectOs() === 'android' || detectOs() === 'ios') return;
  try {
    const s = window.screen as Screen & { availLeft?: number; availTop?: number };
    window.moveTo(s.availLeft ?? 0, s.availTop ?? 0);
    window.resizeTo(s.availWidth, s.availHeight);
  } catch { /* o navegador não deixa: fica como estava */ }
}

/** A app ANTIGA (APK Android ou programa Windows com instalador): é a que tem de migrar. */
export const isOldNativeApp = () => isNativeApp || !!KWANZA_APP;

export function detectOs(): Os {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/macintosh|mac os x/i.test(ua)) return 'mac';
  return 'windows';
}
const isSafari = () => /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

/** Navegador e versões, para dar os passos certos a cada pessoa. */
type Browser = 'safari' | 'chrome' | 'edge' | 'firefox' | 'samsung' | 'opera' | 'inapp' | 'other';
export interface Env { os: Os; ipad: boolean; browser: Browser; inApp: string | null; ios: number; safari: number }
const IN_APP: [RegExp, string][] = [
  [/Instagram/i, 'Instagram'], [/FBAN|FBAV|FB_IAB|FBIOS/i, 'Facebook'], [/musical_ly|Bytedance|TikTok/i, 'TikTok'],
  [/Snapchat/i, 'Snapchat'], [/LinkedInApp/i, 'LinkedIn'], [/Twitter/i, 'X'], [/Pinterest/i, 'Pinterest'], [/Line\//i, 'LINE'],
  [/\bGSA\//i, 'Google'], [/; wv\)/i, 'outra app'],
];
export function detectEnv(): Env {
  const ua = navigator.userAgent;
  const os = detectOs();
  const ipad = os === 'ios' && (/ipad/i.test(ua) || /macintosh/i.test(ua));
  const inApp = IN_APP.find(([re]) => re.test(ua))?.[1] ?? null;
  const ver = (re: RegExp) => Number(ua.match(re)?.[1] ?? 0);
  const safari = ver(/Version\/(\d+)/);
  // O Safari 26 continua a dizer «OS 18_6» no endereço do navegador: a versão real vem em «Version/26».
  // iOS com a versão menor (16.4 = 16.04): só a partir do 16.4 o Chrome/Edge/Firefox adicionam ao ecrã principal.
  const m = ua.match(/OS (\d+)[_.](\d+)/);
  const osVer = m ? Number(m[1]) + Number(m[2]) / 100 : 0;
  const ios = os === 'ios' ? Math.max(osVer, /CriOS|EdgiOS|FxiOS|OPiOS/.test(ua) ? 0 : safari) : 0;
  let browser: Browser = 'other';
  if (inApp) browser = 'inapp';
  else if (/EdgiOS|EdgA|Edg\//.test(ua)) browser = 'edge';
  else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
  else if (/OPiOS|OPR\/|Opera/.test(ua)) browser = 'opera';
  else if (/FxiOS|Firefox\//.test(ua)) browser = 'firefox';
  else if (/CriOS|Chrome\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua) && safari) browser = 'safari';
  else if (os === 'ios') browser = 'inapp'; // vista web sem «Safari» no nome: está dentro de outra app
  return { os, ipad, browser, inApp: inApp ?? (browser === 'inapp' ? 'outra app' : null), ios, safari };
}

/** Ícones como aparecem no navegador, para a pessoa os reconhecer. */
const ShareGlyph = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l4.2 4.2-1.4 1.4L13 6.3V15h-2V6.3L9.2 8.1 7.8 6.7zM5 10h3v2H6v8h12v-8h-2v-2h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1" /></svg>;
const MoreGlyph = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
const MaisGlyph = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.4 8.2 12 14.8l6.6-6.6L20 9.6l-8 8-8-8z" /></svg>;
const MenuGlyph = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4z" /></svg>;
const DotsV = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>;

/** Onde fica o botão a tocar (para a seta do «Mostrar onde tocar»). */
type Spot = 'bottom' | 'bottom-menu' | 'bottom-right' | 'top-right' | 'top-left';

/** Evento do Chrome/Edge para instalar com um toque (guardado cedo: só dispara uma vez por página). */
interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
const cedoGuardado = () => (typeof window === 'undefined' ? null : (window as unknown as { __lpsInstalar?: InstallEvent }).__lpsInstalar ?? null);
let deferred: InstallEvent | null = cedoGuardado(); // chegou antes da app: guardou-o o /instalar.js
const subs = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallEvent; subs.forEach((f) => f()); });
  window.addEventListener('appinstalled', () => { deferred = null; subs.forEach((f) => f()); });
}
function useCanPrompt(): boolean {
  const [can, setCan] = useState(!!deferred);
  useEffect(() => { const f = () => setCan(!!deferred); subs.add(f); f(); return () => { subs.delete(f); }; }, []);
  return can;
}
/** Este navegador instala com um toque? (Chrome, Edge, Samsung, Opera… nunca no iPhone, Safari ou Firefox.) */
const oneTapBrowser = () => typeof window !== 'undefined' && 'onbeforeinstallprompt' in window;
/** O navegador só autoriza a janela depois de ler o manifesto: se o toque chegar antes, espera por ele. */
function promptReady(ms: number): Promise<boolean> {
  if (deferred || !oneTapBrowser()) return Promise.resolve(!!deferred);
  return new Promise((resolve) => {
    const end = () => { subs.delete(check); window.clearTimeout(t); resolve(!!deferred); };
    const check = () => { if (deferred) end(); };
    const t = window.setTimeout(end, ms); // o toque só vale ~5 s para o navegador
    subs.add(check);
  });
}
/** Android: abre esta página no Chrome (que instala com um toque), venha a pessoa de que navegador vier. */
const chromeIntent = (link: string) => `intent://${link.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
/** Já instalada neste aparelho? (Chrome; os outros não respondem.) */
async function alreadyInstalled(): Promise<boolean> {
  const n = navigator as unknown as { getInstalledRelatedApps?: () => Promise<unknown[]> };
  try { return !!(await n.getInstalledRelatedApps?.())?.length; } catch { return false; }
}
/** Abre a janela de instalação do navegador. Devolve true se o utilizador aceitou. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  try { await e.prompt(); } catch (err) { // o toque já passou há muito: fica o botão «Instalar» à espera de outro
    if ((err as Error)?.name === 'InvalidStateError' && deferred === e) { deferred = null; subs.forEach((f) => f()); } // este aviso já foi gasto
    return false;
  }
  if (deferred === e) { deferred = null; subs.forEach((f) => f()); } // recusou: o navegador pode já ter mandado outro
  const c = await e.userChoice.catch(() => ({ outcome: 'dismissed' }));
  return c.outcome === 'accepted';
}

/** Liga o manifesto da app (nome, ícones, janela própria). Sem ele o navegador não oferece «Instalar». */
export function useWebAppManifest(app: WebApp): void {
  useEffect(() => {
    if (isOldNativeApp()) return;
    const a = APPS[app];
    const old = document.querySelector('link[rel="manifest"]');
    const certo = old?.getAttribute('href') === a.manifest; // já lá está desde o arranque (/instalar.js): trocá-lo recomeçava tudo
    if (!certo && old) { old.remove(); deferred = null; } // a autorização era da outra app
    const els: Element[] = [];
    const link = (rel: string, href: string, extra: Record<string, string> = {}) => {
      const l = document.createElement('link'); l.rel = rel; l.href = href;
      for (const [k, v] of Object.entries(extra)) l.setAttribute(k, v);
      document.head.appendChild(l); els.push(l);
    };
    const meta = (name: string, content: string) => { const m = document.createElement('meta'); m.name = name; m.content = content; document.head.appendChild(m); els.push(m); };
    if (!certo) link('manifest', a.manifest);
    // Um só ícone para a Apple, com o tamanho escrito. Sem «180x180» o Safari do Mac ignora-o e vai buscar o da raiz do
    // site: na Dock o LPS Kwanza ficava com o saco da Loja (medido em qa/mac/icones.py).
    const toque = document.querySelector('link[rel="apple-touch-icon"]'), toqueAntes = toque?.getAttribute('href');
    if (!toque) link('apple-touch-icon', a.toque, { sizes: '180x180' });
    else if (toqueAntes !== a.toque) { toque.setAttribute('sizes', '180x180'); toque.setAttribute('href', a.toque); }
    meta('apple-mobile-web-app-capable', 'yes');
    meta('mobile-web-app-capable', 'yes');
    meta('apple-mobile-web-app-title', a.name);
    // iPhone: o Kwanza ocupa o ecrã até ao topo (o cabeçalho azul passa por baixo das horas). Na Loja o
    // topo é branco: com esse modo as horas, brancas, deixavam de se ver.
    if (app === 'kwanza') meta('apple-mobile-web-app-status-bar-style', 'black-translucent');
    // O service worker (o mesmo das notificações) torna a app instalável no Chrome/Edge.
    void navigator.serviceWorker?.register('/push-sw.js', { scope: '/' }).catch(() => undefined);
    // iPhone e iPad: ao abrir pelo ícone vê-se logo o logótipo, e não um ecrã branco.
    const semSplash = detectOs() === 'ios' && !RUNS_INSTALLED ? appleSplash(a.icon.replace('192', '512'), a.fundo, detectEnv().ipad) : undefined;
    return () => { semSplash?.(); for (const e of els) e.remove(); if (toque && toqueAntes) toque.setAttribute('href', toqueAntes); };
  }, [app]);
}

/** Passos (e onde aponta a seta) nos navegadores da Apple, que não deixam um site instalar-se sozinho. */
function guideFor(env: Env): { at: Spot; steps: React.ReactNode[] } | null {
  const n = nomesApple();
  if (env.os === 'mac') return env.browser === 'safari' && env.safari >= 17 ? {
    at: 'top-right',
    steps: [<>Clique em <b>{n.partilhar}</b> <ShareGlyph />, em cima à direita (ou menu <b>{n.ficheiro}</b>)</>, <>Escolha <b>{n.dock}</b></>, <>Clique em <b>{n.adicionar}</b>: a app fica {n.dock.includes("ao Dock") ? "no" : "na"} Dock</>],
  } : null;
  if (env.os !== 'ios' || env.browser === 'inapp' || (env.browser !== 'safari' && env.ios > 0 && env.ios < 16.04)) return null;
  // iOS 26: a lista vem encolhida. O último botão da fila de baixo abre-a: «Mais» até ao 26.2, «Ver mais» nos seguintes.
  const add = env.ios >= 27 ? <>Desça a lista (se aparecer <MaisGlyph /> <b>{n.verMais}</b>, toque nele) e toque em <b>{n.ecra}</b></> : env.ios >= 26 ? <>Na fila de baixo, toque no último botão (<MoreGlyph /> <b>{n.mais}</b> ou <MaisGlyph /> <b>{n.verMais}</b>) e depois em <b>{n.ecra}</b></> : <>Deslize e toque em <b>{n.ecra}</b></>;
  if (env.browser === 'safari') {
    const ios26 = env.ios >= 26;
    return {
      // iOS 27: o Partilhar saiu do «···» (que já não existe) para o menu da página, à esquerda do endereço.
      at: env.ipad ? 'top-right' : env.ios >= 27 ? 'bottom-menu' : ios26 ? 'bottom-right' : 'bottom',
      steps: [
        env.ipad ? <>Toque em <b>{n.partilhar}</b> <ShareGlyph /> em cima, à direita{ios26 ? <> (ou em {env.ios >= 27 ? <MenuGlyph /> : <MoreGlyph />} ▸ <b>{n.partilhar}</b>)</> : null}</>
          : env.ios >= 27 ? <>Em baixo, à <b>esquerda do endereço</b>, toque em <MenuGlyph /> (<b>{n.menu}</b>) e depois em <b>{n.partilhar}</b> <ShareGlyph />. Se já vir <ShareGlyph /> em baixo, toque logo aí</>
          : ios26 ? <>Toque em <MoreGlyph /> (<b>{n.mais}</b>), em baixo à direita, e depois em <b>{n.partilhar}</b> <ShareGlyph /></>
            : <>Toque em <b>{n.partilhar}</b> <ShareGlyph />, na barra de baixo</>,
        add,
        ios26 ? <>Deixe <b>{n.appWeb}</b> ligado e toque em <b>{n.adicionar}</b>. O ícone pode ficar na página ao lado do ecrã principal</> : <>Toque em <b>{n.adicionar}</b>, em cima à direita. O ícone pode ficar na página ao lado do ecrã principal</>,
      ],
    };
  }
  if (env.browser === 'chrome') return {
    at: 'top-right',
    steps: [<>Toque em <b>{n.partilhar}</b> <ShareGlyph /> na barra do endereço, à direita (ou <MoreGlyph /> ▸ <b>{n.partilhar}</b>)</>, add, <>Toque em <b>{n.adicionar}</b></>],
  };
  return {
    at: 'bottom-right',
    steps: [<>Abra {env.browser === 'firefox' ? <>o menu <b>≡</b></> : <>o menu <MoreGlyph /></>} e toque em <b>{n.partilhar}</b> <ShareGlyph /></>, add, <>Toque em <b>{n.adicionar}</b></>],
  };
}

/** Uma só janela por página; os botões só a abrem. */
let openInstall: (() => void) | null = null;
/** Toque em «Instalar» mal a página abre, antes de a janela estar pronta: guarda-se, não se perde. */
let cedo = false;
export const showInstall = () => { if (openInstall) openInstall(); else cedo = true; };

/** Botão «Instalar app» (some quando já está instalada ou na app antiga, que tem o aviso de migração). */
export function InstallButton({ className, children, label }: { className?: string; children: React.ReactNode; label?: string }) {
  if (isInstalledWebApp() || isOldNativeApp()) return null;
  return <button type="button" className={className} aria-label={label} title={label} onClick={showInstall}>{children}</button>;
}

/** Monta a janela de instalação (e abre-a sozinha quando a página vem com ?instalar=1). */
export function InstallHost({ app }: { app: WebApp }) {
  useWebAppManifest(app);
  useEffect(coverScreen, []);
  // Computador: ao instalar, o navegador passa ESTA página para a janela da app. Recomeça já como app (sem janelas nem botões de instalar).
  useEffect(() => {
    if (RUNS_INSTALLED) return;
    const m = window.matchMedia?.('(display-mode: standalone)'); const f = () => { if (m.matches) location.reload(); };
    m?.addEventListener?.('change', f); return () => m?.removeEventListener?.('change', f);
  }, []);
  if (isInstalledWebApp() || isOldNativeApp()) return null;
  return createPortal(<InstallDialog app={app} />, document.body);
}

/** Veio da app antiga (o botão «Atualizar Agora» dela abre aqui)? Mantém-se enquanto o separador viver. */
const FROM_OLD = 'lps.veio-da-app-antiga';
const fromOldApp = () => { try { return sessionStorage.getItem(FROM_OLD) === '1'; } catch { return false; } };

function InstallDialog({ app }: { app: WebApp }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const a = APPS[app];
  const can = useCanPrompt();
  const [done, setDone] = useState<false | 'agora' | 'antes'>(false);
  const [waiting, setWaiting] = useState<false | 'espera' | 'toque'>(false);
  const startRef = useRef<() => void>(() => undefined);
  const autoRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    openInstall = () => startRef.current();
    if (cedo) { cedo = false; startRef.current(); }
    // Ligação «Instalar» da página de transferências ou da app antiga: abre logo.
    const q = new URLSearchParams(location.search);
    let t = 0;
    if (q.get('instalar') === '1') {
      if (q.get('antiga') === '1') { try { sessionStorage.setItem(FROM_OLD, '1'); } catch { /* sem armazenamento */ } }
      t = window.setTimeout(() => {
        q.delete('instalar'); q.delete('antiga');
        history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
        autoRef.current();
      }, 400);
    }
    // Instalou pelo menu do navegador: a janela confirma na mesma.
    const inst = () => setDone('agora');
    window.addEventListener('appinstalled', inst);
    return () => { openInstall = null; window.clearTimeout(t); window.removeEventListener('appinstalled', inst); };
  }, []);

  // Fecha ao tocar fora (onde o navegador não suporta closedby="any").
  useEffect(() => {
    const d = dialogRef.current;
    if (!d || 'closedBy' in HTMLDialogElement.prototype) return;
    const out = (e: PointerEvent) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    let down = false;
    const pd = (e: PointerEvent) => { down = out(e); };
    const pu = (e: PointerEvent) => { if (down && out(e)) d.close(); };
    d.addEventListener('pointerdown', pd); d.addEventListener('pointerup', pu);
    return () => { d.removeEventListener('pointerdown', pd); d.removeEventListener('pointerup', pu); };
  }, [dialogRef]);

  const show = () => { const d = dialogRef.current; if (d && !d.open) d.showModal(); };
  const install = async () => { if (await promptInstall()) { setDone('agora'); show(); } };
  /** O TOQUE em «Instalar»: abre logo a janela do navegador; onde não existe, aponta o botão certo. */
  const start = async () => {
    if (done) { show(); return; }
    if (guide) { setSpot(guide); return; } // Apple primeiro, como na janela
    if (deferred) { await install(); return; }
    if (waiting === 'toque') { show(); await continuar(); return; }
    if (waiting) { show(); return; }
    // Android noutro navegador: segue logo para o Chrome, que instala. A janela fica por trás, para quem não tem Chrome. (Dentro de
    // outras apps só no Instagram e no Facebook, que sabem abrir o Chrome: nas restantes dava uma página de erro.)
    if (env?.os === 'android' && !oneTapBrowser() && (env.browser === 'firefox' || /Instagram|Facebook/.test(env.inApp ?? ''))) { show(); window.location.href = chromeIntent(link); return; }
    if (!oneTapBrowser()) { show(); return; }
    await esperar(true);
  };
  /**
   * O navegador ainda está a preparar a instalação (lê o manifesto e os ícones; num telefone lento são vários segundos).
   * Espera-se por ele em vez de mostrar passos: nos primeiros segundos instala logo com o toque que já foi dado; depois
   * disso o navegador exige outro toque e aparece o botão «Instalar».
   * Os Chrome antigos (até 2020; provado no 69 e no 74) só autorizam depois de um toque dado com a página aberta há 10 s, e
   * não contam os anteriores: passado esse tempo aparece «Continuar», e é esse toque que abre a janela dele. Só se o navegador
   * nunca autorizar é que há passos.
   */
  const esperar = async (comToque: boolean) => {
    setWaiting('espera'); show();
    if (comToque && await promptReady(4500)) { await abrirJanela(); return; }
    if (!await promptReady(Math.max(comToque ? 0 : 4500, 10_500 - performance.now())) && !await alreadyInstalled()) { setWaiting('toque'); await promptReady(30_000); }
    setWaiting(false);
    if (!deferred && await alreadyInstalled()) setDone('antes');
  };
  /** Fecha a nossa janela e abre a do navegador; se ele já não aceitar este toque, fica o botão «Instalar» à espera de outro. */
  const abrirJanela = async () => {
    dialogRef.current?.close(); setWaiting(false);
    if (await promptInstall()) { setDone('agora'); show(); } else if (deferred) show();
  };
  const continuar = async () => { setWaiting('espera'); if (await promptReady(4500)) await abrirJanela(); else setWaiting(false); };
  startRef.current = () => { void start(); };
  // Sem toque na página o navegador não deixa abrir a janela dele: mostra-se o botão «Instalar».
  autoRef.current = () => { if (guide) void start(); else if (oneTapBrowser()) void esperar(false); else show(); };
  // Cada passo dentro de <span>: o texto corre seguido (antes partia em colunas: «Toque em | Partilh-ar | …»).
  const steps = (items: React.ReactNode[]) => <ol className="kap-steps">{items.map((s, i) => <li key={i}><span>{s}</span></li>)}</ol>;
  const one = <button type="button" className="kap-btn" onClick={() => void install()}><span>Instalar {a.name}</span><small>1 toque · sem ficheiros</small></button>;
  const env = typeof navigator === 'undefined' ? null : detectEnv();
  const link = typeof location === 'undefined' ? a.url : `${location.origin}${location.pathname}?instalar=1${location.hash}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); } catch { window.prompt('Copie a ligação:', link); }
    setCopied(true); window.setTimeout(() => setCopied(false), 2500);
  };
  const [spot, setSpot] = useState<{ at: Spot; steps: React.ReactNode[] } | null>(null);
  /** Onde o navegador não instala com um toque mas tem o botão: passos com a seta a apontá-lo. */
  const guide = env ? guideFor(env) : null;
  const point = () => { dialogRef.current?.close(); setSpot(guide); };
  // Até 23/12/2026 adivinhava-se que o ícone já existia (bastava sair da página com os passos à vista) e a
  // pessoa ficava presa num aviso, sem ícone nenhum. O iPhone não diz ao site o que está instalado: nunca adivinhar.
  useEffect(() => { try { localStorage.removeItem(`lps.icone.${app}`); } catch { /* sem armazenamento */ } }, [app]);
  const pointBtn = <button type="button" className="kap-btn" onClick={point}><span>Mostrar onde tocar</span><small>a seta aponta o botão</small></button>;
  const copyBtn = <button type="button" className="kap-btn ghost" onClick={() => void copy()}><span>{copied ? 'Ligação copiada ✓' : 'Copiar ligação'}</span><small>para colar noutro navegador</small></button>;
  const acts = (...b: React.ReactNode[]) => <div className="kap-mig-acts">{b}</div>;
  const other = (names: string) => <p className="kap-lead">Este navegador não instala apps. Abra esta página no <b>{names}</b> e siga os passos que lá aparecem.</p>;

  let body: React.ReactNode;
  if (done) body = <>
    <p className="kap-ok">{done === 'agora' ? 'Instalada.' : `O ${a.name} já está instalado neste aparelho.`} Abra-a pelo ícone do {a.name}, no ecrã principal (ou no menu Iniciar / Dock).</p>
    {fromOldApp() ? <p className="kap-lead">Pode apagar a app antiga: {detectOs() === 'android' ? 'mantenha o dedo no ícone antigo ▸ Desinstalar' : `Definições ▸ Aplicações ▸ ${a.name} ▸ Desinstalar`}. Os seus dados ficam na sua conta.</p> : null}
  </>;
  else if (waiting === 'espera' && !can) body = <p className="kap-lead" role="status">A preparar a instalação… São só uns segundos.</p>;
  else if (waiting && !can) body = <>
    <p className="kap-lead" role="status">Falta só mais um toque para o navegador autorizar.</p>
    <button type="button" className="kap-btn" onClick={() => void continuar()}><span>Continuar</span><small>instalar o {a.name}</small></button>
  </>;
  // iPhone/iPad primeiro: lá nenhum navegador oferece o «Instalar» com um toque.
  else if (env?.os === 'ios') {
    const safariHttps = `x-safari-${link}`;
    if (env.browser === 'inapp') body = <>
      <p className="kap-lead">Está a ver dentro do <b>{env.inApp}</b>, que não instala apps. Abra no <b>Safari</b>:</p>
      {steps([<>Toque em <b>Abrir no Safari</b> (ou copie a ligação e cole-a no Safari)</>, <>No Safari, siga os passos que aparecem</>])}
      {acts(<a key="s" className="kap-btn" href={safariHttps}><span>Abrir no Safari</span><small>recomendado</small></a>, <React.Fragment key="c">{copyBtn}</React.Fragment>)}
    </>;
    else if (env.browser !== 'safari' && env.ios > 0 && env.ios < 16.04) body = <>
      <p className="kap-lead">Nesta versão do iPhone só o <b>Safari</b> adiciona apps ao ecrã principal.</p>
      {acts(<a key="s" className="kap-btn" href={safariHttps}><span>Abrir no Safari</span></a>, <React.Fragment key="c">{copyBtn}</React.Fragment>)}
    </>;
    else body = <>
      {steps(guide?.steps ?? [])}
      {acts(<React.Fragment key="p">{pointBtn}</React.Fragment>, env.browser === 'safari' ? null : <a key="s" className="kap-btn ghost" href={safariHttps}><span>Abrir no Safari</span><small>também funciona</small></a>)}
    </>;
  } else if (can) body = one;
  else if (env?.os === 'mac') {
    if (guide) body = <>{steps(guide.steps)}{acts(<React.Fragment key="p">{pointBtn}</React.Fragment>)}</>;
    else if (env.browser === 'safari') body = <>{other('Chrome ou no Edge')}<p className="kap-lead">(O Safari só instala apps a partir do macOS 14 Sonoma.)</p>{acts(<React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;
    else if (env.browser === 'chrome') body = steps([<>Clique no ícone <b>Instalar</b> na barra do endereço, à direita</>, <>Ou menu <DotsV /> ▸ <b>Transmitir, guardar e partilhar</b> ▸ <b>Instalar página como app</b></>]);
    else if (env.browser === 'edge') body = steps([<>Menu <MoreGlyph /> ▸ <b>Apps</b> ▸ <b>Instalar este site como app</b></>, <>Clique em <b>Instalar</b></>]);
    else body = <>{other('Safari, Chrome ou Edge')}{acts(<React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;
  } else if (env?.os === 'android') {
    const noChrome = chromeIntent(link);
    if (env.browser === 'inapp') body = <>
      <p className="kap-lead">Está a ver dentro do <b>{env.inApp}</b>, que não instala apps. Abra no <b>Chrome</b>:</p>
      {acts(<a key="c" className="kap-btn" href={noChrome}><span>Abrir no Chrome</span><small>recomendado</small></a>, <React.Fragment key="l">{copyBtn}</React.Fragment>)}
    </>;
    else if (env.browser === 'samsung') body = steps([<>Menu <b>≡</b> (em baixo) ▸ <b>Adicionar página a</b></>, <>Escolha <b>Ecrã inicial</b> e toque em <b>Adicionar</b></>]);
    else if (env.browser === 'firefox') body = <>
      {acts(<a key="c" className="kap-btn" href={noChrome}><span>Instalar pelo Chrome</span><small>1 toque</small></a>)}
      <p className="kap-lead">Ou aqui no Firefox:</p>
      {steps([<>Menu <DotsV /> ▸ <b>Instalar</b> (ou «Adicionar ao ecrã principal»)</>, <>Toque em <b>Adicionar</b></>])}
    </>;
    else if (env.browser === 'edge') body = steps([<>Menu <MoreGlyph /> (em baixo) ▸ <b>Adicionar ao telemóvel</b></>, <>Toque em <b>Instalar</b></>]);
    else if (env.browser === 'opera') body = steps([<>Menu <DotsV /> ▸ <b>Ecrã inicial</b></>, <>Toque em <b>Adicionar</b></>]);
    else body = steps([<>Menu <DotsV /> ▸ <b>Instalar app</b> (ou «Adicionar ao ecrã principal»)</>, <>Toque em <b>Instalar</b></>]);
  } else if (env?.browser === 'chrome') body = steps([<>Clique no ícone <b>Instalar</b> na barra do endereço, à direita</>, <>Ou menu <DotsV /> ▸ <b>Transmitir, guardar e partilhar</b> ▸ <b>Instalar página como app</b></>]);
  else if (env?.browser === 'edge') body = steps([<>Menu <MoreGlyph /> ▸ <b>Apps</b> ▸ <b>Instalar este site como app</b></>, <>Clique em <b>Instalar</b></>]);
  // Windows com Firefox ou outro: o Edge vem com o Windows e instala com um clique.
  else body = <>{other('Edge ou no Chrome')}{acts(/windows/i.test(navigator.userAgent) ? <a key="e" className="kap-btn" href={`microsoft-edge:${link}`}><span>Abrir no Edge</span><small>e instalar com 1 clique</small></a> : null, <React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;

  return (
    <>
    <dialog ref={dialogRef} className="kap" aria-labelledby="kap-title" {...({ closedby: 'any' } as Record<string, string>)}>
      <div className="kap-head">
        <img src={a.icon} alt="" width={56} height={56} />
        <div><h1 id="kap-title">{a.name}</h1><p>Android · iPhone · Windows · Mac</p></div>
        <form method="dialog"><button className="kap-x" aria-label="Fechar">×</button></form>
      </div>
      <div className="kap-body">
        <p className="kap-lead">Instala-se direto do navegador: sem ficheiros, sem «app desconhecida» e sempre na versão mais nova.</p>
        {body}
        {!done && !can ? <VideoAula env={env} app={app} nome={a.name} /> : null}
      </div>
    </dialog>
    {spot ? (
      <div className={`kap-point at-${spot.at}`} role="dialog" aria-label={`Instalar o ${a.name}`} onClick={(e) => { if (e.target === e.currentTarget) setSpot(null); }}>
        <div className="kap-point-card">
          <b className="kap-point-t">Instalar o {a.name}</b>
          <p className="kap-point-l">{env?.os === 'ios' ? `No ${env.ipad ? 'iPad' : 'iPhone'} é a Apple que instala. O ícone só aparece depois destes 3 passos, nos botões do navegador:` : 'No Mac é a Apple que instala. O ícone só aparece depois destes 3 passos, nos botões do navegador:'}</p>
          {steps(spot.steps)}
          <div className="kap-point-a"><VideoAula env={env} app={app} nome={a.name} /><button type="button" className="kap-point-x" onClick={() => setSpot(null)}>Fechar</button></div>
        </div>
        <svg className="kap-point-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20l-7-7h4.5V4h5v9H19z" /></svg>
      </div>
    ) : null}
    </>
  );
}

/**
 * APP ANTIGA DO KWANZA OU DA LOJA (APK Android ou programa Windows): deixa de abrir e passa OBRIGATORIAMENTE para a app nova,
 * instalada pelo navegador. O botão abre o site no navegador do sistema, já na instalação.
 * As apps Android antigas trazem o site dentro delas e não recebem este ecrã: nelas é o servidor que
 * manda para o mesmo sítio, pelo aviso de atualização que todas têm (API: downloads/web-apps.ts).
 */
export function OldAppGate({ app, store }: { app: WebApp; store?: string | null }) {
  const a = APPS[app];
  const os = detectOs();
  // Loja: abre na mesma loja (o navegador memoriza-a e a app instalada abre nela).
  const target = `${a.url}${app === 'loja' && store ? encodeURIComponent(store) : ''}?instalar=1&antiga=1`;
  const open = () => {
    // Programa Windows: abre no navegador do sistema. Android: sair do domínio da app abre o Chrome.
    if (KWANZA_APP) window.open(target, '_blank', 'noopener'); else window.location.href = target;
  };
  return (
    <main className="kap-gate">
      <section className="kap kap-mig" aria-labelledby="kap-mig-t">
        <div className="kap-head">
          <img src={a.icon} alt="" width={56} height={56} />
          <div><h1 id="kap-mig-t">Instale o novo {a.name}</h1><p>mais leve, sem ficheiros e em ecrã inteiro</p></div>
        </div>
        <div className="kap-body">
          <p className="kap-lead">Esta app antiga deixou de funcionar. A nova instala-se pelo navegador com um toque, sem avisos de «app desconhecida», e atualiza-se sozinha. A sua conta e os seus dados mantêm-se.</p>
          <ol className="kap-steps">
            <li><span>Toque em <b>Instalar agora</b> e, no navegador, em <b>Instalar</b>.</span></li>
            <li><span>Abra a app nova e entre com a sua conta.</span></li>
            <li><span>Apague esta app antiga ({os === 'android' ? 'mantenha o dedo no ícone ▸ Desinstalar' : `Definições ▸ Aplicações ▸ ${a.name} ▸ Desinstalar`}).</span></li>
          </ol>
          <div className="kap-mig-acts">
            <button type="button" className="kap-btn" autoFocus onClick={open}><span>Instalar agora</span><small>abre o navegador</small></button>
          </div>
        </div>
      </section>
    </main>
  );
}

/** Ícone de transferência (seta para o tabuleiro). */
export const DownloadIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l3.3 3.3V4a1 1 0 0 1 1-1M5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2" /></svg>;
