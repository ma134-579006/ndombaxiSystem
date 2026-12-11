import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';
import { TwoFaService } from './twofa.service';
import { TokenService } from './token.service';
import { GoogleAuthService } from './google-auth.service';
import { FacebookAuthService } from './facebook-auth.service';
import { IntegrationsModule } from '../integrations/integrations.module';
import { OfflineCredentialsService } from './offline-credentials.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { StaffPassService } from './staff-pass.service';
import { PassController } from './pass.controller';

@Module({
  imports: [PassportModule, JwtModule.register({}), IntegrationsModule],
  controllers: [AuthController, PassController],
  providers: [
    AuthService,
    PasswordService,
    TwoFaService,
    TokenService,
    GoogleAuthService,
    FacebookAuthService,
    OfflineCredentialsService,
    JwtStrategy,
    StaffPassService,
  ],
  exports: [AuthService, PasswordService, TokenService, GoogleAuthService, FacebookAuthService, OfflineCredentialsService],
})
export class AuthModule {}
