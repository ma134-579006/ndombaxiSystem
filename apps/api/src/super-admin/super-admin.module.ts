import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantsController } from './tenants.controller';
import { StorageMigrationController } from './storage-migration.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [AuthModule],
  controllers: [TenantsController, StorageMigrationController],
  providers: [TenantsService],
})
export class SuperAdminModule {}
