import { createHash, createHmac, randomUUID } from 'node:crypto';

/**
 * Cloudflare R2 (armazenamento de ficheiros) — sem dependências: PUT assinado
 * com AWS SigV4 (o R2 fala a API do S3).
 *
 * Configuração SÓ por variáveis de ambiente (nunca no Git):
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET,
 *   R2_PUBLIC_URL  (ex.: https://ficheiros.lpsvendas.com.de — domínio público do bucket)
 * Sem estas variáveis, `r2Enabled()` é falso e tudo continua como antes.
 */
export function r2Enabled(): boolean {
  const e = process.env;
  return !!(e.R2_ACCOUNT_ID && e.R2_ACCESS_KEY_ID && e.R2_SECRET_ACCESS_KEY && e.R2_BUCKET && e.R2_PUBLIC_URL);
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();

const EXT: Record<string, string> = {
  'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/avif': 'avif', 'application/pdf': 'pdf',
};

/** Envia um ficheiro para o R2 e devolve o endereço público. */
export async function r2Put(body: Buffer, contentType: string, prefix: string): Promise<string> {
  const e = process.env;
  const account = e.R2_ACCOUNT_ID!, bucket = e.R2_BUCKET!;
  const host = `${account}.r2.cloudflarestorage.com`;
  const ext = EXT[contentType.toLowerCase()] ?? 'bin';
  const now = new Date();
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const amzDate = `${day}T${now.toISOString().slice(11, 19).replace(/:/g, '')}Z`;
  const safePrefix = prefix.replace(/[^a-z0-9_/-]/gi, '').slice(0, 80) || 'geral';
  const key = `${safePrefix}/${now.getUTCFullYear()}/${randomUUID()}.${ext}`;
  const path = `/${bucket}/${key}`;
  const payloadHash = sha256(body);
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
  const canonical = [
    'PUT', path, '',
    `content-type:${contentType}`, `host:${host}`, `x-amz-content-sha256:${payloadHash}`, `x-amz-date:${amzDate}`, '',
    signedHeaders, payloadHash,
  ].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const kDate = hmac(`AWS4${e.R2_SECRET_ACCESS_KEY}`, day);
  const kSigning = hmac(hmac(hmac(kDate, 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  const res = await fetch(`https://${host}${path}`, {
    method: 'PUT',
    headers: {
      'content-type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${e.R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`R2 ${res.status}`);
  return `${e.R2_PUBLIC_URL!.replace(/\/+$/, '')}/${key}`;
}

/** `data:<tipo>;base64,<dados>` → { tipo, bytes } (só imagens e PDF). */
export function parseDataUrl(s: string): { type: string; body: Buffer } | null {
  const m = /^data:((?:image\/[a-z0-9.+-]+)|(?:application\/pdf));base64,([a-z0-9+/=\s]+)$/i.exec(s);
  if (!m) return null;
  return { type: m[1].toLowerCase(), body: Buffer.from(m[2], 'base64') };
}
