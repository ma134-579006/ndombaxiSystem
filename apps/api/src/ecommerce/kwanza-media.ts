import { Controller, Get, Injectable, NotFoundException, Param, ParseIntPipe, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Imagens do marketplace por endereço próprio, com cache. A lista de produtos levava-as em
 * base64 (260 KB para 2 produtos, repetidos a cada atualização): com centenas de produtos
 * a loja não abria.
 */
const DATA = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);
const ver = (src: string) => createHash('sha1').update(src).digest('hex').slice(0, 10);
const e = encodeURIComponent;
/** Endereço público dos ficheiros do R2 (o mesmo que aparece nas imagens dos produtos). */
const R2_FILES = 'https://ficheiros.lpsvendas.com.de/ficheiros';

export interface MediaRow { postId?: unknown; companyCode: unknown; productCode: unknown; imageUrl?: unknown; gallery?: unknown; postImages?: unknown; associate?: unknown }

/** Troca as imagens base64 pelos endereços; os endereços https que já existam ficam como estão. */
export function withMediaUrls<R extends MediaRow>(rows: R[], origin: string, r2?: ((src: string) => string | null) | null): R[] {
  const swap = (src: unknown, path: string) => (typeof src === 'string' && DATA.test(src) ? r2?.(src) ?? `${origin}/kwanza/media/${path}?v=${ver(src)}` : src);
  return rows.map((r) => {
    const own = Array.isArray(r.postImages) && r.postImages.length > 0;
    const base = own ? `p/${e(String(r.postId))}` : `l/${e(String(r.companyCode))}/${e(String(r.productCode))}`;
    return {
      ...r,
      imageUrl: swap(r.imageUrl, `${base}/0`),
      gallery: Array.isArray(r.gallery) ? r.gallery.map((g, i) => swap(g, `${base}/${i + 1}`)) : r.gallery,
      ...(own ? { postImages: (r.postImages as unknown[]).map((g, i) => swap(g, `p/${e(String(r.postId))}/${i}`)) } : {}),
      // A foto do associado ia em base64 em CADA publicação (~20 KB × 2000 = 40 MB): a loja congelava.
      ...(r.associate && typeof r.associate === 'object' && 'code' in r.associate
        ? { associate: { ...(r.associate as Record<string, unknown>), photoUrl: swap((r.associate as Record<string, unknown>).photoUrl, `a/${e(String((r.associate as Record<string, unknown>).code))}`) } }
        : {}),
    };
  });
}

/**
 * «Minhas associações»: as imagens em base64 passam a endereços. Com a afiliação aprovada, pela
 * publicação (a mesma ordem de `post`: associado, empresa, produto); senão, pelo produto.
 */
export function affiliationMedia<R extends { id: unknown; status: unknown; companyCode: unknown; productCode: unknown; imageUrl?: unknown; postImages?: unknown; companyImages?: unknown }>(rows: R[], origin: string, r2?: ((src: string) => string | null) | null): R[] {
  return rows.map((r) => {
    const own = Array.isArray(r.postImages) ? (r.postImages as string[]) : [];
    const company = Array.isArray(r.companyImages) ? (r.companyImages as string[]) : [];
    const approved = r.status === 'APPROVED';
    const swap = (src: string, i: number) => {
      if (!DATA.test(src)) return src;
      const hit = r2?.(src);
      if (hit) return hit;
      return approved ? `${origin}/kwanza/media/p/${e(String(r.id))}/${i}?v=${ver(src)}` : src;
    };
    const own2 = own.map((x, i) => swap(x, i));
    const company2 = company.map((x, i) => swap(x, own.length + i));
    return { ...r, postImages: own2, companyImages: company2, imageUrl: own2[0] ?? company2[0] ?? null };
  });
}

/** Origem pública do pedido (Render ou Railway): https fora do computador local. */
export function originOf(host: string | undefined): string {
  const h = (host ?? '').trim();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(h)) return '';
  return `${/^(localhost|127\.0\.0\.1)(:|$)/.test(h) ? 'http' : 'https'}://${h}`;
}

@Injectable()
export class KwanzaMediaService {
  constructor(private readonly prisma: PrismaService) {}

  private open(src: unknown) {
    const m = typeof src === 'string' ? DATA.exec(src) : null;
    if (!m) throw new NotFoundException();
    return { mime: m[1], data: Buffer.from(m[2], 'base64') };
  }
  async listing(company: string, product: string, i: number) {
    const rows = await this.prisma.$queryRaw<{ imageUrl: string | null; gallery: unknown }[]>(Prisma.sql`
      SELECT "imageUrl", gallery FROM ${T('kwanza_listings')} WHERE "companyCode" = ${company} AND "productCode" = ${product} AND active = TRUE LIMIT 1`);
    const g = Array.isArray(rows[0]?.gallery) ? rows[0].gallery : [];
    return this.open(i === 0 ? rows[0]?.imageUrl : g[i - 1]);
  }
  async post(id: string, i: number) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException();
    const rows = await this.prisma.$queryRaw<{ postImages: unknown; companyImages: unknown; imageUrl: string | null; gallery: unknown }[]>(Prisma.sql`
      SELECT f."postImages", f."companyImages", l."imageUrl", l.gallery FROM ${T('kwanza_affiliations')} f
      LEFT JOIN ${T('kwanza_listings')} l ON l."companyId" = f."companyId" AND l."productCode" = f."productCode"
      WHERE f.id = ${id}::uuid AND f.status = 'APPROVED' LIMIT 1`);
    const r0 = rows[0];
    const all = [...new Set([
      ...(Array.isArray(r0?.postImages) ? r0.postImages : []), ...(Array.isArray(r0?.companyImages) ? r0.companyImages : []),
      ...(r0?.imageUrl ? [r0.imageUrl] : []), ...(Array.isArray(r0?.gallery) ? r0.gallery : []),
    ].filter((x) => typeof x === 'string' && !!x))];
    return this.open(all[i] ?? null);
  }
  /** Logótipo ATUAL da empresa (o do painel): muda lá → muda no marketplace. */
  async company(code: string): Promise<{ mime: string; data: Buffer } | { redirect: string }> {
    const c = await this.prisma.company.findUnique({ where: { code }, select: { schemaName: true, status: true } });
    if (!c || c.status !== 'ACTIVE') throw new NotFoundException();
    const rows = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$queryRaw<{ logo_url: string | null }[]>(Prisma.sql`SELECT logo_url FROM site_settings LIMIT 1`)).catch(() => []);
    const logo = rows[0]?.logo_url ?? null;
    if (logo && /^https:\/\//.test(logo)) return { redirect: logo };
    return this.open(logo);
  }
  async associate(code: string) {
    const rows = await this.prisma.$queryRaw<{ photoUrl: string | null }[]>(Prisma.sql`
      SELECT "photoUrl" FROM ${T('kwanza_associates')} WHERE code = ${code.toUpperCase()} AND status = 'ACTIVE' LIMIT 1`);
    return this.open(rows[0]?.photoUrl ?? null);
  }
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza/media')
export class KwanzaMediaController {
  constructor(private readonly media: KwanzaMediaService) {}
  private send(res: Response, r: { mime: string; data: Buffer }, cache = 'public, max-age=604800, immutable') {
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(r.data);
  }
  @Get('l/:company/:product/:i') @ApiOperation({ summary: 'Imagem de um produto do marketplace' })
  async l(@Param('company') c: string, @Param('product') p: string, @Param('i', ParseIntPipe) i: number, @Res() res: Response) { this.send(res, await this.media.listing(c, p, i)); }
  @Get('p/:id/:i') @ApiOperation({ summary: 'Imagem de uma publicação de associado' })
  async p(@Param('id') id: string, @Param('i', ParseIntPipe) i: number, @Res() res: Response) { this.send(res, await this.media.post(id, i)); }
  @Get('c/:code') @ApiOperation({ summary: 'Logótipo atual de uma empresa do marketplace' })
  async c(@Param('code') code: string, @Res() res: Response) {
    const r = await this.media.company(code);
    // Cache curto: o logótipo novo aparece em minutos, sem reenviar o catálogo.
    // O redirecionamento também precisa de CORP cross-origin: com o «same-origin» global
    // (helmet) o navegador bloqueava o logótipo na loja (outro domínio).
    if ('redirect' in r) { res.setHeader('Cache-Control', 'public, max-age=300'); res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); res.redirect(302, r.redirect); return; }
    this.send(res, r, 'public, max-age=300');
  }
  /**
   * Fotografias do R2 (ficheiros.lpsvendas.com.de) servidas com CORS: o domínio do R2 não as envia
   * com Access-Control-Allow-Origin e a loja precisa delas para montar a imagem da partilha (canvas).
   * Só nomes de ficheiro do próprio R2 (hash + extensão): não serve para ir buscar outros endereços.
   */
  @Get('f/:name') @ApiOperation({ summary: 'Fotografia do R2 com CORS (montagem da imagem de partilha)' })
  async f(@Param('name') name: string, @Res() res: Response) {
    if (!/^[a-f0-9]{16,64}\.(?:jpe?g|png|webp|gif)$/i.test(name)) throw new NotFoundException();
    const r = await fetch(`${R2_FILES}/${name}`, { signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null);
    const mime = r?.headers.get('content-type') ?? '';
    const len = Number(r?.headers.get('content-length') ?? 0);
    if (!r || !r.ok || !/^image\/(jpeg|png|webp|gif)$/.test(mime) || len > 12_000_000) throw new NotFoundException();
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 12_000_000) throw new NotFoundException();
    this.send(res, { mime, data });
  }
  @Get('a/:code') @ApiOperation({ summary: 'Foto de perfil de um associado' })
  async a(@Param('code') code: string, @Res() res: Response) { this.send(res, await this.media.associate(code)); }
}
