import { Prisma } from '@prisma/client';
import { ForbiddenException, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { StaffPassService, type PassSubject } from './staff-pass.service';
import { TenantUserRepository } from '../tenancy/tenant-user.repository';
import { PrismaService } from '../prisma/prisma.service';
import { ROLE_LEVEL, Role } from '../rbac/roles.enum';
import { AuditService } from '../audit/audit.service';

/** Dados do cartão (o PDF e o ecrã desenham-no no browser). */
export interface PassCard {
  code: string;
  name: string;
  role: string;
  email: string | null;
  storeName: string | null;
  companyName: string;
  companyCode: string | null;
  logoUrl: string | null;
  /** Foto de perfil (a mesma do menu da conta); null → o cartão mostra as iniciais. */
  photoUrl: string | null;
}

const ROLE_PT: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin', COMPANY_ADMIN: 'Administrador', REGIONAL_MANAGER: 'Gestor regional',
  STORE_MANAGER: 'Gerente de loja', SHIFT_SUPERVISOR: 'Supervisor', CASHIER: 'Operador de caixa', ATTENDANT: 'Atendente',
};
const roleLabel = (r: string) => ROLE_PT[r] ?? r;

/**
 * PASS do funcionário: cada conta vê e descarrega o seu; o gestor vê, descarrega e
 * substitui o da sua equipa (só de quem tem um papel abaixo do seu).
 */
@ApiTags('auth')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('passes')
export class PassController {
  constructor(
    private readonly passes: StaffPassService,
    private readonly users: TenantUserRepository,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Ver ou substituir o pass de OUTRA pessoa fica na auditoria (quem o vê pode entrar como ela). */
  private async trail(u: JwtPayload, target: string, action: 'PASS_VIEWED' | 'PASS_REGENERATED') {
    await this.audit.record({
      actorType: u.subjectType === 'PLATFORM' ? 'PLATFORM' : 'TENANT', actorId: u.sub, tenantSchema: u.tenantSchema,
      action, entity: 'User', entityId: target,
    }); // falha fechado: sem registo na auditoria, o pass não é entregue
  }

  @Get('me')
  @ApiOperation({ summary: 'O meu pass (código, nome, cargo e empresa)' })
  me(@CurrentUser() u: JwtPayload) { return this.card(u, u.sub); }

  @Post('me/regenerate')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Gera um pass novo para mim (o anterior deixa de funcionar)' })
  async regenerateMe(@CurrentUser() u: JwtPayload) {
    await this.passes.regenerate(this.subject(u, u.sub));
    await this.trail(u, u.sub, 'PASS_REGENERATED');
    return this.card(u, u.sub);
  }

  @Get('staff/:id')
  @ApiOperation({ summary: 'Pass de um funcionário da minha equipa' })
  async staff(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    await this.canManage(u, id);
    if (id !== u.sub) await this.trail(u, id, 'PASS_VIEWED');
    return this.card(u, id);
  }

  @Post('staff/:id/regenerate')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Substitui o pass de um funcionário (perdido/roubado)' })
  async regenerateStaff(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    await this.canManage(u, id);
    await this.passes.regenerate(this.subject(u, id));
    await this.trail(u, id, 'PASS_REGENERATED');
    return this.card(u, id);
  }

  private subject(u: JwtPayload, userId: string): PassSubject {
    if (u.subjectType === 'PLATFORM') return { kind: 'PLATFORM', userId };
    if (!u.tenantId) throw new ForbiddenException('Sem empresa.');
    return { kind: 'TENANT', companyId: u.tenantId, userId };
  }

  /** Só gestores (gerente de loja ou acima) e só para papéis abaixo do seu. */
  private async canManage(u: JwtPayload, id: string): Promise<void> {
    if (id === u.sub) return;
    if (u.subjectType !== 'TENANT' || !u.tenantSchema) throw new ForbiddenException('Sem permissão.');
    const mine = ROLE_LEVEL[u.role as Role] ?? 99;
    if (mine > ROLE_LEVEL[Role.STORE_MANAGER]) throw new ForbiddenException('Só o gestor pode ver o pass da equipa.');
    const t = await this.users.findById(u.tenantSchema, id).catch(() => null);
    if (!t) throw new NotFoundException('Funcionário não encontrado.');
    if ((ROLE_LEVEL[t.role as Role] ?? 99) <= mine) throw new ForbiddenException('Só pode ver o pass de quem tem um cargo abaixo do seu.');
    // Gerente de loja: só a equipa da SUA loja — sem loja (dele ou do funcionário), recusa.
    if (u.role === Role.STORE_MANAGER && (!u.storeId || !t.store_id || t.store_id !== u.storeId)) throw new ForbiddenException('Só pode ver o pass da equipa da sua loja.');
  }

  private async card(u: JwtPayload, userId: string): Promise<PassCard> {
    if (u.subjectType === 'PLATFORM') {
      const p = await this.prisma.platformUser.findUnique({ where: { id: userId } });
      if (!p) throw new NotFoundException('Conta não encontrada.');
      return {
        code: await this.passes.codeOf({ kind: 'PLATFORM', userId }), name: (p as { name?: string | null }).name || p.email.split('@')[0],
        role: roleLabel(p.role), email: p.email, storeName: null, companyName: 'LPS Vendas', companyCode: null, logoUrl: null,
        photoUrl: (p as { photoUrl?: string | null }).photoUrl || null,
      };
    }
    if (!u.tenantId || !u.tenantSchema) throw new ForbiddenException('Sem empresa.');
    const t = await this.users.findById(u.tenantSchema, userId);
    if (!t) throw new NotFoundException('Funcionário não encontrado.');
    const look = await this.passes.companyLook(u.tenantId);
    return {
      code: await this.passes.codeOf({ kind: 'TENANT', companyId: u.tenantId, userId }),
      name: t.name, role: roleLabel(t.role), email: t.email, storeName: t.store_name ?? null,
      companyName: look.name, companyCode: look.code, logoUrl: look.logoUrl,
      photoUrl: await this.photoOf(u.tenantSchema, userId),
    };
  }

  /** Foto do utilizador ou, sem ela, a da ficha de funcionário ligada (como no perfil). Nunca falha o cartão. */
  private async photoOf(schema: string, userId: string): Promise<string | null> {
    try {
      const rows = await this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<{ photo_url: string | null }[]>(Prisma.sql`
          SELECT COALESCE(
                   NULLIF(u.photo_url, ''),
                   (SELECT NULLIF(e.photo_url, '') FROM employees e
                     WHERE e.user_id = u.id AND e.photo_url IS NOT NULL AND e.photo_url <> ''
                     ORDER BY e.updated_at DESC LIMIT 1)
                 ) AS photo_url
            FROM users u WHERE u.id = ${userId}::uuid LIMIT 1`),
      );
      return rows[0]?.photo_url ?? null;
    } catch {
      return null;
    }
  }
}
