import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '../audit/audit.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { DefenseService } from './defense.service';
import { SecurityExamService } from './security-exam.service';
import { DefenseController, SecurityAdminController, TwoFactorController } from './security.controller';
import { TwoFactorService } from './two-factor.service';

/** Verificação em 2 passos e autodefesa (global: login, recuperação, troca de senha e todos os pedidos). */
@Global()
@Module({
  imports: [IntegrationsModule, AuditModule, JwtModule.register({})],
  controllers: [DefenseController, SecurityAdminController, TwoFactorController],
  providers: [TwoFactorService, DefenseService, SecurityExamService],
  exports: [TwoFactorService, DefenseService, SecurityExamService],
})
export class SecurityModule {}
