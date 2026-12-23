import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { AttackView } from '../api/types';
import { IconShieldCheck } from './Icons';
import { RichAnswer } from './RichAnswer';
import './securityAgent.css';

interface Line { who: 'agente' | 'eu'; text: string; bad?: boolean }
const EVERY = 20_000, SNOOZE = 'lps.seg.pausa';
const problem = (e: unknown) => (e instanceof ApiError ? e.message : 'Não consegui agora. Tente de novo.');
const hour = (iso: string) => new Date(iso).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Luanda' });

/** O que se pode fazer com um ataque — os mesmos botões na conversa e na página Segurança. */
export function AttackActions({ a, onDone, onSeen }: { a: AttackView; onDone(message: string, bad?: boolean): void; onSeen?(): void }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<{ message: string }>) => { setBusy(true); try { onDone((await fn()).message); } catch (e) { onDone(problem(e), true); } finally { setBusy(false); } };
  const live = !!a.until && new Date(a.until).getTime() > Date.now(), blocked = a.action === 'BLOQUEADO' && live, shut = a.action === 'PORTA_FECHADA' && live, ip = a.ip;
  return (
    <div className="sga-acts">
      {ip && !blocked ? <button type="button" className="btn sm" disabled={busy} onClick={() => void run(() => api.security.block(ip, 24))}>Bloquear 24 horas</button> : null}
      {ip && blocked ? <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run(() => api.security.unblock(ip))}>Desbloquear</button> : null}
      {a.door.closable && !shut ? <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run(() => api.security.door(a.door.id, 30))}>Fechar esta porta 30 min</button> : null}
      {shut ? <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run(() => api.security.door(a.door.id, 0))}>Abrir a porta</button> : null}
      {onSeen ? <button type="button" className="btn ghost sm" disabled={busy} onClick={onSeen}>Já vi</button> : null}
    </div>
  );
}

/** O ataque contado pelo agente: o quê, onde, por que porta, de onde e o que já fez. */
export function AttackFacts({ a }: { a: AttackView }) {
  return (
    <dl className="sga-facts">
      <div><dt>O quê</dt><dd>{a.what} · {a.count} {a.count === 1 ? 'pedido' : 'pedidos'}</dd></div>
      <div><dt>Onde</dt><dd>{a.where}</dd></div>
      <div><dt>Porta</dt><dd>{a.port}</dd></div>
      <div><dt>De onde</dt><dd>{a.from}</dd></div>
      <div><dt>O que já fiz</dt><dd>{a.done}</dd></div>
    </dl>
  );
}

/**
 * AGENTE DE SEGURANÇA no painel do Super Admin: quando a defesa deteta um ataque, a conversa abre-se sozinha
 * num canto (sem bloquear a página), conta o que se passou, oferece os botões e responde a perguntas.
 * As sondas de rotina aparecem numa só mensagem e, se a fechar, só voltam ao fim de uma hora.
 */
export function SecurityAgent({ onOpen }: { onOpen(): void }) {
  const [list, setList] = useState<AttackView[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const known = useRef<Set<string>>(new Set()); const end = useRef<HTMLDivElement | null>(null); const stop = useRef<(() => void) | null>(null);

  const look = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const feed = await api.security.feed(); setList(feed);
      const fresh = feed.filter((a) => !known.current.has(`${a.id}${a.action}`)); feed.forEach((a) => known.current.add(`${a.id}${a.action}`));
      let quiet = 0; try { quiet = Number(sessionStorage.getItem(SNOOZE)) || 0; } catch { /* sem memória */ }
      if (fresh.some((a) => a.severity >= 2) || (fresh.length && Date.now() > quiet)) setOpen(true);
    } catch { /* sem rede: volta a tentar */ }
  }, []);
  useEffect(() => {
    void look(); const t = window.setInterval(() => void look(), EVERY); const v = () => void look();
    document.addEventListener('visibilitychange', v); return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', v); stop.current?.(); };
  }, [look]);
  useEffect(() => { if (lines.length) end.current?.scrollIntoView({ block: 'end' }); }, [lines, busy]);

  const main = list.filter((a) => a.severity >= 2), routine = list.filter((a) => a.severity < 2);
  const shown = open && (list.length > 0 || lines.length > 0); const box = useRef<HTMLDialogElement | null>(null);
  // A conversa fica por cima de um canto da página. Enquanto está aberta, a página ganha essa altura no fundo (securityAgent.css): dá
  // sempre para deslizar até aos botões que ela tapava (ex.: «Entrar no painel» da última empresa da lista).
  useLayoutEffect(() => {
    const d = box.current, root = document.documentElement; if (!shown || !d) return undefined;
    // Do topo da conversa ao fundo do ecrã (conta a margem dela), mais um pouco de ar. offsetHeight não apanha a animação de entrada.
    const fit = () => root.style.setProperty('--sga-alto', `${Math.ceil(d.offsetHeight + (parseFloat(getComputedStyle(d).bottom) || 0) + 12)}px`);
    fit(); const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit); ro?.observe(d); window.addEventListener('resize', fit);
    return () => { ro?.disconnect(); window.removeEventListener('resize', fit); root.style.removeProperty('--sga-alto'); };
  }, [shown]);
  if (!shown) return null;
  const say = (t: string, bad?: boolean) => setLines((l) => [...l, { who: 'agente', text: t, bad }]);
  const seen = (id: string) => { setList((l) => l.filter((a) => id !== 'todos' && a.id !== id)); void api.security.seen(id).catch(() => undefined); };
  const close = () => { setOpen(false); setLines([]); stop.current?.(); try { sessionStorage.setItem(SNOOZE, String(Date.now() + 3_600_000)); } catch { /* sem memória */ } };
  const ask = async () => {
    const q = text.trim(); if (!q || busy) return; setText(''); setBusy(true); setLines((l) => [...l, { who: 'eu', text: q }]);
    const history = [...(list.length ? [{ role: 'assistant' as const, content: list.slice(0, 6).map((a) => a.text).join('\n\n') }] : []), ...lines.map((l) => ({ role: l.who === 'eu' ? 'user' as const : 'assistant' as const, content: l.text })), { role: 'user' as const, content: q }];
    let out = ''; try { const s = api.agentStream(history, (e) => { if (e.type === 'text' || e.type === 'error') out = e.text ?? out; }); stop.current = s.cancel; await s.done; say(out || 'Feito.'); void look(); } catch (e) { if ((e as Error).name !== 'AbortError') say(problem(e), true); } finally { stop.current = null; setBusy(false); }
  };

  return (
    <dialog ref={box} open className="sga" aria-labelledby="sga-t">
      <header className="sga-h">
        <span className="sga-ic"><IconShieldCheck size={20} /></span>
        <div><strong id="sga-t">Agente de segurança</strong><small>{main.length ? `${main.length} ${main.length === 1 ? 'aviso' : 'avisos'} para si` : 'Tudo sob controlo'}</small></div>
        <button type="button" className="sga-x" onClick={close} aria-label="Fechar a conversa"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      </header>
      <div className="sga-b" role="log" aria-label="Conversa com o agente de segurança" tabIndex={0}>
        {main.map((a) => (
          <article key={a.id} className={`sga-m${a.severity >= 3 ? ' grave' : ''}`}>
            <p>{a.severity >= 3 ? 'Detetei um ataque' : 'Detetei uma tentativa de ataque'} às {hour(a.at)}.</p>
            <AttackFacts a={a} />
            <AttackActions a={a} onDone={(m, bad) => { say(m, bad); if (!bad) seen(a.id); }} onSeen={() => seen(a.id)} />
          </article>
        ))}
        {routine.length ? (
          <article className="sga-m">
            <p>{routine.length === 1 ? `Um robô andou à procura de falhas (${routine[0].from}).` : `${routine.length} robôs andaram à procura de falhas.`} Entraram por endereços que não existem no sistema, na porta HTTPS 443. Recusei tudo: não chegaram aos dados.</p>
            <div className="sga-acts"><button type="button" className="btn ghost sm" onClick={() => { close(); onOpen(); }}>Ver todos</button><button type="button" className="btn ghost sm" onClick={() => routine.forEach((a) => seen(a.id))}>Já vi</button></div>
          </article>
        ) : null}
        {lines.map((l, i) => <div key={i} className={`sga-m${l.who === 'eu' ? ' eu' : ''}${l.bad ? ' mau' : ''}`}>{l.who === 'eu' ? <p>{l.text}</p> : <RichAnswer text={l.text} />}</div>)}
        {busy ? <div className="sga-m"><p className="sga-wait">A investigar…</p></div> : null}
        <div ref={end} />
      </div>
      <form className="sga-f" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Pergunte ou dê uma ordem…" aria-label="Mensagem para o agente de segurança" maxLength={600} />
        <button type="submit" className="btn sm" disabled={busy || !text.trim()}>Enviar</button>
      </form>
    </dialog>
  );
}
