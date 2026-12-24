import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';

/** Campo opcional de texto: converte "" (ou só espaços) em `undefined` para que
 *  o @IsOptional o ignore — senão o @Length(1,…) rejeitava strings vazias (400).
 *  Aplica-se a formulários que enviam campos vazios (painel e loja online). */
export const EmptyToUndef = () => Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value));

/** IVA da mão-de-obra e dos serviços: 14 % (normal), 7 %, 5 % ou isento. */
const IVA = ['NOR', 'INT', 'RED', 'ISE'];

export class CreateServiceOrderDto {
  @EmptyToUndef() @IsOptional() @IsEmail({}, { message: 'E-mail inválido.' }) customerEmail?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 120) customerName?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 40) customerPhone?: string;
  @IsOptional() @IsUUID() equipmentId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 20) equipmentType?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 120) equipmentLabel?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 80) equipmentRef?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 2000) problem?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 120) assignedTo?: string;
  @IsOptional() @IsInt() @IsIn([0, 90, 180, 365]) warrantyDays?: number;
}

export class CreateEquipmentDto {
  @IsOptional() @IsString() customerId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 120) customerName?: string;
  @IsOptional() @IsString() @IsIn(['VEHICLE', 'DEVICE', 'OTHER']) kind?: string;
  @IsString() @Length(1, 120) label!: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 60) brand?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 60) model?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 60) serial?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 20) plate?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 40) vin?: string;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 30) color?: string;
  @IsOptional() @IsInt() year?: number;
  @IsOptional() @IsInt() @Min(0) km?: number;
  @IsOptional() @IsInt() @Min(0) nextServiceKm?: number;
  @EmptyToUndef() @IsOptional() @IsString() @Length(1, 500) notes?: string;
}

export class UpdateEquipmentDto {
  @IsOptional() @IsString() @Length(0, 120) customerName?: string;
  @IsOptional() @IsString() @IsIn(['VEHICLE', 'DEVICE', 'OTHER']) kind?: string;
  @IsOptional() @IsString() @Length(1, 120) label?: string;
  @IsOptional() @IsString() @Length(0, 60) brand?: string;
  @IsOptional() @IsString() @Length(0, 60) model?: string;
  @IsOptional() @IsString() @Length(0, 60) serial?: string;
  @IsOptional() @IsString() @Length(0, 20) plate?: string;
  @IsOptional() @IsString() @Length(0, 40) vin?: string;
  @IsOptional() @IsString() @Length(0, 30) color?: string;
  @IsOptional() @IsInt() @Min(1900) @Max(2100) year?: number;
  @IsOptional() @IsInt() @Min(0) @Max(9_999_999) km?: number;
  @IsOptional() @IsInt() @Min(0) @Max(9_999_999) nextServiceKm?: number;
  @IsOptional() @IsString() @Length(0, 500) notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AddServiceItemDto {
  @IsOptional() @IsString() kind?: string;        // PART | LABOR | SERVICE
  @IsOptional() @IsString() productCode?: string; // peça do stock
  @IsOptional() @IsString() @Length(1, 200) description?: string;
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
  @IsOptional() @IsNumber() @Min(0.001) @Max(9999) quantity?: number;
  @IsOptional() @IsIn(IVA) ivaCode?: string;
}

export class UpdateServiceItemDto {
  @IsOptional() @IsNumber() @Min(0.001) @Max(9999) quantity?: number;
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
}

export class UpdateServiceOrderDto {
  @IsOptional() @IsString() @Length(0, 4000) diagnosis?: string;
  @IsOptional() @IsString() @Length(0, 120) assignedTo?: string;
  @IsOptional() @IsString() @Length(0, 2000) notes?: string;
  @IsOptional() @IsInt() @IsIn([0, 90, 180, 365]) warrantyDays?: number;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsString() @Length(0, 120) customerName?: string;
  @IsOptional() @IsString() @Length(0, 40) customerPhone?: string;
  @IsOptional() @IsString() @Length(0, 120) equipmentLabel?: string;
  @IsOptional() @IsString() @Length(0, 80) equipmentRef?: string;
  @IsOptional() @IsString() @Length(0, 2000) problem?: string;
}

export class ServiceStatusDto {
  @IsString() status!: string;
  /** Motivo: entregar sem faturar (só a gerência) ou cancelar com o trabalho já começado. Fica na auditoria. */
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
  /** Entregar já e cobrar depois: a OS fica na lista «Por cobrar». */
  @IsOptional() @IsBoolean() unpaid?: boolean;
}

// ── MECÂNICA (oficina auto) — receção do veículo, orçamento, tempos, agenda ──
export class ChecklistItemDto {
  @IsString() @Length(1, 60) key!: string;
  @IsString() @Length(1, 80) label!: string;
  @IsOptional() ok?: boolean;
  @IsOptional() @IsString() @Length(0, 200) note?: string;
}
export class ReceptionPhotoDto {
  @IsString() @Length(1, 2_000_000) url!: string; // data URL ou URL
  @IsOptional() @IsString() @Length(0, 120) caption?: string;
}
export class ReceiveVehicleDto {
  @IsOptional() @IsInt() @Min(0) @Max(9_999_999) kmIn?: number;
  @IsOptional() @IsString() @IsIn(['EMPTY', 'LOW', 'HALF', 'HIGH', 'FULL']) fuelLevel?: string;
  @IsOptional() @IsString() @Length(0, 2000) vehicleState?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => ChecklistItemDto) checklist?: ChecklistItemDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => ReceptionPhotoDto) photos?: ReceptionPhotoDto[];
  @IsOptional() @IsString() @Length(0, 2_000_000) signature?: string; // data URL
  @IsOptional() @IsInt() @Min(0) @Max(525_600) estMinutes?: number;
  @IsOptional() @IsString() scheduledAt?: string; // data-hora (sem fuso = hora de Luanda); vazio apaga a marcação
  // Assistência de telemóveis (equipamento DEVICE)
  @IsOptional() @IsString() @Length(0, 40) imei?: string;
  @IsOptional() @IsString() @Length(0, 60) unlockCode?: string;
}
export class ScheduleDto {
  @IsOptional() @IsString() scheduledAt?: string; // ISO; vazio/omitido → remove marcação
}
export class ApproveQuoteDto {
  @IsOptional() @IsString() @Length(0, 120) approvedBy?: string;
}
