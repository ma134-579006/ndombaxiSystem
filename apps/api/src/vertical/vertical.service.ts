import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NET_SALES } from '../common/net-sales';
import { inStore } from '../common/vertical-scope';
import { PrismaService } from '../prisma/prisma.service';

export interface VerticalKpi { label: string; value: string; hint?: string; tone?: 'ok' | 'warn' | 'info' }
export interface VerticalMetrics { businessType: string; title: string; kpis: VerticalKpi[] }

/** O mesmo formato dos outros ecrãs (96.749,98 Kz). Sem os cêntimos, este painel não batia com o Caixa nem com os Relatórios. */
const KZ = (n: number) => `${n < 0 ? '-' : ''}${Math.abs(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d),)/g, '.')} Kz`;
type Tx = Prisma.TransactionClient;

/**
 * O resumo do ramo da empresa (hotelaria, serviços, restauração, farmácia, clínica), com as mesmas contas dos painéis de cada um:
 * vendas líquidas de devoluções e, para quem é de uma loja, só o que é dela. No retalho não há números próprios.
 */
@Injectable()
export class VerticalService {
  constructor(private readonly prisma: PrismaService) {}

  async metrics(schema: string, businessType: string, storeId?: string | null): Promise<VerticalMetrics> {
    const of = { HOSPITALITY: this.hospitality, SERVICES: this.services, RESTAURANT: this.restaurant, PHARMACY: this.pharmacy, CLINIC: this.clinic }[businessType];
    if (!of) return { businessType, title: 'Resumo', kpis: [] };
    const r = await this.prisma.runInTenant(schema, (tx) => of.call(this, tx, storeId ?? null)); return { businessType, ...r };
  }

  private async one<T>(tx: Tx, sql: Prisma.Sql): Promise<T> { return (await tx.$queryRaw<T[]>(sql))[0]; }
  /** Vendas da loja nos últimos `days` dias (0 = só hoje), já sem as devoluções. */
  private async sales(tx: Tx, storeId: string | null, days: number): Promise<{ total: number; n: number }> {
    return this.one(tx, Prisma.sql`SELECT COALESCE(SUM(s.gross), 0)::float8 AS total, COALESCE(SUM(s.sale), 0)::int AS n FROM ${NET_SALES} s
      WHERE s.invoice_date > CURRENT_DATE - ${days + 1}::int AND ${inStore(Prisma.sql`s.store_id`, storeId)}`);
  }

  private async hospitality(tx: Tx, storeId: string | null) {
    const r = await this.one<{ rooms: number; occupied: number; pending: number; arrivals: number }>(tx, Prisma.sql`SELECT
      (SELECT COUNT(*)::int FROM hotel_rooms WHERE is_active = TRUE AND ${inStore(Prisma.sql`store_id`, storeId)}) AS rooms,
      COUNT(*) FILTER (WHERE status = 'CHECKED_IN')::int AS occupied,
      COUNT(*) FILTER (WHERE status = 'BOOKED' AND source = 'ONLINE' AND confirmed_at IS NULL)::int AS pending,
      COUNT(*) FILTER (WHERE status = 'BOOKED' AND check_in <= CURRENT_DATE)::int AS arrivals
      FROM hotel_reservations WHERE ${inStore(Prisma.sql`store_id`, storeId)}`);
    const pct = r.rooms > 0 ? Math.round((r.occupied / r.rooms) * 100) : 0;
    return { title: 'Hotelaria', kpis: [
      { label: 'Ocupação agora', value: `${pct}%`, hint: `${r.occupied} de ${r.rooms} quartos`, tone: pct >= 80 ? 'warn' : 'ok' },
      { label: 'Chegadas de hoje', value: String(r.arrivals), hint: 'por dar entrada' },
      { label: 'Reservas por confirmar', value: String(r.pending), hint: 'pedidas na loja online', tone: r.pending ? 'info' : undefined },
      { label: 'Vendas (30 dias)', value: KZ((await this.sales(tx, storeId, 29)).total), hint: 'já sem devoluções' },
    ] as VerticalKpi[] };
  }

  private async services(tx: Tx, storeId: string | null) {
    const r = await this.one<{ open: number; online: number; doing: number; ready: number; unpaid: number }>(tx, Prisma.sql`SELECT
      COUNT(*) FILTER (WHERE status = 'OPEN')::int AS open, COUNT(*) FILTER (WHERE status = 'OPEN' AND source = 'ONLINE' AND received_at IS NULL)::int AS online,
      COUNT(*) FILTER (WHERE status IN ('QUOTED','APPROVED','IN_PROGRESS'))::int AS doing, COUNT(*) FILTER (WHERE status = 'READY')::int AS ready,
      COUNT(*) FILTER (WHERE status = 'DELIVERED' AND invoice_id IS NULL AND total > 0 AND waived_reason IS NULL)::int AS unpaid
      FROM service_orders WHERE ${inStore(Prisma.sql`store_id`, storeId)}`);
    return { title: 'Assistência técnica', kpis: [
      { label: 'Ordens abertas', value: String(r.open), hint: r.online ? `${r.online} da loja online` : 'por diagnosticar', tone: r.open ? 'info' : undefined },
      { label: 'Em curso', value: String(r.doing), hint: 'do orçamento à reparação' },
      { label: 'Prontas a entregar', value: String(r.ready), hint: 'à espera do cliente', tone: r.ready ? 'warn' : undefined },
      { label: 'Entregues por cobrar', value: String(r.unpaid), hint: 'sem fatura', tone: r.unpaid ? 'warn' : undefined },
      { label: 'Vendas (30 dias)', value: KZ((await this.sales(tx, storeId, 29)).total), hint: 'já sem devoluções' },
    ] as VerticalKpi[] };
  }

  private async restaurant(tx: Tx, storeId: string | null) {
    const r = await this.one<{ open: number; value: number }>(tx, Prisma.sql`SELECT COUNT(*)::int AS open, COALESCE(SUM(total), 0)::float8 AS value FROM restaurant_orders WHERE status = 'OPEN' AND ${inStore(Prisma.sql`store_id`, storeId)}`);
    const today = await this.sales(tx, storeId, 0);
    return { title: 'Restauração', kpis: [
      { label: 'Contas abertas', value: String(r.open), hint: 'mesas e balcão', tone: r.open ? 'info' : undefined },
      { label: 'Por cobrar agora', value: KZ(r.value), hint: 'nas contas abertas' },
      { label: 'Faturas de hoje', value: String(today.n), hint: 'já emitidas' },
      { label: 'Vendas de hoje', value: KZ(today.total), hint: 'já sem devoluções' },
    ] as VerticalKpi[] };
  }

  private async pharmacy(tx: Tx, storeId: string | null) {
    const mine = inStore(Prisma.sql`warehouse_id`, storeId);
    const r = await this.one<{ expired: number; soon: number; low: number; rx: number }>(tx, Prisma.sql`SELECT
      (SELECT COUNT(*)::int FROM product_batches WHERE quantity > 0 AND expiry_date < CURRENT_DATE AND ${mine}) AS expired,
      (SELECT COUNT(*)::int FROM product_batches WHERE quantity > 0 AND expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30 AND ${mine}) AS soon,
      (SELECT COUNT(*)::int FROM stock_items si JOIN products p ON p.id = si.product_id AND p.is_active = TRUE WHERE si.min_qty > 0 AND si.quantity <= si.min_qty AND ${inStore(Prisma.sql`si.warehouse_id`, storeId)}) AS low,
      (SELECT COUNT(*)::int FROM products WHERE is_active = TRUE AND requires_prescription = TRUE) AS rx`);
    return { title: 'Farmácia', kpis: [
      { label: 'Lotes expirados', value: String(r.expired), hint: r.expired ? 'retire-os da prateleira' : 'nenhum', tone: r.expired ? 'warn' : 'ok' },
      { label: 'Expiram em 30 dias', value: String(r.soon), hint: 'venda-os primeiro', tone: r.soon ? 'warn' : undefined },
      { label: 'Stock baixo', value: String(r.low), hint: 'no mínimo ou abaixo', tone: r.low ? 'warn' : undefined },
      { label: 'Exigem receita', value: String(r.rx), hint: 'medicamentos' },
      { label: 'Vendas de hoje', value: KZ((await this.sales(tx, storeId, 0)).total), hint: 'já sem devoluções' },
    ] as VerticalKpi[] };
  }

  private async clinic(tx: Tx, storeId: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId);
    const r = await this.one<{ today: number; waiting: number; inside: number; beds: number; rx: number }>(tx, Prisma.sql`SELECT
      (SELECT COUNT(*)::int FROM clinic_appointments WHERE scheduled_at::date = CURRENT_DATE AND status = 'SCHEDULED' AND ${mine}) AS today,
      (SELECT COUNT(*)::int FROM clinic_triage WHERE status = 'WAITING' AND ${mine}) AS waiting,
      (SELECT COUNT(*)::int FROM clinic_admissions WHERE status = 'ADMITTED' AND ${mine}) AS inside,
      (SELECT COUNT(*)::int FROM clinic_beds WHERE is_active = TRUE AND ${mine}) AS beds,
      (SELECT COUNT(*)::int FROM clinic_prescriptions WHERE status = 'ISSUED' AND ${mine}) AS rx`);
    return { title: 'Clínica', kpis: [
      { label: 'Marcações de hoje', value: String(r.today), hint: 'por atender' },
      { label: 'Emergência', value: String(r.waiting), hint: 'à espera', tone: r.waiting ? 'warn' : undefined },
      { label: 'Internados', value: String(r.inside), hint: `${r.beds} leito${r.beds === 1 ? '' : 's'}` },
      { label: 'Receitas por dispensar', value: String(r.rx), hint: 'na farmácia', tone: r.rx ? 'info' : undefined },
      { label: 'Vendas (30 dias)', value: KZ((await this.sales(tx, storeId, 29)).total), hint: 'já sem devoluções' },
    ] as VerticalKpi[] };
  }
}
