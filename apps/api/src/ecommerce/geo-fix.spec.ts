import { keepNewFix } from './geo-fix';

describe('keepNewFix (o ponto do cliente nunca piora)', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  const ago = (ms: number) => new Date(now - ms);
  it('aceita a primeira posição e as mais precisas', () => {
    expect(keepNewFix(800, null, null, now)).toBe(true);
    expect(keepNewFix(12, 40, ago(5_000), now)).toBe(true);
  });
  it('recusa uma posição pior logo a seguir a uma boa', () => {
    expect(keepNewFix(1500, 15, ago(20_000), now)).toBe(false);
    expect(keepNewFix(60, 15, ago(30_000), now)).toBe(false);
  });
  it('aceita uma posição um pouco pior se a guardada já é antiga (o cliente moveu-se)', () => {
    expect(keepNewFix(40, 15, ago(3 * 60_000), now)).toBe(true);
    expect(keepNewFix(900, 15, ago(3 * 60_000), now)).toBe(false);
  });
  it('posição de antena (> 2 km) só substitui depois de 10 min sem melhor', () => {
    expect(keepNewFix(3000, 25, ago(5 * 60_000), now)).toBe(false);
    expect(keepNewFix(3000, 25, ago(11 * 60_000), now)).toBe(true);
  });
  it('cliente a andar: leitura boa longe do ponto guardado substitui logo', () => {
    const here = { lat: -8.8383, lng: 13.2344 };
    const km = { lat: -8.8293, lng: 13.2344 }; // ~1 km a norte
    const near = { lat: -8.83835, lng: 13.2344 }; // ~5 m
    expect(keepNewFix(15, 10, ago(20_000), now, km, here)).toBe(true);
    expect(keepNewFix(15, 10, ago(20_000), now, near, here)).toBe(false);
    expect(keepNewFix(900, 10, ago(20_000), now, km, here)).toBe(false);
  });
});
