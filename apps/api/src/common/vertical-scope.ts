import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { JwtPayload } from '@nexus/types';
import { effectiveStoreId } from '../auth/store-scope';

/** Quem está a trabalhar num módulo (restaurante, hotel, serviços, clínica, farmácia) e a loja que ele vê. */
export interface Worker { id: string | null; name: string; storeId: string | null; role?: string }
export const workerOf = (u: JwtPayload): Worker => ({ id: u.sub, name: u.name ?? u.email ?? 'Operador', storeId: effectiveStoreId(u) ?? null, role: String(u.role) });

/** MULTI-LOJA: quem é de uma loja vê o que é dela e o que não tem loja definida (empresas de uma só loja); a gestão geral vê tudo. */
export const inStore = (col: Prisma.Sql, storeId?: string | null): Prisma.Sql => (storeId ? Prisma.sql`(${col} IS NULL OR ${col} = ${storeId}::uuid)` : Prisma.sql`TRUE`);
export function assertInStore(rowStore: string | null | undefined, w: Pick<Worker, 'storeId'>, what = 'Este registo'): void {
  if (rowStore && w.storeId && rowStore !== w.storeId) throw new ForbiddenException(`${what} é de outra loja.`);
}
