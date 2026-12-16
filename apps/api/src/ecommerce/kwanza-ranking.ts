import { Body, Controller, Get, HttpCode, HttpStatus, Injectable, Post, Put } from '@nestjs/common';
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
/** Meia-vida da tendência: uma interação de há 3 dias vale metade de uma de hoje. */
const HALF_LIFE_DAYS = 3;

class EventItem {
  @IsString() @MaxLength(60) c!: string;
  @IsString() @MaxLength(80) p!: string;
  @IsIn(KINDS) k!: string;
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
export class KwanzaRankingService {
  private cache: { at: number; v: KwanzaSignals } | null = null;
  constructor(private readonly prisma: PrismaService) {}

  /** Regista interações (no máximo 50 de uma vez; repetidas do mesmo visitante no mesmo minuto não contam). */
  async record(visitor: string, items: Array<{ c: string; p: string; k: string }>) {
    const seen = new Set<string>();
    const rows = items.filter((i) => { const k = `${i.c}::${i.p}::${i.k}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!rows.length) return { ok: true as const, n: 0 };
    const values = Prisma.join(rows.map((i) => Prisma.sql`(gen_random_uuid(), ${i.c}, ${i.p}, ${i.k}, ${visitor}, now())`));
    // Anti-abuso: o mesmo visitante, produto e tipo só conta uma vez por minuto.
    const n = await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_events')} (id, "companyCode", "productCode", kind, visitor, "createdAt")
      SELECT v.* FROM (VALUES ${values}) AS v(id, "companyCode", "productCode", kind, visitor, "createdAt")
      WHERE NOT EXISTS (SELECT 1 FROM ${T('kwanza_events')} e WHERE e.visitor = v.visitor AND e."companyCode" = v."companyCode"
        AND e."productCode" = v."productCode" AND e.kind = v.kind AND e."createdAt" > now() - interval '1 minute')`);
    // Limpeza: só interessam os últimos 30 dias.
    if (Math.random() < 0.01) await this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_events')} WHERE "createdAt" < now() - interval '30 days'`).catch(() => undefined);
    return { ok: true as const, n };
  }

  /** Sinais globais de todos os produtos (60 s em memória). */
  async signals(): Promise<KwanzaSignals> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.v;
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
  events(@Body() d: EventsDto) { return this.r.record(d.visitor, d.items); }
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
