import { HUMAN_TAG, mentioned, parseHuman } from './shop-ai.service';

describe('parseHuman', () => {
  it('tira a etiqueta e marca que precisa de uma pessoa', () => {
    expect(parseHuman(`Não percebi bem, já avisei a equipa. Quer falar com alguém? ${HUMAN_TAG}`))
      .toEqual({ text: 'Não percebi bem, já avisei a equipa. Quer falar com alguém?', needHuman: true });
  });
  it('limpa o Markdown e não marca quando respondeu', () => {
    expect(parseHuman('**Claro!** A sua encomenda já foi paga.')).toEqual({ text: 'Claro! A sua encomenda já foi paga.', needHuman: false });
  });
  it('resposta vazia → null (fica para a equipa)', () => {
    expect(parseHuman(` ${HUMAN_TAG} `)).toBeNull();
  });
});

describe('mentioned: os produtos de que a resposta fala', () => {
  const found = new Map([['A1', 'Arroz Tio Lucas 5 kg'], ['A2', 'Arroz Caçarola 1 kg'], ['S1', 'Sabão azul'], ['L1', 'Leite Nido 400 g']]);
  it('só os que ele diz, pela ordem em que os diz', () => {
    expect(mentioned('Temos o sabão azul a 350 Kz e também o Arroz Tio Lucas de 5 kg.', found)).toEqual(['S1', 'A1']);
  });
  it('acentos e maiúsculas não contam; quem não foi dito não aparece', () => {
    expect(mentioned('O ARROZ CACAROLA de 1 kg está disponível.', found)).toEqual(['A2']);
    expect(mentioned('A loja abre às 8h.', found)).toEqual([]);
  });
  it('no máximo quatro', () => {
    const many = new Map(Array.from({ length: 9 }, (_, i) => [`P${i}`, `Camisola modelo ${i}x`] as [string, string]));
    expect(mentioned([...many.values()].join(', '), many)).toHaveLength(4);
  });
});
