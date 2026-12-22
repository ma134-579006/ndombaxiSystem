import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KWANZA_APP } from '../config';
import { isNativeApp } from '../native';
import '../kwanza/apps.css';

/**
 * Instalar o LPS Kwanza e a Loja online como a Afro instala as suas apps: direto do navegador
 * (app web), sem ficheiros APK/EXE. Nada de «app de origem desconhecida» nem de permissões para
 * instalar apps: o próprio navegador instala, mete o ícone no ecrã principal / menu Iniciar / Dock,
 * e a app abre em janela própria. Atualiza-se sozinha (é sempre a versão do site).
 *  • Android, Windows, Mac e Linux com Chrome ou Edge: «Instalar» com um toque.
 *  • iPhone e iPad: nenhum navegador deixa um site instalar-se com um botão (regra da Apple). Damos os
 *    passos certos para CADA navegador e versão (Safari 26 tem o Partilhar dentro de «···»; Chrome,
 *    Edge e Firefox do iOS 16.4+ também adicionam ao ecrã principal) e o botão «Mostrar onde tocar».
 *  • Mac: Safari 17+ «Adicionar ao Dock»; Chrome/Edge «Instalar»; Firefox e Safari antigo → outro navegador.
 *  • Navegador dentro de outra app (Instagram, Facebook, TikTok…): «Abrir no Safari/Chrome» ou copiar a ligação.
 */
export type WebApp = 'kwanza' | 'loja';
type Os = 'android' | 'ios' | 'windows' | 'mac';

const APPS: Record<WebApp, { name: string; manifest: string; icon: string; theme: string; url: string }> = {
  kwanza: { name: 'LPS Kwanza', manifest: '/kwanza.webmanifest', icon: '/kwanza-icon-192.png', theme: '#1a24c4', url: 'https://loja.lpsvendas.com.de/kwanza' },
  loja: { name: 'LPS Loja', manifest: '/loja.webmanifest', icon: '/loja-icon-192.png', theme: '#0f62fe', url: 'https://loja.lpsvendas.com.de/' },
};

/** Já está a correr como app instalada (web)? Então não se mostra nada de instalar. */
export const isInstalledWebApp = () =>
  typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches
    || window.matchMedia?.('(display-mode: window-controls-overlay)').matches
    || (navigator as unknown as { standalone?: boolean }).standalone === true);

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
interface Env { os: Os; ipad: boolean; browser: Browser; inApp: string | null; ios: number; safari: number }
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
const DotsV = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>;

/** Onde fica o botão a tocar (para a seta do «Mostrar onde tocar»). */
type Spot = 'bottom' | 'bottom-right' | 'top-right' | 'top-left';

/** Evento do Chrome/Edge para instalar com um toque (guardado cedo: só dispara uma vez por página). */
interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallEvent | null = null;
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
/** Abre a janela de instalação do navegador. Devolve true se o utilizador aceitou. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null; subs.forEach((f) => f());
  await e.prompt();
  const c = await e.userChoice.catch(() => ({ outcome: 'dismissed' }));
  return c.outcome === 'accepted';
}

/** Liga o manifesto da app (nome, ícones, janela própria). Sem ele o navegador não oferece «Instalar». */
export function useWebAppManifest(app: WebApp): void {
  useEffect(() => {
    if (isOldNativeApp()) return;
    const a = APPS[app];
    const old = document.querySelector('link[rel="manifest"]');
    if (old?.getAttribute('href') === a.manifest) return;
    old?.remove();
    const els: Element[] = [];
    const link = (rel: string, href: string, extra: Record<string, string> = {}) => {
      const l = document.createElement('link'); l.rel = rel; l.href = href;
      for (const [k, v] of Object.entries(extra)) l.setAttribute(k, v);
      document.head.appendChild(l); els.push(l);
    };
    const meta = (name: string, content: string) => { const m = document.createElement('meta'); m.name = name; m.content = content; document.head.appendChild(m); els.push(m); };
    link('manifest', a.manifest);
    link('apple-touch-icon', a.icon, { sizes: '192x192' });
    meta('apple-mobile-web-app-capable', 'yes');
    meta('mobile-web-app-capable', 'yes');
    meta('apple-mobile-web-app-title', a.name);
    // O service worker (o mesmo das notificações) torna a app instalável no Chrome/Edge.
    void navigator.serviceWorker?.register('/push-sw.js', { scope: '/' }).catch(() => undefined);
    return () => { for (const e of els) e.remove(); };
  }, [app]);
}

/** Uma só janela por página; os botões só a abrem. */
let openInstall: (() => void) | null = null;
export const showInstall = () => openInstall?.();

/** Botão «Instalar app» (some quando já está instalada ou na app antiga, que tem o aviso de migração). */
export function InstallButton({ className, children, label }: { className?: string; children: React.ReactNode; label?: string }) {
  if (isInstalledWebApp() || isOldNativeApp()) return null;
  return <button type="button" className={className} aria-label={label} title={label} onClick={() => openInstall?.()}>{children}</button>;
}

/** Monta a janela de instalação (e abre-a sozinha quando a página vem com ?instalar=1). */
export function InstallHost({ app }: { app: WebApp }) {
  const ref = useRef<HTMLDialogElement>(null);
  useWebAppManifest(app);
  useEffect(() => {
    openInstall = () => ref.current?.showModal();
    // Ligação «Instalar» da página de transferências ou da app antiga: abre logo os passos.
    const q = new URLSearchParams(location.search);
    if (q.get('instalar') === '1' && !isInstalledWebApp()) {
      q.delete('instalar');
      history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
      window.setTimeout(() => ref.current?.showModal(), 400);
    }
    return () => { openInstall = null; };
  }, []);
  if (isInstalledWebApp() || isOldNativeApp()) return null;
  return createPortal(<InstallDialog dialogRef={ref} app={app} />, document.body);
}

function InstallDialog({ dialogRef, app }: { dialogRef: React.RefObject<HTMLDialogElement>; app: WebApp }) {
  const a = APPS[app];
  const os = typeof navigator === 'undefined' ? 'windows' : detectOs();
  const can = useCanPrompt();
  const [done, setDone] = useState(false);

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

  const install = async () => { if (await promptInstall()) setDone(true); };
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
  const [spot, setSpot] = useState<{ at: Spot; text: React.ReactNode } | null>(null);
  const point = (at: Spot, text: React.ReactNode) => { dialogRef.current?.close(); setSpot({ at, text }); };
  const copyBtn = <button type="button" className="kap-btn ghost" onClick={() => void copy()}><span>{copied ? 'Ligação copiada ✓' : 'Copiar ligação'}</span><small>para colar noutro navegador</small></button>;
  const acts = (...b: React.ReactNode[]) => <div className="kap-mig-acts">{b}</div>;
  const other = (names: string) => <p className="kap-lead">Este navegador não instala apps. Abra esta página no <b>{names}</b> e siga os passos que lá aparecem.</p>;

  let body: React.ReactNode;
  if (done) body = <p className="kap-ok">Instalada. Encontra o {a.name} no ecrã principal (ou no menu Iniciar / Dock).</p>;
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
    else if (env.browser === 'safari') {
      const ios26 = env.ios >= 26;
      const at: Spot = env.ipad ? 'top-right' : ios26 ? 'bottom-right' : 'bottom';
      const first = env.ipad
        ? <>Toque em <b>Partilhar</b> <ShareGlyph /> em cima, à direita{ios26 ? <> (ou em <MoreGlyph /> ▸ <b>Partilhar</b>)</> : null}</>
        : ios26 ? <>Toque em <MoreGlyph /> (<b>Mais</b>), em baixo à direita, e depois em <b>Partilhar</b> <ShareGlyph /></>
          : <>Toque em <b>Partilhar</b> <ShareGlyph />, na barra de baixo</>;
      body = <>
        {steps([first, <>Deslize e toque em <b>Adicionar ao ecrã principal</b></>, ios26 ? <>Deixe <b>Abrir como app web</b> ligado e toque em <b>Adicionar</b></> : <>Toque em <b>Adicionar</b>, em cima à direita</>])}
        {acts(<button key="p" type="button" className="kap-btn" onClick={() => point(at, first)}><span>Mostrar onde tocar</span><small>a seta aponta o botão</small></button>)}
      </>;
    } else if (env.browser === 'chrome') {
      const first = <>Toque em <b>Partilhar</b> <ShareGlyph /> na barra do endereço, à direita (ou <MoreGlyph /> ▸ <b>Partilhar</b>)</>;
      body = <>
        {steps([first, <>Toque em <b>Adicionar ao ecrã principal</b></>, <>Toque em <b>Adicionar</b></>])}
        {acts(<button key="p" type="button" className="kap-btn" onClick={() => point('top-right', first)}><span>Mostrar onde tocar</span><small>a seta aponta o botão</small></button>, <a key="s" className="kap-btn ghost" href={safariHttps}><span>Abrir no Safari</span><small>também funciona</small></a>)}
      </>;
    } else {
      const menu = env.browser === 'firefox' ? <>o menu <b>≡</b></> : <>o menu <MoreGlyph /></>;
      const first = <>Abra {menu} e toque em <b>Partilhar</b> <ShareGlyph /></>;
      body = <>
        {steps([first, <>Toque em <b>Adicionar ao ecrã principal</b></>, <>Toque em <b>Adicionar</b></>])}
        {acts(<button key="p" type="button" className="kap-btn" onClick={() => point('bottom-right', first)}><span>Mostrar onde tocar</span><small>a seta aponta o menu</small></button>, <a key="s" className="kap-btn ghost" href={safariHttps}><span>Abrir no Safari</span><small>também funciona</small></a>)}
      </>;
    }
  } else if (can) body = one;
  else if (env?.os === 'mac') {
    if (env.browser === 'safari' && env.safari >= 17) body = steps([<>Menu <b>Ficheiro</b> ▸ <b>Adicionar ao Dock…</b> (ou <b>Partilhar</b> <ShareGlyph /> ▸ <b>Adicionar ao Dock</b>)</>, <>Clique em <b>Adicionar</b>: a app fica no Dock e no Launchpad</>]);
    else if (env.browser === 'safari') body = <>{other('Chrome ou no Edge')}<p className="kap-lead">(O Safari só instala apps a partir do macOS 14 Sonoma.)</p>{acts(<React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;
    else if (env.browser === 'chrome') body = steps([<>Clique no ícone <b>Instalar</b> na barra do endereço, à direita</>, <>Ou menu <DotsV /> ▸ <b>Transmitir, guardar e partilhar</b> ▸ <b>Instalar página como app</b></>]);
    else if (env.browser === 'edge') body = steps([<>Menu <MoreGlyph /> ▸ <b>Apps</b> ▸ <b>Instalar este site como app</b></>, <>Clique em <b>Instalar</b></>]);
    else body = <>{other('Safari, Chrome ou Edge')}{acts(<React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;
  } else if (env?.os === 'android') {
    const chromeIntent = `intent://${link.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
    if (env.browser === 'inapp') body = <>
      <p className="kap-lead">Está a ver dentro do <b>{env.inApp}</b>, que não instala apps. Abra no <b>Chrome</b>:</p>
      {acts(<a key="c" className="kap-btn" href={chromeIntent}><span>Abrir no Chrome</span><small>recomendado</small></a>, <React.Fragment key="l">{copyBtn}</React.Fragment>)}
    </>;
    else if (env.browser === 'samsung') body = steps([<>Menu <b>≡</b> (em baixo) ▸ <b>Adicionar página a</b></>, <>Escolha <b>Ecrã inicial</b> e toque em <b>Adicionar</b></>]);
    else if (env.browser === 'firefox') body = steps([<>Menu <DotsV /> ▸ <b>Instalar</b> (ou «Adicionar ao ecrã principal»)</>, <>Toque em <b>Adicionar</b></>]);
    else if (env.browser === 'edge') body = steps([<>Menu <MoreGlyph /> (em baixo) ▸ <b>Adicionar ao telemóvel</b></>, <>Toque em <b>Instalar</b></>]);
    else if (env.browser === 'opera') body = steps([<>Menu <DotsV /> ▸ <b>Ecrã inicial</b></>, <>Toque em <b>Adicionar</b></>]);
    else body = steps([<>Menu <DotsV /> ▸ <b>Instalar app</b> (ou «Adicionar ao ecrã principal»)</>, <>Toque em <b>Instalar</b></>]);
  } else if (env?.browser === 'chrome') body = steps([<>Clique no ícone <b>Instalar</b> na barra do endereço, à direita</>, <>Ou menu <DotsV /> ▸ <b>Transmitir, guardar e partilhar</b> ▸ <b>Instalar página como app</b></>]);
  else if (env?.browser === 'edge') body = steps([<>Menu <MoreGlyph /> ▸ <b>Apps</b> ▸ <b>Instalar este site como app</b></>, <>Clique em <b>Instalar</b></>]);
  else body = <>{other('Chrome ou no Edge')}{acts(<React.Fragment key="c">{copyBtn}</React.Fragment>)}</>;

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
      </div>
    </dialog>
    {spot ? (
      <div className={`kap-point at-${spot.at}`} role="status" onClick={() => setSpot(null)}>
        <div className="kap-point-card"><p>{spot.text}</p><small>Toque aqui para fechar</small></div>
        <svg className="kap-point-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20l-7-7h4.5V4h5v9H19z" /></svg>
      </div>
    ) : null}
    </>
  );
}

/**
 * APP ANTIGA (APK Android ou programa Windows): convida a passar para a app instalada pelo navegador.
 * Abre o site no navegador do sistema já com os passos de instalação; depois de instalada, a app antiga
 * pode ser desinstalada. Volta a aparecer ao fim de 3 dias se o utilizador escolher «Mais tarde».
 */
const LATER = 'lps.migrar.depois';
export function MigrateToWebApp({ app, store }: { app: WebApp; store?: string | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const a = APPS[app];
  useEffect(() => {
    if (!isOldNativeApp()) return;
    const t = Number(localStorage.getItem(LATER) || 0);
    if (Date.now() - t < 3 * 86400_000) return;
    const id = window.setTimeout(() => ref.current?.showModal(), 2500);
    return () => window.clearTimeout(id);
  }, []);
  if (!isOldNativeApp()) return null;
  const os = detectOs();
  // Loja: abre na mesma loja (o navegador memoriza-a e a app instalada abre nela).
  const target = `${a.url}${app === 'loja' && store ? encodeURIComponent(store) : ''}?instalar=1`;
  const open = () => {
    try { localStorage.setItem(LATER, String(Date.now())); } catch { /* sem armazenamento */ }
    // Programa Windows: abre no navegador do sistema. Android: sair do domínio da app abre o Chrome.
    if (KWANZA_APP) window.open(target, '_blank', 'noopener'); else window.location.href = target;
    ref.current?.close();
  };
  const later = () => { try { localStorage.setItem(LATER, String(Date.now())); } catch { /* sem armazenamento */ } ref.current?.close(); };
  return createPortal(
    <dialog ref={ref} className="kap kap-mig" aria-labelledby="kap-mig-t">
      <div className="kap-head">
        <img src={a.icon} alt="" width={56} height={56} />
        <div><h1 id="kap-mig-t">Nova forma de instalar</h1><p>{a.name} · mais leve e sem ficheiros</p></div>
      </div>
      <div className="kap-body">
        <p className="kap-lead">O {a.name} passa a instalar-se direto do navegador. Funciona em qualquer telemóvel ou computador, sem avisos de «app desconhecida», e atualiza-se sozinho.</p>
        <ol className="kap-steps">
          <li><span>Toque em <b>Instalar a nova versão</b>: abre o {os === 'windows' || os === 'mac' ? 'navegador' : 'Chrome'} com o botão <b>Instalar</b>.</span></li>
          <li><span>Entre com a sua conta na nova app (os dados ficam no servidor: nada se perde).</span></li>
          <li><span>Desinstale esta app antiga ({os === 'android' ? 'mantenha o dedo no ícone ▸ Desinstalar' : 'Definições ▸ Aplicações ▸ ' + a.name + ' ▸ Desinstalar'}).</span></li>
        </ol>
        <div className="kap-mig-acts">
          <button type="button" className="kap-btn" onClick={open}><span>Instalar a nova versão</span><small>abre o navegador</small></button>
          <button type="button" className="kap-btn ghost" onClick={later}><span>Mais tarde</span></button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

/** Ícone de transferência (seta para o tabuleiro). */
export const DownloadIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l3.3 3.3V4a1 1 0 0 1 1-1M5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2" /></svg>;
