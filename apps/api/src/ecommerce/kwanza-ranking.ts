import { Body, Controller, Get, HttpCode, HttpStatus, Injectable, OnModuleDestroy, OnModuleInit, Post, Put, Req } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';

/*
 * LPS KWANZA — ORDENAÇÃO «ESTILO FACEBOOK».
 * Segue as etapas que a Meta descreve publicamente para o feed: inventário → sinais → previsões →
 * pontuação de relevância → diversidade. Aqui o servidor junta os SINAIS GLOBAIS de cada produto
 * (tendência recente com decaimento, gostos, avaliações) e a localização das lojas; a pontuação
 * PESSOAL (GPS, gostos e histórico do próprio cliente) é feita no aparelho — a posição exata e o
 * histórico nunca saem do telemóvel. Ver apps/store/src/kwanza/ranking.ts.
 */

const T = (t: string) => Prisma.raw(`nexus_public.${t}`);
/** Peso de cada interação na tendência (uma compra vale mais que uma visualização). */
const KIND_WEIGHT: Record<string, number> = { VIEW: 1, LIKE: 3, SAVE: 3, SHARE: 5, CART: 6, BUY: 10 };
const KINDS = Object.keys(KIND_WEIGHT);
/** O aparelho só pode enviar estes; a COMPRA é registada pelo servidor no checkout (não se falsifica). */
const CLIENT_KINDS = ['VIEW', 'LIKE', 'SAVE', 'SHARE', 'CART'];
/** Meia-vida da tendência: uma interação de há 3 dias vale metade de uma de hoje. */
const HALF_LIFE_DAYS = 3;

class EventItem {
  @IsString() @MaxLength(60) c!: string;
  @IsString() @MaxLength(80) p!: string;
  @IsIn(CLIENT_KINDS) k!: string;
}
class EventsDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) visitor!: string;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => EventItem) items!: EventItem[];
}
class GeoDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng!: number;
  @IsOptional() @IsString() @MaxLength(160) label?: string;
}

export interface KwanzaSignals {
  at: string;
  /** «empresa::produto» → [tendência, gostos, não gostos, média das avaliações, nº de avaliações] */
  products: Record<string, [number, number, number, number, number]>;
  /** código da empresa → [lat, lng] */
  geo: Record<string, [number, number]>;
}

@Injectable()
export class KwanzaRankingService implements OnModuleInit, OnModuleDestroy {
  private cache: { at: number; v: KwanzaSignals } | null = null;
  /** Cálculo em curso: pedidos simultâneos quando a cache expira esperam pelo mesmo (não repetem as agregações). */
  private computing: Promise<KwanzaSignals> | null = null;
  private purgeTimer: NodeJS.Timeout | null = null;
  constructor(private readonly prisma: PrismaService) {}

  /** Limpeza diária dos eventos com mais de 30 dias (agendada, não ao acaso). */
  onModuleInit() {
    const purge = () => void this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_events')} WHERE "createdAt" < now() - interval '30 days'`).catch(() => undefined);
    this.purgeTimer = setInterval(purge, 6 * 3600_000);
    this.purgeTimer.unref?.();
  }
  onModuleDestroy() { if (this.purgeTimer) clearInterval(this.purgeTimer); }

  /**
   * Identidade anónima para a deduplicação: o endereço IP (resumido, nunca guardado em claro).
   * O identificador enviado pelo aparelho não conta — mudá-lo não volta a contar a mesma interação.
   */
  static who(ip: string | undefined, visitor: string): string {
    const src = (ip ?? '').split(',')[0].trim() || visitor;
    return createHash('sha256').update(`kw-evt:${src}`).digest('base64url').slice(0, 22);
  }

  /** Compra registada pelo servidor (checkout do LPS Kwanza): é o sinal mais forte e não vem do aparelho. */
  async recordPurchase(companyCode: string, productCodes: string[], buyer: string) {
    const v = createHash('sha256').update(`kw-buy:${buyer}`).digest('base64url').slice(0, 22);
    const rows = [...new Set(productCodes)].slice(0, 50);
    if (!rows.length) return;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_events')} (id, "companyCode", "productCode", kind, visitor, "createdAt")
      VALUES ${Prisma.join(rows.map((p) => Prisma.sql`(gen_random_uuid(), ${companyCode}, ${p}, 'BUY', ${v}, now())`))}`).catch(() => undefined);
  }

  /** Regista interações (no máximo 50 de uma vez; repetidas do mesmo visitante no mesmo minuto não contam). */
  async record(visitor: string, items: Array<{ c: string; p: string; k: string }>) {
    const seen = new Set<string>();
    const rows = items.filter((i) => { const k = `${i.c}::${i.p}::${i.k}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!rows.length) return { ok: true as const, n: 0 };
    const values = Prisma.join(rows.map((i) => Prisma.sql`(gen_random_uuid(), ${i.c}, ${i.p}, ${i.k}, ${visitor}, now())`));
    // Anti-abuso: o mesmo visitante, produto e tipo só conta uma vez por minuto.
    // Só produtos que existem e estão à venda no marketplace (códigos inventados não entram).
    const n = await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_events')} (id, "companyCode", "productCode", kind, visitor, "createdAt")
      SELECT v.* FROM (VALUES ${values}) AS v(id, "companyCode", "productCode", kind, visitor, "createdAt")
      WHERE EXISTS (SELECT 1 FROM ${T('kwanza_listings')} l WHERE l."companyCode" = v."companyCode" AND l."productCode" = v."productCode" AND l.active = TRUE)
        AND NOT EXISTS (SELECT 1 FROM ${T('kwanza_events')} e WHERE e.visitor = v.visitor AND e."companyCode" = v."companyCode"
        AND e."productCode" = v."productCode" AND e.kind = v.kind AND e."createdAt" > now() - interval '1 minute')`);
    return { ok: true as const, n };
  }

  /** Sinais globais de todos os produtos (60 s em memória). */
  async signals(): Promise<KwanzaSignals> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.v;
    if (this.computing) return this.computing;
    this.computing = this.compute().finally(() => { this.computing = null; });
    return this.computing;
  }

  private async compute(): Promise<KwanzaSignals> {
    const w = Prisma.raw(`CASE kind ${KINDS.map((k) => `WHEN '${k}' THEN ${KIND_WEIGHT[k]}`).join(' ')} ELSE 0 END`);
    const lambda = Math.LN2 / (HALF_LIFE_DAYS * 86400);
    const [trend, reacts, reviews, geo] = await Promise.all([
      this.prisma.$queryRaw<{ c: string; p: string; t: number }[]>(Prisma.sql`
        SELECT "companyCode" AS c, "productCode" AS p, SUM(${w} * exp(-${lambda} * EXTRACT(EPOCH FROM (now() - "createdAt"))))::float8 AS t
        FROM ${T('kwanza_events')} WHERE "createdAt" > now() - interval '30 days' GROUP BY 1, 2`),
      this.prisma.$queryRaw<{ c: string; p: string; up: number; down: number }[]>(Prisma.sql`
        SELECT co.code AS c, r."productCode" AS p, COUNT(*) FILTER (WHERE r.value > 0)::int AS up, COUNT(*) FILTER (WHERE r.value < 0)::int AS down
        FROM ${T('kwanza_reactions')} r JOIN nexus_public.companies co ON co.id = r."companyId" GROUP BY 1, 2`),
      this.prisma.$queryRaw<{ c: string; p: string; avg: number; n: number }[]>(Prisma.sql`
        SELECT co.code AS c, v."productCode" AS p, AVG(v.rating)::float8 AS avg, COUNT(*)::int AS n
        FROM ${T('kwanza_reviews')} v JOIN nexus_public.companies co ON co.id = v."companyId" WHERE v.hidden = FALSE GROUP BY 1, 2`),
      this.prisma.$queryRaw<{ c: string; lat: number; lng: number }[]>(Prisma.sql`
        SELECT co.code AS c, g.lat, g.lng FROM ${T('kwanza_company_geo')} g JOIN nexus_public.companies co ON co.id = g."companyId" WHERE co.status = 'ACTIVE'`),
    ]);
    const products: KwanzaSignals['products'] = {};
    const at = (c: string, p: string) => (products[`${c}::${p}`] ??= [0, 0, 0, 0, 0]);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    for (const r of trend) at(r.c, r.p)[0] = r2(Number(r.t) || 0);
    for (const r of reacts) { const s = at(r.c, r.p); s[1] = Number(r.up) || 0; s[2] = Number(r.down) || 0; }
    for (const r of reviews) { const s = at(r.c, r.p); s[3] = r2(Number(r.avg) || 0); s[4] = Number(r.n) || 0; }
    const g: KwanzaSignals['geo'] = {};
    for (const r of geo) g[r.c] = [Number(r.lat), Number(r.lng)];
    const v = { at: new Date().toISOString(), products, geo: g };
    this.cache = { at: Date.now(), v };
    return v;
  }

  async getGeo(companyId: string) {
    const r = await this.prisma.kwanzaCompanyGeo.findUnique({ where: { companyId } });
    return r ? { lat: r.lat, lng: r.lng, label: r.label ?? '' } : null;
  }
  async setGeo(companyId: string, d: GeoDto) {
    const label = d.label?.trim() || null;
    await this.prisma.kwanzaCompanyGeo.upsert({ where: { companyId }, create: { companyId, lat: d.lat, lng: d.lng, label }, update: { lat: d.lat, lng: d.lng, label } });
    this.cache = null;
    return this.getGeo(companyId);
  }
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza')
export class KwanzaRankingPublicController {
  constructor(private readonly r: KwanzaRankingService) {}
  @Throttle({ default: { limit: 60, ttl: 60_000 } }) @Post('events') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Interações com produtos (ver, gostar, guardar, partilhar, carrinho, comprar)' })
  events(@Body() d: EventsDto, @Req() req: Request) { return this.r.record(KwanzaRankingService.who(req.ip ?? req.socket?.remoteAddress, d.visitor), d.items); }
  @Get('signals') @ApiOperation({ summary: 'Sinais globais para ordenar os produtos (tendência, gostos, avaliações, localização das lojas)' })
  signals() { return this.r.signals(); }
}

@ApiTags('kwanza')
@ApiBearerAuth()
@Controller('ecommerce/kwanza/geo')
export class KwanzaCompanyGeoController {
  constructor(private readonly r: KwanzaRankingService, private readonly ctx: TenantContext, private readonly prisma: PrismaService) {}
  private async companyId() {
    const c = await this.prisma.company.findUnique({ where: { schemaName: this.ctx.requireTenantSchema() }, select: { id: true } });
    return c!.id;
  }
  @Get() @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Localização da loja no LPS Kwanza' })
  async get() { return this.r.getGeo(await this.companyId()); }
  @Put() @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Define a localização da loja (ordenação por proximidade)' })
  async set(@Body() d: GeoDto) { return this.r.setGeo(await this.companyId(), d); }
}
