import { parseVisual } from './kwanza-visual';

describe('parseVisual (pesquisa por imagem)', () => {
  it('lê o JSON da IA, mesmo dentro de ```json', () => {
    const r = parseVisual('```json\n{"produto":"Sapatilha desportiva","palavras":["sapatilha","ténis","desporto","branco"],"categoria":"calçado"}\n```', ['Calçado', 'Roupa']);
    expect(r).toEqual({ query: 'Sapatilha desportiva', keywords: ['sapatilha', 'ténis', 'desporto', 'branco'], category: 'Calçado' });
  });
  it('categoria que não existe no catálogo fica null; tira HTML e repetidos', () => {
    const r = parseVisual('{"produto":"<b>Arroz</b>","palavras":["arroz","arroz","saco"],"categoria":"Mercearia"}', ['Bebidas']);
    expect(r).toEqual({ query: 'Arroz', keywords: ['arroz', 'saco'], category: null });
  });
  it('resposta sem JSON ou vazia → null', () => {
    expect(parseVisual('não sei')).toBeNull();
    expect(parseVisual('{"produto":"","palavras":[]}')).toBeNull();
  });
});
