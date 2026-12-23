import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { I, P } from '../members/parts';
import { API_URL } from '../config';
import { session } from './api';

/**
 * ASSISTENTE LPS KWANZA (botão flutuante → «Assistente»). As perguntas vão para o AGENTE do servidor, que procura
 * produtos e lojas e, com a sessão do associado, vê as suas vendas, comissões e saques. Os temas em baixo abrem
 * os guias com a captura do ecrã de cada passo (imagens em /kwanza-ajuda/); são também a resposta quando não há
 * rede ou o agente não está disponível: responde sempre.
 */
interface Step { text: string; img?: string }
interface Guide { id: string; title: string; words: RegExp; steps: Step[]; go?: { label: string; hash: string } }

const GUIDES: Guide[] = [
  {
    id: 'eliminar', title: 'Eliminar a minha conta', words: /elimin|apag|remov|exclu|fechar a conta|cancelar a conta|deletar|sair do lps/i,
    steps: [
      { text: 'Entre na sua conta e abra o menu da conta (o botão «Menu», no topo da Central do Associado).', img: '/kwanza-ajuda/eliminar-1.png' },
      { text: 'Em «Definições da conta», toque em «Perfil».', img: '/kwanza-ajuda/eliminar-2.png' },
      { text: 'Desça até ao fim da página: no quadro vermelho «Eliminar conta», toque no botão «Eliminar conta».', img: '/kwanza-ajuda/eliminar-3.png' },
      { text: 'Escreva a sua senha e a palavra ELIMINAR e toque em «Eliminar definitivamente». A conta fecha logo e não pode ser desfeita.', img: '/kwanza-ajuda/eliminar-4.png' },
    ],
    go: { label: 'Abrir o Perfil', hash: '#/perfil' },
  },
  {
    id: 'senha', title: 'Mudar a senha', words: /mudar.*senha|alterar.*senha|trocar.*senha|nova senha/i,
    steps: [
      { text: 'Abra o menu da conta e toque em «Perfil».' },
      { text: 'No quadro «Segurança», escreva a senha atual e a nova senha e toque em «Mudar senha».' },
    ],
    go: { label: 'Abrir o Perfil', hash: '#/perfil' },
  },
  {
    id: 'recuperar', title: 'Esqueci-me da senha', words: /esque|recuper|perdi.*senha|não sei a senha|nao sei a senha/i,
    steps: [
      { text: 'Na página «Entrar», toque em «Recuperar».' },
      { text: 'Escreva o telefone ou o email da conta e toque em «Enviar código».' },
      { text: 'Escreva o código que recebeu e a nova senha.' },
    ],
    go: { label: 'Recuperar a senha', hash: '#/recuperar' },
  },
  {
    id: 'favoritos', title: 'Guardar produtos (favoritos)', words: /favorit|guard|coração|coracao/i,
    steps: [
      { text: 'Toque no coração do produto para o guardar. Com a conta, ficam guardados em qualquer aparelho.' },
      { text: 'Veja todos no coração do topo da página ou em «Preferências» → «Ver favoritos».' },
    ],
    go: { label: 'Ver favoritos', hash: '#/guardados' },
  },
  {
    id: 'associar', title: 'Vender e ganhar comissões', words: /associ|comiss|vender|ganhar|afili|publicar/i,
    steps: [
      { text: 'Crie a sua conta (ou entre) e abra «Para Associados» no menu da conta.' },
      { text: 'Escolha os produtos, toque em «Associar» e depois em «Publicar».' },
      { text: 'Partilhe a ligação: cada venda feita por ela dá-lhe a comissão.' },
    ],
    go: { label: 'Abrir o Mercado', hash: '#/mercado' },
  },
];

interface Card { title: string; subtitle?: string; price?: string; oldPrice?: string; image?: string | null; url: string; badge?: string }
interface Link { label: string; url: string }
type Msg = { from: 'me' | 'bot'; text?: string; guide?: Guide; cards?: Card[]; links?: Link[] };
interface Ev { type: string; tool?: string; text?: string; cards?: Card[]; links?: Link[] }

const DOING: Record<string, string> = { procurar_produtos: 'A procurar produtos…', procurar_lojas: 'A procurar lojas…', meu_painel: 'A ver a sua conta…', minhas_vendas: 'A ver as suas vendas…', meus_saques: 'A ver os seus saques…', mais_vendidos: 'A ver o que mais se vende…', procurar_ajuda: 'A consultar o manual…' };

/** Pergunta ao agente e vai entregando o que chega. Falha (sem rede, servidor antigo) → quem chama usa os guias. */
async function askAgent(history: Msg[], on: (e: Ev) => void, signal: AbortSignal | undefined): Promise<void> {
  const me = session.get();
  const res = await fetch(`${API_URL}/kwanza/assistant`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...(me?.token ? { Authorization: `Bearer ${me.token}` } : {}) },
    body: JSON.stringify({ messages: history.filter((m) => m.text).slice(-12).map((m) => ({ role: m.from === 'me' ? 'user' : 'assistant', content: m.text!.slice(0, 2000) })) }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const read = (chunk: string) => { for (const line of chunk.split('\n')) if (line.startsWith('data: ')) { try { on(JSON.parse(line.slice(6)) as Ev); } catch { /* parte ilegível */ } } };
  if (!res.body?.getReader) { read(await res.text()); return; } // navegadores antigos: chega tudo de uma vez
  const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); const cut = buf.lastIndexOf('\n\n'); if (cut >= 0) { read(buf.slice(0, cut)); buf = buf.slice(cut + 2); } }
  read(buf);
}

/** Texto do agente: parágrafos, listas e negrito. Nunca entra HTML. */
function Rich({ text }: { text: string }) {
  const bold = (t: string) => t.split(/\*\*(.+?)\*\*/g).map((x, i) => (i % 2 ? <b key={i}>{x}</b> : x));
  const out: React.ReactNode[] = []; let list: string[] = [];
  const flush = () => { if (list.length) { out.push(<ul key={`l${out.length}`}>{list.map((x, i) => <li key={i}>{bold(x)}</li>)}</ul>); list = []; } };
  for (const line of text.split('\n')) { const li = /^\s*(?:[-•*]|\d+[.)])\s+(.*)$/.exec(line); if (li) list.push(li[1]); else { flush(); const clean = line.replace(/^#+\s*/, '').trim(); if (clean) out.push(<p key={out.length}>{bold(clean)}</p>); } }
  flush(); return <>{out}</>;
}

const safe = (u: string) => /^https:\/\//.test(u);
/** Dentro da própria loja abre no mesmo separador; para fora, num novo. */
const target = (u: string) => { try { return new URL(u).origin === window.location.origin ? {} : { target: '_blank', rel: 'noopener noreferrer' }; } catch { return {}; } };
function Extras({ cards = [], links = [] }: { cards?: Card[]; links?: Link[] }) {
  return (
    <>
      {cards.length ? <div className="kh-cards">{cards.filter((c) => safe(c.url)).map((c) => (
        <a key={c.url} href={c.url} {...target(c.url)}>
          {c.image && safe(c.image) ? <img src={c.image} alt="" loading="lazy" /> : <span className="kh-noimg" aria-hidden="true">{c.title.slice(0, 1).toUpperCase()}</span>}
          <span className="kh-ct">{c.title}</span>{c.subtitle ? <small>{c.subtitle}</small> : null}
          {c.price ? <b>{c.price}{c.oldPrice ? <s>{c.oldPrice}</s> : null}</b> : null}{c.badge ? <em>{c.badge}</em> : null}
        </a>))}</div> : null}
      {links.length ? <div className="kh-links">{links.filter((l) => safe(l.url)).map((l) => <a key={l.url} className="kh-go" href={l.url} {...target(l.url)}>{l.label} <I d={P.next} size={14} /></a>)}</div> : null}
    </>
  );
}

export const findGuide = (q: string) => GUIDES.find((g) => g.words.test(q)) ?? null;

function GuideView({ g, onZoom }: { g: Guide; onZoom(src: string): void }) {
  return (
    <div className="kh-guide">
      <b className="kh-gt">{g.title}</b>
      <ol>
        {g.steps.map((s, i) => (
          <li key={i}>
            <span className="kh-n">{i + 1}</span>
            <div>
              <p>{s.text}</p>
              {s.img ? <button type="button" className="kh-shot" onClick={() => onZoom(s.img!)} aria-label={`Ampliar o passo ${i + 1}`}><img src={s.img} alt={`Passo ${i + 1}: ${s.text}`} loading="lazy" /></button> : null}
            </div>
          </li>
        ))}
      </ol>
      {g.go ? <a className="kh-go" href={g.go.hash}>{g.go.label} <I d={P.next} size={14} /></a> : null}
    </div>
  );
}

export function HelpBot({ onClose, start }: { onClose(): void; start?: string }) {
  const [msgs, setMsgs] = useState<Msg[]>(() => [{ from: 'bot', text: 'Olá! Sou o assistente do LPS Kwanza. Em que posso ajudar?' }]);
  const [q, setQ] = useState('');
  const [zoom, setZoom] = useState<string | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const [doing, setDoing] = useState<string | null>(null);
  const all = useRef<Msg[]>(msgs); const stop = useRef<AbortController | null>(null);
  const add = (...x: Msg[]) => { all.current = [...all.current, ...x]; setMsgs(all.current); };
  /** Tema escolhido: o guia com imagens, na hora. */
  const topic = (g: Guide) => add({ from: 'me', text: g.title }, { from: 'bot', guide: g });
  const ask = async (text: string) => {
    const t = text.trim(); if (!t || stop.current) return;
    setQ(''); add({ from: 'me', text: t }); setDoing('A pensar…');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null; stop.current = ctrl; const timer = window.setTimeout(() => ctrl?.abort(), 45_000);
    let answer = ''; const cards: Card[] = [], links: Link[] = [];
    try {
      await askAgent(all.current, (e) => {
        if (e.type === 'step_start') setDoing(DOING[e.tool ?? ''] ?? 'A tratar disso…');
        else if (e.type === 'attachment') { cards.push(...(e.cards ?? [])); links.push(...(e.links ?? [])); }
        else if (e.type === 'text') answer = e.text ?? '';
        else if (e.type === 'error') answer = '';
      }, ctrl?.signal);
    } catch { answer = answer || ''; }
    window.clearTimeout(timer); stop.current = null; setDoing(null);
    if (answer) { add({ from: 'bot', text: answer, cards, links }); return; }
    const g = findGuide(t);
    add(g ? { from: 'bot', guide: g } : { from: 'bot', text: 'Agora não consigo responder a isso. Tente daqui a pouco, escolha um dos temas abaixo ou fale com as empresas em «Mensagens».' });
  };
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => { if (start) { const g = findGuide(start); if (g) topic(g); else void ask(start); } input.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs, doing]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (zoom) setZoom(null); else onClose(); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [zoom, onClose]);

  return createPortal(
    <div className="kh" role="dialog" aria-modal="true" aria-label="Assistente LPS Kwanza">
      <div className="kh-box">
        <header className="kh-h"><span className="kh-av" aria-hidden="true"><I d={P.help} size={18} /></span><div><b>Assistente LPS Kwanza</b><small>Responde na hora</small></div><button type="button" className="kh-x" onClick={onClose} aria-label="Fechar"><I d={P.close} size={18} /></button></header>
        <div className="kh-body" aria-live="polite">
          {msgs.map((m, i) => m.guide ? <div key={i} className="kh-m bot wide"><GuideView g={m.guide} onZoom={setZoom} /></div> : <div key={i} className={`kh-m ${m.from}${m.cards?.length ? ' wide' : ''}`}>{m.from === 'me' ? m.text : <Rich text={m.text ?? ''} />}<Extras cards={m.cards} links={m.links} /></div>)}
          {doing ? <div className="kh-m bot kh-doing" role="status">{doing}</div> : null}
          <div className="kh-topics">{GUIDES.map((g) => <button key={g.id} type="button" onClick={() => topic(g)}>{g.title}</button>)}</div>
          <div ref={end} />
        </div>
        <form className="kh-f" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Escreva a sua pergunta" aria-label="Pergunta" maxLength={300} />
          <button className="kh-send" disabled={!q.trim() || !!doing} aria-label="Enviar"><I d={P.next} size={18} /></button>
        </form>
      </div>
      {zoom ? <div className="kh-zoom" onClick={() => setZoom(null)} role="presentation"><img src={zoom} alt="" /></div> : null}
    </div>,
    document.body,
  );
}
