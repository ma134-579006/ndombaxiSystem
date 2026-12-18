import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AdminSupportController, PublicSupportController } from './support.controller';
import { SupportService } from './support.service';
import { WaBridgeService } from './wa-bridge.service';
import { WaWebhookController } from './wa-webhook.controller';
import { WaShopAssistant } from './wa-shop-assistant';

/** Suporte da plataforma: chat com assistente IA (escala p/ Super Admin) +
 *  comentários públicos com votos e painel de estatísticas. */
@Module({
  imports: [AiModule],
  controllers: [PublicSupportController, AdminSupportController, WaWebhookController],
  providers: [SupportService, WaBridgeService, WaShopAssistant],
})
export class SupportModule {}
