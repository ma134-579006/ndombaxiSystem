import { createHash } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from './auth/decorators/public.decorator';
import { AUTHOR, SYSTEM_NAME, SYSTEM_VERSION, copyrightLine } from './common/branding';
import { PrismaService } from './prisma/prisma.service';

/** Momento em que ESTE processo arrancou. */
const STARTED_AT = new Date().toISOString();

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Impressão digital do PROJETO: igual em todos os servidores ligados à MESMA base de dados (Render, Railway…).
   * As apps só passam para outro servidor se a impressão digital coincidir — garante que é mesmo o servidor
   * deste projeto, e não outro serviço com o mesmo nome. É um hash (não revela dados).
   */
  private fp: string | null = null;
  private fpTriedAt = 0;
  private async fingerprint(): Promise<string | null> {
    if (this.fp) return this.fp;
    // Sem empresas ainda: não repete a consulta em cada pedido (nova tentativa de 5 em 5 min).
    if (Date.now() - this.fpTriedAt < 5 * 60_000) return null;
    this.fpTriedAt = Date.now();
    const c = await this.prisma.company.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } }).catch(() => null);
    if (!c?.id) return null;
    this.fp = createHash('sha256').update(`lps-vendas:${c.id}`).digest('hex').slice(0, 16);
    return this.fp;
  }

  @Public()
  @Get()
  @ApiOperation({ summary: 'Liveness probe' })
  async check() {
    // Toca na base de dados (SELECT 1, máx. 3 s): os pings de 5 em 5 min (keep-warm) mantêm
    // assim o PostgreSQL ativo — o Aiven desliga serviços sem uso. Nunca faz falhar o /health.
    const db = await Promise.race([
      this.prisma.$queryRawUnsafe('SELECT 1').then(() => true).catch(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
    ]);
    const project = db ? await Promise.race([this.fingerprint(), new Promise<null>((r) => setTimeout(() => r(null), 2000))]) : this.fp;
    return {
      status: 'ok',
      db,
      project,
      system: SYSTEM_NAME,
      service: 'ndombaxi-api',
      version: SYSTEM_VERSION,
      // Que versão está MESMO no ar, e desde quando: o Render define RENDER_GIT_COMMIT
      // em cada deploy. Sem isto não havia como saber, de fora, se um deploy novo
      // chegou a arrancar ou se continuava a correr o código antigo.
      commit: (process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? '').slice(0, 7) || null,
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round(process.uptime()),
      author: AUTHOR,
      copyright: copyrightLine(),
      timestamp: new Date().toISOString(),
    };
  }
}
