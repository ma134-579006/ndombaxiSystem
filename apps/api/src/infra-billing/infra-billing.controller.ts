import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateIf } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { InfraBillingService } from './infra-billing.service';

class UpdateInfraDto {
  @IsOptional() @IsString() @Length(0, 200) plan?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(1_000_000) monthlyCost?: number;
  @IsOptional() @IsString() @Length(0, 8) currency?: string;
  /** ISO (vazio = sem data). */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Length(0, 40) periodStart?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Length(0, 40) periodEnd?: string | null;
  @IsOptional() @IsString() @Length(0, 500) billingUrl?: string;
  @IsOptional() @IsString() @Length(0, 500) dashboardUrl?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() @Min(1) @Max(10_000_000) storageLimitMb?: number | null;
  @IsOptional() @IsString() @Length(0, 500) notes?: string;
}

class RenewedDto {
  /** Fim do período que o ecrã mostrava (evita avançar dois meses num duplo clique). */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @Length(0, 40) expectedEnd?: string | null;
}

/** Servidores e pagamentos (Aiven, Railway, Render, Cloudflare) — só o Super Admin. */
@ApiTags('super-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/infra')
export class InfraBillingController {
  constructor(private readonly infra: InfraBillingService) {}

  @Get()
  @ApiOperation({ summary: 'Planos, datas de pagamento e estado em tempo real de cada servidor' })
  list() { return this.infra.list(); }

  @Patch(':id')
  @ApiOperation({ summary: 'Atualiza plano, custo, período e ligações de um serviço' })
  update(@Param('id') id: string, @Body() dto: UpdateInfraDto) { return this.infra.update(id, dto); }

  @Post(':id/renewed')
  @ApiOperation({ summary: 'Marca como pago: o período avança um mês' })
  renewed(@Param('id') id: string, @Body() dto: RenewedDto) { return this.infra.renewed(id, dto?.expectedEnd); }
}
