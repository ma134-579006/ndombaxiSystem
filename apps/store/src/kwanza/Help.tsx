import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { I, P } from '../members/parts';

/**
 * ASSISTENTE LPS KWANZA (botão flutuante → «Assistente»). Percebe a pergunta pelas palavras e
 * responde com o guia passo a passo; cada passo tem a captura do ecrã com o sítio marcado a
 * vermelho (imagens em /kwanza-ajuda/, tiradas da própria loja). Sem rede nem IA: responde sempre.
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

type Msg = { from: 'me' | 'bot'; text?: string; guide?: Guide };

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
  const ask = (text: string) => {
    const t = text.trim(); if (!t) return;
    const g = findGuide(t);
    setMsgs((m) => [...m, { from: 'me', text: t }, g ? { from: 'bot', guide: g } : { from: 'bot', text: 'Ainda não sei responder a isso. Escolha um dos temas abaixo ou fale com as empresas em «Mensagens».' }]);
    setQ('');
  };
  useEffect(() => { if (start) ask(start); input.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (zoom) setZoom(null); else onClose(); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [zoom, onClose]);

  return createPortal(
    <div className="kh" role="dialog" aria-modal="true" aria-label="Assistente LPS Kwanza">
      <div className="kh-box">
        <header className="kh-h"><span className="kh-av" aria-hidden="true"><I d={P.help} size={18} /></span><div><b>Assistente LPS Kwanza</b><small>Responde na hora</small></div><button type="button" className="kh-x" onClick={onClose} aria-label="Fechar"><I d={P.close} size={18} /></button></header>
        <div className="kh-body" aria-live="polite">
          {msgs.map((m, i) => m.guide ? <div key={i} className="kh-m bot wide"><GuideView g={m.guide} onZoom={setZoom} /></div> : <div key={i} className={`kh-m ${m.from}`}>{m.text}</div>)}
          <div className="kh-topics">{GUIDES.map((g) => <button key={g.id} type="button" onClick={() => ask(g.title)}>{g.title}</button>)}</div>
          <div ref={end} />
        </div>
        <form className="kh-f" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Escreva a sua pergunta" aria-label="Pergunta" maxLength={300} />
          <button className="kh-send" disabled={!q.trim()} aria-label="Enviar"><I d={P.next} size={18} /></button>
        </form>
      </div>
      {zoom ? <div className="kh-zoom" onClick={() => setZoom(null)} role="presentation"><img src={zoom} alt="" /></div> : null}
    </div>,
    document.body,
  );
}
