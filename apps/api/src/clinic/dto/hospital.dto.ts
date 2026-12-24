import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { EmptyToUndef } from '../../services/dto/service-order.dto';

const CATEGORIES = ['MEDICO', 'ENFERMEIRO', 'TECNICO', 'RECECAO', 'LABORATORIO', 'FARMACIA', 'ADMIN', 'OUTRO'];
const WARDS = ['ENFERMARIA', 'UTI', 'ISOLAMENTO', 'QUARTO'];
const RISKS = ['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE'];
const MONEY = 1_000_000_000;

export class ProfessionalDto {
  @IsString() @Length(1, 120) name!: string;
  @IsOptional() @IsIn(CATEGORIES) category?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(40) licenseNumber?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(80) specialty?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(80) subspecialty?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(40) office?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) schedule?: string;
  @IsOptional() @IsBoolean() onCall?: boolean;
  @EmptyToUndef() @IsOptional() @IsUUID() userId?: string;
}
export class UpdateProfessionalDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsString() @MaxLength(40) licenseNumber?: string;
  @IsOptional() @IsString() @MaxLength(80) specialty?: string;
  @IsOptional() @IsString() @MaxLength(40) office?: string;
  @IsOptional() @IsString() @MaxLength(120) schedule?: string;
  @IsOptional() @IsBoolean() onCall?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** Conta de acesso; vazio desliga. */
  @IsOptional() @Matches(/^$|^[0-9a-f-]{36}$/i, { message: 'Conta de acesso inválida.' }) userId?: string;
}

export class PrescriptionItemDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsString() @Length(1, 200) medication!: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(80) dosage?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(200) posology?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(40) route?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(60) duration?: string;
  @IsOptional() @IsNumber() @Min(0.001) @Max(9999) quantity?: number;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
export class PrescriptionDto {
  @IsOptional() @IsUUID() patientId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) patientName?: string;
  @IsOptional() @IsUUID() consultationId?: string;
  @IsOptional() @IsUUID() professionalId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) professional?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /** O aviso de alergia foi visto e receita-se na mesma. */
  @IsOptional() @IsBoolean() allergyOk?: boolean;
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => PrescriptionItemDto) items!: PrescriptionItemDto[];
}

/** Valores possíveis numa pessoa viva: fora disto é engano de escrita (36,5 escrito 365). */
export class VitalsDto {
  @IsUUID() patientId!: string;
  @IsOptional() @IsUUID() consultationId?: string;
  @IsOptional() @IsNumber() @Min(25, { message: 'Temperatura fora do possível.' }) @Max(45, { message: 'Temperatura fora do possível.' }) temperatureC?: number;
  @IsOptional() @IsInt() @Min(30, { message: 'Tensão máxima fora do possível.' }) @Max(300, { message: 'Tensão máxima fora do possível.' }) systolic?: number;
  @IsOptional() @IsInt() @Min(15, { message: 'Tensão mínima fora do possível.' }) @Max(200, { message: 'Tensão mínima fora do possível.' }) diastolic?: number;
  @IsOptional() @IsInt() @Min(15, { message: 'Pulsação fora do possível.' }) @Max(300, { message: 'Pulsação fora do possível.' }) heartRate?: number;
  @IsOptional() @IsInt() @Min(4, { message: 'Respiração fora do possível.' }) @Max(100, { message: 'Respiração fora do possível.' }) respRate?: number;
  @IsOptional() @IsInt() @Min(30, { message: 'Saturação fora do possível.' }) @Max(100, { message: 'Saturação fora do possível.' }) spo2?: number;
  @IsOptional() @IsNumber() @Min(0.3, { message: 'Peso fora do possível.' }) @Max(500, { message: 'Peso fora do possível.' }) weightKg?: number;
  @IsOptional() @IsNumber() @Min(20, { message: 'Altura fora do possível.' }) @Max(260, { message: 'Altura fora do possível.' }) heightCm?: number;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class BedDto {
  @IsString() @Length(1, 20) code!: string;
  @IsOptional() @IsIn(WARDS) ward?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(40) room?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(MONEY) dailyRate?: number;
}
export class UpdateBedDto {
  @IsOptional() @IsIn(WARDS) ward?: string;
  @IsOptional() @IsString() @MaxLength(40) room?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(MONEY) dailyRate?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class AdmitDto {
  @IsOptional() @IsUUID() patientId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) patientName?: string;
  @IsUUID() bedId!: string;
  /** Episódio de emergência de onde vem o doente: fecha-se com o internamento. */
  @IsOptional() @IsUUID() triageId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) professional?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
export class TransferBedDto { @IsUUID() bedId!: string }
export class DischargeDto { @IsOptional() @IsIn(['DISCHARGED', 'DECEASED']) outcome?: string }

export class TriageDto {
  @IsOptional() @IsUUID() patientId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) patientName?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(500) complaint?: string;
  @IsOptional() @IsIn(RISKS) risk?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(40) room?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) professional?: string;
}
export class TriageStatusDto {
  @IsString() @Length(1, 20) status!: string;
  @IsOptional() @IsIn(RISKS) risk?: string;
}

export class ExamDto {
  @IsOptional() @IsUUID() patientId?: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) patientName?: string;
  @IsString() @Length(1, 160) examType!: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(120) requestedBy?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(MONEY) fee?: number;
}
export class UpdateExamDto {
  @IsOptional() @IsString() @Length(1, 20) status?: string;
  @IsOptional() @IsString() @MaxLength(8000) resultText?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(MONEY) fee?: number;
}

export class InsurerDto {
  @IsString() @Length(1, 120) name!: string;
  @EmptyToUndef() @IsOptional() @IsString() @MaxLength(80) plan?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) coveragePct?: number;
  @EmptyToUndef() @IsOptional() @IsString() @Length(5, 20) nif?: string;
}
export class UpdateInsurerDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() @MaxLength(80) plan?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) coveragePct?: number;
  @IsOptional() @IsString() @MaxLength(20) nif?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class AssignInsurerDto { @IsOptional() @IsUUID() insurerId?: string | null }
export class InsurerInvoiceDto {
  /** Só estes atos; sem lista, todos os que faltam faturar. */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsUUID(undefined, { each: true }) claimIds?: string[];
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data de vencimento inválida.' }) dueDate?: string;
}
export class ClaimStatusDto {
  @IsIn(['PENDING', 'SUBMITTED', 'PAID', 'REJECTED']) status!: string;
  /** Como o convénio pagou (recibo na conta corrente). */
  @IsOptional() @IsIn(['TRANSFER', 'CASH', 'CARD', 'EXPRESS', 'REFERENCE']) method?: 'TRANSFER' | 'CASH' | 'CARD' | 'EXPRESS' | 'REFERENCE';
}
