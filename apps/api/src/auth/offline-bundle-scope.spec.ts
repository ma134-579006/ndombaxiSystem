import { AuthService } from './auth.service';

/** AUD-009: o pacote offline só leva o verificador de quem o pede (nunca os dos colegas). */
describe('AuthService.offlineBundle — só o próprio verificador (AUD-009)', () => {
  const v = { salt: 's', verifier: 'v', iterations: 150000 };
  const all = ['admin', 'sup', 'caixa1', 'caixa2', 'atend'].map((id) => ({
    id, email: `${id}@x.test`, name: id, role: 'CASHIER', storeId: 'L1', storeName: 'L1', photoUrl: null,
    password: v, pin: v, updatedAt: null,
  }));
  const svc = Object.assign(Object.create(AuthService.prototype), {
    prisma: { company: { findUnique: async () => ({ code: 'EMP', name: 'Empresa' }) } },
    offlineCreds: { bundle: async () => ({ companyCode: 'EMP', companyName: 'Empresa', serverTime: '', revision: null, users: all }) },
  }) as AuthService;

  it.each(['CASHIER', 'SHIFT_SUPERVISOR', 'STORE_MANAGER', 'COMPANY_ADMIN'])('%s recebe só a sua credencial', async (role) => {
    const b = await svc.offlineBundle({ sub: 'caixa1', role, subjectType: 'TENANT', tenantSchema: 't', tenantId: 'c', storeId: 'L1' } as never);
    expect(b.users.map((u) => u.id)).toEqual(['caixa1']);
  });
});
