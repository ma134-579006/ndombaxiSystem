import { Module } from '@nestjs/common';
import { CashboxModule } from '../cashbox/cashbox.module';
import { PosModule } from '../pos/pos.module';
import { HotelController } from './hotel.controller';
import { HotelService } from './hotel.service';

/** Hotelaria — quartos, reservas e folio. PrismaService/TenantContext globais; CashboxModule dá a auditoria. */
@Module({
  imports: [CashboxModule, PosModule],
  controllers: [HotelController],
  providers: [HotelService],
  exports: [HotelService],
})
export class HotelModule {}
