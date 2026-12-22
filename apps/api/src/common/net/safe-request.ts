import { lookup as dnsLookup } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * PEDIDOS A ENDEREÇOS ESCRITOS POR UTILIZADORES (câmaras, integrações…).
 *
 * Quem escreve o endereço escolhe para onde o SERVIDOR se liga. Sem travão, uma «câmara» em
 * `http://127.0.0.1:3000/…` ou `http://169.254.169.254/…` mostrava o que só o servidor vê
 * (SSRF). Esta é a única porta de saída para esses endereços:
 *   • só http(s) e só para endereços públicos — escritos em número, em IPv6 ou por um nome;
 *   • o nome é resolvido UMA vez e é a esse endereço que se liga (mudar o DNS entre a
 *     verificação e a ligação não serve de nada);
 *   • cada redirecionamento volta a ser verificado.
 *
 * NO SERVIDOR DA LOJA (`NDOMBAXI_MODE=local`) as câmaras estão na rede da própria loja: aí as
 * redes privadas são aceites; o próprio computador e os endereços de ligação local nunca.
 */
const never = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) never.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fe80::', 10], ['ff00::', 8]] as const) never.addSubnet(net, bits, 'ipv6');
const lan = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['100.64.0.0', 10], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15]] as const) lan.addSubnet(net, bits, 'ipv4');
lan.addSubnet('fc00::', 7, 'ipv6');

const lanAllowed = (): boolean => process.env.NDOMBAXI_MODE === 'local';

/** IPv4 escondido num IPv6 (`::ffff:10.0.0.1`, `64:ff9b::…`): vale o IPv4. */
function embeddedV4(ip: string): string | null {
  const dotted = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) return dotted[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return null;
  const [a, b] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

/** Este endereço IP pode ser contactado a pedido de um utilizador? */
export function isAllowedIp(raw: string): boolean {
  const ip = embeddedV4(raw) ?? raw;
  const v = isIP(ip);
  if (!v) return false;
  const family = v === 4 ? 'ipv4' : 'ipv6';
  return !never.check(ip, family) && (lanAllowed() || !lan.check(ip, family));
}

/** Verificação rápida ao gravar (o nome só é resolvido no pedido). */
export function isSafePublicUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) return isAllowedIp(host);
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return false;
  return lanAllowed() || (host.includes('.') && !host.endsWith('.local'));
}

export class UnsafeUrlError extends Error {
  constructor() { super('Endereço interno não permitido.'); this.name = 'UnsafeUrlError'; }
}

/** Resolve o nome e recusa a ligação se ALGUM dos endereços for interno. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) { callback(err, '', 0); return; }
    if (!list.length || !list.every((a) => isAllowedIp(a.address))) { callback(new UnsafeUrlError() as NodeJS.ErrnoException, '', 0); return; }
    if ((options as { all?: boolean }).all) (callback as unknown as (e: null, l: typeof list) => void)(null, list);
    else callback(null, list[0].address, list[0].family);
  });
};

export interface SafeResponse { status: number; ok: boolean; type: string; body: IncomingMessage }

/**
 * GET para um endereço escrito por um utilizador. `timeoutMs` conta para o pedido TODO, corpo
 * incluído (como `AbortSignal.timeout`). Lança `UnsafeUrlError` se o destino for interno.
 */
export async function safeGet(raw: string, o: { timeoutMs: number; headers?: Record<string, string>; redirects?: number }): Promise<SafeResponse> {
  if (!isSafePublicUrl(raw)) throw new UnsafeUrlError();
  const url = new URL(raw);
  const signal = AbortSignal.timeout(o.timeoutMs);
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, { lookup: guardedLookup, headers: o.headers, signal, agent: false }, resolve);
    req.on('error', reject);
  });
  res.on('error', () => undefined); // o prazo a meio do corpo não pode deitar abaixo o processo
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400 && res.headers.location) {
    res.destroy();
    const left = o.redirects ?? 3;
    if (left <= 0) throw new Error('Demasiados redirecionamentos.');
    return safeGet(new URL(res.headers.location, url).toString(), { ...o, redirects: left - 1 });
  }
  return { status, ok: status >= 200 && status < 300, type: String(res.headers['content-type'] ?? '').toLowerCase(), body: res };
}

/** Lê o corpo até `max` bytes; mais do que isso é recusado. */
export async function readUpTo(body: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = []; let n = 0;
  for await (const c of body) {
    n += (c as Buffer).length;
    if (n > max) { body.destroy(); throw new Error('Resposta demasiado grande.'); }
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts);
}
