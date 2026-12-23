import { IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { VerticalPayDto } from '../../pos/dto/vertical-pay.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** IVA da estadia e dos extras: 14 % (normal), 7 %, 5 % ou isento. */
const IVA = ['NOR', 'INT', 'RED', 'ISE'];

export class CreateRoomDto {
  @IsOptional() @IsString() @Length(1, 20) code?: string;
  @IsString() @Length(1, 60) name!: string;
  @IsOptional() @IsString() @Length(1, 40) roomType?: string;
  @IsOptional() @IsString() @Length(1, 20) category?: string;
  @IsOptional() @IsString() @Length(1, 10) floor?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) capacity?: number;
  @IsOptional() @IsNumber() @Min(0) rate?: number;
  @IsOptional() @IsIn(IVA) ivaCode?: string;
  @IsOptional() @IsString() photoUrl?: string;
  /** Loja (hotel) do quarto: só a gestão geral escolhe. */
  @IsOptional() @IsUUID() storeId?: string;
}

export class UpdateRoomDto {
  @IsOptional() @IsString() @Length(1, 60) name?: string;
  @IsOptional() @IsString() @Length(1, 40) roomType?: string;
  @IsOptional() @IsString() @Length(1, 20) category?: string;
  @IsOptional() @IsString() @Length(1, 10) floor?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) capacity?: number;
  @IsOptional() @IsNumber() @Min(0) rate?: number;
  @IsOptional() @IsIn(IVA) ivaCode?: string;
  @IsOptional() @IsString() photoUrl?: string;
}

export class RoomStatusDto {
  @IsString() @Matches(/^(AVAILABLE|RESERVED|OCCUPIED|CLEANING|MAINTENANCE|BLOCKED)$/) status!: string;
}

export class CreateHousekeepingDto {
  @IsUUID() roomId!: string;
  @IsOptional() @IsString() @Matches(/^(CLEAN|CHANGE_LINEN|INSPECT)$/) task?: string;
  @IsOptional() @IsString() @Length(1, 80) assignedTo?: string;
  @IsOptional() @IsString() @Length(1, 200) notes?: string;
}

export class CreateMaintenanceDto {
  @IsUUID() roomId!: string;
  @IsString() @Length(2, 200) problem!: string;
  @IsOptional() @IsString() @Length(1, 80) assignedTo?: string;
}

export class StatusOnlyDto {
  @IsString() @Length(1, 30) status!: string;
}

export class CreateReservationDto {
  @IsUUID() roomId!: string;
  @IsOptional() @IsString() @Length(1, 120) guestName?: string;
  @IsOptional() @IsString() @Length(1, 40) guestPhone?: string;
  @IsOptional() @IsEmail({}, { message: 'E-mail inválido.' }) guestEmail?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @Matches(DAY, { message: 'Data de entrada inválida.' }) checkIn!: string;
  @Matches(DAY, { message: 'Data de saída inválida.' }) checkOut!: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) guests?: number;
}

export class UpdateReservationDto {
  @IsOptional() @IsString() @Length(1, 120) guestName?: string;
  @IsOptional() @IsString() @Length(1, 40) guestPhone?: string;
  @IsOptional() @IsEmail({}, { message: 'E-mail inválido.' }) guestEmail?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @Matches(DAY, { message: 'Data de entrada inválida.' }) checkIn?: string;
  @IsOptional() @Matches(DAY, { message: 'Data de saída inválida.' }) checkOut?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) guests?: number;
}

export class FolioItemDto {
  @IsOptional() @IsString() productCode?: string;
  @IsOptional() @IsString() @Length(1, 200) description?: string;
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
  @IsOptional() @IsNumber() @Min(0.001) @Max(9999) quantity?: number;
  @IsOptional() @IsIn(IVA) ivaCode?: string;
}

export class ReservationStatusDto {
  @IsString() status!: string;
  /** Motivo (obrigatório para anular uma estadia em curso; fica na auditoria). */
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class ExtendStayDto {
  /** Nova data de saída (posterior à atual). YYYY-MM-DD. */
  @IsString() @Matches(DAY, { message: 'Data inválida (use YYYY-MM-DD).' }) checkOut!: string;
}

export class ChangeRoomDto {
  @IsUUID() roomId!: string;
  /** Passa a pagar a diária do quarto novo; sem isto mantém a combinada. */
  @IsOptional() @IsBoolean() useRate?: boolean;
}

/** Check-out: como paga e, se sair antes do combinado, quantas noites se cobram. */
export class CheckOutDto extends VerticalPayDto {
  @IsOptional() @IsInt() @Min(1) @Max(366) nights?: number;
}
