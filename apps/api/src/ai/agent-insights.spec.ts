import { periodo, varia } from './agent-insights.service';
import { searchKnowledge } from './knowledge-base';

describe('períodos do agente (dia de Luanda)', () => {
  const H = '2026-12-23'; // quarta-feira
  it.each([
    [{ periodo: 'hoje' }, ['2026-12-23', '2026-12-23', '2026-12-22', '2026-12-22']], [{ periodo: 'ontem' }, ['2026-12-22', '2026-12-22', '2026-12-21', '2026-12-21']],
    [{ periodo: 'semana_passada' }, ['2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13']], [{ periodo: 'este_mes' }, ['2026-12-01', '2026-12-23', '2026-11-01', '2026-11-23']],
    [{ periodo: 'mes_passado' }, ['2026-11-01', '2026-11-30', '2026-10-01', '2026-10-31']], [{ periodo: 'este_ano' }, ['2026-01-01', '2026-12-23', '2025-01-01', '2025-12-23']],
    [{}, ['2026-12-17', '2026-12-23', '2026-12-10', '2026-12-16']], [{ de: '2026-12-10', ate: '2026-12-01' }, ['2026-12-01', '2026-12-10', '2026-11-21', '2026-11-30']],
  ])('%j', (p, r) => { const x = periodo(p, H); expect([x.de, x.ate, x.antesDe, x.antesAte]).toEqual(r); });
  it('fim do mês e janeiro não saltam dias', () => { const a = periodo({ periodo: 'este_mes' }, '2026-03-31'); expect(a.antesAte).toBe('2026-02-28'); const b = periodo({ periodo: 'mes_passado' }, '2026-01-05'); expect([b.de, b.ate, b.antesDe]).toEqual(['2025-12-01', '2025-12-31', '2025-11-01']); });
  it('variação sem dividir por zero', () => { expect(varia(150, 100)).toBe('+50 %'); expect(varia(50, 100)).toBe('−50 %'); expect(varia(10, 0)).toMatch(/antes não havia/); });
});
describe('o manual ensina a segurança só a quem manda nela', () => {
  it('Super Admin encontra; o visitante do site não', () => { expect(searchKnowledge('como bloqueio um ataque?', 'super')[0]?.id).toBe('super-seguranca'); expect(searchKnowledge('examinar fraquezas do sistema', 'super')[0]?.id).toBe('super-exame'); expect(searchKnowledge('como bloqueio um ataque?', 'site').some((a) => a.id.startsWith('super'))).toBe(false); });
});
