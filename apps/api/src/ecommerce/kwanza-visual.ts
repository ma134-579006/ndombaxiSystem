import { BadRequestException, Body, Controller, Get, HttpException, HttpStatus, Injectable, Ip, Logger, Post, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AiConfigService } from '../ai/ai-config.service';
import { AiProviderClient } from '../ai/ai-provider.client';
import { Public } from '../auth/decorators/public.decorator';

/**
 * Pesquisa por imagem do LPS Kwanza (como o Google Lens): o cliente tira/escolhe uma fotografia,
 * a IA configurada no Super Admin (capacidade CHAT com visão) diz que produto é e devolve termos de
 * pesquisa; a procura no catálogo é feita no browser com esses termos. A fotografia não é guardada.
 */
export interface VisualResult { query: string; keywords: string[]; category: string | null }

/** Só fotografias JPEG/PNG/WebP em data URL, até ~1,5 MB (o browser reduz antes de enviar). */
const IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

class VisualDto {
  @IsString() @MaxLength(2_000_000) @Matches(IMAGE, { message: 'Imagem inválida (JPEG, PNG ou WebP).' }) image!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) @MaxLength(200, { each: true }) categories?: string[];
}

const clean = (s: unknown, max = 60) => (typeof s === 'string' ? s.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Lê a resposta da IA (JSON, às vezes dentro de ```json). Exportado para testes. */
export function parseVisual(reply: string, categories: string[] = []): VisualResult | null {
  const m = reply.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(m[0]) as Record<string, unknown>; } catch { return null; }
  const query = clean(j.produto ?? j.query);
  const keywords = Array.from(new Set((Array.isArray(j.palavras ?? j.keywords) ? (j.palavras ?? j.keywords) as unknown[] : [])
    .map((k) => clean(k, 40)).filter(Boolean))).slice(0, 12);
  const cat = clean(j.categoria ?? j.category);
  const category = categories.find((c) => c.toLowerCase() === cat.toLowerCase()) ?? null;
  if (!query && !keywords.length) return null;
  return { query: query || keywords[0], keywords, category };
}

@Injectable()
export class KwanzaVisualService {
  private readonly log = new Logger('KwanzaVisual');
  /** Tetos diários (hora de Angola): por IP (uma pessoa não gasta a quota de todos) e total (o custo nunca dispara). */
  private readonly cap = Number(process.env.KWANZA_VISUAL_DAILY) || 1500;
  private readonly capIp = Number(process.env.KWANZA_VISUAL_DAILY_IP) || 40;
  private day = '';
  private used = 0;
  private byIp = new Map<string, number>();
  constructor(private readonly cfg: AiConfigService, private readonly ai: AiProviderClient) {}

  /** Há IA com capacidade CHAT configurada? Sem ela o site esconde a câmara (nunca um botão que falha). */
  async available(): Promise<boolean> {
    // Só lê a configuração (sem chamar a IA), com cache de 60 s: o pedido é público.
    if (this.avail && Date.now() - this.avail.at < 60_000) return this.avail.ok;
    const ok = (await this.cfg.resolveAllForCapability('CHAT').catch(() => [])).length > 0;
    this.avail = { ok, at: Date.now() };
    return ok;
  }
  private avail: { ok: boolean; at: number } | null = null;

  async identify(image: string, categories: string[] = [], ip = ''): Promise<VisualResult> {
    const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10); // Angola = UTC+1
    if (today !== this.day) { this.day = today; this.used = 0; this.byIp = new Map(); }
    const mine = this.byIp.get(ip) ?? 0;
    if (mine >= this.capIp) throw new HttpException('Atingiste o limite de pesquisas por imagem de hoje. Escreve o nome do produto.', HttpStatus.TOO_MANY_REQUESTS);
    if (this.used >= this.cap) throw new ServiceUnavailableException('A pesquisa por imagem atingiu o limite de hoje. Escreve o nome do produto.');
    this.used++; if (this.byIp.size > 100_000) this.byIp.clear(); this.byIp.set(ip, mine + 1);
    const system = 'És o motor de pesquisa por imagem de um marketplace de Angola (como o Google Lens). '
      + 'Identifica o PRODUTO principal da fotografia. Responde APENAS com JSON: '
      + '{"produto": "nome curto e comum do produto em português de Angola, 1 a 4 palavras", '
      + '"palavras": ["6 a 10 termos de pesquisa em português: tipo de produto, sinónimos, marca e modelo se visíveis, cor, material, uso"], '
      + '"categoria": "a categoria da lista que melhor serve, ou null"}. '
      + 'Se não for um produto, descreve o objeto principal. Não inventes marcas que não se vêem.';
    // As categorias entram no pedido à IA: só passam as de texto simples (letras, números e pontuação básica).
    const safe = categories.filter((c) => c.length <= 60 && /^[\p{L}\p{N} &,.()'/+-]+$/u.test(c));
    const user = `Categorias do catálogo: ${safe.slice(0, 120).join('; ') || '(nenhuma)'}`;
    let reply: string | null = null;
    // Prazo de 25 s que CANCELA mesmo o pedido à IA (e o failover), em vez de o deixar a correr e a custar.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 25_000);
    try {
      reply = await this.cfg.runWithFailover('CHAT', (p, k) => this.ai.chatVision(p, k, system, user, image, { maxTokens: 300, temperature: 0, signal: ac.signal }));
    } catch (e) {
      this.log.warn(`Pesquisa por imagem falhou: ${e instanceof Error ? e.message : 'erro'}`);
    } finally { clearTimeout(timer); }
    // IA indisponível: a pessoa não perde a sua quota (o teto global mantém-se — o pedido pode ter custado).
    if (!reply) this.byIp.set(ip, Math.max(0, (this.byIp.get(ip) ?? 1) - 1));
    if (!reply) throw new ServiceUnavailableException('A pesquisa por imagem está indisponível de momento. Tenta de novo ou escreve o nome do produto.');
    const r = parseVisual(reply, categories);
    if (!r) throw new BadRequestException('Não consegui reconhecer o produto. Tenta uma fotografia mais próxima e nítida.');
    return r;
  }
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza')
export class KwanzaVisualController {
  constructor(private readonly v: KwanzaVisualService) {}

  @Get('market/visual') @ApiOperation({ summary: 'A pesquisa por imagem está disponível?' })
  async status() { return { available: await this.v.available() }; }

  // Aberto a clientes sem conta, por isso com limite por IP (cada pedido custa uma chamada à IA).
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post('market/visual') @ApiOperation({ summary: 'Pesquisa por imagem: identifica o produto da fotografia' })
  visual(@Body() d: VisualDto, @Ip() ip: string) { return this.v.identify(d.image, d.categories ?? [], ip); }
}
