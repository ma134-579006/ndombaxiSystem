import {
  IsArray,
  IsBoolean,
  IsHexColor,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Dados da empresa (Definições da Conta) — todos opcionais, texto curto. */
export class CompanyProfileDto {
  @IsOptional() @IsString() @Length(0, 120) tradeName?: string;
  @IsOptional() @IsString() @Length(0, 60) shareCapital?: string;
  @IsOptional() @IsString() @Length(0, 120) registry?: string;
  @IsOptional() @IsString() @Length(0, 20) postalCode?: string;
  @IsOptional() @IsString() @Length(0, 80) city?: string;
  @IsOptional() @IsString() @Length(0, 80) region?: string;
  @IsOptional() @IsString() @Length(0, 160) website?: string;
  @IsOptional() @IsString() @Length(0, 40) cae?: string;
  /** IBAN (bloco "Dados Bancários" da fatura). Só letras, números e espaços. */
  @IsOptional() @IsString() @Matches(/^$|^[A-Z]{2}[0-9]{2}[A-Z0-9 ]{10,40}$/i, { message: 'IBAN inválido.' }) iban?: string;
}

/** Branding / definições visuais da montra (linha única por tenant, §8). */
export class UpdateSiteSettingsDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  brandName?: string;

  @IsOptional()
  @IsString()
  @Length(0, 200)
  tagline?: string;

  @IsOptional()
  @IsString()
  // Data URL do logotipo: cliente limita a 1,5 MB; +34% do base64.
  @Length(0, 2_600_000)
  logoUrl?: string;

  @IsOptional()
  @IsString()
  faviconUrl?: string;

  @IsOptional()
  @IsHexColor()
  primaryColor?: string;

  @IsOptional()
  @IsHexColor()
  secondaryColor?: string;

  @IsOptional()
  @IsString()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  contactPhone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  receiptMessage?: string;

  /** Dados da empresa para os documentos (Definições da Conta). */
  @IsOptional()
  @ValidateNested()
  @Type(() => CompanyProfileDto)
  companyProfile?: CompanyProfileDto;

  /** IVA aplicado quando o produto escolhe "Automático" (padrão da empresa). */
  @IsOptional()
  @IsIn(['NOR', 'INT', 'RED', 'ISE', 'OUT'])
  defaultIvaCode?: string;

  /** IVA dos atos de saúde (consultas, exames, internamento): taxa normal ou isento. */
  @IsOptional()
  @IsIn(['NOR', 'ISE'])
  clinicalIvaCode?: string;

  @IsOptional()
  @IsObject()
  social?: Record<string, string>;

  @IsOptional()
  @IsString()
  customCss?: string;

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  /** Módulo Loja Online ligado/desligado (portal público). */
  @IsOptional()
  @IsBoolean()
  onlineStoreEnabled?: boolean;

  /** "Permitir vender produtos sem stock" (Configurações → Stock, como no Vendus). */
  @IsOptional()
  @IsBoolean()
  allowSellWithoutStock?: boolean;

  /** Várias lojas: os produtos sem loja escolhida vendem-se em todas. */
  @IsOptional()
  @IsBoolean()
  shareProducts?: boolean;

  /** Várias lojas: um só stock para todas. */
  @IsOptional()
  @IsBoolean()
  shareStock?: boolean;
}

/** Página construída no editor de blocos. */
export class CreatePageDto {
  @IsString()
  @Length(1, 120)
  slug!: string;

  @IsString()
  @Length(1, 200)
  title!: string;

  @IsOptional()
  @IsArray()
  blocks?: unknown[];

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdatePageDto {
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;

  @IsOptional()
  @IsArray()
  blocks?: unknown[];

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

