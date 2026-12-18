import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { Public } from '../../auth/decorators/public.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { TenantContext } from '../../tenancy/tenant-context';
import { PushService, type PushSub } from './push.service';

/** Notificações do telemóvel/computador do painel e da caixa (cada aparelho subscreve). */
@ApiExcludeController()
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService, private readonly ctx: TenantContext) {}

  @Public()
  @Get('key')
  async key(): Promise<{ key: string }> { return { key: await this.push.publicKey() }; }

  @Post('subscribe')
  async subscribe(@Body() sub: PushSub, @CurrentUser() user: JwtPayload): Promise<{ ok: true }> {
    try {
      if (user.role === 'SUPER_ADMIN') return await this.push.subscribe(sub, { audience: 'platform', userId: 'super' });
      return await this.push.subscribe(sub, { audience: 'staff', schema: this.ctx.requireTenantSchema(), userId: user.sub });
    } catch (e) { throw new BadRequestException((e as Error).message); }
  }

  @Public()
  @Post('unsubscribe')
  unsubscribe(@Body() d: { endpoint?: string; keys?: { auth?: string } }): Promise<{ ok: true }> { return this.push.unsubscribe(d?.endpoint ?? '', String(d?.keys?.auth ?? '')); }
}
