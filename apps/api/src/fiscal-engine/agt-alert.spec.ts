import { agtProblemNotice, alertMoment } from './agt-alert';

const now = new Date('2026-12-31T12:00:00Z');
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe('aviso de faturas que não chegaram à AGT', () => {
  it('sem problemas não avisa', () => {
    expect(agtProblemNotice([], now)).toBeNull();
    expect(agtProblemNotice([{ number: 'FR 1/1', state: 'AGT_ACEITE', createdAt: ago(100) }, { number: 'FR 1/2', state: 'CRIADO_NO_VENDUS', createdAt: ago(100) }], now)).toBeNull();
  });
  it('dá tempo ao envio normal: pendente 24 h, erro de ligação 1 h', () => {
    expect(agtProblemNotice([{ number: 'FR 1/1', state: 'COMUNICACAO_AGT_PENDENTE', createdAt: ago(23) }, { number: 'FR 1/2', state: 'ERRO_DE_COMUNICACAO', createdAt: ago(0.5) }], now)).toBeNull();
    expect(agtProblemNotice([{ number: 'FR 1/1', state: 'COMUNICACAO_AGT_PENDENTE', createdAt: ago(25) }], now)?.title).toBe('1 fatura ainda não chegou à AGT');
  });
  it('a que precisa de correção avisa logo e aparece no texto', () => {
    const n = agtProblemNotice([{ number: 'FR 1/9', state: 'CORRECCAO_NECESSARIA', createdAt: ago(0) }], now);
    expect(n?.body).toContain('FR 1/9');
    expect(n?.body).toContain('1 precisa de correção');
  });
  it('muitas faturas: mostra 5 e conta as restantes; sem número não parte o texto', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ number: i === 7 ? null : `FR 1/${i}`, state: 'ERRO_DE_COMUNICACAO', createdAt: ago(5) }));
    const n = agtProblemNotice(many, now)!;
    expect(n.title).toBe('8 faturas ainda não chegaram à AGT');
    expect(n.body).toContain('e mais 2');
    expect(n.body).not.toContain('null');
  });
  it('só avisa entre as 8 h e as 20 h de Luanda; a semana começa à segunda', () => {
    expect(alertMoment(new Date('2026-12-31T06:59:00Z'))).toBeNull();
    expect(alertMoment(new Date('2026-12-31T19:00:00Z'))).toBeNull();
    expect(alertMoment(new Date('2026-12-31T07:00:00Z'))).toEqual({ day: '2026-12-31', week: '2026-12-28' });
    expect(alertMoment(new Date('2027-01-03T10:00:00Z'))?.week).toBe('2026-12-28');
  });
});
