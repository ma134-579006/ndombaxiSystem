import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { clientIpOf } from '../common/client-ip-throttler.guard';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { DefenseService } from './defense.service';
import { SecurityExamService } from './security-exam.service';
import { TwoFactorService, type TwoFaMethod } from './two-factor.service';

class ConfigDto {
  @IsOptional() @IsBoolean() allowEmail?: boolean;
  @IsOptional() @IsBoolean() allowWhatsapp?: boolean;
  @IsOptional() @IsString() @MaxLength(120) waTemplate?: string | null;
  @IsOptional() @IsString() @MaxLength(12) waLang?: string;
  @IsOptional() @IsBoolean() waAuthButton?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(30) codeMinutes?: number;
}
class TestDto { @IsIn(['EMAIL', 'WHATSAPP']) channel!: TwoFaMethod; @IsString() @MaxLength(160) target!: string; }
class WhoDto { @IsString() @MaxLength(160) who!: string; }
class SetupDto { @IsIn(['EMAIL', 'WHATSAPP']) method!: TwoFaMethod; @IsString() @MaxLength(160) target!: string; }
class CodeDto { @IsString() @MaxLength(20) code!: string; }
class IpDto { @IsString() @MaxLength(60) ip!: string; @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(720) hours?: number; }
class DoorDto { @IsString() @MaxLength(30) id!: string; @Type(() => Number) @IsInt() @Min(0) @Max(1440) minutes!: number; }
class SeenDto { @Matches(/^(todos|[0-9a-f-]{36})$/) id!: string; }
const CODE_THROTTLE = { default: { limit: 12, ttl: 60_000 } };

/** Super Admin → Segurança (2FA): canais, modelo do WhatsApp, teste e desbloqueio de contas. */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/security')
export class SecurityAdminController {
  constructor(private readonly tf: TwoFactorService) {}
  @Get() @ApiOperation({ summary: 'Configuração da verificação em 2 passos' })
  async get() { return { config: await this.tf.config(), channels: await this.tf.channels(), stats: await this.tf.stats() }; }
  @Put() @ApiOperation({ summary: 'Guarda a configuração da 2FA' })
  async save(@Body() d: ConfigDto) { await this.tf.saveConfig(d); return this.get(); }
  @Post('test') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Envia um código de teste' })
  test(@Body() d: TestDto) { return this.tf.test(d.channel, d.target); }
  @Post('disable-user') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Desliga a 2FA de quem perdeu o acesso' })
  disableUser(@Body() d: WhoDto) { return this.tf.adminDisable(d.who); }
}

/** Super Admin → Segurança: ataques detetados, endereços bloqueados, portas e exame do próprio sistema. */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/security/defense')
export class DefenseController {
  constructor(private readonly d: DefenseService, private readonly exam: SecurityExamService) {}
  @Get() @ApiOperation({ summary: 'Estado da defesa, ataques, bloqueios, portas e último exame' })
  async get() { return { ...(await this.d.overview()), exam: await this.exam.last() }; }
  @Get('feed') @ApiOperation({ summary: 'Mensagens do agente de segurança ainda por ver' })
  feed() { return this.d.feed(); }
  @Post('seen') @HttpCode(HttpStatus.OK) seen(@Body() b: SeenDto) { return this.d.seen(b.id); }
  @Post('block') @HttpCode(HttpStatus.OK) async block(@Body() b: IpDto, @CurrentUser() u: JwtPayload, @Req() r: Request) { return { message: await this.d.block(b.ip, b.hours ?? 24, u.sub, clientIpOf(r)) }; }
  @Post('unblock') @HttpCode(HttpStatus.OK) async unblock(@Body() b: IpDto, @CurrentUser() u: JwtPayload) { return { message: await this.d.unblock(b.ip, u.sub) }; }
  /** `minutes` 0 abre a porta. */
  @Post('door') @HttpCode(HttpStatus.OK) async door(@Body() b: DoorDto, @CurrentUser() u: JwtPayload) { return { message: b.minutes ? await this.d.closeDoor(b.id, b.minutes, u.sub) : await this.d.openDoor(b.id, u.sub) }; }
  @Throttle({ default: { limit: 4, ttl: 60_000 } }) @Post('exam') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Examina o próprio sistema' })
  run(@CurrentUser() u: JwtPayload) { return this.exam.run(u.sub); }
}

/** A conta da própria pessoa (Super Admin ou utilizador de empresa): ligar/desligar a 2FA. */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth/two-factor')
export class TwoFactorController {
  constructor(private readonly tf: TwoFactorService) {}
  private subject(u: JwtPayload) {
    if (u.subjectType === 'PLATFORM') return TwoFactorService.platform(u.sub);
    if (u.subjectType === 'TENANT' && u.tenantSchema) return TwoFactorService.tenant(u.tenantSchema, u.sub);
    throw new ForbiddenException('Conta sem verificação em 2 passos.');
  }
  @Get() status(@CurrentUser() u: JwtPayload) { return this.tf.status(this.subject(u)); }
  @Throttle(CODE_THROTTLE) @Post('setup') @HttpCode(HttpStatus.OK)
  setup(@CurrentUser() u: JwtPayload, @Body() d: SetupDto) { return this.tf.startSetup(this.subject(u), d.method, d.target); }
  @Throttle(CODE_THROTTLE) @Post('setup/confirm') @HttpCode(HttpStatus.OK)
  confirm(@CurrentUser() u: JwtPayload, @Body() d: CodeDto) { return this.tf.confirmSetup(this.subject(u), d.code, u.email?.toLowerCase() ?? null); }
  @Throttle(CODE_THROTTLE) @Post('disable/request') @HttpCode(HttpStatus.OK)
  disableRequest(@CurrentUser() u: JwtPayload) { return this.tf.requestDisable(this.subject(u)); }
  @Throttle(CODE_THROTTLE) @Post('disable') @HttpCode(HttpStatus.OK)
  disable(@CurrentUser() u: JwtPayload, @Body() d: CodeDto) { return this.tf.disable(this.subject(u), d.code); }
  @Throttle(CODE_THROTTLE) @Post('code') @HttpCode(HttpStatus.OK)
  code(@CurrentUser() u: JwtPayload, @Body() d: { purpose?: string }) {
    if (d?.purpose !== 'CHANGE_PW') throw new BadRequestException('Finalidade inválida.');
    return this.tf.requestCode(this.subject(u), 'CHANGE_PW');
  }
}
