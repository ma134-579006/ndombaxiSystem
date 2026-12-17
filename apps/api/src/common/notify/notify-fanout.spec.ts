import { waLogoUrl, waNumber } from './notify-fanout.service';
import { SUPERVISOR_KINDS } from '../../ecommerce/admin-notifications';

describe('WhatsApp — logótipo da empresa nos avisos', () => {
  const lps = 'https://admin.lpsvendas.com.de/logo.png';

  it('usa o logótipo https PNG/JPEG da empresa', () => {
    expect(waLogoUrl('https://ficheiros.lpsvendas.com.de/x/logo.png', 'loja', true)).toBe('https://ficheiros.lpsvendas.com.de/x/logo.png');
    expect(waLogoUrl('https://cdn.exemplo.ao/l.JPG?v=2', 'loja', true)).toBe('https://cdn.exemplo.ao/l.JPG?v=2');
  });

  it('serve pela API o logótipo guardado no painel (data URL PNG/JPEG)', () => {
    expect(waLogoUrl('data:image/png;base64,AAAA', 'loja-da-mulher', true)).toMatch(/\/kwanza\/media\/c\/loja-da-mulher$/);
  });

  it('sem logótipo, formato não aceite pela Meta ou empresa inativa → logótipo do LPS Vendas', () => {
    expect(waLogoUrl(null, 'loja', true)).toBe(lps);
    expect(waLogoUrl('https://x.ao/logo.svg', 'loja', true)).toBe(lps);
    expect(waLogoUrl('data:image/webp;base64,AAAA', 'loja', true)).toBe(lps);
    expect(waLogoUrl('data:image/png;base64,AAAA', 'loja', false)).toBe(lps);
    expect(waLogoUrl('http://x.ao/logo.png', 'loja', true)).toBe(lps);
  });
});

describe('Avisos por nível de acesso', () => {
  it('supervisores recebem os avisos das lojas online (loja e LPS Kwanza), não os financeiros', () => {
    expect(SUPERVISOR_KINDS).toEqual(expect.arrayContaining(['ORDER', 'KWANZA_MESSAGE', 'KWANZA_REQUEST', 'KWANZA_REVIEW', 'KWANZA_COMPLAINT']));
    expect(SUPERVISOR_KINDS as readonly string[]).not.toContain('KWANZA_WITHDRAWAL');
    expect(SUPERVISOR_KINDS as readonly string[]).not.toContain('KWANZA_BANNED');
  });

  it('número angolano sem indicativo vai com 244', () => {
    expect(waNumber('931 699 015')).toBe('244931699015');
    expect(waNumber('+244 938 835 475')).toBe('244938835475');
  });
});
