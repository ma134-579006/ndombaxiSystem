import { BadRequestException, Body, Controller, Get, Injectable, Logger, Post, Put } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import type { JwtPayload } from '@nexus/types';
import { createHash, createHmac } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { decryptSecret, encryptSecret } from '../common/crypto/secret-box';
import type { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '../rbac/roles.enum';

/**
 * Imagens no Cloudflare R2. Configura-se no Super Admin (Publicidade LPS Kwanza → Armazenamento):
 * os dados públicos ficam em claro, a chave secreta fica cifrada e nunca sai do servidor.
 * Cada imagem é enviada UMA vez (o nome é o resumo do conteúdo) e servida pelo endereço público
 * do R2; enquanto não estiver lá, a loja usa o endereço da API.
 */
const DATA = /^data:(image\/(png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
export const mediaId = (src: string) => createHash('sha1').update(src).digest('hex');
const sha256 = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest();

/** Assinatura AWS SigV4 (R2: região «auto», serviço «s3»). */
export function signR2(o: { method: string; host: string; path: string; body: Buffer; accessKeyId: string; secret: string; mime?: string; now?: Date }): Record<string, string> {
  const stamp = (o.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const hash = sha256(o.body);
  const h: Record<string, string> = { host: o.host, 'x-amz-content-sha256': hash, 'x-amz-date': stamp };
  if (o.mime) { h['content-type'] = o.mime; h['cache-control'] = 'public, max-age=31536000, immutable'; }
  const names = Object.keys(h).sort();
  const canonical = [o.method, o.path, '', ...names.map((n) => `${n}:${h[n]}`), '', names.join(';'), hash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, day), 'auto'), 's3'), 'aws4_request');
  const sig = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n')).digest('hex');
  const { host: _host, ...send } = h;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}

export class R2SettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @MaxLength(40) accountId!: string;
  @IsString() @MaxLength(63) bucket!: string;
  @IsString() @MaxLength(200) publicBase!: string;
  @IsString() @MaxLength(80) accessKeyId!: string;
  /** Vazio/ausente mantém a chave guardada. */
  @IsOptional() @IsString() @MaxLength(200) secret?: string;
}

interface Live { host: string; bucket: string; publicBase: string; accessKeyId: string; secret: string }

@Injectable()
export class MediaR2Service {
  private readonly log = new Logger(MediaR2Service.name);
  private live: { at: number; v: Live | null } | null = null;
  private readonly known = new Map<string, string>();
  private readonly queue = new Map<string, string>();
  private readonly failed = new Map<string, number>();
  private loaded = false;
  private working = false;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService<Env, true>, private readonly audit: AuditService) {}

  private key(): string { return this.config.get('CONFIG_ENCRYPTION_KEY', { infer: true }) as string; }
  private row() { return this.prisma.mediaStorageSettings.upsert({ where: { id: 'default' }, update: {}, create: { id: 'default' } }); }

  async view() {
    const s = await this.row();
    const agg = await this.prisma.mediaObject.aggregate({ _count: { id: true }, _sum: { bytes: true } });
    return { enabled: s.enabled, accountId: s.accountId, bucket: s.bucket, publicBase: s.publicBase, accessKeyId: s.accessKeyId, hasSecret: !!s.secretEnc, objects: agg._count.id, bytes: agg._sum.bytes ?? 0, pending: this.queue.size };
  }

  async save(d: R2SettingsDto, by: { id?: string; name?: string }) {
    const s = await this.row();
    const v = { accountId: d.accountId.trim().toLowerCase(), bucket: d.bucket.trim(), publicBase: d.publicBase.trim().replace(/\/+$/, ''), accessKeyId: d.accessKeyId.trim() };
    if (v.accountId && !/^[a-f0-9]{32}$/.test(v.accountId)) throw new BadRequestException('Account ID inválido (32 caracteres).');
    if (v.bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v.bucket)) throw new BadRequestException('Nome do bucket inválido.');
    if (v.publicBase && !/^https:\/\/[a-z0-9.-]+$/i.test(v.publicBase)) throw new BadRequestException('Endereço público inválido (https://…).');
    const secretEnc = d.secret?.trim() ? encryptSecret(d.secret.trim(), this.key()) : s.secretEnc;
    if (d.enabled && !(v.accountId && v.bucket && v.publicBase && v.accessKeyId && secretEnc)) throw new BadRequestException('Preencha todos os dados antes de ligar.');
    await this.prisma.mediaStorageSettings.update({ where: { id: 'default' }, data: { ...v, enabled: d.enabled, secretEnc, updatedBy: by.name ?? '' } });
    this.live = null;
    await this.audit.record({ actorType: 'PLATFORM', actorId: by.id ?? null, action: 'MEDIA_STORAGE_UPDATED', entity: 'media_storage_settings', entityId: 'default', after: { ...v, enabled: d.enabled, secretChanged: !!d.secret?.trim() } });
    return this.view();
  }

  private async conf(): Promise<Live | null> {
    if (this.live && Date.now() - this.live.at < 60_000) return this.live.v;
    const s = await this.row();
    let v: Live | null = null;
    if (s.accountId && s.bucket && s.publicBase && s.accessKeyId && s.secretEnc) {
      v = { host: `${s.accountId}.r2.cloudflarestorage.com`, bucket: s.bucket, publicBase: s.publicBase, accessKeyId: s.accessKeyId, secret: decryptSecret(s.secretEnc, this.key()) };
    }
    this.live = { at: Date.now(), v: s.enabled ? v : null };
    return this.live.v;
  }

  private async call(c: Live, method: 'PUT' | 'DELETE', name: string, body = Buffer.alloc(0), mime?: string) {
    const path = `/${c.bucket}/${name}`;
    const r = await fetch(`https://${c.host}${path}`, { method, headers: signR2({ method, host: c.host, path, body, accessKeyId: c.accessKeyId, secret: c.secret, mime }), body: method === 'PUT' ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(r.status === 403 ? 'Credenciais recusadas pelo R2 (403).' : r.status === 404 ? 'Bucket não encontrado (404).' : `O R2 respondeu ${r.status}.`);
  }

  /** Grava, lê pelo endereço público e apaga um ficheiro de teste. */
  async test() {
    const s = await this.row();
    if (!s.secretEnc) throw new BadRequestException('Guarde primeiro os dados e a chave secreta.');
    const c: Live = { host: `${s.accountId}.r2.cloudflarestorage.com`, bucket: s.bucket, publicBase: s.publicBase, accessKeyId: s.accessKeyId, secret: decryptSecret(s.secretEnc, this.key()) };
    const name = `kwanza/teste-${Date.now()}.txt`;
    try {
      await this.call(c, 'PUT', name, Buffer.from('LPS Kwanza'), 'text/plain');
      const pub = await fetch(`${c.publicBase}/${name}`, { signal: AbortSignal.timeout(15_000), redirect: 'error' }).then((r) => r.status, () => 0);
      await this.call(c, 'DELETE', name).catch(() => undefined);
      return pub === 200 ? { ok: true, message: 'Gravação e leitura pública confirmadas.' } : { ok: false, message: `Gravou, mas o endereço público respondeu ${pub || 'sem ligação'}.` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Falhou.' };
    }
  }

  /** Prepara a consulta: carrega os que já estão no R2. Devolve null quando está desligado. */
  async resolver(): Promise<((src: string) => string | null) | null> {
    const c = await this.conf().catch(() => null);
    if (!c) return null;
    if (!this.loaded) {
      for (const o of await this.prisma.mediaObject.findMany({ select: { id: true, name: true } })) this.known.set(o.id, o.name);
      this.loaded = true;
    }
    return (src) => {
      const id = mediaId(src);
      const name = this.known.get(id);
      if (name) return `${c.publicBase}/${name}`;
      if ((this.failed.get(id) ?? 0) < Date.now() - 10 * 60_000 && this.queue.size < 500) { this.queue.set(id, src); void this.drain(); }
      return null;
    };
  }

  private async drain() {
    if (this.working) return;
    this.working = true;
    try {
      for (;;) {
        const next = this.queue.entries().next();
        if (next.done) break;
        const [id, src] = next.value;
        this.queue.delete(id);
        const c = await this.conf().catch(() => null);
        const m = DATA.exec(src);
        if (!c) { this.queue.clear(); break; }
        if (!m) continue;
        try {
          const body = Buffer.from(m[3], 'base64');
          const name = `kwanza/${id}.${m[2] === 'jpeg' ? 'jpg' : m[2]}`;
          await this.call(c, 'PUT', name, body, m[1]);
          await this.prisma.mediaObject.upsert({ where: { id }, update: { name }, create: { id, name, mime: m[1], bytes: body.length } });
          this.known.set(id, name);
        } catch (e) {
          this.failed.set(id, Date.now());
          this.log.warn(`R2: ${e instanceof Error ? e.message : 'falhou'}`);
        }
      }
    } finally { this.working = false; }
  }
}

@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/media-storage')
export class MediaR2Controller {
  constructor(private readonly r2: MediaR2Service) {}
  @Get() @ApiOperation({ summary: 'Armazenamento de imagens (Cloudflare R2)' })
  view() { return this.r2.view(); }
  @Put() @ApiOperation({ summary: 'Guarda a configuração (a chave secreta fica cifrada)' })
  save(@Body() d: R2SettingsDto, @CurrentUser() u: JwtPayload) { return this.r2.save(d, { id: u.sub, name: u.name ?? u.email }); }
  @Post('test') @ApiOperation({ summary: 'Testa a gravação e a leitura pública' })
  test() { return this.r2.test(); }
}
