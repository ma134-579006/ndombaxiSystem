import { Type } from 'class-transformer';
import {
  IsIn,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  Matches,
  Max,
  MaxLength,
  IsOptional,
  IsString,
  Length,
  Min,
  IsNumber,
  ValidateNested,
} from 'class-validator';

export class CheckoutLineDto {
  @IsString()
  @Length(1, 64)
  productCode!: string;

  @IsNumber()
  @Min(0.001)
  @Max(100_000)
  quantity!: number;
}

export class VisualSearchDto {
  /** Imagem em base64 (data-URI ou só o base64). */
  @IsString()
  @Length(16, 12_000_000)
  imageBase64!: string;

  @IsOptional()
  @IsString()
  mimeType?: string;
}

export class CustomerLocationDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  accuracy?: number;

  /** GPS, NETWORK (Wi-Fi/antenas) ou MANUAL (o cliente confirmou o ponto no mapa). */
  @IsOptional()
  @IsIn(['GPS', 'NETWORK', 'MANUAL'])
  source?: 'GPS' | 'NETWORK' | 'MANUAL';
}

export class CheckoutDto {
  /** Código do associado que trouxe o cliente (ligação ?ref=…; último clique). */
  @IsOptional()
  @IsString()
  @MaxLength(12)
  affiliateCode?: string;

  /** Código de cupão (opcional; exige sessão do cliente). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  couponCode?: string;

  /** Opcional: sem nome a encomenda fica como "Cliente" (o GPS é que é obrigatório). */
  @IsOptional()
  @IsString()
  @Length(0, 200)
  customerName?: string;

  @IsOptional()
  @IsEmail()
  customerEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  customerPhone?: string;

  /** NIF do cliente (opcional; necessário p/ factura com contribuinte). */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9A-Za-z]{5,20}$/, { message: 'NIF inválido (apenas letras e números, 5 a 20 caracteres).' })
  customerTaxId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  shippingAddress?: string;

  /** Província (ex.: Luanda) — opcional: a entrega guia-se pelo GPS. */
  @IsOptional()
  @IsString()
  @Length(0, 80)
  province?: string;

  /** Município (ex.: Belas) — opcional. */
  @IsOptional()
  @IsString()
  @Length(0, 80)
  municipality?: string;

  /** Bairro (ex.: Talatona) — opcional. */
  @IsOptional()
  @IsString()
  @Length(0, 120)
  neighborhood?: string;

  /** Levantar na loja (PICKUP) ou entrega numa morada (DELIVERY). Por omissão: entrega. */
  @IsOptional()
  @IsIn(['PICKUP', 'DELIVERY'])
  deliveryMethod?: 'PICKUP' | 'DELIVERY';

  /** Observações do cliente para a loja. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** Forma de pagamento escolhida no checkout. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  paymentMethod?: string;

  /** Localização GPS do cliente (entrega) — capturada no checkout. */
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  geoLat?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  geoLng?: number;

  /** Precisão do GPS em metros (quanto menor, mais exato). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  geoAccuracy?: number;

  /** Fonte do ponto (ver CustomerLocationDto.source). */
  @IsOptional()
  @IsIn(['GPS', 'NETWORK', 'MANUAL'])
  geoSource?: 'GPS' | 'NETWORK' | 'MANUAL';

  /** Ponto MANUAL: a posição MEDIDA de onde o cliente partiu (o servidor limita o salto a partir dela). */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) geoRefLat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) geoRefLng?: number;
  @IsOptional() @IsNumber() @Min(0) geoRefAccuracy?: number;

  /** O cliente autorizou a partilha da localização para entrega. */
  @IsOptional()
  geoConsent?: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CheckoutLineDto)
  lines!: CheckoutLineDto[];
}
