import React, { useEffect, useId, useRef, useState } from 'react';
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

/** Versões com aula própria neste aparelho e navegador. Saem da lista: uma aula nova entra sozinha na escolha. */
const versoes = (app: WebApp, ap: string, nav: string): number[] => Object.keys(LISTA).flatMap((k) => { const [a, b, v, n] = k.split('-'); return a === app && b === ap && n === nav ? [Number(v)] : []; });
/** Versões com os botões nos mesmos sítios: até ao 18 o «Partilhar» está à vista; no iPhone o 26 e o 27 mudaram-no, cada um para seu lado. */
const familia = (ap: string, v: number): number => (ap === 'mac' ? 0 : v < 26 ? 18 : ap === 'ipad' || v < 27 ? 26 : 27);

export interface Escolha { id: string; aula: Aula; onde: string; nota: string | null }
/**
 * A aula deste aparelho: a da versão exata ou, se ainda não houver, a mais próxima com os botões nos mesmos sítios (e diz-se de
 * que versão é, para ninguém procurar um botão que lá não está). Fora do Safari e do Chrome mostra-se a do Safari, que é onde
 * a Apple deixa sempre instalar.
 */
export function aulaPara(env: Env | null, app: WebApp): Escolha | null {
  if (!env || (env.os !== 'ios' && !(env.os === 'mac' && env.browser === 'safari' && env.safari >= 17))) return null;
  const mac = env.os === 'mac', ap = mac ? 'mac' : env.ipad ? 'ipad' : 'iphone', so = mac ? 'Safari' : env.ipad ? 'iPadOS' : 'iOS', v = Math.floor(mac ? env.safari : env.ios) || 27;
  // Antes do iOS 16.4 só o Safari põe apps no ecrã principal.
  const chrome = env.browser === 'chrome' && !mac && (env.ios === 0 || env.ios >= 16.04);
  const perto = (nav: string): number | undefined => { const l = versoes(app, ap, nav), d = (x: number) => Math.abs(x - v); return l.filter((x) => familia(ap, x) === familia(ap, v)).sort((x, y) => d(x) - d(y) || y - x)[0] ?? (ap === 'iphone' ? undefined : l.sort((x, y) => d(x) - d(y))[0]); };
  const nav = chrome && perto('chrome') ? 'chrome' : 'safari', x = perto(nav); if (!x) return null;
  const id = `${app}-${ap}-${x}-${nav}`, aparelho = mac ? 'Mac' : env.ipad ? 'iPad' : 'iPhone', seu = mac ? '' : ` · ${so} ${v}`;
  const nota = !mac && nav === 'safari' && env.browser !== 'safari' ? 'A aula é no Safari: toque primeiro em «Abrir no Safari» e depois siga os passos.'
    : !mac && x !== v ? `Gravada no ${so} ${x}. No seu ${so} ${v} os botões estão nos mesmos sítios.` : null;
  return { id, aula: LISTA[id], onde: `${aparelho}${seu} · ${nav === 'chrome' ? 'Chrome' : mac ? `Safari ${v}` : 'Safari'}`, nota };
}

const Play = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 8 5.2" /></svg>;
const Cheio = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z" /></svg>;
const Baixar = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4h2v8.2l2.6-2.6L17 11l-5 5-5-5 1.4-1.4 2.6 2.6zM5 18h14v2H5z" /></svg>;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** O botão «Ver videoaula» e a janela dela. Sem aula para este aparelho, não aparece nada. */
export function VideoAula({ env, app, nome, className = 'kap-aula-b' }: { env: Env | null; app: WebApp; nome: string; className?: string }) {
  const tit = useId(); // a janela existe em dois sítios da página: cada uma com o seu título
  const dlg = useRef<HTMLDialogElement>(null); const vid = useRef<HTMLVideoElement>(null); const repetiu = useRef(false);
  const [passo, setPasso] = useState(0); const [falhou, setFalhou] = useState(false); const [aberta, setAberta] = useState(false);
  const a = aulaPara(env, app);
  useEffect(() => { const d = dlg.current; if (!d) return; const f = () => { vid.current?.pause(); setAberta(false); }; d.addEventListener('close', f); return () => d.removeEventListener('close', f); }, [a?.id]);
  if (!a) return null;
  // O tamanho no fim do endereço: um vídeo refeito nunca fica preso na cache.
  const src = `/aulas/${a.id}.mp4?v=${a.aula.bytes}b`; const p = a.aula.passos;
  // Tudo dentro do toque: assim o telemóvel deixa começar já com som.
  const abrir = () => { const d = dlg.current; const v = vid.current; if (!d || !v) return; setAberta(true); setFalhou(false); if (!d.open) d.showModal(); if (!v.src || falhou) { repetiu.current = false; v.src = falhou ? `${src}&r=${Date.now()}` : src; } v.currentTime = 0; void v.play()?.catch(() => undefined); };
  // Quem abre a página durante uma publicação pode receber a página em vez do vídeo, e a rede guarda essa resposta: pede-se uma vez por um endereço novo.
  const naoAbriu = () => { const v = vid.current; if (!v || repetiu.current) { setFalhou(true); return; } repetiu.current = true; v.src = `${src}&r=${Date.now()}`; void v.play()?.catch(() => undefined); };
  const ir = (t: number) => { const v = vid.current; if (!v) return; v.currentTime = t + 0.05; void v.play()?.catch(() => undefined); };
  const cheio = () => { const v = vid.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null; if (!v) return; if (v.requestFullscreen) void v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.()); else v.webkitEnterFullscreen?.(); };
  return (
    <>
      <button type="button" className={className} onClick={abrir}><Play /> Ver videoaula</button>
      {createPortal(
        <dialog ref={dlg} className={`kap kap-aula${env?.os === 'mac' ? ' larga' : ''}`} aria-labelledby={tit} {...({ closedby: 'any' } as Record<string, string>)} onClick={(e) => { if (e.target === e.currentTarget) dlg.current?.close(); }}>
          <div className="kap-aula-in">
            <div className="kap-aula-h">
              <div><h1 id={tit}>Videoaula: instalar o {nome}</h1><p>Feita para o seu aparelho: {a.onde}</p></div>
              <form method="dialog"><button className="kap-x" aria-label="Fechar">×</button></form>
            </div>
            <div className="kap-aula-c">
              <div className="kap-aula-v">
                <video ref={vid} poster={aberta ? `/aulas/${a.id}.jpg?v=${a.aula.bytes}b` : undefined} preload="none" controls playsInline
                  onError={naoAbriu} onTimeUpdate={(e) => { const t = e.currentTarget.currentTime; let k = 0; p.forEach((x, i) => { if (t >= x.t) k = i; }); if (k !== passo) setPasso(k); }} />
                {falhou ? <p className="kap-aula-e" role="alert">O vídeo não abriu. Verifique a internet e toque outra vez em «Ver videoaula».</p> : null}
              </div>
              <div className="kap-aula-l">
                {a.nota ? <p className="kap-aula-n">{a.nota}</p> : null}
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
