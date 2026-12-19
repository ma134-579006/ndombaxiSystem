import type { PrismaService } from '../prisma/prisma.service';

/**
 * Colunas `web_orders.geo_source` e `geo_ref_*` (criadas SÓ pela migração do arranque — nunca há
 * `ALTER TABLE` em pedidos públicos). Até a migração correr (uns segundos depois do arranque),
 * quem chama segue sem elas. A verificação só lê o catálogo; o «sim» fica guardado por processo e
 * o «não» volta a ser verificado passado 1 min.
 */
const ready = new Set<string>();
const missingAt = new Map<string, number>();
export async function ensureGeoSource(prisma: PrismaService, schema: string): Promise<boolean> {
  if (ready.has(schema)) return true;
  if (Date.now() - (missingAt.get(schema) ?? 0) < 60_000) return false;
  try {
    const r = await prisma.runInTenant(schema, (tx) => tx.$queryRawUnsafe<{ n: number }[]>(
      "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'web_orders' AND column_name IN ('geo_source', 'geo_ref_lat', 'geo_ref_lng', 'geo_ref_acc')",
    ));
    if (r[0]?.n === 4) { ready.add(schema); return true; }
  } catch { /* sem acesso ao catálogo: trata como em falta */ }
  missingAt.set(schema, Date.now());
  return false;
}
