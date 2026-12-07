import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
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
 * sem isto, todos os aparelhos antigos partilhavam o mesmo limite. Nos restantes casos, `req.ip`
 * (ninguém contorna o limite forjando cabeçalhos, nem com um worker próprio no Cloudflare).
 */
/** Workers NOSSOS (a ponte do site). O Cloudflare põe `CF-Worker: <zona>` em cada pedido que um worker faz e o
 *  código do worker NÃO o pode mudar — um worker de outra pessoa chega com a zona dele, não com a nossa. */
const OUR_WORKER = /^(?:lpsvendas\.com\.de|(?:[a-z0-9-]+\.)?ndombaxisystem-(?:admin|caixa|loja)\.pages\.dev)$/i;

export function clientIpOf(req: { ip?: string; headers?: Record<string, string | string[] | undefined> }): string {
  const ip = req.ip ?? '';
  if (!isCloudflareIp(ip)) return ip;
  const w = req.headers?.['cf-worker'];
  if (!OUR_WORKER.test(String(Array.isArray(w) ? w[0] : w ?? '').trim())) return ip; // outro worker: não confia no X-Forwarded-For
  const raw = req.headers?.['x-forwarded-for'];
  const first = clean(String(Array.isArray(raw) ? raw[0] : raw ?? '').split(',')[0] ?? '');
  return isIP(first) ? first : ip;
}

/** ThrottlerGuard com o IP real dos clientes que passam pela ponte do site. */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return clientIpOf(req);
  }
}
