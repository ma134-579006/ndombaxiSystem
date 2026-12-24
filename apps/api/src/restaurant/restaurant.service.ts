import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { round2 } from '@nexus/agt-xml';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../erp/stock.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { luandaDate } from '../common/luanda-date';
import { NET_SALES } from '../common/net-sales';
import { assertInStore, inStore, type Worker } from '../common/vertical-scope';
import type { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { InvoiceService } from '../pos/invoice.service';
import { grossOf, productLine, VerticalBillingService } from '../pos/vertical-billing.service';

export interface TableRow {
  id: string; code: string; name: string; area: string | null; seats: number;
  is_active: boolean; sort_order: number;
}

/** Categorias de BAR (não vão para a cozinha): bebidas, cervejas, sumos, vinhos, águas, cafés… */
export function isBarCategory(name: string | null | undefined): boolean {
  return !!name && /bebida|bar|^bar|drink|cervej|sumo|vinho|água|agua|refriger|refresco|cocktail|whisk|licor|café|cafe/i.test(name);
}

interface OrderLock { id: string; status: string; invoice_id: string | null; table_id: string | null; table_name: string | null; customer_name: string | null; guests: number; total: string; store_id: string | null; billing: boolean }
interface DishItem { id: string; name: string; gross: number; zone: 'KITCHEN' | 'BAR' }

@Injectable()
export class RestaurantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditService,
    private readonly invoices: InvoiceService,
    private readonly billing: VerticalBillingService,
  ) {}

  /** A coluna prep_zone (zona cozinha/bar por categoria) já existe neste schema? */
  private async hasZoneCol(tx: Prisma.TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_categories') AND attname = 'prep_zone' AND NOT attisdropped`,
    );
    return (rows[0]?.n ?? 0) > 0;
  }

  /** Zonas de preparação: cada categoria vai para a COZINHA ou para o BAR. */
  async listZones(schema: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const zoneExpr = (await this.hasZoneCol(tx)) ? Prisma.sql`prep_zone` : Prisma.sql`NULL::text`;
      const rows = await tx.$queryRaw<{ id: string; name: string; prep_zone: string | null }[]>(
        Prisma.sql`SELECT id, name, ${zoneExpr} AS prep_zone FROM product_categories WHERE is_active = TRUE ORDER BY name`);
      return rows.map((r) => ({ ...r, effective: r.prep_zone ?? (isBarCategory(r.name) ? 'BAR' : 'KITCHEN') }));
    });
  }

  async setZone(schema: string, categoryId: string, zone: 'KITCHEN' | 'BAR' | null) {
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasZoneCol(tx))) throw new BadRequestException('Atualização da base de dados pendente — tente dentro de instantes.');
      await tx.$executeRaw(Prisma.sql`UPDATE product_categories SET prep_zone = ${zone}, updated_at = now() WHERE id = ${categoryId}::uuid`);
      return { ok: true };
    });
  }

  private async hasWasteCol(tx: Prisma.TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_recipes') AND attname = 'waste_pct' AND NOT attisdropped`,
    );
    return (rows[0]?.n ?? 0) > 0;
  }

  // ── Mesas ──────────────────────────────────────────────────
  /**
   * DISPONIBILIDADE dos produtos de PRODUÇÃO (🟢 Livre / 🟡 Ocupado / 🔴 Esgotado).
   * Derivada (sem novas tabelas): Livre = há produção pronta (stock das fornadas);
   * Ocupado = há produção em andamento (itens em cozinha PENDING/PREPARING);
   * Esgotado = sem produção pronta nem em curso. Guardado por to_regclass —
   * tenants sem restaurant_orders só olham ao stock.
   */
  async productionAvailability(schema: string): Promise<{ id: string; name: string; stock: number; inProduction: number; status: 'FREE' | 'BUSY' | 'OUT' }[]> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const reg = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('restaurant_order_items')::text AS r`);
      const inProdExpr = reg[0]?.r
        ? Prisma.sql`COALESCE((SELECT SUM(oi.quantity)::float8 FROM restaurant_order_items oi
                       JOIN restaurant_orders o ON o.id = oi.order_id
                       WHERE oi.product_id = p.id AND o.status = 'OPEN' AND oi.kitchen_status IN ('PENDING','PREPARING')), 0)`
        : Prisma.sql`0`;
      const rows = await tx.$queryRaw<{ id: string; name: string; stock: string; in_production: string }[]>(Prisma.sql`
        SELECT p.id, p.name, p.stock_qty AS stock, ${inProdExpr} AS in_production
        FROM products p WHERE p.is_active = TRUE AND p.is_production = TRUE
        ORDER BY p.name`);
      return rows.map((r) => {
        const stock = Number(r.stock); const inProduction = Number(r.in_production);
        const status: 'FREE' | 'BUSY' | 'OUT' = stock > 0 ? 'FREE' : inProduction > 0 ? 'BUSY' : 'OUT';
        return { id: r.id, name: r.name, stock, inProduction, status };
      });
    });
  }

  /**
   * RELATÓRIO comercial vs PRODUÇÃO (fatia 7 do roadmap): vendas faturadas do
   * período separadas em produtos de produção (fabricados — is_production) e
   * comerciais (revenda). Só LEITURA sobre invoices/invoice_items; margem =
   * preço − custo unitário congelado na venda (unit_cost da linha). As devoluções
   * (notas de crédito) descontam, como em todos os outros relatórios.
   */
  async salesReport(schema: string, days: number, storeId?: string | null) {
    const d = Math.max(1, Math.min(365, Math.floor(days) || 1));
    return this.prisma.runInTenant(schema, async (tx) => {
      const groups = await tx.$queryRaw<{
        production: boolean; revenue: number; qty: number; cost: number; lines: number;
      }[]>(Prisma.sql`
        SELECT COALESCE(p.is_production, FALSE) AS production,
               COALESCE(SUM(ii.gross_amount * (CASE WHEN s.sale = 1 THEN 1 ELSE -1 END)), 0)::float8 AS revenue,
               COALESCE(SUM(ii.quantity * (CASE WHEN s.sale = 1 THEN 1 ELSE -1 END)), 0)::float8 AS qty,
               COALESCE(SUM(ii.unit_cost * ii.quantity * (CASE WHEN s.sale = 1 THEN 1 ELSE -1 END)), 0)::float8 AS cost,
               COUNT(*) FILTER (WHERE s.sale = 1)::int AS lines
        FROM ${NET_SALES} s JOIN invoice_items ii ON ii.invoice_id = s.id
        LEFT JOIN products p ON p.id = ii.product_id
        WHERE s.invoice_date >= CURRENT_DATE - (${d - 1} * INTERVAL '1 day') AND ${inStore(Prisma.sql`s.store_id`, storeId)}
        GROUP BY 1`);
      const top = await tx.$queryRaw<{
        production: boolean; description: string; qty: number; revenue: number;
      }[]>(Prisma.sql`
        SELECT COALESCE(p.is_production, FALSE) AS production, ii.description,
               COALESCE(SUM(ii.quantity * (CASE WHEN s.sale = 1 THEN 1 ELSE -1 END)), 0)::float8 AS qty,
               COALESCE(SUM(ii.gross_amount * (CASE WHEN s.sale = 1 THEN 1 ELSE -1 END)), 0)::float8 AS revenue
        FROM ${NET_SALES} s JOIN invoice_items ii ON ii.invoice_id = s.id
        LEFT JOIN products p ON p.id = ii.product_id
        WHERE s.invoice_date >= CURRENT_DATE - (${d - 1} * INTERVAL '1 day') AND ${inStore(Prisma.sql`s.store_id`, storeId)}
        GROUP BY 1, 2 ORDER BY 4 DESC`);
      const shape = (production: boolean) => {
        const g = groups.find((x) => x.production === production);
        const revenue = g?.revenue ?? 0; const cost = g?.cost ?? 0;
        return {
          revenue: Math.round(revenue * 100) / 100,
          qty: g?.qty ?? 0,
          lines: g?.lines ?? 0,
          cost: Math.round(cost * 100) / 100,
          margin: Math.round((revenue - cost) * 100) / 100,
          marginPct: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 100) : 0,
          top: top.filter((t) => t.production === production).slice(0, 8)
            .map((t) => ({ description: t.description, qty: t.qty, revenue: Math.round(t.revenue * 100) / 100 })),
        };
      };
      return { days: d, commercial: shape(false), production: shape(true) };
    });
  }

  listTables(schema: string, storeId?: string | null): Promise<TableRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<TableRow[]>(Prisma.sql`SELECT id, code, name, area, seats, is_active, sort_order
        FROM restaurant_tables WHERE is_active = TRUE AND ${inStore(Prisma.sql`store_id`, storeId)} ORDER BY sort_order, name`),
    );
  }

  async createTable(schema: string, input: { code?: string; name: string; area?: string; seats?: number }, storeId?: string | null): Promise<TableRow> {
    const name = input.name.trim();
    if (!name) throw new BadRequestException('Indique o nome da mesa.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const same = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM restaurant_tables WHERE is_active = TRUE AND lower(name) = lower(${name}) AND ${inStore(Prisma.sql`store_id`, storeId)} LIMIT 1`);
      if (same[0]) throw new BadRequestException(`Já existe uma mesa com o nome «${name}».`);
      const rows = await tx.$queryRaw<TableRow[]>(Prisma.sql`INSERT INTO restaurant_tables (code, name, area, seats, store_id)
        VALUES (${input.code?.trim() || name}, ${name}, ${input.area?.trim() || null}, ${input.seats ?? 4}, ${storeId ?? null}::uuid)
        RETURNING id, code, name, area, seats, is_active, sort_order`);
      return rows[0];
    });
  }

  async removeTable(schema: string, id: string, w: Pick<Worker, 'storeId'>): Promise<{ ok: true }> {
    await this.prisma.runInTenant(schema, async (tx) => {
      const t = await tx.$queryRaw<{ name: string; store_id: string | null }[]>(Prisma.sql`SELECT name, store_id FROM restaurant_tables WHERE id = ${id}::uuid FOR UPDATE`);
      if (!t[0]) throw new NotFoundException('Mesa não encontrada.');
      assertInStore(t[0].store_id, w, 'Esta mesa');
      // A comanda ficava aberta numa mesa que já não aparecia no mapa: ninguém a cobrava.
      const open = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM restaurant_orders WHERE table_id = ${id}::uuid AND status = 'OPEN' LIMIT 1`);
      if (open[0]) throw new BadRequestException(`A ${t[0].name} tem uma comanda aberta: feche-a ou transfira-a primeiro.`);
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_tables SET is_active = FALSE WHERE id = ${id}::uuid`);
    });
    return { ok: true };
  }

  // ── Comandas (orders) ──────────────────────────────────────
  /** Mesas + a comanda OPEN de cada uma (se houver) — para o "mapa de mesas". */
  async tableMap(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT t.id, t.code, t.name, t.area, t.seats,
          o.id AS order_id, o.total AS order_total, o.guests, o.opened_at_label,
          o.created_at AS opened_at
        FROM restaurant_tables t
        LEFT JOIN LATERAL (
          SELECT id, total, guests, created_at, to_char(created_at, 'HH24:MI') AS opened_at_label
          FROM restaurant_orders WHERE table_id = t.id AND status = 'OPEN'
          ORDER BY created_at DESC LIMIT 1
        ) o ON TRUE
        WHERE t.is_active = TRUE AND ${inStore(Prisma.sql`t.store_id`, storeId)} ORDER BY t.sort_order, t.name`),
    );
  }

  /** Bloqueia a comanda para a alterar e confirma a loja. `editable`: tem de estar aberta e fora de uma faturação em curso. */
  private async lockOrder(tx: Prisma.TransactionClient, orderId: string, w: Pick<Worker, 'storeId'>, editable = true): Promise<OrderLock> {
    const o = (await tx.$queryRaw<OrderLock[]>(Prisma.sql`SELECT id, status, invoice_id, table_id, table_name, customer_name, guests, total, store_id,
        (billing_at IS NOT NULL AND billing_at > now() - interval '2 minutes') AS billing FROM restaurant_orders WHERE id = ${orderId}::uuid FOR UPDATE`))[0];
    if (!o) throw new NotFoundException('Comanda não encontrada.');
    assertInStore(o.store_id, w, 'Esta comanda');
    if (editable && o.invoice_id) throw new BadRequestException('Esta comanda já foi faturada.');
    if (editable && o.status !== 'OPEN') throw new BadRequestException(o.status === 'CANCELLED' ? 'A comanda foi cancelada.' : 'A comanda já não está aberta.');
    // Um artigo lançado enquanto a fatura saía ficava numa comanda fechada, sem ser cobrado.
    if (editable && o.billing) throw new ConflictException('A conta está a ser faturada. Tente dentro de instantes.');
    return o;
  }

  async openOrder(schema: string, tableId: string, w: Worker, guests = 1, customerName?: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      // FOR UPDATE na mesa: aberturas em simultâneo criavam várias comandas OPEN na mesma mesa.
      const t = await tx.$queryRaw<{ name: string; is_active: boolean; store_id: string | null }[]>(Prisma.sql`SELECT name, is_active, store_id FROM restaurant_tables WHERE id = ${tableId}::uuid FOR UPDATE`);
      if (!t[0]) throw new NotFoundException('Mesa não encontrada.');
      if (!t[0].is_active) throw new BadRequestException('Mesa desativada.');
      assertInStore(t[0].store_id, w, 'Esta mesa');
      const existing = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM restaurant_orders WHERE table_id = ${tableId}::uuid AND status = 'OPEN' LIMIT 1`);
      if (existing[0]) return existing[0]; // já tem comanda aberta → devolve-a
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO restaurant_orders (table_id, table_name, guests, customer_name, opened_by, opened_by_name, store_id)
        VALUES (${tableId}::uuid, ${t[0].name}, ${guests}, ${customerName?.trim() || null}, ${w.id}::uuid, ${w.name}, ${t[0].store_id ?? w.storeId}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  async getOrder(schema: string, orderId: string, w: Pick<Worker, 'storeId'>) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const o = await tx.$queryRaw<(Record<string, unknown> & { store_id: string | null })[]>(Prisma.sql`SELECT * FROM restaurant_orders WHERE id = ${orderId}::uuid`);
      if (!o[0]) throw new NotFoundException('Comanda não encontrada.');
      assertInStore(o[0].store_id, w, 'Esta comanda');
      const items = await tx.$queryRaw(Prisma.sql`SELECT id, product_code, description, unit_price, quantity, kitchen_status, notes, created_at
        FROM restaurant_order_items WHERE order_id = ${orderId}::uuid ORDER BY created_at`);
      return { order: o[0], items };
    });
  }

  private async recomputeTotal(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET total = COALESCE(
      (SELECT SUM(ROUND(unit_price * quantity, 2)) FROM restaurant_order_items WHERE order_id = ${orderId}::uuid), 0)
      WHERE id = ${orderId}::uuid`);
  }

  /** Prato ou bebida do cardápio: preço com IVA e se vai para a cozinha ou para o bar (artigos de bar servem-se ao balcão). */
  private async dish(tx: Prisma.TransactionClient, productCode: string): Promise<DishItem | null> {
    const zoneExpr = (await this.hasZoneCol(tx)) ? Prisma.sql`c.prep_zone` : Prisma.sql`NULL::text`;
    const p = (await tx.$queryRaw<{ id: string; name: string; unit_price: string; iva_code: string; category: string | null; prep_zone: string | null }[]>(
      Prisma.sql`SELECT p.id, p.name, p.unit_price, p.iva_code, c.name AS category, ${zoneExpr} AS prep_zone
                 FROM products p LEFT JOIN product_categories c ON c.id = p.category_id
                 WHERE p.code = ${productCode} AND p.is_active = TRUE LIMIT 1`))[0];
    if (!p) return null;
    // Zona escolhida pelo gestor (Restauração → Zonas); sem escolha, decide pelo nome da categoria.
    return { id: p.id, name: p.name, gross: grossOf(p.unit_price, p.iva_code), zone: (p.prep_zone as 'KITCHEN' | 'BAR' | null) ?? (isBarCategory(p.category) ? 'BAR' : 'KITCHEN') };
  }

  private async launch(tx: Prisma.TransactionClient, orderId: string, productCode: string, d: DishItem, quantity: number, by: string | null, notes?: string | null): Promise<void> {
    await tx.$executeRaw(Prisma.sql`INSERT INTO restaurant_order_items (order_id, product_id, product_code, description, unit_price, quantity, notes, created_by, kitchen_status)
      VALUES (${orderId}::uuid, ${d.id}::uuid, ${productCode}, ${d.name}, ${d.gross}, ${quantity}, ${notes?.trim() || null}, ${by}::uuid, ${d.zone === 'BAR' ? 'SERVED' : 'PENDING'})`);
  }

  async addItem(schema: string, orderId: string, productCode: string, quantity: number, w: Worker, notes?: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      await this.lockOrder(tx, orderId, w);
      const d = await this.dish(tx, productCode);
      if (!d) throw new NotFoundException('Produto não encontrado.');
      await this.launch(tx, orderId, productCode, d, quantity > 0 ? quantity : 1, w.id, notes);
      await this.recomputeTotal(tx, orderId);
      return { ok: true };
    });
  }

  async removeItem(schema: string, itemId: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const it = await tx.$queryRaw<{ order_id: string; description: string; quantity: string; unit_price: string; kitchen_status: string }[]>(
        Prisma.sql`SELECT order_id, description, quantity, unit_price, kitchen_status FROM restaurant_order_items WHERE id = ${itemId}::uuid`);
      if (!it[0]) return { ok: true };
      // Comanda fechada (já cobrada/lançada) não se altera — o total passava a 0 depois de fechada.
      const o = await this.lockOrder(tx, it[0].order_id, w);
      await tx.$executeRaw(Prisma.sql`DELETE FROM restaurant_order_items WHERE id = ${itemId}::uuid`);
      await this.recomputeTotal(tx, o.id);
      // Tirar da conta um prato que já saiu é a forma mais simples de o dinheiro desaparecer: fica escrito quem, o quê e em que estado estava.
      await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'RESTAURANT_ITEM_REMOVED', entity: 'restaurant_order', entityId: o.id,
        details: { tableName: o.table_name, item: it[0].description, quantity: Number(it[0].quantity), unitPrice: Number(it[0].unit_price), kitchenStatus: it[0].kitchen_status } });
      return { ok: true };
    });
  }

  async setItemKitchen(schema: string, itemId: string, status: string, w: Pick<Worker, 'storeId'>) {
    if (!['PENDING', 'PREPARING', 'READY', 'SERVED'].includes(status)) throw new BadRequestException('Estado inválido.');
    await this.prisma.runInTenant(schema, async (tx) => {
      const it = await tx.$queryRaw<{ status: string; store_id: string | null }[]>(Prisma.sql`SELECT o.status, o.store_id FROM restaurant_order_items i JOIN restaurant_orders o ON o.id = i.order_id WHERE i.id = ${itemId}::uuid FOR UPDATE OF i`);
      if (!it[0]) throw new NotFoundException('Este artigo já não está na comanda.');
      assertInStore(it[0].store_id, w, 'Esta comanda');
      if (it[0].status === 'CANCELLED') throw new BadRequestException('A comanda foi cancelada.');
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_order_items SET kitchen_status = ${status} WHERE id = ${itemId}::uuid`);
    });
    return { ok: true };
  }

  /**
   * FECHAR SEM FATURAR AQUI. Duas saídas, e em nenhuma o dinheiro se perde:
   *  • conta do quarto (hotelaria): os artigos passam para a conta do hóspede, com o preço e o IVA de cada um, e o stock baixa já;
   *  • cobrar na caixa: a mesa fica livre e a conta aparece na caixa (Pedidos da cozinha) e no painel, até ser paga.
   * Antes a mesa fechava-se e a conta desaparecia: se o caixa não a escrevesse à mão, ninguém a pagava.
   */
  async closeOrder(schema: string, orderId: string, w: Worker, chargeToReservationId?: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const ord = await this.lockOrder(tx, orderId, w);
      const items = await tx.$queryRaw<{ product_id: string | null; product_code: string; description: string; unit_price: string; quantity: string }[]>(
        Prisma.sql`SELECT product_id, product_code, description, unit_price, quantity FROM restaurant_order_items WHERE order_id = ${orderId}::uuid ORDER BY created_at`);
      if (!items.length) throw new BadRequestException('A comanda não tem artigos: cancele-a.');
      if (!chargeToReservationId) {
        await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET table_id = NULL, to_pay_at = now() WHERE id = ${orderId}::uuid`);
        return { ok: true, chargedToFolio: false, sentToTill: true };
      }
      const res = await tx.$queryRaw<{ status: string; invoice_id: string | null; number: string }[]>(Prisma.sql`SELECT status, invoice_id, number FROM hotel_reservations WHERE id = ${chargeToReservationId}::uuid FOR UPDATE`);
      if (!res[0]) throw new NotFoundException('Reserva não encontrada.');
      if (res[0].invoice_id || res[0].status !== 'CHECKED_IN') {
        throw new BadRequestException(res[0].status === 'BOOKED' ? 'O hóspede ainda não deu entrada — cobre no caixa.' : 'A conta desta reserva já está fechada (faturada ou cancelada) — cobre no caixa.');
      }
      await this.consume(tx, items, ord.store_id ?? w.storeId, `${ord.table_name ?? 'Mesa'} → ${res[0].number}`, w.id);
      for (const it of items) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO hotel_folio_items (reservation_id, product_id, product_code, description, unit_price, quantity, stock_done, created_by)
          VALUES (${chargeToReservationId}::uuid, ${it.product_id}::uuid, ${it.product_id ? it.product_code : null}, ${`${it.description} (${ord.table_name ?? 'restaurante'})`}, ${Number(it.unit_price)}, ${Number(it.quantity)}, TRUE, ${w.id}::uuid)`);
      }
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET total = (nights * rate) + COALESCE(
        (SELECT SUM(ROUND(unit_price * quantity, 2)) FROM hotel_folio_items WHERE reservation_id = ${chargeToReservationId}::uuid), 0), updated_at = now()
        WHERE id = ${chargeToReservationId}::uuid`);
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET status = 'CLOSED', closed_at = now(), reservation_id = ${chargeToReservationId}::uuid WHERE id = ${orderId}::uuid`);
      await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'RESTAURANT_ORDER_TO_ROOM', entity: 'restaurant_order', entityId: orderId, details: { tableName: ord.table_name, reservation: res[0].number, total: Number(ord.total) } });
      return { ok: true, chargedToFolio: true, sentToTill: false };
    });
  }

  /**
   * FATURA A COMANDA e fecha-a, ligada à fatura (antes "Fechar conta" só mudava o
   * estado e a cobrança no caixa ficava à parte: comandas fechadas sem cobrança,
   * ou cobradas duas vezes). A emissão baixa os ingredientes (como no caixa) e a
   * chave fixa por comanda impede faturá-la duas vezes. O preço é o que o cliente
   * viu na comanda, mesmo que o cardápio mude a meio da refeição.
   */
  async invoiceOrder(schema: string, orderId: string, w: Worker, pay: VerticalPayDto) {
    const ord = await this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lockOrder(tx, orderId, w);
      const items = await tx.$queryRaw<{ product_code: string; unit_price: string; iva_code: string; quantity: string }[]>(
        Prisma.sql`SELECT i.product_code, i.unit_price, COALESCE(p.iva_code, 'NOR') AS iva_code, SUM(i.quantity) AS quantity
                   FROM restaurant_order_items i LEFT JOIN products p ON p.id = i.product_id
                   WHERE i.order_id = ${orderId}::uuid GROUP BY 1, 2, 3 ORDER BY MIN(i.created_at)`);
      if (!items.length) throw new BadRequestException('A comanda não tem artigos.');
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET billing_at = now() WHERE id = ${orderId}::uuid`);
      return { ...o, items };
    });
    try {
      const inv = await this.billing.bill(schema, { ...w, storeId: ord.store_id ?? w.storeId }, { source: 'RESTAURANT_ORDER', id: orderId, already: 'Esta comanda já foi faturada.' },
        ord.items.map((i) => productLine(i.product_code, Number(i.unit_price), i.iva_code, Number(i.quantity))), pay, { restaurantOrderId: orderId });
      return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, fiscal: inv.fiscal };
    } catch (e) {
      await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET billing_at = NULL WHERE id = ${orderId}::uuid AND status = 'OPEN'`)).catch(() => undefined);
      throw e;
    }
  }

  /** TRANSFERIR MESA: a comanda aberta passa para outra mesa livre. */
  async transferOrder(schema: string, orderId: string, toTableId: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lockOrder(tx, orderId, w);
      if (o.table_id === toTableId) throw new BadRequestException('A comanda já está nesta mesa.');
      const t = await tx.$queryRaw<{ name: string; is_active: boolean; store_id: string | null }[]>(
        Prisma.sql`SELECT name, is_active, store_id FROM restaurant_tables WHERE id = ${toTableId}::uuid FOR UPDATE`);
      if (!t[0] || !t[0].is_active) throw new NotFoundException('Mesa de destino não encontrada.');
      if (t[0].store_id && o.store_id && t[0].store_id !== o.store_id) throw new BadRequestException('A mesa de destino é de outra loja.');
      const busy = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM restaurant_orders WHERE table_id = ${toTableId}::uuid AND status = 'OPEN' LIMIT 1`);
      if (busy[0]) throw new BadRequestException(`A ${t[0].name} está ocupada.`);
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET table_id = ${toTableId}::uuid, table_name = ${t[0].name}, to_pay_at = NULL WHERE id = ${orderId}::uuid`);
      return { ok: true, tableName: t[0].name };
    });
  }

  /**
   * DIVIDIR A CONTA: os artigos escolhidos (e quantidades) passam para uma
   * comanda própria que é faturada já; o resto fica na mesa. Se a fatura
   * falhar, os artigos voltam à comanda original.
   */
  async splitInvoice(schema: string, orderId: string, parts: { itemId: string; quantity: number }[], w: Worker, pay: VerticalPayDto) {
    // O mesmo artigo repetido no pedido descontava duas vezes e deixava quantidades negativas na mesa.
    const want = new Map<string, number>();
    for (const p of parts) { const q = Number(p.quantity) || 0; if (q > 0) want.set(p.itemId, Math.round(((want.get(p.itemId) ?? 0) + q) * 1000) / 1000); }
    if (!want.size) throw new BadRequestException('Escolha os artigos a pagar.');
    const splitId = await this.prisma.runInTenant(schema, async (tx) => {
      const o = await this.lockOrder(tx, orderId, w);
      const items = await tx.$queryRaw<{ id: string; description: string; quantity: string }[]>(
        Prisma.sql`SELECT id, description, quantity FROM restaurant_order_items WHERE order_id = ${orderId}::uuid`);
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const [id, q] of want) {
        const it = byId.get(id); if (!it) throw new BadRequestException('Artigo não pertence a esta comanda.');
        if (q > Number(it.quantity)) throw new BadRequestException(`«${it.description}»: só há ${Number(it.quantity)} na mesa.`);
      }
      if (items.every((i) => (want.get(i.id) ?? 0) >= Number(i.quantity))) throw new BadRequestException('Escolheu a conta toda — use "Faturar".');
      const created = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO restaurant_orders (table_name, guests, customer_name, opened_by, opened_by_name, status, store_id, notes)
        VALUES (${o.table_name}, 1, ${o.customer_name}, ${w.id}::uuid, ${w.name}, 'OPEN', ${o.store_id}::uuid, ${`Parte da conta ${orderId}`}) RETURNING id`);
      const nid = created[0].id;
      for (const [id, q] of want) {
        if (q >= Number(byId.get(id)!.quantity)) {
          await tx.$executeRaw(Prisma.sql`UPDATE restaurant_order_items SET order_id = ${nid}::uuid WHERE id = ${id}::uuid`);
        } else {
          await tx.$executeRaw(Prisma.sql`UPDATE restaurant_order_items SET quantity = quantity - ${q} WHERE id = ${id}::uuid`);
          await tx.$executeRaw(Prisma.sql`INSERT INTO restaurant_order_items (order_id, product_id, product_code, description, unit_price, quantity, kitchen_status, notes, created_by, created_at)
            SELECT ${nid}::uuid, product_id, product_code, description, unit_price, ${q}, kitchen_status, notes, created_by, created_at
            FROM restaurant_order_items WHERE id = ${id}::uuid`);
        }
      }
      await this.recomputeTotal(tx, orderId);
      await this.recomputeTotal(tx, nid);
      // A mesa não muda enquanto esta parte se fatura: se a fatura falhar, os artigos têm para onde voltar.
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET billing_at = now() WHERE id = ${orderId}::uuid`);
      return nid;
    });
    const free = (tx: Prisma.TransactionClient) => tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET billing_at = NULL WHERE id = ${orderId}::uuid`);
    try {
      const r = await this.invoiceOrder(schema, splitId, w, pay);
      await this.prisma.runInTenant(schema, free).catch(() => undefined);
      return r;
    } catch (e) {
      await this.prisma.runInTenant(schema, async (tx) => {
        const gone = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM restaurant_orders WHERE id = ${splitId}::uuid AND invoice_id IS NULL FOR UPDATE`);
        if (gone[0]) {
          await tx.$executeRaw(Prisma.sql`UPDATE restaurant_order_items SET order_id = ${orderId}::uuid WHERE order_id = ${splitId}::uuid`);
          await tx.$executeRaw(Prisma.sql`DELETE FROM restaurant_orders WHERE id = ${splitId}::uuid`);
          await this.recomputeTotal(tx, orderId);
        }
        await free(tx);
      });
      throw e;
    }
  }

  /**
   * Baixa o stock do que foi consumido sem passar pela caixa (conta do quarto), com as MESMAS regras da fatura: prato já feito
   * na prateleira → o prato; prato com ficha técnica → os ingredientes; artigo sem ficha (bebida) → o próprio artigo. Antes só
   * baixavam os ingredientes: as bebidas lançadas no quarto nunca saíam do stock.
   */
  private async consume(tx: Prisma.TransactionClient, items: { product_id: string | null; quantity: string | number }[], storeId: string | null, reference: string, by: string | null): Promise<void> {
    const main = await StockService.resolveDefaultWarehouse(tx);
    const wasteExpr = (await this.hasWasteCol(tx)) ? Prisma.sql`COALESCE(r.waste_pct, 0)` : Prisma.sql`0`; // consumo real = qtd × (1 + quebra/100)
    const recipeOf = (id: string) => tx.$queryRaw<{ id: string; per: number; shared: boolean }[]>(Prisma.sql`
      SELECT r.ingredient_id AS id, (r.quantity * (1 + ${wasteExpr} / 100))::float8 AS per, COALESCE(p.shared_stock, FALSE) AS shared
      FROM product_recipes r JOIN products p ON p.id = r.ingredient_id WHERE r.product_id = ${id}::uuid`);
    const out = async (productId: string, quantity: number, shared: boolean) => {
      const store = shared ? main : storeId ?? main; if (!(quantity > 0)) return;
      if (!store) { await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = stock_qty - ${quantity}, updated_at = now() WHERE id = ${productId}::uuid`); return; }
      await StockService.applyMovement(tx, { productId, warehouseId: store, type: 'OUT', quantity: -quantity, reference, createdBy: by, allowNegative: true });
      await this.invoices.consumeBatchesFefo(tx, productId, store, quantity, luandaDate());
    };
    for (const it of items) {
      if (!it.product_id) continue; const qty = Number(it.quantity);
      const p = (await tx.$queryRaw<{ stock_qty: string; shared: boolean; track: boolean }[]>(Prisma.sql`SELECT stock_qty, COALESCE(shared_stock, FALSE) AS shared,
        COALESCE((to_jsonb(products) ->> 'track_stock')::boolean, TRUE) AS track FROM products WHERE id = ${it.product_id}::uuid FOR UPDATE`))[0];
      if (!p || !p.track) continue;
      const recipe = await recipeOf(it.product_id);
      if (!recipe.length || Number(p.stock_qty) >= qty) { await out(it.product_id, qty, p.shared); continue; }
      for (const ing of recipe) {
        // COMBOS/MENUS (1 nível): componente que é ele próprio um prato consome os ingredientes dele.
        const sub = await recipeOf(ing.id);
        if (sub.length) for (const s of sub) await out(s.id, s.per * ing.per * qty, s.shared); else await out(ing.id, ing.per * qty, ing.shared);
      }
    }
  }

  // ── Receitas / fichas técnicas ─────────────────────────────
  getRecipe(schema: string, productId: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const wasteExpr = (await this.hasWasteCol(tx)) ? Prisma.sql`COALESCE(r.waste_pct, 0)` : Prisma.sql`0`;
      return tx.$queryRaw(Prisma.sql`SELECT r.id, r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct,
               p.name AS ingredient_name, p.code AS ingredient_code, p.unit AS ingredient_unit
        FROM product_recipes r JOIN products p ON p.id = r.ingredient_id
        WHERE r.product_id = ${productId}::uuid ORDER BY p.name`);
    });
  }

  /** Substitui a receita de um prato pela lista indicada (ingrediente + quantidade + quebra %). Ou grava tudo ou não grava nada. */
  async setRecipe(schema: string, productId: string, items: { ingredientCode: string; quantity: number; wastePct?: number }[]) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const dish = await tx.$queryRaw<{ code: string; name: string }[]>(Prisma.sql`SELECT code, name FROM products WHERE id = ${productId}::uuid FOR UPDATE`);
      if (!dish[0]) throw new NotFoundException('Prato não encontrado.');
      const want = new Map<string, { quantity: number; waste: number }>();
      for (const it of items) {
        const code = it.ingredientCode?.trim(); if (!code || !(it.quantity > 0)) continue;
        want.set(code, { quantity: (want.get(code)?.quantity ?? 0) + Number(it.quantity), waste: Math.min(90, Math.max(0, Number(it.wastePct) || 0)) });
      }
      const codes = [...want.keys()];
      const found = codes.length ? await tx.$queryRaw<{ id: string; code: string; name: string }[]>(Prisma.sql`SELECT id, code, name FROM products WHERE code IN (${Prisma.join(codes)}) AND is_active = TRUE`) : [];
      // Um ingrediente desconhecido era ignorado em silêncio: a receita ficava incompleta e o custo do prato errado.
      const missing = codes.filter((c) => !found.some((f) => f.code === c));
      if (missing.length) throw new BadRequestException(`Ingrediente não encontrado: ${missing.join(', ')}.`);
      if (found.some((f) => f.id === productId)) throw new BadRequestException('O prato não pode ser ingrediente de si próprio.');
      if (found.length) {
        const loop = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`
          WITH RECURSIVE down(id, root) AS (
            SELECT p.id, p.name FROM products p WHERE p.id IN (${Prisma.join(found.map((f) => Prisma.sql`${f.id}::uuid`))})
            UNION SELECT r.ingredient_id, d.root FROM product_recipes r JOIN down d ON r.product_id = d.id)
          SELECT root AS name FROM down WHERE id = ${productId}::uuid LIMIT 1`);
        if (loop[0]) throw new BadRequestException(`«${loop[0].name}» já leva «${dish[0].name}» na receita dele: os dois ficavam a depender um do outro.`);
      }
      const hasWaste = await this.hasWasteCol(tx);
      await tx.$executeRaw(Prisma.sql`DELETE FROM product_recipes WHERE product_id = ${productId}::uuid`);
      for (const f of found) {
        const r = want.get(f.code)!;
        await tx.$executeRaw(hasWaste
          ? Prisma.sql`INSERT INTO product_recipes (product_id, ingredient_id, quantity, waste_pct) VALUES (${productId}::uuid, ${f.id}::uuid, ${r.quantity}, ${r.waste})`
          : Prisma.sql`INSERT INTO product_recipes (product_id, ingredient_id, quantity) VALUES (${productId}::uuid, ${f.id}::uuid, ${r.quantity})`);
      }
      // CUSTO DO PRATO = soma do custo dos ingredientes COM QUEBRA (o que se gasta de verdade). Receita apagada: fica o custo que tinha
      // (antes passava a 0 e o lucro aparecia inflacionado). Os menus que levam este prato são recalculados também.
      if (found.length) await this.recomputeCosts(tx);
      return { ok: true };
    });
  }

  /** Custo de todos os pratos com ficha técnica, de baixo para cima: um menu só fica certo depois de os pratos dele estarem. */
  private async recomputeCosts(tx: Prisma.TransactionClient): Promise<void> {
    const wasteFactor = (await this.hasWasteCol(tx)) ? Prisma.sql`(1 + COALESCE(r.waste_pct, 0) / 100)` : Prisma.sql`1`;
    for (let i = 0; i < 6; i++) {
      const n = await tx.$executeRaw(Prisma.sql`
        UPDATE products p SET cost_price = sub.c, updated_at = now()
        FROM (SELECT r.product_id, ROUND(SUM(r.quantity * ${wasteFactor} * ing.cost_price), 2) AS c
              FROM product_recipes r JOIN products ing ON ing.id = r.ingredient_id
              GROUP BY r.product_id) sub
        WHERE p.id = sub.product_id AND p.cost_price IS DISTINCT FROM sub.c`);
      if (!n) return;
    }
  }

  /** Recalcula o custo (ficha técnica) de TODOS os pratos com receita — útil
   *  quando o custo dos ingredientes muda (nova compra altera o custo médio). */
  async recomputeAllRecipeCosts(schema: string) {
    await this.prisma.runInTenant(schema, (tx) => this.recomputeCosts(tx));
    return { ok: true };
  }

  /**
   * ORDEM DE PRODUÇÃO (fornada) — padaria/pastelaria/produção em lote:
   * consome os ingredientes da receita AGORA (com quebra) e dá entrada do
   * produto ACABADO no stock, ao custo real da receita (CMP no produto).
   * A partir daí o balcão vende da PRATELEIRA (ver regra na emissão) e as
   * sobras do dia abatem-se por acerto de inventário, como qualquer stock.
   * Nota: consome os componentes DIRETOS da receita — se um componente for
   * ele próprio um produto produzido (ex.: massa base), consome o stock dele
   * (produção em fases), não os ingredientes dele.
   */
  async produce(
    schema: string,
    input: { productCode: string; quantity: number; note?: string },
    actor: Worker,
  ) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const p = await tx.$queryRaw<{ id: string; name: string; stock_qty: string; cost_price: string; shared: boolean }[]>(
        Prisma.sql`SELECT id, name, stock_qty, cost_price, COALESCE(shared_stock, FALSE) AS shared FROM products
                   WHERE code = ${input.productCode} AND is_active = TRUE LIMIT 1 FOR UPDATE`,
      );
      if (!p[0]) throw new NotFoundException(`Produto não encontrado: ${input.productCode}`);
      const wasteExpr = (await this.hasWasteCol(tx)) ? Prisma.sql`COALESCE(r.waste_pct, 0)` : Prisma.sql`0`;
      const recipe = await tx.$queryRaw<{ ingredient_id: string; quantity: string; waste_pct: string | null; name: string; stock_qty: string; cost_price: string; shared: boolean }[]>(
        Prisma.sql`SELECT r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct,
                          ing.name, ing.stock_qty, ing.cost_price, COALESCE(ing.shared_stock, FALSE) AS shared
                   FROM product_recipes r JOIN products ing ON ing.id = r.ingredient_id
                   WHERE r.product_id = ${p[0].id}::uuid`,
      );
      if (!recipe.length) {
        throw new BadRequestException('Este produto não tem ficha técnica — defina a receita antes de registar a produção.');
      }
      // A fornada é da loja de quem a faz: consumia sempre os ingredientes da loja principal.
      const main = await StockService.resolveDefaultWarehouse(tx); const at = (shared: boolean) => (shared ? main : actor.storeId ?? main);

      // Valida TUDO antes de tocar no stock: uma fornada nunca fica meio-consumida.
      let unitCost = 0;
      const needs = recipe.map((r) => {
        const per = Number(r.quantity) * (1 + (Number(r.waste_pct) || 0) / 100);
        unitCost += per * Number(r.cost_price);
        return { id: r.ingredient_id, name: r.name, have: Number(r.stock_qty), need: per * input.quantity, wh: at(r.shared) };
      });
      for (const n of needs) {
        if (!n.wh) continue;
        const s = await tx.$queryRaw<{ quantity: string }[]>(Prisma.sql`SELECT quantity FROM stock_items WHERE product_id = ${n.id}::uuid AND warehouse_id = ${n.wh}::uuid`);
        n.have = Number(s[0]?.quantity ?? 0);
      }
      for (const n of needs) {
        if (n.have < n.need) {
          throw new BadRequestException(
            `Ingrediente insuficiente para a fornada: ${n.name} (disponível ${n.have}, necessário ${Math.round(n.need * 1000) / 1000}).`,
          );
        }
      }
      unitCost = Math.round(unitCost * 100) / 100;

      // Consome os ingredientes (livro append-only; nunca negativo numa fornada).
      const ref = input.note?.trim() ? `Produção — ${p[0].name} (${input.note.trim()})` : `Produção — ${p[0].name}`;
      for (const n of needs) {
        if (n.wh) {
          await StockService.applyMovement(tx, {
            productId: n.id, warehouseId: n.wh, type: 'OUT', quantity: -n.need,
            reference: ref, createdBy: actor.id ?? null, allowNegative: false,
          });
          await this.invoices.consumeBatchesFefo(tx, n.id, n.wh, n.need, luandaDate());
        } else {
          await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = stock_qty - ${n.need}, updated_at = now() WHERE id = ${n.id}::uuid`);
        }
      }

      // Entrada do produto acabado ao custo da receita — CMP (mesma matemática
      // da entrada de stock: pondera com o que já estava na prateleira).
      const oldQty = Number(p[0].stock_qty);
      const oldCost = Number(p[0].cost_price);
      const newCost = oldQty > 0
        ? Math.round(((oldQty * oldCost + input.quantity * unitCost) / (oldQty + input.quantity)) * 100) / 100
        : unitCost;
      let balanceAfter = oldQty + input.quantity; const wh = at(p[0].shared);
      if (wh) {
        balanceAfter = await StockService.applyMovement(tx, {
          productId: p[0].id, warehouseId: wh, type: 'IN', quantity: input.quantity,
          unitCost, reference: ref, createdBy: actor.id ?? null,
        });
      } else {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = stock_qty + ${input.quantity}, updated_at = now() WHERE id = ${p[0].id}::uuid`);
      }
      await tx.$executeRaw(Prisma.sql`UPDATE products SET cost_price = ${newCost}, updated_at = now() WHERE id = ${p[0].id}::uuid`);

      // Auditoria: fica registado QUEM produziu, o quê, quanto e a que custo.
      await this.audit.recordInTx(tx, {
        actorId: actor.id ?? null, actorName: actor.name ?? null,
        action: 'PRODUCTION', entity: 'product', entityId: p[0].id,
        details: {
          productCode: input.productCode, quantity: input.quantity, unitCost,
          newCostPrice: newCost, balanceAfter, note: input.note ?? null,
          ingredients: needs.map((n) => ({ name: n.name, consumed: Math.round(n.need * 1000) / 1000 })),
        },
      });
      return { produced: input.quantity, unitCost, costPrice: newCost, stockAfter: balanceAfter };
    });
  }

  /**
   * CANCELAMENTO enterprise (fatia 6): motivo OBRIGATÓRIO + auditoria completa
   * (quem, o quê, itens, total, motivo). RBAC no controller (STORE_MANAGER+).
   * O motivo fica também na própria comanda (notes) para consulta rápida.
   * NOTA: comanda OPEN nunca mexeu em stock/faturação — cancelar é seguro;
   * faturas emitidas cancelam-se pelo fluxo fiscal próprio (NC), não aqui.
   */
  async cancelOrder(
    schema: string,
    orderId: string,
    reason: string | undefined,
    actor: Worker,
  ) {
    const motivo = (reason ?? '').trim();
    if (motivo.length < 3) {
      throw new BadRequestException('Indique o motivo do cancelamento (mínimo 3 caracteres).');
    }
    return this.prisma.runInTenant(schema, async (tx) => {
      const before = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM restaurant_orders WHERE id = ${orderId}::uuid`);
      if (before[0]?.status === 'CLOSED') throw new BadRequestException('A comanda já está fechada — para anular a venda use o fluxo fiscal (nota de crédito).');
      if (before[0]?.status === 'CANCELLED') throw new BadRequestException('A comanda já estava cancelada.');
      const order = await this.lockOrder(tx, orderId, actor);
      const items = await tx.$queryRaw<{ description: string; quantity: string }[]>(
        Prisma.sql`SELECT description, quantity FROM restaurant_order_items
                   WHERE order_id = ${orderId}::uuid ORDER BY created_at`);

      // Motivo visível na própria comanda (coluna notes do template; guarda
      // defensiva para tenants antigos que possam não a ter).
      const hasNotes = await tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.restaurant_orders') AND attname = 'notes' AND NOT attisdropped`);
      const cancelNote = `CANCELADA: ${motivo}${actor.name ? ` · por ${actor.name}` : ''}`;
      if ((hasNotes[0]?.n ?? 0) > 0) {
        await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders
          SET status = 'CANCELLED', closed_at = now(), notes = ${cancelNote}
          WHERE id = ${orderId}::uuid`);
      } else {
        await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders
          SET status = 'CANCELLED', closed_at = now() WHERE id = ${orderId}::uuid`);
      }

      // Auditoria: QUEM cancelou, o quê, quanto e PORQUÊ — imutável, consultável
      // em Caixa & Auditoria.
      await this.audit.recordInTx(tx, {
        actorId: actor.id, actorName: actor.name ?? null,
        action: 'RESTAURANT_ORDER_CANCELLED', entity: 'restaurant_order', entityId: order.id,
        details: {
          reason: motivo,
          tableName: order.table_name,
          customerName: order.customer_name,
          total: Number(order.total),
          items: items.map((i) => ({ description: i.description, quantity: Number(i.quantity) })),
        },
      });
      return { ok: true, cancelled: { tableName: order.table_name, total: Number(order.total) } };
    });
  }

  /**
   * CENTRO DE COMANDO do restaurante — retrato operacional em tempo real
   * (não é um relatório de vendas). Lê apenas as tabelas próprias da restauração
   * + a matemática de doses (espelho exato do POS) para os alertas de cozinha.
   * Tudo agregado numa só ida à base de dados por bloco, para ser barato o
   * suficiente para refrescar de poucos em poucos segundos no ecrã do gestor.
   */
  async getDashboard(schema: string, storeId?: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId), theirs = inStore(Prisma.sql`o.store_id`, storeId);
    return this.prisma.runInTenant(schema, async (tx) => {
      const hasWaste = await this.hasWasteCol(tx);
      const w1 = hasWaste ? Prisma.sql`(1 + COALESCE(r.waste_pct, 0) / 100)` : Prisma.sql`1`;
      const w2 = hasWaste ? Prisma.sql`(1 + COALESCE(r2.waste_pct, 0) / 100)` : Prisma.sql`1`;

      // ── Serviço de sala (agora) ──────────────────────────────
      const service = await tx.$queryRaw<{
        tables_total: number; tables_open: number; guests_seated: number;
        open_value: number; avg_tab: number;
      }[]>(Prisma.sql`
        SELECT
          (SELECT COUNT(*)::int FROM restaurant_tables WHERE is_active = TRUE AND ${mine}) AS tables_total,
          (SELECT COUNT(*)::int FROM restaurant_orders WHERE status = 'OPEN' AND table_id IS NOT NULL AND ${mine}) AS tables_open,
          (SELECT COALESCE(SUM(guests),0)::int FROM restaurant_orders WHERE status = 'OPEN' AND ${mine}) AS guests_seated,
          (SELECT COALESCE(SUM(total),0)::float8 FROM restaurant_orders WHERE status = 'OPEN' AND ${mine}) AS open_value,
          (SELECT COALESCE(AVG(total),0)::float8 FROM restaurant_orders WHERE status = 'OPEN' AND total > 0 AND ${mine}) AS avg_tab`);

      // ── Pressão da cozinha (fila + espera mais antiga) ───────
      const kitchen = await tx.$queryRaw<{
        pending: number; preparing: number; oldest_wait_min: number | null;
      }[]>(Prisma.sql`
        SELECT
          COUNT(*) FILTER (WHERE i.kitchen_status = 'PENDING')::int AS pending,
          COUNT(*) FILTER (WHERE i.kitchen_status = 'PREPARING')::int AS preparing,
          FLOOR(EXTRACT(EPOCH FROM (now() - MIN(i.created_at)
            FILTER (WHERE i.kitchen_status IN ('PENDING','PREPARING')))) / 60)::int AS oldest_wait_min
        FROM restaurant_order_items i
        JOIN restaurant_orders o ON o.id = i.order_id
        WHERE o.status = 'OPEN' AND ${theirs}`);

      // ── Encomendas ONLINE a aguardar/em produção na cozinha ──
      // Guarda de coluna: tenants não migrados não têm kitchen_status → 0.
      const onlineKitchen = (await this.hasWebKitchenCols(tx))
        ? await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
            SELECT COUNT(*)::int AS n FROM web_orders
            WHERE status IN ('PENDING','PAID') AND kitchen_status IN ('NEW','PREPARING')`)
        : [{ n: 0 }];

      // ── Hoje (contas de mesa fechadas — só dine-in/comandas) ─
      const today = await tx.$queryRaw<{ closed_count: number; revenue: number; avg_ticket: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS closed_count,
               COALESCE(SUM(total),0)::float8 AS revenue,
               COALESCE(AVG(total) FILTER (WHERE total > 0),0)::float8 AS avg_ticket
        FROM restaurant_orders WHERE status = 'CLOSED' AND closed_at::date = CURRENT_DATE AND ${mine}`);

      // ── Vendas de HOJE por CANAL (faturas emitidas) ──────────
      // Um restaurante vende ao BALCÃO (POS) e ONLINE além do salão. O balcão/
      // online passam por `invoices` (FT/FS, status N). Online = fatura ligada a
      // uma encomenda web. Só LEITURA para o painel — não altera vendas/stock.
      // Guarda to_regclass: web_orders/invoices podem faltar em tenants antigos.
      const regWeb = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('web_orders')::text AS r`);
      // Líquido de devoluções (notas de crédito), como no painel principal.
      const onlineExpr = regWeb[0]?.r
        ? Prisma.sql`COALESCE(SUM(s.gross) FILTER (WHERE EXISTS (SELECT 1 FROM web_orders w WHERE w.invoice_id = COALESCE(src.source_invoice_id, s.id))), 0)::float8`
        : Prisma.sql`0::float8`;
      const sales = await tx.$queryRaw<{ total: number; online: number; invoices: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(s.gross), 0)::float8 AS total, ${onlineExpr} AS online, COALESCE(SUM(s.sale), 0)::int AS invoices
        FROM ${NET_SALES} s JOIN invoices src ON src.id = s.id
        WHERE s.invoice_date = CURRENT_DATE AND ${inStore(Prisma.sql`s.store_id`, storeId)}`);

      // ── Cardápio: pratos com ficha técnica e alerta de ingredientes ──
      // Doses por prato = MIN(stock_ingrediente ÷ consumo por dose) — mesmo
      // cálculo do POS (combos de 1 nível expandidos). Esgotado = 0 doses.
      const menu = await tx.$queryRaw<{ dishes: number; out_of_stock: number; low_stock: number }[]>(Prisma.sql`
        WITH dish AS (
          SELECT p.id,
            (SELECT MIN(FLOOR(ing.stock_qty / NULLIF(
                        CASE WHEN r2.ingredient_id IS NULL THEN r.quantity * ${w1}
                             ELSE r.quantity * ${w1} * r2.quantity * ${w2} END, 0)))
             FROM product_recipes r
             LEFT JOIN product_recipes r2 ON r2.product_id = r.ingredient_id
             JOIN products ing ON ing.id = COALESCE(r2.ingredient_id, r.ingredient_id)
             WHERE r.product_id = p.id) AS portions
          FROM products p
          WHERE p.is_active = TRUE AND EXISTS (SELECT 1 FROM product_recipes r WHERE r.product_id = p.id)
        )
        SELECT COUNT(*)::int AS dishes,
               COUNT(*) FILTER (WHERE portions IS NOT NULL AND portions <= 0)::int AS out_of_stock,
               COUNT(*) FILTER (WHERE portions IS NOT NULL AND portions > 0 AND portions <= 5)::int AS low_stock
        FROM dish`);

      const s = service[0] ?? { tables_total: 0, tables_open: 0, guests_seated: 0, open_value: 0, avg_tab: 0 };
      const k = kitchen[0] ?? { pending: 0, preparing: 0, oldest_wait_min: null };
      const t = today[0] ?? { closed_count: 0, revenue: 0, avg_ticket: 0 };
      const m = menu[0] ?? { dishes: 0, out_of_stock: 0, low_stock: 0 };
      const sl = sales[0] ?? { total: 0, online: 0, invoices: 0 };
      const online = round2(sl.online);
      const dineIn = round2(t.revenue);
      // Balcão (POS) = faturas do dia − as ligadas a encomendas online. O salão
      // (comandas) fatura no caixa ao fechar, por isso já entra em `total`; para
      // não duplicar, o "balcão" mostra faturas menos online (inclui o salão).
      const counter = round2(sl.total - online);
      return {
        service: {
          tablesTotal: s.tables_total, tablesOpen: s.tables_open,
          occupancyPct: s.tables_total > 0 ? Math.round((s.tables_open / s.tables_total) * 100) : 0,
          guestsSeated: s.guests_seated, openValue: s.open_value, avgTab: round2(s.avg_tab),
        },
        kitchen: {
          pending: k.pending, preparing: k.preparing, queue: k.pending + k.preparing,
          oldestWaitMin: k.oldest_wait_min ?? 0,
          online: onlineKitchen[0]?.n ?? 0,
        },
        today: { closedCount: t.closed_count, revenue: dineIn, avgTicket: round2(t.avg_ticket) },
        // Vendas faturadas de hoje por canal (não duplica: `total` já inclui mesa+
        // balcão+online; `counter` = total − online, e inclui o salão faturado).
        sales: { total: round2(sl.total), online, counter, invoices: sl.invoices, dineIn },
        menu: { dishesWithRecipe: m.dishes, outOfStock: m.out_of_stock, lowStock: m.low_stock },
      };
    });
  }

  /**
   * Ecrã de cozinha (KDS): itens por preparar/em preparação, com a mesa. Uma conta paga ANTES de comer (balcão, pagamento à
   * cabeça) ou lançada num quarto continua na cozinha até o prato sair: antes desaparecia do ecrã no momento do pagamento e
   * ninguém o fazia. O que ficou por marcar há mais de 90 minutos numa conta já paga dá-se por servido.
   */
  async kitchen(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const etaExpr = (await this.hasOrderEtaCol(tx)) ? Prisma.sql`o.prep_eta_min` : Prisma.sql`NULL::int`;
      const prioExpr = (await this.hasOrderPriorityCol(tx)) ? Prisma.sql`o.priority` : Prisma.sql`0`;
      // Central de Produção: os pedidos URGENTES vêm primeiro (prioridade DESC),
      // depois por antiguidade — o cozinheiro ataca o que é mais crítico.
      return tx.$queryRaw(Prisma.sql`
        SELECT i.id, i.product_id, i.description, i.quantity, i.kitchen_status, i.notes, i.created_at,
          o.table_name, o.id AS order_id, ${etaExpr} AS prep_eta_min, ${prioExpr} AS priority, (o.table_id IS NULL AND o.to_pay_at IS NULL AND o.reservation_id IS NULL) AS is_counter,
          (o.status = 'CLOSED') AS paid
        FROM restaurant_order_items i
        JOIN restaurant_orders o ON o.id = i.order_id
        WHERE i.kitchen_status IN ('PENDING','PREPARING') AND ${inStore(Prisma.sql`o.store_id`, storeId)}
          AND (o.status = 'OPEN' OR (o.status = 'CLOSED' AND (o.invoice_id IS NOT NULL OR o.reservation_id IS NOT NULL) AND i.created_at > now() - interval '90 minutes'))
        ORDER BY ${prioExpr} DESC, i.created_at`);
    });
  }

  // ── Encomendas ONLINE na cozinha (KDS) ─────────────────────
  /** As colunas de cozinha em web_orders podem ainda não existir (auto-migração
   *  em fundo) — verificar antes de as usar, senão o KDS rebentava até chegar. */
  private async hasWebKitchenCols(tx: Prisma.TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.web_orders') AND attname = 'kitchen_status' AND NOT attisdropped`);
    return (rows[0]?.n ?? 0) > 0;
  }

  /**
   * FILA da cozinha para encomendas ONLINE: as que estão ativas (por pagar ou
   * pagas) e ainda não prontas. O cozinheiro vê-as, dá um tempo estimado e
   * avança a produção — a par das comandas de mesa. Só leitura.
   */
  async onlineQueue(schema: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasWebKitchenCols(tx))) return [];
      const orders = await tx.$queryRaw<{
        id: string; order_number: string; customer_name: string; status: string;
        prep_eta_min: number | null; kitchen_status: string; created_at: Date; wait_min: number;
      }[]>(Prisma.sql`
        SELECT id, order_number, customer_name, status, prep_eta_min, kitchen_status, created_at,
               FLOOR(EXTRACT(EPOCH FROM (now() - created_at)) / 60)::int AS wait_min
        FROM web_orders
        WHERE status IN ('PENDING','PAID') AND kitchen_status IN ('NEW','PREPARING')
        ORDER BY created_at`);
      if (orders.length === 0) return [];
      // order_id é UUID: cast explícito de cada id (senão `uuid = text` rebenta,
      // como no bug da venda 42883). Ver [[bug_sale_uuid_text]].
      const idList = Prisma.join(orders.map((o) => Prisma.sql`${o.id}::uuid`));
      const items = await tx.$queryRaw<{ order_id: string; product_id: string | null; description: string; quantity: string }[]>(
        Prisma.sql`SELECT order_id, product_id, description, quantity FROM web_order_items
                   WHERE order_id IN (${idList}) ORDER BY line_number`);
      const byOrder = new Map<string, { product_id: string | null; description: string; quantity: string }[]>();
      for (const it of items) {
        const arr = byOrder.get(it.order_id) ?? [];
        arr.push({ product_id: it.product_id, description: it.description, quantity: it.quantity });
        byOrder.set(it.order_id, arr);
      }
      return orders.map((o) => ({
        id: o.id, orderNumber: o.order_number, customerName: o.customer_name,
        paymentStatus: o.status, kitchenStatus: o.kitchen_status,
        etaMin: o.prep_eta_min, waitMin: o.wait_min,
        items: byOrder.get(o.id) ?? [],
      }));
    });
  }

  /** O cozinheiro ACEITA a encomenda online e dá um TEMPO ESTIMADO (min). */
  async setOnlineEta(schema: string, orderId: string, minutes: number) {
    const m = Math.max(1, Math.min(240, Math.floor(Number(minutes) || 0)));
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasWebKitchenCols(tx))) throw new BadRequestException('Cozinha online ainda não disponível neste tenant.');
      const o = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status FROM web_orders WHERE id = ${orderId}::uuid`);
      if (!o[0]) throw new NotFoundException('Encomenda não encontrada.');
      if (!['PENDING', 'PAID'].includes(o[0].status)) throw new BadRequestException('A encomenda já não está ativa.');
      await tx.$executeRaw(Prisma.sql`
        UPDATE web_orders
        SET prep_eta_min = ${m},
            kitchen_status = CASE WHEN kitchen_status = 'NEW' THEN 'PREPARING' ELSE kitchen_status END,
            kitchen_at = COALESCE(kitchen_at, now()), updated_at = now()
        WHERE id = ${orderId}::uuid`);
      return { ok: true as const, etaMin: m };
    });
  }

  /** Avança o estado de produção da encomenda online (PREPARING→READY). O cliente vê-o no acompanhamento da encomenda. */
  async setOnlineKitchen(schema: string, orderId: string, status: string) {
    if (!['PREPARING', 'READY'].includes(status)) throw new BadRequestException('Estado inválido.');
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasWebKitchenCols(tx))) throw new BadRequestException('Cozinha online ainda não disponível neste tenant.');
      const o = await tx.$queryRaw<{ status: string; kitchen_status: string }[]>(Prisma.sql`SELECT status, kitchen_status FROM web_orders WHERE id = ${orderId}::uuid FOR UPDATE`);
      if (!o[0]) throw new NotFoundException('Encomenda não encontrada.');
      if (!['PENDING', 'PAID'].includes(o[0].status)) throw new BadRequestException('A encomenda já não está ativa (entregue ou cancelada).');
      await tx.$executeRaw(Prisma.sql`UPDATE web_orders SET kitchen_status = ${status}, updated_at = now() WHERE id = ${orderId}::uuid`);
      return { ok: true as const };
    });
  }

  // ── BALCÃO / TAKEAWAY: caixa envia à cozinha, depois chama o pronto ─────────
  /** prep_eta_min pode ainda não existir em restaurant_orders (auto-migração). */
  private async hasOrderEtaCol(tx: Prisma.TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.restaurant_orders') AND attname = 'prep_eta_min' AND NOT attisdropped`);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** A coluna restaurant_orders.priority pode ainda não existir (auto-migração). */
  private async hasOrderPriorityCol(tx: Prisma.TransactionClient): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.restaurant_orders') AND attname = 'priority' AND NOT attisdropped`);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** Central de Produção: marca a prioridade de um pedido (0=normal, 1=urgente). */
  async setOrderPriority(schema: string, orderId: string, priority: number, w: Pick<Worker, 'storeId'>) {
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasOrderPriorityCol(tx))) throw new BadRequestException('Prioridade ainda não disponível neste tenant.');
      const p = Math.max(0, Math.min(2, Math.floor(Number(priority) || 0)));
      await this.lockOrder(tx, orderId, w, false);
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET priority = ${p} WHERE id = ${orderId}::uuid`);
      return { ok: true as const, priority: p };
    });
  }

  /**
   * O CAIXA envia o pedido para a COZINHA (não vende ainda): cria uma comanda de
   * BALCÃO (table_id NULL) com os itens; vão para o KDS como qualquer comanda. A
   * cozinha dá o tempo e produz; quando pronto, o caixa "chama" o pedido e vende
   * pelo fluxo normal (a emissão baixa os ingredientes — aqui NÃO se toca nisso).
   */
  async createCounterOrder(schema: string, input: { items: { productCode: string; quantity: number; notes?: string }[]; customerName?: string }, w: Worker) {
    if (!input.items?.length) throw new BadRequestException('Sem itens para enviar à cozinha.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const dishes: { d: DishItem; it: (typeof input.items)[number] }[] = []; const missing: string[] = [];
      for (const it of input.items) { const d = await this.dish(tx, it.productCode); if (d) dishes.push({ d, it }); else missing.push(it.productCode); }
      // Um artigo desconhecido era ignorado em silêncio: o cliente pagava ou esperava por um prato que a cozinha nunca via.
      if (missing.length) throw new BadRequestException(`Produto não encontrado: ${missing.join(', ')}.`);
      const label = input.customerName?.trim() || 'Balcão';
      const ord = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO restaurant_orders (table_id, table_name, guests, customer_name, opened_by, opened_by_name, store_id)
        VALUES (NULL, ${label}, 1, ${input.customerName?.trim() || null}, ${w.id}::uuid, ${w.name}, ${w.storeId}::uuid)
        RETURNING id`);
      for (const { d, it } of dishes) await this.launch(tx, ord[0].id, it.productCode, d, it.quantity > 0 ? it.quantity : 1, w.id, it.notes);
      await this.recomputeTotal(tx, ord[0].id);
      return { id: ord[0].id, label };
    });
  }

  /** A cozinha dá o TEMPO ESTIMADO de uma comanda (mesa ou balcão). */
  async setOrderEta(schema: string, orderId: string, minutes: number, w: Pick<Worker, 'storeId'>) {
    const m = Math.max(1, Math.min(240, Math.floor(Number(minutes) || 0)));
    return this.prisma.runInTenant(schema, async (tx) => {
      if (!(await this.hasOrderEtaCol(tx))) throw new BadRequestException('Tempo estimado ainda não disponível neste tenant.');
      const o = await this.lockOrder(tx, orderId, w, false);
      if (o.status === 'CANCELLED') throw new BadRequestException('A comanda foi cancelada.');
      await tx.$executeRaw(Prisma.sql`UPDATE restaurant_orders SET prep_eta_min = ${m}, kitchen_at = COALESCE(kitchen_at, now()) WHERE id = ${orderId}::uuid`);
      return { ok: true as const, etaMin: m };
    });
  }

  /** Contas por cobrar na CAIXA: pedidos de balcão (com o estado da cozinha) e mesas que pediram para pagar no caixa. */
  async readyCounterOrders(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const etaExpr = (await this.hasOrderEtaCol(tx)) ? Prisma.sql`o.prep_eta_min` : Prisma.sql`NULL::int`;
      const orders = await tx.$queryRaw<{
        id: string; table_name: string | null; customer_name: string | null; total: string;
        prep_eta_min: number | null; wait_min: number; all_ready: boolean; from_table: boolean;
      }[]>(Prisma.sql`
        SELECT o.id, o.table_name, o.customer_name, o.total, ${etaExpr} AS prep_eta_min, (o.to_pay_at IS NOT NULL) AS from_table,
               FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(o.to_pay_at, o.created_at))) / 60)::int AS wait_min,
               (o.to_pay_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM restaurant_order_items i WHERE i.order_id = o.id
                           AND i.kitchen_status IN ('PENDING','PREPARING'))) AS all_ready
        FROM restaurant_orders o
        WHERE o.table_id IS NULL AND o.status = 'OPEN' AND ${inStore(Prisma.sql`o.store_id`, storeId)}
          AND (o.billing_at IS NULL OR o.billing_at < now() - interval '2 minutes')
          AND EXISTS (SELECT 1 FROM restaurant_order_items i WHERE i.order_id = o.id)
        ORDER BY o.created_at`);
      if (orders.length === 0) return [];
      const idList = Prisma.join(orders.map((o) => Prisma.sql`${o.id}::uuid`));
      const items = await tx.$queryRaw<{ order_id: string; product_code: string; description: string; unit_price: string; quantity: string; kitchen_status: string }[]>(
        Prisma.sql`SELECT order_id, product_code, description, unit_price, quantity, kitchen_status
                   FROM restaurant_order_items WHERE order_id IN (${idList}) ORDER BY created_at`);
      const byOrder = new Map<string, typeof items>();
      for (const it of items) { const a = byOrder.get(it.order_id) ?? []; a.push(it); byOrder.set(it.order_id, a); }
      return orders.map((o) => ({
        id: o.id, label: (o.from_table ? o.table_name : o.customer_name || o.table_name) || 'Balcão', total: o.total,
        etaMin: o.prep_eta_min, waitMin: o.wait_min, ready: o.all_ready, fromTable: o.from_table,
        items: (byOrder.get(o.id) ?? []).map((i) => ({ productCode: i.product_code, description: i.description, unitPrice: i.unit_price, quantity: i.quantity, kitchenStatus: i.kitchen_status })),
      }));
    });
  }

  /**
   * Só para as versões antigas da caixa, que vendem primeiro e avisam depois: fecha o pedido SEM ligação à fatura e deixa isso na
   * auditoria. A caixa nova envia o pedido com a venda e o servidor fecha os dois juntos.
   */
  async markCounterServed(schema: string, orderId: string, w: Worker) {
    await this.prisma.runInTenant(schema, async (tx) => {
      const o = await tx.$queryRaw<{ table_name: string | null; total: string }[]>(Prisma.sql`UPDATE restaurant_orders SET status = 'CLOSED', closed_at = now()
        WHERE id = ${orderId}::uuid AND status = 'OPEN' AND table_id IS NULL AND ${inStore(Prisma.sql`store_id`, w.storeId)} RETURNING table_name, total`);
      if (o[0]) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'RESTAURANT_ORDER_SERVED', entity: 'restaurant_order', entityId: orderId, details: { label: o[0].table_name, total: Number(o[0].total) } });
    });
    return { ok: true as const };
  }
}
