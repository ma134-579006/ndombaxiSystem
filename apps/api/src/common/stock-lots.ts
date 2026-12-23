import { Prisma } from '@prisma/client';
import { luandaDate } from './luanda-date';

/**
 * OS LOTES ACOMPANHAM O STOCK. A venda e a quebra já abatiam os lotes; transferir, contar, acertar, devolver ou consumir não. O
 * lote ficava numa loja onde o produto já não estava (e continuava a avisar que ia expirar), e na loja para onde foi vendia-se
 * sem ninguém ver a validade. Chamar sempre DEPOIS do movimento de stock, na mesma transação.
 */
type Tx = Prisma.TransactionClient;
export interface LotPart { code: string | null; expiry: string | null; qty: number }

/** Empresas antigas podem ainda não ter a tabela: uma consulta que falha deitava abaixo a transação inteira. */
const ready = async (tx: Tx): Promise<boolean> => !!(await tx.$queryRaw<{ t: string | null }[]>(Prisma.sql`SELECT to_regclass('product_batches')::text AS t`))?.[0]?.t;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Tira `qty` dos lotes da loja, primeiro os que expiram mais cedo. Os caducados só com `expired`: 'last' (no fim) ou 'first'. */
export async function takeLots(tx: Tx, productId: string, warehouseId: string, qty: number, expired: false | 'last' | 'first' = false): Promise<LotPart[]> {
  if (!(qty > 0) || !(await ready(tx))) return [];
  const today = luandaDate(), out: LotPart[] = []; let left = qty;
  const lots = await tx.$queryRaw<{ id: string; batch_code: string | null; expiry: string | null; quantity: string }[]>(Prisma.sql`
    SELECT id, batch_code, to_char(expiry_date, 'YYYY-MM-DD') AS expiry, quantity FROM product_batches
    WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid AND quantity > 0
      ${expired ? Prisma.empty : Prisma.sql`AND (expiry_date IS NULL OR expiry_date >= ${today}::date)`}
    ORDER BY ${expired === 'last' ? Prisma.sql`COALESCE(expiry_date < ${today}::date, FALSE), ` : Prisma.empty}expiry_date ASC NULLS LAST, created_at FOR UPDATE`) ?? [];
  for (const l of lots) {
    if (left <= 0) break;
    const take = round3(Math.min(left, Number(l.quantity)));
    await tx.$executeRaw(Prisma.sql`UPDATE product_batches SET quantity = quantity - ${take} WHERE id = ${l.id}::uuid`);
    out.push({ code: l.batch_code, expiry: l.expiry, qty: take }); left = round3(left - take);
  }
  return out;
}

/** Transferência entre lojas: o lote (código e validade) vai com a mercadoria. */
export async function moveLots(tx: Tx, productId: string, from: string, to: string, qty: number): Promise<void> {
  for (const l of await takeLots(tx, productId, from, qty, 'last')) {
    const joined = await tx.$executeRaw(Prisma.sql`UPDATE product_batches SET quantity = quantity + ${l.qty} WHERE id = (
      SELECT id FROM product_batches WHERE product_id = ${productId}::uuid AND warehouse_id = ${to}::uuid AND batch_code IS NOT DISTINCT FROM ${l.code}::text
        AND expiry_date IS NOT DISTINCT FROM ${l.expiry}::date ORDER BY created_at LIMIT 1)`);
    if (!joined) await tx.$executeRaw(Prisma.sql`INSERT INTO product_batches (product_id, warehouse_id, batch_code, quantity, expiry_date)
      VALUES (${productId}::uuid, ${to}::uuid, ${l.code}, ${l.qty}, ${l.expiry}::date)`);
  }
}

/** Soma dos lotes e stock da loja. */
async function balance(tx: Tx, productId: string, warehouseId: string): Promise<{ lots: number; stock: number }> {
  const r = await tx.$queryRaw<{ lots: string; stock: string }[]>(Prisma.sql`SELECT
    (SELECT COALESCE(SUM(quantity), 0) FROM product_batches WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid) AS lots,
    (SELECT COALESCE(SUM(quantity), 0) FROM stock_items WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid) AS stock`);
  return { lots: Number(r?.[0]?.lots ?? 0), stock: Number(r?.[0]?.stock ?? 0) };
}

/** Contagem ou acerto para menos: os lotes nunca somam mais do que há na prateleira (o que falta sai dos mais antigos, como na quebra). */
export async function fitLots(tx: Tx, productId: string, warehouseId: string): Promise<void> {
  if (!(await ready(tx))) return; const b = await balance(tx, productId, warehouseId);
  if (b.lots > Math.max(0, b.stock)) await takeLots(tx, productId, warehouseId, round3(b.lots - Math.max(0, b.stock)), 'first');
}

/** Devolução: volta ao lote válido que expira mais cedo, o último de onde se vendeu. Sem lotes válidos, nada a acertar. */
export async function returnLots(tx: Tx, productId: string, warehouseId: string, qty: number): Promise<void> {
  if (!(qty > 0) || !(await ready(tx))) return; const b = await balance(tx, productId, warehouseId), back = round3(Math.min(qty, b.stock - b.lots));
  if (back > 0) await tx.$executeRaw(Prisma.sql`UPDATE product_batches SET quantity = quantity + ${back} WHERE id = (
    SELECT id FROM product_batches WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid AND (expiry_date IS NULL OR expiry_date >= ${luandaDate()}::date)
    ORDER BY expiry_date ASC NULLS LAST, created_at LIMIT 1)`);
}
