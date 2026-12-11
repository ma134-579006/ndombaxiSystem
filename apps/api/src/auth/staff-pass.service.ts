import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

/**
 * PASS do funcionário (cartão com QR code e código de barras).
 *
 * Cada conta — funcionário, gestor ou Super Admin — tem um código de 20 caracteres
 * (`LPS` + 17 em base 32, só maiúsculas e algarismos: lê-se bem em QR, em Code 128
 * e em qualquer leitor de código de barras USB). O código NÃO fica guardado: é
 * derivado por HMAC do segredo do servidor + conta + versão; na base de dados só
 * fica o hash, para o encontrar no login. «Gerar novo pass» sobe a versão e o
 * cartão antigo deixa de funcionar de imediato.
 */
const T = Prisma.raw('nexus_public."staff_passes"');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type PassSubject =
  | { kind: 'TENANT'; companyId: string; userId: string }
  | { kind: 'PLATFORM'; userId: string };

export interface PassRow { subject: string; kind: 'TENANT' | 'PLATFORM'; companyId: string | null; userId: string; version: number }

const subjectKey = (s: PassSubject) => (s.kind === 'TENANT' ? `T:${s.companyId}:${s.userId}` : `P:${s.userId}`);
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/** Normaliza o que o leitor devolve (espaços, hífens, minúsculas, prefixo de URL). */
export function normalizePassCode(raw: string): string {
  const v = String(raw ?? '').trim().toUpperCase();
  const m = v.match(/LPS[A-Z0-9]{17}/);
  if (m) return m[0];
  // Código de barras (Code 128 C): `77` + 26 algarismos = o mesmo número em base 10.
  const d = v.replace(/\s/g, '').match(/77(\d{26})/);
  if (d) {
    let n = BigInt(d[1]);
    if (n < 32n ** 17n) {
      let out = '';
      for (let i = 0; i < 17; i++) { out = ALPHA[Number(n % 32n)] + out; n /= 32n; }
      return `LPS${out}`;
    }
  }
  return v.replace(/[^A-Z0-9]/g, '');
}

@Injectable()
export class StaffPassService {
  private readonly log = new Logger(StaffPassService.name);
  private ready: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private ensure(): Promise<void> {
    this.ready ??= (async () => {
      await this.prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS nexus_public."staff_passes" (
        subject text PRIMARY KEY,
        kind text NOT NULL,
        company_id uuid,
        user_id uuid NOT NULL,
        version int NOT NULL DEFAULT 1,
        code_hash text NOT NULL UNIQUE,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    })().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  /**
   * Chave dos passes: PASS_SECRET (recomendado, ≥ 32 caracteres) ou, na falta dela, uma
   * chave DERIVADA do segredo dos tokens (nunca a mesma chave). Sem nenhum segredo forte
   * recusa-se a gerar/validar passes — nunca há chave previsível.
   */
  private secret(): string {
    const own = this.config.get<string>('PASS_SECRET') ?? '';
    if (own.length >= 32) return own;
    const jwt = this.config.get<string>('JWT_ACCESS_SECRET') ?? '';
    if (jwt.length < 32) throw new Error('PASS_SECRET (ou JWT_ACCESS_SECRET) em falta ou fraco: os passes estão desativados.');
    return createHmac('sha256', jwt).update('lps-staff-pass-key-v1').digest('hex');
  }

  private codeFor(subject: string, version: number): string {
    const mac = createHmac('sha256', this.secret()).update(`pass:${subject}:${version}`).digest();
    let out = 'LPS';
    for (let i = 0; i < 17; i++) out += ALPHA[mac[i] % 32];
    return out;
  }

  /** Código atual da conta (cria o pass na primeira vez). */
  async codeOf(s: PassSubject): Promise<string> {
    await this.ensure();
    const key = subjectKey(s);
    const rows = await this.prisma.$queryRaw<{ version: number; code_hash: string }[]>(Prisma.sql`SELECT version, code_hash FROM ${T} WHERE subject = ${key}`);
    if (rows[0]) {
      const code = this.codeFor(key, rows[0].version);
      // A chave mudou (rotação do segredo): o cartão antigo deixa de valer e o hash acerta-se.
      if (rows[0].code_hash !== sha(code)) await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T} SET code_hash = ${sha(code)}, updated_at = now() WHERE subject = ${key}`);
      return code;
    }
    const code = this.codeFor(key, 1);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T} (subject, kind, company_id, user_id, version, code_hash)
      VALUES (${key}, ${s.kind}, ${s.kind === 'TENANT' ? s.companyId : null}::uuid, ${s.userId}::uuid, 1, ${sha(code)})
      ON CONFLICT (subject) DO NOTHING`);
    const again = await this.prisma.$queryRaw<{ version: number }[]>(Prisma.sql`SELECT version FROM ${T} WHERE subject = ${key}`);
    return this.codeFor(key, again[0]?.version ?? 1);
  }

  /** Gera um pass novo: o anterior deixa de abrir o sistema (numa transação: dois pedidos
   *  simultâneos nunca dão o mesmo código). */
  async regenerate(s: PassSubject): Promise<string> {
    await this.codeOf(s);
    const key = subjectKey(s);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ version: number }[]>(Prisma.sql`SELECT version FROM ${T} WHERE subject = ${key} FOR UPDATE`);
      const next = (rows[0]?.version ?? 1) + 1;
      const code = this.codeFor(key, next);
      await tx.$executeRaw(Prisma.sql`UPDATE ${T} SET version = ${next}, code_hash = ${sha(code)}, updated_at = now() WHERE subject = ${key}`);
      return code;
    });
  }

  /** Encontra a conta dona do código lido (ou null). */
  async resolve(raw: string): Promise<PassRow | null> {
    const code = normalizePassCode(raw);
    if (!/^LPS[A-Z0-9]{17}$/.test(code)) return null;
    await this.ensure();
    const rows = await this.prisma.$queryRaw<{ subject: string; kind: string; company_id: string | null; user_id: string; version: number }[]>(
      Prisma.sql`SELECT subject, kind, company_id::text, user_id::text, version FROM ${T} WHERE code_hash = ${sha(code)}`);
    const r = rows[0];
    // Confirma a derivação (defesa extra contra uma linha adulterada).
    if (!r || this.codeFor(r.subject, r.version) !== code) return null;
    return { subject: r.subject, kind: r.kind === 'PLATFORM' ? 'PLATFORM' : 'TENANT', companyId: r.company_id, userId: r.user_id, version: r.version };
  }

  /** Identidade visual da empresa para o cartão. */
  async companyLook(companyId: string): Promise<{ name: string; code: string; logoUrl: string | null; schema: string }> {
    const c = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!c) throw new NotFoundException('Empresa não encontrada.');
    const s = await this.prisma.runInTenant(c.schemaName, (tx) =>
      tx.$queryRaw<{ brand_name: string | null; logo_url: string | null }[]>(Prisma.sql`SELECT brand_name, logo_url FROM site_settings LIMIT 1`)).catch(() => []);
    return { name: s[0]?.brand_name || c.name, code: c.code, logoUrl: s[0]?.logo_url ?? null, schema: c.schemaName };
  }
}
