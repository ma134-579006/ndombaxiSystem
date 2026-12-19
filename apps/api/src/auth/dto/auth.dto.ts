import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';

export class ForgotPasswordDto {
  /** E-mail OU telemóvel (9 dígitos) da conta. */
  @IsString() @Length(3, 200)
  email!: string;

  /** PASSWORD (painel) ou PIN (caixa). */
  @IsOptional() @IsIn(['PASSWORD', 'PIN'])
  kind?: string;

  @IsOptional() @IsString()
  companyCode?: string;

  /** Por onde recebe o link: EMAIL (padrão) ou WHATSAPP (telemóvel do utilizador). */
  @IsOptional() @IsIn(['EMAIL', 'WHATSAPP'])
  via?: string;
}

export class ResetPasswordDto {
  @IsString() @IsNotEmpty()
  token!: string;

  /** Nova senha (>=6) ou PIN (6 dígitos), conforme o tipo do token. */
  @IsString() @Length(4, 100)
  secret!: string;

  /** Código da verificação em 2 passos (quando a conta a tem ligada). */
  @IsOptional() @IsString() @Matches(/^\d{6}(\d{6})?$/, { message: 'Código de verificação inválido.' })
  twoFaCode?: string;

  @IsOptional() @IsBoolean()
  twoFaResend?: boolean;
}

export class ChangeOwnPasswordDto {
  @IsString() @Length(1, 100)
  current!: string;

  @IsString() @Length(8, 72)
  next!: string;

  @IsOptional() @IsString() @Matches(/^\d{6}(\d{6})?$/, { message: 'Código de verificação inválido.' })
  twoFaCode?: string;
}

export class PlatformLoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}(\d{6})?$/, { message: 'Código de verificação inválido.' })
  twoFaToken?: string;

  /** Pede outro código da verificação em 2 passos. */
  @IsOptional()
  @IsBoolean()
  twoFaResend?: boolean;
}

export class TenantLoginDto {
  /** Código curto da empresa (também via header X-Tenant-Code). */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/)
  companyCode?: string;

  /** E-mail OU telemóvel (9 dígitos) — os dois servem para entrar. */
  @IsString()
  @Length(3, 254)
  email!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}(\d{6})?$/, { message: 'Código de verificação inválido.' })
  twoFaToken?: string;

  /** Pede outro código da verificação em 2 passos. */
  @IsOptional()
  @IsBoolean()
  twoFaResend?: boolean;
}

export class RefreshDto {
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}

export class EnableTwoFaDto {
  @IsString()
  @Length(6, 6)
  token!: string;
}

/** Pass do funcionário (QR / código de barras). */
export class PassLoginDto {
  @IsString()
  @Length(10, 200)
  code!: string;

  @IsOptional()
  @IsString()
  twoFaToken?: string;

  @IsOptional()
  @IsBoolean()
  twoFaResend?: boolean;
}

export class PinLoginDto {
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/)
  companyCode!: string;

  @IsString()
  @IsNotEmpty()
  userId!: string;

  @IsString()
  @Matches(/^\d{4,8}$/, { message: 'PIN inválido.' })
  pin!: string;
}

export class StaffPinLoginDto {
  /** E-mail OU telemóvel do FUNCIONÁRIO (não da empresa). O sistema descobre a empresa+loja. */
  @IsString()
  @Length(3, 254)
  email!: string;

  @IsString()
  @Matches(/^\d{4,8}$/, { message: 'PIN inválido.' })
  pin!: string;
}

export class GoogleLoginDto {
  /** Opcional — a empresa é encontrada pelo e-mail da conta Google;
   *  só é preciso para desempatar quando o e-mail existe em várias. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/)
  companyCode?: string;

  @IsString()
  @IsNotEmpty()
  idToken!: string;
}

/** Login com Facebook (access token do SDK); a empresa vem do e-mail. */
export class FacebookLoginDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/)
  companyCode?: string;

  @IsString()
  @IsNotEmpty()
  accessToken!: string;
}

/** O próprio perfil: nome e/ou foto (data URL ou https). Serve a empresa E o Super Admin. */
export class UpdateMyProfileDto {
  @IsOptional() @IsString() @Length(1, 120)
  name?: string;
  /** null/"" = remover a foto. */
  @IsOptional() @IsString() @Matches(/^(|data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+|https:\/\/\S+)$/) @Length(0, 3_000_000)
  photoUrl?: string | null;
}

/** Avisos por email/WhatsApp do próprio utilizador. */
export class UpdateMyNotifyDto {
  @IsOptional() @IsString() @Length(0, 30)
  phone?: string;
  /** Senha atual — obrigatória para mudar o telemóvel (serve para recuperar a conta). */
  @IsOptional() @IsString() @Length(0, 200)
  password?: string;
  @IsOptional() @IsBoolean()
  notifyEmail?: boolean;
  @IsOptional() @IsBoolean()
  notifyWhatsapp?: boolean;
}

export class StartPhoneWaDto {
  @IsString() @Length(9, 30)
  phone!: string;
  /** Senha ou PIN — só para trocar um número já confirmado por outro. */
  @IsOptional() @IsString() @Length(0, 200)
  password?: string;
}

export class SendPhoneCodeDto {
  @IsString() @Length(9, 30)
  phone!: string;
  /** whatsapp | email */
  @IsString() @Length(5, 8)
  channel!: string;
  /** Senha ou PIN — só para trocar um número já confirmado por outro. */
  @IsOptional() @IsString() @Length(0, 200)
  password?: string;
}

export class VerifyPhoneCodeDto {
  @IsString() @Length(6, 6)
  code!: string;
}

export class UpdateThemeDto {
  /** Id do tema (vazio = padrão). Validado/whitelisted no serviço. */
  @IsString()
  @Matches(/^[a-z]{0,16}$/)
  theme!: string;
}

/** Desbloqueio do ecrã de bloqueio do POS (re-verifica o PIN do próprio utilizador). */
/** Trocar de loja: loja de destino e, se não for a direção, o PIN de um gerente. */
export class SwitchStoreDto {
  @IsUUID('all', { message: 'Loja inválida.' })
  storeId!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4,8}$/, { message: 'PIN inválido.' })
  approvalPin?: string;
}

export class VerifyPinDto {
  @IsString()
  @Matches(/^\d{4,8}$/, { message: 'PIN inválido.' })
  pin!: string;
}

/** Desbloqueio do ecrã de bloqueio do painel (re-verifica a palavra-passe). */
export class VerifyPasswordDto {
  @IsString()
  @IsNotEmpty()
  password!: string;
}
