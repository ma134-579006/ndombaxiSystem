import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { InvoiceOrderDto } from '../../restaurant/dto/restaurant.dto';

/** Como se paga um ato dos módulos (estadia, ordem de serviço, consulta…): igual à caixa, com cliente e NIF. */
export class VerticalPayDto extends InvoiceOrderDto {
  /** NIF para a fatura quando o cliente não tem ficha. */
  @IsOptional() @IsString() @MaxLength(20) customerTaxId?: string;
  /** Vencimento de uma venda a crédito. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data de vencimento inválida.' }) dueDate?: string;
}
