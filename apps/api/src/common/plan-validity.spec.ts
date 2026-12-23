import { planValidity, subscriptionEnd, subscriptionInForce, type SubValidity } from './plan-validity';

const AGORA = new Date('2026-12-23T12:00:00Z').getTime();
const dia = (n: number) => new Date(AGORA + n * 86_400_000);
const sub = (o: Partial<SubValidity>): SubValidity => ({ status: 'ACTIVE', expiresAt: null, startsAt: null, isTrial: false, ...o });

describe('validade do plano', () => {
  it('plano pago que já acabou: sem acesso, com a data em que acabou', () => {
    expect(planValidity([sub({ expiresAt: dia(-11) })], 14, AGORA)).toEqual({ expired: true, endsAt: dia(-11) });
  });
  it('conta a subscrição que dura mais, não a primeira', () => {
    expect(planValidity([sub({ expiresAt: dia(-30) }), sub({ expiresAt: dia(280) }), sub({ expiresAt: dia(3) })], 14, AGORA)).toEqual({ expired: false, endsAt: dia(280) });
  });
  it('teste grátis segue os dias de teste atuais e não a data gravada', () => {
    const t = sub({ isTrial: true, startsAt: dia(-20), expiresAt: dia(-6) });
    expect(subscriptionEnd(t, 14)).toEqual(dia(-6)); expect(subscriptionEnd(t, 30)).toEqual(dia(10));
    expect(planValidity([t], 14, AGORA).expired).toBe(true); expect(planValidity([t], 30, AGORA).expired).toBe(false);
  });
  it('sem subscrições, ou só com pedidos por aprovar, não bloqueia ninguém', () => {
    expect(planValidity([], 14, AGORA)).toEqual({ expired: false, endsAt: null });
    expect(planValidity([sub({ status: 'PENDING_PAYMENT' }), sub({ status: 'IN_REVIEW' })], 14, AGORA)).toEqual({ expired: false, endsAt: null });
  });
  it('um pedido por aprovar não devolve o acesso a quem tem o plano acabado', () => {
    expect(planValidity([sub({ expiresAt: dia(-2) }), sub({ status: 'IN_REVIEW' })], 14, AGORA).expired).toBe(true);
  });
  it('subscrição fechada depois de ter estado ativa: continua sem acesso', () => {
    expect(planValidity([sub({ status: 'EXPIRED', expiresAt: dia(-40) })], 14, AGORA)).toEqual({ expired: true, endsAt: dia(-40) });
  });
  it('plano sem fim vale sempre, mesmo ao lado de um antigo já acabado', () => {
    expect(planValidity([sub({ expiresAt: dia(-90) }), sub({})], 14, AGORA)).toEqual({ expired: false, endsAt: null });
  });
  it('acaba no próprio instante do fim', () => {
    expect(subscriptionInForce(sub({ expiresAt: new Date(AGORA) }), 14, AGORA)).toBe(false);
    expect(subscriptionInForce(sub({ expiresAt: new Date(AGORA + 1) }), 14, AGORA)).toBe(true);
    expect(subscriptionInForce(sub({ status: 'REJECTED', expiresAt: dia(5) }), 14, AGORA)).toBe(false);
  });
});
