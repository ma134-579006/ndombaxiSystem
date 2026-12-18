import { HUMAN_TAG, parseHuman } from './shop-ai.service';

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
