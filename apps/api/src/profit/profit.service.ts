import { luandaDate } from '../common/luanda-date';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface ProfitSummary {
  from: string;
  to: string;
  salesGross: number; // vendas com IVA
  salesNet: number; // vendas sem IVA (base tributável)
  ivaTotal: number; // IVA cobrado
  costTotal: number; // custo das mercadorias vendidas (CMV)
  grossProfit: number; // lucro bruto = vendas líquidas − custo
  marginPct: number; // margem bruta % sobre vendas líquidas
  otherExpenses: number; // despesas operacionais reais do período (módulo Despesas)
  netProfit: number; // lucro líquido = bruto − despesas
  salesCount: number;
  ticketAvg: number; // venda média
  cancelledCount: number; // nº de vendas anuladas no período
  cancelledAmount: number; // valor (c/ IVA) anulado no período
}

export interface ProfitPoint {
  bucket: string;
  salesNet: number;
  cost: number;
  profit: number;
}

export interface ProfitProduct {
  productCode: string;
  description: string;
  qty: number;
  salesNet: number;
  cost: number;
  profit: number;
  marginPct: number;
  /** Vendas com IVA (coluna «Vendas c/IVA» do relatório, como no Vendus). */
  salesGross?: number;
  /** Nº de documentos de venda com este produto. */
  sales?: number;
  /** Nº de notas de crédito (retificações) com este produto no período. */
  rectifications?: number;
}

export interface ProfitAbcRow {
  productCode: string;
  description: string;
  sales: number;
  sharePct: number;
  cumulativePct: number;
  abcClass: 'A' | 'B' | 'C';
}

/**
 * Lucros da empresa (gestor): vendas, custo (CMV), lucro bruto e líquido,
 * num período [from, to]. Só conta facturas NÃO anuladas (status != 'A').
 * O lucro bruto = vendas líquidas − custo das mercadorias vendidas; o líquido
 * subtrai despesas aproximadas (sangrias de caixa) — base honesta e auditável.
 */
@Injectable()
export class ProfitService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Período em dias de LUANDA (UTC+1). Antes usava setHours() no fuso do servidor
   * (UTC na nuvem): as vendas das 00:00–01:00 de Luanda caíam no dia anterior (AUD-006).
   */
  private range(from?: string, to?: string): { from: Date; to: Date; fromDay: string; toDay: string } {
    // Só datas de calendário reais (2026-13-45 dava «Invalid Date» e a consulta rebentava).
    const valid = (d: string) => !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
    const day = (v: string | undefined, fallback: string) => {
      const d = v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '';
      return d && valid(d) ? d : fallback;
    };
    const toDay = day(to, luandaDate());
    const fromDay = day(from, luandaDate(Date.parse(`${toDay}T12:00:00Z`) - 29 * 86400000));
    return { from: new Date(`${fromDay}T00:00:00.000+01:00`), to: new Date(`${toDay}T23:59:59.999+01:00`), fromDay, toDay };
  }

  /** Condição opcional de loja (multi-loja). */
  private storeCond(storeId?: string): Prisma.Sql {
    return storeId ? Prisma.sql` AND i.store_id = ${storeId}::uuid` : Prisma.empty;
  }

  async summary(schema: string, from?: string, to?: string, storeId?: string): Promise<ProfitSummary> {
    const { from: f, to: t, fromDay, toDay } = this.range(from, to);
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<
        { sales_net: string; iva: string; sales_gross: string; cost: string; n: string }[]
      >(
        Prisma.sql`
          SELECT COALESCE(SUM(ii.net_amount),0) AS sales_net,
                 COALESCE(SUM(ii.iva_amount),0) AS iva,
                 COALESCE(SUM(ii.gross_amount),0) AS sales_gross,
                 COALESCE(SUM(ii.unit_cost * ii.quantity),0) AS cost,
                 COUNT(DISTINCT i.id) AS n
          FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
          WHERE i.status <> 'A' AND i.doc_type IN ('FT','FS')
            AND i.system_entry_date BETWEEN ${f} AND ${t}
            ${this.storeCond(storeId)}`,
      );
      const r = rows[0];
      // Devoluções PARCIAIS (NC cuja fatura de origem NÃO está anulada) descontam
      // vendas/IVA/custo. As anulações totais já saem por status <> 'A' acima.
      const ncRows = await tx.$queryRaw<{ net: string; iva: string; gross: string; cost: string }[]>(
        Prisma.sql`
          SELECT COALESCE(SUM(nii.net_amount),0) AS net, COALESCE(SUM(nii.iva_amount),0) AS iva,
                 COALESCE(SUM(nii.gross_amount),0) AS gross, COALESCE(SUM(nii.unit_cost * nii.quantity),0) AS cost
          FROM invoices nc JOIN invoice_items nii ON nii.invoice_id = nc.id
          JOIN invoices src ON src.id = nc.source_invoice_id
          WHERE nc.doc_type = 'NC' AND src.status <> 'A'
            AND nc.system_entry_date BETWEEN ${f} AND ${t}
            ${storeId ? Prisma.sql` AND nc.store_id = ${storeId}::uuid` : Prisma.empty}`,
      );
      const ncT = ncRows[0];
      const salesNet = Number(r.sales_net) - Number(ncT.net);
      const ivaTotal = Number(r.iva) - Number(ncT.iva);
      const salesGross = Number(r.sales_gross) - Number(ncT.gross);
      const costTotal = Number(r.cost) - Number(ncT.cost);
      const salesCount = Number(r.n);

      // Despesas operacionais reais do período (renda, salários, energia…),
      // registadas no módulo de Despesas. Guarda to_regclass para tenants
      // antigos que ainda não tenham a tabela `expenses` (devolve 0).
      // As despesas operacionais são da EMPRESA (sem loja). Numa vista por loja
      // (storeId), não as subtraímos para não distorcer o lucro dessa loja.
      let otherExpenses = 0;
      const hasExpenses = await tx.$queryRaw<{ reg: string | null }[]>(
        Prisma.sql`SELECT to_regclass('expenses')::text AS reg`,
      );
      if (!storeId && hasExpenses[0]?.reg) {
        const exp = await tx.$queryRaw<{ total: string }[]>(
          Prisma.sql`SELECT COALESCE(SUM(amount),0) AS total FROM expenses
                     WHERE expense_date BETWEEN ${fromDay}::date AND ${toDay}::date`, // dias de Luanda (não o timestamp em UTC)
        );
        otherExpenses = Number(exp[0].total);
      }

      // Vendas anuladas no período (status 'A') — mostradas no dashboard/lucros.
      const canc = await tx.$queryRaw<{ amount: string; n: string }[]>(
        Prisma.sql`SELECT COALESCE(SUM(gross_total),0) AS amount, COUNT(*)::int AS n
                   FROM invoices i
                   WHERE i.status = 'A' AND i.doc_type IN ('FT','FS')
                     AND i.system_entry_date BETWEEN ${f} AND ${t}
                     ${this.storeCond(storeId)}`,
      );
      const cancelledAmount = Number(canc[0].amount);
      const cancelledCount = Number(canc[0].n);

      const grossProfit = round2(salesNet - costTotal);
      const netProfit = round2(grossProfit - otherExpenses);
      const marginPct = salesNet > 0 ? round2((grossProfit / salesNet) * 100) : 0;
      const ticketAvg = salesCount > 0 ? round2(salesGross / salesCount) : 0;

      return {
        from: f.toISOString(), to: t.toISOString(),
        salesGross: round2(salesGross), salesNet: round2(salesNet), ivaTotal: round2(ivaTotal),
        costTotal: round2(costTotal), grossProfit, marginPct, otherExpenses: round2(otherExpenses),
        netProfit, salesCount, ticketAvg,
        cancelledCount, cancelledAmount: round2(cancelledAmount),
      };
    });
  }

  /** Série temporal (granularidade automática: dia até 60d, senão semana). */
  async series(schema: string, from?: string, to?: string, storeId?: string): Promise<ProfitPoint[]> {
    const { from: f, to: t } = this.range(from, to);
    const spanDays = Math.ceil((t.getTime() - f.getTime()) / 86400000);
    const gran = spanDays <= 62 ? 'day' : spanDays <= 366 ? 'week' : 'month';
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<ProfitPoint[]>(
        Prisma.sql`
          SELECT to_char(date_trunc(${gran}, x.at AT TIME ZONE 'Africa/Luanda'), 'YYYY-MM-DD') AS bucket,
                 ROUND(SUM(x.net), 2)::float AS "salesNet",
                 ROUND(SUM(x.cost), 2)::float AS cost,
                 ROUND(SUM(x.net) - SUM(x.cost), 2)::float AS profit
          FROM (
            SELECT i.system_entry_date AS at, ii.net_amount AS net, ii.unit_cost * ii.quantity AS cost
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            WHERE i.status <> 'A' AND i.doc_type IN ('FT','FS')
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
            UNION ALL
            -- Devoluções PARCIAIS (NC de fatura não anulada) descontam, como no resumo (AUD-005).
            SELECT i.system_entry_date, -ii.net_amount, -(ii.unit_cost * ii.quantity)
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            JOIN invoices src ON src.id = i.source_invoice_id
            WHERE i.doc_type = 'NC' AND src.status <> 'A'
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
          ) x
          GROUP BY 1 ORDER BY 1`,
      ),
    );
  }

  /** Lucro por produto (top, ordenado por lucro). */
  async byProduct(schema: string, from?: string, to?: string, storeId?: string): Promise<ProfitProduct[]> {
    const { from: f, to: t } = this.range(from, to);
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<ProfitProduct[]>(
        Prisma.sql`
          SELECT x.code AS "productCode", MAX(x.description) AS description,
                 ROUND(SUM(x.gross), 2)::float AS "salesGross",
                 COUNT(DISTINCT x.sale_id)::int AS sales,
                 ROUND(SUM(x.qty), 3)::float AS qty,
                 ROUND(SUM(x.net), 2)::float AS "salesNet",
                 ROUND(SUM(x.cost), 2)::float AS cost,
                 ROUND(SUM(x.net) - SUM(x.cost), 2)::float AS profit,
                 CASE WHEN SUM(x.net) > 0
                      THEN ROUND((SUM(x.net) - SUM(x.cost)) / SUM(x.net) * 100, 1)::float
                      ELSE 0 END AS "marginPct"
          FROM (
            SELECT ii.product_code AS code, ii.description, i.id AS sale_id, ii.gross_amount AS gross, ii.quantity AS qty,
                   ii.net_amount AS net, ii.unit_cost * ii.quantity AS cost
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            WHERE i.status <> 'A' AND i.doc_type IN ('FT','FS')
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
            UNION ALL
            -- Devoluções PARCIAIS descontam (AUD-005): antes o lucro por produto ignorava-as.
            SELECT ii.product_code, ii.description, NULL, -ii.gross_amount, -ii.quantity, -ii.net_amount, -(ii.unit_cost * ii.quantity)
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            JOIN invoices src ON src.id = i.source_invoice_id
            WHERE i.doc_type = 'NC' AND src.status <> 'A'
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
          ) x
          GROUP BY x.code ORDER BY profit DESC LIMIT 100`,
      );
      if (!rows.length) return rows;
      // Retificações (notas de crédito) do período, por produto — coluna do Vendus.
      const nc = await tx.$queryRaw<{ code: string; n: number }[]>(
        Prisma.sql`
          SELECT ii.product_code AS code, COUNT(DISTINCT i.id)::int AS n
          FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
          WHERE i.status <> 'A' AND i.doc_type = 'NC'
            AND i.system_entry_date BETWEEN ${f} AND ${t}
            ${this.storeCond(storeId)}
          GROUP BY ii.product_code`,
      );
      const byCode = new Map(nc.map((r) => [r.code, Number(r.n)]));
      return rows.map((r) => ({ ...r, rectifications: byCode.get(r.productCode) ?? 0 }));
    });
  }

  /**
   * Curva ABC: classifica os produtos por peso nas vendas líquidas do período.
   * A = até 80% acumulado (estrela), B = até 95%, C = restante (cauda).
   */
  async abc(schema: string, from?: string, to?: string, storeId?: string): Promise<ProfitAbcRow[]> {
    const { from: f, to: t } = this.range(from, to);
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ product_code: string; description: string; sales: number }[]>(
        Prisma.sql`
          SELECT x.code AS product_code, MAX(x.description) AS description,
                 ROUND(SUM(x.net), 2)::float AS sales
          FROM (
            SELECT ii.product_code AS code, ii.description, ii.net_amount AS net
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            WHERE i.status <> 'A' AND i.doc_type IN ('FT','FS')
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
            UNION ALL
            -- Devoluções parciais descontam, como no resumo e no lucro por produto (AUD-005).
            SELECT ii.product_code, ii.description, -ii.net_amount
            FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
            JOIN invoices src ON src.id = i.source_invoice_id
            WHERE i.doc_type = 'NC' AND src.status <> 'A'
              AND i.system_entry_date BETWEEN ${f} AND ${t}
              ${this.storeCond(storeId)}
          ) x
          GROUP BY x.code HAVING SUM(x.net) > 0
          ORDER BY sales DESC`,
      );
      const total = rows.reduce((s, r) => s + Number(r.sales), 0);
      let cum = 0;
      return rows.map((r) => {
        const sales = Number(r.sales);
        cum += sales;
        const sharePct = total > 0 ? round2((sales / total) * 100) : 0;
        const cumulativePct = total > 0 ? round2((cum / total) * 100) : 0;
        // Classe pela % acumulada ANTES deste produto: o que começa abaixo de 80% é A (um produto único com 100% é A).
        const before = total > 0 ? ((cum - sales) / total) * 100 : 0;
        const abcClass: 'A' | 'B' | 'C' = before < 80 ? 'A' : before < 95 ? 'B' : 'C';
        return { productCode: r.product_code, description: r.description, sales: round2(sales), sharePct, cumulativePct, abcClass };
      });
    });
  }
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const s = n < 0 ? -1 : 1;
  return (s * Math.round(Math.abs(n) * 100)) / 100 || 0;
}
