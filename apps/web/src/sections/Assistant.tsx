import React, { useEffect, useRef, useState } from 'react';
import { RichAnswer } from '../components/RichAnswer';
import { NeedsNetwork, useNetwork } from '../components/NeedsNetwork';
import { api, ApiError } from '../api/client';
import type { AgentEvent } from '../api/types';
import { IconCpu } from '../components/Icons';
import { micProblem, micSupported, speakReply, startRecording, startVoiceCall, stopAudio, unlockAudio, type MicProblem, type Recorder, type VoiceCall } from '../components/voice';
import { UiIcon } from '../components/UiIcon';
import { saveAiFile, type SavableFile } from '../components/saveFile';
import './assistant.css';

/** Ficheiro criado pela IA: guarda/abre em qualquer navegador e nas apps (ver saveAiFile). */
function AiFile({ file, hint }: { file: SavableFile; hint: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <button type="button" className="agent-file" onClick={() => { setMsg(null); void saveAiFile(file).then(setMsg); }}>
        <span className="agent-file-ic"><UiIcon e="doc" size={18} /></span>
        <span><strong>{file.name}</strong><em>{hint}</em></span>
      </button>
      {msg ? <div className="banner danger" role="alert">{msg}</div> : null}
    </>
  );
}

/**
 * AGENTE IA do gestor, responsivo (estilos em assistant.css):
 *   • cabeçalho com «Nova conversa» e coluna central (utilizador à direita, agente à esquerda);
 *   • PAINEL DE ATIVIDADE em tempo real (cada ferramenta que o agente executa
 *     aparece ao vivo, com estado e resultado) — lateral no desktop, gaveta
 *     no telemóvel;
 *   • anexos: planilhas XLSX, PDFs, imagens geradas, guias (lightbox) e
 *     botões WhatsApp prontos a enviar;
 *   • chamada de voz com a voz feminina natural (Gemini TTS).
 */

interface Attachment { file?: { kind: string; name: string; base64: string; mime: string }; imageBase64?: string; guideUrl?: string; waLink?: string; navTo?: string; navLabel?: string; videoUrl?: string }

/** Abre uma secção do painel (o App só aceita as que o papel do utilizador pode ver). */
const goTo = (key: string) => window.dispatchEvent(new CustomEvent('nx:go', { detail: key }));
interface Turn { role: 'user' | 'assistant'; content: string; attachments?: Attachment[]; error?: boolean }
interface Step { tool: string; args?: Record<string, unknown>; summary?: string; done: boolean; atts?: Attachment[] }

const SUGGESTIONS: [string, string][] = [
  ['chart', 'Como estão as vendas desta semana?'],
  ['shield', 'Verifica se há indícios de roubo ou quebras este mês'],
  ['users', 'Quem é o funcionário com melhor desempenho?'],
  ['doc', 'Cria uma planilha com o top 10 de produtos do mês'],
  ['calculator', 'Há erros de cálculo ou diferenças nos fechos de caixa?'],
  ['box', 'Que produtos estão a acabar no stock?'],
];

/** O Super Admin pergunta pela plataforma, não por uma empresa. */
const SUGGESTIONS_PLATFORM: [string, string][] = [
  ['shield', 'O que precisa da minha atenção hoje?'],
  ['chart', 'Como está a receita das subscrições este ano?'],
  ['users', 'Que empresas terminam a subscrição nos próximos 15 dias?'],
  ['box', 'Há saques do LPS Kwanza fora do prazo?'],
  ['calculator', 'Que modelos de IA estão a responder e são gratuitos?'],
  ['doc', 'Resume a atividade das últimas 24 horas'],
];

const TOOL_LABEL: Record<string, string> = {
  analisar_vendas: 'A analisar as vendas', previsao_mes: 'A prever o mês', procurar_documento: 'A procurar o documento', procurar_ajuda: 'A consultar o manual', consultar_especialista: 'A pedir a um especialista',
  procurar_produto: 'A procurar o produto', encomendas_online: 'Encomendas', turnos_caixa: 'Turnos de caixa', promocoes_ativas: 'Promoções', contas_receber: 'Dívidas de clientes', abrir_pagina: 'A preparar a página', editar_produto: 'A editar o produto', eliminar_produto: 'Eliminar produto', cessar_funcionario: 'Cessar contrato', eliminar_funcionario: 'Eliminar funcionário', video_tutorial: 'Vídeo',
  resumo_plataforma: 'A ver a plataforma', procurar_empresas: 'Empresas', subscricoes: 'Subscrições', receita: 'Receita', suporte_site: 'Conversas do site', kwanza_resumo: 'LPS Kwanza', estado_ia: 'Estado da IA', versoes_apps: 'Versões das apps', atividade_recente: 'Atividade recente', aprovar_empresa: 'Aprovar empresa',
  resumo_vendas: 'A analisar vendas', top_produtos: 'Top produtos',
  desempenho_funcionarios: 'Desempenho dos funcionários', detetar_anomalias: 'Auditoria anti-fraude',
  stock_critico: 'Stock crítico', lucro_resumo: 'Lucro', gastos_resumo: 'Gastos',
  listar_funcionarios: 'Funcionários', listar_clientes: 'Clientes', mapa_iva: 'Mapa de IVA',
  atualizar_preco_produto: 'A alterar preço', criar_cliente: 'A criar cliente',
  criar_produto: 'A criar produto',
  criar_despesa: 'A registar despesa', ajustar_stock_minimo: 'Stock mínimo',
  criar_planilha: 'A criar planilha', criar_pdf: 'A criar PDF', criar_imagem: 'A gerar imagem',
  mostrar_guia: 'Guia visual', enviar_whatsapp: 'WhatsApp',
};

/** Nome do passo para a pessoa; os especialistas vêm como «area:ferramenta». */
const rotulo = (t: string) => { const [a, b] = t.split(':'); return TOOL_LABEL[b ?? a] ?? (b ?? a).replace(/_/g, ' '); };

const IconMic = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><line x1="12" y1="18" x2="12" y2="22" />
  </svg>
);
const IconPhone = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.6a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.5-1.2a2 2 0 0 1 2.1-.5c.8.3 1.7.6 2.6.7a2 2 0 0 1 1.7 2Z" />
  </svg>
);
const IconSend = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 14-7-4 14-3.5-5.5L5 12Z" /></svg>
);

/** Marca do assistente: duas estrelas cheias. */
const IconSpark = ({ size = 20 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M10 3.5c.9 4.6 2.9 6.6 7.5 7.5-4.6.9-6.6 2.9-7.5 7.5C9.1 13.9 7.1 11.9 2.5 11c4.6-.9 6.6-2.9 7.5-7.5zM18.5 14.5c.4 2.1 1.4 3.1 3.5 3.5-2.1.4-3.1 1.4-3.5 3.5-.4-2.1-1.4-3.1-3.5-3.5 2.1-.4 3.1-1.4 3.5-3.5z" /></svg>
);
const IconX = ({ size = 20 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
);
const IconNew = ({ size = 18 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M18.4 3.6a2 2 0 0 1 2.9 2.9L12.5 15.3 9 16l.7-3.5z" /></svg>
);

/** Na app do telemóvel a autorização é do Android, não do navegador. */
const inApp = (): boolean => !!(window as unknown as { Capacitor?: { isNativePlatform?(): boolean } }).Capacitor?.isNativePlatform?.();
interface MicNote { wait: boolean; title: string; text: string }
const micWait = (): MicNote => ({
  wait: true, title: 'Autoriza o microfone',
  text: inApp() ? 'Carrega em «Permitir» na pergunta que apareceu no ecrã.'
    : 'O navegador está à espera da tua resposta: carrega em «Permitir». Se não vires a pergunta, clica no ícone à esquerda do endereço, no cimo da página, e liga o Microfone.',
});
/** O que dizer (e fazer) quando o microfone não liga. */
const micFail = (p: MicProblem): MicNote => ({
  wait: false,
  ...(p === 'blocked' ? { title: 'O microfone está bloqueado', text: inApp()
    ? 'Abre as Definições do telemóvel › Aplicações › LPS Vendas › Permissões, permite o Microfone e tenta de novo.'
    : /Electron/i.test(navigator.userAgent)
      ? 'Abre as Definições do Windows › Privacidade › Microfone, permite que as aplicações o usem e tenta de novo.'
      : 'Clica no ícone à esquerda do endereço, no cimo da página, põe o Microfone em «Permitir» e tenta de novo.' }
    : p === 'missing' ? { title: 'Nenhum microfone encontrado', text: 'Liga um microfone ou uns auriculares a este aparelho e tenta de novo.' }
      : p === 'busy' ? { title: 'O microfone está ocupado', text: 'Outro programa está a usá-lo. Fecha chamadas ou gravações abertas e tenta de novo.' }
        : { title: 'O microfone não ligou', text: 'Tenta de novo. Se continuar, atualiza a página.' }),
});

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
/** Gravação máxima: ao fim deste tempo pára e envia sozinha. */
const MAX_REC_S = 120;

function stripForSpeech(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '').replace(/\*\*/g, '').trim();
}
function voiceError(e: unknown): string {
  return e instanceof ApiError ? e.message : 'Falha de voz. Tenta novamente.';
}

export function Assistant({ plataforma = false }: { plataforma?: boolean } = {}) {
  const online = useNetwork();
  const [name, setName] = useState('Assistente');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [callOpen, setCallOpen] = useState(false);
  const [actOpen, setActOpen] = useState(false); // gaveta de atividade (mobile)
  const [micMsg, setMicMsg] = useState<MicNote | null>(null);
  const [secs, setSecs] = useState(0);
  const [wave, setWave] = useState<number[]>([]);
  const [atEnd, setAtEnd] = useState(true);
  const recRef = useRef<Recorder | null>(null);
  /** Cada pedido de microfone tem o seu número: cancelar (ou sair da página) descarta o que chegar tarde. */
  const micSeq = useRef(0);
  const loaded = useRef(false);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  // Marca a página: o assistente ocupa o ecrã inteiro (sem a margem de 96 px dos
  // botões flutuantes nem o chat de suporte por cima da caixa de pergunta).
  // Classe e não `:has()` — o Safari anterior ao iOS 15.4 não o conhece.
  useEffect(() => {
    document.documentElement.classList.add('page-agent');
    return () => document.documentElement.classList.remove('page-agent');
  }, []);

  useEffect(() => {
    void (async () => {
      try { const g = await api.assistant.greeting(); setName(g.displayName); } catch { /* default */ }
      // MEMÓRIA: retoma a conversa anterior deste utilizador (guardada no servidor).
      try {
        const h = await api.assistant.history();
        if (h.length) setTurns(h.map((m) => ({ role: m.role, content: m.content })));
      } catch { /* sem histórico */ }
    })();
  }, []);

  const clearConversation = async () => {
    try { await api.assistant.clearHistory(); } catch { /* */ }
    setTurns([]); setSteps([]);
  };

  // A conversa guardada abre logo no fim; as mensagens novas deslizam.
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: loaded.current && !calm ? 'smooth' : 'auto' });
    if (turns.length) loaded.current = true;
  }, [turns, steps, busy]);

  // Janela redimensionada, teclado aberto ou aviso do microfone: quem estava no fim continua no fim.
  const atEndRef = useRef(true);
  atEndRef.current = atEnd;
  useEffect(() => {
    const el = scroller.current; if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { if (atEndRef.current && loaded.current) el.scrollTo({ top: el.scrollHeight }); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [online]);

  // Sem `field-sizing` (navegadores antigos) a caixa cresce com o texto por aqui.
  useEffect(() => {
    const t = box.current; if (!t || window.CSS?.supports?.('field-sizing', 'content')) return;
    t.style.height = 'auto'; t.style.height = `${Math.min(168, t.scrollHeight)}px`;
  }, [input, recording]);

  // Sair da página desliga o microfone.
  useEffect(() => () => { micSeq.current++; recRef.current?.cancel(); recRef.current = null; }, []);

  /** `base`: conversa a que a pergunta se junta (o «Tentar de novo» tira a pergunta e o erro anteriores). */
  const send = async (text: string, base: Turn[] = turns) => {
    const content = text.trim();
    if (!content || busy) return;
    const history = [
      ...base.filter((t) => !t.error).map((t) => ({ role: t.role, content: t.content })),
      { role: 'user' as const, content },
    ];
    setTurns([...base, { role: 'user', content }]);
    setInput('');
    setBusy(true);
    setSteps([]);
    const attachments: Attachment[] = [];
    let finalText = '';
    try {
      const stream = api.agentStream(history, (e: AgentEvent) => {
        if (e.type === 'step_start') setSteps((p) => [...p, { tool: e.tool ?? '?', args: e.args, done: false, atts: [] }]);
        else if (e.type === 'step_done') setSteps((p) => p.map((s, i) => (i === p.length - 1 && !s.done ? { ...s, done: true, summary: e.summary } : s)));
        else if (e.type === 'attachment') {
          const att = { file: e.file, imageBase64: e.imageBase64, guideUrl: e.guideUrl, waLink: e.waLink, navTo: e.navTo, navLabel: e.navLabel, videoUrl: e.videoUrl };
          attachments.push(att);
          // anexa o artefacto ao passo atual (ou cria um passo "artefacto" se não houver)
          setSteps((p) => {
            if (!p.length) return [{ tool: 'artefacto', done: true, atts: [att] }];
            return p.map((s, i) => (i === p.length - 1 ? { ...s, atts: [...(s.atts ?? []), att] } : s));
          });
        }
        else if (e.type === 'text') finalText = e.text ?? '';
        else if (e.type === 'error') { finalText = e.text ?? 'Falha no agente.'; }
      });
      await stream.done;
      setTurns((p) => [...p, { role: 'assistant', content: finalText || 'Feito.', attachments }]);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : '';
      const transient = /\b(503|429|500|502|504)\b|unavailable|overloaded|sobrecarregad|temporar/i.test(msg);
      setTurns((p) => [...p, {
        role: 'assistant', error: true,
        content: e instanceof ApiError && e.status === 400
          ? 'O agente precisa de um provedor de IA configurado (Super Admin → Inteligência Artificial).'
          : transient
            ? 'O serviço de IA está sobrecarregado neste momento. Espera uns segundos e tenta de novo. (Se acontecer muito, o Super Admin pode adicionar uma 2.ª chave de IA para alternância automática.)'
            : (msg || 'Não consegui responder agora. Tenta novamente.'),
      }]);
    } finally { setBusy(false); }
  };

  const startMic = async () => {
    if (busy || recRef.current) return;
    stopAudio();
    const my = ++micSeq.current;
    setMicMsg(null);
    try {
      const rec = await startRecording({
        onWaiting: () => { if (my === micSeq.current) setMicMsg(micWait()); },
        onLevel: (l) => { if (my === micSeq.current) setWave((w) => [...w.slice(-119), l]); },
      });
      if (my !== micSeq.current) { rec.cancel(); return; }
      recRef.current = rec; setMicMsg(null); setSecs(0); setWave([]); setRecording(true);
    } catch (e) {
      if (my === micSeq.current) setMicMsg(micFail(micProblem(e)));
    }
  };
  const cancelMic = () => {
    micSeq.current++; recRef.current?.cancel(); recRef.current = null; setRecording(false); setMicMsg(null);
  };
  const finishMic = async () => {
    const rec = recRef.current; recRef.current = null; micSeq.current++; setRecording(false);
    if (!rec) return;
    setBusy(true);
    try {
      const { base64, mimeType } = await rec.stop();
      const r = await api.assistant.stt(base64, mimeType);
      setBusy(false);
      if (r.text.trim()) await send(r.text.trim());
      else setMicMsg({ wait: false, title: 'Não ouvi nada', text: 'Fala mais perto do microfone e tenta de novo.' });
    } catch (e) {
      setBusy(false);
      setTurns((p) => [...p, { role: 'assistant', content: voiceError(e), error: true }]);
    }
  };
  const finishRef = useRef(finishMic);
  finishRef.current = finishMic;
  useEffect(() => {
    if (!recording) return undefined;
    const t0 = Date.now();
    const t = window.setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      setSecs(s);
      if (s >= MAX_REC_S) { window.clearInterval(t); void finishRef.current(); }
    }, 250);
    return () => window.clearInterval(t);
  }, [recording]);

  const voiceOk = micSupported();
  const empty = turns.length === 0;

  if (!online) return (
    <>
      <div className="content-head"><h2>Assistente IA</h2></div>
      <div className="card" style={{ display: 'flex' }}><NeedsNetwork what="O assistente de IA" /></div>
    </>
  );
  // Caixa de escrita: ao centro sem conversa, no fundo com conversa. A gravar, dá lugar ao som ao vivo.
  const composer = (
    <>
      {micMsg ? (
        <div className={`nxa-mic ${micMsg.wait ? 'wait' : 'bad'}`} role={micMsg.wait ? 'status' : 'alert'}>
          <span><IconMic size={19} /></span>
          <div><strong>{micMsg.title}</strong>{micMsg.text}</div>
          {micMsg.wait
            ? <button type="button" className="nxa-mic-x" onClick={cancelMic}>Cancelar</button>
            : <button type="button" className="nxa-mic-x" onClick={() => { unlockAudio(); void startMic(); }}>Tentar de novo</button>}
        </div>
      ) : null}
      {recording ? (
        <div className="nxa-box nxa-rec" role="group" aria-label="A gravar a tua voz">
          <button type="button" className="nxa-ic" onClick={cancelMic} aria-label="Cancelar gravação" title="Cancelar"><IconX /></button>
          <span className="nxa-rec-t">{clock(secs)}</span>
          <span className="nxa-wave" aria-hidden="true">{wave.map((l, i) => <i key={i} style={{ transform: `scaleY(${Math.max(0.1, l)})` }} />)}</span>
          <button type="button" className="nxa-ic send" onClick={() => void finishMic()} aria-label="Enviar o que disse" title="Enviar" autoFocus><IconSend /></button>
        </div>
      ) : (
        <form className="nxa-box" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
          <textarea
            ref={box}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault(); void send(input);
            }}
            aria-label={`Mensagem para ${name}`}
            placeholder="Escreve ou fala…"
            rows={1}
          />
          {voiceOk ? (
            <>
              <button type="button" className="nxa-ic" onClick={() => { unlockAudio(); void startMic(); }} disabled={busy} aria-label="Falar em vez de escrever" title="Falar"><IconMic size={20} /></button>
              <button type="button" className="nxa-ic" onClick={() => { cancelMic(); unlockAudio(); setCallOpen(true); }} aria-label="Chamada de voz" title="Chamada de voz"><IconPhone size={19} /></button>
            </>
          ) : null}
          <button type="submit" className="nxa-ic send" disabled={busy || !input.trim()} aria-label="Enviar" title="Enviar"><IconSend /></button>
        </form>
      )}
    </>
  );
  // Última resposta com erro: repete a pergunta sem a duplicar na conversa.
  const last = turns.length - 1;
  const asked = turns[last]?.error && turns[last - 1]?.role === 'user' ? turns[last - 1].content : null;
  const retry = asked && !busy ? () => void send(asked, turns.slice(0, last - 1)) : undefined;

  return (
    <div className={`agent nxa${steps.length ? ' has-steps' : ''}`}>
      <div className="agent-main">
        <header className="nxa-head">
          <span className="nxa-av"><IconSpark size={21} /></span>
          <div className="nxa-id">
            <strong>{name}</strong>
            <span className={busy ? 'busy' : undefined}>{busy ? 'A trabalhar…' : 'Pronto a ajudar'}</span>
          </div>
          {steps.length ? (
            <button type="button" className="nxa-hbtn only-mobile" onClick={() => setActOpen(true)} title="Atividade do assistente">
              <IconCpu size={18} /><em>Atividade</em><b>{steps.length}</b>
            </button>
          ) : null}
          {!empty ? (
            <button type="button" className="nxa-hbtn" onClick={() => void clearConversation()} disabled={busy} title="Apagar a memória e começar uma conversa nova"><IconNew /><em>Nova conversa</em></button>
          ) : null}
        </header>

        <div className="nxa-view">
          <div ref={scroller} className="nxa-scroll" onScroll={(e) => { const x = e.currentTarget; setAtEnd(x.scrollHeight - x.scrollTop - x.clientHeight < 160); }}>
            <div className="nxa-col">
              {empty ? (
                <div className="nxa-hero">
                  <div className="nxa-hero-t">
                    <span className="nxa-av"><IconSpark size={29} /></span>
                    <h2>Em que posso ajudar?</h2>
                    <p>Pergunta pelas vendas, stock, caixa ou funcionários. Também crio ficheiros e faço alterações por ti.</p>
                  </div>
                  <div>{composer}</div>
                  <div className="nxa-sugs">
                    {(plataforma ? SUGGESTIONS_PLATFORM : SUGGESTIONS).map(([ic, s]) => <button key={s} type="button" className="nxa-sug" onClick={() => void send(s)}><span><UiIcon e={ic} size={19} /></span><span>{s}</span></button>)}
                  </div>
                </div>
              ) : null}
              {turns.map((t, i) => <AgentTurn key={i} turn={t} onRetry={i === last ? retry : undefined} />)}
              {busy ? <LiveSteps steps={steps} /> : null}
            </div>
          </div>
          {!empty && !atEnd ? (
            <button type="button" className="nxa-down" aria-label="Ir para a última mensagem" title="Última mensagem" onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight })}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
            </button>
          ) : null}
        </div>

        {empty ? null : <div className="nxa-foot">{composer}</div>}
      </div>

      {/* CANVAS ao vivo: tudo o que o agente faz, em tempo real (desktop fixo · mobile gaveta) */}
      <aside className={`agent-activity${actOpen ? ' open' : ''}`}>
        <div className="agent-activity-head">
          <span className={`agent-activity-dot${busy ? ' live' : ''}`} />
          {busy ? 'A trabalhar ao vivo' : 'Atividade do agente'}
          {steps.length ? <span className="agent-activity-count">{steps.filter((s) => s.done).length}/{steps.length}</span> : null}
          <span className="spacer" />
          <button type="button" className="nxa-ic only-mobile" onClick={() => setActOpen(false)} aria-label="Fechar"><IconX /></button>
        </div>
        <div className="agent-activity-body">
          {steps.length === 0 ? (
            <div className="agent-canvas-empty">
              <div className="agent-canvas-empty-ic"><IconCpu size={26} /></div>
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>Aqui vês <strong>em tempo real</strong> tudo o que o assistente faz: cada análise, ficheiro, imagem ou alteração — passo a passo, com o resultado à vista.</p>
            </div>
          ) : null}
          {steps.map((s, i) => <ActivityCard key={i} step={s} running={busy && i === steps.length - 1 && !s.done} />)}
        </div>
      </aside>
      {callOpen ? <CallOverlay onClose={() => setCallOpen(false)} /> : null}
    </div>
  );
}

/** Passos ao vivo também na conversa (enquanto o agente trabalha). */
function LiveSteps({ steps }: { steps: Step[] }) {
  const cur = steps[steps.length - 1];
  return (
    <div className="nxa-live" role="status">
      <span className="nxa-av sm"><IconSpark size={16} /></span>
      <span className="nxa-dots" aria-hidden="true"><i /><i /><i /></span>
      <span>{cur ? `${rotulo(cur.tool)}${cur.done ? ' ✓' : '…'}` : 'A pensar…'}</span>
    </div>
  );
}

/**
 * CARTÃO de AÇÃO ao vivo (estilo "canvas"): mostra graficamente cada passo do
 * agente — ícone, estado (a correr / concluído), dados de entrada, resumo do
 * resultado e miniaturas dos artefactos gerados (imagem/guia/planilha/PDF).
 */
function ActivityCard({ step, running }: { step: Step; running: boolean }) {
  const [zoom, setZoom] = useState<string | null>(null);
  const label = rotulo(step.tool);
  const m = /^(\p{Emoji})\s*(.*)$/u.exec(label);
  const icon = m ? m[1] : null;
  const title = m ? m[2] : label;
  const atts = step.atts ?? [];
  return (
    <div className={`agent-card${step.done ? ' done' : ''}${running ? ' running' : ''}`}>
      <div className="agent-card-h">
        <span className="agent-card-ic">{icon}</span>
        <span className="agent-card-ttl">{title}</span>
        <span className="agent-card-st">{step.done ? '✓' : <span className="agent-spin" />}</span>
      </div>
      {running ? <div className="agent-card-bar"><span /></div> : null}
      {step.args && Object.keys(step.args).length ? (
        <div className="agent-card-args">
          {Object.entries(step.args).slice(0, 6).map(([k, v]) => (
            <span key={k} className="agent-chip"><em>{k}</em> {String(v).slice(0, 28)}</span>
          ))}
        </div>
      ) : null}
      {step.summary ? <div className="agent-card-sum">{step.summary.slice(0, 240)}</div> : null}
      {atts.length ? (
        <div className="agent-card-atts">
          {atts.map((a, i) => (
            <React.Fragment key={i}>
              {a.imageBase64 ? <img className="agent-thumb" src={`data:image/png;base64,${a.imageBase64}`} alt="Imagem gerada" onClick={() => setZoom(`data:image/png;base64,${a.imageBase64}`)} /> : null}
              {a.guideUrl ? <img className="agent-thumb" src={a.guideUrl} alt="Guia" onClick={() => setZoom(a.guideUrl!)} /> : null}
              {a.file ? <AiFile file={a.file} hint="Descarregar" /> : null}
              {a.waLink ? <a className="agent-wa" href={a.waLink} target="_blank" rel="noreferrer">Enviar no WhatsApp</a> : null}
              {a.navTo ? (
              <button type="button" className="agent-go" onClick={() => goTo(a.navTo!)}>
                <span>Abrir</span><strong>{a.navLabel ?? a.navTo}</strong><span aria-hidden="true">➜</span>
              </button>
            ) : null}
            </React.Fragment>
          ))}
        </div>
      ) : null}
      {zoom ? (
        <div className="sc-lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="ampliado" onClick={(e) => e.stopPropagation()} />
          <div className="sc-lightbox-hint">Toca fora da imagem para fechar</div>
        </div>
      ) : null}
    </div>
  );
}

function AgentTurn({ turn, onRetry }: { turn: Turn; onRetry?(): void }) {
  const [zoom, setZoom] = useState<string | null>(null);
  if (turn.role === 'user') {
    return <div className="nxa-user">{turn.content}</div>;
  }
  return (
    <div className={`nxa-ai${turn.error ? ' err' : ''}`}>
      <span className="nxa-av sm">{turn.error ? <UiIcon e="alert" size={16} /> : <IconSpark size={17} />}</span>
      <div className="nxa-ai-b">
        {renderRich(turn.content)}
        {onRetry ? <div><button type="button" className="nxa-retry" onClick={onRetry}>Tentar de novo</button></div> : null}
        {turn.attachments?.map((a, i) => (
          <div key={i} className="agent-attach">
            {a.file ? <AiFile file={a.file} hint="Descarregar" /> : null}
            {a.imageBase64 ? (
              <img className="agent-img" src={`data:image/png;base64,${a.imageBase64}`} alt="Imagem gerada" onClick={() => setZoom(`data:image/png;base64,${a.imageBase64}`)} />
            ) : null}
            {a.guideUrl ? (
              <img className="agent-img" src={a.guideUrl} alt="Guia do sistema" onClick={() => setZoom(a.guideUrl!)} />
            ) : null}
            {a.waLink ? (
              <a className="agent-wa" href={a.waLink} target="_blank" rel="noreferrer">Enviar no WhatsApp</a>
            ) : null}
            {a.navTo ? (
              <button type="button" className="agent-go" onClick={() => goTo(a.navTo!)}>
                <span>Abrir</span><strong>{a.navLabel ?? a.navTo}</strong><span aria-hidden="true">➜</span>
              </button>
            ) : null}
            {a.videoUrl ? <video className="agent-video" src={a.videoUrl} controls playsInline preload="metadata" aria-label="Vídeo tutorial" /> : null}
          </div>
        ))}
      </div>
      {zoom ? (
        <div className="sc-lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="ampliado" onClick={(e) => e.stopPropagation()} />
          <div className="sc-lightbox-hint">Toca fora da imagem para fechar</div>
        </div>
      ) : null}
    </div>
  );
}

/** Chamada de voz half-duplex — voz feminina natural (Gemini "Leda"). */
/**
 * Chamada de voz AO VIVO estilo ChatGPT: escuta contínua com deteção de fim de
 * fala (envia sozinho quando paras de falar), supressão de eco/ruído (filtra
 * vozes de fundo) e o assistente em pausa enquanto fala (não se ouve a si). Sem
 * botão de "enviar".
 */
function CallOverlay({ onClose }: { onClose(): void }) {
  const [displayName, setDisplayName] = useState('Assistente');
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<'connecting' | 'listening' | 'thinking' | 'speaking' | 'error'>('connecting');
  const [hearing, setHearing] = useState(false);
  const [level, setLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [transcript, setTranscript] = useState<{ who: 'you' | 'ai'; text: string }[]>([]);
  const engineRef = useRef<VoiceCall | null>(null);
  const busyRef = useRef(false);
  const mutedRef = useRef(false);
  const tr = useRef<HTMLDivElement | null>(null);
  /** Interromper a IA enquanto fala (toque no círculo central). */
  const interruptRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let alive = true;
    let turn = 0; // cada fala tem o seu número: uma resposta atrasada nunca toca por cima de uma nova
    const listen = () => { if (!alive) return; busyRef.current = false; setStatus('listening'); engineRef.current?.setBargeIn(false); engineRef.current?.setPaused(mutedRef.current); };
    /**
     * Fala a resposta com o microfone EM PAUSA: nas colunas do computador/telemóvel o microfone
     * apanhava a própria voz da IA e cortava-a logo no início (a voz «não saía»). Interrompe-se
     * tocando no círculo central.
     */
    const say = async (audio: { base64?: string | null; mimeType?: string | null } | null, text: string, my: number) => {
      if (!alive || my !== turn) return;
      setStatus('speaking');
      engineRef.current?.setBargeIn(false);
      engineRef.current?.setPaused(true);
      await speakReply(audio, text);
      if (alive && my === turn) listen();
    };

    const process = async (audio: { base64: string; mimeType: string }) => {
      if (!alive || busyRef.current) return;
      const my = ++turn;
      busyRef.current = true;
      engineRef.current?.setPaused(true);
      setHearing(false); setStatus('thinking'); setErr(null);
      try {
        // Nunca pede «repita» com o pedido ainda a correr (a IA podia fazer a ação duas vezes):
        // passados 20 s avisa que está a demorar e continua à espera da resposta, que é dita
        // quando chegar. Só um erro real do pedido volta a ouvir.
        // Limite final de 90 s (acima do tempo máximo do servidor): a chamada nunca fica presa.
        const slow = window.setTimeout(() => { if (alive && my === turn) setErr('A resposta está a demorar…'); }, 20_000);
        let cap = 0;
        const r = await Promise.race([
          api.assistant.voiceTurn(audio.base64, audio.mimeType),
          new Promise<never>((_, rej) => { cap = window.setTimeout(() => rej(new Error('Sem resposta do servidor.')), 90_000); }),
        ]).finally(() => { window.clearTimeout(slow); window.clearTimeout(cap); });
        if (!alive || my !== turn) return;
        setErr(null);
        setTranscript((p) => (r.userText ? [...p, { who: 'you' as const, text: r.userText }, { who: 'ai' as const, text: r.reply }] : [...p, { who: 'ai' as const, text: r.reply }]));
        await say({ base64: r.audioBase64, mimeType: r.mimeType }, r.spoken || stripForSpeech(r.reply), my);
      } catch (e) {
        if (!alive || my !== turn) return;
        setErr(e instanceof ApiError ? e.message : (e as Error)?.message === 'Sem resposta do servidor.' ? 'Sem resposta do servidor. Confirme no histórico antes de repetir o pedido.' : voiceError(e));
        listen();
      }
    };

    void (async () => {
      try {
        const s = await api.assistant.callSession();
        if (!alive) return;
        setDisplayName(s.displayName ?? 'Assistente');
        if (s.mode === 'unavailable') {
          setErr('A chamada por voz precisa de um provedor de IA configurado (Super Admin → Inteligência Artificial).');
          setStatus('error'); return;
        }
        if (s.greeting) setTranscript([{ who: 'ai', text: s.greeting }]);
        try {
          engineRef.current = await startVoiceCall({
            onUtterance: (a) => void process(a),
            onState: (st) => { if (alive) setHearing(st === 'recording'); },
            onLevel: (l) => { if (alive) setLevel(l); },
            onError: () => { /* silencioso */ },
            onWaiting: () => { if (alive) setErr(micWait().text); },
          });
          // Desligou enquanto o navegador pedia a autorização: não deixa o microfone ligado.
          if (!alive) { engineRef.current.stop(); engineRef.current = null; return; }
          setErr(null);
        } catch (e) {
          if (!alive) return;
          const m = micFail(micProblem(e));
          setErr(`${m.title}. ${m.text}`); setStatus('error'); return;
        }
        if (s.greeting) {
          busyRef.current = true;
          const my = ++turn;
          const g = await api.assistant.tts(s.greeting).catch(() => null);
          await say(g ? { base64: g.audioBase64, mimeType: g.mimeType } : null, s.greeting, my);
        } else listen();
      } catch (e) {
        if (!alive) return;
        setErr(e instanceof ApiError ? e.message : 'Não foi possível iniciar a chamada.'); setStatus('error');
      }
    })();
    interruptRef.current = () => { if (!alive) return; turn++; stopAudio(); listen(); };
    return () => { alive = false; stopAudio(); engineRef.current?.stop(); engineRef.current = null; };
  }, []);

  useEffect(() => { tr.current?.scrollTo({ top: tr.current.scrollHeight }); }, [transcript, status]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const toggleMute = () => {
    const m = !muted; setMuted(m); mutedRef.current = m;
    if (m) engineRef.current?.setPaused(true);
    else engineRef.current?.setPaused(busyRef.current || status === 'speaking');
  };

  const label = status === 'connecting' ? 'A ligar…'
    : status === 'speaking' ? 'A falar…'
    : status === 'thinking' ? 'A pensar…'
    : status === 'error' ? 'Indisponível'
    : muted ? 'Microfone desligado'
    : hearing ? 'A ouvir…'
    : 'À escuta — pode falar';

  const scale = 1 + (status === 'listening' && !muted ? Math.min(0.22, level * 0.22) : status === 'speaking' ? 0.08 : 0);

  return (
    <div className={`nxc ${status}`} role="dialog" aria-modal="true" aria-label={`Chamada com ${displayName}`}>
      <div>
        <h3>{displayName}</h3>
        <div className="nxc-st" role="status">{label}</div>
      </div>
      {/* Reage ao nível da voz; enquanto a IA fala, um toque interrompe-a. */}
      <div className="nxc-orb">
        <button type="button" onClick={() => interruptRef.current()} disabled={status !== 'speaking'} style={{ transform: `scale(${scale})` }}
          aria-label={status === 'speaking' ? 'Interromper' : undefined} aria-hidden={status === 'speaking' ? undefined : true} title={status === 'speaking' ? 'Interromper' : undefined}>
          <IconSpark size={58} />
        </button>
      </div>
      {err ? <div className="nxc-err" role="alert">{err}</div> : null}
      <div ref={tr} className="nxc-log">
        {transcript.map((t, i) => <div key={i} className={t.who}>{t.text}</div>)}
      </div>
      <div className="nxc-btns">
        <button type="button" className={muted ? 'off' : undefined} onClick={toggleMute} disabled={status === 'connecting' || status === 'error'}>
          <span><IconMic size={25} /></span><span>{muted ? 'Ligar microfone' : 'Silenciar'}</span>
        </button>
        <button type="button" className="end" onClick={onClose} autoFocus><span><IconPhone size={26} /></span><span>Desligar</span></button>
      </div>
    </div>
  );
}

function renderRich(text: string): React.ReactNode {
  const clean = text.replace(/```(chart|image)\s*\n[\s\S]*?```/g, '').trim();
  // Caminho com setas, passos numerados, resultado/dica e tabelas (design profissional).
  return <RichAnswer text={clean} />;
}

