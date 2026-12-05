import { of, lastValueFrom } from 'rxjs';
import { magicOk } from '../../ecommerce/media-r2';
import { UploadOffloadInterceptor } from './upload-offload.interceptor';

const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(5000, 1)]).toString('base64');
const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg><script>alert(1)</script>' + ' '.repeat(5000) + '</svg>').toString('base64');

function ctx(body: unknown, user: unknown = { sub: 'u1', tenantSchema: 't_demo' }, path = '/products') {
  const req = { method: 'POST', body, user, path };
  return { req, ctx: { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }) } as never };
}

describe('magicOk', () => {
  it('confere os primeiros bytes com o tipo', () => {
    expect(magicOk('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]))).toBe(true);
    expect(magicOk('image/png', Buffer.from('<svg>'))).toBe(false);
    expect(magicOk('application/pdf', Buffer.from('%PDF-1.7'))).toBe(true);
    expect(magicOk('image/svg+xml', Buffer.from('<svg>'))).toBe(false);
  });
});

describe('UploadOffloadInterceptor', () => {
  const r2 = { enabled: jest.fn(async () => true), upload: jest.fn(async () => 'https://ficheiros.exemplo/ficheiros/abc.png') };
  const next = { handle: () => of('ok') };
  beforeEach(() => { r2.upload.mockClear(); });

  it('troca a imagem pelo endereço do R2 (também dentro de listas)', async () => {
    const { req, ctx: c } = ctx({ name: 'X', imageUrl: png, gallery: [png, 'https://ja.existe/x.png'] });
    await lastValueFrom(new UploadOffloadInterceptor(r2 as never).intercept(c, next));
    expect(req.body).toEqual({ name: 'X', imageUrl: 'https://ficheiros.exemplo/ficheiros/abc.png', gallery: ['https://ficheiros.exemplo/ficheiros/abc.png', 'https://ja.existe/x.png'] });
  });

  it('pedido anónimo (rota pública) nunca escreve no R2', async () => {
    const { req, ctx: c } = ctx({ imageUrl: png }, null);
    await lastValueFrom(new UploadOffloadInterceptor(r2 as never).intercept(c, next));
    expect(r2.upload).not.toHaveBeenCalled();
    expect((req.body as { imageUrl: string }).imageUrl).toBe(png);
  });

  it('cliente final (sem empresa) não escreve no R2', async () => {
    const { req, ctx: c } = ctx({ imageUrl: png }, { sub: 'cliente', role: 'CUSTOMER' });
    await lastValueFrom(new UploadOffloadInterceptor(r2 as never).intercept(c, next));
    expect(r2.upload).not.toHaveBeenCalled();
    expect((req.body as { imageUrl: string }).imageUrl).toBe(png);
  });

  it('SVG fica como está (não vai para o domínio público)', async () => {
    const { req, ctx: c } = ctx({ imageUrl: svg });
    await lastValueFrom(new UploadOffloadInterceptor(r2 as never).intercept(c, next));
    expect(r2.upload).not.toHaveBeenCalled();
    expect((req.body as { imageUrl: string }).imageUrl).toBe(svg);
  });

  it('R2 falhou → mantém o original (nada se perde)', async () => {
    r2.upload.mockImplementationOnce(async () => null as never);
    const { req, ctx: c } = ctx({ imageUrl: png });
    await lastValueFrom(new UploadOffloadInterceptor(r2 as never).intercept(c, next));
    expect((req.body as { imageUrl: string }).imageUrl).toBe(png);
  });
});
