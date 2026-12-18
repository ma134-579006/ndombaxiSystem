import { consentOf, itemCaption, itemLine, kz, parseIntent, ruleIntent, waPhotoOk } from './wa-shop-assistant';
import { score, words } from '../ecommerce/kwanza-search';

describe('assistente de compras no WhatsApp', () => {
  it('consentimento: sim, não e parar', () => {
    expect(consentOf('Sim!')).toBe('yes');
    expect(consentOf('sim quero')).toBe('yes');
    expect(consentOf('ok')).toBeNull();
    expect(consentOf('quero')).toBeNull();
    expect(consentOf('Não, obrigado')).toBe('no');
    expect(consentOf('PARAR')).toBe('stop');
    expect(consentOf('sair')).toBe('stop');
    expect(consentOf('sim, tem sapatos de mulher em tamanho 38 para hoje?')).toBeNull();
    expect(consentOf('tem comandos?')).toBeNull();
    expect(consentOf('novidades?')).toBeNull();
    expect(consentOf('nada')).toBeNull();
    expect(consentOf('quero um telemóvel')).toBeNull();
    expect(consentOf('cancelar a minha encomenda')).toBeNull();
    expect(consentOf('cancelar novidades')).toBe('stop');
  });

  it('intenção por palavras (sem IA)', () => {
    expect(ruleIntent('Quais são as novidades?').intent).toBe('novidades');
    expect(ruleIntent('tem promoções?').intent).toBe('promocoes');
    expect(ruleIntent('quero falar com uma pessoa').intent).toBe('humano');
    expect(ruleIntent('onde está a minha encomenda').intent).toBe('encomenda');
    expect(ruleIntent('as minhas compras').intent).toBe('encomenda');
    expect(ruleIntent('onde está o comando ps3').intent).not.toBe('encomenda');
    expect(ruleIntent('onde está o meu pedido').intent).toBe('encomenda');
    expect(ruleIntent('que lojas vendem roupa').intent).toBe('empresas');
    expect(ruleIntent('Olá').intent).toBe('conversa');
    expect(ruleIntent('comando ps3')).toEqual({ intent: 'produtos', query: 'comando ps3' });
    expect(ruleIntent('como faço para devolver uma coisa que comprei e veio com defeito na caixa').intent).toBe('conversa');
    expect(ruleIntent('sapatos baratos').intent).toBe('produtos');
  });

  it('lê o JSON do classificador e cai nas regras quando é inválido', () => {
    expect(parseIntent('{"intent":"produtos","query":"sapatos"}', 'x')).toEqual({ intent: 'produtos', query: 'sapatos' });
    expect(parseIntent('Claro: {"intent": "Promocoes", "query": ""}', 'x').intent).toBe('promocoes');
    expect(parseIntent('{"intent":"hackear"}', 'tem novidades?').intent).toBe('novidades');
    expect(parseIntent('sem json', 'tem descontos').intent).toBe('promocoes');
  });

  it('preço em Kz como na loja e linhas do produto', () => {
    expect(kz(10000.25)).toBe('10.000,25 Kz');
    const p = { name: 'Comando PS3', price: 10000.25, oldPrice: 12000, company: 'Loja Da Mulher', inStock: true, url: 'https://loja.lpsvendas.com.de/kwanza#/p/A/B', image: null, category: null };
    expect(itemLine(p)).toBe('• Comando PS3 — 10.000,25 Kz (antes 12.000,00 Kz) — Loja Da Mulher\n  https://loja.lpsvendas.com.de/kwanza#/p/A/B');
    expect(itemCaption(p)).toContain('10.000,25 Kz');
  });

  it('só fotos JPG/PNG vão como cartão', () => {
    expect(waPhotoOk('https://ficheiros.lpsvendas.com.de/ficheiros/x.jpg')).toBe(true);
    expect(waPhotoOk('https://ficheiros.lpsvendas.com.de/ficheiros/x.PNG?v=1')).toBe(true);
    expect(waPhotoOk('https://ficheiros.lpsvendas.com.de/ficheiros/x.webp')).toBe(false);
    expect(waPhotoOk('http://x/y.jpg')).toBe(false);
    expect(waPhotoOk(null)).toBe(false);
  });

  it('pesquisa sem acentos, sem palavras vazias e com plural', () => {
    expect(words('Quero um telemóvel barato, por favor')).toEqual(['telemovel', 'barato']);
    const prod = { name: 'Sapato de senhora', category: 'Calçado', companyName: 'Loja X', description: '' };
    expect(score(prod, words('sapatos'))).toBeGreaterThan(0);
    expect(score(prod, words('comando'))).toBe(0);
  });
});
