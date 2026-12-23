import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { VerticalPayDto } from '../../pos/dto/vertical-pay.dto';

export class CreateTableDto {
  @IsOptional() @IsString() @Length(1, 20) code?: string;
  @IsString() @Length(1, 60) name!: string;
  @IsOptional() @IsString() @Length(1, 60) area?: string;
  @IsOptional() @IsInt() @Min(1) @Max(50) seats?: number;
  /** Loja da mesa (só a gestão geral escolhe; quem é de uma loja cria na sua). */
  @IsOptional() @IsUUID() storeId?: string;
}

export class OpenOrderDto {
  @IsUUID() tableId!: string;
  @IsOptional() @IsInt() @Min(1) @Max(50) guests?: number;
  @IsOptional() @IsString() @Length(1, 120) customerName?: string;
}

export class AddItemDto {
  @IsString() productCode!: string;
  @IsNumber() @Min(0.001) @Max(9999) quantity!: number;
  @IsOptional() @IsString() @MaxLength(200) notes?: string;
}

export class KitchenStatusDto {
  @IsString() status!: string; // PENDING | PREPARING | READY | SERVED
}

export class CloseOrderDto {
  @IsOptional() @IsUUID() chargeToReservationId?: string;
}

export class RecipeItemDto {
  @IsString() ingredientCode!: string;
  @IsNumber() @Min(0.001) quantity!: number;
  /** Quebra/desperdício % (aparas, encolhimento): consumo/custo = qtd × (1+q/100). */
  @IsOptional() @IsNumber() @Min(0) @Max(90) wastePct?: number;
}

export class SetRecipeDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RecipeItemDto)
  items!: RecipeItemDto[];
}

/** Ordem de produção (fornada): consome os ingredientes da receita AGORA e dá
 *  entrada do produto acabado no stock (padaria/pastelaria/produção). */
export class ProductionDto {
  @IsString() productCode!: string;
  @IsNumber() @Min(0.001) @Max(100000) quantity!: number;
  @IsOptional() @IsString() @Length(1, 200) note?: string;
}

export class TransferOrderDto {
  @IsUUID() tableId!: string;
}

export class SplitPartDto {
  @IsUUID() itemId!: string;
  @IsNumber() @Min(0.001) quantity!: number;
}

/** Dividir a conta: artigos a pagar agora + pagamento (como em Faturar). */
export class SplitInvoiceDto extends VerticalPayDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SplitPartDto)
  items!: SplitPartDto[];
}

export class ReasonDto {
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
export class MinutesDto {
  @IsNumber() @Min(1) @Max(240) minutes!: number;
}
export class PriorityDto {
  @IsInt() @Min(0) @Max(2) priority!: number;
}
export class SetZoneDto {
  /** KITCHEN, BAR ou null (decide pelo nome da categoria). */
  @IsOptional() @IsIn(['KITCHEN', 'BAR']) zone?: 'KITCHEN' | 'BAR' | null;
}
/** Pedido de balcão que a caixa manda para a cozinha. */
export class CounterOrderDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AddItemDto)
  items!: AddItemDto[];
  @IsOptional() @IsString() @MaxLength(120) customerName?: string;
}
