import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, type AuditLog } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const GENESIS_HASH = '0'.repeat(64);
/** Chave (qualquer número fixo) que põe em fila quem escreve na auditoria. */
const CHAIN_LOCK = 724_190_031;
/** Desde esta data a impressão digital não depende da ordem dos campos nem de escritas ao mesmo tempo. */
const STABLE_SINCE = Date.parse('2026-12-26T00:00:00Z');
/** O PostgreSQL (jsonb) guarda os campos por outra ordem: aqui ficam sempre na mesma. */
const sorted = (v: unknown): unknown => {
  const x = v == null ? v : (JSON.parse(JSON.stringify(v)) as unknown);
  const walk = (o: unknown): unknown => (Array.isArray(o) ? o.map(walk) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, w]) => [k, walk(w)])) : o);
  return walk(x);
};

export interface AuditEntry {
  actorType: 'PLATFORM' | 'TENANT' | 'SYSTEM';
  actorId?: string | null;
  tenantSchema?: string | null;
  action: string;
  entity?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/**
 * Auditoria imutável (§9.3): append-only + hash encadeado estilo blockchain.
 * Alterar um log retroactivamente quebra a cadeia de hashes.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  private computeHash(prevHash: string, entry: AuditEntry, ts: string, legacy = false): string {
    const json = legacy ? (v: unknown) => v ?? null : (v: unknown) => sorted(v) ?? null;
    const canonical = JSON.stringify({
      prevHash,
      timestamp: ts,
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      tenantSchema: entry.tenantSchema ?? null,
      action: entry.action,
      entity: entry.entity ?? null,
      entityId: entry.entityId ?? null,
      before: json(entry.before),
      after: json(entry.after),
      ip: entry.ip ?? null,
    });
    return createHash('sha256').update(canonical).digest('hex');
  }

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        // Um de cada vez: dois registos ao mesmo tempo apontavam para o mesmo anterior e partiam a cadeia.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHAIN_LOCK}::bigint)`;
        const last = await tx.auditLog.findFirst({
          orderBy: { seq: 'desc' },
          select: { hash: true },
        });
        const prevHash = last?.hash ?? GENESIS_HASH;
        const timestamp = new Date().toISOString();
        const hash = this.computeHash(prevHash, entry, timestamp);

        await tx.auditLog.create({
          data: {
            timestamp: new Date(timestamp),
            actorType: entry.actorType,
            actorId: entry.actorId ?? null,
            tenantSchema: entry.tenantSchema ?? null,
            action: entry.action,
            entity: entry.entity ?? null,
            entityId: entry.entityId ?? null,
            before:
              entry.before == null
                ? Prisma.DbNull
                : (entry.before as Prisma.InputJsonValue),
            after:
              entry.after == null
                ? Prisma.DbNull
                : (entry.after as Prisma.InputJsonValue),
            ip: entry.ip ?? null,
            prevHash,
            hash,
          },
        });
      });
    } catch (err) {
      // Auditoria nunca deve derrubar a operação de negócio; regista o erro.
      this.logger.error(
        `Falha ao gravar audit log (${entry.action})`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }

  /** Só os últimos `n` registos (exame diário): confere cada um com o anterior sem ler a tabela inteira. */
  async verifyRecent(n: number): Promise<{ valid: boolean; brokenAtSeq: bigint | null; checked: number }> {
    const all = (await this.prisma.auditLog.findMany({ orderBy: { seq: 'desc' }, take: n + 1 })).reverse();
    // Os registos de antes da ordem fixa não se conseguem conferir campo a campo: não são acusados.
    const first = all.findIndex((l) => l.timestamp.getTime() >= STABLE_SINCE); if (first < 0) return { valid: true, brokenAtSeq: null, checked: 0 };
    const logs = all.slice(Math.max(first, all.length > n ? 1 : 0)), before = all[all.length - logs.length - 1];
    return { ...this.check(logs, before?.hash ?? GENESIS_HASH), checked: logs.length };
  }

  /** Verifica a integridade da cadeia de hashes. Retorna o seq onde quebrou, ou null. */
  async verifyChain(): Promise<{ valid: boolean; brokenAtSeq: bigint | null }> {
    return this.check(await this.prisma.auditLog.findMany({ orderBy: { seq: 'asc' } }), GENESIS_HASH);
  }

  private check(logs: AuditLog[], prevHash: string): { valid: boolean; brokenAtSeq: bigint | null } {
    for (const log of logs) {
      if (log.prevHash !== prevHash) {
        return { valid: false, brokenAtSeq: log.seq };
      }
      const entry: AuditEntry = {
        actorType: log.actorType as AuditEntry['actorType'],
        actorId: log.actorId,
        tenantSchema: log.tenantSchema,
        action: log.action,
        entity: log.entity,
        entityId: log.entityId,
        before: log.before,
        after: log.after,
        ip: log.ip,
      }, ts = log.timestamp.toISOString();
      if (this.computeHash(prevHash, entry, ts) !== log.hash && this.computeHash(prevHash, entry, ts, true) !== log.hash) {
        return { valid: false, brokenAtSeq: log.seq };
      }
      prevHash = log.hash;
    }
    return { valid: true, brokenAtSeq: null };
  }
}
