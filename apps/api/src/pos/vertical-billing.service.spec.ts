import { BadRequestException } from '@nestjs/common';
import { billingOpId } from '../common/billing-guard';
import { VerticalBillingService } from './vertical-billing.service';

/** Faturas que já existem, pela chave do ato. */
type Known = Record<string, { id: string; number: string; gross_total: string; status: string }>;
const act = { source: 'HOTEL', id: 'r1', already: 'Esta reserva já foi faturada.' }, by = { id: 'u1', name: 'Ana', storeId: null } as never;
const duplicate = () => { throw new Error('23505 duplicate key value violates unique constraint "invoices_client_op_uidx"'); };

function setup(known: Known) {
  const tx = { $queryRaw: async (q: { values: string[] }) => { const i = known[q.values[0]]; return i ? [i] : []; } };
  const emit = jest.fn(async (_s: string, input: { clientOpId: string; onIssued?: (tx: unknown, inv: { id: string; number: string }) => Promise<void> }) => {
    if (known[input.clientOpId]) duplicate();
    await input.onIssued?.(tx, { id: 'nova', number: 'FT 9' }); return { id: 'nova', number: 'FT 9', grossTotal: 10 };
  });
  const prisma = { runInTenant: (_s: string, fn: (t: unknown) => unknown) => fn(tx) };
  return { emit, bill: new VerticalBillingService({ emit } as never, prisma as never) };
}

describe('faturação dos módulos: a fatura e a marca no ato ficam juntas', () => {
  it('marca o ato dentro da emissão; se a marca recusar, a fatura não sai', async () => {
    const { bill } = setup({}), mark = jest.fn(async () => undefined);
    await expect(bill.bill('t', by, act, [], {}, { onIssued: mark })).resolves.toMatchObject({ id: 'nova' });
    expect(mark).toHaveBeenCalledWith(expect.anything(), { id: 'nova', number: 'FT 9' });
    await expect(bill.bill('t', by, act, [], {}, { onIssued: async () => { throw new BadRequestException('mudou'); } })).rejects.toThrow('mudou');
  });

  it('fatura que existe mas nunca ficou ligada ao ato: liga-se a ela em vez de dizer que já foi faturado', async () => {
    const { bill } = setup({ [billingOpId('HOTEL', 'r1')]: { id: 'velha', number: 'FT 3', gross_total: '114.00', status: 'N' } }), mark = jest.fn(async () => undefined);
    await expect(bill.bill('t', by, act, [], {}, { onIssued: mark })).resolves.toEqual({ id: 'velha', number: 'FT 3', grossTotal: 114 });
    expect(mark).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'velha' }));
  });

  it('segundo clique: o ato já está marcado e a segunda fatura é recusada', async () => {
    const { bill } = setup({ [billingOpId('HOTEL', 'r1')]: { id: 'velha', number: 'FT 3', gross_total: '114.00', status: 'N' } });
    await expect(bill.bill('t', by, act, [], {}, { onIssued: async () => { throw new Error('nada para marcar'); } })).rejects.toThrow('Esta reserva já foi faturada.');
    await expect(bill.bill('t', by, act, [])).rejects.toThrow('Esta reserva já foi faturada.');
  });

  it('fatura anulada: o ato volta a poder faturar-se, com outra chave', async () => {
    const { bill, emit } = setup({ [billingOpId('HOTEL', 'r1')]: { id: 'velha', number: 'FT 3', gross_total: '114.00', status: 'A' } });
    await expect(bill.bill('t', by, act, [])).resolves.toMatchObject({ id: 'nova' });
    expect(emit.mock.calls[0][1].clientOpId).toBe(billingOpId('HOTEL', 'r1#1'));
  });
});
