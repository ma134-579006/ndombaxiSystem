import { Body, Controller, Get, Logger, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AgentService } from './agent.service';
import { AgentEvalService } from './agent-eval.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { conversational } from '../common/plain-text';
import { Role } from '../rbac/roles.enum';
import { AssistantService } from './assistant.service';
import { AiMemoryService } from './ai-memory.service';
import { ChatDto, ImageDto, SttDto, TtsDto } from './dto/chat.dto';

/**
 * Assistente OpenManus para utilizadores das empresas (§ Fase 7).
 * Profissional e humano: chat (Markdown com emojis/tabelas/gráficos/imagens),
 * voz (TTS/STT) e sessão de chamada. Os provedores reais são os que o Super
 * Admin configurou no painel.
 */
@ApiTags('ai-assistant')
@ApiBearerAuth()
@Controller('ai')
export class AiController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly agent: AgentService,
    private readonly memory: AiMemoryService,
    private readonly evals: AgentEvalService,
  ) {}

  /**
   * EXAME DA IA (simulação: nada é gravado nem enviado): cenários reais com o modelo
   * configurado, por papel (administrador, supervisor, caixa). Stream SSE com cada resultado
   * e a nota final de 0 a 10.
   */
  @Post('agent/eval')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Exame do agente IA (simulação, nota 0–10)' })
  async agentEval(@CurrentUser() user: JwtPayload, @Res() res: Response) {
    // Custa tokens: no máximo 1 exame por empresa a cada 10 minutos.
    const key = user.tenantSchema ?? user.sub;
    const last = AiController.lastEval.get(key) ?? 0;
    if (Date.now() - last < 10 * 60_000) { res.status(429).json({ message: 'Já correu um exame há pouco. Tente daqui a 10 minutos.' }); return; }
    AiController.lastEval.set(key, Date.now());
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    let gone = false;
    res.on('close', () => { gone = true; });
    const send = (e: unknown) => { if (!gone) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    // Batimento para os proxies não cortarem a ligação durante cenários longos.
    const beat = setInterval(() => { if (!gone) res.write(': ping\n\n'); }, 15_000);
    try {
      const out = await this.evals.run(user, (r) => send({ type: 'case', ...r }), () => gone);
      send({ type: 'score', score: out.score, passed: out.passed, total: out.total });
    } catch (e) {
      AiController.lastEval.delete(key); // falhou: pode tentar de novo já
      send({ type: 'error', text: e instanceof Error ? e.message : 'Falha no exame.' });
    } finally {
      clearInterval(beat);
      res.end();
    }
  }
  private static readonly lastEval = new Map<string, number>();

  /**
   * AGENTE com ferramentas reais — stream de eventos (SSE) em tempo real:
   * cada passo (ferramenta + resultado), anexos e o texto final, para o
   * painel de atividade do frontend.
   */
  @Post('agent/chat')
  @ApiOperation({ summary: 'Agente IA do gestor (ferramentas reais, eventos SSE em tempo real)' })
  async agentChat(@Body() dto: ChatDto, @CurrentUser() user: JwtPayload, @Res() res: Response) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    try {
      await this.agent.run(
        user,
        dto.messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: m.content })),
        send,
      );
    } catch (e) {
      send({ type: 'error', text: e instanceof Error ? e.message : 'Falha no agente.' });
    } finally {
      res.end();
    }
  }

  @Get('greeting')
  @ApiOperation({ summary: 'Saudação inicial do assistente' })
  greeting() {
    return this.assistant.greeting();
  }

  @Post('chat')
  @ApiOperation({ summary: 'Conversar com o assistente (texto)' })
  chat(@Body() dto: ChatDto, @CurrentUser() user: JwtPayload) {
    return this.assistant.chat(dto.messages, {
      channel: dto.channel ?? 'chat',
      userRole: user?.role,
    });
  }

  @Post('voice/tts')
  @ApiOperation({ summary: 'Converter texto em voz (áudio base64)' })
  tts(@Body() dto: TtsDto) {
    return this.assistant.speak(dto.text, dto.voice);
  }

  @Post('voice/stt')
  @ApiOperation({ summary: 'Transcrever voz em texto' })
  stt(@Body() dto: SttDto) {
    return this.assistant.transcribe(dto.audioBase64, dto.mimeType);
  }

  @Post('voice/turn')
  @ApiOperation({ summary: 'Turno de voz completo (áudio→resposta falada)' })
  async voiceTurn(@Body() dto: SttDto, @CurrentUser() user: JwtPayload) {
    // Fora de uma empresa (Super Admin): conversa simples.
    if (!user?.tenantSchema) return this.assistant.voiceTurn(dto.audioBase64, dto.mimeType, { userRole: user?.role }, { schema: user?.tenantSchema, userId: user?.sub });
    // Na empresa: a voz usa o AGENTE (consulta dados e executa ações com as mesmas permissões e confirmações).
    const t0 = Date.now();
    const { text: userText } = await this.assistant.transcribe(dto.audioBase64, dto.mimeType);
    const t1 = Date.now();
    if (!userText?.trim()) {
      const a = await this.assistant.speak('Não consegui ouvir. Pode repetir?').catch(() => ({ audioBase64: '', mimeType: '' }));
      return { userText: '', reply: 'Não consegui ouvir. Pode repetir?', spoken: 'Não consegui ouvir. Pode repetir?', audioBase64: a.audioBase64, mimeType: a.mimeType };
    }
    let reply = '';
    let navTo: string | undefined;
    await this.agent.run(user, [{ role: 'user', content: userText }], (e) => {
      if (e.type === 'text' && e.text) reply += e.text;
      if (e.type === 'attachment' && e.navTo) navTo = e.navTo;
      if (e.type === 'error' && e.text) reply = e.text;
    }, { voice: true });
    const t2 = Date.now();
    const spoken = conversational(reply) || 'Desculpe, não consegui responder agora.';
    // Sem áudio (quota de TODOS os provedores de voz esgotada): a app fala com a voz do navegador.
    const audio = await this.assistant.speak(spoken).catch(() => ({ audioBase64: '', mimeType: '' }));
    // Tempo de cada etapa (sem conteúdo): para ver onde a conversa por voz demora.
    new Logger('Voz').log(`turno: stt ${t1 - t0} ms · agente ${t2 - t1} ms · tts ${Date.now() - t2} ms · ${spoken.length} car.`);
    return { userText, reply, spoken, audioBase64: audio.audioBase64, mimeType: audio.mimeType, navTo };
  }

  @Get('history')
  @ApiOperation({ summary: 'Histórico do assistente (memória) do utilizador' })
  history(@CurrentUser() user: JwtPayload) {
    if (!user?.tenantSchema) return [];
    return this.memory.history(user.tenantSchema, user.sub);
  }

  @Post('history/clear')
  @ApiOperation({ summary: 'Limpa a memória do assistente do utilizador (nova conversa)' })
  clearHistory(@CurrentUser() user: JwtPayload) {
    if (!user?.tenantSchema) return { ok: true };
    return this.memory.clear(user.tenantSchema, user.sub);
  }

  @Post('image')
  @ApiOperation({ summary: 'Gerar uma imagem a partir de um prompt' })
  image(@Body() dto: ImageDto) {
    return this.assistant.generateImage(dto.prompt, dto.size);
  }

  @Get('call/session')
  @ApiOperation({ summary: 'Abrir sessão de chamada de voz com o assistente' })
  callSession() {
    return this.assistant.callSession();
  }
}
