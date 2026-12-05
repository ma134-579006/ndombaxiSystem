import { BadRequestException, Body, Controller, Injectable, Logger, Post, ServiceUnavailableException } from '@nestjs/common';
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
  @IsOptional() @IsArray() @ArrayMaxSize(120) @IsString({ each: true }) @MaxLength(60, { each: true }) categories?: string[];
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
  constructor(private readonly cfg: AiConfigService, private readonly ai: AiProviderClient) {}

  async identify(image: string, categories: string[] = []): Promise<VisualResult> {
    const system = 'És o motor de pesquisa por imagem de um marketplace de Angola (como o Google Lens). '
      + 'Identifica o PRODUTO principal da fotografia. Responde APENAS com JSON: '
      + '{"produto": "nome curto e comum do produto em português de Angola, 1 a 4 palavras", '
      + '"palavras": ["6 a 10 termos de pesquisa em português: tipo de produto, sinónimos, marca e modelo se visíveis, cor, material, uso"], '
      + '"categoria": "a categoria da lista que melhor serve, ou null"}. '
      + 'Se não for um produto, descreve o objeto principal. Não inventes marcas que não se vêem.';
    const user = `Categorias do catálogo: ${categories.slice(0, 120).join('; ') || '(nenhuma)'}`;
    let reply: string | null = null;
    try {
      reply = await Promise.race([
        this.cfg.runWithFailover('CHAT', (p, k) => this.ai.chatVision(p, k, system, user, image, { maxTokens: 300, temperature: 0 })),
        new Promise<null>((r) => setTimeout(() => r(null), 25_000)),
      ]);
    } catch (e) {
      this.log.warn(`Pesquisa por imagem falhou: ${e instanceof Error ? e.message : 'erro'}`);
    }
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

  // Aberto a clientes sem conta, por isso com limite por IP (cada pedido custa uma chamada à IA).
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post('market/visual') @ApiOperation({ summary: 'Pesquisa por imagem: identifica o produto da fotografia' })
  visual(@Body() d: VisualDto) { return this.v.identify(d.image, d.categories ?? []); }
}
