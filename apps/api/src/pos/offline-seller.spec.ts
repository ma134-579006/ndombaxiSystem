import type { JwtPayload } from '@nexus/types';
import { InvoiceService } from './invoice.service';

const G = '00000000-0000-4000-8000-00000000000a', M = '00000000-0000-4000-8000-00000000000b', D = '00000000-0000-4000-8000-00000000000c';
const gerente = { sub: G, name: 'Gerente', email: 'g@x.ao', role: 'COMPANY_ADMIN' } as unknown as JwtPayload;
const colega = { sub: G, name: 'Rui', email: 'r@x.ao', role: 'CASHIER', storeId: 'loja-1' } as unknown as JwtPayload;
const servico = (rows: unknown[]) => {
  const pedidos: unknown[] = [];
  const prisma = { runInTenant: async (_s: string, fn: (tx: unknown) => unknown) => fn({ $queryRaw: async (q: { values: unknown[] }) => { pedidos.push(q.values); return rows; } }) };
  return { s: Object.assign(Object.create(InvoiceService.prototype), { prisma }) as InvoiceService, pedidos };
};

describe('quem vendeu, numa venda sem internet que sobe mais tarde', () => {
  it('é a pessoa da caixa, com a loja dela, e o dinheiro entra no turno certo', async () => {
    const { s } = servico([{ id: M, name: 'Mariza Noé', email: 'm@x.ao', role: 'CASHIER', store_id: 'loja-2' }, { id: D, name: 'Dina', email: 'd@x.ao', role: 'CASHIER', store_id: 'loja-2' }]);
    expect(await s.offlineSeller('t', gerente, { operatorId: M, shiftOperatorId: D, deviceKey: ' caixa-1 ' })).toEqual({ cashierId: M, cashierName: 'Mariza Noé', storeId: 'loja-2', shiftUserIds: [M, D, G], syncedBy: { id: G, name: 'Gerente' }, said: null, deviceKey: 'caixa-1' });
  });
  it('sem indicação (caixa antiga) fica como sempre foi e não pergunta nada à base', async () => {
    const { s, pedidos } = servico([]);
    expect(await s.offlineSeller('t', gerente, {})).toEqual({ cashierId: G, cashierName: 'Gerente', storeId: null, shiftUserIds: [G], syncedBy: null, said: null, deviceKey: null });
    expect(pedidos).toHaveLength(0);
  });
  it('um identificador inventado, ou de outra empresa, não passa', async () => {
    const { s, pedidos } = servico([]);
    expect((await s.offlineSeller('t', gerente, { operatorId: "x' OR 1=1" })).cashierId).toBe(G); expect(pedidos).toHaveLength(0);
    expect(await s.offlineSeller('t', gerente, { operatorId: M })).toMatchObject({ cashierId: G, syncedBy: null, said: M });
  });
  it('não aceita o nome de quem é de outra loja nem de quem não pode usar a caixa, e guarda-o para a auditoria', async () => {
    const deOutraLoja = servico([{ id: M, name: 'Mariza Noé', email: 'm@x.ao', role: 'CASHIER', store_id: 'loja-2' }]).s;
    // Nem o dinheiro: indicar também o turno dela não o leva para a gaveta dela.
    expect(await deOutraLoja.offlineSeller('t', colega, { operatorId: M, shiftOperatorId: M })).toMatchObject({ cashierId: G, cashierName: 'Rui', storeId: 'loja-1', shiftUserIds: [G], syncedBy: null, said: 'Mariza Noé' });
    expect(await deOutraLoja.offlineSeller('t', colega, { shiftOperatorId: M })).toMatchObject({ cashierId: G, shiftUserIds: [G], said: null });
    const semCaixa = servico([{ id: M, name: 'Atendente', email: 'a@x.ao', role: 'ATTENDANT', store_id: 'loja-1' }]).s;
    expect(await semCaixa.offlineSeller('t', colega, { operatorId: M })).toMatchObject({ cashierId: G, syncedBy: null, said: 'Atendente' });
  });
  it('o dono, que vende em qualquer loja, e o colega da mesma loja passam', async () => {
    const dono = servico([{ id: M, name: 'Dono', email: 'd@x.ao', role: 'COMPANY_ADMIN', store_id: null }]).s;
    expect(await dono.offlineSeller('t', colega, { operatorId: M })).toMatchObject({ cashierId: M, storeId: 'loja-1', syncedBy: { id: G, name: 'Rui' }, said: null });
    const mesma = servico([{ id: M, name: 'Mariza', email: 'm@x.ao', role: 'CASHIER', store_id: 'loja-1' }]).s;
    expect(await mesma.offlineSeller('t', colega, { operatorId: M })).toMatchObject({ cashierId: M, syncedBy: { id: G, name: 'Rui' } });
  });
});
