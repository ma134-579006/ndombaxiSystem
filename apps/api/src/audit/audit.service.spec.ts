import { Prisma } from '@prisma/client';
import { AuditService } from './audit.service';
import type { PrismaService } from '../prisma/prisma.service';

interface Row {
  seq: bigint;
  timestamp: Date;
  actorType: string;
  actorId: string | null;
  tenantSchema: string | null;
  action: string;
  entity: string | null;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  prevHash: string;
  hash: string;
}

/** O PostgreSQL devolve os campos por outra ordem (tamanho do nome, depois alfabeto). */
const jsonb = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))) : v);

/** Fake Prisma em memória que cobre as chamadas usadas pelo AuditService. */
function makeFakePrisma(rows: Row[]): PrismaService {
  const tx = {
    $executeRaw: async () => 1,
    auditLog: {
      findFirst: async () =>
        rows.length ? { hash: rows[rows.length - 1].hash } : null,
      create: async ({ data }: { data: Omit<Row, 'seq'> }) => {
        // Imita o PostgreSQL: Prisma.DbNull é gravado e relido como NULL.
        const norm = (v: unknown) => (v === Prisma.DbNull ? null : v);
        rows.push({
          seq: BigInt(rows.length + 1),
          ...data,
          before: jsonb(norm(data.before)),
          after: jsonb(norm(data.after)),
        } as Row);
      },
    },
  };
  return {
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    auditLog: {
      findMany: async () => [...rows].sort((a, b) => Number(a.seq - b.seq)),
    },
  } as unknown as PrismaService;
}

describe('AuditService (cadeia de hashes imutável)', () => {
  it('encadeia hashes e a cadeia valida', async () => {
    const rows: Row[] = [];
    const service = new AuditService(makeFakePrisma(rows));

    await service.record({ actorType: 'SYSTEM', action: 'A' });
    await service.record({ actorType: 'PLATFORM', action: 'B', actorId: 'x' });
    await service.record({ actorType: 'TENANT', action: 'C' });

    expect(rows).toHaveLength(3);
    expect(rows[0].prevHash).toBe('0'.repeat(64));
    expect(rows[1].prevHash).toBe(rows[0].hash);
    expect(rows[2].prevHash).toBe(rows[1].hash);

    const result = await service.verifyChain();
    expect(result.valid).toBe(true);
  });

  it('os campos guardados por outra ordem não são uma adulteração', async () => {
    const rows: Row[] = [];
    const service = new AuditService(makeFakePrisma(rows));
    await service.record({ actorType: 'SYSTEM', action: 'A', after: { status: 'ACTIVE', via: 'agente' } });
    await service.record({ actorType: 'SYSTEM', action: 'B', before: { nivel: 1, ip: 'x' } });
    expect(Object.keys(rows[0].after as object)).toEqual(['via', 'status']);
    expect((await service.verifyChain()).valid).toBe(true);
    (rows[0].after as Record<string, unknown>).status = 'SUSPENDED';
    expect(await service.verifyChain()).toEqual({ valid: false, brokenAtSeq: 1n });
  });

  it('detecta adulteração de um registo', async () => {
    const rows: Row[] = [];
    const service = new AuditService(makeFakePrisma(rows));
    await service.record({ actorType: 'SYSTEM', action: 'A' });
    await service.record({ actorType: 'SYSTEM', action: 'B' });

    // adultera o conteúdo do primeiro registo sem recalcular o hash
    rows[0].action = 'HACKED';

    const result = await service.verifyChain();
    expect(result.valid).toBe(false);
    expect(result.brokenAtSeq).toBe(1n);
  });
});
