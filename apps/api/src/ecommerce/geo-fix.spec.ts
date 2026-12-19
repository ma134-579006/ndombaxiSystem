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
  it('ponto confirmado no mapa (MANUAL): substitui sempre e só um GPS bom ou deslocação real o troca', () => {
    const here = { lat: -8.8383, lng: 13.2344 };
    const km = { lat: -8.8293, lng: 13.2344 };
    const near = { lat: -8.8384, lng: 13.2344 }; // ~11 m
    // O cliente confirmou no mapa: entra mesmo por cima de um GPS de ±5 m.
    expect(keepNewFix(10, 5, ago(10_000), now, here, near, 'MANUAL', 'GPS')).toBe(true);
    // Wi-Fi/antenas (±118 m) nunca troca o ponto confirmado, mesmo passados 11 min.
    expect(keepNewFix(118, 10, ago(11 * 60_000), now, near, here, 'NETWORK', 'MANUAL')).toBe(false);
    // GPS bom (≤ 30 m) troca.
    expect(keepNewFix(25, 10, ago(10_000), now, near, here, 'GPS', 'MANUAL')).toBe(true);
    // Deslocação real com leitura boa (≤ 50 m, 1 km) troca; ±45 m ali ao lado não.
    expect(keepNewFix(45, 10, ago(10_000), now, km, here, 'GPS', 'MANUAL')).toBe(true);
    expect(keepNewFix(45, 10, ago(10_000), now, near, here, 'GPS', 'MANUAL')).toBe(false);
  });
  it('ponto do mapa longe da posição medida → recusado (3 km ou 3× a margem de erro)', () => {
    const here = { lat: -8.8383, lng: 13.2344 };
    const far5 = { lat: -8.7933, lng: 13.2344 }; // ~5 km
    expect(keepNewFix(99, 120, ago(10_000), now, far5, here, 'MANUAL', 'NETWORK')).toBe(false);
    // Medição por antenas de ±2 km: pode ir até 5 km (teto), não mais.
    expect(keepNewFix(99, 2000, ago(10_000), now, { lat: -8.8023, lng: 13.2344 }, here, 'MANUAL', 'NETWORK')).toBe(true); // ~4 km
    expect(keepNewFix(99, 9000, ago(10_000), now, { lat: -8.7753, lng: 13.2344 }, here, 'MANUAL', 'NETWORK')).toBe(false); // ~7 km
    // Sem posição medida de referência: não entra como ponto confirmado.
    expect(keepNewFix(99, null, null, now, far5, null, 'MANUAL', null)).toBe(false);
  });
});
