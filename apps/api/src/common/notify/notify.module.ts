import { Global, Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { NotifyFanoutService } from './notify-fanout.service';
import { PushService } from './push.service';
import { PushController } from './push.controller';

/** Avisos por email + WhatsApp + notificação do aparelho a cada utilizador com permissão (global). */
@Global()
@Module({ imports: [IntegrationsModule], controllers: [PushController], providers: [NotifyFanoutService, PushService], exports: [NotifyFanoutService, PushService] })
export class NotifyModule {}
