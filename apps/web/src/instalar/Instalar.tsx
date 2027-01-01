import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isNativeApp } from '../config';
import { APP, AQUI } from './app';
import { lerAparelho, type Env } from './aparelho';
import { appleSplash } from './appleSplash';
import { nomesApple } from './nomesApple';
import { VideoAula } from './VideoAula';
import './instalar.css';

/**
 * INSTALAR NO iPHONE, iPAD E MAC, como no LPS Kwanza: direto do navegador. A Apple não deixa um site instalar-se com um botão,
 * por isso o toque em «Instalar» mostra os passos certos para ESTE aparelho, com a seta no botão, e «Ver videoaula» ou «Fechar».
 * No Mac com Chrome ou Edge instala com um clique. No Windows e no Android o LPS Vendas continua com o programa próprio (/baixar).
 * Estes ficheiros são IGUAIS em apps/web/src/instalar e apps/pos/src/instalar; só app.ts muda (qa/visual/instalar-apple.mjs confirma).
 */
type Spot = 'bottom' | 'bottom-menu' | 'bottom-right' | 'top-right';
interface Guia { at: Spot; steps: React.ReactNode[] }

/** Já aberta pelo ícone? Então não se mostra nada de instalar. */
const INSTALADA = (() => {
  if (typeof window === 'undefined') return false;
  return !!window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
})();
export const abertaPeloIcone = (): boolean => INSTALADA && !isNativeApp();
/** O endereço pede o ecrã de entrada (`?instalar=1` na ligação «Instalar»; `?entrar=1` sem a janela). */
export const pedeEntrada = (): boolean => typeof location !== 'undefined' && (abertaPeloIcone() || /[?&](instalar|entrar)=1(&|$)/.test(location.search));

const Partilha = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l4.2 4.2-1.4 1.4L13 6.3V15h-2V6.3L9.2 8.1 7.8 6.7zM5 10h3v2H6v8h12v-8h-2v-2h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1" /></svg>;
const Pontos = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
const Abre = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.4 8.2 12 14.8l6.6-6.6L20 9.6l-8 8-8-8z" /></svg>;
const Linhas = () => <svg className="kap-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4z" /></svg>;
const Seta = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l3.3 3.3V4a1 1 0 0 1 1-1M5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2" /></svg>;

/** Chrome e Edge no Mac: o evento que deixa instalar com um clique (só vem uma vez por página). */
interface Oferta extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let oferta: Oferta | null = null;
const ouvintes = new Set<() => void>();
const avisar = () => ouvintes.forEach((f) => f());
const soApple = () => typeof navigator !== 'undefined' && lerAparelho().os !== 'outro';
if (typeof window !== 'undefined') {
  // Só na Apple: no Windows e no Android o navegador não deve oferecer esta versão em vez do programa.
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); if (soApple()) { oferta = e as Oferta; avisar(); } });
  window.addEventListener('appinstalled', () => { oferta = null; avisar(); });
}

/** Nome, ícone e janela própria para a Apple. Sem isto o ícone ficava com o título da página e abria no Safari. */
function useManifesto(): void {
  useEffect(() => {
    if (isNativeApp() || !soApple()) return;
    const els: Element[] = []; const env = lerAparelho();
    const junta = (tag: 'link' | 'meta', at: Record<string, string>) => { const e = document.createElement(tag); for (const k of Object.keys(at)) e.setAttribute(k, at[k]); document.head.appendChild(e); els.push(e); };
    if (!document.querySelector('link[rel="manifest"]')) junta('link', { rel: 'manifest', href: '/app.webmanifest' });
    junta('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }); junta('meta', { name: 'mobile-web-app-capable', content: 'yes' });
    junta('meta', { name: 'apple-mobile-web-app-title', content: APP.nome });
    const semArranque = env.os === 'ios' && !INSTALADA ? appleSplash('/apple-icon-512.png', APP.fundo, env.ipad) : undefined;
    return () => { semArranque?.(); els.forEach((e) => e.remove()); };
  }, []);
}

/** Os passos deste aparelho e para onde aponta a seta. `null`: este navegador não instala. */
export function guiaPara(env: Env): Guia | null {
  const n = nomesApple();
  if (env.os === 'mac') return env.browser === 'safari' && env.safari >= 17 ? {
    at: 'top-right',
    steps: [<>Clique em <b>{n.partilhar}</b> <Partilha />, em cima à direita (ou menu <b>{n.ficheiro}</b>)</>, <>Escolha <b>{n.dock}</b></>, <>Clique em <b>{n.adicionar}</b>: a app fica {n.dock.includes('ao Dock') ? 'no' : 'na'} Dock</>],
  } : null;
  if (env.os !== 'ios' || env.browser === 'inapp' || (env.browser !== 'safari' && env.ios > 0 && env.ios < 16.04)) return null;
  const v = env.ios;
  // Até ao iOS 12 a folha tem os ícones em fila; do 13 em diante é uma lista; do 26 em diante vem encolhida.
  const add = v >= 27 ? <>Desça a lista (se aparecer <Abre /> <b>{n.verMais}</b>, toque nele) e toque em <b>{n.ecra}</b></>
    : v >= 26 ? <>Na fila de baixo, toque no último botão (<Pontos /> <b>{n.mais}</b> ou <Abre /> <b>{n.verMais}</b>) e depois em <b>{n.ecra}</b></>
      : v > 0 && v < 13 ? <>Na fila de baixo, deslize para o lado e toque em <b>{n.ecra}</b></> : <>Deslize e toque em <b>{n.ecra}</b></>;
  const fim = v >= 26 ? <>Deixe <b>{n.appWeb}</b> ligado e toque em <b>{n.adicionar}</b>. O ícone pode ficar na página ao lado do ecrã principal</> : <>Toque em <b>{n.adicionar}</b>, em cima à direita. O ícone pode ficar na página ao lado do ecrã principal</>;
  if (env.browser === 'safari') return {
    at: env.ipad ? 'top-right' : v >= 27 ? 'bottom-menu' : v >= 26 ? 'bottom-right' : 'bottom',
    steps: [
      env.ipad ? <>Toque em <b>{n.partilhar}</b> <Partilha /> em cima, à direita{v >= 26 ? <> (ou em {v >= 27 ? <Linhas /> : <Pontos />} ▸ <b>{n.partilhar}</b>)</> : null}</>
        : v >= 27 ? <>Em baixo, à <b>esquerda do endereço</b>, toque em <Linhas /> (<b>{n.menu}</b>) e depois em <b>{n.partilhar}</b> <Partilha />. Se já vir <Partilha /> em baixo, toque logo aí</>
          : v >= 26 ? <>Toque em <Pontos /> (<b>{n.mais}</b>), em baixo à direita, e depois em <b>{n.partilhar}</b> <Partilha /></>
            : <>Toque em <b>{n.partilhar}</b> <Partilha />, na barra de baixo</>,
      add, fim,
    ],
  };
  if (env.browser === 'chrome') return { at: 'top-right', steps: [<>Toque em <b>{n.partilhar}</b> <Partilha /> na barra do endereço, à direita (ou <Pontos /> ▸ <b>{n.partilhar}</b>)</>, add, <>Toque em <b>{n.adicionar}</b></>] };
  return { at: 'bottom-right', steps: [<>Abra {env.browser === 'firefox' ? <>o menu <b>≡</b></> : <>o menu <Pontos /></>} e toque em <b>{n.partilhar}</b> <Partilha /></>, add, <>Toque em <b>{n.adicionar}</b></>] };
}

const passos = (items: React.ReactNode[]) => <ol className="kap-steps">{items.map((s, i) => <li key={i}><span>{s}</span></li>)}</ol>;
/** Uma só janela por página; o botão só a abre. */
let abrirJanela: (() => void) | null = null;

/** «Instalar no iPhone / iPad / Mac», no ecrã de entrada. Não aparece na app já instalada nem no Windows e Android. */
export function BotaoInstalar() {
  if (typeof window === 'undefined' || isNativeApp() || INSTALADA) return null;
  const env = lerAparelho(); if (env.os === 'outro') return null;
  const txt = <><Seta /> Instalar {APP.artigo} no {env.os === 'mac' ? 'Mac' : env.ipad ? 'iPad' : 'iPhone'}</>;
  return AQUI(location.hostname) ? <button type="button" className="kap-inst" onClick={() => abrirJanela?.()}>{txt}</button> : <a className="kap-inst" href={`${APP.url}?instalar=1`}>{txt}</a>;
}

/** Monta a janela (e abre-a sozinha quando a página vem com `?instalar=1`). */
export function JanelaInstalar() {
  useManifesto();
  if (typeof window === 'undefined' || isNativeApp() || INSTALADA || !AQUI(location.hostname)) return null;
  return createPortal(<Janela />, document.body);
}

function Janela() {
  const dlg = useRef<HTMLDialogElement>(null);
  const [env] = useState<Env>(() => lerAparelho());
  const [guia] = useState(() => guiaPara(env));
  const [aponta, setAponta] = useState(false);
  const [pode, setPode] = useState(!!oferta); const [feita, setFeita] = useState(false); const [copiada, setCopiada] = useState(false);
  const mostrar = () => { const d = dlg.current; if (d && !d.open) d.showModal(); };
  useEffect(() => { const f = () => setPode(!!oferta); ouvintes.add(f); f(); return () => { ouvintes.delete(f); }; }, []);
  useEffect(() => {
    abrirJanela = () => { if (guia) setAponta(true); else mostrar(); };
    const q = new URLSearchParams(location.search); let t = 0;
    if (q.get('instalar') === '1') t = window.setTimeout(() => {
      q.delete('instalar'); const s = q.toString(); history.replaceState(history.state, '', `${location.pathname}${s ? `?${s}` : ''}${location.hash}`); abrirJanela?.();
    }, 400);
    const ja = () => setFeita(true); window.addEventListener('appinstalled', ja);
    return () => { abrirJanela = null; window.clearTimeout(t); window.removeEventListener('appinstalled', ja); };
  }, [guia]);
  // Os passos com a seta também fecham com Esc.
  useEffect(() => { if (!aponta) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setAponta(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [aponta]);

  const ligacao = `${location.origin}${location.pathname}?instalar=1`;
  const instalar = async () => { const o = oferta; if (!o) return; try { await o.prompt(); } catch { return; } if ((await o.userChoice.catch(() => ({ outcome: '' }))).outcome === 'accepted') setFeita(true); oferta = null; avisar(); };
  const copiar = async () => { try { await navigator.clipboard.writeText(ligacao); } catch { window.prompt('Copie a ligação:', ligacao); } setCopiada(true); window.setTimeout(() => setCopiada(false), 2500); };
  const btCopiar = <button type="button" className="kap-btn ghost" onClick={() => void copiar()}><span>{copiada ? 'Ligação copiada' : 'Copiar ligação'}</span><small>{env.os === 'outro' ? 'para abrir no iPhone ou no Mac' : 'para colar noutro navegador'}</small></button>;
  const btSafari = <a className="kap-btn" href={`x-safari-${ligacao}`}><span>Abrir no Safari</span></a>;

  let corpo: React.ReactNode;
  if (feita) corpo = <p className="kap-ok">Instalada. Abra o {APP.nome} pelo ícone.</p>;
  else if (pode) corpo = <button type="button" className="kap-btn" onClick={() => void instalar()}><span>Instalar {APP.nome}</span><small>1 clique</small></button>;
  else if (env.os === 'ios') corpo = <>
    <p className="kap-lead">{env.browser === 'inapp' ? <>Está a ver dentro de <b>{env.inApp}</b>, que não instala apps. Abra no <b>Safari</b> e siga os passos que lá aparecem.</> : <>Nesta versão do {env.ipad ? 'iPad' : 'iPhone'} só o <b>Safari</b> põe apps no ecrã principal.</>}</p>
    <div className="kap-mig-acts">{btSafari}{btCopiar}</div>
  </>;
  else if (env.os === 'mac') corpo = env.browser === 'chrome' || env.browser === 'edge'
    ? passos(env.browser === 'chrome' ? [<>Clique no ícone <b>Instalar</b> na barra do endereço, à direita</>, <>Ou no menu, em <b>Transmitir, guardar e partilhar</b>, escolha <b>Instalar página como app</b></>] : [<>No menu <Pontos />, em <b>Apps</b>, escolha <b>Instalar este site como app</b></>, <>Clique em <b>Instalar</b></>])
    : <><p className="kap-lead">{env.browser === 'safari' ? <>Neste Mac o Safari ainda não instala apps (só a partir do macOS 14). Abra esta página no <b>Chrome</b> ou no <b>Edge</b>: instala com um clique.</> : <>Abra esta página no <b>Safari</b>, no <b>Chrome</b> ou no <b>Edge</b>.</>}</p><div className="kap-mig-acts">{btCopiar}</div></>;
  else corpo = <><p className="kap-lead">Abra esta ligação no iPhone, iPad ou Mac onde quer instalar. Para Windows e Android há um programa próprio.</p><div className="kap-mig-acts">{btCopiar}<a className="kap-btn ghost" href="https://lpsvendas.com.de/baixar"><span>Windows e Android</span><small>baixar o programa</small></a></div></>;

  return (
    <>
      <dialog ref={dlg} className="kap" aria-labelledby="kap-title" {...({ closedby: 'any' } as Record<string, string>)} onClick={(e) => { if (e.target === e.currentTarget) dlg.current?.close(); }}>
        <div className="kap-head">
          <img src="/apple-icon-192.png" alt="" width={56} height={56} />
          <div><h1 id="kap-title">{APP.nome}</h1><p>{APP.para} · iPhone, iPad e Mac</p></div>
          <form method="dialog"><button className="kap-x" aria-label="Fechar">×</button></form>
        </div>
        <div className="kap-body">{corpo}{!feita && !pode ? <VideoAula env={env} nome={APP.nome} /> : null}</div>
      </dialog>
      {aponta && guia ? (
        <div className={`kap-point at-${guia.at}`} role="dialog" aria-label={`Instalar o ${APP.nome}`} onClick={(e) => { if (e.target === e.currentTarget) setAponta(false); }}>
          <div className="kap-point-card">
            <b className="kap-point-t">Instalar {APP.artigo} ({APP.nome})</b>
            <p className="kap-point-l">No {env.os === 'mac' ? 'Mac' : env.ipad ? 'iPad' : 'iPhone'} é a Apple que instala. O ícone só aparece depois destes 3 passos, nos botões do navegador:</p>
            {passos(guia.steps)}
            <div className="kap-point-a"><VideoAula env={env} nome={APP.nome} /><button type="button" className="kap-point-x" onClick={() => setAponta(false)}>Fechar</button></div>
          </div>
          <svg className="kap-point-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20l-7-7h4.5V4h5v9H19z" /></svg>
        </div>
      ) : null}
    </>
  );
}
