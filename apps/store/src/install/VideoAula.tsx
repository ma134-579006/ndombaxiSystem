import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Env, WebApp } from './WebAppInstall';
import AULAS from './aulas.json';

/**
 * VIDEOAULA DA INSTALAÇÃO, adaptada ao aparelho de quem a vê: o sistema reconhece iPhone, iPad ou Mac, a versão e o
 * navegador, e mostra a aula feita com as fotografias verdadeiras DESSE ecrã (o «Partilhar» muda de sítio de versão
 * para versão). Os vídeos são gerados por qa/videoaula, a partir da instalação real no simulador da Apple; quando
 * sair uma versão nova, junta-se lá e a escolha abaixo passa a encontrá-la.
 */
interface Aula { seg: number; bytes: number; passos: { t: number; txt: string }[] }
const LISTA = AULAS as Record<string, Aula>;

/** A aula certa: a deste ecrã exato ou, se ainda não houver, a mais parecida (mesmo aparelho, versão mais próxima). */
export function aulaPara(env: Env | null, app: WebApp): { id: string; aula: Aula; onde: string } | null {
  if (!env || env.browser === 'inapp') return null;
  const chrome = env.browser === 'chrome'; let ids: string[] = []; let onde = '';
  if (env.os === 'ios') {
    if (!chrome && env.browser !== 'safari') return null;
    const v = env.ios >= 27 ? 27 : env.ios >= 26 ? 26 : 18; const ap = env.ipad ? 'ipad' : 'iphone';
    const nav = chrome ? ['chrome', 'safari'] : ['safari'];
    ids = nav.flatMap((n) => [`${ap}-${v}-${n}`, ...(env.ipad ? [27, 26, 18].map((x) => `ipad-${x}-${n}`) : [])]);
    onde = `${env.ipad ? 'iPad' : 'iPhone'}${env.ios ? ` · ${env.ipad ? 'iPadOS' : 'iOS'} ${Math.floor(env.ios)}` : ''} · ${chrome ? 'Chrome' : 'Safari'}`;
  } else if (env.os === 'mac' && env.browser === 'safari' && env.safari >= 17) {
    const v = env.safari >= 27 ? 27 : env.safari >= 26 ? 26 : 15; ids = [v, 26, 15, 27].map((x) => `mac-${x}-safari`); onde = `Mac · Safari ${env.safari}`;
  }
  const id = ids.map((x) => `${app}-${x}`).find((x) => LISTA[x]);
  return id ? { id, aula: LISTA[id], onde } : null;
}

const Play = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2" /></svg>;
const Cheio = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z" /></svg>;
const Baixar = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4h2v8.2l2.6-2.6L17 11l-5 5-5-5 1.4-1.4 2.6 2.6zM5 18h14v2H5z" /></svg>;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** O botão «Ver videoaula» e a janela dela. Sem aula para este aparelho, não aparece nada. */
export function VideoAula({ env, app, nome, className = 'kap-aula-b' }: { env: Env | null; app: WebApp; nome: string; className?: string }) {
  const dlg = useRef<HTMLDialogElement>(null); const vid = useRef<HTMLVideoElement>(null);
  const [passo, setPasso] = useState(0); const [falhou, setFalhou] = useState(false); const [aberta, setAberta] = useState(false);
  const a = aulaPara(env, app);
  useEffect(() => { const d = dlg.current; if (!d) return; const f = () => { vid.current?.pause(); setAberta(false); }; d.addEventListener('close', f); return () => d.removeEventListener('close', f); }, [a?.id]);
  if (!a) return null;
  // O tamanho no fim do endereço: um vídeo refeito nunca fica preso na cache.
  const src = `/aulas/${a.id}.mp4?v=${a.aula.bytes}`; const p = a.aula.passos;
  // Tudo dentro do toque: assim o telemóvel deixa começar já com som.
  const abrir = () => { const d = dlg.current; const v = vid.current; if (!d || !v) return; setAberta(true); setFalhou(false); if (!d.open) d.showModal(); if (!v.src) v.src = src; v.currentTime = 0; void v.play()?.catch(() => undefined); };
  const ir = (t: number) => { const v = vid.current; if (!v) return; v.currentTime = t + 0.05; void v.play()?.catch(() => undefined); };
  const cheio = () => { const v = vid.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null; if (!v) return; if (v.requestFullscreen) void v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.()); else v.webkitEnterFullscreen?.(); };
  return (
    <>
      <button type="button" className={className} onClick={abrir}><Play /> Ver videoaula</button>
      {createPortal(
        <dialog ref={dlg} className={`kap kap-aula${env?.os === 'mac' ? ' larga' : ''}`} aria-labelledby="kap-aula-t" {...({ closedby: 'any' } as Record<string, string>)} onClick={(e) => { if (e.target === e.currentTarget) dlg.current?.close(); }}>
          <div className="kap-aula-in">
            <div className="kap-aula-h">
              <div><h1 id="kap-aula-t">Videoaula: instalar o {nome}</h1><p>Feita para o seu aparelho: {a.onde}</p></div>
              <form method="dialog"><button className="kap-x" aria-label="Fechar">×</button></form>
            </div>
            <div className="kap-aula-c">
              <div className="kap-aula-v">
                <video ref={vid} poster={aberta ? `/aulas/${a.id}.jpg` : undefined} preload="none" controls playsInline
                  onError={() => setFalhou(true)} onTimeUpdate={(e) => { const t = e.currentTarget.currentTime; let k = 0; p.forEach((x, i) => { if (t >= x.t) k = i; }); if (k !== passo) setPasso(k); }} />
                {falhou ? <p className="kap-aula-e" role="alert">O vídeo não abriu. Verifique a internet e toque outra vez em «Ver videoaula».</p> : null}
              </div>
              <div className="kap-aula-l">
                <div className="kap-aula-a">
                  <button type="button" className="kap-btn ghost" onClick={cheio}><span><Cheio /> Ecrã inteiro</span></button>
                  <a className="kap-btn ghost" href={src} download={`Videoaula ${nome} - ${a.onde.replace(/ · /g, ' ')}.mp4`}><span><Baixar /> Baixar vídeo</span><small>{(a.aula.bytes / 1048576).toLocaleString('pt-PT', { maximumFractionDigits: 1 })} MB</small></a>
                </div>
                <ol>{p.map((x, i) => <li key={x.t}><button type="button" className={i === passo ? 'on' : ''} aria-current={i === passo ? 'step' : undefined} onClick={() => ir(x.t)}><time>{mmss(x.t)}</time><span>{x.txt}</span></button></li>)}</ol>
              </div>
            </div>
          </div>
        </dialog>, document.body)}
    </>
  );
}
