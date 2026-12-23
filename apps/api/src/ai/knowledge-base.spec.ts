import { ARTICLES, searchKnowledge, type Audience } from './knowledge-base';

/** Perguntas como as pessoas as escrevem (com erros e sem acentos) e o artigo que tem de responder. */
const CASOS: [Audience, string, string][] = [
  ['kwanza', 'como meto a app no meu iphone?', 'instalar-iphone'], ['kwanza', 'nao aparece o icone no iphone 12 pro', 'instalar-iphone'], ['site', 'quanto custa por mes?', 'planos'], ['site', 'quero criar conta para a minha empresa', 'criar-conta-empresa'],
  ['site', 'as faturas sao certificadas pela agt', 'agt'], ['site', 'funciona sem internet?', 'offline'], ['kwanza', 'como faço para levantar o meu dinheiro', 'kw-saque'], ['kwanza', 'quando recebo a minha comissao no banco', 'kw-saque'],
  ['kwanza', 'esqueci a minha senha', 'kw-senha'], ['kwanza', 'quero apagar a minha conta', 'kw-eliminar'], ['kwanza', 'como posso ganhar dinheiro a divulgar produtos', 'kw-ganhar'], ['kwanza', 'onde esta a minha encomenda', 'kw-comprar'],
  ['painel', 'como processo os salarios com irt', 'salarios'], ['painel', 'enganei-me numa venda, como anulo?', 'caixa-anular'], ['painel', 'recebi mercadoria, onde ponho a quantidade e o custo', 'stock-entrada'], ['painel', 'criar um operador novo com pin', 'utilizadores'],
  ['loja', 'onde esta a minha encomenda', 'loja-estado'], ['loja', 'posso pagar com multicaixa express?', 'loja-pagar'], ['super', 'a quota da ia acabou, que faço?', 'super-ia'], ['super', 'aprovar o pagamento de uma empresa', 'super-aprovar'], ['site', 'dá para instalar no windows 7?', 'instalar-pc'],
];
describe('base de conhecimento', () => {
  it.each(CASOS)('%s: «%s» → %s', (publico, pergunta, id) => { expect(searchKnowledge(pergunta, publico, { limit: 2, role: 'COMPANY_ADMIN' }).map((a) => a.id)).toContain(id); });
  it('cada público só recebe o que lhe diz respeito', () => {
    expect(searchKnowledge('salário irt folha', 'kwanza')).toEqual([]); expect(searchKnowledge('chave gemini groq quota provedor', 'site').map((a) => a.id)).not.toContain('super-ia');
    expect(searchKnowledge('contabilidade lucros plano de contas', 'painel', { role: 'CASHIER' }).map((a) => a.id)).not.toContain('painel:accounting');
  });
  it('conversa sem dúvida não devolve artigos; identificadores não se repetem', () => { expect(searchKnowledge('olá, bom dia!', 'site')).toEqual([]); expect(new Set(ARTICLES.map((a) => a.id)).size).toBe(ARTICLES.length); });
});
