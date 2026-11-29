import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/** Identifica ESTE processo (cada servidor/arranque tem o seu). */
const INSTANCE = `${process.env.RAILWAY_SERVICE_ID ? 'railway' : process.env.RENDER ? 'render' : 'local'}:${randomUUID().slice(0, 8)}`;

/**
 * Corre `fn` só se este servidor tiver a «vez» da tarefa `name` — com dois servidores
 * ligados à mesma base de dados (Render e Railway), as tarefas automáticas (envio à AGT,
 * faturação eletrónica) nunca correm em duplicado. A vez dura `leaseMs`; quem a tem
 * renova-a a cada volta; se o servidor cair, o outro assume quando ela expirar.
 * Se a base de dados não responder, não corre (mais vale atrasar do que duplicar).
 */
export async function withSchedulerLease(prisma: PrismaService, name: string, leaseMs: number, fn: () => Promise<void>): Promise<boolean> {
  let mine = false;
  try {
    const until = new Date(Date.now() + leaseMs);
    const rows = await prisma.$queryRaw<{ holder: string }[]>(Prisma.sql`
      INSERT INTO nexus_public.scheduler_leases (name, holder, until) VALUES (${name}, ${INSTANCE}, ${until})
      ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, until = EXCLUDED.until
        WHERE nexus_public.scheduler_leases.until < now() OR nexus_public.scheduler_leases.holder = ${INSTANCE}
      RETURNING holder`);
    mine = rows[0]?.holder === INSTANCE;
  } catch {
    return false;
  }
  if (!mine) return false;
  await fn();
  return true;
}
