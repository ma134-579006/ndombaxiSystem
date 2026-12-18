import type { PrismaService } from '../prisma/prisma.service';

/**
 * Coluna `web_orders.geo_source` (GPS | NETWORK | MANUAL). As migrações das empresas correm no
 * arranque, uns segundos depois; até lá uma encomenda ou uma posição nova não pode falhar por
 * a coluna ainda não existir. Garante-a UMA vez por empresa e por processo (idempotente).
 */
const ready = new Set<string>();
export async function ensureGeoSource(prisma: PrismaService, schema: string): Promise<void> {
  if (ready.has(schema)) return;
  await prisma.runInTenant(schema, (tx) => tx.$executeRawUnsafe('ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS geo_source TEXT'));
  ready.add(schema);
}
