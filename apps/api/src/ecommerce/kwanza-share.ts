import { BadRequestException, Body, Controller, Get, Headers, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { KwanzaService } from './kwanza.service';

/*
 * PARTILHA DE PRODUTOS PELO ASSOCIADO (LPS Kwanza).
 * O associado escolhe um, vários ou todos os produtos e a rede social. A ligação curta
 * (https://loja.lpsvendas.com.de/kwanza/s/<id>) devolve aos robôs das redes (WhatsApp, Facebook,
 * Telegram, X…) uma página com Open Graph: título, preço e a IMAGEM DO PRODUTO — ou, com vários,
 * uma montagem profissional dos 4 primeiros (gerada no aparelho do associado). Quem abre a ligação
 * segue para o produto (ou a lista) no LPS Kwanza, com o código do associado (comissão dele).
 */

const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);
const num = (v: unknown) => Number(v ?? 0) || 0;
const DATA = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const DEFAULT_ORIGIN = 'https://loja.lpsvendas.com.de';
/** Só origens nossas (enviadas pela ponte do Cloudflare em `x-lps-origin`). */
const OWN_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*(lpsvendas\.com\.de|pages\.dev)$/i;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** 1500 → «1.500 Kz» (o pt-PT não separa os milhares em números de 4 dígitos). */
const kz = (v: number) => `${String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} Kz`;

class ShareItem {
  @IsString() @MaxLength(60) companyCode!: string;
  @IsString() @MaxLength(80) productCode!: string;
}
export class CreateShareDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ShareItem) items!: ShareItem[];
  /** Montagem JPEG 1200×630 (data URL, ≤ 600 KB) feita no aparelho. */
  @IsOptional() @IsString() @MaxLength(820_000) @Matches(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/) image?: string;
}

interface Item { c: string; p: string }
interface Row { companyCode: string; productCode: string; name: string; imageUrl: string | null; grossPrice: unknown; companyName: string }

@Injectable()
export class KwanzaShareService {
  constructor(private readonly prisma: PrismaService, private readonly kwanza: KwanzaService) {}

  private async listings(items: Item[]): Promise<Row[]> {
    if (!items.length) return [];
    const keys = items.map((i) => `${i.c}::${i.p}`);
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT l."companyCode", l."productCode", l.name, l."imageUrl", l."grossPrice", l."companyName"
      FROM ${T('kwanza_listings')} l WHERE l.active = TRUE AND (l."companyCode" || '::' || l."productCode") = ANY(${keys}::text[])`);
    // Mantém a ordem escolhida pelo associado (os 4 primeiros são os da imagem).
    const by = new Map(rows.map((r) => [`${r.companyCode}::${r.productCode}`, r]));
    return keys.map((k) => by.get(k)).filter((r): r is Row => !!r);
  }

  async create(auth: string | undefined, d: CreateShareDto) {
    const a = await this.kwanza.verify(auth);
    const seen = new Set<string>();
    const items: Item[] = [];
    for (const i of d.items) { const k = `${i.companyCode}::${i.productCode}`; if (!seen.has(k)) { seen.add(k); items.push({ c: i.companyCode, p: i.productCode }); } }
    const rows = await this.listings(items);
    if (!rows.length) throw new BadRequestException('Nenhum dos produtos escolhidos está à venda.');
    const valid = rows.map((r) => ({ c: r.companyCode, p: r.productCode }));
    const title = rows.length === 1 ? rows[0].name : `${rows.length} produtos no LPS Kwanza`;
    const id = randomBytes(8).toString('base64url');
    const image = d.image && DATA.test(d.image) ? d.image : null;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_shares')} (id, "associateId", "associateCode", items, title, image, "createdAt")
      VALUES (${id}, ${a.id}::uuid, ${a.code}, ${JSON.stringify(valid)}::jsonb, ${title.slice(0, 160)}, ${image}, now())`);
    return { id, path: `/kwanza/s/${id}`, count: valid.length };
  }

  async get(id: string) {
    if (!/^[A-Za-z0-9_-]{6,16}$/.test(id)) throw new NotFoundException('Partilha não encontrada.');
    const r = await this.prisma.$queryRaw<{ id: string; associateCode: string; items: unknown; title: string; image: string | null; name: string | null; createdAt: Date }[]>(Prisma.sql`
      SELECT s.id, s."associateCode", s.items, s.title, s.image, a.name, s."createdAt"
      FROM ${T('kwanza_shares')} s LEFT JOIN ${T('kwanza_associates')} a ON a.id = s."associateId" WHERE s.id = ${id} LIMIT 1`);
    if (!r[0]) throw new NotFoundException('Partilha não encontrada.');
    const items = (Array.isArray(r[0].items) ? r[0].items : []) as Item[];
    return { ...r[0], items };
  }

  /** Dados para a página da lista partilhada na loja (#/s/<id>). */
  async publicView(id: string) {
    const s = await this.get(id);
    return { id: s.id, associateCode: s.associateCode, associateName: s.name, items: s.items.map((i) => ({ companyCode: i.c, productCode: i.p })) };
  }

  /** Página para os robôs das redes sociais (Open Graph) que segue logo para o LPS Kwanza. */
  async page(id: string, originHeader?: string) {
    const origin = originHeader && OWN_ORIGIN.test(originHeader) ? originHeader : DEFAULT_ORIGIN;
    const s = await this.get(id);
    const rows = await this.listings(s.items);
    const one = rows.length === 1 ? rows[0] : null;
    const target = one
      ? `${origin}/kwanza#/p/${encodeURIComponent(one.companyCode)}/${encodeURIComponent(one.productCode)}/${encodeURIComponent(s.associateCode)}`
      : `${origin}/kwanza#/s/${encodeURIComponent(s.id)}`;
    const title = one ? `${one.name} — ${kz(num(one.grossPrice))}` : `${rows.length || s.items.length} produtos à venda no LPS Kwanza`;
    const desc = one
      ? `${one.companyName} · Compre no LPS Kwanza com entrega e pagamento seguro.`
      : rows.slice(0, 4).map((r) => `${r.name} (${kz(num(r.grossPrice))})`).join(' · ').slice(0, 280);
    const img = `${origin}/kwanza/s/${encodeURIComponent(s.id)}/img`;
    const url = `${origin}/kwanza/s/${encodeURIComponent(s.id)}`;
    return `<!doctype html><html lang="pt"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="product"><meta property="og:site_name" content="LPS Kwanza">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(img)}"><meta property="og:image:secure_url" content="${esc(img)}">
<meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(title)}"><meta property="og:locale" content="pt_PT">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<link rel="canonical" href="${esc(url)}">
</head><body style="font-family:system-ui,sans-serif;text-align:center;padding:40px">
<p><a href="${esc(target)}">${esc(title)}</a></p>
<script>location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')});</script>
</body></html>`;
  }

  /** Imagem da pré-visualização: a montagem guardada ou a foto do 1.º produto. */
  async image(id: string): Promise<{ mime: string; data: Buffer } | { redirect: string }> {
    const s = await this.get(id);
    const own = s.image ? DATA.exec(s.image) : null;
    if (own) return { mime: own[1], data: Buffer.from(own[2], 'base64') };
    const rows = await this.listings(s.items);
    const src = rows.find((r) => !!r.imageUrl)?.imageUrl ?? null;
    if (!src) return { redirect: `${DEFAULT_ORIGIN}/kwanza-icon-512.png` };
    const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(src);
    if (m) return { mime: m[1], data: Buffer.from(m[2], 'base64') };
    if (/^https:\/\//.test(src)) return { redirect: src };
    throw new NotFoundException();
  }
}

@ApiTags('kwanza')
@Controller('kwanza')
export class KwanzaShareController {
  constructor(private readonly s: KwanzaShareService) {}

  @Public() @Post('me/shares') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Cria uma partilha (um, vários ou todos os produtos) com pré-visualização própria' })
  create(@Body() d: CreateShareDto, @Headers('authorization') a?: string) { return this.s.create(a, d); }

  @Public() @Get('shares/:id') @ApiOperation({ summary: 'Produtos de uma partilha (página da lista no LPS Kwanza)' })
  view(@Param('id') id: string) { return this.s.publicView(id); }

  @Public() @Get('s/:id') @ApiOperation({ summary: 'Ligação partilhada: Open Graph para as redes sociais e reencaminhamento' })
  async page(@Param('id') id: string, @Headers('x-lps-origin') origin: string | undefined, @Res() res: Response) {
    let html: string;
    try { html = await this.s.page(id, origin); } catch { res.redirect(302, `${DEFAULT_ORIGIN}/kwanza`); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    // A página só reencaminha; o CSP global da API bloquearia o script de reencaminhamento.
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https: data:");
    res.end(html);
  }

  @Public() @Get('s/:id/img') @ApiOperation({ summary: 'Imagem da pré-visualização da partilha' })
  async img(@Param('id') id: string, @Res() res: Response) {
    const r = await this.s.image(id).catch(() => ({ redirect: `${DEFAULT_ORIGIN}/kwanza-icon-512.png` }));
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if ('redirect' in r) { res.setHeader('Cache-Control', 'public, max-age=3600'); res.redirect(302, r.redirect); return; }
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(r.data);
  }
}
