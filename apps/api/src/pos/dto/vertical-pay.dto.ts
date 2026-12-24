import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateNested } from 'class-validator';
import { PaymentPartDto } from './emit-invoice.dto';

/** Como se paga um ato dos módulos (mesa, estadia, ordem de serviço, consulta…): igual à caixa, com cliente e NIF. */
export class VerticalPayDto {
  @IsOptional() @IsIn(['CASH', 'CARD', 'TRANSFER', 'REFERENCE', 'EXPRESS', 'CREDIT'])
  paymentType?: 'CASH' | 'CARD' | 'TRANSFER' | 'REFERENCE' | 'EXPRESS' | 'CREDIT';
  @IsOptional() @IsNumber() @Min(0) tendered?: number;
  @IsOptional() @IsUUID() customerId?: string;
  /** Pagamento misto: parte em dinheiro, parte no TPA… */
  @IsOptional() @IsArray() @ArrayMaxSize(4) @ValidateNested({ each: true }) @Type(() => PaymentPartDto)
  payments?: PaymentPartDto[];
  /** NIF para a fatura quando o cliente não tem ficha. */
  @IsOptional() @IsString() @MaxLength(20) customerTaxId?: string;
  /** Vencimento de uma venda a crédito. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data de vencimento inválida.' }) dueDate?: string;
}
