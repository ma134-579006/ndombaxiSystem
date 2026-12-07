import { clientIpOf, isCloudflareIp } from './client-ip-throttler.guard';

describe('IP do cliente atrás da ponte do site (Cloudflare)', () => {
  it('reconhece IPs do Cloudflare (v4 e v6)', () => {
    expect(isCloudflareIp('104.16.1.1')).toBe(true);
    expect(isCloudflareIp('::ffff:172.64.10.2')).toBe(true);
    expect(isCloudflareIp('2606:4700::1')).toBe(true);
    expect(isCloudflareIp('41.63.10.5')).toBe(false);
  });
  it('pedido pela NOSSA ponte → IP do cliente (1.º do X-Forwarded-For)', () => {
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'cf-worker': 'lpsvendas.com.de', 'x-forwarded-for': '41.63.10.5, 172.68.1.1' } })).toBe('41.63.10.5');
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'cf-worker': 'ndombaxisystem-caixa.pages.dev', 'x-forwarded-for': '41.63.10.6' } })).toBe('41.63.10.6');
  });
  it('worker de OUTRA pessoa no Cloudflare → não confia no X-Forwarded-For (sem contornar o limite)', () => {
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'cf-worker': 'atacante.workers.dev', 'x-forwarded-for': '9.9.9.9' } })).toBe('172.68.1.1');
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'x-forwarded-for': '9.9.9.9' } })).toBe('172.68.1.1');
  });
  it('pedido direto → req.ip (o X-Forwarded-For de quem não é o Cloudflare é ignorado)', () => {
    expect(clientIpOf({ ip: '41.63.10.5', headers: { 'x-forwarded-for': '1.2.3.4' } })).toBe('41.63.10.5');
  });
  it('cabeçalho inválido → fica o IP do Cloudflare', () => {
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'cf-worker': 'lpsvendas.com.de', 'x-forwarded-for': 'lixo' } })).toBe('172.68.1.1');
  });
});
