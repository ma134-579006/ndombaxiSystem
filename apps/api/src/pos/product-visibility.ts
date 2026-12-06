import { Role, roleHasAtLeast } from '../rbac/roles.enum';

/**
 * AUD-007: o custo (e portanto a margem) só é visível a quem gere stock — supervisor
 * de turno para cima. Caixa e atendente recebem o catálogo sem `cost_price`
 * (a Caixa não o usa; o painel mostra 0 onde aparecer).
 */
export function canSeeCost(role: string | undefined): boolean {
  return !!role && (Object.values(Role) as string[]).includes(role) && roleHasAtLeast(role as Role, Role.SHIFT_SUPERVISOR);
}

/** Tira `cost_price` de uma lista de produtos (array ou página `{ items }`) se o papel não o pode ver. */
export function hideCostFor<T>(role: string | undefined, data: T): T {
  if (canSeeCost(role)) return data;
  const strip = (rows: unknown[]) => rows.map((r) => {
    if (!r || typeof r !== 'object') return r;
    const { cost_price: _c, ...rest } = r as Record<string, unknown>;
    return rest;
  });
  if (Array.isArray(data)) return strip(data) as T;
  const page = data as unknown as { items?: unknown };
  if (page && typeof page === 'object' && Array.isArray(page.items)) {
    return { ...page, items: strip(page.items) } as unknown as T;
  }
  return data;
}
