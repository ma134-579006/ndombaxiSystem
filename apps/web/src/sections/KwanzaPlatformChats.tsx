import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { KwanzaPlatformChat, KwanzaPlatformMsg } from '../api/types';
import { toast } from '../components/feedback';
import { IconMessage } from '../components/Icons';
import './kwanzaPlatformChats.css';

/**
 * Super Admin → Mensagens LPS Kwanza: a conversa de cada associado com a plataforma.
 * O associado fala aqui enquanto não está associado (aprovado) a produtos de uma empresa;
 * depois fala também diretamente com essa empresa.
 */
export function KwanzaPlatformChats() {
  const [rows, setRows] = useState<KwanzaPlatformChat[] | null>(null);
  const [cur, setCur] = useState<KwanzaPlatformChat | null>(null);
  const [msgs, setMsgs] = useState<KwanzaPlatformMsg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const load = useCallback(() => api.kwanzaChats.list().then(setRows).catch((e) => { setRows((x) => x ?? []); toast.error(e instanceof ApiError ? e.message : 'Falha ao carregar.'); }), []);
  useEffect(() => { void load(); const t = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000); return () => window.clearInterval(t); }, [load]);
  useEffect(() => {
    if (!cur) { setMsgs([]); return; }
    let alive = true;
    const pull = () => api.kwanzaChats.thread(cur.associateId).then((m) => { if (alive) setMsgs(m); }).catch(() => undefined);
    void pull().then(load);
    const t = window.setInterval(() => { if (!document.hidden) void pull(); }, 8000);
    return () => { alive = false; window.clearInterval(t); };
  }, [cur, load]);
  useEffect(() => { body.current?.scrollTo({ top: body.current.scrollHeight }); }, [msgs]);
  const send = async () => {
    if (!cur || !text.trim() || busy) return;
    setBusy(true);
    try { setMsgs(await api.kwanzaChats.send(cur.associateId, text.trim())); setText(''); void load(); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : 'Não foi possível enviar.'); }
    finally { setBusy(false); }
  };
  const term = q.trim().toLowerCase();
  const list = (rows ?? []).filter((r) => !term || `${r.name} ${r.phone} ${r.code}`.toLowerCase().includes(term));
  const when = (iso: string) => new Date(iso).toLocaleString('pt-AO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (
    <div className={`kpc${cur ? ' has' : ''}`}>
      <aside className="kpc-list">
        <div className="kpc-h"><h3>Mensagens LPS Kwanza</h3><span className="kpc-n">{(rows ?? []).reduce((s, r) => s + r.unread, 0) || ''}</span></div>
        <input className="kpc-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, telefone ou código" aria-label="Procurar associado" />
        {rows === null ? <div className="kpc-empty">…</div> : !list.length ? <div className="kpc-empty">Sem conversas</div> : list.map((r) => (
          <button key={r.associateId} type="button" className={`kpc-item${cur?.associateId === r.associateId ? ' on' : ''}`} onClick={() => setCur(r)}>
            <i className="kpc-av">{r.photoUrl ? <img src={r.photoUrl} alt="" /> : r.name.slice(0, 1).toUpperCase()}</i>
            <span><b>{r.name}</b><small>{r.last}</small></span>
            <span className="kpc-meta"><small>{when(r.at)}</small>{r.unread ? <em>{r.unread}</em> : null}</span>
          </button>
        ))}
      </aside>
      <section className="kpc-main">
        {cur ? (
          <>
            <header>
              <button type="button" className="kpc-back" onClick={() => setCur(null)} aria-label="Voltar">‹</button>
              <div><b>{cur.name}</b><small>{cur.code} · {cur.phone}</small></div>
            </header>
            <div className="kpc-body" ref={body}>
              {msgs.map((m) => (
                <div key={m.id} className={`kpc-m${m.sender === 'PLATFORM' ? ' me' : ''}`}>
                  <span>{m.body}</span><small>{when(m.createdAt)}</small>
                </div>
              ))}
            </div>
            <form className="kpc-comp" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Escrever resposta…" aria-label="Resposta" maxLength={2000} />
              <button className="btn primary" disabled={busy || !text.trim()}>Enviar</button>
            </form>
          </>
        ) : <div className="kpc-none" aria-hidden="true"><IconMessage /></div>}
      </section>
    </div>
  );
}
