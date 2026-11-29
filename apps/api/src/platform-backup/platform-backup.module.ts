import { Module } from '@nestjs/common';
import { PlatformBackupAdminController, PlatformBackupAutoController } from './platform-backup.controller';
import { PlatformBackupService } from './platform-backup.service';

/** Backup completo da base de dados (Super Admin) e backup automático diário (GitHub). */
@Module({
  controllers: [PlatformBackupAdminController, PlatformBackupAutoController],
  providers: [PlatformBackupService],
})
export class PlatformBackupModule {}
