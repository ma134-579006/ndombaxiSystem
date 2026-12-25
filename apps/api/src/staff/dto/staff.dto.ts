import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';

export class CreateStaffDto {
  @IsString()
  @Length(2, 120)
  name!: string;

  @IsEmail()
  email!: string;

  /** Papel da empresa (validado no serviço — nunca SUPER_ADMIN). */
  @IsString()
  role!: string;

  @IsOptional()
  @IsString()
  storeId?: string;

  /** Todas as lojas onde pode trabalhar; com mais de uma, escolhe ao entrar na caixa. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  storeIds?: string[];

  /** Se ausente, é gerada uma palavra-passe temporária. */
  @IsOptional()
  @IsString()
  @Length(8, 72)
  password?: string;

  /** PIN de 6 dígitos para o POS (opcional). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'O PIN deve ter exactamente 6 dígitos.' })
  pin?: string;

  /**
   * Id do funcionário — só quando o posto (servidor local) replica para a nuvem
   * um funcionário que criou: o mesmo id nos dois lados, para as edições
   * seguintes (PIN, senha) acertarem no mesmo registo.
   */
  @IsOptional()
  @IsUUID()
  id?: string;

  /** Com `password` dada: obriga a trocá-la no 1.º login (senha temporária replicada). */
  @IsOptional()
  @IsBoolean()
  mustResetPw?: boolean;

  /** Telemóvel/WhatsApp para os avisos e a recuperação de senha/PIN (opcional). */
  @IsOptional()
  @IsString()
  @Length(0, 30)
  phone?: string;
}

export class UpdateStaffDto {
  @IsOptional()
  @IsString()
  @Length(2, 120)
  name?: string;

  @IsOptional()
  @IsString()
  role?: string;

  /** Loja do funcionário; `null` = sem loja específica (vê/vende em todas). */
  @IsOptional()
  @IsString()
  storeId?: string | null;

  /** Todas as lojas onde pode trabalhar (vazio/null = só a sua). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  storeIds?: string[] | null;

  /** Motivo da transferência (fica na auditoria e no histórico). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  photoUrl?: string;

  /** Telemóvel/WhatsApp (vazio = retirar). */
  @IsOptional()
  @IsString()
  @Length(0, 30)
  phone?: string;
}

export class ResetPasswordDto {
  /** Se ausente, é gerada uma palavra-passe temporária. */
  @IsOptional()
  @IsString()
  @Length(8, 72)
  password?: string;

  /** Com `password` dada: obriga a trocá-la no 1.º login (senha temporária replicada). */
  @IsOptional()
  @IsBoolean()
  mustResetPw?: boolean;
}

export class SetPinDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'O PIN deve ter exactamente 6 dígitos.' })
  pin!: string;
}
