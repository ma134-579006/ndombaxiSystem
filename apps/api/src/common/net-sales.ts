import { Prisma } from '@prisma/client';

/**
 * VENDAS LÍQUIDAS DE DEVOLUÇÕES — a mesma regra em todo o sistema (painel, Relatórios, Lucros, comissões, IA):
 * faturas FT/FS não anuladas (+) e notas de crédito das devoluções PARCIAIS (−).
 * As notas de crédito de uma anulação total não entram: a venda já sai por estar anulada.
 * Antes o dashboard somava só as faturas: com devoluções, «Faturação Hoje» (Lucros)
 * e o gráfico/«Vendas por loja»/«Mais vendidos» mostravam valores diferentes.
 * `sale` = 1 por venda (conta faturas), 0 nas devoluções. O cliente e o operador são sempre os da venda.
 */
export const NET_SALES = Prisma.sql`(
  SELECT i.id, i.store_id, i.customer_id, i.cashier_id, i.invoice_date, i.system_entry_date,
         i.net_total AS net, i.iva_total AS iva, i.gross_total AS gross, 1 AS sale
    FROM invoices i WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')
  UNION ALL
  SELECT nc.id, nc.store_id, src.customer_id, src.cashier_id, nc.invoice_date, nc.system_entry_date,
         -nc.net_total, -nc.iva_total, -nc.gross_total, 0
    FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id
   WHERE nc.doc_type = 'NC' AND nc.status = 'N' AND src.status <> 'A' AND src.doc_type IN ('FT','FS')
)`;

/** As linhas das mesmas vendas (artigo, quantidade, base, IVA, custo), com as devolvidas a negativo. */
export const NET_LINES = Prisma.sql`(
  SELECT i.id, i.store_id, i.system_entry_date, ii.product_id, ii.product_code, ii.description, ii.iva_code, ii.quantity AS qty,
         ii.net_amount AS net, ii.iva_amount AS iva, ii.gross_amount AS gross, ii.quantity * COALESCE(ii.unit_cost, 0) AS cost
    FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')
  UNION ALL
  SELECT nc.id, nc.store_id, nc.system_entry_date, ii.product_id, ii.product_code, ii.description, ii.iva_code, -ii.quantity,
         -ii.net_amount, -ii.iva_amount, -ii.gross_amount, -ii.quantity * COALESCE(ii.unit_cost, 0)
    FROM invoices nc JOIN invoice_items ii ON ii.invoice_id = nc.id JOIN invoices src ON src.id = nc.source_invoice_id
   WHERE nc.doc_type = 'NC' AND nc.status = 'N' AND src.status <> 'A' AND src.doc_type IN ('FT','FS')
)`;

/**
 * CONTAS FISCAIS (Contabilidade, SAF-T): contam os DOCUMENTOS emitidos. Uma venda anulada por nota de crédito são dois documentos
 * que se anulam um ao outro (a fatura no mês dela, a nota de crédito no seu): entram os dois ou nenhum. Antes saía só a fatura e a
 * nota de crédito ficava a negativo, como se a loja tivesse vendido menos do que vendeu.
 */
export const fiscalDoc = (alias: string): Prisma.Sql => {
  const a = Prisma.raw(alias);
  return Prisma.sql`(${a}.status <> 'A' OR EXISTS (SELECT 1 FROM invoices x WHERE x.source_invoice_id = ${a}.id AND x.doc_type = 'NC'))`;
};

/**
 * COMO SE PAGOU: uma linha por meio de pagamento de cada venda (uma venda pode ter dinheiro e cartão) e, a negativo, o que se
 * devolveu, por onde voltou. Sem movimento de caixa: «CREDIT» se ficou em dívida, senão «SEM_TURNO» (faturada sem caixa aberta).
 * `fiscal`: conta também as vendas anuladas e as notas de crédito delas (ver `fiscalDoc`).
 */
export function salePayments(has: { cash: boolean; credit: boolean }, fiscal = false): Prisma.Sql {
  const sales = fiscal ? Prisma.sql`i.doc_type IN ('FT','FR','FS') AND ${fiscalDoc('i')}` : Prisma.sql`i.doc_type IN ('FT','FS') AND i.status <> 'A'`;
  const returns = Prisma.sql`nc.doc_type = 'NC' AND nc.status <> 'A' ${fiscal ? Prisma.empty : Prisma.sql`AND src.status <> 'A'`}`;
  const none = (id: string) => (has.credit ? Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM receivables r WHERE r.invoice_id = ${Prisma.raw(id)}) THEN 'CREDIT' ELSE 'SEM_TURNO' END` : Prisma.sql`'SEM_TURNO'`);
  if (!has.cash) {
    return Prisma.sql`(
      SELECT i.id AS sale_id, i.store_id, NULL::uuid AS session_id, ${none('i.id')} AS method, i.gross_total AS amount, i.invoice_date, TRUE AS is_sale FROM invoices i WHERE ${sales}
      UNION ALL
      SELECT src.id, nc.store_id, NULL::uuid, ${none('src.id')}, -nc.gross_total, nc.invoice_date, FALSE FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id WHERE ${returns}
    )`;
  }
  return Prisma.sql`(
    SELECT i.id AS sale_id, i.store_id, m.session_id, COALESCE(m.payment_type, 'CASH') AS method, m.amount, i.invoice_date, TRUE AS is_sale
      FROM invoices i JOIN cash_movements m ON m.reference_id = i.id AND m.type = 'SALE' WHERE ${sales}
    UNION ALL
    SELECT i.id, i.store_id, NULL::uuid, ${none('i.id')}, i.gross_total, i.invoice_date, TRUE
      FROM invoices i WHERE ${sales} AND NOT EXISTS (SELECT 1 FROM cash_movements m WHERE m.reference_id = i.id AND m.type = 'SALE')
    UNION ALL
    SELECT src.id, nc.store_id, m.session_id, COALESCE(m.payment_type, 'CASH'), -m.amount, nc.invoice_date, FALSE
      FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id
      JOIN cash_movements m ON m.reference_id = src.id AND m.reference = nc.number AND m.type = 'REFUND' WHERE ${returns}
    UNION ALL
    SELECT src.id, nc.store_id, NULL::uuid,
           COALESCE((SELECT COALESCE(m.payment_type, 'CASH') FROM cash_movements m WHERE m.reference_id = src.id AND m.type = 'SALE' ORDER BY m.amount DESC LIMIT 1), ${none('src.id')}),
           -nc.gross_total, nc.invoice_date, FALSE
      FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id
     WHERE ${returns} AND NOT EXISTS (SELECT 1 FROM cash_movements m WHERE m.reference_id = src.id AND m.reference = nc.number AND m.type = 'REFUND')
  )`;
}

/** Empresas antigas podem ainda não ter estas tabelas. */
export async function paymentTables(tx: Prisma.TransactionClient): Promise<{ cash: boolean; credit: boolean }> {
  const r = await tx.$queryRaw<{ cash: boolean; credit: boolean }[]>(Prisma.sql`SELECT to_regclass('cash_movements') IS NOT NULL AS cash, to_regclass('receivables') IS NOT NULL AS credit`);
  return { cash: !!r[0]?.cash, credit: !!r[0]?.credit };
}
