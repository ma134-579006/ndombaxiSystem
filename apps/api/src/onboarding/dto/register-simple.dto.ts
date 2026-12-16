import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, Length, Matches, MinLength } from 'class-validator';
import { PlanTier } from '@prisma/client';
import { Transform } from 'class-transformer';
import { NIF_MESSAGE, NIF_REGEX, normalizeNif } from '../nif.service';

/** Registo simples: email + palavra-passe própria OU conta Google. */
export class RegisterSimpleDto {
  @IsOptional()
  @IsEmail()
  email?: string;

  /** Telemóvel (9 dígitos, ex.: 923 456 789) — OBRIGATÓRIO: avisos por WhatsApp, recuperação e login. */
  @IsString()
  @Length(9, 20)
  phone!: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  /** ID token do Google (alternativa ao email/password). */
  @IsOptional()
  @IsString()
  googleIdToken?: string;

  /** Access token do Facebook (alternativa ao email/password). */
  @IsOptional()
  @IsString()
  facebookAccessToken?: string;

  /** NIF da empresa (opcional no registo; senão pede-se no setup). */
  @IsOptional()
  @Transform(({ value }) => (value ? normalizeNif(value) : undefined))
  @IsString()
  @Matches(NIF_REGEX, { message: NIF_MESSAGE })
  nif?: string;

  /** Aceita receber novidades e campanhas. */
  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  /** Termo de utilização e tratamento de dados: aceitação obrigatória (Lei n.º 22/11). */
  @IsBoolean()
  acceptTerms!: boolean;

  @IsString()
  @Length(1, 40)
  termsVersion!: string;

  @IsEnum(PlanTier)
  planTier!: PlanTier;

  /** Tipo de negócio (adapta o painel): RETAIL | RESTAURANT | SERVICES | HOSPITALITY | CLINIC. */
  @IsOptional()
  @IsString()
  @Matches(/^(RETAIL|RESTAURANT|SERVICES|HOSPITALITY|CLINIC|PHARMACY)$/, { message: 'Tipo de negócio inválido.' })
  businessType?: string;
}

/** Conclusão do setup obrigatório (nome, código, NIF, logo). */
export class CompleteSetupDto {
  @IsString()
  @Length(2, 120)
  name!: string;

  /** Código da loja (slug). Opcional: se omitido, é gerado a partir do nome. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/, { message: 'Código: minúsculas, dígitos e hífens.' })
  companyCode?: string;

  @Transform(({ value }) => normalizeNif(value))
  @IsString()
  @Matches(NIF_REGEX, { message: NIF_MESSAGE })
  nif!: string;

  @IsOptional()
  @IsString()
  @Length(0, 2_600_000)
  logoUrl?: string;

  // ── Assistente "Bem-Vindo" (estilo Vendus) ──
  @IsOptional() @IsString() @Length(0, 200) address?: string;
  @IsOptional() @IsString() @Length(0, 80) city?: string;
  @IsOptional() @IsString() @Length(0, 120) responsibleName?: string;
  @IsOptional() @IsString() @Matches(/^[+\d\s()-]{0,30}$/, { message: 'Telefone inválido.' }) responsiblePhone?: string;
  @IsOptional() @IsString() @Matches(/^(OWNER|MANAGER|IT|ACCOUNTANT|OTHER)?$/, { message: 'Cargo inválido.' }) responsibleRole?: string;
  @IsOptional() @IsString() @Matches(/^(INVOICING|POS|RESTAURANT|ECOMMERCE)?$/, { message: 'Objectivo inválido.' }) usage?: string;
}

/** "Validar NIF" do assistente. */
export class ValidateNifDto {
  @Transform(({ value }) => normalizeNif(value))
  @IsString()
  nif!: string;
}
