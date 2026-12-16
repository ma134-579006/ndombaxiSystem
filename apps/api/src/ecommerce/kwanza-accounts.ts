import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import type { JwtPayload } from '@nexus/types';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '../rbac/roles.enum';
import { KwanzaService, type AssociateRow } from './kwanza.service';
import { MediaR2Service } from './media-r2';

/**
 * Contas dos associados do LPS Kwanza:
 *  • o associado elimina a própria conta (Perfil → Eliminar conta), com a senha e a palavra ELIMINAR;
 *  • o Super Admin vê tudo, edita, bloqueia, reativa, elimina e cria associados.
 * ELIMINAR = apagar os dados pessoais e as publicações; as comissões, os saques e as encomendas
 * ficam (são registos financeiros das empresas), mas sem nome, telefone nem email do associado.
 */
const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);
const phoneNorm = (p: string) => { const d = String(p ?? '').replace(/\D/g, ''); return d.startsWith('00244') ? d.slice(5) : d.length > 9 && d.startsWith('244') ? d.slice(3) : d; };

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const pick = (n: number) => Array.from(randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join('');
/** Código pessoal das ligações (6) e senha temporária (8, sem letras/números ambíguos). */
export const newCode = () => pick(6);
export const tempPassword = () => pick(8);

/** Dados que substituem os pessoais numa conta eliminada (únicos, para não chocar com contas novas). */
export function erasedFields(id: string) {
  const tag = id.replace(/-/g, '').slice(0, 12);
  return {
    name: 'Conta eliminada', phone: `eliminado-${tag}`, email: null, photoUrl: null, taxId: null, taxIdVerified: false,
    province: null, municipality: null, address: null, bio: null, documentUrl: null, documentAiUrl: null,
    idCheckNote: null, interests: [] as string[], favorites: [] as string[], status: 'DELETED',
  };
}

class SelfDeleteDto { @IsString() @MaxLength(100) password!: string; @IsString() @MaxLength(20) confirm!: string; }
class ListQ { @IsOptional() @IsIn(['ACTIVE', 'BLOCKED', 'DELETED', 'ALL']) status?: string; @IsOptional() @IsString() @MaxLength(80) q?: string }
class EditDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(20) taxId?: string;
  @IsOptional() @IsBoolean() taxIdVerified?: boolean;
  @IsOptional() @IsString() @MaxLength(60) province?: string;
  @IsOptional() @IsString() @MaxLength(60) municipality?: string;
  @IsOptional() @IsString() @MaxLength(200) address?: string;
  @IsOptional() @IsString() @MaxLength(400) bio?: string;
}
class CreateDto {
  @IsString() @MinLength(3) @MaxLength(120) name!: string;
  @IsString() @MaxLength(20) phone!: string;
  @IsOptional() @IsEmail() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(20) taxId?: string;
  @IsOptional() @IsString() @MaxLength(60) province?: string;
}
class StatusDto { @IsIn(['ACTIVE', 'BLOCKED']) status!: 'ACTIVE' | 'BLOCKED'; @IsOptional() @IsString() @MaxLength(300) reason?: string }

const LIST = { id: true, name: true, phone: true, email: true, code: true, taxId: true, taxIdVerified: true, idCheckStatus: true, status: true, province: true, municipality: true, address: true, bio: true, createdAt: true, updatedAt: true } as const;

@Injectable()
export class KwanzaAccountsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly r2: MediaR2Service) {}

  /** Apaga os dados pessoais e as publicações; os registos financeiros ficam, anónimos. */
  async erase(id: string) {
    const files = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: { documentUrl: true, documentAiUrl: true, photoUrl: true } });
    const hash = await argon2.hash(randomBytes(24).toString('hex'));
    await this.prisma.$transaction([
      this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${id}::uuid`),
      this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_payout_accounts')} WHERE "associateId" = ${id}::uuid`),
      this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_password_resets')} WHERE "associateId" = ${id}::uuid`),
      this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_notifications')} WHERE "associateId" = ${id}::uuid`),
      this.prisma.kwanzaAssociate.update({ where: { id }, data: { ...erasedFields(id), passwordHash: hash, sessionVersion: { increment: 1 } } }),
    ]);
    // Documento de identidade, cópia de leitura e fotografia: apagados também do Cloudflare R2.
    await Promise.all([files?.documentUrl, files?.documentAiUrl, files?.photoUrl].map((u) => this.r2.removeOwn(u)));
  }

  /** O próprio associado: senha certa + escrever ELIMINAR; não com saques por pagar. */
  async selfDelete(a: AssociateRow, password: string, confirm: string) {
    if (confirm.trim().toUpperCase() !== 'ELIMINAR') throw new BadRequestException('Escreva ELIMINAR para confirmar.');
    const r = await this.prisma.kwanzaAssociate.findUnique({ where: { id: a.id }, select: { passwordHash: true } });
    if (!r || !(await argon2.verify(r.passwordHash, password ?? '').catch(() => false))) throw new BadRequestException('A senha está errada.');
    const open = await this.prisma.kwanzaWithdrawal.count({ where: { associateId: a.id, status: 'REQUESTED' } });
    if (open) throw new ConflictException('Tem saques por pagar. Aguarde o pagamento antes de eliminar a conta.');
    await this.erase(a.id);
    await this.audit.record({ actorType: 'SYSTEM', actorId: a.id, action: 'KWANZA_ACCOUNT_SELF_DELETED', entity: 'kwanza_associates', entityId: a.id });
    return { ok: true };
  }

  async list(q: ListQ) {
    const status = q.status && q.status !== 'ALL' ? q.status : undefined;
    const term = q.q?.trim();
    const where: Prisma.KwanzaAssociateWhereInput = {
      ...(status ? { status } : {}),
      ...(term ? { OR: [{ name: { contains: term, mode: 'insensitive' } }, { phone: { contains: phoneNorm(term) || term } }, { email: { contains: term.toLowerCase() } }, { code: { contains: term.toUpperCase() } }, { taxId: { contains: term.toUpperCase() } }] } : {}),
    };
    const [rows, counts] = await Promise.all([
      this.prisma.kwanzaAssociate.findMany({ where, orderBy: { createdAt: 'desc' }, take: 300, select: LIST }),
      this.prisma.kwanzaAssociate.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return { rows, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) };
  }

  async get(id: string) {
    const a = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: LIST });
    if (!a) throw new NotFoundException('Associado não encontrado.');
    const [affs, published, comm, wd] = await Promise.all([
      this.prisma.kwanzaAffiliation.count({ where: { associateId: id } }),
      this.prisma.kwanzaAffiliation.count({ where: { associateId: id, published: true } }),
      this.prisma.kwanzaCommission.aggregate({ where: { associateId: id }, _sum: { amount: true }, _count: { _all: true } }).catch(() => null),
      this.prisma.kwanzaWithdrawal.count({ where: { associateId: id, status: 'REQUESTED' } }),
    ]);
    return { ...a, stats: { affiliations: affs, published, sales: comm?._count._all ?? 0, commissions: Number(comm?._sum.amount ?? 0), openWithdrawals: wd } };
  }

  async edit(id: string, d: EditDto, by: JwtPayload) {
    const before = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: LIST });
    if (!before) throw new NotFoundException('Associado não encontrado.');
    if (before.status === 'DELETED') throw new BadRequestException('Conta eliminada: não se edita.');
    const data: Prisma.KwanzaAssociateUpdateInput = {};
    if (d.name !== undefined) data.name = d.name.trim();
    if (d.phone !== undefined) {
      const phone = phoneNorm(d.phone);
      if (!/^9\d{8}$/.test(phone)) throw new BadRequestException('Telefone inválido (9 dígitos, começa por 9).');
      if (await this.prisma.kwanzaAssociate.count({ where: { phone, id: { not: id } } })) throw new ConflictException('Este telefone já está noutra conta.');
      data.phone = phone;
    }
    if (d.email !== undefined) {
      const email = d.email.trim().toLowerCase() || null;
      if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new BadRequestException('Email inválido.');
      if (email && (await this.prisma.kwanzaAssociate.count({ where: { email, id: { not: id } } }))) throw new ConflictException('Este email já está noutra conta.');
      data.email = email;
    }
    for (const k of ['taxId', 'province', 'municipality', 'address', 'bio'] as const) if (d[k] !== undefined) data[k] = d[k]!.trim() || null;
    if (d.taxIdVerified !== undefined) data.taxIdVerified = d.taxIdVerified;
    const after = await this.prisma.kwanzaAssociate.update({ where: { id }, data, select: LIST });
    await this.audit.record({ actorType: 'PLATFORM', actorId: by.sub ?? null, action: 'KWANZA_ASSOCIATE_EDITED', entity: 'kwanza_associates', entityId: id, before, after });
    return after;
  }

  async setStatus(id: string, status: 'ACTIVE' | 'BLOCKED', reason: string | undefined, by: JwtPayload) {
    const a = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: { status: true } });
    if (!a) throw new NotFoundException('Associado não encontrado.');
    if (a.status === 'DELETED') throw new BadRequestException('Conta eliminada: não se reativa.');
    // Bloquear termina já todas as sessões (a versão das sessões muda).
    await this.prisma.kwanzaAssociate.update({ where: { id }, data: { status, ...(status === 'BLOCKED' ? { sessionVersion: { increment: 1 } } : {}) } });
    await this.audit.record({ actorType: 'PLATFORM', actorId: by.sub ?? null, action: status === 'BLOCKED' ? 'KWANZA_ASSOCIATE_BLOCKED' : 'KWANZA_ASSOCIATE_REACTIVATED', entity: 'kwanza_associates', entityId: id, before: { status: a.status }, after: { status, reason: reason?.trim() || null } });
    return this.get(id);
  }

  /** Super Admin associa uma pessoa: senha temporária (mostrada uma vez), trocada no 1.º acesso. */
  async create(d: CreateDto, by: JwtPayload) {
    const phone = phoneNorm(d.phone);
    const email = d.email?.trim().toLowerCase() || null;
    if (!/^9\d{8}$/.test(phone)) throw new BadRequestException('Telefone inválido (9 dígitos, começa por 9).');
    const dup = await this.prisma.kwanzaAssociate.findFirst({ where: { OR: [{ phone }, ...(email ? [{ email }] : [])] }, select: { phone: true } });
    if (dup) throw new ConflictException(dup.phone === phone ? 'Já existe um associado com este telefone.' : 'Já existe um associado com este email.');
    const temp = tempPassword();
    const hash = await argon2.hash(temp);
    for (let i = 0; i < 8; i++) {
      try {
        const a = await this.prisma.kwanzaAssociate.create({ data: { name: d.name.trim(), phone, email, passwordHash: hash, code: newCode(), status: 'ACTIVE', taxId: d.taxId?.trim() || null, province: d.province?.trim() || null, mustChangePassword: true }, select: LIST });
        await this.audit.record({ actorType: 'PLATFORM', actorId: by.sub ?? null, action: 'KWANZA_ASSOCIATE_CREATED', entity: 'kwanza_associates', entityId: a.id, after: { name: a.name, code: a.code } });
        return { associate: a, tempPassword: temp };
      } catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; }
    }
    throw new ConflictException('Não foi possível gerar o código. Tente de novo.');
  }

  async remove(id: string, by: JwtPayload) {
    const a = await this.prisma.kwanzaAssociate.findUnique({ where: { id }, select: { status: true, name: true, code: true } });
    if (!a) throw new NotFoundException('Associado não encontrado.');
    if (a.status === 'DELETED') return { ok: true };
    await this.erase(id);
    await this.audit.record({ actorType: 'PLATFORM', actorId: by.sub ?? null, action: 'KWANZA_ASSOCIATE_DELETED', entity: 'kwanza_associates', entityId: id, before: { name: a.name, code: a.code, status: a.status } });
    return { ok: true };
  }
}

/** Associado: eliminar a própria conta. */
@ApiTags('kwanza')
@Public()
@Controller('kwanza')
export class KwanzaSelfAccountController {
  constructor(private readonly k: KwanzaService, private readonly acc: KwanzaAccountsService) {}
  @Post('me/delete') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Elimina a conta do associado (senha + ELIMINAR)' })
  async remove(@Body() d: SelfDeleteDto, @Headers('authorization') a?: string) { return this.acc.selfDelete(await this.k.verify(a), d.password, d.confirm); }
}

/** Super Admin → Associados LPS Kwanza: ver, editar, bloquear, reativar, eliminar e criar. */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/kwanza/associates')
export class KwanzaAssociatesAdminController {
  constructor(private readonly acc: KwanzaAccountsService) {}
  @Get() @ApiOperation({ summary: 'Associados (procura por nome, telefone, email, código ou NIF)' })
  list(@Query() q: ListQ) { return this.acc.list(q); }
  @Get(':id') @ApiOperation({ summary: 'Associado (dados e números)' })
  get(@Param('id', ParseUUIDPipe) id: string) { return this.acc.get(id); }
  @Patch(':id') @ApiOperation({ summary: 'Editar dados do associado' })
  edit(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditDto, @CurrentUser() u: JwtPayload) { return this.acc.edit(id, d, u); }
  @Post(':id/status') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Bloquear (termina as sessões) ou reativar' })
  status(@Param('id', ParseUUIDPipe) id: string, @Body() d: StatusDto, @CurrentUser() u: JwtPayload) { return this.acc.setStatus(id, d.status, d.reason, u); }
  @Delete(':id') @ApiOperation({ summary: 'Eliminar a conta (dados pessoais apagados; registos financeiros ficam anónimos)' })
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: JwtPayload) { return this.acc.remove(id, u); }
  @Post() @ApiOperation({ summary: 'Associar uma pessoa ao LPS Kwanza (senha temporária, muda no 1.º acesso)' })
  create(@Body() d: CreateDto, @CurrentUser() u: JwtPayload) { return this.acc.create(d, u); }
}

class PlatformMsgDto { @IsString() @MinLength(1) @MaxLength(2000) body!: string; }

/** Super Admin → Mensagens LPS Kwanza: a conversa de cada associado com a plataforma. */
@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/kwanza/chats')
export class KwanzaPlatformChatsController {
  constructor(private readonly k: KwanzaService) {}
  @Get() @ApiOperation({ summary: 'Conversas dos associados com o LPS Kwanza' })
  list() { return this.k.platformChats(); }
  @Get(':associateId') @ApiOperation({ summary: 'Conversa com um associado (marca como lida)' })
  thread(@Param('associateId', ParseUUIDPipe) id: string) { return this.k.platformThread(id); }
  @Post(':associateId') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Responder a um associado' })
  send(@Param('associateId', ParseUUIDPipe) id: string, @Body() d: PlatformMsgDto) { return this.k.platformSend(id, d.body); }
}
