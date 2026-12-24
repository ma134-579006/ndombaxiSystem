import { Controller, Get, Query } from '@nestjs/common';
import type { JwtPayload } from '@nexus/types';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { workerOf } from '../common/vertical-scope';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { PharmacyService } from './pharmacy.service';

/** Farmácia — controlo de validade/lotes (vertical PHARMACY). */
@ApiTags('pharmacy')
@Controller('pharmacy')
export class PharmacyController {
  constructor(private readonly svc: PharmacyService, private readonly ctx: TenantContext) {}

  @Get('metrics')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'KPIs da farmácia (a expirar, expirados, receita, stock baixo)' })
  metrics(@CurrentUser() user: JwtPayload) { return this.svc.metrics(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Get('expiring')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lotes a expirar (e expirados) com o medicamento' })
  expiring(@CurrentUser() user: JwtPayload, @Query('days') days?: string) { return this.svc.expiring(this.ctx.requireTenantSchema(), Number(days) || 30, workerOf(user).storeId); }
}
