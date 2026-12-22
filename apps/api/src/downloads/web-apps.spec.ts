import { DownloadsService, PLATFORMS } from './downloads.service';
import { webAppRelease, WEB_APP_VERSION } from './web-apps';

describe('apps antigas do LPS Kwanza e da LPS Loja → instalação pelo navegador', () => {
  const prisma = { appRelease: { findFirst: jest.fn(async ({ where }: { where: { platform: string } }) => ({
    platform: where.platform, version: '3.5.999', minSupported: null, fileUrl: 'https://github.com/a/b/releases/download/x/y.apk',
    downloadPageUrl: null, fileSize: 10, sha256: 'a'.repeat(64), notes: [], fixes: [], requirements: null, releasedAt: new Date(0),
  })) } };
  const svc = new DownloadsService(prisma as never);

  it.each(['android-loja', 'android-kwanza', 'windows-kwanza'])('%s: bloqueia e abre o navegador, com ou sem chave', async (p) => {
    for (const chave of [true, false]) {
      const r = await svc.latestForApp(p, chave);
      expect(r).toMatchObject({ version: WEB_APP_VERSION, mandatory: true, sha256: null, downloadUrl: null });
      expect(r?.downloadPageUrl).toMatch(/^https:\/\/loja\.lpsvendas\.com\.de\/\?instalar=(1|kwanza)&antiga=1$/);
    }
  });

  it('o Kwanza nunca aponta para /kwanza (o Android voltava a abrir a app antiga)', () => {
    expect(new URL(webAppRelease('android-kwanza')!.downloadPageUrl!).pathname).toBe('/');
  });

  it('Loja em Android até ao 11: página de outro endereço, para não voltar a abrir a app antiga', async () => {
    const page = async (ua?: string) => (await svc.latestForApp('android-loja', true, ua))?.downloadPageUrl;
    expect(await page('Mozilla/5.0 (Linux; Android 9; SM-A105F) AppleWebKit')).toBe('https://lpsvendas.com.de/instalar-loja');
    expect(await page('Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit')).toContain('loja.lpsvendas.com.de/?instalar=1');
    expect(await page(undefined)).toContain('loja.lpsvendas.com.de/?instalar=1');
  });

  it('o LPS Vendas continua com o seu instalador', async () => {
    for (const p of PLATFORMS.filter((x) => !/kwanza|loja/.test(x))) expect(webAppRelease(p)).toBeNull();
    expect((await svc.latestForApp('windows', true))?.version).toBe('3.5.999');
    expect((await svc.latestForApp('android', true))?.sha256).toBe('a'.repeat(64));
  });
});
