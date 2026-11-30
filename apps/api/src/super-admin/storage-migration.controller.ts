import { Controller, Get, Post, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { PrismaService } from '../prisma/prisma.service';
import { parseDataUrl, r2Enabled, r2Put } from '../common/storage/r2';

/** Linhas tratadas por chamada (cada uma é um envio ao R2): chamadas curtas e repetíveis. */
const BATCH = 200;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Passa as imagens/PDF que JÁ estão na base de dados (data URL embutida) para o
 * Cloudflare R2 e deixa só a ligação. Percorre todas as colunas de texto de
 * todos os esquemas (empresas e público). Repetir até `remaining = 0`.
 */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/storage')
export class StorageMigrationController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('status')
  @ApiOperation({ summary: 'R2 configurado?' })
  status() { return { r2: r2Enabled() }; }

  @Post('migrate')
  @ApiOperation({ summary: 'Move imagens embutidas na BD para o Cloudflare R2 (um lote)' })
  async migrate() {
    if (!r2Enabled()) throw new ServiceUnavailableException('Cloudflare R2 ainda não configurado (variáveis R2_*).');
    const cols = await this.prisma.$queryRawUnsafe<{ s: string; t: string; c: string }[]>(
      `SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS c
         FROM information_schema.columns c
         JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
        WHERE c.data_type IN ('text', 'character varying')
          AND c.table_schema NOT IN ('pg_catalog', 'information_schema')`,
    );
    let moved = 0, failed = 0;
    for (const { s, t, c } of cols) {
      if (moved >= BATCH) break;
      const tbl = `${ident(s)}.${ident(t)}`, col = ident(c);
      const rows = await this.prisma.$queryRawUnsafe<{ id: string; v: string }[]>(
        `SELECT ctid::text AS id, ${col} AS v FROM ${tbl} WHERE ${col} LIKE 'data:%;base64,%' AND length(${col}) >= 4096 LIMIT ${BATCH - moved}`,
      ).catch(() => []);
      for (const r of rows) {
        const p = parseDataUrl(r.v);
        if (!p) continue;
        try {
          const prefix = s === 'public' ? 'geral' : `t/${s}`;
          const url = await r2Put(p.body, p.type, prefix);
          // Só troca se o valor ainda for o mesmo (não pisa uma alteração entretanto).
          await this.prisma.$executeRawUnsafe(`UPDATE ${tbl} SET ${col} = $1 WHERE ctid = $2::tid AND ${col} = $3`, url, r.id, r.v);
          moved++;
        } catch { failed++; }
      }
    }
    // Quantas faltam (contagem rápida, por coluna).
    let remaining = 0;
    for (const { s, t, c } of cols) {
      const n = await this.prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${ident(s)}.${ident(t)} WHERE ${ident(c)} LIKE 'data:%;base64,%' AND length(${ident(c)}) >= 4096`,
      ).catch(() => [{ n: 0 }]);
      remaining += n[0]?.n ?? 0;
    }
    return { moved, failed, remaining };
  }
}
