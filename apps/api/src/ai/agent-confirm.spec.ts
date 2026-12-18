import { AgentToolsService } from './agent-tools.service';

/** Portão das ações destrutivas: só executa com o mesmo alvo, pedido recente e «sim» do utilizador. */
describe('confirmação das ações destrutivas', () => {
  const svc = new (AgentToolsService as unknown as new (...a: unknown[]) => AgentToolsService)(null, null, null, null, null, null);
  const gate = (actor: { id: string; lastUserText?: string }, target: string, confirmed: boolean) =>
    (svc as unknown as { confirmGate(a: unknown, t: string, x: string, c: boolean, s: string): unknown }).confirmGate(actor, 'eliminar_produto', target, confirmed, 'resumo');

  it('1.ª chamada pede confirmação (mesmo que a IA diga confirmado=true)', () => {
    expect(gate({ id: 'u1', lastUserText: 'elimina o arroz' }, 'p1', true)).not.toBeNull();
  });
  it('depois do «sim» do utilizador executa', () => {
    gate({ id: 'u2', lastUserText: 'elimina o arroz' }, 'p1', false);
    expect(gate({ id: 'u2', lastUserText: 'Sim, pode' }, 'p1', true)).toBeNull();
  });
  it('sem «sim» na última mensagem não executa', () => {
    gate({ id: 'u3', lastUserText: 'elimina o arroz' }, 'p1', false);
    expect(gate({ id: 'u3', lastUserText: 'elimina mesmo' }, 'p1', true)).not.toBeNull();
  });
  it('outro alvo exige nova confirmação', () => {
    gate({ id: 'u4', lastUserText: 'elimina o arroz' }, 'p1', false);
    expect(gate({ id: 'u4', lastUserText: 'sim' }, 'p2', true)).not.toBeNull();
  });
  it('«não» não confirma', () => {
    gate({ id: 'u5', lastUserText: 'elimina o arroz' }, 'p1', false);
    expect(gate({ id: 'u5', lastUserText: 'não' }, 'p1', true)).not.toBeNull();
  });
  it('a confirmação só vale uma vez', () => {
    gate({ id: 'u6', lastUserText: 'elimina' }, 'p1', false);
    expect(gate({ id: 'u6', lastUserText: 'sim' }, 'p1', true)).toBeNull();
    expect(gate({ id: 'u6', lastUserText: 'sim' }, 'p1', true)).not.toBeNull();
  });
});
