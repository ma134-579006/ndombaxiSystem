import { ForbiddenException } from '@nestjs/common';
import { DiscountGuardService } from './discount-guard.service';

// O token de aprovação é assinado com uma chave derivada deste segredo (em produção vem do ambiente).
process.env.JWT_ACCESS_SECRET ||= 'segredo-de-teste-do-jest-0123456789abcdef';

/** Produto P1: 1000 Kz líquido, IVA 14 % → 1140 Kz bruto. */
function makeGuard(opts: { promoDiscount?: number; managers?: { id: string; name: string; pin: string }[] } = {}) {
  const audit: { action: string; details: unknown }[] = [];
  const managers = opts.managers ?? [];
  const prisma = {
    runInTenant: (_s: string, fn: (tx: unknown) => unknown) =>
      fn({
        $executeRaw: () => Promise.resolve(0),
        $queryRaw: (q: { strings?: string[]; values?: unknown[] }) => {
          const sql = (q?.strings ?? []).join('');
          // Uso único do token: conta usos do mesmo jti noutra venda (clientOpId diferente).
          if (sql.includes('tenant_audit_log')) {
            const [jti, op] = q.values ?? [];
            const n = audit.filter((e) => e.action === 'MANUAL_DISCOUNT' && (e.details as { jti?: string })?.jti === jti
              && ((e.details as { clientOpId?: string | null }).clientOpId ?? null) !== (op ?? null)).length;
            return Promise.resolve([{ n }]);
          }
          // Produtos ou candidatos a aprovar (supervisores/gerentes, pela coluna pin_hash).
          const approvers = sql.includes('pin_hash');
          return Promise.resolve(!approvers
            ? [{ id: 'p1', code: 'P1', category_id: null, unit_price: '1000', iva_code: 'NOR' }]
            : managers.map((m) => ({ id: m.id, name: m.name, pin_hash: `hash:${m.pin}` })));
        },
      }),
  };
  const promotions = {
    quote: (_s: string, lines: { productId: string; unitGross: number; quantity: number }[]) => Promise.resolve({
      lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, grossBefore: l.unitGross * l.quantity, discount: (opts.promoDiscount ?? 0) * l.unitGross * l.quantity, grossAfter: 0 })),
    }),
  };
  const passwords = { verify: (hash: string, pin: string) => Promise.resolve(hash === `hash:${pin}`) };
  const auditSvc = {
    record: (_s: string, e: { action: string; details: unknown }) => { audit.push(e); return Promise.resolve(); },
    recordInTx: (_tx: unknown, e: { action: string; details: unknown }) => { audit.push(e); return Promise.resolve(); },
  };
  const guard = new DiscountGuardService(prisma as never, promotions as never, passwords as never, auditSvc as never);
  return { guard, audit };
}

const cashier = { sub: 'u1', role: 'CASHIER', storeId: null, name: 'Caixa' } as never;
const supervisor = { sub: 'u2', role: 'SHIFT_SUPERVISOR', storeId: null, name: 'Sup' } as never;

describe('DiscountGuardService', () => {
  it('aceita o desconto da promoção ativa sem aprovação', async () => {
    const { guard, audit } = makeGuard({ promoDiscount: 0.1 });
    await expect(guard.check('t', cashier, [{ productCode: 'P1', quantity: 2, discountRate: 0.1 }], {})).resolves.toBeUndefined();
    expect(audit).toHaveLength(0);
  });

  it('recusa desconto manual de um caixa sem PIN de aprovação', async () => {
    const { guard } = makeGuard();
    await expect(guard.check('t', cashier, [{ productCode: 'P1', quantity: 1, discountRate: 0.5 }], {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('recusa PIN errado e aceita o PIN de um supervisor (auditado com o aprovador)', async () => {
    const { guard, audit } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const line = [{ productCode: 'P1', quantity: 1, discountRate: 0.2 }];
    await expect(guard.check('t', cashier, line, { approvalPin: '0000' })).rejects.toBeInstanceOf(ForbiddenException);
    await guard.check('t', cashier, line, { approvalPin: '4321' });
    expect(audit[0].action).toBe('MANUAL_DISCOUNT');
    expect(audit[0].details).toMatchObject({ approvedBy: { id: 'm1', name: 'Gerente Ana' } });
  });

  it('venda sem rede enviada por outra pessoa: vale a aprovação dada a quem vendeu, e a gerência fica a saber quando não a houve', async () => {
    const { guard, audit } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const { approvalToken } = await guard.approve('t', cashier, '4321'), line = [{ productCode: 'P1', quantity: 1, discountRate: 0.2 }];
    const colega = { sub: 'u9', role: 'CASHIER', storeId: null, name: 'Colega' } as never, seller = { id: 'u1', name: 'Caixa' };
    await guard.check('t', colega, line, { offline: true, approvalToken, clientOpId: 'op-1', seller });
    expect(audit.at(-1)).toMatchObject({ action: 'MANUAL_DISCOUNT', details: { approvedBy: { name: 'Gerente Ana' }, seller: 'Caixa' } });
    await expect(guard.check('t', colega, line, { offline: true, approvalToken, clientOpId: 'op-2', seller })).rejects.toBeInstanceOf(ForbiddenException); // a mesma aprovação não serve outra venda
    await expect(guard.check('t', colega, line, { offline: true, clientOpId: 'op-3', seller: { id: 'u2', name: 'Sup' } })).rejects.toBeInstanceOf(ForbiddenException); // indicar um supervisor não dá autorização
    await guard.check('t', supervisor, line, { offline: true, clientOpId: 'op-4', seller });
    expect(audit.at(-1)).toMatchObject({ action: 'MANUAL_DISCOUNT', details: { approvedBy: null, seller: 'Caixa', withoutApproval: true } });
  });

  it('supervisor dá desconto manual sem PIN (fica auditado)', async () => {
    const { guard, audit } = makeGuard();
    await guard.check('t', supervisor, [{ productCode: 'P1', quantity: 1, discountRate: 0.3 }], {});
    expect(audit[0]).toMatchObject({ action: 'MANUAL_DISCOUNT', details: { approvedBy: 'self' } });
  });

  it('AUD-001: `offline: true` SEM prova de aprovação já não dispensa o PIN (recusa + auditoria)', async () => {
    const { guard, audit } = makeGuard();
    await expect(guard.check('t', cashier, [{ productCode: 'P1', quantity: 1, discountRate: 0.9999 }], { offline: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit[0].action).toBe('MANUAL_DISCOUNT_REJECTED');
  });

  it('AUD-001: venda da fila offline com o token assinado da aprovação é aceite e auditada com o aprovador', async () => {
    const { guard, audit } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const { approvalToken } = await guard.approve('t', cashier, '4321');
    expect(approvalToken).toBeTruthy();
    await guard.check('t', cashier, [{ productCode: 'P1', quantity: 1, discountRate: 0.4 }], { offline: true, approvalToken });
    expect(audit[0]).toMatchObject({ action: 'MANUAL_DISCOUNT', details: { approvedBy: { id: 'm1', name: 'Gerente Ana' }, via: 'offline-token' } });
  });

  it('AUD-001: token de OUTRO caixa, de outra empresa ou adulterado é recusado', async () => {
    const { guard } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const { approvalToken } = await guard.approve('t', cashier, '4321');
    const other = { sub: 'u9', role: 'CASHIER', storeId: null, name: 'Outro' } as never;
    const line = [{ productCode: 'P1', quantity: 1, discountRate: 0.4 }];
    const g2 = makeGuard().guard;
    await expect(g2.check('t', other, line, { offline: true, approvalToken })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(makeGuard().guard.check('outra', cashier, line, { offline: true, approvalToken })).rejects.toBeInstanceOf(ForbiddenException);
    const [b, m] = approvalToken!.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, 'base64url').toString()), sub: 'u9' })).toString('base64url') + '.' + m;
    await expect(makeGuard().guard.check('t', other, line, { offline: true, approvalToken: forged })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('revisão #362: o token serve UMA venda (reenvio da mesma é aceite, outra venda é recusada)', async () => {
    const { guard, audit } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const { approvalToken } = await guard.approve('t', cashier, '4321', 0.4);
    const line = [{ productCode: 'P1', quantity: 1, discountRate: 0.4 }];
    await guard.check('t', cashier, line, { offline: true, approvalToken, clientOpId: 'venda-1' });
    await guard.check('t', cashier, line, { offline: true, approvalToken, clientOpId: 'venda-1' }); // reenvio
    await expect(guard.check('t', cashier, line, { offline: true, approvalToken, clientOpId: 'venda-2' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.at(-1)).toMatchObject({ action: 'MANUAL_DISCOUNT_REJECTED', details: { reason: 'token-reused' } });
  });

  it('revisão #362: o token não cobre desconto acima do aprovado', async () => {
    const { guard, audit } = makeGuard({ managers: [{ id: 'm1', name: 'Gerente Ana', pin: '4321' }] });
    const { approvalToken } = await guard.approve('t', cashier, '4321', 0.05);
    await expect(guard.check('t', cashier, [{ productCode: 'P1', quantity: 1, discountRate: 0.9999 }], { offline: true, approvalToken, clientOpId: 'v' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.at(-1)).toMatchObject({ action: 'MANUAL_DISCOUNT_REJECTED', details: { reason: 'rate-above-approval' } });
  });
});
