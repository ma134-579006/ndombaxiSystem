import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { shareProductsSql } from '../common/stock-policy';

/**
 * ONDE SE VENDE CADA PRODUTO (empresas com várias lojas).
 *
 * A caixa recebia o catálogo da EMPRESA inteira e só mudava o stock por loja: os
 * artigos de uma loja apareciam (e, com «vender sem stock», vendiam-se) na caixa de
 * outra. A regra, por ordem:
 *  1. Lojas ESCOLHIDAS na ficha do produto (`products.store_ids`) → só nessas.
 *  2. Sem escolha, e a empresa partilha os produtos (Configurações → Stock), ou o stock
 *     não diz nada (partilhado, sem controlo, prato com ficha técnica) → em todas.
 *  3. Sem escolha e com stock por loja → nas lojas que já tiveram unidades dele.
 *  4. Nenhuma loja teve ainda unidades → em todas, até se saber.
 * Uma escolha só com lojas desativadas não conta (o produto desaparecia de todo o lado).
 */
export function soldInStoreSql(storeId: string | null, feat: { stores: boolean; recipes: boolean }): Prisma.Sql {
  if (!storeId) return Prisma.sql`TRUE`;
  const chosen = feat.stores
    ? Prisma.sql`WHEN p.store_ids && ARRAY(SELECT id FROM stores WHERE is_active = TRUE) THEN ${storeId}::uuid = ANY(p.store_ids)`
    : Prisma.empty;
  const recipe = feat.recipes ? Prisma.sql`OR EXISTS (SELECT 1 FROM product_recipes pr WHERE pr.product_id = p.id)` : Prisma.empty;
  return Prisma.sql`(CASE
    WHEN (SELECT COUNT(*) FROM stores WHERE is_active = TRUE) <= 1 THEN TRUE
    ${chosen}
    WHEN p.shared_stock
      OR (SELECT ${shareProductsSql} FROM site_settings ss LIMIT 1)
      OR COALESCE((to_jsonb(p) ->> 'track_stock')::boolean, TRUE) = FALSE
      ${recipe} THEN TRUE
    WHEN EXISTS (SELECT 1 FROM stock_items s0 WHERE s0.product_id = p.id AND s0.warehouse_id = ${storeId}::uuid AND s0.quantity > 0) THEN TRUE
    WHEN EXISTS (SELECT 1 FROM stock_movements m0 WHERE m0.product_id = p.id AND m0.warehouse_id = ${storeId}::uuid AND m0.balance_after > 0) THEN TRUE
    ELSE NOT EXISTS (SELECT 1 FROM stock_items s1 JOIN stores t1 ON t1.id = s1.warehouse_id AND t1.is_active = TRUE
                      WHERE s1.product_id = p.id AND s1.quantity > 0)
     AND NOT EXISTS (SELECT 1 FROM stock_movements m1 JOIN stores t2 ON t2.id = m1.warehouse_id AND t2.is_active = TRUE
                      WHERE m1.product_id = p.id AND m1.balance_after > 0)
  END)`;
}

/**
 * Loja em que a caixa está a vender. Quem não tem loja própria (administrador) vende
 * pela loja PRINCIPAL — é de lá que a fatura tira o stock. Com uma só loja, null.
 */
export async function posStore(tx: Prisma.TransactionClient, storeId: string | null): Promise<string | null> {
  if (storeId) return storeId;
  const r = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id::text AS id FROM stores WHERE is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 2`);
  return r.length > 1 ? r[0].id : null;
}

/**
 * Lojas escolhidas para um produto: existem, estão ativas e sem repetidas. Vazio = todas.
 * Se a empresa não partilha os produtos, «todas» fica escrito loja a loja: uma lista vazia
 * quereria dizer «sem loja», e o produto só aparecia onde já teve stock.
 */
export async function validStores(tx: Prisma.TransactionClient, ids: string[] | undefined, shares = true): Promise<string[]> {
  const wanted = [...new Set((ids ?? []).filter(Boolean))];
  if (!wanted.length && (shares || ids === undefined)) return [];
  const all = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id::text AS id FROM stores WHERE is_active = TRUE`);
  const ok = new Set(all.map((s) => s.id));
  if (wanted.some((id) => !ok.has(id))) throw new BadRequestException('Uma das lojas escolhidas não existe ou está desativada.');
  // Todas marcadas = sem escolha: uma loja aberta depois também as recebe.
  if (shares) return wanted.length === ok.size ? [] : wanted;
  return ok.size <= 1 ? [] : wanted.length ? wanted : [...ok];
}

/** Grava as lojas de um ou mais produtos (vazio = todas). */
export function setStoresSql(storeIds: string[], where: Prisma.Sql): Prisma.Sql {
  const value = storeIds.length ? Prisma.sql`${storeIds}::uuid[]` : Prisma.sql`NULL`;
  return Prisma.sql`UPDATE products SET store_ids = ${value}, updated_at = now() WHERE ${where}`;
}

/** A escolha de lojas exclui esta? (`store_ids` lido em JSON; ver regra 1.) */
export function excludesStore(storeIds: unknown, here: string, activeStores: ReadonlySet<string>): boolean {
  if (!Array.isArray(storeIds) || !storeIds.length) return false;
  return storeIds.some((id) => activeStores.has(String(id))) && !storeIds.map(String).includes(here);
}
