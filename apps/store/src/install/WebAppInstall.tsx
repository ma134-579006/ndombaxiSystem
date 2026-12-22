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
 *  • iPhone e iPad (Safari): Partilhar ▸ Adicionar ao ecrã principal.
 *  • Mac com Safari (macOS 14+): Ficheiro ▸ Adicionar ao Dock.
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
  const steps = (items: React.ReactNode[]) => <ol className="kap-steps">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>;
  const one = <button type="button" className="kap-btn" onClick={() => void install()}><span>Instalar {a.name}</span><small>1 toque · sem ficheiros</small></button>;

  let body: React.ReactNode;
  if (done) body = <p className="kap-ok">Instalada. Encontra o {a.name} no ecrã principal (ou no menu Iniciar / Dock).</p>;
  else if (os === 'ios') body = isSafari()
    ? steps([<>Toque em <b>Partilhar</b> (o quadrado com a seta, em baixo)</>, <>Escolha <b>Adicionar ao ecrã principal</b></>, <>Toque em <b>Adicionar</b></>])
    : steps([<>Abra esta página no <b>Safari</b></>, <>Partilhar ▸ <b>Adicionar ao ecrã principal</b></>]);
  else if (can) body = one;
  else if (os === 'mac' && isSafari()) body = steps([<>Menu <b>Ficheiro</b> ▸ <b>Adicionar ao Dock</b></>, <>Toque em <b>Adicionar</b></>]);
  else if (os === 'android') body = steps([<>Abra esta página no <b>Chrome</b></>, <>Menu <b>⋮</b> ▸ <b>Instalar app</b> (ou «Adicionar ao ecrã principal»)</>]);
  else body = steps([<>Abra esta página no <b>Chrome</b> ou no <b>Edge</b></>, <>Menu <b>⋮</b> ▸ <b>Instalar {a.name}</b> (ou o ícone de instalar na barra do endereço)</>]);

  return (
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
          <li>Toque em <b>Instalar a nova versão</b>: abre o {os === 'windows' || os === 'mac' ? 'navegador' : 'Chrome'} com o botão <b>Instalar</b>.</li>
          <li>Entre com a sua conta na nova app (os dados ficam no servidor: nada se perde).</li>
          <li>Desinstale esta app antiga ({os === 'android' ? 'mantenha o dedo no ícone ▸ Desinstalar' : 'Definições ▸ Aplicações ▸ ' + a.name + ' ▸ Desinstalar'}).</li>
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
