import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign as signData } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { NotifyFanoutService, type PushAudience } from './notify-fanout.service';

/** Subscrição do navegador (PushSubscription.toJSON()). */
export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string } }

/**
 * Só os serviços de push dos navegadores (Chrome/Edge/Android, Firefox, Windows, Safari): o servidor
 * nunca faz pedidos para outros endereços (impede usar a subscrição para chegar a redes internas).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[\w-]+\.push\.services\.mozilla\.com$/,
  /^[\w.-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[\w-]+\.push\.apple\.com$/];
export function pushEndpointOk(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}
const b64u = (b: Buffer): string => b.toString('base64url');
const unb64u = (s: string): Buffer => Buffer.from(s, 'base64url');

/**
 * Corpo cifrado de uma notificação Web Push (RFC 8291, `aes128gcm`).
 * `uaPublic` (65 bytes) e `authSecret` (16 bytes) vêm da subscrição do navegador.
 */
export function encryptPush(plain: Buffer, uaPublic: Buffer, authSecret: Buffer): Buffer {
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const secret = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', secret, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/**
 * NOTIFICAÇÕES DO TELEMÓVEL E DO COMPUTADOR (como as do Facebook): «Tens uma nova mensagem» /
 * «Tens uma nova notificação», com o logótipo e o nome (LPS Vendas / LPS Kwanza), mesmo com o
 * separador fechado. Web Push padrão: as chaves VAPID são geradas pelo servidor na primeira vez e
 * ficam na base de dados (não há segredo para configurar). Cada aparelho guarda a sua subscrição.
 */
@Injectable()
export class PushService implements OnModuleInit {
  private readonly log = new Logger('Push');
  private keys: { publicKey: string; jwk: { kty: string; crv: string; x: string; y: string; d: string } } | null = null;

  constructor(private readonly prisma: PrismaService, private readonly fanout: NotifyFanoutService) {}

  onModuleInit(): void {
    this.fanout.setPushSender((to, kind, url) => { void this.send(to, kind, url).catch((e) => this.log.warn(`push: ${(e as Error).message}`)); });
    if (process.env.NODE_ENV === 'test') return;
    void this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.push_subs (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        audience TEXT NOT NULL,
        schema_name TEXT,
        user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).then(() => this.prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS push_subs_who_idx ON public.push_subs (audience, user_id)`))
      .then(() => this.prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public.push_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`))
      .catch((e) => this.log.warn(`push_subs: ${(e as Error).message}`));
  }

  /** Chaves VAPID: geradas uma vez e guardadas (todas as réplicas usam as mesmas). */
  private async vapid() {
    if (this.keys) return this.keys;
    const r = await this.prisma.$queryRaw<{ value: string }[]>(Prisma.sql`SELECT value FROM public.push_meta WHERE key = 'vapid'`).catch(() => []);
    if (!r[0]) {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const jwk = privateKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string; y: string; d: string };
      await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.push_meta (key, value) VALUES ('vapid', ${JSON.stringify(jwk)}) ON CONFLICT (key) DO NOTHING`);
    }
    const v = (await this.prisma.$queryRaw<{ value: string }[]>(Prisma.sql`SELECT value FROM public.push_meta WHERE key = 'vapid'`))[0];
    const jwk = JSON.parse(v.value) as { kty: string; crv: string; x: string; y: string; d: string };
    this.keys = { jwk, publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])) };
    return this.keys;
  }

  async publicKey(): Promise<string> { return (await this.vapid()).publicKey; }

  async subscribe(sub: PushSub, who: PushAudience): Promise<{ ok: true }> {
    const endpoint = String(sub?.endpoint ?? '');
    if (endpoint.length > 900 || !pushEndpointOk(endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('Subscrição inválida.');
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.push_subs (endpoint, p256dh, auth, audience, schema_name, user_id) VALUES (${endpoint}, ${sub.keys.p256dh}, ${sub.keys.auth}, ${who.audience}, ${who.schema ?? null}, ${who.userId})
      ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, audience = EXCLUDED.audience, schema_name = EXCLUDED.schema_name, user_id = EXCLUDED.user_id, created_at = now()`);
    return { ok: true };
  }

  async unsubscribe(endpoint: string, auth?: string): Promise<{ ok: true }> {
    // Pedido do aparelho: tem de provar que é dele (a chave `auth` da subscrição).
    if (auth !== undefined) await this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.push_subs WHERE endpoint = ${String(endpoint ?? '')} AND auth = ${auth}`).catch(() => undefined);
    else await this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.push_subs WHERE endpoint = ${String(endpoint ?? '')}`).catch(() => undefined);
    return { ok: true };
  }

  /** Envia a todos os aparelhos desta pessoa. */
  async send(to: PushAudience, kind: 'message' | 'notification', url: string): Promise<number> {
    const subs = await this.prisma.$queryRaw<{ endpoint: string; p256dh: string; auth: string }[]>(Prisma.sql`
      SELECT endpoint, p256dh, auth FROM public.push_subs
      WHERE audience = ${to.audience} AND user_id = ${to.userId} AND (${to.schema ?? null}::text IS NULL OR schema_name = ${to.schema ?? null})
      LIMIT 20`).catch(() => []);
    if (!subs.length) return 0;
    const kw = to.audience === 'associate';
    const payload = Buffer.from(JSON.stringify({
      title: kw ? 'LPS Kwanza' : 'LPS Vendas',
      body: kind === 'message' ? 'Tens uma nova mensagem' : 'Tens uma nova notificação',
      url, kind, tag: `${kind}-${to.userId}`,
    }));
    const k = await this.vapid();
    let n = 0;
    // Em paralelo: um serviço de push lento não atrasa os outros aparelhos.
    await Promise.all(subs.map(async (s) => {
      if (!pushEndpointOk(s.endpoint)) { await this.unsubscribe(s.endpoint); return; }
      try {
        const aud = new URL(s.endpoint).origin;
        const head = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
        const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:suporte@lpsvendas.com.de' })));
        const sig = signData('sha256', Buffer.from(`${head}.${claims}`), { key: createPrivateKey({ key: k.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
        const body = encryptPush(payload, unb64u(s.p256dh), unb64u(s.auth));
        const res = await fetch(s.endpoint, {
          method: 'POST', body, signal: AbortSignal.timeout(10_000), redirect: 'error',
          headers: { authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${k.publicKey}`, 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high', topic: kind },
        });
        if (res.status === 404 || res.status === 410) await this.unsubscribe(s.endpoint);
        else if (res.ok) n++;
        else this.log.warn(`push ${res.status}: ${(await res.text()).slice(0, 160)}`);
      } catch (e) { this.log.warn(`push: ${(e as Error).message}`); }
    }));
    return n;
  }
}
