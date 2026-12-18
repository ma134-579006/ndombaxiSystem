import { conversational } from '../common/plain-text';
import { BadRequestException, Injectable } from '@nestjs/common';
import { AiConfigService } from './ai-config.service';
import { AiProviderClient, type ChatTurn } from './ai-provider.client';
import { AiMemoryService } from './ai-memory.service';
import { buildSystemPrompt, type AssistantPersona, type PromptContext } from './assistant-prompt';

export interface ChartSpec {
  type: string;
  title?: string;
  labels?: (string | number)[];
  series?: { name: string; data: number[] }[];
}

export interface ChatResult {
  reply: string;
  charts: ChartSpec[];
  imagePrompts: string[];
  provider: string;
  model: string | null;
}

@Injectable()
export class AssistantService {
  constructor(
    private readonly cfg: AiConfigService,
    private readonly client: AiProviderClient,
    private readonly memory: AiMemoryService,
  ) {}

  /** Persona efectiva a partir da configuração global do assistente. */
  private async persona(): Promise<AssistantPersona> {
    const c = await this.cfg.getAssistantConfig();
    return {
      displayName: c.displayName,
      persona: c.persona,
      locale: c.locale,
      emojiLevel: c.emojiLevel as AssistantPersona['emojiLevel'],
      chartsEnabled: c.chartsEnabled,
      imageEnabled: c.imageEnabled,
      voiceEnabled: c.voiceEnabled,
      systemPrompt: c.systemPrompt,
    };
  }

  /** Saudação configurada (para abrir o chat / a chamada). */
  async greeting(): Promise<{ greeting: string; displayName: string }> {
    const c = await this.cfg.getAssistantConfig();
    return {
      greeting:
        c.greeting ??
        `Olá! 👋 Sou o ${c.displayName}. Em que posso ajudar a sua empresa hoje?`,
      displayName: c.displayName,
    };
  }

  /** Conversa de texto: responde com Markdown rico + gráficos/imagens estruturados. */
  async chat(messages: ChatTurn[], ctx: PromptContext = {}): Promise<ChatResult> {
    const persona = await this.persona();
    const systemPrompt = buildSystemPrompt(persona, ctx);
    // Na VOZ/CHAMADA: respostas curtas e diretas → gera menos texto, responde
    // mais depressa (menos "a pensar") e o áudio sai mais rápido.
    const voice = ctx.channel === 'voice' || ctx.channel === 'call';
    const opts = voice ? { maxTokens: 220, temperature: 0.4 } : undefined;
    // Failover: tenta o provedor principal e, se falhar (quota/token), o seguinte.
    let usedProvider = '';
    const reply = await this.cfg.runWithFailover('CHAT', (provider, apiKey) => {
      usedProvider = provider.name;
      return this.client.chat(provider, apiKey, messages, systemPrompt, opts);
    });
    if (!reply) {
      throw new BadRequestException(
        'Nenhum provedor de IA com capacidade CHAT está configurado. O Super Admin pode adicioná-lo no painel.',
      );
    }

    const { charts, imagePrompts } = this.extractBlocks(reply.text);
    return {
      reply: reply.text,
      charts,
      imagePrompts,
      provider: usedProvider,
      model: reply.model,
    };
  }

  /**
   * Pesquisa VISUAL (estilo Google Lens): dada uma FOTO e o catálogo da loja,
   * devolve os códigos dos produtos cujo aspeto mais se parece com a imagem,
   * por ordem de semelhança. Usa o provedor de IA com visão (failover). Devolve
   * [] se nenhum provedor estiver disponível ou nada combinar.
   */
  async visualSearchCodes(
    products: { code: string; name: string; category?: string | null }[],
    imageDataUrl: string,
  ): Promise<string[]> {
    if (products.length === 0) return [];
    const list = products
      .slice(0, 250)
      .map((p) => `${p.code} | ${p.name}${p.category ? ` (${p.category})` : ''}`)
      .join('\n');
    const system =
      'És um motor de pesquisa visual de uma loja online (como o Google Lens). ' +
      'Recebes uma FOTO de um produto e a lista de produtos da loja (formato "código | nome"). ' +
      'Identifica os produtos da lista cujo aspeto/tipo/categoria mais se assemelham ao objeto principal da foto. ' +
      'Responde APENAS com um array JSON dos códigos, do mais parecido para o menos (máx. 12). Se nada combinar, responde [].';
    const user = `Produtos da loja:\n${list}\n\nDevolve só o array JSON de códigos dos mais semelhantes à foto.`;
    const reply = await this.cfg.runWithFailover('CHAT', (provider, apiKey) =>
      this.client.chatVision(provider, apiKey, system, user, imageDataUrl),
    );
    if (!reply) return [];
    const m = reply.match(/\[[\s\S]*\]/);
    if (!m) return [];
    try {
      const arr = JSON.parse(m[0]);
      return Array.isArray(arr) ? arr.map((x) => String(x).trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  /** Chave Gemini (quando o provedor CHAT é o endpoint Google) — permite voz
   *  e transcrição SEM provedores TTS/STT dedicados. */
  /**
   * Modelos Gemini que ESTA chave pode usar (o Google retira modelos às contas novas, ex.: gemini-2.5-flash).
   * Lista em cache 1 h; `want` filtra (ex.: /tts/), `prefer` põe estes primeiro se existirem.
   */
  private geminiList: { key: string; at: number; names: string[] } | null = null;
  private async geminiModels(key: string, want: RegExp, prefer: string[] = []): Promise<string[]> {
    if (!this.geminiList || this.geminiList.key !== key || Date.now() - this.geminiList.at > (this.geminiList.names.length ? 3_600_000 : 60_000)) {
      const names: string[] = [];
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10_000) });
        if (r.ok) for (const m of ((await r.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] }).models ?? []) {
          if (m.name && (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent')) names.push(m.name.replace(/^models\//, ''));
        }
      } catch { /* sem lista: usa os nomes conhecidos */ }
      this.geminiList = { key, at: Date.now(), names };
    }
    const avail = this.geminiList.names.filter((n) => want.test(n));
    const first = prefer.filter((n) => !this.geminiList!.names.length || avail.includes(n));
    // Mais recentes primeiro (3.5 antes de 2.5…), sem os «preview» antigos à frente.
    const rest = avail.filter((n) => !first.includes(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return [...new Set([...first, ...rest])];
  }

  private async geminiKey(): Promise<string | null> {
    const r = await this.cfg.resolveForCapability('CHAT');
    return r?.apiKey && r.provider.baseUrl.includes('googleapis') ? r.apiKey : null;
  }

  /** PCM 16-bit mono → WAV (o Gemini TTS devolve PCM cru; o browser quer WAV). */
  private pcmToWav(pcmBase64: string, sampleRate = 24000): string {
    const pcm = Buffer.from(pcmBase64, 'base64');
    const header = Buffer.alloc(44);
    header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
    header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
    header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]).toString('base64');
  }

  /** Texto → áudio: provedor TTS dedicado OU a voz FEMININA natural do
   *  Gemini (voz "Leda") usando a chave já configurada. */
  async speak(text: string, voice?: string) {
    const resolved = await this.cfg.resolveForCapability('TTS');
    // Provedor OpenAI-compat DEDICADO (não Gemini) → usa /audio/speech.
    if (resolved && !resolved.provider.baseUrl.includes('googleapis')) {
      return this.client.tts(resolved.provider, resolved.apiKey, text, voice);
    }
    // Gemini (googleapis) NÃO tem /audio/speech (dava 404) → TTS nativo do Gemini.
    const key = (resolved?.provider.baseUrl.includes('googleapis') ? resolved.apiKey : null) ?? await this.geminiKey();
    if (!key) throw new BadRequestException('Nenhum provedor de IA com capacidade TTS está configurado.');
    const ttsModel = (await this.geminiModels(key, /tts/i, ['gemini-2.5-flash-preview-tts']))[0] ?? 'gemini-2.5-flash-preview-tts';
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${ttsModel}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: text.slice(0, 1200) }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Leda' } } },
        },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) throw new BadRequestException(`TTS Gemini falhou (${res.status}).`);
    const json = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[] };
    const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
    if (!part?.data) throw new BadRequestException('TTS Gemini sem áudio.');
    const rate = Number((part.mimeType ?? '').match(/rate=(\d+)/)?.[1] ?? 24000);
    return { audioBase64: this.pcmToWav(part.data, rate), mimeType: 'audio/wav' };
  }

  /** Áudio → texto: provedor STT dedicado OU transcrição multimodal Gemini. */
  async transcribe(audioBase64: string, mimeType?: string) {
    const resolved = await this.cfg.resolveForCapability('STT');
    // Provedor OpenAI-compat DEDICADO (não Gemini) → usa /audio/transcriptions.
    if (resolved && !resolved.provider.baseUrl.includes('googleapis')) {
      return this.client.stt(resolved.provider, resolved.apiKey, audioBase64, mimeType);
    }
    // Gemini (googleapis) não tem /audio/transcriptions → transcrição multimodal nativa.
    const key = (resolved?.provider.baseUrl.includes('googleapis') ? resolved.apiKey : null) ?? await this.geminiKey();
    if (!key) throw new BadRequestException('Nenhum provedor de IA com capacidade STT está configurado.');
    const mt = (mimeType ?? 'audio/webm').split(';')[0];
    let lastStatus = 0;
    const chatModel = resolved?.provider.baseUrl.includes('googleapis') ? resolved.provider.model : (await this.cfg.resolveForCapability('CHAT'))?.provider.model;
    const sttModels = (await this.geminiModels(key, /^gemini-[\d.]+-flash(-lite)?$/i, [chatModel ?? '', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'].filter(Boolean))).slice(0, 4);
    for (const model of sttModels.length ? sttModels : ['gemini-3.5-flash-lite', 'gemini-2.5-flash']) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [
            { text: 'Transcreve EXATAMENTE o que é dito neste áudio, em português. Responde só com a transcrição, sem comentários.' },
            { inlineData: { mimeType: mt, data: audioBase64 } },
          ] }],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) { lastStatus = res.status; continue; }
      const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join(' ').trim() ?? '';
      if (text) return { text };
    }
    throw new BadRequestException(`STT Gemini falhou (${lastStatus || 'sem texto'}).`);
  }

  /** Geração de imagem a partir de um prompt. */
  async generateImage(prompt: string, size?: string) {
    const resolved = await this.cfg.resolveForCapability('IMAGE');
    if (!resolved) {
      throw new BadRequestException('Nenhum provedor de IA com capacidade IMAGE está configurado.');
    }
    return this.client.image(resolved.provider, resolved.apiKey, prompt, size);
  }

  /**
   * Turno de voz completo: transcreve o áudio do utilizador, conversa e
   * devolve a resposta em texto + áudio (para uma experiência de chamada).
   */
  async voiceTurn(
    audioBase64: string,
    mimeType: string | undefined,
    ctx: PromptContext = {},
    mem?: { schema?: string; userId?: string },
  ) {
    const { text: userText } = await this.transcribe(audioBase64, mimeType);
    if (!userText?.trim()) {
      const a = await this.speak('Não consegui ouvir. Pode repetir?');
      return { userText: '', reply: 'Não consegui ouvir. Pode repetir?', audioBase64: a.audioBase64, mimeType: a.mimeType };
    }
    // MEMÓRIA: na chamada, o assistente lembra-se das conversas anteriores
    // (contexto cortado a um orçamento menor — voz precisa de ser rápida/barata).
    let turns: ChatTurn[] = [{ role: 'user', content: userText }];
    if (mem?.schema && mem?.userId) {
      const prior = await this.memory.context(mem.schema, mem.userId, 5000);
      turns = [...prior, { role: 'user', content: userText }];
      await this.memory.append(mem.schema, mem.userId, 'user', userText);
    }
    const result = await this.chat(turns, { ...ctx, channel: 'voice' });
    if (mem?.schema && mem?.userId) await this.memory.append(mem.schema, mem.userId, 'assistant', result.reply);
    // A voz lê só texto limpo e curto (sem Markdown, emojis nem endereços).
    const spoken = conversational(result.reply) || 'Desculpe, não consegui responder agora.';
    const audio = await this.speak(spoken);
    return { userText, reply: result.reply, spoken, audioBase64: audio.audioBase64, mimeType: audio.mimeType };
  }

  /**
   * Sessão de chamada: devolve a configuração mínima para o frontend iniciar
   * uma chamada de voz (saudação + canais disponíveis). A negociação real do
   * stream depende do provedor VOICE_CALL configurado.
   */
  async callSession() {
    const c = await this.cfg.getAssistantConfig();
    const call = await this.cfg.resolveForCapability('VOICE_CALL');
    const gem = await this.geminiKey();
    const tts = (await this.cfg.resolveForCapability('TTS')) ?? (gem ? { gemini: true } : null);
    const stt = (await this.cfg.resolveForCapability('STT')) ?? (gem ? { gemini: true } : null);
    if (!c.callEnabled) {
      throw new BadRequestException('As chamadas com o assistente estão desativadas na configuração.');
    }
    const { greeting, displayName } = await this.greeting();
    return {
      displayName,
      greeting,
      mode: call ? 'realtime' : tts && stt ? 'half-duplex' : 'unavailable',
      capabilities: {
        realtime: !!call,
        tts: !!tts,
        stt: !!stt,
      },
      realtimeBaseUrl: call?.provider.baseUrl ?? null,
    };
  }

  // ── Extração de blocos estruturados da resposta ────────────
  /**
   * Lê blocos ```chart e ```image da resposta Markdown e devolve-os como
   * estruturas que o frontend renderiza (gráficos interactivos / imagens).
   */
  extractBlocks(text: string): { charts: ChartSpec[]; imagePrompts: string[] } {
    const charts: ChartSpec[] = [];
    const imagePrompts: string[] = [];
    const fence = /```(chart|image)\s*\n([\s\S]*?)```/g;
    let m: RegExpExecArray | null;
    while ((m = fence.exec(text)) !== null) {
      const kind = m[1];
      try {
        const parsed = JSON.parse(m[2].trim());
        if (kind === 'chart') charts.push(parsed as ChartSpec);
        else if (kind === 'image' && parsed?.prompt) imagePrompts.push(String(parsed.prompt));
      } catch {
        // bloco malformado — ignora silenciosamente
      }
    }
    return { charts, imagePrompts };
  }
}
