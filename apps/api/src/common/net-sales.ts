import { Prisma } from '@prisma/client';

/**
 * VENDAS LÍQUIDAS DE DEVOLUÇÕES — a mesma regra dos Relatórios e dos Lucros:
 * faturas FT/FS não anuladas (+) e notas de crédito das devoluções PARCIAIS (−).
 * As notas de crédito de uma anulação total não entram: a venda já sai por estar anulada.
 * Antes o dashboard somava só as faturas: com devoluções, «Faturação Hoje» (Lucros)
 * e o gráfico/«Vendas por loja»/«Mais vendidos» mostravam valores diferentes.
 * `sale` = 1 por venda (conta faturas), 0 nas devoluções.
 */
export const NET_SALES = Prisma.sql`(
  SELECT i.id, i.store_id, i.invoice_date, i.system_entry_date,
         i.net_total AS net, i.iva_total AS iva, i.gross_total AS gross, 1 AS sale
    FROM invoices i WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')
  UNION ALL
  SELECT nc.id, nc.store_id, nc.invoice_date, nc.system_entry_date,
         -nc.net_total, -nc.iva_total, -nc.gross_total, 0
    FROM invoices nc JOIN invoices src ON src.id = nc.source_invoice_id
   WHERE nc.doc_type = 'NC' AND nc.status = 'N' AND src.status <> 'A' AND src.doc_type IN ('FT','FS')
)`;
