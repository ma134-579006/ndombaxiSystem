import { BadRequestException, Body, Controller, Get, Injectable, Logger, OnModuleDestroy, OnModuleInit, Post, Put } from '@nestjs/common';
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
/**
 * Uploads de TODAS as apps: imagens, vídeos e documentos (nunca SVG/HTML — executariam
 * no domínio público). Tipos fechados e bytes conferidos.
 */
const UPLOAD = /^data:(image\/(?:png|jpe?g|webp|gif|avif)|video\/(?:mp4|webm|quicktime)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation));base64,([A-Za-z0-9+/=\s]+)$/i;
/** Imagens e documentos até 10 MB; vídeos até 35 MB (o pedido JSON tem 50 MB com o base64). */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 35 * 1024 * 1024;
/** Plano gratuito do R2: 10 GB guardados por mês. */
export const R2_FREE_BYTES = 10 * 1024 * 1024 * 1024;
/** Categoria para o painel de espaço. */
export const kindOf = (mime: string): 'imagens' | 'videos' | 'documentos' =>
  mime.startsWith('image/') ? 'imagens' : mime.startsWith('video/') ? 'videos' : 'documentos';

/** Os primeiros bytes têm de bater certo com o tipo declarado (não se confia no cliente). */
export function magicOk(mime: string, b: Buffer): boolean {
  const s = (i: number, txt: string) => b.subarray(i, i + txt.length).toString('latin1') === txt;
  switch (mime) {
    case 'image/png': return b.length > 8 && b[0] === 0x89 && s(1, 'PNG');
    case 'image/jpeg': case 'image/jpg': return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/gif': return s(0, 'GIF8');
    case 'image/webp': return s(0, 'RIFF') && s(8, 'WEBP');
    case 'image/avif': return s(4, 'ftyp') && (s(8, 'avif') || s(8, 'avis'));
    case 'application/pdf': return s(0, '%PDF');
    // MP4 e MOV: caixa «ftyp» no início; WebM: cabeçalho EBML.
    case 'video/mp4': case 'video/quicktime': return s(4, 'ftyp');
    case 'video/webm': return b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    // Word/Excel/PowerPoint modernos são ZIP.
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
    default: return false;
  }
}
const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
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
  // Várias imagens a chegar ao mesmo tempo num sistema novo: só uma cria a linha; as outras releem.
  private async row() {
    const s = await this.prisma.mediaStorageSettings.findUnique({ where: { id: 'default' } });
    if (s) return s;
    try { return await this.prisma.mediaStorageSettings.create({ data: { id: 'default' } }); } catch { return this.prisma.mediaStorageSettings.findUniqueOrThrow({ where: { id: 'default' } }); }
  }

  async view() {
    const s = await this.row();
    const agg = await this.prisma.mediaObject.aggregate({ _count: { id: true }, _sum: { bytes: true } });
    // Espaço por tipo (imagens / vídeos / documentos) e os ficheiros mais recentes.
    const byMime = await this.prisma.mediaObject.groupBy({ by: ['mime'], _count: { id: true }, _sum: { bytes: true } });
    const byKind: Record<string, { count: number; bytes: number }> = { imagens: { count: 0, bytes: 0 }, videos: { count: 0, bytes: 0 }, documentos: { count: 0, bytes: 0 } };
    for (const g of byMime) { const k = byKind[kindOf(g.mime)]; k.count += g._count.id; k.bytes += g._sum.bytes ?? 0; }
    const recent = await this.prisma.mediaObject.findMany({ orderBy: { createdAt: 'desc' }, take: 30, select: { name: true, mime: true, bytes: true, createdAt: true } });
    return {
      enabled: s.enabled, accountId: s.accountId, bucket: s.bucket, publicBase: s.publicBase, accessKeyId: s.accessKeyId, hasSecret: !!s.secretEnc,
      objects: agg._count.id, bytes: agg._sum.bytes ?? 0, pending: this.queue.size,
      freeBytes: R2_FREE_BYTES, byKind,
      recent: recent.map((r) => ({ name: r.name, url: s.publicBase ? `${s.publicBase}/${r.name}` : '', mime: r.mime, kind: kindOf(r.mime), bytes: r.bytes, createdAt: r.createdAt })),
    };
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

  /** Apaga do R2 um ficheiro NOSSO (ex.: o documento de identidade de uma conta eliminada). Falhas não bloqueiam. */
  async removeOwn(url: string | null | undefined): Promise<void> {
    if (!url || !(await this.isOwnUrl(url))) return;
    const c = await this.conf().catch(() => null);
    if (!c) return;
    await this.call(c, 'DELETE', url.slice(c.publicBase.length + 1)).catch(() => undefined);
  }

  /** Está ligado e configurado? (rápido: a configuração fica 60 s em memória) */
  async enabled(): Promise<boolean> { return !!(await this.conf().catch(() => null)); }

  /** É um ficheiro NOSSO no R2 (endereço público configurado, pasta ficheiros/)? Usado quando o UploadOffloadInterceptor já trocou o upload pelo endereço. */
  async isOwnUrl(url: string): Promise<boolean> {
    const c = await this.conf().catch(() => null);
    if (!c || !url.startsWith(`${c.publicBase}/ficheiros/`)) return false;
    // Só ficheiros/<resumo>.<ext> (como o upload() os cria): sem «..», «//» nem outras pastas.
    return /^ficheiros\/[A-Za-z0-9_-]+\.[a-z0-9]{2,5}$/.test(url.slice(c.publicBase.length + 1));
  }

  /**
   * Envia JÁ um upload (data URL) para o R2 e devolve o endereço público; `null` se o
   * R2 estiver desligado, o ficheiro não for de um tipo aceite, ou o envio falhar
   * (quem chama mantém então o original — nenhum upload se perde).
   * O nome é o resumo do conteúdo: o mesmo ficheiro nunca é enviado duas vezes.
   */
  async upload(src: string): Promise<string | null> {
    const m = UPLOAD.exec(src);
    if (!m) return null;
    const c = await this.conf().catch(() => null);
    if (!c) return null;
    const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
    const body = Buffer.from(m[2], 'base64');
    const max = mime.startsWith('video/') ? VIDEO_MAX_BYTES : UPLOAD_MAX_BYTES;
    if (body.length === 0 || body.length > max || !magicOk(mime, body)) return null;
    const id = mediaId(src);
    if (!this.loaded) {
      for (const o of await this.prisma.mediaObject.findMany({ select: { id: true, name: true } })) this.known.set(o.id, o.name);
      this.loaded = true;
    }
    const known = this.known.get(id);
    if (known) return `${c.publicBase}/${known}`;
    const name = `ficheiros/${id}.${EXT[mime] ?? 'bin'}`;
    try {
      await this.call(c, 'PUT', name, body, mime);
      await this.prisma.mediaObject.upsert({ where: { id }, update: { name }, create: { id, name, mime, bytes: body.length } });
      this.known.set(id, name);
      return `${c.publicBase}/${name}`;
    } catch (e) {
      this.log.warn(`R2 (upload): ${e instanceof Error ? e.message : 'falhou'}`);
      return null;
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

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Passa para o R2 os ficheiros que JÁ estão embutidos na base de dados (data URL)
 * e deixa lá só o endereço. Trabalha por lotes curtos (no máximo ~25 s ou 100
 * ficheiros por chamada) — repetir até `done`. Só toca em colunas de texto.
 */
@Injectable()
export class MediaMigrationService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(MediaMigrationService.name);
  constructor(private readonly prisma: PrismaService, private readonly r2: MediaR2Service) {}

  /**
   * REGRA PERMANENTE: sem intervenção humana. Com o R2 ligado, o servidor procura sozinho
   * (a cada 2 min) ficheiros que ainda estejam na base de dados — de qualquer origem — e
   * move-os para o R2, lote a lote, até não sobrar nenhum. O botão é só para forçar já.
   */
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<{ moved: number; skipped: number; scannedColumns: number; done: boolean }> | null = null;
  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    // Ritmo adaptativo: 2 min enquanto houver ficheiros a mover; 30 min quando já não há
    // (não varre a BD inteira a toda a hora). Os novos uploads já vão direto ao R2.
    const tick = async () => {
      let moved = 0;
      try {
        if (await this.r2.enabled()) {
          // Vários lotes seguidos enquanto houver o que mover (máx. 12 por ronda).
          for (let i = 0; i < 12; i++) {
            const r = await this.run();
            moved += r.moved;
            if (r.done || r.moved === 0) break;
          }
          if (moved) this.log.log(`R2 automático: ${moved} ficheiro(s) movido(s)`);
        }
      } catch (e) { this.log.warn(`R2 automático: ${e instanceof Error ? e.message : e}`); }
      this.timer = setTimeout(() => { void tick(); }, moved > 0 ? 2 * 60_000 : 30 * 60_000);
      this.timer.unref?.();
    };
    this.timer = setTimeout(() => { void tick(); }, 30_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearTimeout(this.timer); }

  /** Um lote. Se já houver um a correr (automático ou botão), espera por ele em vez de duplicar. */
  async run() {
    if (this.running) return this.running;
    this.running = this.batch().finally(() => { this.running = null; });
    return this.running;
  }

  private async batch() {
    if (!(await this.r2.enabled())) throw new BadRequestException('Ligue primeiro o Cloudflare R2 (e teste).');
    const t0 = Date.now();
    const cols = await this.prisma.$queryRawUnsafe<{ s: string; t: string; c: string }[]>(
      `SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS c
         FROM information_schema.columns c
         JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
        WHERE c.data_type = 'text' AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
          AND c.table_name NOT IN ('_prisma_migrations', 'sync_operations', 'audit_logs')`,
    );
    let moved = 0, skipped = 0, scanned = 0, cut = false;
    for (const { s, t, c } of cols) {
      if (moved >= 100 || Date.now() - t0 > 25_000) { cut = true; break; } // recusados não contam: nunca prende
      scanned++;
      const tbl = `${ident(s)}.${ident(t)}`, col = ident(c);
      // Primeiro só os ids e tamanhos; depois lê UM valor de cada vez até 64 MB por
      // lote (vídeos de 35 MB em base64 rebentavam a memória se viessem 25 de uma vez).
      let ids: { id: string; n: number }[] = [];
      try {
        ids = await this.prisma.$queryRawUnsafe<{ id: string; n: number }[]>(
          `SELECT ctid::text AS id, length(${col})::int AS n FROM ${tbl} WHERE ${col} ~ '^data:(image/(png|jpe?g|webp|gif|avif)|video/(mp4|webm|quicktime)|application/(pdf|vnd\\.openxmlformats-officedocument\\.[a-z.]+));base64,' AND length(${col}) >= 4096 LIMIT 25`,
        );
      } catch (e) {
        this.log.warn(`migração: ${s}.${t}.${c}: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      const rows: { id: string; v: string }[] = [];
      let budget = 64 * 1024 * 1024;
      for (const x of ids) {
        if (rows.length > 0 && x.n > budget) break;
        const one = await this.prisma.$queryRawUnsafe<{ v: string }[]>(`SELECT ${col} AS v FROM ${tbl} WHERE ctid = $1::tid`, x.id).catch(() => []);
        if (one[0]?.v) { rows.push({ id: x.id, v: one[0].v }); budget -= x.n; }
      }
      let movedHere = 0;
      for (const r of rows) {
        const url = await this.r2.upload(r.v);
        if (!url) { skipped++; continue; }
        await this.prisma.$executeRawUnsafe(`UPDATE ${tbl} SET ${col} = $1 WHERE ctid = $2::tid AND ${col} = $3`, url, r.id, r.v);
        moved++; movedHere++;
      }
      // Há mais nesta coluna e alguma passou: a próxima chamada continua aqui. Se nenhuma
      // passou (ficheiros recusados), segue para a coluna seguinte — nunca fica presa.
      if ((ids.length === 25 || rows.length < ids.length) && movedHere > 0) { cut = true; break; }
    }
    // `skipped` = tipos não aceites (ex.: SVG) ou falha do R2: ficam como estão.
    return { moved, skipped, scannedColumns: scanned, done: !cut && moved === 0 };
  }
}

@ApiTags('super-admin')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('super-admin/media-storage')
export class MediaR2Controller {
  constructor(private readonly r2: MediaR2Service, private readonly migration: MediaMigrationService) {}
  @Get() @ApiOperation({ summary: 'Armazenamento de imagens (Cloudflare R2)' })
  view() { return this.r2.view(); }
  @Put() @ApiOperation({ summary: 'Guarda a configuração (a chave secreta fica cifrada)' })
  save(@Body() d: R2SettingsDto, @CurrentUser() u: JwtPayload) { return this.r2.save(d, { id: u.sub, name: u.name ?? u.email }); }
  @Post('test') @ApiOperation({ summary: 'Testa a gravação e a leitura pública' })
  test() { return this.r2.test(); }
  @Post('migrate') @ApiOperation({ summary: 'Move para o R2 os ficheiros antigos guardados na base de dados (um lote; repetir até done)' })
  migrate() { return this.migration.run(); }
}
