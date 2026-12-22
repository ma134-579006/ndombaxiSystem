import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isAllowedIp, isSafePublicUrl, safeGet, UnsafeUrlError } from './safe-request';

const INTERNOS = [
  'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0/', 'http://[::1]/', 'http://[::]/',
  'http://[::ffff:127.0.0.1]/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://localhost/', 'http://localhost./', 'http://x.localhost/',
  'http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/', 'http://api.railway.internal/', 'file:///etc/passwd', 'gopher://x/', 'ftp://x.pt/', 'não é um endereço',
];
const DA_LOJA = ['http://192.168.1.64/snapshot.jpg', 'http://10.0.0.8:8080/video', 'http://172.20.3.4/', 'http://100.64.1.1/', 'http://[fd00::8]/', 'http://[::ffff:10.0.0.5]/'];

describe('pedidos a endereços escritos por utilizadores', () => {
  afterEach(() => { delete process.env.NDOMBAXI_MODE; });

  it.each(INTERNOS)('recusa sempre %s', (u) => {
    expect(isSafePublicUrl(u)).toBe(false);
    process.env.NDOMBAXI_MODE = 'local';
    expect(isSafePublicUrl(u)).toBe(false);
  });

  it.each(DA_LOJA)('%s: recusado na nuvem, aceite no servidor da loja', (u) => {
    expect(isSafePublicUrl(u)).toBe(false);
    process.env.NDOMBAXI_MODE = 'local';
    expect(isSafePublicUrl(u)).toBe(true);
  });

  it('aceita endereços públicos', () => {
    for (const u of ['https://camara.exemplo.ao/live.m3u8', 'http://41.63.1.2:8080/video', 'https://[2606:4700::1111]/']) expect(isSafePublicUrl(u)).toBe(true);
    expect(isAllowedIp('8.8.8.8')).toBe(true);
  });

  it('um nome que aponta para dentro é recusado na ligação', async () => {
    const srv = http.createServer((_q, r) => r.end('segredo')).listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const { port } = srv.address() as AddressInfo;
    // `localtest.me` e afins resolvem para 127.0.0.1; aqui simula-se com o próprio DNS do sistema.
    const dns = jest.requireActual<typeof import('node:dns')>('node:dns');
    const spy = jest.spyOn(dns, 'lookup').mockImplementation(((_h: string, _o: unknown, cb: (e: null, l: { address: string; family: number }[]) => void) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as never);
    await expect(safeGet(`http://camara.exemplo.ao:${port}/`, { timeoutMs: 2000 })).rejects.toThrow();
    spy.mockRestore();
    await expect(safeGet(`http://127.0.0.1:${port}/`, { timeoutMs: 2000 })).rejects.toBeInstanceOf(UnsafeUrlError);
    await new Promise((r) => srv.close(r));
  });
});
