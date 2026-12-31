import { salePrice } from './kwanza-price';
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { KwanzaMediaService } from './kwanza-media';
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
const IMG_DATA = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
const R2 = /^https:\/\/ficheiros\.lpsvendas\.com\.de\/ficheiros\/[a-f0-9]{16,64}\.(?:jpe?g|png|webp|gif)$/i;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** 1500 → «1.500 Kz» (o pt-PT não separa os milhares em números de 4 dígitos). */
const kz = (v: number) => `${String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} Kz`;

/** Página Open Graph (WhatsApp, Facebook, Telegram, X…) que reencaminha logo para o LPS Kwanza. */
function ogPage(o: { title: string; desc: string; url: string; target: string; img: string | null; size: boolean }) {
  const { title, desc, url, target, img } = o;
  const image = img ? `<meta property="og:image" content="${esc(img)}"><meta property="og:image:secure_url" content="${esc(img)}">
${o.size ? '<meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">' : ''}
<meta property="og:image:alt" content="${esc(title)}"><meta name="twitter:image" content="${esc(img)}">` : '';
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="product"><meta property="og:site_name" content="LPS Kwanza">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">${image}<meta property="og:locale" content="pt_PT">
<meta name="twitter:card" content="${img ? 'summary_large_image' : 'summary'}"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<link rel="canonical" href="${esc(url)}">
</head><body style="font-family:system-ui,sans-serif;text-align:center;padding:40px">
<p><a href="${esc(target)}">${esc(title)}</a></p>
<script>location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')});</script>
</body></html>`;
}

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
  constructor(private readonly prisma: PrismaService, private readonly kwanza: KwanzaService, private readonly media: KwanzaMediaService) {}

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
    const priced = new Map((await this.kwanza.markupsByCompany(rows.map((r) => r.companyCode), s.associateCode)));
    for (const r of rows) r.grossPrice = salePrice(num(r.grossPrice), priced.get(r.companyCode)?.[r.productCode] ?? 0);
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
    return ogPage({ title, desc, url, target, img, size: !!s.image });
  }

  /** Imagem da pré-visualização: a montagem guardada ou a foto do 1.º produto. */
  async image(id: string): Promise<{ mime: string; data: Buffer } | { redirect: string }> {
    const s = await this.get(id);
    const own = s.image ? DATA.exec(s.image) : null;
    if (own) return { mime: own[1], data: Buffer.from(own[2], 'base64') };
    for (const i of s.items.slice(0, 8)) {
      const src = (await this.pics(i.c, i.p, s.associateCode))[0];
      if (src) return this.serve(src);
    }
    throw new NotFoundException();
  }

  /**
   * Fotografias de um produto pela ordem certa para a partilha: as que o ASSOCIADO pôs na publicação
   * dele, as que a empresa lhe deu, depois as do produto. Nunca o logótipo do LPS Kwanza/LPS Vendas.
   */
  async pics(company: string, product: string, ref?: string | null): Promise<string[]> {
    const code = ref && /^[A-Za-z0-9_-]{1,40}$/.test(ref) ? ref.toUpperCase() : '';
    const rows = await this.prisma.$queryRaw<{ name: string; grossPrice: unknown; companyName: string; imageUrl: string | null; gallery: unknown; postImages: unknown; companyImages: unknown }[]>(Prisma.sql`
      SELECT l.name, l."grossPrice", l."companyName", l."imageUrl", l.gallery, f."postImages", f."companyImages"
      FROM ${T('kwanza_listings')} l
      LEFT JOIN ${T('kwanza_associates')} a ON a.code = ${code}
      LEFT JOIN ${T('kwanza_affiliations')} f ON f."companyId" = l."companyId" AND f."productCode" = l."productCode" AND f."associateId" = a.id AND f.status = 'APPROVED'
      WHERE l."companyCode" = ${company} AND l."productCode" = ${product} AND l.active = TRUE LIMIT 1`);
    const r = rows[0];
    if (!r) return [];
    const arr = (v: unknown) => (Array.isArray(v) ? v : []);
    return [...new Set([...arr(r.postImages), ...arr(r.companyImages), r.imageUrl, ...arr(r.gallery)]
      .filter((x): x is string => typeof x === 'string' && (IMG_DATA.test(x) || /^https:\/\//.test(x))))];
  }

  /** Bytes de uma imagem (base64 guardada, ou fotografia do R2 descarregada) ou reencaminhamento. */
  private async serve(src: string): Promise<{ mime: string; data: Buffer } | { redirect: string }> {
    const m = IMG_DATA.exec(src);
    if (m) return { mime: m[1].replace('jpg', 'jpeg'), data: Buffer.from(m[2], 'base64') };
    // Fotografias do R2: servidas daqui (o WhatsApp nem sempre segue reencaminhamentos para outro domínio).
    if (R2.test(src)) {
      const r = await fetch(src, { signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null);
      const mime = r?.headers.get('content-type') ?? '';
      if (r?.ok && /^image\/(jpeg|png|webp|gif)$/.test(mime)) {
        const data = Buffer.from(await r.arrayBuffer());
        if (data.length <= 12_000_000) return { mime, data };
      }
    }
    return { redirect: src };
  }

  /** Página de UM produto para as redes (imagem do produto) que segue para o produto no LPS Kwanza. */
  async productPage(company: string, product: string, ref: string, q: string | undefined, originHeader?: string) {
    const origin = originHeader && OWN_ORIGIN.test(originHeader) ? originHeader : DEFAULT_ORIGIN;
    const refOk = /^[A-Za-z0-9_-]{1,40}$/.test(ref) ? ref : '';
    const rows = await this.prisma.$queryRaw<{ name: string; grossPrice: unknown; companyName: string }[]>(Prisma.sql`
      SELECT name, "grossPrice", "companyName" FROM ${T('kwanza_listings')} WHERE "companyCode" = ${company} AND "productCode" = ${product} AND active = TRUE LIMIT 1`);
    const l = rows[0];
    if (!l) throw new NotFoundException('Produto indisponível.');
    // O preço da partilha é o que o cliente encontra na página.
    if (refOk) l.grossPrice = (await this.kwanza.listing(company, product, refOk).catch(() => l)).grossPrice;
    const qty = q && /^\d{1,2}$/.test(q) && Number(q) > 1 ? `?q=${q}` : '';
    const seg = `${encodeURIComponent(company)}/${encodeURIComponent(product)}`;
    const target = `${origin}/kwanza#/p/${seg}${refOk ? `/${encodeURIComponent(refOk)}` : ''}${qty}`;
    const url = `${origin}/kwanza/v/${seg}/${encodeURIComponent(refOk || '-')}${qty}`;
    const hasImg = (await this.pics(company, product, refOk)).length > 0;
    const img = hasImg ? `${origin}/kwanza/v/${seg}/${encodeURIComponent(refOk || '-')}/img` : null;
    const title = `${l.name} — ${kz(num(l.grossPrice))}`;
    const desc = `${l.companyName} · Compre no LPS Kwanza com entrega e pagamento seguro.`;
    return ogPage({ title, desc, url, target, img, size: false });
  }

  /** Página de uma LOJA para as redes: o logótipo da empresa (ou a foto de um produto dela). */
  async shopPage(company: string, originHeader?: string) {
    const origin = originHeader && OWN_ORIGIN.test(originHeader) ? originHeader : DEFAULT_ORIGIN;
    const rows = await this.prisma.$queryRaw<{ companyName: string; n: bigint }[]>(Prisma.sql`
      SELECT max("companyName") AS "companyName", COUNT(*) AS n FROM ${T('kwanza_listings')} WHERE "companyCode" = ${company} AND active = TRUE HAVING COUNT(*) > 0`);
    const c = rows[0];
    if (!c) throw new NotFoundException('Loja indisponível.');
    const seg = encodeURIComponent(company);
    const hasImg = !!(await this.shopImage(company).catch(() => null));
    const n = Number(c.n);
    return ogPage({
      title: c.companyName, desc: `${n} ${n === 1 ? 'produto' : 'produtos'} à venda no LPS Kwanza, com entrega e pagamento seguro.`,
      url: `${origin}/kwanza/l/${seg}`, target: `${origin}/kwanza#/loja/${seg}`, img: hasImg ? `${origin}/kwanza/l/${seg}/img` : null, size: false,
    });
  }

  async shopImage(company: string) {
    const logo = await this.media.company(company).catch(() => null);
    if (logo) return 'redirect' in logo ? this.serve(logo.redirect) : logo;
    const rows = await this.prisma.$queryRaw<{ imageUrl: string }[]>(Prisma.sql`
      SELECT "imageUrl" FROM ${T('kwanza_listings')} WHERE "companyCode" = ${company} AND active = TRUE AND coalesce("imageUrl", '') <> '' LIMIT 1`);
    if (!rows[0]) throw new NotFoundException();
    return this.serve(rows[0].imageUrl);
  }

  async productImage(company: string, product: string, ref: string) {
    const src = (await this.pics(company, product, ref === '-' ? '' : ref))[0];
    if (!src) throw new NotFoundException();
    return this.serve(src);
  }
}

/** Página que só reencaminha: o CSP global da API bloquearia o script de reencaminhamento. */
function sendPage(res: Response, html: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https: data:");
  res.end(html);
}

/** Envia a imagem; sem foto → 404 (a rede não mostra imagem), NUNCA o logótipo do LPS Kwanza. */
function sendImage(res: Response, r: { mime: string; data: Buffer } | { redirect: string } | null, cache: string) {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (!r) { res.status(404).end(); return; }
  if ('redirect' in r) { res.setHeader('Cache-Control', 'public, max-age=3600'); res.redirect(302, r.redirect); return; }
  res.setHeader('Content-Type', r.mime);
  res.setHeader('Cache-Control', cache);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(r.data);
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
    sendImage(res, await this.s.image(id).catch(() => null), 'public, max-age=604800, immutable');
  }

  /** Ligação de UM produto (Gerar link / Copiar): as redes mostram a foto do produto, não o logótipo. */
  @Public() @Get('v/:c/:p/:ref') @ApiOperation({ summary: 'Ligação de produto do associado: Open Graph com a foto do produto e reencaminhamento' })
  async product(@Param('c') c: string, @Param('p') p: string, @Param('ref') ref: string, @Query('q') q: string | undefined, @Headers('x-lps-origin') origin: string | undefined, @Res() res: Response) {
    let html: string;
    try { html = await this.s.productPage(c, p, ref === '-' ? '' : ref, q, origin); }
    catch { res.redirect(302, `${origin && OWN_ORIGIN.test(origin) ? origin : DEFAULT_ORIGIN}/kwanza#/p/${encodeURIComponent(c)}/${encodeURIComponent(p)}`); return; }
    sendPage(res, html);
  }

  /** Ligação de uma loja («Partilhar» na página da loja). */
  @Public() @Get('l/:c') @ApiOperation({ summary: 'Ligação de uma loja: Open Graph com o logótipo da empresa e reencaminhamento' })
  async shop(@Param('c') c: string, @Headers('x-lps-origin') origin: string | undefined, @Res() res: Response) {
    let html: string;
    try { html = await this.s.shopPage(c, origin); }
    catch { res.redirect(302, `${origin && OWN_ORIGIN.test(origin) ? origin : DEFAULT_ORIGIN}/kwanza#/loja/${encodeURIComponent(c)}`); return; }
    sendPage(res, html);
  }

  @Public() @Get('l/:c/img') @ApiOperation({ summary: 'Logótipo (ou produto) da loja para a pré-visualização nas redes' })
  async shopImg(@Param('c') c: string, @Res() res: Response) { sendImage(res, await this.s.shopImage(c).catch(() => null), 'public, max-age=3600'); }

  @Public() @Get('v/:c/:p/:ref/img') @ApiOperation({ summary: 'Foto do produto para a pré-visualização nas redes' })
  async productImg(@Param('c') c: string, @Param('p') p: string, @Param('ref') ref: string, @Res() res: Response) {
    // Cache curto: a empresa ou o associado podem trocar a foto.
    sendImage(res, await this.s.productImage(c, p, ref).catch(() => null), 'public, max-age=3600');
  }
}
