import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role, ROLE_LEVEL } from '../rbac/roles.enum';

/** Papéis que podem ser atribuídos a um funcionário de uma empresa (nunca SUPER_ADMIN). */
export const TENANT_ASSIGNABLE_ROLES: readonly Role[] = [
  Role.COMPANY_ADMIN,
  Role.REGIONAL_MANAGER,
  Role.STORE_MANAGER,
  Role.SHIFT_SUPERVISOR,
  Role.CASHIER,
  Role.ATTENDANT,
];

/**
 * Papéis de UMA loja: com várias lojas, têm de ter a sua — é ela que limita os produtos,
 * o stock e as vendas que veem. Sem loja, um operador de caixa via as de todas.
 */
export const STORE_ROLES: readonly Role[] = [Role.STORE_MANAGER, Role.SHIFT_SUPERVISOR, Role.CASHIER, Role.ATTENDANT];

/** Loja com que um funcionário fica (null = todas), ou o erro a mostrar. `active` = lojas ativas. */
export function resolveStaffStore(role: string, storeId: string | null | undefined, active: { id: string }[]): string | null {
  if (storeId) {
    if (!active.some((s) => s.id === storeId)) throw new BadRequestException('A loja escolhida não existe ou está desativada.');
    return storeId;
  }
  if (active.length > 1 && (STORE_ROLES as readonly string[]).includes(role)) {
    throw new BadRequestException('Escolha a loja onde este funcionário trabalha. Quem trabalha em todas é «Gerente regional».');
  }
  return null;
}

/**
 * Lojas de um funcionário: aquela onde trabalha agora (`storeId`) e todas onde pode trabalhar
 * (`storeIds`, null = só essa). Quem tem várias escolhe ao entrar na caixa.
 * Mudar só a loja é uma TRANSFERÊNCIA: se a nova não era uma das suas, deixa as antigas.
 */
export function resolveStaffStores(
  role: string,
  wanted: { storeId?: string | null; storeIds?: string[] | null },
  before: { store_id: string | null; store_ids?: string[] | null },
  active: { id: string }[],
): { storeId: string | null; storeIds: string[] | null } {
  const had = before.store_ids ?? [];
  let list: string[];
  if (wanted.storeIds !== undefined) list = [...new Set((wanted.storeIds ?? []).filter(Boolean))];
  else list = wanted.storeId === undefined || (wanted.storeId && had.includes(wanted.storeId)) ? had.filter((id) => active.some((s) => s.id === id)) : [];
  if (list.some((id) => !active.some((s) => s.id === id))) throw new BadRequestException('Uma das lojas escolhidas não existe ou está desativada.');
  let main = wanted.storeId !== undefined ? wanted.storeId : before.store_id;
  if (wanted.storeId === undefined && list.length && !(main && list.includes(main))) main = list[0];
  const storeId = resolveStaffStore(role, main, active);
  if (!storeId || !(STORE_ROLES as readonly string[]).includes(role)) return { storeId, storeIds: null };
  const all = [storeId, ...list.filter((id) => id !== storeId)];
  return { storeId, storeIds: all.length > 1 ? all : null };
}

export function isAssignableTenantRole(role: string): role is Role {
  return (TENANT_ASSIGNABLE_ROLES as readonly string[]).includes(role);
}

/**
 * Valida que `actorRole` pode atribuir o papel `target` a um funcionário:
 *   • `target` tem de ser um papel de empresa (nunca SUPER_ADMIN / papel da plataforma);
 *   • o actor NÃO pode atribuir um papel com mais poder do que o seu próprio
 *     (não há escalada de privilégios). Devolve o papel já validado.
 */
export function assertAssignableRole(actorRole: Role, target: string): Role {
  if (!isAssignableTenantRole(target)) {
    throw new BadRequestException(`Papel inválido para um funcionário: ${target}`);
  }
  if (ROLE_LEVEL[target] < ROLE_LEVEL[actorRole]) {
    throw new ForbiddenException('Não pode atribuir um papel com mais poder do que o seu.');
  }
  return target;
}
