import type { PrismaService } from '../prisma/prisma.service';

/**
 * Coluna `web_orders.geo_source` (GPS | NETWORK | MANUAL). As migrações das empresas correm no
 * arranque, uns segundos depois; até lá uma encomenda ou uma posição nova não pode falhar por
 * a coluna ainda não existir. Garante-a UMA vez por empresa e por processo (idempotente).
 */
const ready = new Set<string>();
/** Falhou há pouco: não volta a tentar o ALTER em cada pedido (só passados 5 min). */
const failedAt = new Map<string, number>();
/**
 * Devolve `true` se a coluna existe. Primeiro só LÊ o catálogo (sem bloqueios); o `ALTER` só corre
 * se faltar, com `lock_timeout` curto para nunca ficar preso atrás de uma transação longa. Se não
 * conseguir, devolve `false` e quem chama segue sem a coluna (a migração do arranque trata dela).
 */
export async function ensureGeoSource(prisma: PrismaService, schema: string): Promise<boolean> {
  if (ready.has(schema)) return true;
  if (Date.now() - (failedAt.get(schema) ?? 0) < 5 * 60_000) return false;
  try {
    const ok = await prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRawUnsafe<{ n: number }[]>(
        "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'web_orders' AND column_name = 'geo_source'",
      );
      if (r[0]?.n) return true;
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '2s'");
      await tx.$executeRawUnsafe('ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS geo_source TEXT');
      return true;
    });
    if (ok) ready.add(schema);
    return ok;
  } catch {
    failedAt.set(schema, Date.now());
    return false;
  }
}
