import { ForbiddenException } from '@nestjs/common';
import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PasswordService } from '../auth/password.service';
import { AuditService } from '../audit/audit.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { ROLE_LEVEL, Role } from '../rbac/roles.enum';
import { CreateStaffDto, ResetPasswordDto, SetPinDto, UpdateStaffDto } from './dto/staff.dto';
import { CreateStoreDto, UpdateStoreDto } from './dto/store.dto';
import { assertAssignableRole, resolveStaffStores, STORE_ROLES } from './staff.roles';
import { StaffRepository, type StaffRow, type StoreRow } from './staff.repository';
import { PlanLimitsService } from '../plans/plan-limits.service';
import { OfflineCredentialsService } from '../auth/offline-credentials.service';
import { EmailRegistryService } from '../common/identity/email-registry.service';

/** Actor que executa a operação (do JWT). */
export interface StaffActor {
  sub: string;
  role: string;
}

export interface CreatedStaff {
  user: StaffRow;
  /** Só presente quando foi gerada automaticamente (mostrar uma vez ao admin). */
  temporaryPassword?: string;
}

/**
 * Gestão de equipa (funcionários/utilizadores) e lojas de uma empresa.
 * Reservado a COMPANY_ADMIN (criar/editar) — leitura também por gestores.
 * Aplica RBAC: ninguém atribui um papel com mais poder do que o seu.
 */
@Injectable()
export class StaffService {
  constructor(
    private readonly repo: StaffRepository,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly planLimits: PlanLimitsService,
    private readonly offlineCreds: OfflineCredentialsService,
    private readonly emails: EmailRegistryService,
    private readonly tenantAudit: TenantAuditService,
  ) {}

  private generateTempPassword(): string {
    return randomBytes(9).toString('base64url'); // ~12 caracteres
  }

  // ── Lojas ──────────────────────────────────────────────────
  listStores(schema: string): Promise<StoreRow[]> {
    return this.repo.listStores(schema);
  }

  async createStore(schema: string, actor: StaffActor, dto: CreateStoreDto): Promise<StoreRow> {
    await this.planLimits.assertCanCreate(schema, 'stores');
    const store = await this.repo.createStore(schema, {
      code: dto.code,
      name: dto.name,
      address: dto.address ?? null,
      isDefault: dto.isDefault,
    });
    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: 'STORE_CREATED',
      entity: 'Store',
      entityId: store.id,
      after: { code: store.code, name: store.name },
    });
    return store;
  }

  async updateStore(schema: string, id: string, dto: UpdateStoreDto): Promise<StoreRow> {
    const store = await this.repo.getStore(schema, id); // garante existência (404)
    if (dto.isActive === false && store.is_active) {
      if (store.is_default) throw new BadRequestException('A loja principal não pode ser desativada.');
      await this.assertNoTeam(schema, store);
    }
    return this.repo.updateStore(schema, id, dto);
  }

  /** Elimina (sem histórico) ou desativa (com histórico) uma loja. */
  async removeStore(
    schema: string,
    actor: StaffActor,
    id: string,
  ): Promise<{ deleted: boolean; deactivated: boolean }> {
    await this.assertNoTeam(schema, await this.repo.getStore(schema, id));
    const result = await this.repo.removeStore(schema, id);
    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: result.deleted ? 'STORE_DELETED' : 'STORE_DEACTIVATED',
      entity: 'Store',
      entityId: id,
    });
    return result;
  }

  /** Uma loja com equipa não se fecha: os funcionários ficavam numa loja que já não existe. */
  private async assertNoTeam(schema: string, store: StoreRow): Promise<void> {
    const n = await this.repo.activeStaffIn(schema, store.id);
    if (n > 0) throw new BadRequestException(`${store.name} ainda tem ${n} funcionário(s) ativo(s). Mude-os primeiro para outra loja.`);
  }

  // ── Funcionários ───────────────────────────────────────────
  listStaff(schema: string): Promise<StaffRow[]> {
    return this.repo.listStaff(schema);
  }

  /**
   * Desfaz uma conta criada há instantes cuja ficha de funcionário falhou: apaga-a
   * (liberta o e-mail para nova tentativa); se não der para apagar, desativa-a.
   */
  async discardFailedCreate(schema: string, actor: StaffActor, id: string): Promise<void> {
    if (await this.repo.deleteFreshUser(schema, id)) return;
    await this.repo.updateStaff(schema, id, { isActive: false }).catch(() => undefined);
    void actor;
  }

  async createStaff(schema: string, actor: StaffActor, dto: CreateStaffDto): Promise<CreatedStaff> {
    await this.planLimits.assertCanCreate(schema, 'users');
    const role = assertAssignableRole(actor.role as Role, dto.role);
    // `id` = conta que um posto criou e está a subir: já existe lá, não se recusa cá.
    const { storeId, storeIds } = dto.id ? { storeId: dto.storeId ?? null, storeIds: null }
      : resolveStaffStores(role, { storeId: dto.storeId ?? undefined, storeIds: dto.storeIds }, { store_id: null }, await this.activeStores(schema));
    const email = dto.email.toLowerCase();
    if (await this.repo.existsByEmail(schema, email)) {
      throw new ConflictException('Já existe um funcionário com este e-mail.');
    }
    await this.emails.assertAvailable(email, 'Este e-mail já está registado no sistema (outra empresa ou funcionário). Use um e-mail único.');

    const generated = dto.password ? undefined : this.generateTempPassword();
    const plain = dto.password ?? generated!;
    const passwordHash = await this.passwords.hash(plain);
    const pinHash = dto.pin ? await this.passwords.hash(dto.pin) : null;

    let user = await this.repo.createUser(schema, {
      id: dto.id,
      email,
      name: dto.name,
      role,
      passwordHash,
      storeId,
      pinHash,
      mustResetPw: !dto.password || dto.mustResetPw === true, // senha gerada (ou temporária replicada) → trocar no 1.º login
      phone: cleanPhone(dto.phone),
    });

    if (storeIds) user = await this.repo.updateStaff(schema, user.id, { storeIds });

    // Um funcionário criado hoje tem de conseguir entrar num posto que está sem
    // rede desde ontem — por isso o verificador offline nasce COM ele, sem
    // esperar por um primeiro login online.
    await this.offlineCreds.remember(schema, user.id, 'PASSWORD', plain);
    if (dto.pin) await this.offlineCreds.remember(schema, user.id, 'PIN', dto.pin);

    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: 'STAFF_CREATED',
      entity: 'User',
      entityId: user.id,
      after: { email, role, storeId: user.store_id, storeIds },
    });

    return { user, temporaryPassword: generated };
  }

  /** O gerente de uma loja só vê o de quem lá trabalha; a direção vê todos. */
  async storeHistory(schema: string, viewer: { role: string; storeId?: string }, id: string) {
    const target = await this.repo.getStaff(schema, id);
    if (ROLE_LEVEL[viewer.role as Role] >= ROLE_LEVEL[Role.STORE_MANAGER]
      && !(viewer.storeId && (target.store_id === viewer.storeId || target.store_ids?.includes(viewer.storeId)))) {
      throw new ForbiddenException('Só pode ver as mudanças de loja da equipa da sua loja.');
    }
    return this.repo.storeHistory(schema, id);
  }

  async updateStaff(
    schema: string,
    actor: StaffActor,
    id: string,
    dto: UpdateStaffDto,
  ): Promise<StaffRow> {
    const target = await this.repo.getStaff(schema, id); // 404 se não existir
    const role = dto.role ? assertAssignableRole(actor.role as Role, dto.role) : undefined;
    // O telemóvel serve para recuperar a conta: só se muda o de contas com MENOS poder (pares e superiores, não).
    if (dto.phone !== undefined && id !== actor.sub && (ROLE_LEVEL[target.role as Role] ?? 99) <= (ROLE_LEVEL[actor.role as Role] ?? 99)) {
      throw new ForbiddenException('Só pode alterar o telemóvel de contas com menos permissões do que a sua (cada um muda o seu no Perfil).');
    }
    // Loja: confere-se quando se mexe nela ou no papel (as contas antigas sem loja continuam a poder ser editadas).
    let storeId: string | null | undefined;
    let storeIds: string[] | null | undefined;
    let moved: Record<string, unknown> | null = null;
    if (dto.storeId !== undefined || dto.storeIds !== undefined || (role && role !== target.role)) {
      const active = await this.activeStores(schema);
      const next = resolveStaffStores(role ?? target.role, dto, target, active);
      storeId = next.storeId;
      const key = (ids: string[] | null | undefined) => [...(ids ?? [])].sort().join();
      if (key(next.storeIds) !== key(target.store_ids)) storeIds = next.storeIds;
      if (storeId !== target.store_id || storeIds !== undefined) {
        const all = await this.repo.listStores(schema);
        const nameOf = (sid: string | null | undefined) => (sid ? all.find((s) => s.id === sid)?.name ?? '—' : STORE_ROLES.includes(target.role as Role) ? 'Sem loja' : 'Todas as lojas');
        moved = {
          staff: target.name, from: nameOf(target.store_id), to: nameOf(storeId),
          ...(next.storeIds ? { stores: next.storeIds.map(nameOf) } : {}),
          ...(dto.reason?.trim() ? { reason: dto.reason.trim() } : {}),
        };
      }
      if (storeId !== target.store_id) {
        if (await this.repo.hasOpenShift(schema, id)) {
          throw new BadRequestException(`${target.name} tem o turno de caixa aberto. Feche-o antes de mudar de loja: o turno pertence à loja onde abriu.`);
        }
        await this.audit.record({
          actorType: 'TENANT', actorId: actor.sub, tenantSchema: schema, action: 'STAFF_STORE_CHANGED', entity: 'User', entityId: id,
          before: { storeId: target.store_id }, after: { storeId },
        });
      }
    }
    return this.repo.updateStaff(schema, id, {
      name: dto.name,
      role,
      storeId,
      storeIds,
      isActive: dto.isActive,
      photoUrl: dto.photoUrl,
      phone: dto.phone === undefined ? undefined : cleanPhone(dto.phone),
    },
    // Na auditoria da empresa (a que o gestor vê), com nomes: de onde, para onde, por quem e porquê.
    // Na mesma transação: não há transferência sem registo.
    moved ? (tx) => this.tenantAudit.recordInTx(tx, { actorId: actor.sub, action: 'STAFF_STORE_CHANGED', entity: 'user', entityId: id, details: moved }) : undefined);
  }

  private async activeStores(schema: string): Promise<StoreRow[]> {
    return (await this.repo.listStores(schema)).filter((s) => s.is_active);
  }

  async resetPassword(
    schema: string,
    actor: StaffActor,
    id: string,
    dto: ResetPasswordDto,
  ): Promise<{ temporaryPassword?: string }> {
    await this.repo.getStaff(schema, id);
    const generated = dto.password ? undefined : this.generateTempPassword();
    const plain = dto.password ?? generated!;
    const hash = await this.passwords.hash(plain);
    await this.repo.setPasswordHash(schema, id, hash, !dto.password || dto.mustResetPw === true);
    await this.offlineCreds.remember(schema, id, 'PASSWORD', plain);
    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: 'STAFF_PASSWORD_RESET',
      entity: 'User',
      entityId: id,
    });
    return { temporaryPassword: generated };
  }

  async setPin(schema: string, id: string, dto: SetPinDto): Promise<{ ok: true }> {
    await this.repo.getStaff(schema, id);
    const hash = await this.passwords.hash(dto.pin);
    await this.repo.setPinHash(schema, id, hash);
    await this.offlineCreds.remember(schema, id, 'PIN', dto.pin);
    return { ok: true };
  }

  /** Desbloqueia o acesso de um funcionário bloqueado por tentativas falhadas. */
  async unlock(schema: string, actor: StaffActor, id: string): Promise<StaffRow> {
    const alvo = await this.repo.getStaff(schema, id); // 404 se não existir
    // Só se desbloqueia quem tem papel INFERIOR (o admin desbloqueia todos). Antes um
    // gerente desbloqueava o administrador a cada 3 PINs errados — o bloqueio por
    // tentativas deixava de proteger a conta mais poderosa da empresa.
    if (actor.role !== Role.COMPANY_ADMIN
        && (ROLE_LEVEL[alvo.role as Role] ?? 0) <= (ROLE_LEVEL[actor.role as Role] ?? 99)) {
      throw new ForbiddenException('Só pode desbloquear funcionários de papel inferior ao seu.');
    }
    await this.repo.clearLockout(schema, id);
    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: 'STAFF_UNLOCKED',
      entity: 'User',
      entityId: id,
    });
    return this.repo.getStaff(schema, id);
  }

  async deactivate(schema: string, actor: StaffActor, id: string): Promise<StaffRow> {
    if (actor.sub === id) {
      throw new BadRequestException('Não pode desactivar a sua própria conta.');
    }
    const user = await this.repo.updateStaff(schema, id, { isActive: false });
    await this.audit.record({
      actorType: 'TENANT',
      actorId: actor.sub,
      tenantSchema: schema,
      action: 'STAFF_DEACTIVATED',
      entity: 'User',
      entityId: id,
    });
    return user;
  }
}

/** Telemóvel: só dígitos e «+» (vazio → null; inválido → erro 400, nunca apaga o existente). */
function cleanPhone(v: string | undefined | null): string | null {
  const t = (v ?? '').replace(/[^\d+]/g, '').slice(0, 20);
  if (!t) return null;
  if (t.replace(/\D/g, '').length < 9) throw new BadRequestException('Telemóvel inválido (ex.: 923 000 000).');
  return t;
}
