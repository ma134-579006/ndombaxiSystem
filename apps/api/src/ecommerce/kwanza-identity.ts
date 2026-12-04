import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { JwtPayload } from '@nexus/types';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '../rbac/roles.enum';

class ListQ { @IsOptional() @IsIn(['PENDING', 'MATCH', 'MISMATCH', 'ALL']) status?: string; @IsOptional() @IsString() @MaxLength(80) q?: string }

/** Super Admin → Identidade LPS Kwanza (só consulta): a conferência documento × NIF é automática (id-check.ts). */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/kwanza/identity')
export class KwanzaIdentityController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get() @ApiOperation({ summary: 'Associados e estado da conferência do documento' })
  async list(@Query() q: ListQ) {
    const status = q.status && q.status !== 'ALL' ? q.status : undefined;
    const term = q.q?.trim();
    const where = {
      ...(status ? { idCheckStatus: status } : {}),
      ...(term ? { OR: [{ name: { contains: term, mode: 'insensitive' as const } }, { phone: { contains: term } }, { code: { contains: term.toUpperCase() } }, { taxId: { contains: term.toUpperCase() } }] } : {}),
    };
    const [rows, counts] = await Promise.all([
      this.prisma.kwanzaAssociate.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, name: true, phone: true, code: true, taxId: true, taxIdVerified: true, idCheckStatus: true, idCheckNote: true, status: true, province: true, createdAt: true, documentUrl: false } }),
      this.prisma.kwanzaAssociate.groupBy({ by: ['idCheckStatus'], _count: { _all: true } }),
    ]);
    const hasDoc = new Set((await this.prisma.kwanzaAssociate.findMany({ where: { id: { in: rows.map((r) => r.id) }, documentUrl: { not: null } }, select: { id: true } })).map((r) => r.id));
    return { rows: rows.map((r) => ({ ...r, hasDocument: hasDoc.has(r.id) })), counts: Object.fromEntries(counts.map((c) => [c.idCheckStatus, c._count._all])) };
  }

  @Get(':id/document') @ApiOperation({ summary: 'Documento de identidade enviado no registo' })
  async document(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: JwtPayload) {
    const a = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: { documentUrl: true } });
    if (!a?.documentUrl) throw new NotFoundException('Sem documento.');
    await this.audit.record({ actorType: 'PLATFORM', actorId: u.sub ?? null, action: 'KWANZA_ID_DOCUMENT_VIEWED', entity: 'kwanza_associates', entityId: id });
    return { document: a.documentUrl };
  }
}
