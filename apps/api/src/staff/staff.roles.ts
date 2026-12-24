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
