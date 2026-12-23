import { ServiceOrdersService } from './service-orders.service';

/** Uma base de dados de brincar: guarda o que se escreveu e devolve o estado que se pedir. */
function base(actual: { status: string; invoice_id: string | null } | null) {
  const escritas: string[] = [];
  const tx = {
    $queryRaw: async () => (actual ? [actual] : []),
    $executeRaw: async (q: { sql: string; values: unknown[] }) => { escritas.push(`${q.sql.replace(/\s+/g, ' ')} | ${q.values.join(',')}`); return 1; },
  };
  const prisma = { runInTenant: async (_: string, f: (t: typeof tx) => unknown) => f(tx) };
  const svc = Object.create(ServiceOrdersService.prototype) as ServiceOrdersService;
  Object.assign(svc, { prisma });
  return { svc, escritas };
}

describe('Ordem de serviço: mudar o estado', () => {
  it('grava mesmo o estado novo', async () => {
    const { svc, escritas } = base({ status: 'OPEN', invoice_id: null });
    await svc.setStatus('t', 'x', 'IN_PROGRESS');
    expect(escritas).toHaveLength(1);
    expect(escritas[0]).toContain('UPDATE service_orders SET status');
    expect(escritas[0]).toContain('IN_PROGRESS');
  });
  it('faturada ou cancelada já não muda', async () => {
    const f = base({ status: 'DELIVERED', invoice_id: 'f1' });
    await expect(f.svc.setStatus('t', 'x', 'OPEN')).rejects.toThrow('já faturada');
    const c = base({ status: 'CANCELLED', invoice_id: null });
    await expect(c.svc.setStatus('t', 'x', 'OPEN')).rejects.toThrow('cancelada');
    expect([...f.escritas, ...c.escritas]).toHaveLength(0);
  });
});
