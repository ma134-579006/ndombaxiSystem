import { Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type AiProvider } from '@prisma/client';
import type { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret, encryptSecret, maskSecret } from '../common/crypto/secret-box';
import type { AiCapability } from './assistant-prompt';
import { FAST_MODELS, FREE_MODELS, currentModel, freeHost } from './free-models';
import { resolveAllProviders, resolveProvider } from './assistant-prompt';
import type { CreateAiProviderDto, UpdateAiProviderDto } from './dto/provider.dto';
import type { UpdateAssistantConfigDto } from './dto/assistant-config.dto';

/** Vista segura de um provedor — sem expor a chave em claro. */
export interface SafeAiProvider {
  id: string;
  name: string;
  adapter: string;
  capabilities: string[];
  baseUrl: string;
  model: string | null;
  voice: string | null;
  hasApiKey: boolean;
  apiKeyMask: string | null;
  /** A chave guardada não pode ser desencriptada (mudou a chave de encriptação do servidor). */
  keyUnreadable: boolean;
  headers: unknown;
  settings: unknown;
  isActive: boolean;
  isDefault: boolean;
  priority: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Chave colada: tira espaços, quebras de linha e aspas que vêm com o copiar/colar. */
export const cleanKey = (k: string) => k.replace(/[\s"'`]+/g, '');

@Injectable()
export class AiConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private readonly logger = new Logger(AiConfigService.name);

  private get key(): string {
    return this.config.get('CONFIG_ENCRYPTION_KEY', { infer: true });
  }

  private unreadableMessage(names: string[]): string {
    return `A chave da API do fornecedor de IA (${names.join(', ')}) não pode ser lida — foi guardada com outra chave de encriptação. No Super Admin → Inteligência Artificial → Editar, volte a colar a chave da API e guarde.`;
  }

  /** Desencripta a chave do provedor; se não for possível, erro claro em vez de "Unsupported state". */
  private readKey(p: AiProvider): string | null {
    if (!p.apiKeyEnc) return null;
    try {
      return decryptSecret(p.apiKeyEnc, this.key);
    } catch {
      throw new UnprocessableEntityException(this.unreadableMessage([p.name]));
    }
  }

  // ── Provedores (CRUD do painel do Super Admin) ─────────────
  async listProviders(): Promise<SafeAiProvider[]> {
    const rows = await this.prisma.aiProvider.findMany({
      orderBy: [{ isDefault: 'desc' }, { priority: 'asc' }, { name: 'asc' }],
    });
    return rows.map((p) => this.toSafe(p));
  }

  async getProvider(id: string): Promise<SafeAiProvider> {
    return this.toSafe(await this.requireProvider(id));
  }

  async createProvider(dto: CreateAiProviderDto): Promise<SafeAiProvider> {
    const created = await this.prisma.aiProvider.create({
      data: {
        name: dto.name,
        adapter: dto.adapter,
        capabilities: dto.capabilities,
        baseUrl: dto.baseUrl,
        apiKeyEnc: dto.apiKey ? encryptSecret(cleanKey(dto.apiKey), this.key) : null,
        model: dto.model ?? null,
        voice: dto.voice ?? null,
        headers: (dto.headers ?? undefined) as Prisma.InputJsonValue | undefined,
        settings: (dto.settings ?? undefined) as Prisma.InputJsonValue | undefined,
        isActive: dto.isActive ?? true,
        isDefault: dto.isDefault ?? false,
        priority: dto.priority ?? 100,
      },
    });
    return this.toSafe(created);
  }

  async updateProvider(id: string, dto: UpdateAiProviderDto): Promise<SafeAiProvider> {
    await this.requireProvider(id);
    this.pausedUntil.delete(id); // provedor corrigido no painel → sai da pausa já
    const updated = await this.prisma.aiProvider.update({
      where: { id },
      data: {
        name: dto.name,
        adapter: dto.adapter,
        capabilities: dto.capabilities,
        baseUrl: dto.baseUrl,
        // só roda a chave se vier uma nova (string vazia → remove auth)
        apiKeyEnc:
          dto.apiKey === undefined
            ? undefined
            : dto.apiKey
              ? encryptSecret(cleanKey(dto.apiKey), this.key)
              : null,
        model: dto.model,
        voice: dto.voice,
        headers: (dto.headers ?? undefined) as Prisma.InputJsonValue | undefined,
        settings: (dto.settings ?? undefined) as Prisma.InputJsonValue | undefined,
        isActive: dto.isActive,
        isDefault: dto.isDefault,
        priority: dto.priority,
      },
    });
    return this.toSafe(updated);
  }

  async deleteProvider(id: string): Promise<{ id: string }> {
    await this.requireProvider(id);
    await this.prisma.aiProvider.delete({ where: { id } });
    return { id };
  }

  // ── Resolução interna (usada pelo cliente HTTP) ────────────
  /** Provedor activo para uma capacidade, com a chave já desencriptada. */
  async resolveForCapability(
    capability: AiCapability,
  ): Promise<{ provider: AiProvider; apiKey: string | null } | null> {
    const all = await this.prisma.aiProvider.findMany();
    const chosen = resolveProvider(all, capability);
    if (!chosen) return null;
    return {
      provider: chosen,
      apiKey: this.readKey(chosen),
    };
  }

  /**
   * TODOS os provedores activos para uma capacidade, por ordem de preferência
   * (default → priority), já com a chave desencriptada. Serve o FAILOVER: se o
   * 1.º falhar (quota/token), o chamador passa ao 2.º, etc.
   */
  async resolveAllForCapability(
    capability: AiCapability,
    fast = false,
  ): Promise<{ provider: AiProvider; apiKey: string | null }[]> {
    const all = await this.prisma.aiProvider.findMany();
    const out: { provider: AiProvider; apiKey: string | null }[] = [];
    const unreadable: string[] = [];
    for (const provider of resolveAllProviders(all, capability)) {
      try {
        out.push({ provider, apiKey: this.readKey(provider) });
      } catch {
        unreadable.push(provider.name);
        this.logger.warn(`Chave do provedor de IA "${provider.name}" ilegível (chave de encriptação diferente) — ignorado.`);
      }
    }
    // CHAT: as chaves Gemini configuradas só para voz/imagem também servem de RESERVA do chat
    // (cada chave tem a sua quota). Assim, quando a quota dos provedores do chat acaba, o
    // assistente troca sozinho para elas. Vão no fim da fila, com id próprio (a pausa do chat
    // não afeta a voz).
    if (capability === 'CHAT') {
      const keys = new Set(out.map((r) => r.apiKey).filter(Boolean));
      for (const provider of all) {
        // Só a API Gemini (generativelanguage); outros serviços Google ficam de fora.
        let host = '';
        try { host = new URL(provider.baseUrl).host; } catch { /* URL inválido */ }
        if (!provider.isActive || host !== 'generativelanguage.googleapis.com' || provider.capabilities.includes('CHAT')) continue;
        let key: string | null = null;
        try { key = this.readKey(provider); } catch { continue; }
        if (!key || keys.has(key)) continue;
        keys.add(key);
        out.push({
          provider: {
            ...provider, id: `${provider.id}:chat`, name: `${provider.name} (reserva do chat)`, adapter: 'openai',
            baseUrl: AiConfigService.GEMINI_OPENAI, model: FREE_MODELS.gemini[0], headers: null, settings: null,
            capabilities: [...provider.capabilities, 'CHAT'],
          },
          apiKey: key,
        });
      }
    }
    if (!out.length && unreadable.length) {
      throw new UnprocessableEntityException(this.unreadableMessage(unreadable));
    }
    // Modelo retirado ou que deixou de ser gratuito → o melhor gratuito da mesma chave (só texto; voz e imagem têm os seus).
    if (capability === 'CHAT') for (const r of out) { const model = currentModel(r.provider, fast); if (model !== r.provider.model) r.provider = { ...r.provider, model }; }
    // Provedores com a quota esgotada há pouco vão para o FIM da fila (não saem: se todos estiverem
    // em pausa, ainda se tenta). Quando a pausa acaba, voltam ao seu lugar — volta-se ao preferido sozinho.
    const now = Date.now();
    // Modelo de reserva em uso (a quota do modelo configurado acabou há pouco): usa-o diretamente.
    // (Só no CHAT: os modelos de reserva são de texto — não servem para imagem/voz.)
    const withModel = out.map((r) => {
      const o = capability === 'CHAT' ? this.modelOverride.get(r.provider.id) : undefined;
      return o && o.until > now ? { ...r, provider: { ...r.provider, model: o.model } } : r;
    });
    return withModel.sort((a, b) => Number((this.pausedUntil.get(a.provider.id) ?? 0) > now) - Number((this.pausedUntil.get(b.provider.id) ?? 0) > now));
  }

  /** Erro de quota/limite (429, RESOURCE_EXHAUSTED…): vale a pena outro modelo ou outro provedor. */
  static isQuotaError(e: unknown): boolean {
    const m = e instanceof Error ? e.message : String(e ?? '');
    // Só o código HTTP devolvido pelo provedor ou as mensagens claras de quota (não «429» solto).
    return /respondeu (429|402)\b|resource.?exhausted|exceeded your current quota|quota (exceeded|esgotad)|free.?limit|rate.?limit(ed| exceeded| reached)/i.test(m);
  }

  /** Endpoint do Gemini compatível com OpenAI (/chat/completions). */
  static readonly GEMINI_OPENAI = 'https://generativelanguage.googleapis.com/v1beta/openai';
  /** Variantes do provedor com os outros modelos GRATUITOS da mesma chave (Gemini, Groq e NVIDIA): a tentar quando a quota do modelo acaba. */
  modelFallbacks(p: AiProvider, fast = false): AiProvider[] {
    const h = freeHost(p);
    return h ? (fast ? FAST_MODELS : FREE_MODELS)[h].filter((m) => m !== p.model).map((model) => ({ ...p, model })) : [];
  }
  /** Modelo de reserva que funcionou, por provedor (enquanto durar a pausa do modelo original). */
  private readonly modelOverride = new Map<string, { model: string; until: number; orig: string }>();
  noteModel(providerId: string, model: string, orig = '', ms = 10 * 60_000): void {
    this.modelOverride.set(providerId, { model, until: Date.now() + ms, orig });
    this.logger.warn(`Provedor de IA ${providerId}: quota do modelo esgotada — a usar ${model} durante ${Math.round(ms / 60_000)} min`);
  }

  /**
   * Corre `fn` num provedor; se a quota do MODELO acabar (Gemini), tenta os modelos de reserva
   * na mesma chave antes de desistir do provedor. Devolve o resultado ou lança o último erro.
   */
  async withModelFallback<R>(provider: AiProvider, apiKey: string | null, fn: (p: AiProvider, k: string | null) => Promise<R>, fast = false): Promise<R> {
    try { return await fn(provider, apiKey); }
    catch (e) {
      // Modelo que esta chave não tem (404 ou «not found»/«decommissioned»): também há outros gratuitos na mesma chave.
      const gone = !!freeHost(provider) && /respondeu (404|410|400)[\s\S]*(not found|not exist|decommission|unsupported model|is not supported|no longer|gone|end of life)/i.test((e as Error)?.message ?? '');
      if (!AiConfigService.isQuotaError(e) && !gone) throw e;
      let last: unknown = e;
      // Se já estava num modelo de reserva e também esgotou: volta a tentar primeiro o modelo
      // configurado (a quota dele pode ter recuperado) e larga a reserva.
      const o = this.modelOverride.get(provider.id);
      const usingReserve = !!o && o.until > Date.now() && o.model === provider.model;
      const orig = usingReserve ? o!.orig : provider.model ?? '';
      if (usingReserve) this.modelOverride.delete(provider.id);
      const alts = [
        ...(usingReserve && orig && orig !== provider.model ? [{ ...provider, model: orig }] : []),
        ...this.modelFallbacks(provider, fast).filter((a) => a.model !== orig || !usingReserve),
      ];
      for (const alt of alts) {
        try {
          const r = await fn(alt, apiKey);
          if (alt.model !== orig) this.noteModel(provider.id, alt.model ?? '', orig);
          return r;
        }
        catch (e2) { last = e2; if (!AiConfigService.isQuotaError(e2) && !/respondeu (400|404|5\d\d)|overloaded|timeout|aborted/i.test((e2 as Error)?.message ?? '')) break; }
      }
      throw last;
    }
  }

  /** Pausa por provedor (quota/limite gratuito esgotado), em memória. */
  private readonly pausedUntil = new Map<string, number>();
  /**
   * Regista uma falha de um provedor. Quota/limite (429, RESOURCE_EXHAUSTED, «rate limit», «free limit»,
   * 402) → pausa: 1 min se for limite por minuto, 30 min nos restantes (quota diária). Chave inválida
   * (401/403) → 1 h. Outros erros (rede, 5xx) não pausam.
   */
  notePaused(providerId: string, err: unknown): void {
    const m = err instanceof Error ? err.message : String(err ?? '');
    let ms = 0;
    // Só o código HTTP que o provedor devolveu («Provedor de IA respondeu 429…») ou mensagens claras de quota.
    const status = Number(m.match(/respondeu (\d{3})/)?.[1] ?? 0);
    if (status === 429 || status === 402 || /resource.?exhausted|exceeded your current quota|quota (exceeded|esgotad)|free.?limit|rate.?limit(ed| exceeded| reached)/i.test(m)) {
      ms = /per.?minute|por minuto|retry in \d+(\.\d+)?s|retry after \d+s/i.test(m) ? 60_000 : 30 * 60_000;
    } else if (status === 401 || status === 403) ms = 3_600_000; // chave inválida: 1 h (limpa-se ao corrigir o provedor no painel)
    if (!ms) return;
    this.pausedUntil.set(providerId, Date.now() + ms);
    this.logger.warn(`Provedor de IA ${providerId} em pausa ${Math.round(ms / 60_000)} min (${m.slice(0, 120)})`);
  }
  /** Sucesso → o provedor deixa de estar em pausa. */
  noteOk(providerId: string): void { this.pausedUntil.delete(providerId); }

  /**
   * Executa `fn` no primeiro provedor da capacidade que tiver SUCESSO. Se um
   * provedor falhar (quota esgotada, token inválido, erro de rede), migra
   * automaticamente para o seguinte. Lança o último erro se todos falharem.
   */
  async runWithFailover<R>(
    capability: AiCapability,
    fn: (provider: AiProvider, apiKey: string | null) => Promise<R>,
    /** Respostas curtas e em grande número: modelos leves primeiro. */
    fast = false,
  ): Promise<R | null> {
    const providers = await this.resolveAllForCapability(capability, fast);
    if (providers.length === 0) return null;
    let lastErr: unknown = null;
    for (const { provider, apiKey } of providers) {
      try {
        // Modelos de reserva (texto) só no CHAT; nas imagens o erro de quota passa ao provedor seguinte.
        const r = capability === 'CHAT' ? await this.withModelFallback(provider, apiKey, fn, fast) : await fn(provider, apiKey);
        this.noteOk(provider.id);
        return r;
      } catch (e) {
        lastErr = e;
        this.notePaused(provider.id, e); // quota esgotada → fica em pausa e vai para o fim da fila
        // tenta o próximo provedor (failover)
      }
    }
    throw lastErr ?? new Error('Todos os provedores de IA falharam.');
  }

  /** Carrega um provedor por id já com a chave desencriptada (uso interno/teste). */
  async resolveProviderWithKey(
    id: string,
  ): Promise<{ provider: AiProvider; apiKey: string | null }> {
    const provider = await this.requireProvider(id);
    return {
      provider,
      apiKey: this.readKey(provider),
    };
  }

  // ── Persona / configuração do assistente (singleton) ───────
  async getAssistantConfig() {
    const existing = await this.prisma.aiAssistantConfig.findFirst();
    if (existing) return existing;
    // cria a configuração por omissão na primeira leitura
    return this.prisma.aiAssistantConfig.create({ data: {} });
  }

  async updateAssistantConfig(dto: UpdateAssistantConfigDto) {
    const current = await this.getAssistantConfig();
    return this.prisma.aiAssistantConfig.update({
      where: { id: current.id },
      data: { ...dto },
    });
  }

  // ── Helpers ────────────────────────────────────────────────
  private async requireProvider(id: string): Promise<AiProvider> {
    const p = await this.prisma.aiProvider.findUnique({ where: { id } });
    if (!p) throw new NotFoundException(`Provedor de IA não encontrado: ${id}`);
    return p;
  }

  private toSafe(p: AiProvider): SafeAiProvider {
    let mask: string | null = null;
    let keyUnreadable = false;
    if (p.apiKeyEnc) {
      try {
        mask = maskSecret(decryptSecret(p.apiKeyEnc, this.key));
      } catch {
        mask = '••••••••';
        keyUnreadable = true;
      }
    }
    return {
      id: p.id,
      name: p.name,
      adapter: p.adapter,
      capabilities: p.capabilities,
      baseUrl: p.baseUrl,
      model: p.model,
      voice: p.voice,
      hasApiKey: !!p.apiKeyEnc,
      apiKeyMask: mask,
      keyUnreadable,
      headers: p.headers,
      settings: p.settings,
      isActive: p.isActive,
      isDefault: p.isDefault,
      priority: p.priority,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }
}
