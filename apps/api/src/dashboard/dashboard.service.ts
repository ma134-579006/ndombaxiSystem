import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FORECAST_WINDOW, monthForecast, type MonthForecast } from './month-forecast';

/**
 * VENDAS LÍQUIDAS DE DEVOLUÇÕES — a mesma regra dos Relatórios e dos Lucros:
 * faturas FT/FS não anuladas (+) e notas de crédito das devoluções PARCIAIS (−).
 * As notas de crédito de uma anulação total não entram: a venda já sai por estar anulada.
 * Antes o dashboard somava só as faturas: com devoluções, «Faturação Hoje» (Lucros)
 * e o gráfico/«Vendas por loja»/«Mais vendidos» mostravam valores diferentes.
 * `sale` = 1 por venda (conta faturas), 0 nas devoluções.
 */
const NET_SALES = Prisma.sql`(
  SELECT i.id, i.store_id, i.invoice_date, i.system_entry_date,
         i.net_total AS net, i.iva_total AS iva, i.gross_total AS gross, 1 AS sale
    FROM invoices i WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')
  UNION ALL
  SELECT nc.id, nc.store_id, nc.invoice_date, nc.system_entry_date,
         -nc.net_total, -nc.iva_total, -nc.gross_total, 0
    FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id
   WHERE nc.doc_type = 'NC' AND nc.status = 'N' AND src.status <> 'A' AND src.doc_type IN ('FT','FS')
)`;

export interface SalesSummary {
  invoiceCount: number;
  netTotal: number;
  ivaTotal: number;
  grossTotal: number;
  averageTicket: number;
}

export interface SalesByDay {
  day: string;
  grossTotal: number;
  invoiceCount: number;
}

export interface TopProduct {
  productCode: string;
  description: string;
  quantity: number;
  grossTotal: number;
}

/** Intervalos suportados pelos gráficos do dashboard em tempo real. */
export type SalesRange = 'today' | 'yesterday' | '7d' | '1m' | '3m' | '6m' | '1y';

export const SALES_RANGES: readonly SalesRange[] = [
  'today',
  'yesterday',
  '7d',
  '1m',
  '3m',
  '6m',
  '1y',
] as const;

export type SeriesGranularity = 'hour' | 'day' | 'week' | 'month';

export interface SalesSeriesPoint {
  /** Início do balde temporal (ISO 8601). */
  bucket: string;
  grossTotal: number;
  ivaTotal: number;
  invoiceCount: number;
  /** Valor (c/ IVA) anulado nesse balde (status 'A'). */
  cancelledTotal: number;
  /** Gastos/despesas registados nesse balde (módulo Despesas). */
  expenseTotal: number;
}

export interface SalesSeries {
  range: SalesRange;
  granularity: SeriesGranularity;
  points: SalesSeriesPoint[];
  summary: SalesSummary;
}

/**
 * Configuração de cada intervalo: granularidade do balde + janela temporal
 * (expressões SQL fixas — sem input do utilizador, logo seguras com Prisma.raw).
 * Os limites usam `now()` no fuso da BD para alinhar com o relógio de vendas.
 */
const RANGE_CONFIG: Record<
  SalesRange,
  { granularity: SeriesGranularity; start: string; end: string }
> = {
  today: { granularity: 'hour', start: "date_trunc('day', now())", end: 'now()' },
  yesterday: {
    granularity: 'hour',
    start: "date_trunc('day', now()) - interval '1 day'",
    end: "date_trunc('day', now())",
  },
  '7d': {
    granularity: 'day',
    start: "date_trunc('day', now()) - interval '6 days'",
    end: 'now()',
  },
  '1m': {
    granularity: 'day',
    start: "date_trunc('day', now()) - interval '1 month'",
    end: 'now()',
  },
  '3m': {
    granularity: 'week',
    start: "date_trunc('week', now()) - interval '3 months'",
    end: 'now()',
  },
  '6m': {
    granularity: 'month',
    start: "date_trunc('month', now()) - interval '6 months'",
    end: 'now()',
  },
  '1y': {
    granularity: 'month',
    start: "date_trunc('month', now()) - interval '1 year'",
    end: 'now()',
  },
};

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Série temporal de vendas para os gráficos em tempo real. Cada intervalo
   * (`today`, `yesterday`, `7d`, `1m`, `3m`, `6m`, `1y`) usa a granularidade
   * adequada — horária para o(s) dia(s), diária/semanal/mensal para janelas
   * mais largas — agrupando por `system_entry_date` (timestamp da emissão).
   */
  async salesSeries(schema: string, range: SalesRange = '7d', storeId?: string): Promise<SalesSeries> {
    const cfg = RANGE_CONFIG[range] ?? RANGE_CONFIG['7d'];
    const store = storeId ? Prisma.sql` AND store_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { bucket: Date; gross: string; iva: string; net: string; count: number; cancelled: string }[]
      >(
        Prisma.sql`SELECT bucket, COALESCE(SUM(gross), 0) AS gross, COALESCE(SUM(iva), 0) AS iva,
                          COALESCE(SUM(net), 0) AS net, COALESCE(SUM(sale), 0)::int AS count,
                          COALESCE(SUM(cancelled), 0) AS cancelled
                   FROM (
                     SELECT date_trunc(${cfg.granularity}, system_entry_date) AS bucket, gross, iva, net, sale, 0 AS cancelled
                       FROM ${NET_SALES} s
                      WHERE system_entry_date >= ${Prisma.raw(cfg.start)} AND system_entry_date < ${Prisma.raw(cfg.end)}${store}
                     UNION ALL
                     SELECT date_trunc(${cfg.granularity}, system_entry_date), 0, 0, 0, 0, gross_total
                       FROM invoices
                      WHERE status = 'A' AND doc_type IN ('FT','FS')
                        AND system_entry_date >= ${Prisma.raw(cfg.start)} AND system_entry_date < ${Prisma.raw(cfg.end)}${store}
                   ) x
                   GROUP BY bucket
                   ORDER BY bucket`,
      );

      // Gastos/despesas por balde (mesmo intervalo/granularidade). Só a nível de
      // EMPRESA (não há gasto por loja); numa vista por loja não se mostram.
      const expByBucket = new Map<string, number>();
      if (!storeId) {
        const hasExp = await tx.$queryRaw<{ reg: string | null }[]>(
          Prisma.sql`SELECT to_regclass('expenses')::text AS reg`,
        );
        if (hasExp[0]?.reg) {
          const exp = await tx.$queryRaw<{ bucket: Date; total: string }[]>(
            Prisma.sql`SELECT date_trunc(${cfg.granularity}, expense_date) AS bucket,
                              COALESCE(SUM(amount),0) AS total
                       FROM expenses
                       WHERE expense_date >= (${Prisma.raw(cfg.start)})::date
                         AND expense_date < (${Prisma.raw(cfg.end)})::date + 1
                       GROUP BY bucket`,
          );
          for (const e of exp) expByBucket.set(new Date(e.bucket).toISOString(), Number(e.total));
        }
      }

      const points: SalesSeriesPoint[] = rows.map((r) => ({
        bucket: r.bucket.toISOString(),
        grossTotal: Number(r.gross),
        ivaTotal: Number(r.iva),
        invoiceCount: r.count,
        cancelledTotal: Number(r.cancelled),
        expenseTotal: expByBucket.get(r.bucket.toISOString()) ?? 0,
      }));

      // Totais do período derivam dos baldes (uma só passagem pela BD).
      let count = 0;
      let net = 0;
      let iva = 0;
      let gross = 0;
      for (const r of rows) {
        count += r.count;
        net += Number(r.net);
        iva += Number(r.iva);
        gross += Number(r.gross);
      }

      return {
        range,
        granularity: cfg.granularity,
        points,
        summary: {
          invoiceCount: count,
          netTotal: Math.round(net * 100) / 100,
          ivaTotal: Math.round(iva * 100) / 100,
          grossTotal: Math.round(gross * 100) / 100,
          averageTicket: count > 0 ? Math.round((gross / count) * 100) / 100 : 0,
        },
      };
    });
  }

  /** Resumo de vendas do dia (KPIs do topo do dashboard). */
  async salesToday(schema: string, storeId?: string): Promise<SalesSummary> {
    const store = storeId ? Prisma.sql` AND store_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { count: number; net: string; iva: string; gross: string }[]
      >(
        Prisma.sql`SELECT COALESCE(SUM(sale), 0)::int AS count,
                          COALESCE(SUM(net), 0) AS net,
                          COALESCE(SUM(iva), 0) AS iva,
                          COALESCE(SUM(gross), 0) AS gross
                   FROM ${NET_SALES} s
                   WHERE invoice_date = CURRENT_DATE${store}`,
      );
      return this.toSummary(rows[0]);
    });
  }

  /**
   * Vendas de HOJE por LOJA (multi-loja): o gestor vê em tempo real o que se
   * passa em cada loja (principal e secundárias). Lojas sem vendas aparecem a 0.
   */
  async salesTodayByStore(schema: string, storeId?: string, days = 1): Promise<
    { storeId: string; storeName: string; isDefault: boolean; invoiceCount: number; grossTotal: number }[]
  > {
    const store = storeId ? Prisma.sql` AND s.id = ${storeId}::uuid` : Prisma.empty;
    const d = Math.min(Math.max(Math.trunc(days), 1), 366);
    // Janela: últimos `days` dias (1 = hoje).
    const since = Prisma.sql`(CURRENT_DATE - ${d - 1}::int)`;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { store_id: string; store_name: string; is_default: boolean; count: number; gross: string }[]
      >(
        Prisma.sql`SELECT s.id AS store_id, s.name AS store_name, s.is_default,
                          COALESCE(SUM(i.sale), 0)::int AS count,
                          COALESCE(SUM(i.gross), 0) AS gross
                   FROM stores s
                   LEFT JOIN ${NET_SALES} i ON i.store_id = s.id AND i.invoice_date >= ${since}
                   WHERE s.is_active = TRUE${store}
                   GROUP BY s.id, s.name, s.is_default
                   ORDER BY s.is_default DESC, s.name`,
      );
      return rows.map((r) => ({
        storeId: r.store_id,
        storeName: r.store_name,
        isDefault: r.is_default,
        invoiceCount: r.count,
        grossTotal: Number(r.gross),
      }));
    });
  }

  /** Vendas dos últimos `days` dias, agrupadas por dia (para o gráfico). */
  async salesByDay(schema: string, days = 30, storeId?: string): Promise<SalesByDay[]> {
    const span = Math.min(Math.max(days, 1), 365);
    const store = storeId ? Prisma.sql` AND store_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { day: Date; gross: string; count: number }[]
      >(
        Prisma.sql`SELECT invoice_date AS day,
                          COALESCE(SUM(gross), 0) AS gross,
                          COALESCE(SUM(sale), 0)::int AS count
                   FROM ${NET_SALES} s
                   WHERE invoice_date >= CURRENT_DATE - (${span}::int - 1) * INTERVAL '1 day'${store}
                   GROUP BY invoice_date
                   ORDER BY invoice_date`,
      );
      return rows.map((r) => ({
        day: r.day.toISOString().slice(0, 10),
        grossTotal: Number(r.gross),
        invoiceCount: r.count,
      }));
    });
  }

  /** Previsão do mês (ver month-forecast.ts), em dias de Luanda como os cartões de faturação. */
  async monthForecast(schema: string, storeId?: string): Promise<MonthForecast> {
    const store = storeId ? Prisma.sql` AND store_id = ${storeId}::uuid` : Prisma.empty;
    const start = Prisma.sql`((((now() AT TIME ZONE 'Africa/Luanda')::date - ${FORECAST_WINDOW}::int)::timestamp) AT TIME ZONE 'Africa/Luanda')`;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ day: string; net: string; gross: string }[]>(
        Prisma.sql`SELECT ((system_entry_date AT TIME ZONE 'Africa/Luanda')::date)::text AS day, SUM(net) AS net, SUM(gross) AS gross
                   FROM ${NET_SALES} s WHERE system_entry_date >= ${start}${store} GROUP BY 1`);
      const [meta] = await tx.$queryRaw<{ today: string; older: boolean }[]>(
        Prisma.sql`SELECT ((now() AT TIME ZONE 'Africa/Luanda')::date)::text AS today,
                          EXISTS (SELECT 1 FROM invoices WHERE doc_type IN ('FT','FS') AND status = 'N' AND system_entry_date < ${start}${store}) AS older`);
      return monthForecast(rows.map((r) => ({ day: r.day, net: Number(r.net), gross: Number(r.gross) })), meta.today, meta.older);
    });
  }

  /** Produtos mais vendidos por valor bruto. */
  /** `period=today`: só as vendas de hoje ("Mais Vendidos | Hoje", como no Vendus). Sem período: de sempre. */
  async topProducts(schema: string, limit = 10, storeId?: string, period?: string): Promise<TopProduct[]> {
    const n = Math.min(Math.max(limit, 1), 100);
    const store = (a: string) => (storeId ? Prisma.sql` AND ${Prisma.raw(a)}.store_id = ${storeId}::uuid` : Prisma.empty);
    const when = (a: string) => (period === 'today' ? Prisma.sql` AND ${Prisma.raw(a)}.invoice_date = CURRENT_DATE` : Prisma.empty);
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { product_code: string; description: string; qty: string; gross: string }[]
      >(
        // Vendido − devolvido (devoluções parciais), como nos Relatórios.
        Prisma.sql`SELECT product_code, MAX(description) AS description, SUM(qty) AS qty, SUM(gross) AS gross
                   FROM (
                     SELECT ii.product_code, ii.description, ii.quantity AS qty, ii.gross_amount AS gross
                       FROM invoice_items ii
                       JOIN invoices i ON i.id = ii.invoice_id AND i.status = 'N' AND i.doc_type IN ('FT','FS')${store('i')}${when('i')}
                     UNION ALL
                     SELECT nii.product_code, NULL, -nii.quantity, -nii.gross_amount
                       FROM invoice_items nii
                       JOIN invoices nc ON nc.id = nii.invoice_id AND nc.doc_type = 'NC' AND nc.status = 'N'${store('nc')}${when('nc')}
                       JOIN invoices src ON src.id = nc.source_invoice_id AND src.status <> 'A'
                   ) x
                   GROUP BY product_code
                   HAVING SUM(qty) > 0
                   ORDER BY gross DESC
                   LIMIT ${n}`,
      );
      return rows.map((r) => ({
        productCode: r.product_code,
        description: r.description,
        quantity: Number(r.qty),
        grossTotal: Number(r.gross),
      }));
    });
  }

  /** Produtos abaixo do stock mínimo (alerta de reposição). */
  async lowStock(schema: string, storeId?: string): Promise<
    { productCode: string; productName: string; warehouseCode: string; quantity: number; minQty: number }[]
  > {
    const store = storeId ? Prisma.sql` AND si.warehouse_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { product_code: string; product_name: string; warehouse_code: string; quantity: string; min_qty: string }[]
      >(
        Prisma.sql`SELECT p.code AS product_code, p.name AS product_name, w.code AS warehouse_code,
                          si.quantity, si.min_qty
                   FROM stock_items si
                   JOIN products p ON p.id = si.product_id
                   JOIN stores w ON w.id = si.warehouse_id
                   WHERE p.is_active = TRUE AND si.min_qty > 0 AND si.quantity <= si.min_qty${store}
                   ORDER BY p.name`,
      );
      return rows.map((r) => ({
        productCode: r.product_code,
        productName: r.product_name,
        warehouseCode: r.warehouse_code,
        quantity: Number(r.quantity),
        minQty: Number(r.min_qty),
      }));
    });
  }

  private toSummary(r: { count: number; net: string; iva: string; gross: string }): SalesSummary {
    const grossTotal = Number(r.gross);
    return {
      invoiceCount: r.count,
      netTotal: Number(r.net),
      ivaTotal: Number(r.iva),
      grossTotal,
      averageTicket: r.count > 0 ? Math.round((grossTotal / r.count) * 100) / 100 : 0,
    };
  }
}
