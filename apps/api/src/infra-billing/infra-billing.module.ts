import { Module } from '@nestjs/common';
import { InfraBillingController } from './infra-billing.controller';
import { InfraBillingService } from './infra-billing.service';

@Module({ controllers: [InfraBillingController], providers: [InfraBillingService] })
export class InfraBillingModule {}
