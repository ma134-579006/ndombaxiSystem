import { BadRequestException, Body, Controller, Delete, Get, Injectable, Logger, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '../rbac/roles.enum';
import { MediaR2Service, VIDEO_MAX_BYTES } from './media-r2';

/**
 * Publicidade do PRÓPRIO LPS Kwanza, editável no Super Admin (as das empresas continuam no
 * painel de cada uma — kwanza-banners.ts).
 *   HERO — fundo rotativo do topo (imagem; título = legenda)
 *   MAIN — carrossel grande   ·   MID — faixas a meio da página
 *   VIDEO — vídeo tutorial (MP4/WebM, guardado no Cloudflare R2; a imagem é a capa)
 * Sem imagem, o anúncio é composto pela loja (cor + título + texto + botão).
 */
export const AD_SLOTS = ['HERO', 'MAIN', 'MID', 'VIDEO'] as const;
const MAX_IMAGE = 2 * 1024 * 1024;

export class KwanzaAdDto {
  @IsIn(AD_SLOTS) slot!: (typeof AD_SLOTS)[number];
  @IsString() @MaxLength(90) title!: string;
  @IsOptional() @IsString() @MaxLength(180) subtitle?: string;
  @IsOptional() @IsString() @MaxLength(30) buttonLabel?: string;
  @IsOptional() @IsString() @MaxLength(400) link?: string;
  @IsIn(['blue', 'navy', 'gold', 'green', 'wine']) tone!: string;
  /** data:image/(png|jpeg|webp);base64 — vazio retira; ausente mantém. */
  @IsOptional() @IsString() @MaxLength(3_000_000) image?: string;
  /** data:video/(mp4|webm);base64 (até 35 MB) — vai para o R2; vazio retira; ausente mantém. */
  @IsOptional() @IsString() @MaxLength(48_000_000) video?: string;
  @IsInt() @Min(0) @Max(999) sortOrder!: number;
  @IsBoolean() active!: boolean;
  /** Empresa registada dona do anúncio (null = do próprio LPS Kwanza); ausente mantém. */
  @IsOptional() @IsUUID() companyId?: string | null;
}

/** Assinatura dos ficheiros: o tipo declarado tem de ser o verdadeiro. */
export function parseAdImage(src: string): { mime: string; data: Buffer } {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(src);
  if (!m) throw new BadRequestException('Imagem inválida: use PNG, JPEG ou WebP.');
  const data = Buffer.from(m[2], 'base64');
  if (data.length > MAX_IMAGE) throw new BadRequestException('Imagem demasiado grande (máximo 2 MB).');
  const sig = data.subarray(0, 12);
  const ok = m[1] === 'image/png' ? sig.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    : m[1] === 'image/jpeg' ? sig[0] === 0xff && sig[1] === 0xd8
      : sig.toString('latin1', 0, 4) === 'RIFF' && sig.toString('latin1', 8, 12) === 'WEBP';
  if (!ok) throw new BadRequestException('O ficheiro não é uma imagem válida.');
  return { mime: m[1], data };
}

/** Só https ou uma rota do próprio Kwanza (#/…); tudo o resto (javascript:, data:…) é recusado. */
export function cleanAdLink(raw?: string): string {
  const v = (raw ?? '').trim();
  if (!v || /^https:\/\/[^\s]+$/i.test(v) || /^#\/[^\s]*$/.test(v)) return v;
  throw new BadRequestException('Ligação inválida: use https://… ou uma página do Kwanza (#/busca, #/registar…).');
}

const FIELDS = { id: true, slot: true, title: true, subtitle: true, buttonLabel: true, link: true, tone: true, sortOrder: true, active: true, imageMime: true, imageUrl: true, videoUrl: true, companyId: true, updatedAt: true } as const;

@Injectable()
export class KwanzaAdsService {
  /** Imagens pequenas que já passaram pelo R2 (id → endereço). */
  private readonly r2Url = new Map<string, string>();
  private readonly log = new Logger('KwanzaAds');
  constructor(private readonly prisma: PrismaService, private readonly r2: MediaR2Service) {}

  /** Procura de cada empresa no LPS Kwanza (últimos 30 dias): visualizações, gostos, partilhas, carrinho e
   *  compras, com os mesmos pesos do ranking dos produtos. Guardada 10 min. */
  private demand: { at: number; score: Map<string, number> } | null = null;
  private async companyDemand(): Promise<Map<string, number>> {
    if (this.demand && Date.now() - this.demand.at < 10 * 60_000) return this.demand.score;
    const rows = await this.prisma.$queryRaw<{ id: string; s: number }[]>(Prisma.sql`
      SELECT co.id::text AS id, SUM(CASE e.kind WHEN 'BUY' THEN 10 WHEN 'CART' THEN 6 WHEN 'SHARE' THEN 5 WHEN 'LIKE' THEN 3 WHEN 'SAVE' THEN 3 ELSE 1 END)::float8 AS s
      FROM nexus_public.kwanza_events e JOIN nexus_public.companies co ON lower(co.code) = lower(e."companyCode")
      WHERE e."createdAt" > now() - interval '30 days' GROUP BY co.id`).catch((e: unknown) => {
      // Sem cache em caso de erro: a próxima visita tenta de novo (a ordem do painel fica entretanto).
      this.log.warn(`Procura das empresas indisponível: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    if (!rows) return this.demand?.score ?? new Map<string, number>();
    const score = new Map(rows.map((r) => [r.id, Number(r.s) || 0]));
    this.demand = { at: Date.now(), score };
    return score;
  }

  async list(onlyActive: boolean, companyId?: string) {
    const where = { ...(onlyActive ? { active: true } : {}), ...(companyId ? { companyId } : {}) };
    let rows = await this.prisma.kwanzaPlatformAd.findMany({ where, orderBy: [{ slot: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }], select: FIELDS, take: onlyActive && !companyId ? 2000 : 100 });
    // LPS Kwanza: dentro de cada posição, primeiro os anúncios da empresa mais procurada, depois a 2.ª, a 3.ª…;
    // os do próprio LPS Kwanza (sem empresa) a seguir. Em empate, a ordem definida no painel.
    if (onlyActive && !companyId) {
      const dem = await this.companyDemand();
      const sc = (id: string | null) => (id ? dem.get(id) ?? 0 : -1);
      rows = rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.slot === b.r.slot ? sc(b.r.companyId) - sc(a.r.companyId) || a.i - b.i : a.i - b.i)).map((x) => x.r);
      // Corte só DEPOIS de ordenar: ficam de fora os menos procurados de cada posição (máx. 40 por posição).
      const per = new Map<string, number>();
      rows = rows.filter((r) => { const k = (per.get(r.slot) ?? 0) + 1; per.set(r.slot, k); return k <= 40; });
    }
    const ids = [...new Set(rows.map((r) => r.companyId).filter((x): x is string => !!x))];
    const cos = ids.length ? await this.prisma.company.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }) : [];
    const co = new Map(cos.map((c) => [c.id, c]));
    const res = onlyActive ? await this.r2.resolver().catch(() => null) : null;
    if (res) {
      const miss = rows.filter((x) => x.imageMime && !this.r2Url.has(`${x.id}:${x.updatedAt.getTime()}`)).slice(0, 10);
      const full = miss.length ? await this.prisma.kwanzaPlatformAd.findMany({ where: { id: { in: miss.map((x) => x.id) } }, select: { id: true, imageMime: true, imageData: true, updatedAt: true } }) : [];
      for (const f of full) { const u = f.imageData ? res(`data:${f.imageMime};base64,${Buffer.from(f.imageData).toString('base64')}`) : null; if (u) this.r2Url.set(`${f.id}:${f.updatedAt.getTime()}`, u); }
    }
    // Público: sem identificação da empresa (o código é o de acesso à caixa) — só o painel a vê.
    return rows.map(({ imageMime, imageUrl, updatedAt, videoUrl, companyId, ...r }) => ({ ...r, ...(onlyActive ? {} : { companyId, company: companyId ? co.get(companyId) ?? null : null }), video: videoUrl || null, image: imageUrl ? imageUrl : imageMime ? (res ? this.r2Url.get(`${r.id}:${updatedAt.getTime()}`) : undefined) ?? `/kwanza/ads/${r.id}/image?v=${updatedAt.getTime()}` : null }));
  }

  /** Vídeo → Cloudflare R2 (automático). Sem R2 ligado não há onde o guardar: recusa com a indicação. */
  private async videoUrl(v: string | undefined): Promise<{ videoUrl?: string }> {
    if (v === undefined) return {};
    if (v === '') return { videoUrl: '' };
    // Com o R2 ligado, o UploadOffloadInterceptor já enviou o vídeo e trocou-o pelo endereço público.
    if (/^https:\/\//.test(v)) {
      if (!/\.(mp4|webm)$/i.test(v) || !(await this.r2.isOwnUrl(v))) throw new BadRequestException('Vídeo inválido: envie um ficheiro MP4 ou WebM.');
      return { videoUrl: v };
    }
    const m = /^data:(video\/(?:mp4|webm));base64,([A-Za-z0-9+/=]+)$/.exec(v);
    if (!m) throw new BadRequestException('Vídeo inválido: use MP4 ou WebM.');
    if (Math.floor(m[2].length * 3 / 4) > VIDEO_MAX_BYTES) throw new BadRequestException('Vídeo demasiado grande (máximo 35 MB).');
    const url = await this.r2.upload(v);
    if (!url) throw new BadRequestException('Não foi possível guardar o vídeo no Cloudflare R2. Confirme que o R2 está ligado (Armazenamento, abaixo) e tente de novo.');
    return { videoUrl: url };
  }

  private async data(d: KwanzaAdDto) {
    let img: { imageMime?: string; imageData?: Buffer | null; imageUrl?: string } = {};
    if (d.image === '') img = { imageMime: '', imageData: null, imageUrl: '' };
    else if (d.image && /^https:\/\//.test(d.image)) {
      // Já está no R2 (enviada pelo UploadOffloadInterceptor): guarda só o endereço.
      if (!/\.(png|jpe?g|webp)$/i.test(d.image) || !(await this.r2.isOwnUrl(d.image))) throw new BadRequestException('Imagem inválida: use PNG, JPEG ou WebP.');
      img = { imageMime: '', imageData: null, imageUrl: d.image };
    } else if (d.image) { const p = parseAdImage(d.image); img = { imageMime: p.mime, imageData: p.data, imageUrl: '' }; }
    // Vídeo aceite em qualquer posição: na loja, todo o anúncio com vídeo entra no carrossel de vídeos.
    const vid = await this.videoUrl(d.video);
    let owner: { companyId?: string | null } = {};
    if (d.companyId === null || d.companyId === '') owner = { companyId: null };
    else if (d.companyId) {
      // Só empresas que já existem.
      if (!(await this.prisma.company.findUnique({ where: { id: d.companyId }, select: { id: true } }))) throw new BadRequestException('Empresa não encontrada.');
      owner = { companyId: d.companyId };
    }
    return { ...owner, slot: d.slot, title: d.title.trim(), subtitle: (d.subtitle ?? '').trim(), buttonLabel: (d.buttonLabel ?? '').trim(), link: cleanAdLink(d.link), tone: d.tone, sortOrder: d.sortOrder, active: d.active, ...img, ...vid };
  }
  async create(d: KwanzaAdDto) { await this.prisma.kwanzaPlatformAd.create({ data: await this.data(d) }); return this.list(false); }
  async update(id: string, d: KwanzaAdDto) {
    if (!(await this.prisma.kwanzaPlatformAd.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Anúncio não encontrado.');
    await this.prisma.kwanzaPlatformAd.update({ where: { id }, data: await this.data(d) });
    return this.list(false);
  }
  /** Anúncios ativos de UMA empresa (pelo código de acesso): o 2.º ecrã da caixa dessa empresa. */
  async forCompany(code: string) {
    const c = await this.prisma.company.findFirst({ where: { code: { equals: code, mode: 'insensitive' } }, select: { id: true } });
    return c ? this.list(true, c.id) : [];
  }

  /** Empresas registadas para associar a um anúncio (pesquisa por nome, código ou NIF). */
  async companies(q?: string) {
    const t = (q ?? '').trim().slice(0, 80);
    const where: Prisma.CompanyWhereInput = t ? { OR: [{ name: { contains: t, mode: 'insensitive' } }, { code: { contains: t, mode: 'insensitive' } }, { nif: { contains: t } }] } : {};
    return this.prisma.company.findMany({ where, select: { id: true, code: true, name: true, nif: true, status: true }, orderBy: { name: 'asc' }, take: 20 });
  }

  async remove(id: string) { await this.prisma.kwanzaPlatformAd.deleteMany({ where: { id } }); return this.list(false); }

  async image(id: string) {
    const r = await this.prisma.kwanzaPlatformAd.findUnique({ where: { id }, select: { imageMime: true, imageData: true } });
    if (!r?.imageData || !r.imageMime) throw new NotFoundException();
    return { mime: r.imageMime, data: Buffer.from(r.imageData) };
  }
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza/ads')
export class KwanzaAdsPublicController {
  constructor(private readonly ads: KwanzaAdsService) {}
  @Get() @ApiOperation({ summary: 'Publicidade ativa do LPS Kwanza' })
  list() { return this.ads.list(true); }
  @Get('empresa/:code') @Throttle({ default: { limit: 30, ttl: 60_000 } }) @ApiOperation({ summary: 'Publicidade de uma empresa (2.º ecrã da caixa)' })
  company(@Param('code') code: string) {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(code)) throw new BadRequestException('Código inválido.');
    return this.ads.forCompany(code);
  }
  @Get(':id/image') @ApiOperation({ summary: 'Imagem de um anúncio do LPS Kwanza' })
  async image(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const r = await this.ads.image(id);
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(r.data);
  }
}

@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/kwanza/ads')
export class KwanzaAdsAdminController {
  constructor(private readonly ads: KwanzaAdsService) {}
  @Get() @ApiOperation({ summary: 'Publicidade do LPS Kwanza' })
  list() { return this.ads.list(false); }
  @Get('empresas') @ApiOperation({ summary: 'Empresas registadas (para associar a um anúncio)' })
  companies(@Query('q') q?: string) { return this.ads.companies(q); }
  @Post() @ApiOperation({ summary: 'Cria um anúncio' })
  create(@Body() d: KwanzaAdDto) { return this.ads.create(d); }
  @Put(':id') @ApiOperation({ summary: 'Edita um anúncio' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() d: KwanzaAdDto) { return this.ads.update(id, d); }
  @Delete(':id') @ApiOperation({ summary: 'Apaga um anúncio' })
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.ads.remove(id); }
}
