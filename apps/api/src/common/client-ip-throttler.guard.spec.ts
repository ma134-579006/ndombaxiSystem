import { createHmac } from 'node:crypto';
import { clientIpOf, isCloudflareIp, sessionOf } from './client-ip-throttler.guard';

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
  it('no Render (atrás do Cloudflare) vê cada cliente e não o endereço partilhado', () => {
    process.env.RENDER = 'true';
    try {
      // o que acontecia em produção: req.ip era do Cloudflare ou interno
      for (const ip of ['172.68.1.1', '10.17.3.4', '::ffff:10.17.3.4']) expect(clientIpOf({ ip, headers: { 'cf-connecting-ip': '41.63.10.5', 'x-forwarded-for': '1.1.1.7, 41.63.10.5, 172.68.1.1' } })).toBe('41.63.10.5');
      expect(clientIpOf({ ip: '10.17.3.4', headers: { 'x-forwarded-for': '9.9.9.9, 41.63.10.5, 172.68.1.1' } })).toBe('41.63.10.5'); // sem o cabeçalho: o da direita, nunca o inventado à esquerda
      expect(clientIpOf({ ip: '10.17.3.4', headers: { 'cf-worker': 'lpsvendas.com.de', 'cf-connecting-ip': '2a06:98c0:3600::103', 'x-forwarded-for': '41.63.10.6, 2a06:98c0:3600::103' } })).toBe('41.63.10.6');
      expect(clientIpOf({ ip: '10.17.3.4', headers: { 'cf-worker': 'atacante.workers.dev', 'cf-connecting-ip': '2a06:98c0:3600::103', 'x-forwarded-for': '41.63.10.6, 2a06:98c0:3600::103' } })).toBe('2a06:98c0:3600::103');
      expect(clientIpOf({ ip: '10.17.3.4', headers: {} })).toBe('10.17.3.4');
    } finally { delete process.env.RENDER; }
  });
  it('fora do Render ninguém se faz passar por outro com esse cabeçalho', () => expect(clientIpOf({ ip: '41.63.10.5', headers: { 'cf-connecting-ip': '1.2.3.4' } })).toBe('41.63.10.5'));
  it('cabeçalho inválido → fica o IP do Cloudflare', () => {
    expect(clientIpOf({ ip: '172.68.1.1', headers: { 'cf-worker': 'lpsvendas.com.de', 'x-forwarded-for': 'lixo' } })).toBe('172.68.1.1');
  });
});

describe('Limite de pedidos: uma loja com várias caixas no mesmo router', () => {
  const secret = 'segredo-de-teste-0123456789abcdef0123456789'; let antes: string | undefined;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sessao = (p: Record<string, unknown>, chave = secret, alg = 'HS256') => { const h = `${b64({ alg, typ: 'JWT' })}.${b64(p)}`; return { headers: { authorization: `Bearer ${h}.${createHmac('sha256', chave).update(h).digest('base64url')}` } }; };
  const fim = Math.floor(Date.now() / 1000) + 600;
  beforeAll(() => { antes = process.env.JWT_ACCESS_SECRET; process.env.JWT_ACCESS_SECRET = secret; });
  afterAll(() => { if (antes === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = antes; });
  it('cada operador conta por si, mesmo com o mesmo endereço', () => {
    const a = sessionOf(sessao({ sub: 'ana', tenantId: 'e1', exp: fim })), b = sessionOf(sessao({ sub: 'rui', tenantId: 'e1', exp: fim }));
    expect(a).toBeTruthy(); expect(b).toBeTruthy(); expect(a).not.toBe(b);
  });
  it('associado do Kwanza também conta por si', () => expect(sessionOf(sessao({ sub: 'k1', exp: fim }, `${secret}::kwanza`))).toBeTruthy());
  it('sessão inventada, sem assinatura ou expirada não dá mais pedidos: conta por endereço', () => {
    expect(sessionOf(sessao({ sub: 'x', exp: fim }, 'outra-chave'))).toBeNull();
    expect(sessionOf(sessao({ sub: 'x', exp: fim - 3600 }))).toBeNull();
    expect(sessionOf({ headers: { authorization: `Bearer ${b64({ alg: 'none' })}.${b64({ sub: 'x' })}.` } })).toBeNull();
    expect(sessionOf({ headers: {} })).toBeNull();
  });
});
