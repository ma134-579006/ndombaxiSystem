import { ServiceOrdersService, scheduleOf } from './service-orders.service';
import { Role } from '../rbac/roles.enum';

/** Uma base de dados de brincar: guarda o que se escreveu e devolve o estado que se pedir. */
function base(actual: { status: string; invoice_id: string | null; total?: string; store_id?: string | null } | null) {
  const escritas: string[] = [], auditoria: string[] = [];
  const tx = {
    $queryRaw: async () => (actual ? [{ id: 'x', number: 'OS/2026/0001', total: '0', store_id: null, quote_approved_at: null, ...actual }] : []),
    $executeRaw: async (q: { sql: string; values: unknown[] }) => { escritas.push(`${q.sql.replace(/\s+/g, ' ')} | ${q.values.join(',')}`); return 1; },
  };
  const svc = Object.create(ServiceOrdersService.prototype) as ServiceOrdersService;
  Object.assign(svc, { prisma: { runInTenant: async (_: string, f: (t: typeof tx) => unknown) => f(tx) }, audit: { recordInTx: async (_: unknown, a: { action: string }) => { auditoria.push(a.action); } } });
  return { svc, escritas, auditoria };
}
const caixa = { id: 'c', name: 'Caixa', storeId: null, role: Role.CASHIER }, gerente = { id: 'g', name: 'Gerente', storeId: null, role: Role.STORE_MANAGER };

describe('Ordem de serviço: mudar o estado', () => {
  it('grava mesmo o estado novo', async () => {
    const { svc, escritas } = base({ status: 'OPEN', invoice_id: null });
    await svc.setStatus('t', 'x', 'IN_PROGRESS', caixa);
    expect(escritas).toHaveLength(1);
    expect(escritas[0]).toContain('UPDATE service_orders SET status');
    expect(escritas[0]).toContain('IN_PROGRESS');
  });
  it('faturada ou cancelada já não muda, nem pelos botões de aprovar, iniciar e concluir', async () => {
    const f = base({ status: 'DELIVERED', invoice_id: 'f1' });
    await expect(f.svc.setStatus('t', 'x', 'READY', gerente)).rejects.toThrow('já faturada');
    await expect(f.svc.startWork('t', 'x', gerente)).rejects.toThrow('já faturada');
    const c = base({ status: 'CANCELLED', invoice_id: null });
    await expect(c.svc.setStatus('t', 'x', 'OPEN', gerente)).rejects.toThrow('cancelada');
    await expect(c.svc.approveQuote('t', 'x', gerente)).rejects.toThrow('cancelada');
    await expect(c.svc.finishWork('t', 'x', gerente)).rejects.toThrow('cancelada');
    expect([...f.escritas, ...c.escritas]).toHaveLength(0);
  });
  it('não se começa um trabalho com o orçamento por aprovar', async () => {
    const { svc, escritas } = base({ status: 'QUOTED', invoice_id: null, total: '5000' });
    await expect(svc.startWork('t', 'x', caixa)).rejects.toThrow('não foi aprovado');
    await svc.approveQuote('t', 'x', caixa, 'Sr. Manuel');
    expect(escritas[0]).toContain('Sr. Manuel');
  });
  it('um orçamento sem itens não se apresenta', async () => {
    await expect(base({ status: 'OPEN', invoice_id: null }).svc.setStatus('t', 'x', 'QUOTED', caixa)).rejects.toThrow('Junte as peças');
  });
  it('entregar sem faturar: só a gerência e com motivo; por cobrar fica registado', async () => {
    const os = { status: 'READY', invoice_id: null, total: '25000' };
    await expect(base(os).svc.setStatus('t', 'x', 'DELIVERED', caixa)).rejects.toThrow('valor a cobrar');
    await expect(base(os).svc.setStatus('t', 'x', 'DELIVERED', gerente)).rejects.toThrow('porque se entrega');
    const g = base(os); await g.svc.setStatus('t', 'x', 'DELIVERED', gerente, { reason: 'garantia' });
    expect(g.auditoria).toEqual(['SERVICE_DELIVERED_FREE']); expect(g.escritas[0]).toContain('garantia');
    const p = base(os); await p.svc.setStatus('t', 'x', 'DELIVERED', caixa, { unpaid: true });
    expect(p.auditoria).toEqual(['SERVICE_DELIVERED_UNPAID']);
    const z = base({ ...os, total: '0' }); await z.svc.setStatus('t', 'x', 'DELIVERED', caixa); expect(z.escritas).toHaveLength(1);
  });
  it('cancelar com o trabalho começado pede o motivo', async () => {
    const os = { status: 'IN_PROGRESS', invoice_id: null };
    await expect(base(os).svc.setStatus('t', 'x', 'CANCELLED', caixa)).rejects.toThrow('indique o motivo');
    const c = base(os); await c.svc.setStatus('t', 'x', 'CANCELLED', caixa, { reason: 'cliente desistiu' }); expect(c.auditoria).toEqual(['SERVICE_CANCELLED']);
  });
  it('OS de outra loja não se mexe', async () => {
    await expect(base({ status: 'OPEN', invoice_id: null, store_id: 'loja-b' }).svc.setStatus('t', 'x', 'IN_PROGRESS', { ...caixa, storeId: 'loja-a' })).rejects.toThrow('outra loja');
  });
});

describe('Marcação na agenda', () => {
  const amanha = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  it('sem fuso é a hora de Luanda', () => {
    expect(scheduleOf(`${amanha}T10:30`)?.toISOString()).toBe(`${amanha}T09:30:00.000Z`);
    expect(scheduleOf(`${amanha}T10:30:00Z`)?.toISOString()).toBe(`${amanha}T10:30:00.000Z`);
  });
  it('vazio apaga; não enviado fica como está; texto sem sentido é recusado', () => {
    expect(scheduleOf('')).toBeNull(); expect(scheduleOf(undefined)).toBeUndefined();
    expect(() => scheduleOf('amanhã')).toThrow('inválida'); expect(() => scheduleOf('2062-12-24T10:00')).toThrow('ano');
  });
});
