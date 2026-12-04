import { originOf, withMediaUrls } from './kwanza-media';

const IMG = 'data:image/png;base64,iVBORw0KGgo=';
describe('imagens do marketplace por endereço', () => {
  it('produto da empresa: principal e galeria', () => {
    const [r] = withMediaUrls([{ companyCode: 'loja', productCode: 'A 1', imageUrl: IMG, gallery: [IMG, 'https://x.pt/a.jpg'] }], 'https://api');
    expect(r.imageUrl).toMatch(/^https:\/\/api\/kwanza\/media\/l\/loja\/A%201\/0\?v=[0-9a-f]{10}$/);
    expect((r.gallery as string[])[0]).toContain('/l/loja/A%201/1?v=');
    expect((r.gallery as string[])[1]).toBe('https://x.pt/a.jpg');
  });
  it('publicação do associado usa as imagens dela', () => {
    const [r] = withMediaUrls([{ postId: 'pid', companyCode: 'loja', productCode: 'A', imageUrl: IMG, gallery: [IMG], postImages: [IMG, IMG] }], 'https://api');
    expect(r.imageUrl).toContain('/media/p/pid/0');
    expect((r.gallery as string[])[0]).toContain('/media/p/pid/1');
    expect((r.postImages as string[])[1]).toContain('/media/p/pid/1');
  });
  it('usa o R2 quando a imagem já lá está; senão a API', () => {
    const r2 = (x: string) => (x === IMG ? 'https://img.lps/kwanza/a.png' : null);
    const other = 'data:image/png;base64,AAAA';
    const [r] = withMediaUrls([{ companyCode: 'l', productCode: 'A', imageUrl: IMG, gallery: [other] }], 'https://api', r2);
    expect(r.imageUrl).toBe('https://img.lps/kwanza/a.png');
    expect((r.gallery as string[])[0]).toContain('https://api/kwanza/media/');
  });
  it('só aceita um anfitrião válido', () => {
    expect(originOf('api.lps.com')).toBe('https://api.lps.com');
    expect(originOf('127.0.0.1:3901')).toBe('http://127.0.0.1:3901');
    expect(originOf('x"><script>')).toBe('');
  });
});
