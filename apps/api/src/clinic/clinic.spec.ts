import { ClinicService } from './clinic.service';

/** Segredo clínico: a marcação online nunca pode dar a uma conta da loja a ficha de outra pessoa. */
describe('Clínica: ficha do paciente que marca pelo site', () => {
  function base(o: { cliente?: string; ligada?: string; mesmoTelefone?: string }) {
    const escritas: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $queryRaw: async (q: { sql: string; values: unknown[] }) => {
        if (/INSERT INTO clinic_patients/.test(q.sql)) { escritas.push(q); return [{ id: 'nova' }]; }
        if (/FROM customers/.test(q.sql)) return o.cliente ? [{ id: o.cliente }] : [];
        if (/customer_id = /.test(q.sql)) return o.ligada ? [{ id: o.ligada }] : [];
        if (/WHERE phone = /.test(q.sql)) return o.mesmoTelefone ? [{ id: 'da-mae', name: o.mesmoTelefone }] : [];
        return [];
      },
      $executeRaw: async (q: { sql: string; values: unknown[] }) => { escritas.push(q); return 1; },
    };
    const svc = Object.create(ClinicService.prototype) as ClinicService;
    Object.assign(svc, { prisma: { runInTenant: async (_: string, f: (t: typeof tx) => unknown) => f(tx) } });
    return { svc, escritas };
  }
  it('o mesmo telefone não abre a ficha de outra pessoa: faz-se uma nova e avisa-se a receção', async () => {
    const { svc, escritas } = base({ cliente: 'c1', mesmoTelefone: 'Maria João' });
    expect(await svc.ensurePatientForCustomer('t', 'filho@exemplo.ao', 'Pedro', '923000111')).toBe('nova');
    expect(escritas).toHaveLength(1);
    expect(escritas[0].sql).toContain('INSERT INTO clinic_patients');
    expect(escritas[0].values.join('|')).toContain('Maria João');
  });
  it('quem já tem a ficha ligada à sua conta continua com a mesma', async () => {
    const { svc, escritas } = base({ cliente: 'c1', ligada: 'p1' });
    expect(await svc.ensurePatientForCustomer('t', 'a@exemplo.ao', 'Ana', '923000111')).toBe('p1');
    expect(escritas).toHaveLength(0);
  });
});
