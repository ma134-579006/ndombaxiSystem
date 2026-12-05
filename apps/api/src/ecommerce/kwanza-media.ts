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

export interface MediaRow { postId?: unknown; companyCode: unknown; productCode: unknown; imageUrl?: unknown; gallery?: unknown; postImages?: unknown }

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
    };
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
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza/media')
export class KwanzaMediaController {
  constructor(private readonly media: KwanzaMediaService) {}
  private send(res: Response, r: { mime: string; data: Buffer }) {
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(r.data);
  }
  @Get('l/:company/:product/:i') @ApiOperation({ summary: 'Imagem de um produto do marketplace' })
  async l(@Param('company') c: string, @Param('product') p: string, @Param('i', ParseIntPipe) i: number, @Res() res: Response) { this.send(res, await this.media.listing(c, p, i)); }
  @Get('p/:id/:i') @ApiOperation({ summary: 'Imagem de uma publicação de associado' })
  async p(@Param('id') id: string, @Param('i', ParseIntPipe) i: number, @Res() res: Response) { this.send(res, await this.media.post(id, i)); }
}
