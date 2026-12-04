import { compareId, nameScore, parseRead } from './id-check';

describe('comparação documento × NIF', () => {
  const official = { name: 'JOÃO MANUEL DOS SANTOS', nif: '001234567LA041' };
  it('nome igual (com acentos diferentes) e número igual → confere', () => {
    expect(compareId(official, { name: 'Joao Manuel dos Santos', number: '001234567 LA 041', kind: 'BI' }).status).toBe('MATCH');
  });
  it('nome igual sem número lido → confere', () => {
    expect(compareId(official, { name: 'JOAO MANUEL SANTOS', number: null, kind: null }).status).toBe('MATCH');
  });
  it('outra pessoa → recusa', () => {
    const r = compareId(official, { name: 'PEDRO ANTÓNIO LUÍS', number: '009999999LA011', kind: 'BI' });
    expect(r.status).toBe('MISMATCH');
  });
  it('leitura parcial ou ilegível → pede fotografia nítida', () => {
    expect(compareId(official, { name: 'JOÃO PEDRO', number: null, kind: null }).status).toBe('UNCLEAR');
    expect(compareId(official, null).status).toBe('UNCLEAR');
  });
  it('pontuação de nomes', () => {
    expect(nameScore('BANCO DE FOMENTO ANGOLA, S.A', 'Banco de Fomento Angola SA')).toBe(1);
    expect(nameScore('A B', '')).toBe(0);
  });
  it('lê o JSON da IA', () => {
    expect(parseRead('Aqui: {"tipo":"BI","nome":"X Y","numero":null}')).toEqual({ kind: 'BI', name: 'X Y', number: null });
    expect(parseRead('sem json')).toBe(null);
  });
});
