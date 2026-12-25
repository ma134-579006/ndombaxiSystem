import { Module } from '@nestjs/common';
import { CashboxModule } from '../cashbox/cashbox.module';
import { SiteController } from './site.controller';
import { SiteService } from './site.service';
import { ConfigListsController } from './config-lists.controller';
import { ConfigListsService } from './config-lists.service';

/** Módulo do construtor de site / white-label (§8). */
@Module({
  imports: [CashboxModule], // auditoria da empresa
  controllers: [SiteController, ConfigListsController],
  providers: [SiteService, ConfigListsService],
  exports: [SiteService],
})
export class SiteModule {}
