import { AgentToolsService, isPlainYes } from './agent-tools.service';

/** Portão das ações destrutivas: só executa com o mesmo alvo, pedido noutro turno e «sim» simples do utilizador. */
describe('confirmação das ações destrutivas', () => {
  const svc = new (AgentToolsService as unknown as new (...a: unknown[]) => AgentToolsService)(null, null, null, null, null, null);
  const gate = (actor: { id: string; lastUserText?: string; seq: number }, target: string, confirmed: boolean) =>
    (svc as unknown as { confirmGate(a: unknown, t: string, x: string, c: boolean, s: string): unknown }).confirmGate(actor, 'eliminar_produto', target, confirmed, 'resumo');

  it('1.ª chamada pede confirmação (mesmo que a IA diga confirmado=true)', () => {
    expect(gate({ id: 'u1', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', true)).not.toBeNull();
  });
  it('depois do «sim» noutro turno executa', () => {
    gate({ id: 'u2', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u2', lastUserText: 'Sim, pode', seq: 2 }, 'p1', true)).toBeNull();
  });
  it('«sim» no próprio pedido (mesmo turno) não executa', () => {
    gate({ id: 'u7', lastUserText: 'sim', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u7', lastUserText: 'sim', seq: 1 }, 'p1', true)).not.toBeNull();
  });
  it('sem «sim» na última mensagem não executa', () => {
    gate({ id: 'u3', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u3', lastUserText: 'elimina mesmo', seq: 2 }, 'p1', true)).not.toBeNull();
  });
  it('outro alvo exige nova confirmação', () => {
    gate({ id: 'u4', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u4', lastUserText: 'sim', seq: 2 }, 'p2', true)).not.toBeNull();
  });
  it('«não» não confirma', () => {
    gate({ id: 'u5', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u5', lastUserText: 'não', seq: 2 }, 'p1', true)).not.toBeNull();
  });
  it('um «sim» duas mensagens depois não conta', () => {
    gate({ id: 'u8', lastUserText: 'elimina o arroz', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u8', lastUserText: 'sim', seq: 3 }, 'p1', true)).not.toBeNull();
  });
  it('a confirmação só vale uma vez', () => {
    gate({ id: 'u6', lastUserText: 'elimina', seq: 1 }, 'p1', false);
    expect(gate({ id: 'u6', lastUserText: 'sim', seq: 2 }, 'p1', true)).toBeNull();
    expect(gate({ id: 'u6', lastUserText: 'sim', seq: 3 }, 'p1', true)).not.toBeNull();
  });
  it('só aceita respostas curtas e afirmativas', () => {
    expect(isPlainYes('Sim.')).toBe(true);
    expect(isPlainYes('ok, pode')).toBe(true);
    expect(isPlainYes('claro')).toBe(false);
    expect(isPlainYes('pode avançar')).toBe(true);
    expect(isPlainYes('sim, elimina também o açúcar e o óleo')).toBe(false);
    expect(isPlainYes('simplesmente não')).toBe(false);
  });
});
