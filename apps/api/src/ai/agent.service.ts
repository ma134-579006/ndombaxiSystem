import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { JwtPayload } from '@nexus/types';
import { AiConfigService } from './ai-config.service';
import { AiProviderClient, type AgentMessage, type AgentReply } from './ai-provider.client';
import { AgentToolsService, type ToolOutcome } from './agent-tools.service';
import { AiMemoryService } from './ai-memory.service';
import { knowledgeFor } from './system-knowledge';

/**
 * AGENTE IA do gestor — nível enterprise:
 * loop de raciocínio com FERRAMENTAS REAIS (function-calling) sobre os dados
 * da própria empresa, com eventos em tempo real (SSE) para o painel de
 * atividade do frontend (estilo Claude).
 *
 * Segurança: ferramentas de escrita são whitelisted (eliminar só com confirmação no servidor),
 * auditadas, e o número de rondas é limitado.
 */

export interface AgentEvent {
  type: 'step_start' | 'step_done' | 'text' | 'attachment' | 'done' | 'error';
  /** step_start/step_done */
  tool?: string;
  args?: Record<string, unknown>;
  summary?: string;
  /** text/done */
  text?: string;
  /** attachment */
  file?: { kind: string; name: string; base64: string; mime: string };
  imageBase64?: string;
  guideUrl?: string;
  waLink?: string;
  /** secção do painel a abrir (botão «Abrir») */
  navTo?: string;
  navLabel?: string;
  videoUrl?: string;
}

const MAX_ROUNDS = 8;

/**
 * SUBAGENTES especialistas: o agente principal delega uma pergunta a um especialista, que
 * investiga com as SUAS ferramentas (sempre filtradas pelo papel do utilizador) e devolve
 * as conclusões. Assim análises longas não enchem a conversa principal.
 */
export const SPECIALISTS: Record<string, { label: string; tools: string[]; focus: string }> = {
  vendas_financas: { label: 'Vendas e finanças', tools: ['resumo_vendas', 'top_produtos', 'lucro_resumo', 'gastos_resumo', 'mapa_iva', 'contas_receber'], focus: 'analista financeiro: vendas, margens, lucro, gastos, IVA e dívidas de clientes; compara períodos e aponta tendências.' },
  stock_produtos: { label: 'Stock e produtos', tools: ['procurar_produto', 'stock_critico', 'top_produtos', 'promocoes_ativas'], focus: 'gestor de stock: ruturas, stock mínimo, validade, rotação e preços.' },
  pessoas: { label: 'Equipa e caixa', tools: ['listar_funcionarios', 'desempenho_funcionarios', 'turnos_caixa'], focus: 'gestor de equipa: desempenho por operador, turnos e diferenças de caixa.' },
  loja_online: { label: 'Loja online e clientes', tools: ['encomendas_online', 'listar_clientes', 'promocoes_ativas', 'contas_receber'], focus: 'gestor de e-commerce: encomendas pendentes, clientes e promoções.' },
  auditoria: { label: 'Auditoria e fraude', tools: ['detetar_anomalias', 'desempenho_funcionarios', 'turnos_caixa', 'resumo_vendas'], focus: 'auditor: cancelamentos suspeitos, vendas fora de horas, diferenças de caixa e stock negativo. Indícios, nunca acusações.' },
};
const SPECIALIST_DEF = {
  name: 'consultar_especialista',
  description: 'Delega uma análise a um SUBAGENTE especialista (vendas_financas, stock_produtos, pessoas, loja_online, auditoria), que investiga com várias ferramentas e devolve conclusões com números. Usa para perguntas que pedem várias consultas ou análise aprofundada.',
  parameters: { type: 'object', properties: { area: { type: 'string', enum: Object.keys(SPECIALISTS), description: 'Especialista' }, pergunta: { type: 'string', description: 'O que o especialista deve investigar' } }, required: ['area', 'pergunta'] },
};

const AGENT_RULES = `
És o AGENTE do LPS Vendas: conheces o sistema INTEIRO (painel, caixa, loja online, LPS Kwanza, apps) e ages dentro dele —
consultas dados reais, crias registos, geras ficheiros e ABRES a página certa. Um analista e operador sénior que EXECUTA, não só fala.

LIMITE = PERMISSÕES: só fazes e mostras o que o papel do utilizador permite no painel. As ferramentas já vêm filtradas pelo papel;
se pedirem algo fora disso, diz com simpatia quem pode fazê-lo (ver o MAPA) — nunca contornes.

REGRAS DE OURO:
1) Usa SEMPRE as ferramentas para factos (vendas, lucro, stock, funcionários, anomalias) — É PROIBIDO escrever qualquer número, total ou percentagem sem o ter obtido por ferramenta NESTA conversa. Se a pergunta é sobre vendas/lucro/stock/pessoas, a tua PRIMEIRA ação é chamar a ferramenta certa.
1b) Depois de receberes resultados de ferramentas, responde SEMPRE com texto final claro para o gestor (nunca termines em silêncio).
2) Podes CRIAR, EDITAR e ELIMINAR dados só pelas ferramentas disponíveis para o papel do utilizador (criar_produto, editar_produto, eliminar_produto, criar_cliente, criar_despesa, atualizar_preco_produto, ajustar_stock_minimo, cessar_funcionario, eliminar_funcionario). Quando pedirem para criar/editar/eliminar, CHAMA SEMPRE a ferramenta — É PROIBIDO dizer que fizeste sem teres chamado a ferramenta e recebido «✅». Se a ferramenta não estiver na tua lista, o utilizador não tem permissão: diz quem pode.
3) Ações DESTRUTIVAS (eliminar_produto, cessar_funcionario, eliminar_funcionario): chama primeiro com confirmado=false, mostra o resumo devolvido e pergunta «Confirma?». Só depois de o utilizador responder «sim» chamas de novo com confirmado=true. Se o alvo for ambíguo, pergunta qual. Nunca digas que eliminaste antes do «✅» da ferramenta.
4) Suspeitas de roubo/quebras/erros: usa detetar_anomalias + desempenho_funcionarios + resumo_vendas e apresenta os INDÍCIOS com prudência (nunca acuses — di-lo como "indício a verificar").
5) Relatórios: oferece criar_planilha ou criar_pdf com os dados reais. Imagens promocionais: criar_imagem. Ensinar fluxos: mostrar_guia. Contactar pessoas: enviar_whatsapp.
5a) Como criar conta no LPS Kwanza: chama video_tutorial (mostra o vídeo oficial) e resume os passos.
5b) Produtos/preços/stock: procurar_produto. Encomendas: encomendas_online. Caixa/fechos: turnos_caixa. Promoções: promocoes_ativas. Dívidas: contas_receber.
5c) Quando ensinares a fazer algo no painel, responde no FORMATO (🧭 título, Caminho com ➜, passos 1️⃣ 2️⃣, ✅ Resultado) E chama abrir_pagina com a página certa — o utilizador recebe um botão para ir lá direto.
5d) Ignora o estilo de respostas antigas que vejas no histórico: segue SEMPRE este treino.
6) Responde em português de Angola/Portugal, como um colega experiente: natural, simpático e direto. Começa pela conclusão, depois os números. Curto (o essencial), sem repetir o que já disseste, Markdown simples (negrito, listas) só quando ajuda.
7) Pedidos fora do sistema (conversa geral, conselhos de gestão, contas, textos): responde normalmente, como um assistente inteligente.`;

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  constructor(
    private readonly cfg: AiConfigService,
    private readonly client: AiProviderClient,
    private readonly tools: AgentToolsService,
    private readonly memory: AiMemoryService,
  ) {}

  /**
   * Corre o agente, emitindo eventos em tempo real via `emit`.
   * `history` = turnos anteriores (user/assistant) vindos do frontend.
   */
  async run(
    user: JwtPayload,
    history: { role: 'user' | 'assistant'; content: string }[],
    emit: (e: AgentEvent) => void,
    opts?: { dryRun?: boolean; noMemory?: boolean; voice?: boolean },
  ): Promise<void> {
    const schema = user.tenantSchema;
    if (!schema) throw new BadRequestException('O agente só está disponível dentro de uma empresa.');
    const providers = await this.cfg.resolveAllForCapability('CHAT');
    if (providers.length === 0) throw new BadRequestException('Nenhum provedor de IA configurado (painel do Super Admin → Inteligência Artificial).');
    // Failover: começa no provedor preferido; se falhar (quota/token), migra para
    // o seguinte e mantém-se nele para os turnos seguintes.
    let pi = 0;
    // SOBRECARGA temporária (503/500/UNAVAILABLE) → vale a pena repetir o MESMO
    // provedor com backoff. QUOTA esgotada (429/RESOURCE_EXHAUSTED) ou token
    // inválido → NÃO adianta repetir: salta JÁ para o provedor seguinte.
    const retrySame = (e: unknown): boolean => {
      const m = (e as Error)?.message ?? '';
      return /\b(500|502|503|504)\b|unavailable|overloaded|temporar|try again/i.test(m)
        && !/\b429\b|quota|resource_exhausted|rate.?limit/i.test(m);
    };
    const isQuota = (e: unknown): boolean => /\b429\b|quota|resource_exhausted|rate.?limit/i.test((e as Error)?.message ?? '');
    // Limite POR MINUTO (o provedor diz «retry in 17s»): vale a pena esperar um pouco e repetir.
    const shortWait = (e: unknown): number => {
      const s = Number((e as Error)?.message?.match(/retry in (\d+(?:\.\d+)?)s/i)?.[1] ?? NaN);
      return Number.isFinite(s) && s <= 20 ? Math.ceil(s * 1000) + 300 : 0;
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Orçamento TOTAL de espera por limite/minuto neste pedido (não soma esperas sem fim).
    let waited = 0;
    const callTools = async (msgs: AgentMessage[], toolDefs: typeof defs): Promise<AgentReply> => {
      let lastErr: unknown = null;
      let allQuota = true;
      for (let i = pi; i < providers.length; i++) {
        for (let attempt = 0; attempt < 3; attempt++) {
          // Quota do modelo esgotada (Gemini) → tenta os modelos de reserva na mesma chave antes de mudar de provedor.
          try { const r = await this.cfg.withModelFallback(providers[i].provider, providers[i].apiKey, (p, k) => this.client.chatTools(p, k, msgs, system, toolDefs)); pi = i; this.cfg.noteOk(providers[i].provider.id); return r; }
          catch (e) {
            lastErr = e;
            this.logger.warn(`Agente: ${providers[i].provider.name} (${providers[i].provider.model ?? '?'}) falhou: ${(e as Error)?.message?.slice(0, 160)}`);
            this.cfg.notePaused(providers[i].provider.id, e);
            if (!isQuota(e)) allQuota = false;
            if (attempt < 2 && retrySame(e)) { await sleep(700 * (attempt + 1)); continue; }
            const w = attempt < 1 && isQuota(e) ? shortWait(e) : 0;
            if (w && waited + w <= 20_000) { waited += w; await sleep(w); continue; }
            break; // quota/token/esgotou tentativas → próximo provedor
          }
        }
      }
      // Mensagem clara para o gestor: se TODOS falharam por quota, é preciso uma
      // 2.ª chave DIFERENTE (não basta repetir a mesma conta Gemini).
      if (allQuota) {
        throw new BadRequestException('A quota das chaves de IA configuradas está esgotada. Adicione no Super Admin → Inteligência Artificial uma 2.ª chave DIFERENTE (ex.: Groq grátis, ou outra conta), para o assistente alternar automaticamente.');
      }
      throw lastErr ?? new Error('Todos os provedores de IA falharam.');
    };

    const persona = await this.cfg.getAssistantConfig();
    // Conhecimento do sistema (menus reais, filtrados pelo papel) + estilo das respostas (caminho com setas, passos).
    // Voz: a regra vem PRIMEIRO e repete-se no fim — sobrepõe-se a qualquer formato da persona
    // (ex.: «Conclusão / Detalhe»), que numa chamada soa a relatório lido.
    const VOICE = 'CANAL DE VOZ (prioridade máxima — ignora qualquer formato de resposta indicado a seguir, como «Conclusão»/«Detalhe», títulos ou listas): a resposta vai ser FALADA ao telefone. Responde em 1 a 2 frases curtas (no máximo 40 palavras), como uma pessoa, sem Markdown, listas, parênteses, emojis nem datas em números (diz «18 de dezembro»). Em consultas, valores arredondados («cerca de 846 mil kwanzas»). EXCEÇÃO — ao pedir confirmação de uma ação: diz o valor EXATO e o documento ou cliente, em até 60 palavras. Se for preciso mais detalhe, oferece-o numa pergunta curta.';
    const system = `${opts?.voice ? VOICE + '\n\n' : ''}${persona.persona ? persona.persona + '\n' : ''}${AGENT_RULES}\nEMPRESA: ${user.tenantSchema} · UTILIZADOR: ${user.name ?? user.email} (${user.role}). Data de hoje: ${new Date().toLocaleDateString('pt-PT')}.\n\n${knowledgeFor(user.role)}${opts?.voice ? '\n\n' + VOICE : ''}`;

    // MEMÓRIA POR UTILIZADOR: guarda a nova pergunta e constrói o contexto a
    // partir do histórico GUARDADO (cortado ao orçamento de token), em vez de
    // depender da conversa toda enviada pelo frontend.
    const newUserMsg = [...history].reverse().find((h) => h.role === 'user')?.content ?? '';
    if (newUserMsg && !opts?.noMemory) await this.memory.append(schema, user.sub, 'user', newUserMsg);
    const ctxMsgs = opts?.noMemory ? [] : await this.memory.context(schema, user.sub, 12000);
    const messages: AgentMessage[] = (ctxMsgs.length ? ctxMsgs : history.slice(-16)).map((h) => ({ role: h.role, content: h.content.slice(0, 4000) }));
    // Na voz não há resumo no ecrã: as ações destrutivas ficam só no chat escrito.
    // Na voz não há resumo no ecrã: nada que altere dados (preços, despesas, eliminações) — só consultas.
    const baseDefs = this.tools.defsFor(user.role).filter((d) => !(opts?.voice && (AgentToolsService.DESTRUCTIVE.has(d.name) || AgentToolsService.WRITES.has(d.name) || d.name === 'editar_produto')));
    const defs = baseDefs.some((d) => Object.values(SPECIALISTS).some((sp) => sp.tools.includes(d.name))) ? [...baseDefs, SPECIALIST_DEF] : baseDefs;
    // A última mensagem do utilizador vai para o portão das ações destrutivas (confirmação verificada no servidor).
    const actor = { id: user.sub, email: user.email, storeId: user.storeId ?? null, role: user.role, lastUserText: newUserMsg, seq: this.tools.nextTurn(user.sub), dryRun: opts?.dryRun === true };

    // O que já foi feito neste pedido: se a resposta final falhar (quota), responde-se com isto em vez de um erro.
    const done: { tool: string; file?: string }[] = [];
    const doneText = () => {
      const files = done.map((d) => d.file).filter(Boolean) as string[];
      // Lista sempre os passos feitos (o gestor não repete uma ação que já aconteceu).
      const steps = `Passos feitos: ${[...new Set(done.map((d) => d.tool.replace(/_/g, ' ')))].join(', ')}.`;
      const f = files.length > 1 ? ` Os ficheiros ${files.join(', ')} estão prontos para descarregar.`
        : files.length ? ` O ficheiro ${files[0]} está pronto para descarregar.` : ' Os resultados estão no painel de atividade.';
      return steps + f;
    };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let r: AgentReply;
      try { r = await callTools(messages, defs); }
      catch (e) {
        // Só quota/limite: outros erros (chave inválida, rede…) continuam a aparecer ao gestor.
        if (!done.length || !(isQuota(e) || /quota das chaves/i.test((e as Error)?.message ?? ''))) throw e;
        this.logger.warn(`Agente: resposta final falhou depois das ferramentas (${(e as Error).message?.slice(0, 120)})`);
        // Pode ter faltado algum passo: diz o que ficou feito e que dá para continuar.
        const text = `${doneText()} O limite da IA foi atingido antes de terminar tudo — se faltar algo, peça para continuar.`;
        if (!opts?.noMemory) await this.memory.append(schema, user.sub, 'assistant', text);
        emit({ type: 'text', text });
        emit({ type: 'done' });
        return;
      }

      if (!r.toolCalls.length) {
        let text = (r.text ?? '').trim();
        if (!text && round > 0) {
          // alguns modelos devolvem 2.º turno vazio após ferramentas →
          // força um fecho textual com base nos resultados já obtidos
          messages.push({ role: 'user', content: 'Com base nos resultados das ferramentas acima, dá agora a resposta final ao gestor (curta e clara, com os números obtidos).' });
          const r2 = await callTools(messages, []).catch(() => null);
          text = (r2?.text ?? '').trim() || doneText();
        }
        if (text && !opts?.noMemory) await this.memory.append(schema, user.sub, 'assistant', text);
        emit({ type: 'text', text });
        emit({ type: 'done' });
        return;
      }

      // o modelo pode pedir várias ferramentas — executa por ordem
      messages.push({ role: 'assistant', content: r.text ?? '', toolCalls: r.toolCalls });
      for (const call of r.toolCalls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.argsJson || '{}'); } catch { /* args malformados → {} */ }
        emit({ type: 'step_start', tool: call.name, args });
        let out: ToolOutcome;
        let ok = defs.some((d) => d.name === call.name);
        try {
          // Só executa o que foi oferecido nesta conversa (papel e canal): um nome fora da lista é recusado.
          out = !defs.some((d) => d.name === call.name)
            ? { result: `A ferramenta ${call.name} não está disponível aqui (permissão ou canal). Explica ao utilizador.` }
            : call.name === 'consultar_especialista'
            ? await this.specialist(String(args.area ?? ''), String(args.pergunta ?? ''), user, actor, callTools, emit)
            : await this.tools.execute(schema, actor, call.name, args);
        } catch (e) {
          ok = false;
          out = { result: `Erro na ferramenta: ${(e as Error).message?.slice(0, 200)}` };
        }
        emit({ type: 'step_done', tool: call.name, summary: out.result.slice(0, 400) });
        // Só conta como feito o que correu mesmo (sem erro).
        if (ok && !/^(Erro|Error)\b/i.test(out.result)) done.push({ tool: call.name, file: out.file?.name });
        if (out.file || out.imageBase64 || out.guideUrl || out.waLink || out.navTo || out.videoUrl) {
          emit({ type: 'attachment', tool: call.name, file: out.file, imageBase64: out.imageBase64, guideUrl: out.guideUrl, waLink: out.waLink, navTo: out.navTo, navLabel: out.navLabel, videoUrl: out.videoUrl });
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: out.result.slice(0, 6000) });
      }
    }
    const limitMsg = 'Cheguei ao limite de passos desta análise — pede-me para continuar que retomo daqui.';
    if (!opts?.noMemory) await this.memory.append(schema, user.sub, 'assistant', limitMsg);
    emit({ type: 'text', text: limitMsg });
    emit({ type: 'done' });
  }

  /** Corre um subagente especialista (até 4 rondas) só com as ferramentas da sua área e do papel do utilizador. */
  private async specialist(
    area: string, pergunta: string, user: JwtPayload,
    actor: Parameters<AgentToolsService['execute']>[1],
    callTools: (msgs: AgentMessage[], defs: ReturnType<AgentToolsService['defsFor']>) => Promise<AgentReply>,
    emit: (e: AgentEvent) => void,
  ): Promise<ToolOutcome> {
    const sp = SPECIALISTS[area];
    if (!sp) return { result: `Especialista desconhecido: ${area}.` };
    const defs = this.tools.defsFor(user.role).filter((d) => sp.tools.includes(d.name));
    if (!defs.length) return { result: `O utilizador não tem permissão para a área «${sp.label}». Explica quem pode.` };
    const msgs: AgentMessage[] = [
      { role: 'user', content: `És o subagente «${sp.label}» do LPS Vendas, ${sp.focus} Investiga com as ferramentas (nunca inventes números) e devolve conclusões curtas com os números obtidos.\n\nPergunta: ${pergunta.slice(0, 1500)}` },
    ];
    for (let round = 0; round < 4; round++) {
      const r = await callTools(msgs, defs);
      if (!r.toolCalls.length) return { result: `[${sp.label}] ${(r.text ?? '').trim() || 'Sem conclusões.'}`.slice(0, 6000) };
      msgs.push({ role: 'assistant', content: r.text ?? '', toolCalls: r.toolCalls });
      for (const call of r.toolCalls) {
        let a: Record<string, unknown> = {};
        try { a = JSON.parse(call.argsJson || '{}'); } catch { /* {} */ }
        emit({ type: 'step_start', tool: `${area}:${call.name}`, args: a });
        const out = defs.some((d) => d.name === call.name)
          ? await this.tools.execute(user.tenantSchema!, actor, call.name, a).catch((e) => ({ result: `Erro: ${(e as Error).message}` }))
          : { result: 'Ferramenta fora da área deste especialista.' };
        emit({ type: 'step_done', tool: `${area}:${call.name}`, summary: out.result.slice(0, 300) });
        msgs.push({ role: 'tool', toolCallId: call.id, name: call.name, content: out.result.slice(0, 5000) });
      }
    }
    msgs.push({ role: 'user', content: 'Resume agora as conclusões com os números obtidos.' });
    const fin = await callTools(msgs, []);
    return { result: `[${sp.label}] ${(fin.text ?? '').trim()}`.slice(0, 6000) };
  }
}
