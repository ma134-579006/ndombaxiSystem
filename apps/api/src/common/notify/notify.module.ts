import { Global, Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { NotifyFanoutService } from './notify-fanout.service';

/** Avisos por email + WhatsApp a cada utilizador com permissão (global: qualquer módulo injeta). */
@Global()
@Module({ imports: [IntegrationsModule], providers: [NotifyFanoutService], exports: [NotifyFanoutService] })
export class NotifyModule {}
