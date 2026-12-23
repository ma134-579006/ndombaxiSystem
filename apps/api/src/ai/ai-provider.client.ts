import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { AiProvider } from '@prisma/client';
import { isGemini, isGroq, thinks } from './free-models';

export interface ChatTurn {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ChatReply {
  text: string;
  model: string | null;
  raw?: unknown;
}


/** Fornecedor NVIDIA (integrate.api.nvidia.com / ai.api.nvidia.com). */
export const isNvidia = (p: { baseUrl: string }) => /(^|\.)nvidia\.com(\/|$|:)/.test(new URL(p.baseUrl, 'https://x').host + '/');
/** Tira o raciocínio interno («<think>…</think>») que alguns modelos devolvem junto com a resposta. */
export const stripThink = (t: string) => t.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();

/** Mensagem do loop de AGENTE (function-calling, formato OpenAI-compatível). */
export interface AgentToolCall {
  id: string; name: string; argsJson: string;
  /**
   * O que o modelo juntou à chamada e quer receber de volta sem alterações. No Gemini é a assinatura do RACIOCÍNIO
   * (extra_content.google.thought_signature): sem ela o modelo esquece o que estava a pensar entre passos, ou recusa o pedido.
   */
  extra?: Record<string, unknown>;
}
export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: AgentToolCall[];
  toolCallId?: string;
  name?: string;
}
export interface AgentReply { text: string | null; toolCalls: AgentToolCall[]; model: string | null }
/** Quanto o modelo pensa antes de responder. */
export type Effort = 'low' | 'medium' | 'high';

/**
 * Cliente HTTP agnóstico ao provedor. Traduz pedidos do assistente para o
 * protocolo do adapter configurado pelo Super Admin (sem mudanças de código):
 *   • openai / openmanus  → /chat/completions, /audio/speech, /audio/transcriptions, /images/generations
 *   • anthropic           → /messages (cabeçalho x-api-key + anthropic-version)
 *   • elevenlabs          → /text-to-speech/{voice}
 *   • generic             → caminhos e mapeamento de resposta vindos de `settings`
 *
 * Tudo via `fetch` nativo (Node ≥ 18). Falhas de rede → 503 com contexto.
 */
@Injectable()
export class AiProviderClient {
  private readonly logger = new Logger(AiProviderClient.name);

  async chat(
    provider: AiProvider,
    apiKey: string | null,
    messages: ChatTurn[],
    systemPrompt: string,
    opts?: { maxTokens?: number; temperature?: number; effort?: Effort },
  ): Promise<ChatReply> {
    const settings = (provider.settings ?? {}) as Record<string, unknown>;
    const adapter = provider.adapter;
    const maxTokens = opts?.maxTokens ?? (settings.maxTokens as number) ?? 700;

    if (adapter === 'anthropic') {
      const body = {
        model: provider.model ?? 'claude-3-5-sonnet-latest',
        max_tokens: (settings.maxTokens as number) ?? 1024,
        system: systemPrompt,
        messages: messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role, content: m.content })),
      };
      const json = await this.post(provider, apiKey, this.path(provider, 'messages', '/messages'), body, {
        'anthropic-version': (settings.anthropicVersion as string) ?? '2023-06-01',
      });
      const text = this.dig(json, ['content', '0', 'text']) ?? '';
      return { text: this.clean(provider, String(text)), model: body.model, raw: json };
    }

    if (adapter === 'openclaw') {
      // Gateway OpenClaw (github.com/openclaw/openclaw) — endpoint OpenAI-compatível
      // /v1/chat/completions com Authorization: Bearer <token do gateway>.
      // SEM campo `user` → cada pedido é stateless (o gateway não retém sessão).
      const body = {
        model: provider.model ?? 'openclaw',
        messages: [{ role: 'system', content: systemPrompt }, ...messages.filter((m) => m.role !== 'system')],
        temperature: (settings.temperature as number) ?? 0.3,
        max_completion_tokens: (settings.maxTokens as number) ?? 400,
        stream: false,
      };
      const json = await this.post(provider, apiKey, this.path(provider, 'chatPath', '/v1/chat/completions'), body);
      const text = this.dig(json, ['choices', '0', 'message', 'content']) ?? '';
      return { text: this.clean(provider, String(text)), model: body.model, raw: json };
    }

    // openai / openmanus / generic (assume OpenAI-compatible por omissão)
    const path = this.path(provider, 'chatPath', '/chat/completions');
    const body = {
      model: provider.model ?? 'gpt-4o-mini',
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      temperature: opts?.temperature ?? (settings.temperature as number) ?? 0.7,
      max_tokens: maxTokens,
    };
    const json = await this.post(provider, apiKey, path, this.tune(provider, body, opts?.effort ?? 'low'));
    const responsePath = (settings.responsePath as string) ?? 'choices.0.message.content';
    const text = this.dig(json, responsePath.split('.')) ?? '';
    return { text: this.clean(provider, String(text)), model: body.model, raw: json };
  }

  /**
   * Pesquisa VISUAL: envia uma imagem + texto e devolve a resposta do modelo.
   * Protocolo OpenAI-compatível (Gemini via endpoint compat, OpenAI, OpenManus).
   * Conteúdo multimodal (texto + image_url data-URI).
   */
  async chatVision(
    provider: AiProvider,
    apiKey: string | null,
    systemPrompt: string,
    userText: string,
    imageDataUrl: string,
    opts?: { maxTokens?: number; temperature?: number; signal?: AbortSignal },
  ): Promise<string> {
    const settings = (provider.settings ?? {}) as Record<string, unknown>;
    const path = this.path(provider, 'chatPath', '/chat/completions');
    const body = {
      model: provider.model ?? 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userText },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
      temperature: opts?.temperature ?? 0.1,
      max_tokens: opts?.maxTokens ?? (settings.maxTokens as number) ?? 300,
    };
    const json = await this.post(provider, apiKey, path, this.tune(provider, body, 'low'), {}, opts?.signal);
    const responsePath = (settings.responsePath as string) ?? 'choices.0.message.content';
    return this.clean(provider, String(this.dig(json, responsePath.split('.')) ?? ''));
  }

  /**
   * Conversa de AGENTE com FERRAMENTAS (function-calling), protocolo
   * OpenAI-compatível — funciona com Gemini (endpoint compat), OpenClaw,
   * OpenAI e OpenManus. Devolve texto OU pedidos de ferramentas.
   */
  async chatTools(
    provider: AiProvider,
    apiKey: string | null,
    messages: AgentMessage[],
    systemPrompt: string,
    tools: { name: string; description: string; parameters: Record<string, unknown> }[],
    opts?: { effort?: Effort; maxTokens?: number; signal?: AbortSignal },
  ): Promise<AgentReply> {
    const settings = (provider.settings ?? {}) as Record<string, unknown>;
    const wire = messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, name: m.name, content: m.content };
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          // Gemini (OpenAI-compat) rejeita content null → string vazia
          content: m.content || '',
          tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.argsJson }, ...this.toolExtra(provider, t) })),
        };
      }
      return { role: m.role, content: m.content };
    });
    const body: Record<string, unknown> = {
      model: provider.model ?? (provider.adapter === 'openclaw' ? 'openclaw' : 'gpt-4o-mini'),
      messages: [{ role: 'system', content: systemPrompt }, ...wire],
      temperature: (settings.temperature as number) ?? 0.2,
      ...(opts?.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    };
    // SÓ envia tools/tool_choice quando há ferramentas. Com a lista vazia (turno
    // de fecho textual), o Gemini rejeita: "Function calling config is set
    // without function_declarations" → enviar tool_choice sem tools é inválido.
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({ type: 'function', function: t }));
      body.tool_choice = 'auto';
    }
    const path = this.path(provider, 'chatPath', provider.adapter === 'openclaw' ? '/v1/chat/completions' : '/chat/completions');
    const json = await this.post(provider, apiKey, path, this.tune(provider, body, opts?.effort ?? 'medium'), {}, opts?.signal);
    const msg = this.dig(json, ['choices', '0', 'message']) as
      | { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string }; extra_content?: Record<string, unknown> }[] }
      | undefined;
    const toolCalls = (msg?.tool_calls ?? [])
      .filter((t) => t.function?.name)
      .map((t, i) => ({ id: t.id ?? `call_${i}`, name: String(t.function!.name), argsJson: t.function?.arguments || '{}', ...(t.extra_content ? { extra: t.extra_content } : {}) }));
    return { text: msg?.content != null ? this.clean(provider, msg.content) : null, toolCalls, model: String(body.model ?? '') || null };
  }

  /** Texto → áudio (base64). */
  async tts(
    provider: AiProvider,
    apiKey: string | null,
    text: string,
    voice?: string,
  ): Promise<{ audioBase64: string; mimeType: string }> {
    const chosenVoice = voice ?? provider.voice ?? 'alloy';
    let path: string;
    let body: Record<string, unknown>;

    if (provider.adapter === 'elevenlabs') {
      path = `/text-to-speech/${encodeURIComponent(chosenVoice)}`;
      body = { text, model_id: provider.model ?? 'eleven_multilingual_v2' };
    } else {
      path = this.path(provider, 'ttsPath', '/audio/speech');
      body = { model: provider.model ?? 'tts-1', voice: chosenVoice, input: text };
    }

    const res = await this.rawPost(provider, apiKey, path, body);
    const buf = Buffer.from(await res.arrayBuffer());
    const mimeType = res.headers.get('content-type') ?? 'audio/mpeg';
    return { audioBase64: buf.toString('base64'), mimeType };
  }

  /** Áudio (base64) → texto. */
  async stt(
    provider: AiProvider,
    apiKey: string | null,
    audioBase64: string,
    mimeType = 'audio/webm',
  ): Promise<{ text: string }> {
    const path = this.path(provider, 'sttPath', '/audio/transcriptions');
    const form = new FormData();
    const bytes = Buffer.from(audioBase64, 'base64');
    // O nome do ficheiro diz o formato ao provedor (o Safari grava MP4, o Chrome WebM).
    const mt = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
    const ext = ({ 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg' } as Record<string, string>)[mt] ?? 'webm';
    form.append('file', new Blob([bytes], { type: mt || 'audio/webm' }), `audio.${ext}`);
    form.append('model', provider.model ?? 'whisper-1');

    const res = await this.fetchOrThrow(this.url(provider, path), {
      method: 'POST',
      headers: this.authHeaders(provider, apiKey, false),
      body: form,
    });
    const json = (await res.json()) as Record<string, unknown>;
    return { text: String(json.text ?? '') };
  }

  /** Geração de imagem → devolve URL ou base64. */
  async image(
    provider: AiProvider,
    apiKey: string | null,
    prompt: string,
    size = '1024x1024',
  ): Promise<{ url?: string; b64?: string }> {
    const path = this.path(provider, 'imagePath', '/images/generations');
    const json = await this.post(provider, apiKey, path, {
      model: provider.model ?? 'gpt-image-1',
      prompt,
      size,
      n: 1,
    });
    const url = this.dig(json, ['data', '0', 'url']);
    const b64 = this.dig(json, ['data', '0', 'b64_json']);
    return { url: url ? String(url) : undefined, b64: b64 ? String(b64) : undefined };
  }

  /** Teste de conectividade rápido (HEAD/GET ao baseUrl). */
  async ping(provider: AiProvider, apiKey: string | null): Promise<{ ok: boolean; status: number }> {
    try {
      const res = await fetch(provider.baseUrl, {
        method: 'GET',
        headers: this.authHeaders(provider, apiKey, false),
        signal: AbortSignal.timeout(8000),
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      this.logger.warn(`Ping ao provedor ${provider.name} falhou: ${String(err)}`);
      return { ok: false, status: 0 };
    }
  }

  /**
   * Afina o pedido ao modelo. Os Gemini atuais PENSAM sempre antes de responder e esse pensamento gasta os tokens da
   * resposta: com um limite curto a resposta vinha cortada ou vazia. Dá-se margem para pensar, diz-se quanto deve pensar
   * e deixa-se a temperatura do próprio modelo (baixá-la nestes modelos piora o raciocínio).
   */
  private tune(provider: AiProvider, body: Record<string, unknown>, effort: Effort): Record<string, unknown> {
    const model = String(body.model ?? '');
    if (isGroq(provider)) { // no Groq o raciocínio também conta nos tokens e não deve aparecer na resposta
      if (/gpt-oss/.test(model)) return { ...body, reasoning_effort: effort, include_reasoning: false, ...(body.max_tokens ? { max_tokens: Number(body.max_tokens) + (effort === 'low' ? 500 : 1500) } : {}) };
      if (/qwen/.test(model)) return { ...body, reasoning_effort: effort, reasoning_format: 'hidden', ...(body.max_tokens ? { max_tokens: Number(body.max_tokens) + 1500 } : {}) };
      return body;
    }
    // NVIDIA: nas respostas rápidas o pensamento desliga-se (ver post); quando o agente trabalha, deixa-se pensar e dá-se margem.
    if (isNvidia(provider)) return effort === 'low' ? body : { ...body, chat_template_kwargs: { enable_thinking: true }, max_tokens: Math.max(Number(body.max_tokens) || 0, 1500) + 6000 };
    if (!isGemini(provider) || !thinks(model)) return body;
    const { temperature: _t, max_tokens: max, ...rest } = body; void _t;
    return { ...rest, ...(max ? { max_tokens: Number(max) + (effort === 'low' ? 2048 : effort === 'medium' ? 8192 : 16384) } : {}), reasoning_effort: effort };
  }

  /** Assinatura do raciocínio que o Gemini exige em cada chamada; as que vieram de outro modelo levam a marca de «sem assinatura». */
  private toolExtra(provider: AiProvider, t: AgentToolCall): Record<string, unknown> {
    if (!isGemini(provider)) return {};
    return { extra_content: t.extra ?? { google: { thought_signature: 'skip_thought_signature_validator' } } };
  }

  // ── Helpers de transporte ──────────────────────────────────
  private async post(
    provider: AiProvider,
    apiKey: string | null,
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    // NVIDIA (build.nvidia.com): os modelos «reasoning» pensam antes de responder e o pensamento gasta os
    // tokens da resposta. Desliga-se o pensamento (respostas rápidas e diretas) e dá-se margem de tokens;
    // se o modelo não aceitar o parâmetro, repete sem ele.
    if (isNvidia(provider) && body && typeof body === 'object' && 'messages' in (body as object)) {
      const b = body as Record<string, unknown>;
      const fast = { ...b, chat_template_kwargs: b.chat_template_kwargs ?? { enable_thinking: false } };
      try {
        const res = await this.rawPost(provider, apiKey, path, fast, extraHeaders, signal);
        return (await res.json()) as Record<string, unknown>;
      } catch (e) {
        if (!(e instanceof Error) || !/respondeu (400|422)/.test(e.message)) throw e;
        // Sem poder desligar o raciocínio, ele gasta tokens antes da resposta: dá-se margem só neste caso.
        const { chat_template_kwargs: _k, ...sem } = b; void _k;
        body = { ...sem, max_tokens: Math.max(Number(b.max_tokens) || 0, 2048) };
      }
    }
    const res = await this.rawPost(provider, apiKey, path, body, extraHeaders, signal);
    return (await res.json()) as Record<string, unknown>;
  }

  private async rawPost(
    provider: AiProvider,
    apiKey: string | null,
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<Response> {
    return this.fetchOrThrow(this.url(provider, path), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.authHeaders(provider, apiKey, true), ...extraHeaders },
      body: JSON.stringify(body),
      // Quem chama pode cancelar antes (ex.: pesquisa por imagem com prazo curto).
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });
  }

  private async fetchOrThrow(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err) {
      throw new ServiceUnavailableException(
        `Falha de comunicação com o provedor de IA: ${err instanceof Error ? err.message : 'desconhecida'}`,
      );
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      // O Gemini diz quanto esperar («Please retry in 17.2s» / retryDelay) no fim de uma mensagem longa:
      // extrai-se aqui para não se perder no corte (quem chama espera e repete se for pouco tempo).
      // Gemini: «Please retry in 17.2s» / retryDelay; Groq: «Please try again in 7.5s» (ou «in 520ms»).
      const ms = detail.match(/(?:retry|try again) in (\d+(?:\.\d+)?)ms/i)?.[1];
      const retry = ms ? String(Number(ms) / 1000)
        : detail.match(/(?:retry|try again) in (\d+(?:\.\d+)?)s/i)?.[1] ?? detail.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)?.[1];
      throw new ServiceUnavailableException(
        `Provedor de IA respondeu ${res.status}: ${detail.slice(0, 300)}${retry ? ` [retry in ${retry}s]` : ''}`,
      );
    }
    return res;
  }

  private authHeaders(
    provider: AiProvider,
    apiKey: string | null,
    json: boolean,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    // Chaves já guardadas com espaços/quebras de linha do copiar/colar continuam a funcionar.
    if (apiKey) apiKey = apiKey.replace(/[\s"'`]+/g, '');
    if (apiKey) {
      if (provider.adapter === 'anthropic') headers['x-api-key'] = apiKey;
      else if (provider.adapter === 'elevenlabs') headers['xi-api-key'] = apiKey;
      else headers['authorization'] = `Bearer ${apiKey}`;
    }
    // cabeçalhos extra definidos no painel (sobrepõem-se)
    const extra = (provider.headers ?? {}) as Record<string, string>;
    Object.assign(headers, extra);
    if (json && !headers['content-type']) headers['content-type'] = 'application/json';
    return headers;
  }

  private url(provider: AiProvider, path: string): string {
    const base = provider.baseUrl.replace(/\/+$/, '');
    const p = path.startsWith('/') ? path : `/${path}`;
    return base + p;
  }

  /** Lê um caminho configurável de `settings` (adapter generic) ou usa o default. */
  private path(provider: AiProvider, settingKey: string, fallback: string): string {
    const settings = (provider.settings ?? {}) as Record<string, unknown>;
    const v = settings[settingKey];
    return typeof v === 'string' && v ? v : fallback;
  }

  /** Só nas respostas NVIDIA: tira o raciocínio interno. Outros fornecedores ficam intactos. */
  private clean(provider: AiProvider, text: string): string { return isNvidia(provider) ? stripThink(text) : text; }

  /** Acede a um valor aninhado por caminho (array de chaves), tolerante a arrays. */
  private dig(obj: unknown, keys: string[]): unknown {
    let cur: unknown = obj;
    for (const k of keys) {
      if (cur == null) return undefined;
      cur = (cur as Record<string, unknown>)[k];
    }
    return cur;
  }
}
