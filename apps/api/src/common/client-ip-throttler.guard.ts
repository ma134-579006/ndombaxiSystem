import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

/**
 * Faixas públicas do Cloudflare (https://www.cloudflare.com/ips/). A PONTE do site (`/papi`,
 * Cloudflare Pages `_worker.js`) serve os aparelhos antigos que não aceitam o certificado do
 * servidor; para a API, esses pedidos chegam de um IP do Cloudflare — o mesmo para muitos clientes.
 */
const CLOUDFLARE = new BlockList();
for (const c of [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
]) { const [a, p] = c.split('/'); CLOUDFLARE.addSubnet(a, Number(p), 'ipv4'); }
for (const c of [
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/29',
]) { const [a, p] = c.split('/'); CLOUDFLARE.addSubnet(a, Number(p), 'ipv6'); }

const clean = (ip: string) => ip.trim().replace(/^::ffff:/, '');

/** O IP vem do Cloudflare? */
export function isCloudflareIp(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const v = clean(ip);
  const fam = isIP(v);
  return fam === 4 ? CLOUDFLARE.check(v, 'ipv4') : fam === 6 ? CLOUDFLARE.check(v, 'ipv6') : false;
}

/**
 * IP do cliente para os limites de pedidos. Pedido que chega pela NOSSA ponte (IP do Cloudflare e
 * `CF-Worker` da nossa zona): usa o IP do cliente que a ponte pôs em `X-Forwarded-For` (1.º valor) —
 * sem isto, todos os aparelhos antigos partilhavam o mesmo limite. Nos restantes casos, quem se ligou a nós
 * (ninguém contorna o limite forjando cabeçalhos, nem com um worker próprio no Cloudflare).
 */
/** Workers NOSSOS (a ponte do site). O Cloudflare põe `CF-Worker: <zona>` em cada pedido que um worker faz e o
 *  código do worker NÃO o pode mudar — um worker de outra pessoa chega com a zona dele, não com a nossa. */
const OUR_WORKER = /^(?:lpsvendas\.com\.de|(?:[a-z0-9-]+\.)?ndombaxisystem-(?:admin|caixa|loja)\.pages\.dev)$/i;

/** Render: há um Cloudflare à frente do alojamento, que escreve em `CF-Connecting-IP` quem se ligou a ele (o cliente não o consegue forjar). */
const behindCloudflare = () => !!process.env.RENDER || process.env.TRUST_CF === '1';
const INNER = new BlockList();
for (const [a, b] of [['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) INNER.addSubnet(a, b, 'ipv4');
for (const [a, b] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) INNER.addSubnet(a, b, 'ipv6');
const isInner = (ip: string) => { const v = isIP(ip); return !!v && INNER.check(ip, v === 4 ? 'ipv4' : 'ipv6'); };

export function clientIpOf(req: { ip?: string; headers?: Record<string, string | string[] | undefined> }): string {
  const head = (n: string) => { const v = req.headers?.[n]; return String(Array.isArray(v) ? v[0] : v ?? '').trim(); };
  const own = clean(req.ip ?? ''), chain = head('x-forwarded-for').split(',').map(clean).filter((x) => isIP(x)), worker = head('cf-worker');
  // Em 23/12/2026 `req.ip` em produção era o do Cloudflare ou o interno do Render, o MESMO para muita gente: o limite de pedidos
  // era partilhado entre clientes e a defesa não via ninguém. Atrás do Cloudflare vale o que ele viu.
  let ip = own;
  if (behindCloudflare() && (isCloudflareIp(own) || isInner(own) || !own)) {
    const seen = clean(head('cf-connecting-ip'));
    // Sem esse cabeçalho: o primeiro endereço a contar da direita que não seja dos intermediários (o que está à esquerda pode ser inventado).
    ip = isIP(seen) ? seen : (worker ? undefined : [...chain].reverse().find((x) => !isInner(x) && !isCloudflareIp(x))) ?? own;
  }
  // Pela NOSSA ponte: o endereço que ela pôs. Outro worker qualquer do Cloudflare não é de confiança.
  if (isCloudflareIp(ip) && OUR_WORKER.test(worker)) return chain[0] ?? ip;
  return ip;
}

/**
 * Sessão de quem faz o pedido (`tipo:id`), com a assinatura CONFERIDA: ninguém ganha pedidos a inventar sessões.
 * Serve só para contar; quem autoriza continua a ser o JwtStrategy de cada área.
 */
export function sessionOf(req: { headers?: Record<string, string | string[] | undefined> }): string | null {
  const t = /^Bearer\s+([\w-]{1,512})\.([\w-]{1,4096})\.([\w-]{43})$/i.exec(String(req.headers?.authorization ?? '')); const secret = process.env.JWT_ACCESS_SECRET;
  if (!t || !secret) return null;
  const given = Buffer.from(t[3], 'base64url');
  const ok = [secret, `${secret}::kwanza`].some((k) => { const mine = createHmac('sha256', k).update(`${t[1]}.${t[2]}`).digest(); return mine.length === given.length && timingSafeEqual(mine, given); });
  if (!ok) return null;
  try {
    const p = JSON.parse(Buffer.from(t[2], 'base64url').toString('utf8')) as { sub?: unknown; email?: unknown; exp?: unknown; typ?: unknown; tenantId?: unknown };
    const id = String(p.sub ?? p.email ?? ''); if (!id || (typeof p.exp === 'number' && p.exp * 1000 < Date.now())) return null;
    return `s:${String(p.typ ?? '')}:${String(p.tenantId ?? '')}:${id}`;
  } catch { return null; }
}

/**
 * Limite de pedidos. Uma loja inteira (várias caixas, o painel, a cozinha) sai para a internet pelo MESMO endereço, e nas redes
 * móveis são milhares de pessoas: contar só por endereço cortava quem estava a trabalhar. Por isso, com sessão conta-se por
 * sessão. As tentativas de palavra-passe e de PIN de quem ainda não entrou continuam a contar por endereço.
 */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return sessionOf(req) ?? clientIpOf(req);
  }
}
