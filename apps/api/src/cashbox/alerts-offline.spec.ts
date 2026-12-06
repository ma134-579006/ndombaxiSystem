import { AlertsService } from './alerts.service';

/**
 * AUD-002: vendas sincronizadas como offline sem turno aberto ou que deixaram stock
 * negativo têm de aparecer ao gerente em /alerts (a auditoria regista-as em emit()).
 */
describe('AlertsService — vendas offline (AUD-002)', () => {
  function svc(offRows: unknown[]) {
    const tx = {
      $queryRaw: jest.fn(async (q: { strings?: string[]; sql?: string }) => {
        const sql = (q.strings ?? [q.sql ?? '']).join('?');
        if (sql.includes('to_regclass(')) return [{ reg: 'tenant_audit_log' }];
        if (sql.includes("'OFFLINE_SALE_NO_SHIFT'")) return offRows;
        return [];
      }),
    };
    const prisma = { runInTenant: (_s: string, fn: (t: typeof tx) => unknown) => fn(tx) };
    return new AlertsService(prisma as never);
  }

  it('mostra venda sem turno (CASH) e stock negativo (STOCK) como perigo', async () => {
    const out = await svc([
      { action: 'OFFLINE_SALE_NO_SHIFT', actor_name: 'Caixa 1', n: 2, total: '79002.50' },
      { action: 'OFFLINE_NEGATIVE_STOCK', actor_name: 'Caixa 1', n: 1, total: null },
    ]).list('tenant_x');
    const noShift = out.find((a) => a.title.startsWith('Vendas offline sem turno'));
    const neg = out.find((a) => a.title.startsWith('Stock negativo por venda offline'));
    expect(noShift).toMatchObject({ level: 'danger', category: 'CASH' });
    expect(noShift?.detail).toContain('79002.50 Kz');
    expect(neg).toMatchObject({ level: 'danger', category: 'STOCK' });
  });

  it('sem registos, sem alertas offline', async () => {
    const out = await svc([]).list('tenant_x');
    expect(out.filter((a) => /offline/i.test(a.title))).toHaveLength(0);
  });
});
