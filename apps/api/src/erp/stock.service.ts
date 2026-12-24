import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { luandaDate } from '../common/luanda-date';
import { fitLots, moveLots } from '../common/stock-lots';

export type MovementType = 'IN' | 'OUT' | 'ADJUST' | 'TRANSFER';

/**
 * Stock que a LOJA ONLINE e o LPS KWANZA podem vender. A fatura online sai sempre da
 * loja principal (ver emissão: `resolveLine` sem loja do operador), por isso:
 *  - stock partilhado → o global (`products.stock_qty`), como no caixa;
 *  - stock por loja   → o saldo da LOJA PRINCIPAL (não a soma de todas as lojas);
 *  - «Controlar stock: Não» → sem limite.
 * Antes a montra mostrava a soma de todas as lojas: o cliente pagava um artigo que só
 * existia numa loja secundária e a fatura falhava com «Stock insuficiente».
 */
export const onlineStockSql = (alias = 'p'): Prisma.Sql => {
  const a = Prisma.raw(alias);
  return Prisma.sql`(CASE
    WHEN COALESCE((to_jsonb(${a}) ->> 'track_stock')::boolean, TRUE) = FALSE THEN 999999
    WHEN COALESCE((to_jsonb(${a}) ->> 'shared_stock')::boolean, TRUE) THEN COALESCE(${a}.stock_qty, 0)
    ELSE COALESCE((SELECT si.quantity FROM stock_items si
                    WHERE si.product_id = ${a}.id
                      AND si.warehouse_id = (SELECT st.id FROM stores st WHERE st.is_active = TRUE
                                             ORDER BY st.is_default DESC, st.created_at ASC LIMIT 1)), 0)
  END)`;
};

export interface MovementInput {
  productId: string;
  warehouseId: string;
  type: MovementType;
  /** Quantidade com sinal: +entrada / -saída. */
  quantity: number;
  unitCost?: number | null;
  reference?: string | null;
  referenceId?: string | null;
  createdBy?: string | null;
  /**
   * Permite que o saldo do armazém fique negativo (sem lançar). Usado pela
   * emissão fiscal: uma factura legal nunca pode ser bloqueada por falta de
   * stock — o saldo negativo sinaliza a necessidade de um acerto de inventário.
   */
  allowNegative?: boolean;
}

@Injectable()
export class StockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditService,
  ) {}

  /**
   * Aplica um movimento de stock dentro de uma transacção já existente:
   * bloqueia o saldo (product, warehouse), actualiza-o e regista no livro
   * append-only `stock_movements`. Reutilizado por compras, vendas e acertos.
   */
  static async applyMovement(
    tx: Prisma.TransactionClient,
    m: MovementInput,
  ): Promise<number> {
    // ORDEM DE LOCKS fixa: primeiro o PRODUTO, depois o saldo da loja — a mesma da
    // emissão de faturas. Com a ordem inversa, vendas e transferências do mesmo
    // produto em simultâneo entravam em deadlock ("Conflito ao gravar").
    await tx.$executeRaw(Prisma.sql`SELECT 1 FROM products WHERE id = ${m.productId}::uuid FOR UPDATE`);
    // Garante a linha de saldo e bloqueia-a.
    await tx.$executeRaw(
      Prisma.sql`INSERT INTO stock_items (product_id, warehouse_id, quantity)
                 VALUES (${m.productId}::uuid, ${m.warehouseId}::uuid, 0)
                 ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
    );
    const rows = await tx.$queryRaw<{ quantity: string }[]>(
      Prisma.sql`SELECT quantity FROM stock_items
                 WHERE product_id = ${m.productId}::uuid AND warehouse_id = ${m.warehouseId}::uuid
                 FOR UPDATE`,
    );
    // Defensivo: corpos sem DTO podem trazer a quantidade como string.
    m = { ...m, quantity: Number(m.quantity) };
    if (!Number.isFinite(m.quantity)) throw new BadRequestException('Quantidade inválida.');
    const current = Number(rows[0].quantity);
    const balanceAfter = current + m.quantity;
    if (balanceAfter < 0 && !m.allowNegative) {
      throw new BadRequestException(
        `Stock insuficiente: saldo ${current}, movimento ${m.quantity}`,
      );
    }

    await tx.$executeRaw(
      Prisma.sql`UPDATE stock_items SET quantity = ${balanceAfter}, updated_at = now()
                 WHERE product_id = ${m.productId}::uuid AND warehouse_id = ${m.warehouseId}::uuid`,
    );
    await tx.$executeRaw(
      Prisma.sql`INSERT INTO stock_movements
          (product_id, warehouse_id, type, quantity, unit_cost, balance_after, reference, reference_id, created_by)
        VALUES (${m.productId}::uuid, ${m.warehouseId}::uuid, ${m.type}, ${m.quantity},
                ${m.unitCost ?? null}, ${balanceAfter}, ${m.reference ?? null},
                ${m.referenceId ?? null}::uuid, ${m.createdBy ?? null}::uuid)`,
    );

    // Mantém coerente o espelho global products.stock_qty (soma de todos os
    // armazéns). É a quantidade que o POS/loja online lêem; o detalhe por
    // armazém vive em stock_items + stock_movements (livro append-only).
    await tx.$executeRaw(
      Prisma.sql`UPDATE products SET stock_qty = stock_qty + ${m.quantity}, updated_at = now()
                 WHERE id = ${m.productId}::uuid`,
    );
    if (m.quantity > 0) await StockService.sellWhereItArrives(tx, m.productId, m.warehouseId);
    return balanceAfter;
  }

  /**
   * Chegaram unidades a uma loja que não estava nas escolhidas do produto (entrada,
   * transferência, contagem): passa a vender-se lá também — senão ficavam na prateleira
   * sem aparecer na caixa. Sem escolha (todas) ou stock partilhado, não há nada a fazer.
   * `to_jsonb`: uma empresa ainda sem a coluna devolve null em vez de partir a venda.
   */
  private static async sellWhereItArrives(tx: Prisma.TransactionClient, productId: string, storeId: string): Promise<void> {
    const r = await tx.$queryRaw<{ chosen: unknown; shared: boolean }[]>(
      Prisma.sql`SELECT to_jsonb(p) -> 'store_ids' AS chosen, p.shared_stock AS shared FROM products p WHERE p.id = ${productId}::uuid`);
    const chosen = r?.[0]?.chosen;
    if (r?.[0]?.shared || !Array.isArray(chosen) || !chosen.length || chosen.includes(storeId)) return;
    await tx.$executeRaw(Prisma.sql`UPDATE products SET store_ids = array_append(store_ids, ${storeId}::uuid) WHERE id = ${productId}::uuid`);
  }

  /** A loja tem de existir e estar ativa: um id inventado criava saldos fantasma (unidades a aparecer/desaparecer). */
  static async assertActiveStore(tx: Prisma.TransactionClient, storeId: string): Promise<void> {
    const r = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM stores WHERE id::text = ${storeId} AND is_active = TRUE LIMIT 1`,
    );
    if (!r[0]) throw new BadRequestException('Loja inexistente ou inativa.');
  }

  /**
   * Resolve o armazém destino de uma saída fiscal (venda). Prefere o armazém
   * por defeito; se não houver default, usa o primeiro armazém activo. Devolve
   * null quando o tenant ainda não tem armazéns configurados (retrocompat: a
   * emissão cai no decremento global legado).
   */
  static async resolveDefaultWarehouse(
    tx: Prisma.TransactionClient,
  ): Promise<string | null> {
    // O "local de stock" é a LOJA (o conceito de armazém foi eliminado).
    const rows = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM stores
                 WHERE is_active = TRUE
                 ORDER BY is_default DESC, created_at ASC
                 LIMIT 1`,
    );
    return rows[0]?.id ?? null;
  }

  /**
   * Entrada de stock em lote: dá entrada de `quantity` unidades (movimento IN)
   * com o `unitCost` indicado e actualiza o custo do produto (e o preço de
   * venda, se enviado). O lucro é calculado/mostrado no frontend.
   */
  async stockEntry(
    schema: string,
    input: {
      productId: string;
      warehouseId: string; // id da LOJA, ou 'ALL' = stock partilhado (loja principal)
      quantity: number;
      unitCost: number;
      salePrice?: number | null;
      batchCode?: string | null;
      expiryDate?: string | null;
      minQty?: number | null;
      createdBy?: string | null;
      createdByName?: string | null;
    },
  ): Promise<{ balanceAfter: number }> {
    if (input.quantity <= 0) throw new BadRequestException('A quantidade tem de ser maior que zero.');
    if (input.unitCost < 0) throw new BadRequestException('Custo unitário inválido.');
    return this.prisma.runInTenant(schema, async (tx) => {
      // "Todas as lojas (stock partilhado)" → entra na loja principal (default).
      let storeId = input.warehouseId;
      if (!storeId || storeId === 'ALL') {
        storeId = (await StockService.resolveDefaultWarehouse(tx)) ?? storeId;
      }
      await StockService.assertActiveStore(tx, storeId);
      // CUSTO MÉDIO PONDERADO (CMP): lê o saldo GLOBAL e o custo atuais ANTES da
      // entrada para ponderar o novo custo. Substituir pelo último preço de compra
      // distorcia o CMV/lucro ao reabastecer a preços diferentes.
      const prodRows = await tx.$queryRaw<{ stock_qty: string; cost_price: string }[]>(
        Prisma.sql`SELECT stock_qty, cost_price FROM products WHERE id = ${input.productId}::uuid FOR UPDATE`,
      );
      const oldQty = Number(prodRows[0]?.stock_qty ?? 0);
      const oldCost = Number(prodRows[0]?.cost_price ?? 0);
      const newCost = oldQty > 0
        ? Math.round(((oldQty * oldCost + input.quantity * input.unitCost) / (oldQty + input.quantity)) * 100) / 100
        : input.unitCost; // sem stock anterior (ou negativo) → assume o custo da entrada

      const balanceAfter = await StockService.applyMovement(tx, {
        productId: input.productId,
        warehouseId: storeId,
        type: 'IN',
        quantity: input.quantity,
        unitCost: input.unitCost,
        reference: input.batchCode ? `Entrada de stock (lote ${input.batchCode})` : 'Entrada de stock',
        createdBy: input.createdBy ?? null,
      });
      await tx.$executeRaw(
        Prisma.sql`UPDATE products
                   SET cost_price = ${newCost},
                       unit_price = COALESCE(${input.salePrice ?? null}, unit_price),
                       updated_at = now()
                   WHERE id = ${input.productId}::uuid`,
      );

      // ENGENHARIA DE CUSTOS (automática): se este produto é INGREDIENTE de pratos
      // (ficha técnica), o seu novo custo médio ponderado altera o custo de TODOS
      // os pratos que o usam — recalcula-os já (custo do prato = Σ qtd×custo dos
      // ingredientes). Assim a margem/CMV/lucro ficam SEMPRE reais sem clicar em
      // "recalcular custos". No-op para negócios sem receitas (afeta 0 linhas).
      const hasRecipes = await tx.$queryRaw<{ r: string | null }[]>(
        Prisma.sql`SELECT to_regclass('product_recipes')::text AS r`,
      );
      if (hasRecipes[0]?.r) {
        // Quebra/desperdício: custo real = qtd × (1+quebra/100) × custo. A
        // coluna pode ainda não existir (auto-migração em fundo) — guarda.
        const wc = await tx.$queryRaw<{ n: number }[]>(
          Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_recipes') AND attname = 'waste_pct' AND NOT attisdropped`,
        );
        const wasteFactor = (wc[0]?.n ?? 0) > 0 ? Prisma.sql`(1 + COALESCE(r.waste_pct, 0) / 100)` : Prisma.sql`1`;
        await tx.$executeRaw(
          Prisma.sql`UPDATE products p SET
              cost_price = COALESCE((SELECT SUM(r.quantity * ${wasteFactor} * ing.cost_price)
                                     FROM product_recipes r JOIN products ing ON ing.id = r.ingredient_id
                                     WHERE r.product_id = p.id), 0),
              updated_at = now()
            WHERE p.id IN (SELECT product_id FROM product_recipes WHERE ingredient_id = ${input.productId}::uuid)`,
        );
      }
      // Stock mínimo (opcional) — alerta de reposição por loja.
      if (input.minQty != null && input.minQty >= 0) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE stock_items SET min_qty = ${input.minQty}, updated_at = now()
                     WHERE product_id = ${input.productId}::uuid AND warehouse_id = ${storeId}::uuid`,
        );
      }
      // Lote/validade (opcional) — registado na mesma entrada (sem 2º movimento).
      if (input.batchCode || input.expiryDate) {
        await tx.$executeRaw(
          Prisma.sql`INSERT INTO product_batches (product_id, warehouse_id, batch_code, quantity, expiry_date)
                     VALUES (${input.productId}::uuid, ${storeId}::uuid, ${input.batchCode ?? null},
                             ${input.quantity}, ${input.expiryDate ? Prisma.sql`${input.expiryDate}::date` : Prisma.sql`NULL`})`,
        );
      }
      // Auditoria: entrada de stock fica registada com data e funcionário.
      await this.audit.recordInTx(tx, {
        actorId: input.createdBy ?? null,
        actorName: input.createdByName ?? null,
        action: 'STOCK_IN',
        entity: 'product',
        entityId: input.productId,
        details: {
          storeId, quantity: input.quantity, unitCost: input.unitCost,
          salePrice: input.salePrice ?? null, batchCode: input.batchCode ?? null,
          expiryDate: input.expiryDate ?? null, balanceAfter,
        },
      });
      return { balanceAfter };
    });
  }

  /** Movimentos de stock (livro append-only) com filtros — para consulta. */
  async listMovements(
    schema: string,
    filters: { q?: string; warehouseId?: string; from?: string; to?: string } = {},
  ): Promise<unknown[]> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const conds: Prisma.Sql[] = [];
      if (filters.q?.trim()) {
        const like = `%${filters.q.trim()}%`;
        conds.push(Prisma.sql`(p.name ILIKE ${like} OR p.code ILIKE ${like})`);
      }
      if (filters.warehouseId) conds.push(Prisma.sql`m.warehouse_id = ${filters.warehouseId}::uuid`);
      if (filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)) conds.push(Prisma.sql`m.created_at >= ${filters.from}::date`);
      if (filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to)) conds.push(Prisma.sql`m.created_at < (${filters.to}::date + 1)`);
      const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
      return tx.$queryRaw(
        Prisma.sql`SELECT m.created_at, m.type, m.quantity, m.balance_after, m.reference,
                          p.name AS product_name, p.code AS product_code, w.name AS warehouse_name,
                          u.name AS created_by
                   FROM stock_movements m
                   JOIN products p ON p.id = m.product_id
                   LEFT JOIN stores w ON w.id = m.warehouse_id
                   LEFT JOIN users u ON u.id = m.created_by
                   ${where}
                   ORDER BY m.created_at DESC
                   LIMIT 500`,
      );
    });
  }

  /**
   * Análise de stock: por produto/loja, calcula stock actual, valor em stock,
   * unidades vendidas e entradas no período, previsão de venda/dia e dias de
   * stock restantes. Filtros: período, loja, categoria e estado do stock.
   */
  async stockAnalysis(
    schema: string,
    filters: {
      from?: string; to?: string;
      warehouseId?: string; categoryId?: string;
      state?: 'all' | 'positive' | 'zero' | 'negative' | 'low';
      /** Como o Vendus: várias lojas/categorias/marcas/estados de uma vez. */
      warehouseIds?: string[]; categoryIds?: string[]; brands?: string[];
      states?: Array<'positive' | 'nonpositive' | 'low'>;
    } = {},
  ): Promise<{
    rows: Array<Record<string, unknown>>;
    summary: { stockValue: number; products: number; positive: number; unitsSold: number; forecastValue: number };
    period: { from: string; to: string; days: number };
  }> {
    const to = filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to) ? filters.to : luandaDate();
    const from = filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)
      ? filters.from
      : luandaDate(Date.now() - 30 * 86400000);
    const days = Math.max(1, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000) + 1);

    return this.prisma.runInTenant(schema, async (tx) => {
      const conds: Prisma.Sql[] = [];
      const UUID = /^[0-9a-f-]{36}$/i;
      const whs = [...(filters.warehouseIds ?? []), ...(filters.warehouseId ? [filters.warehouseId] : [])].filter((x) => UUID.test(x));
      const cats = [...(filters.categoryIds ?? []), ...(filters.categoryId ? [filters.categoryId] : [])].filter((x) => UUID.test(x));
      const brands = (filters.brands ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 200);
      if (whs.length) conds.push(Prisma.sql`si.warehouse_id IN (${Prisma.join(whs.map((x) => Prisma.sql`${x}::uuid`))})`);
      if (cats.length) conds.push(Prisma.sql`p.category_id IN (${Prisma.join(cats.map((x) => Prisma.sql`${x}::uuid`))})`);
      if (brands.length) conds.push(Prisma.sql`p.brand IN (${Prisma.join(brands)})`);
      // Estado do Stock (Vendus): Positivo, Negativo ou Nulo, Menor que Alerta — vários = OU.
      const st = (filters.states ?? []).map((x) => x === 'positive' ? Prisma.sql`si.quantity > 0` : x === 'nonpositive' ? Prisma.sql`si.quantity <= 0` : x === 'low' ? Prisma.sql`si.quantity <= si.min_qty` : null).filter((x): x is Prisma.Sql => !!x);
      if (st.length) conds.push(Prisma.sql`(${Prisma.join(st, ' OR ')})`);
      if (filters.state === 'positive') conds.push(Prisma.sql`si.quantity > 0`);
      else if (filters.state === 'zero') conds.push(Prisma.sql`si.quantity = 0`);
      else if (filters.state === 'negative') conds.push(Prisma.sql`si.quantity < 0`);
      else if (filters.state === 'low') conds.push(Prisma.sql`si.quantity <= si.min_qty`);
      const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;

      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>(
        // DESEMPENHO (pentest 2026-11): antes um LATERAL percorria stock_movements
        // para CADA artigo×loja (16 s com 1 500 artigos × 8 lojas). Agora agrega-se
        // o período UMA vez, por artigo e loja, e junta-se.
        Prisma.sql`
          WITH mv AS (
            SELECT m.product_id, m.warehouse_id,
                   SUM(CASE WHEN m.type = 'OUT' THEN -m.quantity ELSE 0 END) AS units_sold,
                   SUM(CASE WHEN m.type = 'IN'  THEN  m.quantity ELSE 0 END) AS units_in
            FROM stock_movements m
            WHERE m.created_at >= ${from}::date AND m.created_at < (${to}::date + 1)
            GROUP BY m.product_id, m.warehouse_id
          ),
          -- Última entrada em stock (por artigo e loja) e última compra ao fornecedor.
          ent AS (
            SELECT DISTINCT ON (m.product_id, m.warehouse_id) m.product_id, m.warehouse_id,
                   m.created_at AS last_in_at, m.quantity AS last_in_qty
            FROM stock_movements m WHERE m.type = 'IN' AND m.quantity > 0
            ORDER BY m.product_id, m.warehouse_id, m.created_at DESC
          ),
          po AS (
            SELECT DISTINCT ON (pi.product_id) pi.product_id, pi.unit_cost AS last_buy_price,
                   o.order_date AS last_order_at, pi.quantity AS last_order_qty
            FROM purchase_order_items pi JOIN purchase_orders o ON o.id = pi.po_id
            WHERE pi.product_id IS NOT NULL AND o.status <> 'CANCELLED'
            ORDER BY pi.product_id, o.order_date DESC, o.created_at DESC
          )
          SELECT p.id AS product_id, p.code AS product_code, p.name AS product_name,
                 c.name AS category_name,
                 w.id AS store_id, w.name AS store_name,
                 p.cost_price, p.unit_price, si.quantity,
                 (si.quantity * p.cost_price) AS stock_value,
                 COALESCE(mv.units_sold, 0) AS units_sold,
                 COALESCE(mv.units_in, 0) AS units_in,
                 p.brand, si.min_qty,
                 ent.last_in_at, ent.last_in_qty,
                 po.last_buy_price, po.last_order_at, po.last_order_qty
          FROM stock_items si
          JOIN products p ON p.id = si.product_id
          JOIN stores w ON w.id = si.warehouse_id
          LEFT JOIN product_categories c ON c.id = p.category_id
          LEFT JOIN mv ON mv.product_id = si.product_id AND mv.warehouse_id = si.warehouse_id
          LEFT JOIN ent ON ent.product_id = si.product_id AND ent.warehouse_id = si.warehouse_id
          LEFT JOIN po ON po.product_id = si.product_id
          ${where}
          ORDER BY p.name, w.name`,
      );

      const enriched: Array<Record<string, unknown>> = rows.map((r) => {
        const qty = Number(r.quantity) || 0;
        const sold = Number(r.units_sold) || 0;
        const perDay = sold / days;
        const daysLeft = perDay > 0 ? qty / perDay : null;
        return {
          ...r,
          sales_per_day: Math.round(perDay * 100) / 100,
          days_left: daysLeft != null ? Math.round(daysLeft) : null,
        };
      });

      const summary = {
        stockValue: enriched.reduce((s, r) => s + (Number(r.stock_value) || 0), 0),
        products: new Set(enriched.map((r) => r.product_id)).size,
        positive: enriched.filter((r) => (Number(r.quantity) || 0) > 0).length,
        unitsSold: enriched.reduce((s, r) => s + (Number(r.units_sold) || 0), 0),
        // Previsão = valor de venda das unidades estimadas para os próximos `days` dias.
        forecastValue: enriched.reduce((s, r) => s + (Number(r.sales_per_day) || 0) * days * (Number(r.unit_price) || 0), 0),
      };

      return { rows: enriched, summary, period: { from, to, days } };
    });
  }

  /**
   * Transferência de stock entre duas LOJAS: saída (TRANSFER) na loja de origem
   * e entrada (TRANSFER) na loja de destino, na MESMA transacção. O total global
   * (products.stock_qty) não muda — só muda a distribuição por loja.
   */
  async transfer(
    schema: string,
    input: {
      productId: string;
      fromStoreId: string;
      toStoreId: string;
      quantity: number;
      note?: string | null;
      createdBy?: string | null;
    },
  ): Promise<{ fromBalance: number; toBalance: number }> {
    if (input.quantity <= 0) throw new BadRequestException('A quantidade tem de ser maior que zero.');
    if (input.fromStoreId === input.toStoreId) throw new BadRequestException('Escolha lojas diferentes para a transferência.');
    return this.prisma.runInTenant(schema, async (tx) => {
      await StockService.assertActiveStore(tx, input.fromStoreId);
      await StockService.assertActiveStore(tx, input.toStoreId);
      const ref = input.note?.trim() ? `Transferência — ${input.note.trim()}` : 'Transferência entre lojas';
      // Saída na origem (bloqueia se não houver stock suficiente).
      const fromBalance = await StockService.applyMovement(tx, {
        productId: input.productId, warehouseId: input.fromStoreId,
        type: 'TRANSFER', quantity: -input.quantity,
        reference: ref, createdBy: input.createdBy ?? null, allowNegative: false,
      });
      // Entrada no destino.
      const toBalance = await StockService.applyMovement(tx, {
        productId: input.productId, warehouseId: input.toStoreId,
        type: 'TRANSFER', quantity: input.quantity,
        reference: ref, createdBy: input.createdBy ?? null, allowNegative: true,
      });
      await moveLots(tx, input.productId, input.fromStoreId, input.toStoreId, input.quantity);
      // Auditoria: fica registado QUEM transferiu, o quê e entre que lojas.
      await this.audit.recordInTx(tx, {
        actorId: input.createdBy ?? null, actorName: null,
        action: 'STOCK_TRANSFER', entity: 'product', entityId: input.productId,
        details: { fromStoreId: input.fromStoreId, toStoreId: input.toStoreId, quantity: input.quantity, note: input.note ?? null },
      });
      return { fromBalance, toBalance };
    });
  }

  /** Acerto de inventário: fixa o saldo absoluto e regista a diferença como ADJUST. */
  async adjust(
    schema: string,
    input: {
      productId: string;
      warehouseId: string;
      newQuantity: number;
      reason?: string;
      createdBy?: string | null;
    },
  ): Promise<{ balanceAfter: number }> {
    if (input.newQuantity < 0) {
      throw new BadRequestException('Saldo não pode ser negativo');
    }
    return this.prisma.runInTenant(schema, async (tx) => {
      await StockService.assertActiveStore(tx, input.warehouseId);
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM products WHERE id = ${input.productId}::uuid FOR UPDATE`);
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO stock_items (product_id, warehouse_id, quantity)
                   VALUES (${input.productId}::uuid, ${input.warehouseId}::uuid, 0)
                   ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
      );
      const rows = await tx.$queryRaw<{ quantity: string }[]>(
        Prisma.sql`SELECT quantity FROM stock_items
                   WHERE product_id = ${input.productId}::uuid AND warehouse_id = ${input.warehouseId}::uuid
                   FOR UPDATE`,
      );
      const current = Number(rows[0].quantity);
      const delta = input.newQuantity - current;
      const balanceAfter = await StockService.applyMovement(tx, {
        productId: input.productId,
        warehouseId: input.warehouseId,
        type: 'ADJUST',
        quantity: delta,
        reference: input.reason ?? 'Acerto de inventário',
        createdBy: input.createdBy ?? null,
      });
      if (delta < 0) await fitLots(tx, input.productId, input.warehouseId);
      // Auditoria: fica registado QUEM ajustou, de quanto para quanto e porquê.
      await this.audit.recordInTx(tx, {
        actorId: input.createdBy ?? null, actorName: null,
        action: 'STOCK_ADJUST', entity: 'product', entityId: input.productId,
        details: { storeId: input.warehouseId, from: current, to: input.newQuantity, delta, reason: input.reason ?? null },
      });
      return { balanceAfter };
    });
  }
}
