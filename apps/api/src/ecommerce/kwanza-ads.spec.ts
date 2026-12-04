import { cleanAdLink, parseAdImage } from './kwanza-ads';

describe('publicidade do LPS Kwanza', () => {
  it('aceita https e rotas do Kwanza; recusa o resto', () => {
    expect(cleanAdLink('https://lpsvendas.com.de/x')).toBe('https://lpsvendas.com.de/x');
    expect(cleanAdLink(' #/registar ')).toBe('#/registar');
    expect(cleanAdLink('')).toBe('');
    for (const bad of ['javascript:alert(1)', 'http://x.pt', 'data:text/html,x', '//x.pt']) expect(() => cleanAdLink(bad)).toThrow();
  });
  it('só aceita imagens verdadeiras (sem SVG)', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64');
    expect(parseAdImage(`data:image/png;base64,${png}`).mime).toBe('image/png');
    expect(() => parseAdImage(`data:image/jpeg;base64,${png}`)).toThrow();
    expect(() => parseAdImage('data:image/svg+xml;base64,PHN2Zz4=')).toThrow();
  });
});
