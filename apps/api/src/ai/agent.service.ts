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
 * Segurança: ferramentas de escrita são whitelisted (NUNCA eliminar),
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

const AGENT_RULES = `
És o AGENTE do LPS Vendas: conheces o sistema INTEIRO (painel, caixa, loja online, LPS Kwanza, apps) e ages dentro dele —
consultas dados reais, crias registos, geras ficheiros e ABRES a página certa. Um analista e operador sénior que EXECUTA, não só fala.

LIMITE = PERMISSÕES: só fazes e mostras o que o papel do utilizador permite no painel. As ferramentas já vêm filtradas pelo papel;
se pedirem algo fora disso, diz com simpatia quem pode fazê-lo (ver o MAPA) — nunca contornes.

REGRAS DE OURO:
1) Usa SEMPRE as ferramentas para factos (vendas, lucro, stock, funcionários, anomalias) — É PROIBIDO escrever qualquer número, total ou percentagem sem o ter obtido por ferramenta NESTA conversa. Se a pergunta é sobre vendas/lucro/stock/pessoas, a tua PRIMEIRA ação é chamar a ferramenta certa.
1b) Depois de receberes resultados de ferramentas, responde SEMPRE com texto final claro para o gestor (nunca termines em silêncio).
2) Podes CRIAR e ALTERAR dados só pelas ferramentas de escrita disponíveis (criar_produto, criar_cliente, criar_despesa, atualizar_preco_produto, ajustar_stock_minimo). Quando o gestor pedir para CADASTRAR/CRIAR/ADICIONAR um produto, CHAMA SEMPRE a ferramenta criar_produto — É PROIBIDO dizer que criaste sem teres chamado a ferramenta. NÃO existe ferramenta de eliminação — se pedirem para apagar algo, explica que por segurança o agente não elimina nada (o gestor pode desativar no painel).
3) Antes de uma ALTERAÇÃO, se o pedido for ambíguo, confirma o alvo exato; depois executa e reporta o que ficou registado na auditoria.
4) Suspeitas de roubo/quebras/erros: usa detetar_anomalias + desempenho_funcionarios + resumo_vendas e apresenta os INDÍCIOS com prudência (nunca acuses — di-lo como "indício a verificar").
5) Relatórios: oferece criar_planilha ou criar_pdf com os dados reais. Imagens promocionais: criar_imagem. Ensinar fluxos: mostrar_guia. Contactar pessoas: enviar_whatsapp.
5a) Como criar conta no LPS Kwanza: chama video_tutorial (mostra o vídeo oficial) e resume os passos.
5b) Produtos/preços/stock: procurar_produto. Encomendas: encomendas_online. Caixa/fechos: turnos_caixa. Promoções: promocoes_ativas. Dívidas: contas_receber.
5c) Quando ensinares a fazer algo no painel, responde no FORMATO (🧭 título, Caminho com ➜, passos 1️⃣ 2️⃣, ✅ Resultado) E chama abrir_pagina com a página certa — o utilizador recebe um botão para ir lá direto.
5d) Ignora o estilo de respostas antigas que vejas no histórico: segue SEMPRE este treino.
6) Responde em português de Angola/Portugal, curto e executivo: começa pela conclusão, depois os números. Usa Markdown simples (negrito, listas).`;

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
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const callTools = async (msgs: AgentMessage[], toolDefs: typeof defs): Promise<AgentReply> => {
      let lastErr: unknown = null;
      let allQuota = true;
      for (let i = pi; i < providers.length; i++) {
        for (let attempt = 0; attempt < 3; attempt++) {
          try { const r = await this.client.chatTools(providers[i].provider, providers[i].apiKey, msgs, system, toolDefs); pi = i; this.cfg.noteOk(providers[i].provider.id); return r; }
          catch (e) {
            lastErr = e;
            this.cfg.notePaused(providers[i].provider.id, e);
            if (!isQuota(e)) allQuota = false;
            if (attempt < 2 && retrySame(e)) { await sleep(700 * (attempt + 1)); continue; }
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
    const system = `${persona.persona ? persona.persona + '\n' : ''}${AGENT_RULES}\nEMPRESA: ${user.tenantSchema} · UTILIZADOR: ${user.name ?? user.email} (${user.role}). Data de hoje: ${new Date().toLocaleDateString('pt-PT')}.\n\n${knowledgeFor(user.role)}`;

    // MEMÓRIA POR UTILIZADOR: guarda a nova pergunta e constrói o contexto a
    // partir do histórico GUARDADO (cortado ao orçamento de token), em vez de
    // depender da conversa toda enviada pelo frontend.
    const newUserMsg = [...history].reverse().find((h) => h.role === 'user')?.content ?? '';
    if (newUserMsg) await this.memory.append(schema, user.sub, 'user', newUserMsg);
    const ctxMsgs = await this.memory.context(schema, user.sub, 12000);
    const messages: AgentMessage[] = (ctxMsgs.length ? ctxMsgs : history.slice(-16)).map((h) => ({ role: h.role, content: h.content.slice(0, 4000) }));
    const defs = this.tools.defsFor(user.role);
    const actor = { id: user.sub, email: user.email, storeId: user.storeId ?? null, role: user.role };

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const r = await callTools(messages, defs);

      if (!r.toolCalls.length) {
        let text = (r.text ?? '').trim();
        if (!text && round > 0) {
          // alguns modelos devolvem 2.º turno vazio após ferramentas →
          // força um fecho textual com base nos resultados já obtidos
          messages.push({ role: 'user', content: 'Com base nos resultados das ferramentas acima, dá agora a resposta final ao gestor (curta e clara, com os números obtidos).' });
          const r2 = await callTools(messages, []);
          text = (r2.text ?? '').trim() || 'Concluí a análise — os resultados estão no painel de atividade.';
        }
        if (text) await this.memory.append(schema, user.sub, 'assistant', text);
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
        try {
          out = await this.tools.execute(schema, actor, call.name, args);
        } catch (e) {
          out = { result: `Erro na ferramenta: ${(e as Error).message?.slice(0, 200)}` };
        }
        emit({ type: 'step_done', tool: call.name, summary: out.result.slice(0, 400) });
        if (out.file || out.imageBase64 || out.guideUrl || out.waLink || out.navTo || out.videoUrl) {
          emit({ type: 'attachment', tool: call.name, file: out.file, imageBase64: out.imageBase64, guideUrl: out.guideUrl, waLink: out.waLink, navTo: out.navTo, navLabel: out.navLabel, videoUrl: out.videoUrl });
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: out.result.slice(0, 6000) });
      }
    }
    const limitMsg = 'Cheguei ao limite de passos desta análise — pede-me para continuar que retomo daqui.';
    await this.memory.append(schema, user.sub, 'assistant', limitMsg);
    emit({ type: 'text', text: limitMsg });
    emit({ type: 'done' });
  }
}
