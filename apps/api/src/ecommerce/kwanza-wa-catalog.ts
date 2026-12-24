import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NotifyFanoutService, type ShopCatalog, type ShopCompany, type ShopItem, type ShopOrder } from '../common/notify/notify-fanout.service';
import { assertValidSchemaName, PrismaService } from '../prisma/prisma.service';
import { KwanzaService } from './kwanza.service';
import { MediaR2Service } from './media-r2';
import { withMediaUrls } from './kwanza-media';
import { fold, onlyInName, score, words } from './kwanza-search';

const STORE_URL = (process.env.STORE_URL || 'https://loja.lpsvendas.com.de').replace(/\/+$/, '');
const API_PUBLIC = (process.env.PUBLIC_API_URL || 'https://ndombaxi-api-bwwr.onrender.com').replace(/\/+$/, '');
const e = encodeURIComponent;

type Post = Awaited<ReturnType<KwanzaService['posts']>>[number];

/**
 * Catálogo do LPS Kwanza para o assistente do WhatsApp: exatamente o que o cliente vê no site
 * (publicações dos associados, com o preço e a ligação do associado).
 */
@Injectable()
export class KwanzaWaCatalog implements ShopCatalog, OnModuleInit {
  private cache: { at: number; rows: Post[] } | null = null;
  private readonly log = new Logger(KwanzaWaCatalog.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly kwanza: KwanzaService,
    private readonly r2: MediaR2Service,
    private readonly fanout: NotifyFanoutService,
  ) {}

  onModuleInit(): void { this.fanout.setShopCatalog(this); }

  private async all(): Promise<Post[]> {
    if (this.cache && this.cache.at > Date.now() - 60_000) return this.cache.rows;
    const raw = await this.kwanza.posts();
    const rows = withMediaUrls(raw as never[], API_PUBLIC, await this.r2.resolver().catch(() => null)) as unknown as Post[];
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  private item(p: Post): ShopItem {
    const a = (p.associate as { code?: string } | undefined)?.code;
    const img = typeof p.imageUrl === 'string' && /^https:\/\//.test(p.imageUrl) ? p.imageUrl : null;
    return {
      name: String(p.name ?? ''), price: Number(p.grossPrice) || 0, oldPrice: p.listPrice == null ? null : Number(p.listPrice),
      company: String(p.companyName ?? ''), inStock: !!p.inStock, category: p.category ? String(p.category) : null, image: img,
      url: `${STORE_URL}/kwanza#/p/${e(String(p.companyCode))}/${e(String(p.productCode))}${a ? `/${e(a)}` : ''}`,
    };
  }

  /** Um produto aparece uma vez (o mais barato entre os associados que o publicam), com a foto de quem a tiver. */
  private unique(rows: Post[]): Post[] {
    const best = new Map<string, Post>();
    for (const p of rows) {
      const k = `${p.companyCode}|${p.productCode}`;
      const cur = best.get(k);
      if (!cur) { best.set(k, p); continue; }
      const [win, lose] = Number(p.grossPrice) < Number(cur.grossPrice) ? [p, cur] : [cur, p];
      best.set(k, win.imageUrl || !lose.imageUrl ? win : { ...win, imageUrl: lose.imageUrl });
    }
    return [...best.values()];
  }

  async products(query: string, limit: number): Promise<ShopItem[]> {
    const ws = words(query);
    if (!ws.length) return [];
    const ranked = this.unique(await this.all())
      .map((p) => ({ p, s: score(p, ws) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || Number(b.p.inStock) - Number(a.p.inStock) || Number(!!b.p.imageUrl) - Number(!!a.p.imageUrl) || Number(b.p.sold) - Number(a.p.sold));
    return ranked.slice(0, limit).map((x) => ({ ...this.item(x.p), other: onlyInName(x.p.name, ws) }));
  }

  async news(limit: number): Promise<ShopItem[]> {
    const rows = this.unique(await this.all()).filter((p) => p.inStock)
      .sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')));
    return rows.slice(0, limit).map((p) => this.item(p));
  }

  async promos(limit: number): Promise<ShopItem[]> {
    const rows = this.unique(await this.all()).filter((p) => p.inStock && p.listPrice != null && Number(p.listPrice) > Number(p.grossPrice))
      .sort((a, b) => (Number(b.listPrice) - Number(b.grossPrice)) / Number(b.listPrice) - (Number(a.listPrice) - Number(a.grossPrice)) / Number(a.listPrice));
    return rows.slice(0, limit).map((p) => this.item(p));
  }

  async companies(query: string, limit: number): Promise<ShopCompany[]> {
    const ws = words(query);
    const by = new Map<string, { name: string; code: string; n: number; cats: Set<string>; hay: string }>();
    for (const p of this.unique(await this.all())) {
      const k = String(p.companyCode);
      const c = by.get(k) ?? { name: String(p.companyName ?? k), code: k, n: 0, cats: new Set<string>(), hay: '' };
      c.n++;
      if (p.category) c.cats.add(String(p.category));
      c.hay += ` ${fold(`${p.companyName ?? ''} ${p.category ?? ''} ${p.name ?? ''}`)}`;
      by.set(k, c);
    }
    let list = [...by.values()];
    if (ws.length) list = list.filter((c) => ws.some((w) => c.hay.includes(w.length > 4 ? w.slice(0, -1) : w)));
    return list.sort((a, b) => b.n - a.n).slice(0, limit)
      .map((c) => ({ name: c.name, code: c.code, products: c.n, categories: [...c.cats].slice(0, 4), url: `${STORE_URL}/kwanza#/loja/${e(c.code)}` }));
  }

  /** Compras deste número no LPS Kwanza, com o estado atual na loja. */
  async orders(phone: string, limit: number): Promise<ShopOrder[]> {
    // Só números angolanos (+244): as compras do LPS Kwanza são guardadas com os 9 dígitos locais,
    // e um número estrangeiro com os mesmos 9 dígitos nunca pode ver as compras de outra pessoa.
    const d = phone.replace(/\D/g, '');
    if (!/^2449\d{8}$/.test(d)) return [];
    const nine = d.slice(-9);
    const ko = await this.prisma.$queryRaw<{ orderId: string; orderNumber: string; companyCode: string; createdAt: Date; schemaName: string; name: string }[]>(Prisma.sql`
      SELECT o."orderId"::text AS "orderId", o."orderNumber", o."companyCode", o."createdAt", c."schemaName", c.name
      FROM nexus_public."kwanza_orders" o JOIN nexus_public.companies c ON c.id = o."companyId"
      WHERE o.phone = ${nine} ORDER BY o."createdAt" DESC LIMIT ${limit}`);
    const out: ShopOrder[] = [];
    let failed = 0;
    for (const k of ko) {
      // Uma empresa com problema não esconde as compras das outras; o estado nunca é inventado.
      let w: { status: string; total: string | null }[] = [];
      try {
        assertValidSchemaName(k.schemaName);
        w = await this.prisma.runInTenant(k.schemaName, (tx) => tx.$queryRaw<{ status: string; total: string | null }[]>(Prisma.sql`
          SELECT status, gross_total::text AS total FROM web_orders WHERE id = ${k.orderId}::uuid`));
      } catch (e) {
        failed++;
        this.log.warn(`estado da compra ${k.orderNumber}: ${(e as Error).message}`);
      }
      out.push({ number: k.orderNumber, company: k.name, status: w[0]?.status ?? 'UNKNOWN', total: w[0]?.total == null ? null : Number(w[0].total), at: k.createdAt, url: `${STORE_URL}/kwanza#/compras` });
    }
    // Nenhuma consulta funcionou: o erro sobe (o assistente pede para tentar daqui a pouco).
    if (ko.length && failed === ko.length) throw new Error('Não foi possível ler o estado das compras.');
    return out;
  }
}
