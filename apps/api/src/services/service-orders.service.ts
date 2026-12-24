import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { PrismaService } from '../prisma/prisma.service';
import type { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { assertSameItems, grossOf, IVA_RATE, productLine, serviceLine, VerticalBillingService } from '../pos/vertical-billing.service';
import { luandaInstant, luandaYear } from '../common/luanda-date';
import { NET_SALES } from '../common/net-sales';
import { assertInStore, inStore, type Worker } from '../common/vertical-scope';
import { Role, roleHasAtLeast } from '../rbac/roles.enum';

const STATUSES = ['OPEN', 'QUOTED', 'APPROVED', 'IN_PROGRESS', 'READY', 'DELIVERED', 'CANCELLED'];
/** Para onde pode ir uma OS. Antes qualquer estado ia para qualquer outro: uma OS cancelada ou já faturada voltava a «em curso». */
const NEXT: Record<string, string[]> = {
  OPEN: ['QUOTED', 'APPROVED', 'IN_PROGRESS', 'READY', 'DELIVERED', 'CANCELLED'],
  QUOTED: ['OPEN', 'APPROVED', 'CANCELLED'],
  APPROVED: ['OPEN', 'IN_PROGRESS', 'READY', 'DELIVERED', 'CANCELLED'],
  IN_PROGRESS: ['APPROVED', 'READY', 'DELIVERED', 'CANCELLED'],
  READY: ['IN_PROGRESS', 'DELIVERED', 'CANCELLED'],
  DELIVERED: ['READY'], CANCELLED: [],
};
const LABEL: Record<string, string> = { OPEN: 'aberta', QUOTED: 'orçamentada', APPROVED: 'aprovada', IN_PROGRESS: 'em curso', READY: 'pronta', DELIVERED: 'entregue', CANCELLED: 'cancelada' };
type Order = { id: string; number: string; status: string; invoice_id: string | null; store_id: string | null; total: string; customer_id: string | null; customer_name: string | null; customer_phone: string | null; equipment_label: string | null; equipment_id: string | null; quote_approved_at: Date | null };

/** Itens só mudam com a OS em curso e por faturar (antes mudavam o total de uma OS já faturada). */
function assertEditable(o: { status: string; invoice_id: string | null }): void {
  if (o.invoice_id || ['DELIVERED', 'CANCELLED'].includes(o.status)) {
    throw new BadRequestException('OS fechada (faturada, entregue ou cancelada) — já não se alteram itens.');
  }
}
/** Marcação em hora de Angola: «2026-12-24T10:30» sem fuso é a hora de Luanda, não a do servidor. Vazio apaga a marcação. */
export function scheduleOf(v: string | null | undefined): Date | null | undefined {
  if (v === undefined) return undefined; if (!v?.trim()) return null;
  const at = luandaInstant(v); if (!at) throw new BadRequestException('Data da marcação inválida.');
  if (at.getTime() > Date.now() + 730 * 86_400_000 || at.getTime() < Date.now() - 366 * 86_400_000) throw new BadRequestException('Data da marcação fora do normal: confirme o ano.');
  return at;
}

/** Ordens de Serviço (mecânica, assistência técnica, recauchutagem…). */
@Injectable()
export class ServiceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: VerticalBillingService,
    private readonly audit: TenantAuditService,
  ) {}

  /** Bloqueia a OS para a alterar e confirma a loja. */
  private async lock(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>): Promise<Order> {
    const o = (await tx.$queryRaw<Order[]>(Prisma.sql`SELECT id, number, status, invoice_id, store_id, total, customer_id, customer_name, customer_phone, equipment_label, equipment_id, quote_approved_at
      FROM service_orders WHERE id = ${id}::uuid FOR UPDATE`))[0];
    if (!o) throw new NotFoundException('OS não encontrada.');
    assertInStore(o.store_id, w, 'Esta OS'); return o;
  }

  /**
   * CENTRO DE COMANDO dos Serviços (mesma engenharia do restaurante/hotel/
   * clínica): pipeline da oficina, urgências e vendas do dia — só LEITURA.
   */
  async dashboard(schema: string, storeId?: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId);
    return this.prisma.runInTenant(schema, async (tx) => {
      // Pipeline: quantas OS e quanto valor há em cada fase do funil.
      const pipeline = await tx.$queryRaw<{ status: string; n: number; value: number }[]>(Prisma.sql`
        SELECT status, COUNT(*)::int AS n, COALESCE(SUM(total),0)::float8 AS value FROM service_orders
        WHERE status IN ('OPEN','QUOTED','APPROVED','IN_PROGRESS','READY') AND ${mine} GROUP BY status`);
      const byStatus = new Map(pipeline.map((p) => [p.status, p]));
      const stage = (st: string) => ({ count: byStatus.get(st)?.n ?? 0, value: Math.round((byStatus.get(st)?.value ?? 0) * 100) / 100 });
      const k = (await tx.$queryRaw<{ online: number; today: number; avg: number; unpaid: number; unpaid_value: number }[]>(Prisma.sql`
        SELECT COUNT(*) FILTER (WHERE source = 'ONLINE' AND status = 'OPEN' AND received_at IS NULL)::int AS online,
               COUNT(*) FILTER (WHERE scheduled_at::date = CURRENT_DATE AND status NOT IN ('DELIVERED','CANCELLED'))::int AS today,
               COALESCE(ROUND(AVG(actual_minutes) FILTER (WHERE updated_at > now() - interval '30 days')), 0)::int AS avg,
               COUNT(*) FILTER (WHERE status = 'DELIVERED' AND invoice_id IS NULL AND total > 0 AND waived_reason IS NULL)::int AS unpaid,
               COALESCE(SUM(total) FILTER (WHERE status = 'DELIVERED' AND invoice_id IS NULL AND total > 0 AND waived_reason IS NULL), 0)::float8 AS unpaid_value
        FROM service_orders WHERE ${mine}`))[0];
      // Em curso há mais tempo (atraso): conta desde que o trabalho começou.
      const oldest = await tx.$queryRaw<{ days: number; number: string }[]>(Prisma.sql`
        SELECT FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(work_started_at, created_at))) / 86400)::int AS days, number
        FROM service_orders WHERE status = 'IN_PROGRESS' AND ${mine} ORDER BY COALESCE(work_started_at, created_at) LIMIT 1`);
      // Prontas por ENTREGAR (o dinheiro parado na prateleira).
      const ready = await tx.$queryRaw<{ id: string; number: string; customer_name: string | null; equipment_label: string | null; total: string }[]>(Prisma.sql`
        SELECT id, number, customer_name, equipment_label, total FROM service_orders WHERE status = 'READY' AND ${mine} ORDER BY updated_at DESC LIMIT 6`);
      const equipments = (await tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM service_equipments WHERE is_active = TRUE`))[0];
      // Vendas de HOJE por canal, líquidas de devoluções. «Online» = OS pedidas pela loja online e encomendas.
      const sl = (await tx.$queryRaw<{ total: number; online: number; invoices: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(s.gross), 0)::float8 AS total, COALESCE(SUM(s.sale), 0)::int AS invoices,
          COALESCE(SUM(s.gross) FILTER (WHERE EXISTS (SELECT 1 FROM web_orders w WHERE w.invoice_id = COALESCE(src.source_invoice_id, s.id))
            OR EXISTS (SELECT 1 FROM service_orders o WHERE o.source = 'ONLINE' AND o.invoice_id = COALESCE(src.source_invoice_id, s.id))), 0)::float8 AS online
        FROM ${NET_SALES} s JOIN invoices src ON src.id = s.id WHERE s.invoice_date = CURRENT_DATE AND ${inStore(Prisma.sql`s.store_id`, storeId)}`))[0];
      const onlineSales = Math.round(sl.online);
      return {
        pipeline: { open: stage('OPEN'), quoted: stage('QUOTED'), approved: stage('APPROVED'), inProgress: stage('IN_PROGRESS'), ready: stage('READY') },
        onlinePending: k?.online ?? 0,
        deliveredUnpaid: { count: k?.unpaid ?? 0, value: Math.round((k?.unpaid_value ?? 0) * 100) / 100 },
        oldestInProgress: oldest[0] ? { days: oldest[0].days, number: oldest[0].number } : null,
        readyToDeliver: ready.map((r) => ({ id: r.id, number: r.number, customerName: r.customer_name, equipment: r.equipment_label, total: Number(r.total) })),
        equipments: equipments?.n ?? 0,
        sales: { total: Math.round(sl.total), online: onlineSales, counter: Math.round(sl.total) - onlineSales, invoices: sl.invoices },
        // KPIs de oficina (Mecânica)
        mechanic: { scheduledToday: k?.today ?? 0, awaitingApproval: stage('QUOTED').count, avgWorkMinutes: k?.avg ?? 0 },
      };
    });
  }

  /** `status`: um estado ou UNPAID (entregues por cobrar). `q`: número, cliente, telefone, equipamento ou matrícula. */
  list(schema: string, status?: string, storeId?: string | null, q?: string) {
    const like = q?.trim() ? `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT id, number, customer_name, equipment_label, status, total, assigned_to, source, created_at, (invoice_id IS NOT NULL) AS invoiced, waived_reason, quote_refused_at
        FROM service_orders WHERE ${inStore(Prisma.sql`store_id`, storeId)}
          ${status === 'UNPAID' ? Prisma.sql`AND status = 'DELIVERED' AND invoice_id IS NULL AND total > 0 AND waived_reason IS NULL` : status && STATUSES.includes(status) ? Prisma.sql`AND status = ${status}` : Prisma.empty}
          ${like ? Prisma.sql`AND (number ILIKE ${like} OR customer_name ILIKE ${like} OR customer_phone ILIKE ${like} OR equipment_label ILIKE ${like} OR equipment_ref ILIKE ${like} OR imei ILIKE ${like})` : Prisma.empty}
        ORDER BY (source = 'ONLINE' AND status = 'OPEN') DESC, created_at DESC LIMIT 300`));
  }

  async create(
    schema: string,
    opener: Worker,
    dto: { customerId?: string; customerName?: string; customerPhone?: string; customerEmail?: string; equipmentId?: string; equipmentType?: string; equipmentLabel?: string; equipmentRef?: string; problem?: string; assignedTo?: string; warrantyDays?: number; source?: string },
  ) {
    const source = dto.source === 'ONLINE' ? 'ONLINE' : 'MANUAL';
    const warranty = [0, 90, 180, 365].includes(dto.warrantyDays ?? 0) ? (dto.warrantyDays ?? 0) : 0;
    return this.prisma.runInTenant(schema, async (tx) => {
      // Se vier um equipamento registado, copia os dados (tipo/etiqueta/ref) e o cliente.
      let { equipmentType, equipmentLabel, equipmentRef, customerName, customerPhone } = dto;
      let customerId = dto.customerId ?? null;
      if (dto.equipmentId) {
        const eq = await tx.$queryRaw<{ kind: string; label: string; serial: string | null; plate: string | null; customer_id: string | null; customer_name: string | null }[]>(
          Prisma.sql`SELECT kind, label, serial, plate, customer_id, customer_name FROM service_equipments WHERE id = ${dto.equipmentId}::uuid`);
        if (!eq[0]) throw new NotFoundException('Equipamento não encontrado.');
        {
          equipmentType = equipmentType || eq[0].kind;
          equipmentLabel = equipmentLabel || eq[0].label;
          equipmentRef = equipmentRef || eq[0].plate || eq[0].serial || undefined;
          customerId = customerId || eq[0].customer_id;
          customerName = customerName || eq[0].customer_name || undefined;
        }
      }
      const year = luandaYear();
      // COUNT(*)+1 dava números de OS repetidos em simultâneo — serializa a numeração por empresa.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('service_order_number:' || current_schema()))`);
      const cnt = await tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COALESCE(MAX((regexp_match(number, '([0-9]+)$'))[1]::int), 0) AS n FROM service_orders WHERE number LIKE ${`OS/${year}/%`}`);
      const number = `OS/${year}/${String((cnt[0]?.n ?? 0) + 1).padStart(4, '0')}`;
      const rows = await tx.$queryRaw<{ id: string; number: string; track_token: string | null }[]>(Prisma.sql`
        INSERT INTO service_orders (number, store_id, customer_email, customer_id, customer_name, customer_phone, equipment_id, equipment_type, equipment_label, equipment_ref, problem, assigned_to, warranty_days, opened_by, opened_by_name, source)
        VALUES (${number}, ${opener.storeId}::uuid, ${dto.customerEmail?.trim().toLowerCase() || null}, ${customerId}::uuid, ${customerName?.trim() || null}, ${customerPhone?.trim() || null},
                ${dto.equipmentId ?? null}::uuid, ${equipmentType || null}, ${equipmentLabel?.trim() || null}, ${equipmentRef?.trim() || null},
                ${dto.problem?.trim() || null}, ${dto.assignedTo?.trim() || null}, ${warranty}, ${opener.id}::uuid, ${opener.name}, ${source})
        RETURNING id, number, track_token`);
      return { id: rows[0].id, number: rows[0].number, trackToken: rows[0].track_token };
    });
  }

  // ── Equipamentos / viaturas (registo reutilizável por cliente) ──
  listEquipments(schema: string, customerId?: string) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(customerId
        ? Prisma.sql`SELECT id, customer_id, customer_name, kind, label, brand, model, serial, plate, vin, color, year, km, next_service_km, notes
                     FROM service_equipments WHERE is_active = TRUE AND customer_id = ${customerId}::uuid ORDER BY label`
        : Prisma.sql`SELECT id, customer_id, customer_name, kind, label, brand, model, serial, plate, vin, color, year, km, next_service_km, notes
                     FROM service_equipments WHERE is_active = TRUE ORDER BY created_at DESC LIMIT 500`));
  }

  async createEquipment(schema: string, dto: { customerId?: string; customerName?: string; kind?: string; label: string; brand?: string; model?: string; serial?: string; plate?: string; vin?: string; color?: string; year?: number; km?: number; nextServiceKm?: number; notes?: string }) {
    if (!dto.label?.trim()) throw new BadRequestException('Indique o equipamento.');
    const kind = ['VEHICLE', 'DEVICE', 'OTHER'].includes(dto.kind ?? '') ? dto.kind : 'DEVICE';
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO service_equipments (customer_id, customer_name, kind, label, brand, model, serial, plate, vin, color, year, km, next_service_km, notes)
        VALUES (${dto.customerId ?? null}::uuid, ${dto.customerName?.trim() || null}, ${kind}, ${dto.label.trim()},
                ${dto.brand?.trim() || null}, ${dto.model?.trim() || null}, ${dto.serial?.trim() || null}, ${dto.plate?.trim() || null},
                ${dto.vin?.trim() || null}, ${dto.color?.trim() || null}, ${dto.year ?? null}, ${dto.km ?? null}, ${dto.nextServiceKm ?? null}, ${dto.notes?.trim() || null})
        RETURNING id`));
  }

  async updateEquipment(schema: string, id: string, dto: { customerId?: string; customerName?: string; kind?: string; label?: string; brand?: string; model?: string; serial?: string; plate?: string; vin?: string; color?: string; year?: number | null; km?: number | null; nextServiceKm?: number | null; notes?: string; isActive?: boolean }) {
    if (dto.label !== undefined && !dto.label.trim()) throw new BadRequestException('Indique o equipamento.');
    const text: [Prisma.Sql, string | undefined][] = [[Prisma.sql`customer_name`, dto.customerName], [Prisma.sql`label`, dto.label], [Prisma.sql`brand`, dto.brand], [Prisma.sql`model`, dto.model], [Prisma.sql`serial`, dto.serial],
      [Prisma.sql`plate`, dto.plate], [Prisma.sql`vin`, dto.vin], [Prisma.sql`color`, dto.color], [Prisma.sql`notes`, dto.notes]];
    const sets: Prisma.Sql[] = text.filter(([, v]) => v !== undefined).map(([c, v]) => Prisma.sql`${c} = ${v!.trim() || null}`);
    if (dto.kind && ['VEHICLE', 'DEVICE', 'OTHER'].includes(dto.kind)) sets.push(Prisma.sql`kind = ${dto.kind}`);
    if (dto.year !== undefined) sets.push(Prisma.sql`year = ${dto.year}`);
    if (dto.km !== undefined) sets.push(Prisma.sql`km = ${dto.km}`);
    if (dto.nextServiceKm !== undefined) sets.push(Prisma.sql`next_service_km = ${dto.nextServiceKm}`);
    if (dto.isActive !== undefined) sets.push(Prisma.sql`is_active = ${dto.isActive}`);
    if (!sets.length) return { ok: true };
    sets.push(Prisma.sql`updated_at = now()`);
    const n = await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE service_equipments SET ${Prisma.join(sets, ', ')} WHERE id = ${id}::uuid`));
    if (!n) throw new NotFoundException('Equipamento não encontrado.');
    return { ok: true };
  }

  /** Nº de ordens de serviço vindas da LOJA ONLINE ainda por tratar (status OPEN). */
  async pendingOnline(schema: string, storeId?: string | null): Promise<number> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM service_orders WHERE source = 'ONLINE' AND status = 'OPEN' AND received_at IS NULL AND ${inStore(Prisma.sql`store_id`, storeId)}`));
    return rows[0]?.n ?? 0;
  }

  async get(schema: string, id: string, w: Pick<Worker, 'storeId'>) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const o = await tx.$queryRaw<(Record<string, unknown> & { store_id: string | null; status: string; invoice_id: string | null })[]>(Prisma.sql`SELECT o.*, i.number AS invoice_number FROM service_orders o LEFT JOIN invoices i ON i.id = o.invoice_id WHERE o.id = ${id}::uuid`);
      if (!o[0]) throw new NotFoundException('Ordem de serviço não encontrada.');
      assertInStore(o[0].store_id, w, 'Esta OS');
      const items = await tx.$queryRaw(Prisma.sql`SELECT i.id, i.kind, i.product_code, i.description, i.unit_price, i.quantity, i.iva_code, i.created_at, p.stock_qty AS in_stock
        FROM service_order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ${id}::uuid ORDER BY i.created_at`);
      return { order: { ...o[0], next: o[0].invoice_id ? [] : NEXT[o[0].status] ?? [] }, items };
    });
  }

  /**
   * Fatura a OS (documento fiscal AGT) e marca-a ENTREGUE. As peças saem do stock com o preço do orçamento (se o preço do produto
   * mudou entretanto, o cliente paga o que lhe foi dito); a mão-de-obra sai como linha livre com o IVA escolhido. O pagamento é o
   * verdadeiro. Uma OS entregue por cobrar também se fatura aqui.
   */
  async invoice(schema: string, orderId: string, w: Worker, pay: VerticalPayDto) {
    const { o, items } = await this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lock(tx, orderId, w);
      if (o.invoice_id) throw new BadRequestException('Esta ordem de serviço já foi faturada.');
      if (o.status === 'CANCELLED') throw new BadRequestException('OS cancelada — não se fatura.');
      const items = await tx.$queryRaw<{ product_code: string | null; description: string; unit_price: string; quantity: string; iva_code: string | null; p_iva: string | null }[]>(Prisma.sql`
        SELECT i.product_code, i.description, i.unit_price, i.quantity, i.iva_code, p.iva_code AS p_iva FROM service_order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ${orderId}::uuid ORDER BY i.created_at`);
      if (!items.length) throw new BadRequestException('A OS não tem itens para faturar.');
      return { o, items };
    });
    const lines = items.map((it) => (it.product_code && it.p_iva ? productLine(it.product_code, Number(it.unit_price), it.p_iva, Number(it.quantity)) : serviceLine(it.description, Number(it.unit_price), Number(it.quantity), it.iva_code ?? 'NOR')));
    // Duas pessoas a faturar ao mesmo tempo emitiam duas faturas (e baixavam as peças a dobrar): chave fixa por OS.
    const inv = await this.billing.bill(schema, { ...w, storeId: o.store_id ?? w.storeId }, { source: 'SERVICE_ORDER', id: orderId, already: 'Esta ordem de serviço já foi faturada.' }, lines, { ...pay, customerId: pay.customerId ?? o.customer_id ?? undefined }, { onIssued: async (tx, inv) => {
      const n = await tx.$executeRaw(Prisma.sql`
      UPDATE service_orders SET invoice_id = ${inv.id}::uuid, status = 'DELIVERED', delivered_at = COALESCE(delivered_at, now()), waived_reason = NULL, updated_at = now(),
        customer_id = COALESCE(${pay.customerId ?? null}::uuid, customer_id),
        warranty_until = CASE WHEN warranty_days > 0 THEN (COALESCE(delivered_at, now())::date + warranty_days) ELSE warranty_until END
      WHERE id = ${orderId}::uuid AND invoice_id IS NULL`);
      if (!n) throw new BadRequestException('Esta ordem de serviço já foi faturada.');
      await assertSameItems(tx, Prisma.sql`service_order_items WHERE order_id = ${orderId}::uuid`, items);
    } });
    return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, fiscal: inv.fiscal };
  }

  private async recompute(tx: Prisma.TransactionClient, id: string) {
    await tx.$executeRaw(Prisma.sql`UPDATE service_orders SET total = COALESCE(
      (SELECT SUM(ROUND(unit_price * quantity, 2)) FROM service_order_items WHERE order_id = ${id}::uuid), 0), updated_at = now()
      WHERE id = ${id}::uuid`);
  }

  async addItem(
    schema: string,
    orderId: string,
    dto: { kind?: string; productCode?: string; description?: string; unitPrice?: number; quantity?: number; ivaCode?: string },
    w: Worker,
  ) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const ord = await this.lock(tx, orderId, w); assertEditable(ord);
      const qty = dto.quantity && dto.quantity > 0 ? dto.quantity : 1;
      let kind = ['LABOR', 'SERVICE', 'PART'].includes((dto.kind ?? '').toUpperCase()) ? dto.kind!.toUpperCase() : 'SERVICE';
      let description = dto.description?.trim() || '';
      let price = dto.unitPrice ?? 0;
      let productId: string | null = null;
      let productCode: string | null = null;
      // Peça sem stock suficiente → sinaliza para reposição/compra (o gestor usa a
      // sugestão automática já existente em Inventário → Reposição). Só um aviso;
      // não bloqueia (a oficina pode registar a peça e comprá-la a seguir).
      let lowStock = false; let lowStockName: string | null = null; let inStock = 0;
      if (dto.productCode) {
        // Peça do stock: busca preço c/ IVA, descrição e existência do produto.
        const p = await tx.$queryRaw<{ id: string; name: string; unit_price: string; iva_code: string; stock_qty: string }[]>(
          Prisma.sql`SELECT id, name, unit_price, iva_code, stock_qty FROM products WHERE code = ${dto.productCode} AND is_active = TRUE LIMIT 1`);
        if (!p[0]) throw new NotFoundException('Peça/produto não encontrado.');
        productId = p[0].id; productCode = dto.productCode; kind = 'PART';
        description = description || p[0].name;
        price = grossOf(p[0].unit_price, p[0].iva_code);
        inStock = Number(p[0].stock_qty);
        // A mesma peça outra vez soma à linha que já existe.
        const same = await tx.$queryRaw<{ id: string; quantity: string }[]>(Prisma.sql`UPDATE service_order_items SET quantity = quantity + ${qty} WHERE id = (
          SELECT id FROM service_order_items WHERE order_id = ${orderId}::uuid AND product_id = ${productId}::uuid AND unit_price = ${price} AND description = ${description} ORDER BY created_at LIMIT 1) RETURNING id, quantity`);
        if (inStock < Number(same[0]?.quantity ?? qty)) { lowStock = true; lowStockName = p[0].name; }
        if (same[0]) { await this.recompute(tx, orderId); return { ok: true, lowStock, lowStockName, inStock }; }
      }
      if (!description) throw new BadRequestException('Indique a descrição do item.');
      await tx.$executeRaw(Prisma.sql`INSERT INTO service_order_items (order_id, kind, product_id, product_code, description, unit_price, quantity, iva_code, created_by)
        VALUES (${orderId}::uuid, ${kind}, ${productId}::uuid, ${productCode}, ${description}, ${price}, ${qty}, ${productCode ? null : dto.ivaCode && dto.ivaCode in IVA_RATE ? dto.ivaCode : 'NOR'}, ${w.id}::uuid)`);
      await this.recompute(tx, orderId);
      return { ok: true, lowStock, lowStockName, inStock };
    });
  }

  private async itemOf(tx: Prisma.TransactionClient, itemId: string, w: Worker) {
    const it = (await tx.$queryRaw<{ order_id: string; product_code: string | null; description: string; quantity: string; unit_price: string }[]>(Prisma.sql`SELECT order_id, product_code, description, quantity, unit_price FROM service_order_items WHERE id = ${itemId}::uuid`))[0];
    if (!it) return null;
    const o = await this.lock(tx, it.order_id, w); assertEditable(o); return { it, o };
  }

  /** Corrigir a quantidade ou o preço de uma linha (o preço das peças vem do produto). */
  async updateItem(schema: string, itemId: string, dto: { quantity?: number; unitPrice?: number }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const found = await this.itemOf(tx, itemId, w); if (!found) throw new NotFoundException('Item não encontrado.');
      await tx.$executeRaw(Prisma.sql`UPDATE service_order_items SET quantity = COALESCE(${dto.quantity ?? null}::numeric, quantity), unit_price = CASE WHEN product_code IS NULL THEN COALESCE(${dto.unitPrice ?? null}::numeric, unit_price) ELSE unit_price END WHERE id = ${itemId}::uuid`);
      await this.recompute(tx, found.o.id);
      // Mudar a quantidade ou o preço depois de aprovado também mexe no que o cliente aceitou (ver removeItem).
      if (found.o.quote_approved_at) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'SERVICE_ITEM_CHANGED', entity: 'service_order', entityId: found.o.id, details: { number: found.o.number, item: found.it.description, before: { quantity: Number(found.it.quantity), unitPrice: Number(found.it.unit_price) }, after: { quantity: dto.quantity ?? Number(found.it.quantity), unitPrice: found.it.product_code ? Number(found.it.unit_price) : dto.unitPrice ?? Number(found.it.unit_price) } } });
      return { ok: true };
    });
  }

  async removeItem(schema: string, itemId: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const found = await this.itemOf(tx, itemId, w); if (!found) return { ok: true };
      await tx.$executeRaw(Prisma.sql`DELETE FROM service_order_items WHERE id = ${itemId}::uuid`);
      await this.recompute(tx, found.o.id);
      // Depois de aprovado pelo cliente, tirar um item é mexer no que ele aceitou: fica registado.
      if (found.o.quote_approved_at) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'SERVICE_ITEM_REMOVED', entity: 'service_order', entityId: found.o.id, details: { number: found.o.number, item: found.it.description, quantity: Number(found.it.quantity), unitPrice: Number(found.it.unit_price) } });
      return { ok: true };
    });
  }

  /**
   * Muda o estado por um caminho que faz sentido, com as datas de cada passo. Entregar sem faturar uma OS com valor é dar
   * dinheiro: só a gerência, com o motivo escrito (garantia, oferta), ou fica marcada como «entregue por cobrar».
   */
  private async move(tx: Prisma.TransactionClient, o: Order, status: string, w: Worker, x: { reason?: string; approvedBy?: string; unpaid?: boolean } = {}): Promise<void> {
    if (o.status === status) return;
    // Faturada = fechada (reabrir deixava a OS diferente da fatura); entregar faz-se ao faturar.
    if (o.invoice_id) throw new BadRequestException('OS já faturada — o estado já não pode ser alterado.');
    if (o.status === 'CANCELLED') throw new BadRequestException('OS cancelada — crie uma nova.');
    if (!(NEXT[o.status] ?? []).includes(status)) throw new BadRequestException(o.status === 'QUOTED' ? 'O orçamento ainda não foi aprovado pelo cliente.' : `Uma OS ${LABEL[o.status]} não passa a ${LABEL[status]}.`);
    const total = Number(o.total), why = (x.reason ?? '').trim(), manager = roleHasAtLeast(w.role as Role, Role.STORE_MANAGER); let waived: string | null = null;
    if (status === 'QUOTED' && total <= 0) throw new BadRequestException('Junte as peças e a mão-de-obra antes de apresentar o orçamento.');
    if (status === 'DELIVERED' && total > 0 && !x.unpaid) {
      if (!manager) throw new ForbiddenException('Esta OS tem valor a cobrar: fature-a para a entregar. Só a gerência entrega sem faturar.');
      if (why.length < 3) throw new BadRequestException('Indique porque se entrega sem faturar (ex.: garantia).');
      waived = why;
    }
    if (status === 'CANCELLED' && ['IN_PROGRESS', 'READY'].includes(o.status) && why.length < 3) throw new BadRequestException('O trabalho já começou: indique o motivo do cancelamento.');
    await tx.$executeRaw(Prisma.sql`UPDATE service_orders SET status = ${status}, updated_at = now(), waived_reason = ${waived},
      quoted_at = CASE WHEN ${status} = 'QUOTED' THEN now() ELSE quoted_at END, quote_refused_at = CASE WHEN ${status} IN ('QUOTED','APPROVED') THEN NULL ELSE quote_refused_at END,
      quote_approved_at = CASE WHEN ${status} = 'APPROVED' THEN COALESCE(quote_approved_at, now()) WHEN ${status} IN ('OPEN','QUOTED') THEN NULL ELSE quote_approved_at END,
      quote_approved_by = CASE WHEN ${status} = 'APPROVED' THEN COALESCE(quote_approved_by, ${x.approvedBy ?? w.name}) WHEN ${status} IN ('OPEN','QUOTED') THEN NULL ELSE quote_approved_by END,
      quote_total = CASE WHEN ${status} = 'APPROVED' THEN COALESCE(quote_total, total) WHEN ${status} IN ('OPEN','QUOTED') THEN NULL ELSE quote_total END,
      work_started_at = CASE WHEN ${status} = 'IN_PROGRESS' THEN (CASE WHEN status = 'READY' THEN now() ELSE COALESCE(work_started_at, now()) END) ELSE work_started_at END,
      actual_minutes = CASE WHEN status = 'IN_PROGRESS' AND ${status} IN ('READY','DELIVERED') AND work_started_at IS NOT NULL
        THEN COALESCE(actual_minutes, 0) + GREATEST(1, ROUND(EXTRACT(EPOCH FROM (now() - work_started_at)) / 60))::int ELSE actual_minutes END,
      ready_at = CASE WHEN ${status} = 'READY' THEN now() ELSE ready_at END,
      delivered_at = CASE WHEN ${status} = 'DELIVERED' THEN now() WHEN status = 'DELIVERED' THEN NULL ELSE delivered_at END,
      cancel_reason = CASE WHEN ${status} = 'CANCELLED' THEN ${why || null} ELSE cancel_reason END,
      warranty_until = CASE WHEN ${status} = 'DELIVERED' AND warranty_days > 0 THEN (now()::date + warranty_days) WHEN status = 'DELIVERED' THEN NULL ELSE warranty_until END
      WHERE id = ${o.id}::uuid`);
    if (['CANCELLED', 'DELIVERED'].includes(status) || o.status === 'DELIVERED') await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: status === 'DELIVERED' ? (waived ? 'SERVICE_DELIVERED_FREE' : 'SERVICE_DELIVERED_UNPAID') : status === 'CANCELLED' ? 'SERVICE_CANCELLED' : 'SERVICE_REOPENED',
      entity: 'service_order', entityId: o.id, details: { number: o.number, from: o.status, total, reason: why || null } });
  }

  async setStatus(schema: string, id: string, status: string, w: Worker, x: { reason?: string; unpaid?: boolean } = {}) {
    if (!STATUSES.includes(status)) throw new BadRequestException('Estado inválido.');
    await this.prisma.runInTenant(schema, async (tx) => this.move(tx, await this.lock(tx, id, w), status, w, x));
    return { ok: true };
  }

  async update(schema: string, id: string, dto: { diagnosis?: string; assignedTo?: string; notes?: string; warrantyDays?: number; customerId?: string; customerName?: string; customerPhone?: string; equipmentLabel?: string; equipmentRef?: string; problem?: string }, w: Worker) {
    const sets: Prisma.Sql[] = [];
    if (dto.diagnosis !== undefined) sets.push(Prisma.sql`diagnosis = ${dto.diagnosis}`);
    if (dto.assignedTo !== undefined) sets.push(Prisma.sql`assigned_to = ${dto.assignedTo}`);
    if (dto.notes !== undefined) sets.push(Prisma.sql`notes = ${dto.notes}`);
    if (dto.warrantyDays !== undefined && [0, 90, 180, 365].includes(dto.warrantyDays)) sets.push(Prisma.sql`warranty_days = ${dto.warrantyDays}, warranty_until = CASE WHEN delivered_at IS NOT NULL AND ${dto.warrantyDays} > 0 THEN delivered_at::date + ${dto.warrantyDays} ELSE NULL END`);
    if (dto.customerId) sets.push(Prisma.sql`customer_id = ${dto.customerId}::uuid`);
    for (const [c, v] of [[Prisma.sql`customer_name`, dto.customerName], [Prisma.sql`customer_phone`, dto.customerPhone], [Prisma.sql`equipment_label`, dto.equipmentLabel], [Prisma.sql`equipment_ref`, dto.equipmentRef], [Prisma.sql`problem`, dto.problem]] as const) if (v !== undefined) sets.push(Prisma.sql`${c} = ${v.trim() || null}`);
    if (!sets.length) return { ok: true };
    sets.push(Prisma.sql`updated_at = now()`);
    await this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lock(tx, id, w); if (o.status === 'CANCELLED') throw new BadRequestException('OS cancelada — crie uma nova.');
      await tx.$executeRaw(Prisma.sql`UPDATE service_orders SET ${Prisma.join(sets, ', ')} WHERE id = ${id}::uuid`);
    });
    return { ok: true };
  }

  // ── MECÂNICA (oficina auto) ────────────────────────────────────────────────
  /**
   * Receção do veículo: quilometragem, nível de combustível, estado, checklist,
   * fotos, assinatura do cliente, tempo estimado e marcação. Tudo aditivo sobre a
   * OS. Se houver equipamento ligado e KM, atualiza também o KM da viatura.
   */
  async receiveVehicle(schema: string, id: string, dto: {
    kmIn?: number; fuelLevel?: string; vehicleState?: string;
    checklist?: unknown[]; photos?: unknown[]; signature?: string;
    estMinutes?: number; scheduledAt?: string | null;
    imei?: string; unlockCode?: string;
  }, w: Worker) {
    const sched = scheduleOf(dto.scheduledAt);
    return this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lock(tx, id, w); if (o.status === 'CANCELLED') throw new BadRequestException('OS cancelada — crie uma nova.');
      await tx.$executeRaw(Prisma.sql`
        UPDATE service_orders SET
          km_in         = COALESCE(${dto.kmIn ?? null}, km_in),
          fuel_level    = COALESCE(${dto.fuelLevel ?? null}, fuel_level),
          vehicle_state = COALESCE(${dto.vehicleState ?? null}, vehicle_state),
          checklist     = COALESCE(${dto.checklist ? JSON.stringify(dto.checklist) : null}::jsonb, checklist),
          photos        = COALESCE(${dto.photos ? JSON.stringify(dto.photos) : null}::jsonb, photos),
          signature     = COALESCE(${dto.signature ?? null}, signature),
          est_minutes   = COALESCE(${dto.estMinutes ?? null}, est_minutes),
          imei          = COALESCE(${dto.imei ?? null}, imei),
          unlock_code   = COALESCE(${dto.unlockCode ?? null}, unlock_code),
          scheduled_at  = ${sched === undefined ? Prisma.sql`scheduled_at` : Prisma.sql`${sched}`},
          received_at   = COALESCE(received_at, now()),
          updated_at    = now()
        WHERE id = ${id}::uuid`);
      // Propaga o KM para a ficha da viatura (histórico de quilometragem).
      if (dto.kmIn != null && o.equipment_id) {
        await tx.$executeRaw(Prisma.sql`UPDATE service_equipments SET km = GREATEST(COALESCE(km, 0), ${dto.kmIn}), updated_at = now() WHERE id = ${o.equipment_id}::uuid`);
      }
      return { ok: true };
    });
  }

  /** Aprovação do orçamento pelo cliente (ao balcão ou por telefone) → estado APPROVED, com quem e quando. */
  approveQuote(schema: string, id: string, w: Worker, approvedBy?: string) {
    return this.prisma.runInTenant(schema, async (tx) => { await this.move(tx, await this.lock(tx, id, w), 'APPROVED', w, { approvedBy: approvedBy?.trim() || w.name }); return { ok: true }; });
  }
  /** Início do trabalho: liga o cronómetro (work_started_at) e põe EM CURSO. */
  startWork(schema: string, id: string, w: Worker) { return this.setStatus(schema, id, 'IN_PROGRESS', w); }
  /** Fim do trabalho: calcula o tempo realizado (min) e marca PRONTA. */
  finishWork(schema: string, id: string, w: Worker) { return this.setStatus(schema, id, 'READY', w); }

  /** Agenda/marcação da OS (data-hora de Luanda). Vazio → remove a marcação. */
  async setSchedule(schema: string, id: string, scheduledAt: string | null | undefined, w: Worker) {
    const at = scheduleOf(scheduledAt ?? null) ?? null;
    await this.prisma.runInTenant(schema, async (tx) => { const o = await this.lock(tx, id, w); assertEditable(o); await tx.$executeRaw(Prisma.sql`UPDATE service_orders SET scheduled_at = ${at}, updated_at = now() WHERE id = ${id}::uuid`); });
    return { ok: true };
  }

  /**
   * PORTAL DO CLIENTE — rastreio público do reparo por token (sem autenticação).
   * Devolve APENAS um subconjunto seguro: nunca IMEI, código de desbloqueio,
   * fotos, assinatura, telefone ou dados do cliente. O token é não-adivinhável.
   */
  async trackByToken(schema: string, token: string) {
    if (!token || token.length < 8) throw new NotFoundException('Ordem não encontrada.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; number: string; status: string; equipment_type: string | null; equipment_label: string | null;
        problem: string | null; diagnosis: string | null; assigned_to: string | null; total: string;
        received_at: Date | null; quote_approved_at: Date | null; quote_refused_at: Date | null; work_started_at: Date | null; ready_at: Date | null;
        delivered_at: Date | null; created_at: Date; est_minutes: number | null; actual_minutes: number | null;
        warranty_days: number | null; warranty_until: Date | null; scheduled_at: Date | null;
      }[]>(Prisma.sql`
        SELECT id, number, status, equipment_type, equipment_label, problem, diagnosis, assigned_to, total,
               received_at, quote_approved_at, quote_refused_at, work_started_at, ready_at, delivered_at, created_at,
               est_minutes, actual_minutes, warranty_days, warranty_until, scheduled_at
        FROM service_orders WHERE track_token = ${token} LIMIT 1`);
      const o = rows[0];
      if (!o) throw new NotFoundException('Ordem não encontrada.');
      // O orçamento (peças, mão-de-obra e preços) só se mostra depois de apresentado.
      const shown = o.status !== 'OPEN' && o.status !== 'CANCELLED';
      const items = shown ? await tx.$queryRaw<{ description: string; quantity: string; unit_price: string }[]>(Prisma.sql`SELECT description, quantity, unit_price FROM service_order_items WHERE order_id = ${o.id}::uuid ORDER BY created_at`) : [];
      return {
        number: o.number, status: o.status,
        equipmentType: o.equipment_type, equipment: o.equipment_label, problem: o.problem, diagnosis: shown ? o.diagnosis : null,
        technician: o.assigned_to, total: shown ? Number(o.total) : 0, items: items.map((i) => ({ description: i.description, quantity: Number(i.quantity), total: Math.round(Number(i.unit_price) * Number(i.quantity) * 100) / 100 })),
        createdAt: o.created_at, receivedAt: o.received_at, quoteApprovedAt: o.quote_approved_at, quoteRefusedAt: o.quote_refused_at,
        workStartedAt: o.work_started_at, readyAt: o.ready_at, deliveredAt: o.delivered_at, scheduledAt: o.scheduled_at,
        estMinutes: o.est_minutes, actualMinutes: o.actual_minutes,
        warrantyDays: o.warranty_days, warrantyUntil: o.warranty_until,
      };
    });
  }

  /**
   * O CLIENTE RESPONDE AO ORÇAMENTO na página de acompanhamento (o código da página é a chave: só quem tem a folha o conhece).
   * Só vale para o orçamento que ele está a ver: se a oficina mudou o total entretanto, tem de o ver outra vez.
   */
  async answerQuote(schema: string, token: string, approve: boolean, total: number): Promise<{ id: string; number: string; customer: string | null; equipment: string | null; total: number; news: boolean }> {
    if (!token || token.length < 8) throw new NotFoundException('Ordem não encontrada.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const id = (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM service_orders WHERE track_token = ${token} LIMIT 1`))[0]?.id;
      if (!id) throw new NotFoundException('Ordem não encontrada.');
      const o = await this.lock(tx, id, { storeId: null });
      if (o.status !== 'QUOTED') throw new BadRequestException('Este orçamento já não está à espera de resposta.');
      if (Math.abs(Number(o.total) - total) > 0.01) throw new BadRequestException('A oficina alterou o orçamento. Veja o novo valor e responda outra vez.');
      let news = true; // recusar outra vez o que já estava recusado não é novidade: não volta a avisar a oficina
      if (approve) await this.move(tx, o, 'APPROVED', { id: null, name: 'Cliente (online)', storeId: null }, { approvedBy: `${o.customer_name ?? 'Cliente'} (online)` });
      else news = (await tx.$executeRaw(Prisma.sql`UPDATE service_orders SET quote_refused_at = now(), updated_at = now() WHERE id = ${id}::uuid AND quote_refused_at IS NULL`)) > 0;
      return { id, number: o.number, customer: o.customer_name, equipment: o.equipment_label, total: Number(o.total), news };
    });
  }

  /** Agenda: OS com marcação futura/hoje (para o calendário da oficina). */
  async agenda(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw(Prisma.sql`
      SELECT id, number, customer_name, equipment_label, equipment_ref, status, scheduled_at, assigned_to
      FROM service_orders
      WHERE scheduled_at IS NOT NULL AND status NOT IN ('DELIVERED', 'CANCELLED') AND ${inStore(Prisma.sql`store_id`, storeId)}
      ORDER BY scheduled_at ASC LIMIT 200`));
  }
}
