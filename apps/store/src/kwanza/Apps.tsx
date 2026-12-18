import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { API_URL, KWANZA_APP } from '../config';
import { isNativeApp } from '../native';
import './apps.css';

/**
 * Baixar o LPS Kwanza: Windows e Android com instalador próprio (links publicados pelo Admin
 * em Aplicações); iPhone/iPad e Mac como app instalada a partir do navegador (ícone no ecrã
 * principal/Dock, abre em janela própria). Escolhe sozinho o sistema de quem visita.
 */
type Os = 'windows' | 'android' | 'ios' | 'mac';
interface Release { version: string; downloadUrl: string | null; fileSize: number | null }

/** Já a correr dentro da app instalada: não mostra os botões de baixar. */
export const inKwanzaApp = isNativeApp || !!KWANZA_APP
  || (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches);

function detectOs(): Os {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/macintosh|mac os x/i.test(ua)) return 'mac';
  return 'windows';
}

const mb = (n: number | null) => (n ? `${Math.round(n / 1048576)} MB` : '');

/* Logótipos simples (traço próprio, sem marcas de terceiros em imagem). */
const LOGO: Record<Os, React.ReactNode> = {
  windows: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.5 10.5 4.4v7.1H3zM11.5 4.3 21 3v8.5h-9.5zM3 12.5h7.5v7.1L3 18.5zM11.5 12.5H21V21l-9.5-1.3z" /></svg>,
  android: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9.5h10v7.2a1.3 1.3 0 0 1-1.3 1.3H15v2.5a1.2 1.2 0 0 1-2.4 0V18h-1.2v2.5a1.2 1.2 0 0 1-2.4 0V18h-.7A1.3 1.3 0 0 1 7 16.7zM4.8 9.5a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-2.4 0v-4.6a1.2 1.2 0 0 1 1.2-1.2m14.4 0a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-2.4 0v-4.6a1.2 1.2 0 0 1 1.2-1.2M7 8.6a5 5 0 0 1 2.6-4.1l-.9-1.6a.3.3 0 0 1 .5-.3l1 1.6a5.4 5.4 0 0 1 3.6 0l1-1.6a.3.3 0 0 1 .5.3l-.9 1.6A5 5 0 0 1 17 8.6zm2.8-2.3a.6.6 0 1 0 0 1.2.6.6 0 0 0 0-1.2m4.4 0a.6.6 0 1 0 0 1.2.6.6 0 0 0 0-1.2" /></svg>,
  ios: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2.5h8A2.5 2.5 0 0 1 18.5 5v14a2.5 2.5 0 0 1-2.5 2.5H8A2.5 2.5 0 0 1 5.5 19V5A2.5 2.5 0 0 1 8 2.5m0 2a.5.5 0 0 0-.5.5v14c0 .3.2.5.5.5h8c.3 0 .5-.2.5-.5V5a.5.5 0 0 0-.5-.5h-1.3l-.4.8h-4.6l-.4-.8zm2.5 13h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5" /></svg>,
  mac: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5V16H3.5V6.5A1.5 1.5 0 0 1 5 5m.5 2v7h13V7zM1.5 17h21l-.6 1.4a1.6 1.6 0 0 1-1.5 1.1H3.6a1.6 1.6 0 0 1-1.5-1.1z" /></svg>,
};
const NAME: Record<Os, string> = { windows: 'Windows', android: 'Android', ios: 'iPhone e iPad', mac: 'Mac' };

/** Evento do Chrome/Edge para instalar a app web com um toque (quando disponível). */
interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallEvent | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallEvent; });
}

/** Liga o manifesto da app web do LPS Kwanza (ícone, nome e janela própria ao instalar). */
export function useKwanzaManifest(): void {
  useEffect(() => {
    if (document.querySelector('link[rel="manifest"]')) return;
    const add = (rel: string, href: string, extra: Record<string, string> = {}) => {
      const l = document.createElement('link'); l.rel = rel; l.href = href;
      for (const [k, v] of Object.entries(extra)) l.setAttribute(k, v);
      document.head.appendChild(l); return l;
    };
    const meta = (name: string, content: string) => {
      const m = document.createElement('meta'); m.name = name; m.content = content; document.head.appendChild(m); return m;
    };
    const els = [
      add('manifest', '/kwanza.webmanifest'),
      add('apple-touch-icon', '/kwanza-icon-192.png', { sizes: '192x192' }),
      meta('apple-mobile-web-app-capable', 'yes'),
      meta('apple-mobile-web-app-title', 'LPS Kwanza'),
      meta('theme-color', '#1a24c4'),
    ];
    // O service worker (o mesmo das notificações) torna a app instalável no Chrome/Edge.
    void navigator.serviceWorker?.register('/push-sw.js', { scope: '/' }).catch(() => undefined);
    return () => { for (const e of els) e.remove(); };
  }, []);
}

/** Ícone de transferência (seta para o tabuleiro). */
export const DownloadIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l3.3 3.3V4a1 1 0 0 1 1-1M5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2" /></svg>;

/** Uma só janela na página: os botões só a abrem (no separador pedido ou no do sistema detetado). */
let openApps: ((os?: Os) => void) | null = null;

export function AppsButton({ className, children, label, os }: { className?: string; children: React.ReactNode; label?: string; os?: Os }) {
  if (inKwanzaApp) return null;
  return <button type="button" className={className} aria-label={label} title={label} onClick={() => openApps?.(os)}>{children}</button>;
}

/** Monta a janela uma vez (fora da barra/rodapé: não herda os estilos dos botões de navegação). */
export function AppsHost() {
  const ref = useRef<HTMLDialogElement>(null);
  const [want, setWant] = useState<{ os?: Os; n: number }>({ n: 0 });
  useEffect(() => {
    openApps = (os) => { setWant((w) => ({ os, n: w.n + 1 })); ref.current?.showModal(); };
    return () => { openApps = null; };
  }, []);
  if (inKwanzaApp) return null;
  return createPortal(<AppsDialog dialogRef={ref} want={want} />, document.body);
}

function AppsDialog({ dialogRef, want }: { dialogRef: React.RefObject<HTMLDialogElement>; want: { os?: Os; n: number } }) {
  const [os, setOs] = useState<Os>(() => (typeof navigator === 'undefined' ? 'windows' : detectOs()));
  useEffect(() => { if (want.os) setOs(want.os); }, [want]);
  const [rel, setRel] = useState<Partial<Record<'windows' | 'android', Release | null>>>({});
  const [canPrompt, setCanPrompt] = useState(!!deferred);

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

  // Versões publicadas pelo Admin (Aplicações) — carregadas só quando a janela abre.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    const load = () => {
      setCanPrompt(!!deferred);
      if (rel.windows !== undefined) return;
      fetch(`${API_URL}/downloads/public`).then((r) => (r.ok ? r.json() : null)).then((j: Record<string, Release | null> | null) => {
        setRel({ windows: j?.['windows-kwanza'] ?? null, android: j?.['android-kwanza'] ?? null });
      }).catch(() => setRel({ windows: null, android: null }));
    };
    const obs = new MutationObserver(() => { if (d.open) load(); });
    obs.observe(d, { attributes: true, attributeFilter: ['open'] });
    return () => obs.disconnect();
  }, [dialogRef, rel.windows]);

  const install = async () => {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice.catch(() => null);
    deferred = null; setCanPrompt(false);
  };

  const dl = (r: Release | null | undefined, label: string) => (
    r?.downloadUrl
      ? <a className="kap-btn" href={r.downloadUrl} rel="noopener"><span>{label}</span><small>v{r.version}{r.fileSize ? ` · ${mb(r.fileSize)}` : ''}</small></a>
      : <span className="kap-btn off" aria-disabled="true"><span>{label}</span><small>{r === undefined ? 'A carregar…' : 'Brevemente'}</small></span>
  );
  const web = (label: string) => (canPrompt
    ? <button type="button" className="kap-btn ghost" onClick={() => void install()}><span>{label}</span><small>App web · 1 toque</small></button>
    : null);
  const steps = (items: string[]) => <ol className="kap-steps">{items.map((s) => <li key={s}>{s}</li>)}</ol>;

  const body: Record<Os, React.ReactNode> = {
    windows: <>
      <div className="kap-row"><div><b>Windows 10 e 11</b><small>64 bits</small></div>{dl(rel.windows, 'Baixar para Windows')}</div>
      <div className="kap-row"><div><b>Windows 7, 8 e 8.1</b><small>Chrome ou Edge</small></div>{web('Instalar') ?? steps(['Abrir no Chrome ou Edge', '⋮ ▸ Instalar LPS Kwanza'])}</div>
    </>,
    android: <>
      <div className="kap-row"><div><b>Android 5.1 ou mais recente</b><small>até à versão mais nova</small></div>{dl(rel.android, 'Baixar APK')}</div>
      <div className="kap-row"><div><b>Android 4.4 e 5.0</b><small>Chrome</small></div>{web('Instalar') ?? steps(['Abrir no Chrome', '⋮ ▸ Adicionar ao ecrã principal'])}</div>
    </>,
    ios: <>
      <div className="kap-row"><div><b>iOS 10 ou mais recente</b><small>iPhone 5 até ao mais novo · iPad</small></div>{steps(['Abrir no Safari', 'Partilhar ▸ Adicionar ao ecrã principal'])}</div>
    </>,
    mac: <>
      <div className="kap-row"><div><b>macOS 14 Sonoma ou mais recente</b><small>Safari</small></div>{steps(['Abrir no Safari', 'Ficheiro ▸ Adicionar ao Dock'])}</div>
      <div className="kap-row"><div><b>Qualquer Mac com Chrome ou Edge</b><small>MacBook, iMac, Mac mini</small></div>{web('Instalar') ?? steps(['Abrir no Chrome ou Edge', '⋮ ▸ Instalar LPS Kwanza'])}</div>
    </>,
  };

  return (
    <dialog ref={dialogRef} className="kap" aria-labelledby="kap-title" {...({ closedby: 'any' } as Record<string, string>)}>
      <div className="kap-head">
        <img src="/kwanza-icon-192.png" alt="" width={56} height={56} />
        <div><h1 id="kap-title">LPS Kwanza</h1><p>Windows · Android · iPhone · Mac</p></div>
        <form method="dialog"><button className="kap-x" aria-label="Fechar">×</button></form>
      </div>
      <div className="kap-tabs" role="tablist" aria-label="Sistema" onKeyDown={(e) => {
        // Setas esquerda/direita mudam de separador (padrão dos separadores acessíveis).
        const keys = Object.keys(NAME) as Os[];
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const next = keys[(keys.indexOf(os) + d + keys.length) % keys.length];
        setOs(next);
        (e.currentTarget.querySelector(`#kap-tab-${next}`) as HTMLElement | null)?.focus();
      }}>
        {(Object.keys(NAME) as Os[]).map((k) => (
          <button key={k} id={`kap-tab-${k}`} type="button" role="tab" aria-selected={os === k} aria-controls="kap-panel" tabIndex={os === k ? 0 : -1} className={os === k ? 'on' : ''} onClick={() => setOs(k)}>
            {LOGO[k]}<span>{NAME[k]}</span>
          </button>
        ))}
      </div>
      <div className="kap-body" id="kap-panel" role="tabpanel" aria-labelledby={`kap-tab-${os}`}>{body[os]}</div>
    </dialog>
  );
}
