import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface StoreRow {
  id: string;
  code: string;
  name: string;
  address: string | null;
  is_default: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** Funcionário sem segredos (sem password_hash / pin_hash / two_fa_secret). */
export interface StaffRow {
  id: string;
  email: string;
  name: string;
  role: string;
  store_id: string | null;
  /** Todas as lojas onde pode trabalhar (null = só `store_id`). */
  store_ids?: string[] | null;
  two_fa_enabled: boolean;
  is_active: boolean;
  must_reset_pw: boolean;
  has_pin: boolean;
  photo_url: string | null;
  phone: string | null;
  last_login_at: Date | null;
  locked_until: Date | null;
  created_at: Date;
}

/** Colunas seguras de um funcionário (nunca devolve segredos). */
const SAFE_USER_COLS = Prisma.sql`id, email, name, role, store_id, two_fa_enabled,
  is_active, must_reset_pw, (pin_hash IS NOT NULL) AS has_pin, photo_url, (to_jsonb(users) ->> 'phone') AS phone, (to_jsonb(users) -> 'store_ids') AS store_ids, last_login_at, locked_until, created_at`;

/**
 * Acesso aos dados de equipa (users) e lojas (stores) do tenant.
 * Tudo isolado no schema do tenant via runInTenant. As leituras de funcionários
 * NUNCA expõem segredos (password/PIN/2FA).
 */
@Injectable()
export class StaffRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Lojas ──────────────────────────────────────────────────
  listStores(schema: string): Promise<StoreRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StoreRow[]>(
        Prisma.sql`SELECT * FROM stores ORDER BY is_default DESC, name`,
      ),
    );
  }

  async getStore(schema: string, id: string): Promise<StoreRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StoreRow[]>(Prisma.sql`SELECT * FROM stores WHERE id = ${id}::uuid LIMIT 1`),
    );
    if (!rows[0]) throw new NotFoundException(`Loja não encontrada: ${id}`);
    return rows[0];
  }

  createStore(
    schema: string,
    input: { code: string; name: string; address?: string | null; isDefault?: boolean },
  ): Promise<StoreRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      if (input.isDefault) {
        await tx.$executeRaw(Prisma.sql`UPDATE stores SET is_default = FALSE WHERE is_default = TRUE`);
      }
      const rows = await tx.$queryRaw<StoreRow[]>(
        Prisma.sql`INSERT INTO stores (code, name, address, is_default)
                   VALUES (${input.code}, ${input.name}, ${input.address ?? null},
                           ${input.isDefault ?? false})
                   RETURNING *`,
      );
      return rows[0];
    });
  }

  async updateStore(
    schema: string,
    id: string,
    input: { name?: string; address?: string | null; isActive?: boolean; isDefault?: boolean },
  ): Promise<StoreRow> {
    const sets: Prisma.Sql[] = [];
    if (input.name !== undefined) sets.push(Prisma.sql`name = ${input.name}`);
    if (input.address !== undefined) sets.push(Prisma.sql`address = ${input.address}`);
    if (input.isActive !== undefined) sets.push(Prisma.sql`is_active = ${input.isActive}`);
    if (input.isDefault !== undefined) sets.push(Prisma.sql`is_default = ${input.isDefault}`);
    if (sets.length === 0) return this.getStore(schema, id);
    sets.push(Prisma.sql`updated_at = now()`);

    return this.prisma.runInTenant(schema, async (tx) => {
      if (input.isDefault) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE stores SET is_default = FALSE WHERE is_default = TRUE AND id <> ${id}::uuid`,
        );
      }
      const rows = await tx.$queryRaw<StoreRow[]>(
        Prisma.sql`UPDATE stores SET ${Prisma.join(sets, ', ')} WHERE id = ${id}::uuid RETURNING *`,
      );
      if (!rows[0]) throw new NotFoundException(`Loja não encontrada: ${id}`);
      return rows[0];
    });
  }

  /**
   * Elimina uma loja. A loja PRINCIPAL nunca pode ser eliminada. Se a loja
   * tiver histórico (vendas, stock, movimentos ou funcionários atribuídos),
   * não é apagada — fica apenas DESATIVADA (preserva o histórico fiscal).
   */
  async removeStore(schema: string, id: string): Promise<{ deleted: boolean; deactivated: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const store = await tx.$queryRaw<StoreRow[]>(
        Prisma.sql`SELECT * FROM stores WHERE id = ${id}::uuid LIMIT 1`,
      );
      if (!store[0]) throw new NotFoundException(`Loja não encontrada: ${id}`);
      if (store[0].is_default) {
        throw new BadRequestException('A loja principal não pode ser eliminada nem desativada em massa.');
      }
      // Histórico? (qualquer referência impede o DELETE)
      const refs = await tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT (
            (SELECT COUNT(*) FROM invoices WHERE store_id = ${id}::uuid) +
            (SELECT COUNT(*) FROM stock_movements WHERE warehouse_id = ${id}::uuid) +
            (SELECT COUNT(*) FROM users WHERE store_id = ${id}::uuid)
          )::int AS n`,
      );
      if ((refs[0]?.n ?? 0) > 0) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE stores SET is_active = FALSE, updated_at = now() WHERE id = ${id}::uuid`,
        );
        return { deleted: false, deactivated: true };
      }
      await tx.$executeRaw(Prisma.sql`DELETE FROM stock_items WHERE warehouse_id = ${id}::uuid`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM stores WHERE id = ${id}::uuid`);
      return { deleted: true, deactivated: false };
    });
  }

  // ── Funcionários (users) ───────────────────────────────────
  /** Funcionários ativos de uma loja. */
  async activeStaffIn(schema: string, storeId: string): Promise<number> {
    const r = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM users WHERE store_id = ${storeId}::uuid AND is_active = TRUE`));
    return r[0]?.n ?? 0;
  }

  /** Tem o turno de caixa aberto? */
  async hasOpenShift(schema: string, userId: string): Promise<boolean> {
    const r = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM cash_sessions WHERE status = 'OPEN' AND opened_by = ${userId}::uuid LIMIT 1`));
    return !!r[0];
  }

  /** Mudanças de loja de um funcionário, da mais recente para a mais antiga. */
  storeHistory(schema: string, userId: string): Promise<{ at: Date; by: string | null; details: Record<string, unknown> | null }[]> {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw(Prisma.sql`
      SELECT timestamp AS at, actor_name AS by, details FROM tenant_audit_log
       WHERE action = 'STAFF_STORE_CHANGED' AND entity_id = ${userId} ORDER BY seq DESC LIMIT 20`));
  }

  listStaff(schema: string): Promise<StaffRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StaffRow[]>(Prisma.sql`SELECT ${SAFE_USER_COLS} FROM users ORDER BY name`),
    );
  }

  async getStaff(schema: string, id: string): Promise<StaffRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StaffRow[]>(
        Prisma.sql`SELECT ${SAFE_USER_COLS} FROM users WHERE id = ${id}::uuid LIMIT 1`,
      ),
    );
    if (!rows[0]) throw new NotFoundException(`Funcionário não encontrado: ${id}`);
    return rows[0];
  }

  /** Apaga uma conta ACABADA de criar (sem histórico) — devolve false se algo a referencia. */
  async deleteFreshUser(schema: string, id: string): Promise<boolean> {
    try {
      await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${id}::uuid`));
      return true;
    } catch {
      return false;
    }
  }

  async existsByEmail(schema: string, email: string): Promise<boolean> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`),
    );
    return rows.length > 0;
  }

  async createUser(
    schema: string,
    input: {
      id?: string;
      email: string;
      name: string;
      role: string;
      passwordHash: string;
      storeId?: string | null;
      pinHash?: string | null;
      mustResetPw: boolean;
      phone?: string | null;
    },
  ): Promise<StaffRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StaffRow[]>(
        input.phone ? Prisma.sql`INSERT INTO users (id, email, password_hash, name, role, store_id, pin_hash, must_reset_pw, phone)
                   VALUES (COALESCE(${input.id ?? null}::uuid, gen_random_uuid()), ${input.email}, ${input.passwordHash}, ${input.name}, ${input.role},
                           ${input.storeId ?? null}::uuid, ${input.pinHash ?? null}, ${input.mustResetPw}, ${input.phone ?? null})
                   RETURNING ${SAFE_USER_COLS}`
          : Prisma.sql`INSERT INTO users (id, email, password_hash, name, role, store_id, pin_hash, must_reset_pw)
                   VALUES (COALESCE(${input.id ?? null}::uuid, gen_random_uuid()), ${input.email}, ${input.passwordHash}, ${input.name}, ${input.role},
                           ${input.storeId ?? null}::uuid, ${input.pinHash ?? null}, ${input.mustResetPw})
                   RETURNING ${SAFE_USER_COLS}`,
      ),
    );
    return rows[0];
  }

  async updateStaff(
    schema: string,
    id: string,
    input: { name?: string; role?: string; storeId?: string | null; storeIds?: string[] | null; isActive?: boolean; photoUrl?: string | null; phone?: string | null },
    /** Corre na mesma transação: ou fica tudo gravado, ou nada (ex.: o registo da transferência). */
    also?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<StaffRow> {
    const sets: Prisma.Sql[] = [];
    if (input.name !== undefined) sets.push(Prisma.sql`name = ${input.name}`);
    if (input.role !== undefined) sets.push(Prisma.sql`role = ${input.role}`);
    if (input.storeId !== undefined) sets.push(Prisma.sql`store_id = ${input.storeId}::uuid`);
    if (input.storeIds !== undefined) sets.push(input.storeIds ? Prisma.sql`store_ids = ${input.storeIds}::uuid[]` : Prisma.sql`store_ids = NULL`);
    if (input.isActive !== undefined) sets.push(Prisma.sql`is_active = ${input.isActive}`);
    if (input.photoUrl !== undefined) sets.push(Prisma.sql`photo_url = ${input.photoUrl}`);
    if (input.phone !== undefined) sets.push(Prisma.sql`phone = ${input.phone}`);
    if (sets.length === 0) return this.getStaff(schema, id);
    sets.push(Prisma.sql`updated_at = now()`);

    const rows = await this.prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRaw<StaffRow[]>(
        Prisma.sql`UPDATE users SET ${Prisma.join(sets, ', ')}
                   WHERE id = ${id}::uuid RETURNING ${SAFE_USER_COLS}`,
      );
      // A ficha (folha salarial) acompanha a loja da conta.
      if (input.storeId !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE employees SET store_id = ${input.storeId}::uuid, updated_at = now() WHERE user_id = ${id}::uuid`);
      }
      if (r[0]) await also?.(tx);
      return r;
    });
    if (!rows[0]) throw new NotFoundException(`Funcionário não encontrado: ${id}`);
    return rows[0];
  }

  async setPasswordHash(
    schema: string,
    id: string,
    passwordHash: string,
    mustReset: boolean,
  ): Promise<void> {
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(
        Prisma.sql`UPDATE users SET password_hash = ${passwordHash}, must_reset_pw = ${mustReset},
                   failed_logins = 0, locked_until = NULL, updated_at = now()
                   WHERE id = ${id}::uuid`,
      ),
    );
  }

  async setPinHash(schema: string, id: string, pinHash: string): Promise<void> {
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(
        Prisma.sql`UPDATE users SET pin_hash = ${pinHash}, updated_at = now() WHERE id = ${id}::uuid`,
      ),
    );
  }

  /** Desbloqueio imediato pelo gestor (limpa bloqueio temporário e contador). */
  async clearLockout(schema: string, id: string): Promise<void> {
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(
        Prisma.sql`UPDATE users SET failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = ${id}::uuid`,
      ),
    );
  }
}
