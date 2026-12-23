/**
 * VALIDADE DO PLANO de uma empresa: uma só regra para quem fecha o acesso (onboarding), para a lista e os números do Super Admin e
 * para o agente. Antes cada um fazia as suas contas e não diziam o mesmo: «5 activas, com acesso ao sistema» com 4 planos expirados.
 */
export interface SubValidity { status: string; expiresAt: Date | null; startsAt: Date | null; isTrial: boolean }
/** O que é preciso ler de cada subscrição (todas, não só as ACTIVE) para aplicar a regra. */
export const SUB_VALIDITY = { status: true, expiresAt: true, startsAt: true, isTrial: true } as const;
export const DAY_MS = 86_400_000;

/** Fim de uma subscrição. Teste grátis: conta os dias de teste ATUAIS (o Super Admin pode mudá-los); plano pago: a data gravada. */
export function subscriptionEnd(s: Pick<SubValidity, 'expiresAt' | 'startsAt' | 'isTrial'>, trialDays: number): Date | null {
  return s.isTrial && s.startsAt ? new Date(s.startsAt.getTime() + trialDays * DAY_MS) : s.expiresAt;
}

/** Está em vigor agora? (aprovada e sem fim, ou com o fim por chegar) */
export function subscriptionInForce(s: SubValidity, trialDays: number, now = Date.now()): boolean {
  const end = subscriptionEnd(s, trialDays);
  return s.status === 'ACTIVE' && (!end || end.getTime() > now);
}

/**
 * `expired`: já houve um plano com validade e nenhum está em vigor, logo a empresa está SEM acesso mesmo com o estado «Activa».
 * Empresas sem subscrição, ou só com pedidos por aprovar, não ficam bloqueadas. `endsAt`: o fim do plano que conta (null = sem fim).
 */
export function planValidity(subs: readonly SubValidity[], trialDays: number, now = Date.now()): { expired: boolean; endsAt: Date | null } {
  const last = (l: readonly SubValidity[]) => l.map((s) => subscriptionEnd(s, trialDays)).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const active = subs.filter((s) => s.status === 'ACTIVE');
  if (active.some((s) => !subscriptionEnd(s, trialDays))) return { expired: false, endsAt: null };
  const endsAt = last(active) ?? last(subs);
  return { expired: !!endsAt && !active.some((s) => subscriptionInForce(s, trialDays, now)), endsAt };
}

/** Dias de teste grátis em vigor (o Super Admin edita-os na página inicial do site). */
export async function currentTrialDays(db: { landingConfig: { findFirst(a: { select: { trialDays: true } }): Promise<{ trialDays: number } | null> } }): Promise<number> {
  return Math.max(1, (await db.landingConfig.findFirst({ select: { trialDays: true } }))?.trialDays ?? 14);
}
