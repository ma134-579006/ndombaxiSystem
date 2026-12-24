import { PublicAgentService } from '../ai/public-agent.service';
import type { ShopItem } from '../common/notify/notify-fanout.service';
import { onlyInName, score, words } from './kwanza-search';
import { KwanzaWaCatalog } from './kwanza-wa-catalog';

const p = (name: string, price = 1000): ShopItem & { description: string } => ({ name, price, oldPrice: null, company: 'Loja', inStock: true, url: 'https://loja/x', image: null, category: null, description: '' });
const outra = (nome: string, pergunta: string) => onlyInName(nome, words(pergunta));

describe('Procura do LPS Kwanza: o que a pessoa pediu, e não o que só tem a palavra no nome', () => {
  it.each(['Sabonete de chocolate', 'Nesse desodorante chocolate', 'Bonita Óleo corporal com Manteiga de chocolate', 'Ness óleo de Chocolate', 'Sukula Amciador chocolate 1.5L'])('«%s» não é chocolate', (n) => expect(outra(n, 'chocolates')).toBe(true));
  it.each(['CHOCOLATE', 'Milka chocolate de leite 100g', 'Barra de chocolate', 'Caixa de chocolates', '12 x chocolate', 'Bolo de chocolate', 'Gelado de chocolate', 'Leite com chocolate', 'Biscoitos com chocolate'])('«%s» serve a quem pede chocolate', (n) => expect(outra(n, 'chocolates')).toBe(false));
  it('capa de telemóvel não é um telemóvel, mas é uma capa', () => { expect(outra('Capa de telemóvel', 'telemóvel')).toBe(true); expect(outra('Capa de telemóvel', 'capa telemóvel')).toBe(false); expect(outra('Telemóvel Samsung', 'telemóvel')).toBe(false); });
  it('quem procura sabonete encontra sabonete; marca no fim do nome não conta como complemento', () => { expect(outra('Sabonete de chocolate', 'sabonete')).toBe(false); expect(outra('Sapatilha Nike', 'nike')).toBe(false); expect(outra('Sapato de mulher', 'sapatos mulher')).toBe(false); });
  it('para quem é não é um complemento: perfume de mulher, creme de cabelo e champô de bebé aparecem', () => { expect(outra('Perfume mulher', 'presente mulher')).toBe(false); expect(outra('Creme de cabelo', 'cabelo')).toBe(false); expect(outra('Champô bebé', 'bebé')).toBe(false); });
  it('palavra que não está no nome (categoria, descrição) não é «só no nome»', () => expect(outra('Oreo', 'chocolate')).toBe(false));
  it('ser a coisa vale mais do que ter a palavra', () => expect(score({ ...p('CHOCOLATE'), companyName: '' }, words('chocolates'))).toBeGreaterThan(score({ ...p('Sabonete de chocolate'), companyName: '' }, words('chocolates'))));

  const agente = (l: ShopItem[]) => new PublicAgentService({} as never, { shopCatalog: () => ({ products: async (q: string) => l.map((x) => ({ ...x, other: onlyInName(x.name, words(q)) })) }) } as never, {} as never) as unknown as { catalog(n: string, a: object): Promise<{ result: string; cards?: { title: string }[] }> };
  const loja = [p('CHOCOLATE', 600), p('Sabonete de chocolate', 1800), p('Milka chocolate', 2500)];
  it('o agente mostra só o chocolate, e a IA nem ouve falar do sabonete', async () => {
    const r = await agente(loja).catalog('procurar_produtos', { texto: 'chocolates', preco_maximo: 2000 });
    expect(r.cards?.map((c) => c.title)).toEqual(['CHOCOLATE']); expect(r.result).toContain('CHOCOLATE'); expect(r.result).not.toMatch(/Sabonete/);
  });
  it('se nenhum chocolate cabe no preço, diz o mais barato em vez de oferecer sabonete', async () => {
    const r = await agente(loja).catalog('procurar_produtos', { texto: 'chocolates', preco_maximo: 500 });
    expect(r.cards).toBeUndefined(); expect(r.result).toContain('nenhum até'); expect(r.result).toContain('O mais barato custa 600'); expect(r.result).not.toContain('Sabonete');
  });
  it('se a loja só tem o que leva a palavra no nome, mostra-o', async () => { const r = await agente([p('Sabonete de chocolate', 1800)]).catalog('procurar_produtos', { texto: 'chocolate' }); expect(r.cards).toHaveLength(1); });

  it('o mesmo produto publicado por vários: o preço mais baixo, com a foto de quem a tiver', async () => {
    const post = (preco: number, imageUrl: string | null, sold = 0) => ({ companyCode: 'l', companyName: 'Loja', productCode: 'A', name: 'CHOCOLATE', grossPrice: preco, inStock: true, imageUrl, sold });
    const cat = Object.assign(Object.create(KwanzaWaCatalog.prototype), { cache: { at: Date.now(), rows: [post(700, 'https://x/foto.jpg'), post(600, null)] } }) as KwanzaWaCatalog;
    expect(await cat.products('chocolate', 5)).toEqual([expect.objectContaining({ price: 600, image: 'https://x/foto.jpg' })]);
  });
});
