import React, { useCallback, useEffect, useRef, useState } from 'react';
import './chatheads.css';
import { I, P } from '../members/parts';
import { KW_PLATFORM_CODE, kw, type KChat, type KMsg } from './api';
import { notifyOnRise } from '../pushClient';

/** Avião de papel (enviar). */
const SEND = 'M21.4 11.1 3.7 3.2a1 1 0 0 0-1.4 1.2L4.9 12l-2.6 7.6a1 1 0 0 0 1.4 1.2l17.7-7.9a1 1 0 0 0 0-1.8zM5.6 17.6 7.1 13H12a1 1 0 0 0 0-2H7.1L5.6 6.4 18.4 12z';
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
const hhmm = (s: string) => { try { return new Date(s).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

function Avatar({ c }: { c: Pick<KChat, 'companyCode' | 'companyName'> }) {
  return c.companyCode === KW_PLATFORM_CODE
    ? <img className="ch-av" src="/kwanza-icon-512.png" alt="" />
    : <span className="ch-av ch-av-t" aria-hidden="true">{initials(c.companyName)}</span>;
}

/**
 * Cabeças de chat (como no Messenger do Facebook): quando chega uma mensagem de uma empresa ou
 * do LPS Kwanza, aparece a bolha redonda com o número por ler e uma pré-visualização; tocar abre a
 * conversa numa janela pequena, onde se responde logo (ou se fala com o assistente).
 */
export function ChatHeads({ token, lifted }: { token: string; lifted?: boolean }) {
  const [chats, setChats] = useState<KChat[]>([]);
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<KChat | null>(null);
  const [peek, setPeek] = useState<KChat | null>(null);
  const seen = useRef<number | null>(null);
  const lastAt = useRef<Record<string, string>>({});

  const load = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    kw.chats(token).then((cs) => {
      setChats(cs);
      const total = cs.reduce((a, x) => a + (x.unread || 0), 0);
      seen.current = notifyOnRise(seen.current, total, 'LPS Kwanza', 'message', '/kwanza-icon-512.png');
      // Mensagem nova → pré-visualização durante alguns segundos (como o Messenger).
      for (const c of cs) {
        if (c.unread > 0 && c.at && lastAt.current[c.companyCode] && lastAt.current[c.companyCode] !== c.at) setPeek(c);
        lastAt.current[c.companyCode] = c.at;
      }
    }).catch(() => undefined);
  }, [token]);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 8000);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', load);
    return () => { window.clearInterval(t); window.removeEventListener('focus', load); document.removeEventListener('visibilitychange', load); };
  }, [load]);
  useEffect(() => { if (!peek) return; const t = window.setTimeout(() => setPeek(null), 7000); return () => window.clearTimeout(t); }, [peek]);

  const heads = chats.filter((c) => c.unread > 0 && hidden[c.companyCode] !== c.at && c.companyCode !== open?.companyCode).slice(0, 4);
  return (
    <>
      {heads.length ? (
        <div className={`ch-stack${lifted ? ' up' : ''}`} aria-label="Mensagens novas">
          {heads.map((c) => (
            <div key={c.companyCode} className="ch-head-wrap">
              {peek?.companyCode === c.companyCode ? (
                <button type="button" className="ch-peek" onClick={() => { setOpen(c); setPeek(null); }}>
                  <b>{c.companyName}</b><span>{c.last}</span>
                </button>
              ) : null}
              <button type="button" className="ch-head" onClick={() => { setOpen(c); setPeek(null); }} aria-label={`${c.companyName}: ${c.unread} por ler`}>
                <Avatar c={c} /><em>{c.unread > 9 ? '9+' : c.unread}</em>
              </button>
              <button type="button" className="ch-x" onClick={() => setHidden((h) => ({ ...h, [c.companyCode]: c.at }))} aria-label={`Esconder ${c.companyName}`}><I d={P.close} size={12} /></button>
            </div>
          ))}
        </div>
      ) : null}
      {open ? <ChatWindow token={token} chat={open} onClose={() => { setOpen(null); load(); }} /> : null}
    </>
  );
}

function ChatWindow({ token, chat, onClose }: { token: string; chat: KChat; onClose(): void }) {
  const [msgs, setMsgs] = useState<KMsg[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const load = useCallback(() => { kw.chat(token, chat.companyCode).then(setMsgs).catch(() => setMsgs((m) => m ?? [])); }, [token, chat.companyCode]);
  useEffect(() => { load(); const t = window.setInterval(load, 4000); return () => window.clearInterval(t); }, [load]);
  useEffect(() => { body.current?.scrollTo({ top: body.current.scrollHeight }); }, [msgs?.length]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const send = async () => {
    const b = text.trim(); if (!b || busy) return;
    setBusy(true); setErr(null);
    try { setMsgs(await kw.send(token, chat.companyCode, b)); setText(''); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Não foi possível enviar.'); }
    finally { setBusy(false); }
  };
  return (
    <section className="ch-win" role="dialog" aria-label={`Conversa com ${chat.companyName}`}>
      <header className="ch-win-h">
        <Avatar c={chat} />
        <b>{chat.companyName}</b>
        <button type="button" className="ch-icon" onClick={() => { location.hash = `#/mensagens/${encodeURIComponent(chat.companyCode)}`; onClose(); }} aria-label="Abrir em ecrã inteiro"><I d={P.chat} size={18} /></button>
        <button type="button" className="ch-icon" onClick={onClose} aria-label="Fechar"><I d={P.close} size={18} /></button>
      </header>
      <div className="ch-win-b" ref={body}>
        {msgs === null ? <i className="ch-wait" aria-hidden="true" /> : msgs.map((m) => (
          <div key={m.id} className={`ch-msg ${m.sender === 'ASSOCIATE' ? 'me' : ''}`}><span>{m.body}</span><small>{hhmm(m.createdAt)}</small></div>
        ))}
      </div>
      {err ? <div className="ch-err" role="alert">{err}</div> : null}
      <footer className="ch-win-f">
        <button type="button" className="ch-icon" onClick={() => window.dispatchEvent(new CustomEvent('kwanza:help', { detail: '' }))} aria-label="Assistente"><I d={P.help} size={18} /></button>
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void send(); }} placeholder="Aa" aria-label="Mensagem" />
        <button type="button" className="ch-send" onClick={() => void send()} disabled={busy || !text.trim()} aria-label="Enviar"><I d={SEND} size={18} /></button>
      </footer>
    </section>
  );
}
