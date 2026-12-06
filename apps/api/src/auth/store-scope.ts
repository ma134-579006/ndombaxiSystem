import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '@nexus/types';
import { Role } from '../rbac/roles.enum';

/**
 * Loja efectiva para consultas multi-loja (permissões por loja), DENTRO de uma
 * empresa (tenant). Quem decide é o papel do utilizador na empresa:
 *  - O ADMIN DA EMPRESA (COMPANY_ADMIN) — o gestor principal — vê TODAS as lojas
 *    da SUA empresa (ou a loja escolhida no filtro). Nota: o super admin da
 *    plataforma, ao entrar numa empresa, fá-lo como COMPANY_ADMIN dessa empresa
 *    (impersonation), por isso cai aqui — não se confunde com este papel.
 *  - Os restantes (gestor de loja, supervisor, caixa) ficam RESTRITOS à sua
 *    própria loja (user.storeId), ignorando qualquer loja pedida no pedido.
 * Devolve undefined = sem restrição (todas as lojas da empresa).
 */
export function effectiveStoreId(user: JwtPayload | undefined, requested?: string): string | undefined {
  if (!user) return requested || undefined;
  if (user.role === Role.COMPANY_ADMIN) return requested || undefined; // admin da empresa vê tudo
  return user.storeId || undefined; // os outros: só a sua loja
}

/**
 * Gerente/supervisor de UMA loja só mexe no stock da sua loja (acertos, entradas,
 * quebras, contagens, lotes e transferências a partir dela). Regional e acima: sem restrição.
 */
export function assertOwnStore(
  user: JwtPayload, storeId: string | null | undefined, opts: { allowShared?: boolean } = {},
): void {
  const papeisDeLoja = ['STORE_MANAGER', 'SHIFT_SUPERVISOR', 'CASHIER', 'ATTENDANT'];
  // Sem loja atribuída (empresa de uma só loja): sem restrição, como em effectiveStoreId.
  if (!user?.storeId || !papeisDeLoja.includes(String(user.role))) return;
  // Falha FECHADA (revisão #363): loja em falta conta como «outra loja».
  // «ALL» (stock partilhado) só numa ENTRADA de stock, onde é uma opção do ecrã.
  if (storeId === 'ALL' && opts.allowShared) return;
  if (!storeId || storeId !== user.storeId) {
    throw new ForbiddenException('Só pode movimentar o stock da sua loja.');
  }
}

/** Loja a que um papel de loja fica limitado nas leituras de stock (undefined = sem limite). */
export function storeScopeOf(user: JwtPayload): string | undefined {
  const papeisDeLoja = ['STORE_MANAGER', 'SHIFT_SUPERVISOR', 'CASHIER', 'ATTENDANT'];
  return user?.storeId && papeisDeLoja.includes(String(user.role)) ? user.storeId : undefined;
}
