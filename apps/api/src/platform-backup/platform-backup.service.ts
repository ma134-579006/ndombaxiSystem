import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { PassThrough, Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { AuditService } from '../audit/audit.service';
import { decryptSecret, encryptSecret } from '../common/crypto/secret-box';
import type { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { encryptingStream } from './backup-crypto';
import { dumpDatabase, emptyStats, type DumpStats, type Queryable } from './pg-dump-lite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Client } = require('pg') as { Client: new (cfg: Record<string, unknown>) => Queryable & { connect(): Promise<void>; end(): Promise<void> } };

export interface Actor { id?: string | null; name?: string | null }

/** Um backup automático conta como feito se houver um OK nas últimas 20 h (corre de hora a hora). */
const AUTO_EVERY_MS = 20 * 3600_000;
/** Um backup a correr há mais de 2 h é dado como perdido (servidor reiniciou a meio). */
const STALE_RUNNING_MS = 2 * 3600_000;
const MIN_PASSPHRASE = 12;

@Injectable()
export class PlatformBackupService {
  private readonly log = new Logger(PlatformBackupService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {}

  private encKey(): string {
    const k = this.config.get('CONFIG_ENCRYPTION_KEY', { infer: true }) as string | undefined;
    if (!k) throw new BadRequestException('CONFIG_ENCRYPTION_KEY não está definida no servidor.');
    return k;
  }

  private async settingsRow() {
    return this.prisma.platformBackupSettings.upsert({ where: { id: 'default' }, update: {}, create: { id: 'default' } });
  }

  async overview() {
    const s = await this.settingsRow();
    await this.prisma.platformBackupRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: new Date(Date.now() - STALE_RUNNING_MS) } },
      data: { status: 'FAILED', finishedAt: new Date(), error: 'Interrompido (o servidor reiniciou ou a ligação caiu a meio).' },
    });
    const runs = await this.prisma.platformBackupRun.findMany({ orderBy: { startedAt: 'desc' }, take: 40 });
    const lastAutoOk = runs.find((r) => r.kind === 'AUTO' && r.status === 'OK') ?? null;
    return {
      autoEnabled: s.autoEnabled,
      hasPassphrase: !!s.passphraseEnc,
      updatedAt: s.updatedAt,
      updatedBy: s.updatedBy,
      lastAutoOkAt: lastAutoOk?.finishedAt ?? null,
      // Ligado e sem backup automático bom nas últimas 26 h → aviso no painel.
      overdue: s.autoEnabled && (!lastAutoOk?.finishedAt || Date.now() - lastAutoOk.finishedAt.getTime() > 26 * 3600_000),
      runs: runs.map((r) => ({
        id: r.id, kind: r.kind, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt,
        sizeBytes: Number(r.sizeBytes), sha256: r.sha256, tables: r.tables, rows: Number(r.rows), location: r.location, error: r.error, by: r.by,
      })),
    };
  }

  async updateSettings(dto: { autoEnabled?: boolean; passphrase?: string }, actor: Actor) {
    const s = await this.settingsRow();
    const data: { autoEnabled?: boolean; passphraseEnc?: string; updatedBy: string } = { updatedBy: actor.name ?? actor.id ?? 'super-admin' };
    if (dto.passphrase !== undefined) {
      const p = dto.passphrase.trim();
      if (p.length < MIN_PASSPHRASE) throw new BadRequestException(`A palavra-passe do backup tem de ter pelo menos ${MIN_PASSPHRASE} caracteres.`);
      data.passphraseEnc = encryptSecret(p, this.encKey());
    }
    if (dto.autoEnabled !== undefined) {
      if (dto.autoEnabled && !(data.passphraseEnc || s.passphraseEnc)) {
        throw new BadRequestException('Defina primeiro a palavra-passe dos backups automáticos (ficam cifrados com ela).');
      }
      data.autoEnabled = dto.autoEnabled;
    }
    await this.prisma.platformBackupSettings.update({ where: { id: 'default' }, data });
    await this.audit.record({
      actorType: 'PLATFORM', actorId: actor.id ?? null, action: 'PLATFORM_BACKUP_SETTINGS_UPDATED', entity: 'platform_backup_settings', entityId: 'default',
      before: { autoEnabled: s.autoEnabled, hasPassphrase: !!s.passphraseEnc },
      after: { autoEnabled: data.autoEnabled ?? s.autoEnabled, passphraseChanged: dto.passphrase !== undefined },
    });
    return this.overview();
  }

  /** Estado público mínimo para o workflow agendado decidir se corre (sem dados sensíveis). */
  async autoStatus() {
    const s = await this.settingsRow();
    if (!s.autoEnabled) return { enabled: false, due: false };
    const recent = await this.prisma.platformBackupRun.findFirst({
      where: {
        kind: 'AUTO',
        OR: [
          { status: 'OK', finishedAt: { gt: new Date(Date.now() - AUTO_EVERY_MS) } },
          { status: 'RUNNING', startedAt: { gt: new Date(Date.now() - STALE_RUNNING_MS) } },
        ],
      },
    });
    return { enabled: true, due: !recent };
  }

  /** Ligação direta ao PostgreSQL (o Prisma não faz streaming) com a mesma DATABASE_URL. */
  private async connect() {
    const raw = this.config.get('DATABASE_URL', { infer: true }) as string;
    const u = new URL(raw);
    const sslmode = u.searchParams.get('sslmode') ?? '';
    for (const k of ['schema', 'sslmode', 'connection_limit', 'pool_timeout', 'pgbouncer', 'sslaccept', 'socket_timeout', 'connect_timeout']) u.searchParams.delete(k);
    const db = new Client({
      connectionString: u.toString(),
      ssl: sslmode === 'disable' || /^(localhost|127\.0\.0\.1)$/.test(u.hostname) ? false : { rejectUnauthorized: false },
      statement_timeout: 0,
      application_name: 'lps-backup',
    });
    await db.connect();
    return db;
  }

  /**
   * Escreve o backup completo em `out` (.sql.gz, ou cifrado quando há palavra-passe).
   * Fica registado no histórico com tamanho, SHA-256 e contagens.
   */
  async writeBackup(out: Writable, o: { kind: 'MANUAL' | 'AUTO'; actor: Actor; encrypt: boolean; location?: string }) {
    const s = await this.settingsRow();
    const passphrase = o.encrypt ? (s.passphraseEnc ? decryptSecret(s.passphraseEnc, this.encKey()) : null) : null;
    if (o.encrypt && !passphrase) throw new BadRequestException('Sem palavra-passe de backup definida.');
    const run = await this.prisma.platformBackupRun.create({ data: { kind: o.kind, status: 'RUNNING', by: o.actor.name ?? o.actor.id ?? '', location: o.location ?? '' } });
    const stats: DumpStats = emptyStats();
    const hash = createHash('sha256');
    let size = 0;
    const meter = new PassThrough();
    meter.on('data', (c: Buffer) => { size += c.length; hash.update(c); });
    let db: Awaited<ReturnType<PlatformBackupService['connect']>> | null = null;
    try {
      db = await this.connect();
      // Retrato coerente de toda a base no mesmo instante.
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const src = Readable.from(dumpDatabase(db, stats));
      const stages: NodeJS.ReadWriteStream[] = [createGzip({ level: 6 })];
      if (passphrase) stages.push(encryptingStream(passphrase));
      await pipeline([src, ...stages, meter, out] as unknown as readonly NodeJS.ReadWriteStream[]);
      await db.query('COMMIT').catch(() => undefined);
      const done = await this.prisma.platformBackupRun.update({
        where: { id: run.id },
        data: { status: 'OK', finishedAt: new Date(), sizeBytes: BigInt(size), sha256: hash.digest('hex'), tables: stats.tables, rows: BigInt(stats.rows), error: stats.skipped.length ? `Não incluído: ${stats.skipped.join('; ')}`.slice(0, 900) : '' },
      });
      await this.audit.record({ actorType: o.kind === 'AUTO' ? 'SYSTEM' : 'PLATFORM', actorId: o.actor.id ?? null, action: 'PLATFORM_BACKUP_DONE', entity: 'platform_backup_runs', entityId: run.id, after: { kind: o.kind, size, tables: stats.tables, rows: stats.rows } });
      return done;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.error(`Backup ${o.kind} falhou: ${msg}`);
      await this.prisma.platformBackupRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), error: msg.slice(0, 900), sizeBytes: BigInt(size) } }).catch(() => undefined);
      throw e;
    } finally {
      if (db) await db.end().catch(() => undefined);
    }
  }

  /** O workflow confirma que guardou o artefacto (ou que falhou a guardar). */
  async confirmAuto(location: string, ok: boolean, error?: string) {
    const run = await this.prisma.platformBackupRun.findFirst({ where: { kind: 'AUTO', location }, orderBy: { startedAt: 'desc' } });
    if (!run) return { ok: false };
    if (!ok) await this.prisma.platformBackupRun.update({ where: { id: run.id }, data: { status: 'FAILED', error: `Artefacto não guardado no GitHub: ${(error ?? '').slice(0, 500)}` } });
    return { ok: true };
  }
}
