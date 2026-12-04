import { signR2 } from './media-r2';

describe('assinatura R2 (SigV4)', () => {
  const base = { method: 'PUT', host: 'conta.r2.cloudflarestorage.com', path: '/b/kwanza/a.png', body: Buffer.from('x'), accessKeyId: 'AK', secret: 'segredo', mime: 'image/png', now: new Date('2026-12-04T10:00:00Z') };
  it('assina com o âmbito auto/s3 e nunca envia o segredo', () => {
    const h = signR2(base);
    expect(h['x-amz-date']).toBe('20261204T100000Z');
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/20261204\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(JSON.stringify(h)).not.toContain('segredo');
    expect(h.host).toBeUndefined();
  });
  it('muda com o conteúdo, o caminho e o segredo', () => {
    const a = signR2(base).authorization;
    for (const o of [{ body: Buffer.from('y') }, { path: '/b/z' }, { secret: 'outro' }]) expect(signR2({ ...base, ...o }).authorization).not.toBe(a);
  });
});
