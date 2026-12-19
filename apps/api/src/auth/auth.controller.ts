import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

/**
 * Limite APERTADO por IP nos pontos que verificam um segredo (palavra-passe,
 * PIN, código): o limite global (100/min) deixava testar ~6 000 PINs por hora.
 * 20/min chega para uma loja inteira trocar de turno atrás do mesmo router.
 */
export const SECRET_LIMIT = Number(process.env.AUTH_RATE_LIMIT_PER_MIN) || 20;
const SECRET_THROTTLE = { default: { limit: SECRET_LIMIT, ttl: 60_000 } };
import type { JwtPayload } from '@nexus/types';
import { AuthService } from './auth.service';
import {
  EnableTwoFaDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  FacebookLoginDto,
  PassLoginDto,
  PinLoginDto,
  PlatformLoginDto,
  RefreshDto,
  ResetPasswordDto,
  ChangeOwnPasswordDto,
  StaffPinLoginDto,
  TenantLoginDto,
  UpdateThemeDto,
  UpdateMyNotifyDto,
  SendPhoneCodeDto, StartPhoneWaDto,
  VerifyPhoneCodeDto,
  UpdateMyProfileDto,
  VerifyPasswordDto,
  VerifyPinDto,
  SwitchStoreDto,
} from './dto/auth.dto';
import { Public } from './decorators/public.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('super-admin/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login do Super Admin (plataforma)' })
  platformLogin(
    @Body() dto: PlatformLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ) {
    return this.auth.platformLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Esqueci a senha/PIN — envia link de recuperação por e-mail' })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.requestPasswordReset(dto.email, dto.kind === 'PIN' ? 'PIN' : 'PASSWORD', dto.companyCode, dto.via === 'WHATSAPP' ? 'WHATSAPP' : 'EMAIL');
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('forgot-password/status')
  @ApiOperation({ summary: 'Estado de entrega da mensagem de recuperação por WhatsApp (enviada, entregue, lida ou falhou)' })
  forgotPasswordStatus(@Query('t') t: string) {
    return this.auth.resetDeliveryStatus(String(t ?? ''));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('recovery-channels')
  @ApiOperation({ summary: 'Canais disponíveis para recuperar senha/PIN (email, WhatsApp)' })
  recoveryChannels() {
    return this.auth.recoveryChannels();
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Define a nova senha/PIN a partir do token do e-mail' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.performPasswordReset(dto.token, dto.secret, dto.twoFaCode, dto.twoFaResend === true);
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login de utilizador de empresa (tenant)' })
  tenantLogin(
    @Body() dto: TenantLoginDto,
    @Ip() ip: string,
    @Headers('x-tenant-code') headerCode?: string,
    @Headers('user-agent') ua?: string,
  ) {
    if (!dto.companyCode && headerCode) dto.companyCode = headerCode;
    return this.auth.tenantLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Get('operators')
  @ApiOperation({ summary: 'Operadores da empresa para a caixa (por e-mail registado ou código)' })
  operators(
    @Query('company') company?: string,
    @Query('companyCode') companyCode?: string,
    @Headers('x-tenant-code') headerCode?: string,
  ) {
    return this.auth.listOperators((company || companyCode || headerCode || '').toLowerCase());
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login/pin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login do operador da caixa por nome (id) + PIN' })
  pinLogin(
    @Body() dto: PinLoginDto,
    @Ip() ip: string,
    @Headers('x-tenant-code') headerCode?: string,
    @Headers('user-agent') ua?: string,
  ) {
    if (!dto.companyCode && headerCode) dto.companyCode = headerCode.toLowerCase();
    return this.auth.pinLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login/pass')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Entrar com o pass (QR / código de barras): funcionário, gestor ou Super Admin' })
  passLogin(@Body() dto: PassLoginDto, @Ip() ip: string, @Headers('user-agent') ua?: string) {
    return this.auth.passLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login/staff')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login da caixa por E-MAIL do funcionário + PIN (descobre empresa+loja)' })
  staffLogin(
    @Body() dto: StaffPinLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ) {
    return this.auth.staffPinLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login/facebook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login de empresa com Facebook (access token)' })
  facebookLogin(
    @Body() dto: FacebookLoginDto,
    @Ip() ip: string,
    @Headers('x-tenant-code') headerCode?: string,
    @Headers('user-agent') ua?: string,
  ) {
    if (!dto.companyCode && headerCode) dto.companyCode = headerCode.toLowerCase();
    return this.auth.facebookLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SECRET_THROTTLE)
  @Post('login/google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login de empresa com Google (ID token) + companyCode' })
  googleLogin(
    @Body() dto: GoogleLoginDto,
    @Ip() ip: string,
    @Headers('x-tenant-code') headerCode?: string,
    @Headers('user-agent') ua?: string,
  ) {
    if (!dto.companyCode && headerCode) dto.companyCode = headerCode.toLowerCase();
    return this.auth.googleLogin(dto, { ip, userAgent: ua });
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotação de tokens via refresh token' })
  refresh(
    @Body() dto: RefreshDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ) {
    return this.auth.refresh(dto.refreshToken, { ip, userAgent: ua });
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoga o refresh token (logout)' })
  async logout(@Body() dto: RefreshDto): Promise<void> {
    await this.auth.logout(dto.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('me/preferences')
  @ApiOperation({ summary: 'Preferências do utilizador autenticado (tema)' })
  getPreferences(@CurrentUser() user: JwtPayload) {
    return this.auth.getPreferences(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('me/photo')
  @ApiOperation({ summary: 'Foto do utilizador autenticado (utilizador ou ficha de funcionário)' })
  getMyPhoto(@CurrentUser() user: JwtPayload) {
    return this.auth.getMyPhoto(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('me/profile')
  @ApiOperation({ summary: 'Grava o próprio nome/foto (qualquer utilizador, também o Super Admin)' })
  setMyProfile(@CurrentUser() user: JwtPayload, @Body() dto: UpdateMyProfileDto) {
    return this.auth.setMyProfile(user, dto);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('me/notify')
  @ApiOperation({ summary: 'Avisos por email/WhatsApp do próprio utilizador (telemóvel e canais)' })
  getMyNotify(@CurrentUser() user: JwtPayload) {
    return this.auth.getMyNotify(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Patch('me/notify')
  @ApiOperation({ summary: 'Grava o telemóvel e os canais de aviso do próprio utilizador' })
  setMyNotify(@CurrentUser() user: JwtPayload, @Body() dto: UpdateMyNotifyDto) {
    return this.auth.setMyNotify(user, dto);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/phone/wa')
  @ApiOperation({ summary: 'Confirmar o telemóvel enviando uma mensagem pelo WhatsApp para o número da plataforma' })
  startPhoneWa(@CurrentUser() user: JwtPayload, @Body() dto: StartPhoneWaDto) {
    return this.auth.startPhoneWa(user, dto);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/phone/send')
  @ApiOperation({ summary: 'Envia o código de confirmação do telemóvel (WhatsApp ou e-mail)' })
  sendPhoneCode(@CurrentUser() user: JwtPayload, @Body() dto: SendPhoneCodeDto) {
    return this.auth.sendPhoneCode(user, dto);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/phone/verify')
  @ApiOperation({ summary: 'Confirma o telemóvel com o código recebido' })
  verifyPhoneCode(@CurrentUser() user: JwtPayload, @Body() dto: VerifyPhoneCodeDto) {
    return this.auth.verifyPhoneCode(user, dto.code);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('me/preferences')
  @ApiOperation({ summary: 'Grava preferências do utilizador (tema por perfil)' })
  setPreferences(@CurrentUser() user: JwtPayload, @Body() dto: UpdateThemeDto) {
    return this.auth.setPreferences(user, dto.theme);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('offline-credentials')
  @ApiOperation({
    summary: 'Credenciais offline da empresa (para a app instalada autenticar sem rede)',
  })
  offlineCredentials(@CurrentUser() user: JwtPayload) {
    return this.auth.offlineBundle(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('my-stores')
  @ApiOperation({ summary: 'Lojas da empresa e a loja actual (caixa: «Trocar de loja»)' })
  myStores(@CurrentUser() user: JwtPayload) {
    return this.auth.myStores(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('switch-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Trocar de loja (direção directo; restantes com PIN de gerente da loja de destino)' })
  switchStore(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SwitchStoreDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ) {
    return this.auth.switchStore(user, dto.storeId, dto.approvalPin, { ip, userAgent: ua });
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('verify-pin')
  @ApiOperation({ summary: 'Re-verifica o PIN do próprio utilizador (desbloqueio do POS)' })
  verifyPin(@CurrentUser() user: JwtPayload, @Body() dto: VerifyPinDto) {
    return this.auth.verifyPin(user, dto.pin);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('verify-pass')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desbloqueia o ecrã com o pass da própria conta (QR / código de barras)' })
  verifyPass(@CurrentUser() user: JwtPayload, @Body() dto: PassLoginDto) {
    return this.auth.verifyPass(user, dto.code);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('verify-password')
  @ApiOperation({ summary: 'Re-verifica a palavra-passe do próprio utilizador (desbloqueio do painel)' })
  verifyPassword(@CurrentUser() user: JwtPayload, @Body() dto: VerifyPasswordDto) {
    return this.auth.verifyPassword(user, dto.password);
  }

  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('me/password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Muda a própria palavra-passe (pede o código da 2FA quando ligada)' })
  changeOwnPassword(@CurrentUser() user: JwtPayload, @Body() dto: ChangeOwnPasswordDto) {
    return this.auth.changeOwnPassword(user, dto.current, dto.next, dto.twoFaCode);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('2fa/setup')
  @ApiOperation({ summary: 'Inicia o enrolamento de 2FA (devolve QR Code)' })
  beginTwoFa(@CurrentUser() user: JwtPayload) {
    return this.auth.beginTwoFaSetup(user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle(SECRET_THROTTLE)
  @Post('2fa/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Confirma e activa o 2FA' })
  async confirmTwoFa(
    @CurrentUser() user: JwtPayload,
    @Body() dto: EnableTwoFaDto,
  ): Promise<void> {
    await this.auth.confirmTwoFa(user, dto.token);
  }
}
