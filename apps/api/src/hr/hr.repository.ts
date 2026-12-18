import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeIban } from '../common/validation/angola';
import type { CreateEmployeeDto, UpdateEmployeeDto } from './dto/employee.dto';

export interface EmployeeRow {
  id: string;
  employee_number: string;
  full_name: string;
  tax_id: string | null;
  inss_number: string | null;
  position: string | null;
  department: string | null;
  store_id: string | null;
  hire_date: Date;
  termination_date: Date | null;
  base_salary: string;
  taxable_allowances: string;
  exempt_allowances: string;
  iban: string | null;
  photo_url: string | null;
  status: string;
  bonus: string;
  absence_discount_pct: string;
  user_id?: string | null;
}


type Tx = Prisma.TransactionClient;

/** Nº de funcionário automático e atómico (F-001, F-002, …) via document_counters. */
async function nextEmployeeNumber(tx: Tx): Promise<string> {
  const seq = await tx.$queryRaw<{ last_sequence: number }[]>(
    Prisma.sql`INSERT INTO document_counters (kind, year, last_sequence)
         VALUES ('EMP', 0, LEAST((SELECT COALESCE(MAX(NULLIF(regexp_replace(employee_number, '[^0-9]', '', 'g'), '')::bigint), 0) FROM employees), 99999998) + 1)
         ON CONFLICT (kind, year) DO UPDATE
         SET last_sequence = GREATEST(document_counters.last_sequence, LEAST((SELECT COALESCE(MAX(NULLIF(regexp_replace(employee_number, '[^0-9]', '', 'g'), '')::bigint), 0) FROM employees), 99999998)) + 1
         RETURNING last_sequence`,
  );
  return `F-${String(seq[0]?.last_sequence ?? 1).padStart(3, '0')}`;
}

/** Cargo mostrado na ficha criada para uma conta que ainda não tinha ficha. */
const ROLE_POSITION: Record<string, string> = {
  COMPANY_ADMIN: 'Administrador', REGIONAL_MANAGER: 'Gerente regional', STORE_MANAGER: 'Gerente de loja',
  SHIFT_SUPERVISOR: 'Supervisor de turno', CASHIER: 'Operador de caixa', ATTENDANT: 'Atendente',
};

@Injectable()
export class HrRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(schema: string, input: Omit<CreateEmployeeDto, 'email' | 'password'> & { userId?: string }): Promise<EmployeeRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      // Nº de funcionário ATRIBUÍDO automaticamente quando não é indicado:
      // procura o maior número existente e gera o seguinte (F-001, F-002, …).
      let employeeNumber = input.employeeNumber?.trim();
      if (!employeeNumber) {
        // Nº automático ATÓMICO via document_counters (upsert com row-lock) — o
        // antigo MAX()+1 podia dar o mesmo número a duas criações simultâneas.
        // • Semeia a partir do maior número já existente (tenants antigos) e o
        //   GREATEST garante que nunca recua se alguém inserir um nº manual maior.
        // • '[^0-9]' (não '\D': perdia a barra e chegava ao PG como 'D' → 22P02).
        // • LEAST(…, 99999998) protege o INT do contador de números absurdos
        //   (ex.: um telefone usado como nº manual).
        employeeNumber = await nextEmployeeNumber(tx);
      }
      const rows = await tx.$queryRaw<EmployeeRow[]>(
        Prisma.sql`INSERT INTO employees
            (employee_number, full_name, tax_id, inss_number, position, department,
             store_id, hire_date, base_salary, taxable_allowances, exempt_allowances, iban, photo_url, user_id)
          VALUES (${employeeNumber}, ${input.fullName}, ${input.taxId ?? null},
                  ${input.inssNumber ?? null}, ${input.position ?? null}, ${input.department ?? null},
                  ${input.storeId ?? null}::uuid,
                  COALESCE(${input.hireDate ?? null}::date, CURRENT_DATE),
                  ${input.baseSalary}, ${input.taxableAllowances ?? 0},
                  ${input.exemptAllowances ?? 0}, ${input.iban ? normalizeIban(input.iban) : null},
                  ${input.photoUrl ?? null}, ${input.userId ?? null}::uuid)
          RETURNING *`,
      );
      return rows[0];
    });
  }

  /**
   * Toda a conta da empresa é um funcionário: contas criadas por outros caminhos (Equipa,
   * Caixa, registo da empresa) não tinham ficha e ficavam invisíveis na lista. Liga as fichas
   * antigas sem conta pelo nome (só quando o nome é único) e cria a ficha que falta.
   */
  async syncAccounts(schema: string): Promise<number> {
    return this.prisma.runInTenant(schema, async (tx) => {
      // Uma sincronização de cada vez por empresa (dois pedidos em simultâneo não duplicam fichas).
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':employees-sync'))`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE employees e SET user_id = u.id, updated_at = now()
        FROM users u
        WHERE e.user_id IS NULL AND u.is_active AND u.role <> 'SUPER_ADMIN'
          AND lower(btrim(u.name)) = lower(btrim(e.full_name))
          AND NOT EXISTS (SELECT 1 FROM employees x WHERE x.user_id = u.id)
          AND (SELECT COUNT(*) FROM employees y WHERE y.user_id IS NULL AND lower(btrim(y.full_name)) = lower(btrim(e.full_name))) = 1
          AND (SELECT COUNT(*) FROM users v WHERE v.is_active AND lower(btrim(v.name)) = lower(btrim(u.name))) = 1`);
      const missing = await tx.$queryRaw<{ id: string; name: string; role: string; store_id: string | null; photo_url: string | null }[]>(Prisma.sql`
        SELECT u.id::text AS id, u.name, u.role, u.store_id::text AS store_id, u.photo_url FROM users u
        WHERE u.is_active AND u.role <> 'SUPER_ADMIN' AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id)
        ORDER BY u.created_at LIMIT 500`);
      for (const u of missing) {
        const number = await nextEmployeeNumber(tx);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO employees (employee_number, full_name, position, store_id, base_salary, photo_url, user_id)
          VALUES (${number}, ${u.name}, ${ROLE_POSITION[u.role] ?? null}, ${u.store_id}::uuid, 0, ${u.photo_url}, ${u.id}::uuid)`);
      }
      return missing.length;
    });
  }

  list(schema: string, includeInactive = false): Promise<EmployeeRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<EmployeeRow[]>(
        includeInactive
          ? Prisma.sql`SELECT e.*, u.email AS user_email, u.role AS user_role, (u.pin_hash IS NOT NULL) AS user_has_pin
                       FROM employees e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.full_name`
          : Prisma.sql`SELECT e.*, u.email AS user_email, u.role AS user_role, (u.pin_hash IS NOT NULL) AS user_has_pin
                       FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.status = 'ACTIVE' ORDER BY e.full_name`,
      ),
    );
  }

  async get(schema: string, id: string): Promise<EmployeeRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<EmployeeRow[]>(
        Prisma.sql`SELECT * FROM employees WHERE id = ${id}::uuid LIMIT 1`,
      ),
    );
    if (!rows[0]) throw new NotFoundException(`Trabalhador não encontrado: ${id}`);
    return rows[0];
  }

  async update(schema: string, id: string, input: UpdateEmployeeDto): Promise<EmployeeRow> {
    const sets: Prisma.Sql[] = [];
    if (input.employeeNumber !== undefined) sets.push(Prisma.sql`employee_number = ${input.employeeNumber}`);
    if (input.fullName !== undefined) sets.push(Prisma.sql`full_name = ${input.fullName}`);
    if (input.taxId !== undefined) sets.push(Prisma.sql`tax_id = ${input.taxId}`);
    if (input.inssNumber !== undefined) sets.push(Prisma.sql`inss_number = ${input.inssNumber}`);
    if (input.position !== undefined) sets.push(Prisma.sql`position = ${input.position}`);
    if (input.department !== undefined) sets.push(Prisma.sql`department = ${input.department}`);
    if (input.storeId !== undefined) sets.push(Prisma.sql`store_id = ${input.storeId}::uuid`);
    if (input.baseSalary !== undefined) sets.push(Prisma.sql`base_salary = ${input.baseSalary}`);
    if (input.taxableAllowances !== undefined)
      sets.push(Prisma.sql`taxable_allowances = ${input.taxableAllowances}`);
    if (input.exemptAllowances !== undefined)
      sets.push(Prisma.sql`exempt_allowances = ${input.exemptAllowances}`);
    if (input.iban !== undefined) sets.push(Prisma.sql`iban = ${input.iban ? normalizeIban(input.iban) : input.iban}`);
    if (input.photoUrl !== undefined) sets.push(Prisma.sql`photo_url = ${input.photoUrl}`);
    if (input.bonus !== undefined) sets.push(Prisma.sql`bonus = ${input.bonus}`);
    if (input.absenceDays !== undefined) {
      // Lei Geral do Trabalho: cada dia de falta injustificada desconta o
      // salário diário (base ÷ 30) → percentagem = dias/30 (máx. 100%).
      const pct = Math.min(100, Math.round((input.absenceDays / 30) * 100 * 100) / 100);
      sets.push(Prisma.sql`absence_discount_pct = ${pct}`);
    }

    if (sets.length === 0) return this.get(schema, id);
    sets.push(Prisma.sql`updated_at = now()`);

    // Foto nova na ficha → também no login LIGADO (caixa, menu da conta, bloqueio), na mesma
    // transação. Só foto nova: nunca apaga a do login.
    const rows = await this.prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRaw<(EmployeeRow & { user_id?: string | null })[]>(
        Prisma.sql`UPDATE employees SET ${Prisma.join(sets, ', ')}
                   WHERE id = ${id}::uuid RETURNING *`,
      );
      if (input.photoUrl && r[0]?.user_id) {
        await tx.$executeRaw(Prisma.sql`UPDATE users SET photo_url = ${input.photoUrl}, updated_at = now() WHERE id = ${r[0].user_id}::uuid`);
      }
      return r;
    });
    if (!rows[0]) throw new NotFoundException(`Trabalhador não encontrado: ${id}`);
    return rows[0];
  }

  async terminate(schema: string, id: string, date?: string): Promise<EmployeeRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<EmployeeRow[]>(
        Prisma.sql`UPDATE employees
                   SET status = 'TERMINATED',
                       termination_date = COALESCE(${date ?? null}::date, CURRENT_DATE),
                       updated_at = now()
                   WHERE id = ${id}::uuid RETURNING *`,
      ),
    );
    if (!rows[0]) throw new NotFoundException(`Trabalhador não encontrado: ${id}`);
    // Cessado = sem acesso ao sistema (painel e Caixa).
    await this.setAccess(schema, rows[0], false);
    return rows[0];
  }

  /** Reativa um trabalhador cessado/suspenso (repõe o acesso/estado ACTIVE). */
  async reactivate(schema: string, id: string): Promise<EmployeeRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<EmployeeRow[]>(
        Prisma.sql`UPDATE employees
                   SET status = 'ACTIVE', termination_date = NULL, updated_at = now()
                   WHERE id = ${id}::uuid RETURNING *`,
      ),
    );
    if (!rows[0]) throw new NotFoundException(`Trabalhador não encontrado: ${id}`);
    await this.setAccess(schema, rows[0], true);
    return rows[0];
  }

  /** Liga/desliga o acesso (login do painel e PIN da Caixa) da conta ligada à ficha. */
  private async setAccess(schema: string, emp: EmployeeRow & { user_id?: string | null }, on: boolean): Promise<void> {
    if (!emp.user_id) return;
    await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`
      UPDATE users SET is_active = ${on}, updated_at = now() WHERE id = ${emp.user_id}::uuid AND role <> 'SUPER_ADMIN'`));
  }

  /** Conta de acesso ligada à ficha (para não deixar o utilizador cessar-se a si próprio nem o último administrador). */
  async linkedUser(schema: string, id: string): Promise<{ user_id: string | null; role: string | null; admins: number } | null> {
    const r = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ user_id: string | null; role: string | null; admins: number }[]>(Prisma.sql`
      SELECT e.user_id::text AS user_id, u.role,
             (SELECT COUNT(*)::int FROM users a WHERE a.is_active AND a.role = 'COMPANY_ADMIN') AS admins
      FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ${id}::uuid`));
    return r[0] ?? null;
  }

  /**
   * Elimina um trabalhador. Se já tiver registos de folha salarial associados,
   * não pode ser apagado (histórico) → fica apenas CESSADO. Caso contrário, é
   * removido definitivamente.
   */
  async remove(schema: string, id: string): Promise<{ deleted: boolean; deactivated: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const hasTbl = await tx.$queryRaw<{ reg: string | null }[]>(
        Prisma.sql`SELECT to_regclass('payroll_items')::text AS reg`,
      );
      let refs = 0;
      if (hasTbl[0]?.reg) {
        const r = await tx.$queryRaw<{ n: number }[]>(
          Prisma.sql`SELECT COUNT(*)::int AS n FROM payroll_items WHERE employee_id = ${id}::uuid`,
        );
        refs = r[0]?.n ?? 0;
      }
      // A conta de acesso ligada é desativada (senão a ficha voltava a aparecer e o login continuava).
      await tx.$executeRaw(Prisma.sql`UPDATE users SET is_active = FALSE, updated_at = now()
        WHERE id = (SELECT user_id FROM employees WHERE id = ${id}::uuid) AND role <> 'SUPER_ADMIN'`);
      if (refs > 0) {
        await tx.$executeRaw(Prisma.sql`UPDATE employees SET status = 'TERMINATED', termination_date = COALESCE(termination_date, CURRENT_DATE), updated_at = now() WHERE id = ${id}::uuid`);
        return { deleted: false, deactivated: true };
      }
      await tx.$executeRaw(Prisma.sql`DELETE FROM employees WHERE id = ${id}::uuid`);
      return { deleted: true, deactivated: false };
    });
  }
}
