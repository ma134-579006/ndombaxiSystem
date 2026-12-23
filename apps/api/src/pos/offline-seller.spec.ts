import type { JwtPayload } from '@nexus/types';
import { InvoiceService } from './invoice.service';

const G = '00000000-0000-4000-8000-00000000000a', M = '00000000-0000-4000-8000-00000000000b', D = '00000000-0000-4000-8000-00000000000c';
const gerente = { sub: G, name: 'Gerente', email: 'g@x.ao' } as unknown as JwtPayload;
const servico = (rows: unknown[]) => {
  const pedidos: unknown[] = [];
  const prisma = { runInTenant: async (_s: string, fn: (tx: unknown) => unknown) => fn({ $queryRaw: async (q: { values: unknown[] }) => { pedidos.push(q.values); return rows; } }) };
  return { s: Object.assign(Object.create(InvoiceService.prototype), { prisma }) as InvoiceService, pedidos };
};

describe('quem vendeu, numa venda sem internet que sobe mais tarde', () => {
  it('é a pessoa da caixa, com a loja dela, e o dinheiro entra no turno certo', async () => {
    const { s } = servico([{ id: M, name: 'Mariza Noé', email: 'm@x.ao', store_id: 'loja-2' }]);
    expect(await s.offlineSeller('t', gerente, { operatorId: M, shiftOperatorId: D })).toEqual({ cashierId: M, cashierName: 'Mariza Noé', storeId: 'loja-2', shiftUserIds: [M, D, G], syncedBy: 'Gerente' });
  });
  it('sem indicação (caixa antiga) fica como sempre foi e não pergunta nada à base', async () => {
    const { s, pedidos } = servico([]);
    expect(await s.offlineSeller('t', gerente, {})).toEqual({ cashierId: G, cashierName: 'Gerente', storeId: null, shiftUserIds: [G], syncedBy: null });
    expect(pedidos).toHaveLength(0);
  });
  it('um identificador inventado, ou de outra empresa, não passa', async () => {
    const { s, pedidos } = servico([]);
    expect((await s.offlineSeller('t', gerente, { operatorId: "x' OR 1=1" })).cashierId).toBe(G); expect(pedidos).toHaveLength(0);
    expect(await s.offlineSeller('t', gerente, { operatorId: M })).toMatchObject({ cashierId: G, syncedBy: null });
  });
});
