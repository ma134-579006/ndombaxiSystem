import { Injectable } from '@nestjs/common';
import { luandaDate } from '../common/luanda-date';
import { currentTrialDays, planValidity, SUB_VALIDITY, subscriptionEnd, subscriptionInForce } from '../common/plan-validity';
import { PrismaService } from '../prisma/prisma.service';

export interface PlatformKpis {
  /** `active`: com acesso ao sistema. `expired`: aprovadas mas com o plano acabado, logo SEM acesso. */
  companies: { total: number; pending: number; active: number; expired: number; suspended: number; newToday: number; new7d: number };
  subscriptions: { total: number; active: number; inReview: number; pendingPayment: number };
  revenue: { activeMonthlyKz: number; collectedKz: number; pendingKz: number };
  plans: { tier: string; name: string; companies: number; priceKz: number; periodMonths: number }[];
}

/** Receita mensal recorrente: 1 subscrição por empresa (a que expira mais tarde), normalizada por mês. */
function monthlyRecurring(
  subs: { companyId: string; amountKz: number; durationMonths: number | null; durationDays: number | null; expiresAt: Date | null }[],
): number {
  const best = new Map<string, (typeof subs)[number]>();
  for (const s of subs) {
    const cur = best.get(s.companyId);
    const t = s.expiresAt ? s.expiresAt.getTime() : Infinity;
    if (!cur || t > (cur.expiresAt ? cur.expiresAt.getTime() : Infinity)) best.set(s.companyId, s);
  }
  let total = 0;
  for (const s of best.values()) {
    const months = (s.durationMonths || 0) + (s.durationDays || 0) / 30;
    total += Number(s.amountKz) / Math.max(1, months);
  }
  return Math.round(total);
}

export interface PlatformSeriesPoint { day: string; companies: number; subscriptions: number }

/**
 * Dashboard GLOBAL da plataforma (Super Admin). Agrega dados do schema público
 * (nexus_public): empresas, subscrições e receita — em tempo real. Não usa
 * runInTenant (os dados são globais, não de um tenant).
 */
@Injectable()
export class PlatformDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async kpis(): Promise<PlatformKpis> {
    const [
      total, pending, approved, suspended, newToday, new7d,
      subsTotal, subsReview, subsPending,
      activeSubs, collectedRow, pendingRow, planRows, trialDays,
    ] = await Promise.all([
      this.prisma.company.count(),
      this.prisma.company.count({ where: { status: 'PENDING' } }),
      this.prisma.company.findMany({ where: { status: 'ACTIVE' }, select: { subscriptions: { select: SUB_VALIDITY } } }),
      this.prisma.company.count({ where: { status: 'SUSPENDED' } }),
      this.prisma.company.count({ where: { createdAt: { gte: startOfToday() } } }),
      this.prisma.company.count({ where: { createdAt: { gte: daysAgo(7) } } }),
      this.prisma.subscription.count(),
      this.prisma.subscription.count({ where: { status: 'IN_REVIEW' } }),
      this.prisma.subscription.count({ where: { status: 'PENDING_PAYMENT' } }),
      this.prisma.subscription.findMany({
        where: { status: 'ACTIVE' },
        select: { ...SUB_VALIDITY, companyId: true, amountKz: true, durationMonths: true, durationDays: true },
      }),
      // Cobrado = soma de todos os comprovativos de subscrições ACTIVE.
      this.prisma.subscription.aggregate({ _sum: { amountKz: true }, where: { status: 'ACTIVE' } }),
      // Pendente = subscrições à espera de pagamento/revisão.
      this.prisma.subscription.aggregate({
        _sum: { amountKz: true },
        where: { status: { in: ['PENDING_PAYMENT', 'IN_REVIEW'] } },
      }),
      this.prisma.plan.findMany({
        orderBy: { sortOrder: 'asc' },
        include: { _count: { select: { companies: true } } },
      }),
      currentTrialDays(this.prisma),
    ]);
    const expired = approved.filter((c) => planValidity(c.subscriptions, trialDays).expired).length;
    // Em vigor de verdade: aprovadas e por acabar (o teste grátis segue os dias de teste atuais).
    const inForce = activeSubs.filter((s) => subscriptionInForce(s, trialDays)).map((s) => ({ ...s, expiresAt: subscriptionEnd(s, trialDays) }));

    return {
      companies: { total, pending, active: approved.length - expired, expired, suspended, newToday, new7d },
      subscriptions: { total: subsTotal, active: inForce.length, inReview: subsReview, pendingPayment: subsPending },
      revenue: {
        // Por empresa, a subscrição paga em vigor mais longa, dividida pela sua duração em meses.
        activeMonthlyKz: monthlyRecurring(inForce.filter((s) => s.amountKz > 0)),
        collectedKz: collectedRow._sum.amountKz ?? 0,
        pendingKz: pendingRow._sum.amountKz ?? 0,
      },
      plans: planRows.map((p) => ({
        tier: p.tier,
        name: p.name,
        companies: p._count.companies,
        priceKz: p.priceKz,
        periodMonths: Math.max(1, Math.round(((p.durationMonths || 0) + (p.durationDays || 0) / 30) * 10) / 10),
      })),
    };
  }

  /** Série diária dos últimos N dias: novas empresas + novas subscrições. */
  async series(days = 14): Promise<PlatformSeriesPoint[]> {
    const span = Math.min(Math.max(days, 1), 90);
    const since = daysAgo(span - 1);
    const [companies, subs] = await Promise.all([
      this.prisma.company.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
      this.prisma.subscription.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
    ]);

    const map = new Map<string, PlatformSeriesPoint>();
    for (let i = 0; i < span; i++) {
      const key = luandaDate(since.getTime() + i * 86_400_000);
      map.set(key, { day: key, companies: 0, subscriptions: 0 });
    }
    for (const c of companies) {
      const k = luandaDate(c.createdAt);
      const p = map.get(k);
      if (p) p.companies += 1;
    }
    for (const s of subs) {
      const k = luandaDate(s.createdAt);
      const p = map.get(k);
      if (p) p.subscriptions += 1;
    }
    return [...map.values()];
  }

  /** Empresas mais recentes (para a lista "atividade recente"). */
  recentCompanies(limit = 8) {
    return this.prisma.company.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 50),
      select: { id: true, name: true, code: true, status: true, createdAt: true, plan: { select: { name: true } } },
    });
  }
}

/** Meia-noite de hoje em Luanda. */
function startOfToday(): Date {
  return new Date(`${luandaDate()}T00:00:00+01:00`);
}
function daysAgo(n: number): Date {
  return new Date(startOfToday().getTime() - n * 86_400_000);
}
