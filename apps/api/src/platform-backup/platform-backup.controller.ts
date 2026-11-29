import { Body, Controller, Get, Headers, Patch, Post, Res, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { verifyGithubOidc } from './github-oidc';
import { PlatformBackupService } from './platform-backup.service';

/** Repositório e workflow autorizados a fazer o backup automático (OIDC do GitHub). */
const BACKUP_REPO = process.env.BACKUP_GITHUB_REPO || 'ma134-579006/ndombaxiSystem';
const BACKUP_WORKFLOW = '.github/workflows/db-backup.yml';

class BackupSettingsDto {
  @IsOptional() @IsBoolean() autoEnabled?: boolean;
  @IsOptional() @IsString() @Length(12, 200) passphrase?: string;
}
class AutoDoneDto {
  @IsBoolean() ok!: boolean;
  @IsOptional() @IsString() @Length(0, 1000) error?: string;
}

const actor = (u: JwtPayload) => ({ id: u.sub, name: u.name ?? u.email });
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, (m) => (m === 'T' ? '_' : m === ':' ? '' : '-'));

function sendHeaders(res: Response, filename: string, type: string) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/** Super Admin → Backup da base de dados. */
@ApiTags('super-admin')
@Controller('super-admin/db-backup')
@Roles(Role.SUPER_ADMIN)
export class PlatformBackupAdminController {
  constructor(private readonly svc: PlatformBackupService) {}

  @Get()
  @ApiOperation({ summary: 'Estado, definições e histórico dos backups completos' })
  overview() { return this.svc.overview(); }

  @Patch('settings')
  @ApiOperation({ summary: 'Ligar/desligar o backup automático diário e definir a palavra-passe' })
  settings(@Body() dto: BackupSettingsDto, @CurrentUser() u: JwtPayload) { return this.svc.updateSettings(dto, actor(u)); }

  @Get('download')
  @ApiOperation({ summary: 'Descarrega AGORA o backup completo (.sql.gz) de toda a base de dados' })
  async download(@Res() res: Response, @CurrentUser() u: JwtPayload) {
    sendHeaders(res, `lps-backup-completo-${stamp()}.sql.gz`, 'application/gzip');
    try {
      await this.svc.writeBackup(res, { kind: 'MANUAL', actor: actor(u), encrypt: false });
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ message: e instanceof Error ? e.message : 'Falha no backup' });
      else res.destroy(e as Error);
    }
  }
}

/** Backup automático: chamado pelo workflow agendado do GitHub (sem sessão; token OIDC). */
@ApiTags('platform-backup')
@Controller('platform-backup/auto')
export class PlatformBackupAutoController {
  constructor(private readonly svc: PlatformBackupService) {}

  private async claims(auth?: string) {
    const token = (auth ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new UnauthorizedException('Sem token');
    try {
      return await verifyGithubOidc(token, { repository: BACKUP_REPO, workflowPath: BACKUP_WORKFLOW });
    } catch (e) {
      throw new UnauthorizedException(e instanceof Error ? e.message : 'Token inválido');
    }
  }

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'O backup automático está ligado e ainda não foi feito hoje?' })
  status() { return this.svc.autoStatus(); }

  @Public()
  @Get('dump')
  @ApiOperation({ summary: 'Backup completo CIFRADO com a palavra-passe do Super Admin (só o workflow do GitHub)' })
  async dump(@Res() res: Response, @Headers('authorization') auth?: string) {
    const c = await this.claims(auth);
    const st = await this.svc.autoStatus();
    if (!st.enabled) { res.status(409).json({ message: 'Backup automático desligado' }); return; }
    const location = `https://github.com/${c.repository}/actions/runs/${c.run_id}`;
    sendHeaders(res, `lps-backup-${stamp()}.sql.gz.lpsbk`, 'application/octet-stream');
    try {
      await this.svc.writeBackup(res, { kind: 'AUTO', actor: { id: null, name: `GitHub Actions #${c.run_id}` }, encrypt: true, location });
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ message: e instanceof Error ? e.message : 'Falha no backup' });
      else res.destroy(e as Error);
    }
  }

  @Public()
  @Post('done')
  @ApiOperation({ summary: 'O workflow confirma se guardou o artefacto' })
  async done(@Body() dto: AutoDoneDto, @Headers('authorization') auth?: string) {
    const c = await this.claims(auth);
    return this.svc.confirmAuto(`https://github.com/${c.repository}/actions/runs/${c.run_id}`, dto.ok, dto.error);
  }
}
