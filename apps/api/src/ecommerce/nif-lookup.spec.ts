import { cleanNif, NIF_RE, parseAgt, parseIdDocument } from './nif-lookup';

describe('consulta de NIF (AGT)', () => {
  it('limpa e valida o NIF', () => {
    expect(cleanNif(' 541 000-3691 ')).toBe('5410003691');
    expect(NIF_RE.test('5410003691')).toBe(true);
    expect(NIF_RE.test('001234567LA041')).toBe(true);
    expect(NIF_RE.test('12a')).toBe(false);
    expect(NIF_RE.test('../x')).toBe(false);
  });
  it('lê o nome oficial e o email válido', () => {
    const r = parseAgt('5410003691', { success: true, data: { gsmc: '  EMPRESA   TESTE, S.A ', email: 'Geral@Teste.AO', hdzt: 'Active' } });
    expect(r).toEqual({ found: true, info: { nif: '5410003691', name: 'EMPRESA TESTE, S.A', email: 'geral@teste.ao', active: true } });
  });
  it('ignora email inválido', () => {
    const r = parseAgt('5401150865', { success: true, data: { gsmc: 'X LDA', email: '85493', hdzt: 'inactive' } });
    expect(r.found && r.info.email).toBe(null);
    expect(r.found && r.info.active).toBe(false);
  });
  it('NIF inexistente e resposta estranha', () => {
    expect(parseAgt('000000000', { success: false, data: null, error: { code: 10001 } })).toEqual({ found: false, reason: 'NOT_FOUND' });
    expect(parseAgt('1', null)).toEqual({ found: false, reason: 'UNAVAILABLE' });
  });
});

describe('documento de identidade', () => {
  const pad = Buffer.alloc(200, 1);
  const url = (mime: string, head: Buffer) => `data:${mime};base64,${Buffer.concat([head, pad]).toString('base64')}`;
  it('aceita PDF e fotografia verdadeiros', () => {
    expect(() => parseIdDocument(url('application/pdf', Buffer.from('%PDF-1.7')))).not.toThrow();
    expect(() => parseIdDocument(url('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])))).not.toThrow();
  });
  it('recusa em falta, tipo errado ou ficheiro disfarçado', () => {
    expect(() => parseIdDocument('')).toThrow();
    expect(() => parseIdDocument(url('image/svg+xml', Buffer.from('<svg')))).toThrow();
    expect(() => parseIdDocument(url('application/pdf', Buffer.from([0xff, 0xd8, 0xff])))).toThrow();
  });
});
