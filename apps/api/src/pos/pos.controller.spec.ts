import type { JwtPayload } from '@nexus/types';
import { PosController } from './pos.controller';
import type { EmitInvoiceDto } from './dto/emit-invoice.dto';

/**
 * Fecha a janela de DUPLICAÇÃO FISCAL da venda offline.
 *
 * O cenário real, e o motivo de isto existir: o posto reenvia uma venda da fila,
 * o servidor GRAVA a fatura, mas a resposta perde-se no caminho (rede a cair ou
 * timeout). O posto dá a venda como não emitida e tenta outra vez. Sem chave de
 * idempotência nascia um SEGUNDO documento fiscal — com stock e dinheiro em
 * dobro, e a numeração AGT a contar uma venda que não existiu.
 */

const USER = { sub: 'u1', name: 'Ana', email: 'ana@x.ao', storeId: 's1' } as unknown as JwtPayload;
const OP_ID = '11111111-1111-4111-8111-111111111111';

/** Erro tal como o Postgres o devolve ao bater no índice único. */
function duplicateKeyError(): Error {
  return new Error(
    'duplicate key value violates unique constraint "invoices_client_op_uidx" (23505)',
  );
}

function makeController(
  invoices: Partial<Record<string, unknown>>,
  // Por omissão, posto NÃO registado (série `null`) — é o comportamento das
  // aplicações já instaladas, e o que estes testes de idempotência exercitam.
  devices: Partial<Record<string, unknown>> = { seriesFor: () => Promise.resolve(null) },
  openSession: unknown = { id: 'sess-1' },
) {
  const ctx = { requireTenantSchema: () => 'tenant_1' };
  return new PosController(
    {} as never, { offlineSeller: (_s: string, u: JwtPayload) => Promise.resolve({ cashierId: u.sub, cashierName: u.email, storeId: null, shiftUserIds: [u.sub], syncedBy: null, said: null, deviceKey: null }), ...invoices } as never, {} as never, {} as never, ctx as never, {} as never,
    devices as never,
    { check: () => Promise.resolve() } as never,
    { currentSession: () => Promise.resolve(openSession) } as never,
  );
}

function dto(over: Partial<EmitInvoiceDto> = {}): EmitInvoiceDto {
  return { lines: [{ productCode: 'P1', quantity: 1 }], ...over } as EmitInvoiceDto;
}

describe('PosController — emissão idempotente da venda', () => {
  it('encaminha o clientOpId para o serviço de emissão', async () => {
    const emit = jest.fn(() => Promise.resolve({ id: 'inv-1', number: 'FT A/1' }));
    const controller = makeController({ emit });

    await controller.emitInvoice(dto({ clientOpId: OP_ID }), USER);

    expect(emit).toHaveBeenCalledWith('tenant_1', expect.objectContaining({ clientOpId: OP_ID }));
  });

  it('reenvio reconhecido também quando o Postgres só cita a COLUNA (formato real do Prisma)', async () => {
    const original = { id: 'inv-1', number: 'FT A/8', hash: 'abc', grossTotal: 100 };
    // Mensagem real observada: o nome do índice NÃO aparece.
    const emit = jest.fn(() => Promise.reject(new Error('Raw query failed. Code: `23505`. Message: `Key (client_op_id)=(' + OP_ID + ') already exists.`')));
    const findByClientOpId = jest.fn(() => Promise.resolve(original));
    const controller = makeController({ emit, findByClientOpId });
    await expect(controller.emitInvoice(dto({ clientOpId: OP_ID }), USER)).resolves.toEqual(original);
  });

  it('reenvio da MESMA venda devolve a fatura ORIGINAL — não emite uma segunda', async () => {
    const original = { id: 'inv-1', number: 'FT A/7', hash: 'abc', grossTotal: 15000 };
    const emit = jest.fn(() => Promise.reject(duplicateKeyError()));
    const findByClientOpId = jest.fn(() => Promise.resolve(original));
    const controller = makeController({ emit, findByClientOpId });

    const res = await controller.emitInvoice(dto({ clientOpId: OP_ID }), USER);

    expect(res).toEqual(original);              // o posto imprime o número VERDADEIRO
    expect(findByClientOpId).toHaveBeenCalledWith('tenant_1', OP_ID);
    expect(emit).toHaveBeenCalledTimes(1);      // não houve segunda emissão
  });

  it('sem clientOpId o erro sobe tal como antes (comportamento inalterado)', async () => {
    const emit = jest.fn(() => Promise.reject(duplicateKeyError()));
    const findByClientOpId = jest.fn();
    const controller = makeController({ emit, findByClientOpId });

    await expect(controller.emitInvoice(dto(), USER)).rejects.toThrow(/duplicate key/);
    expect(findByClientOpId).not.toHaveBeenCalled();
  });

  it('outro erro qualquer NÃO é confundido com duplicado — sobe à mesma', async () => {
    const emit = jest.fn(() => Promise.reject(new Error('Stock insuficiente para P1.')));
    const findByClientOpId = jest.fn();
    const controller = makeController({ emit, findByClientOpId });

    await expect(controller.emitInvoice(dto({ clientOpId: OP_ID }), USER))
      .rejects.toThrow('Stock insuficiente para P1.');
    expect(findByClientOpId).not.toHaveBeenCalled(); // não mascara recusas de negócio
  });

  it('violação de OUTRA restrição única não é tratada como reenvio', async () => {
    const emit = jest.fn(() => Promise.reject(
      new Error('duplicate key value violates unique constraint "invoices_number_uidx" (23505)'),
    ));
    const findByClientOpId = jest.fn();
    const controller = makeController({ emit, findByClientOpId });

    await expect(controller.emitInvoice(dto({ clientOpId: OP_ID }), USER)).rejects.toThrow();
    expect(findByClientOpId).not.toHaveBeenCalled();
  });
});

/**
 * A série com que uma venda é emitida decide em que cadeia de hash ela entra.
 * Se o pedido pudesse escolher a série, bastava uma app desatualizada — ou mal
 * configurada — para duas caixas escreverem na mesma cadeia sem rede. Estes
 * testes fecham essa porta.
 */
describe('PosController — a série vem do POSTO, não do pedido', () => {
  const emitOk = () => jest.fn(
    (_schema: string, _input: { series?: string }) =>
      Promise.resolve({ id: 'inv-1', number: 'FT A1/1' }),
  );

  it('usa a série do posto registado', async () => {
    const emit = emitOk();
    const controller = makeController(
      { emit }, { seriesFor: () => Promise.resolve('A7') },
    );
    await controller.emitInvoice(dto(), USER);
    expect(emit.mock.calls[0][1]).toMatchObject({ series: 'A7' });
  });

  it('IGNORA a série pedida pelo cliente quando o posto está registado', async () => {
    const emit = emitOk();
    const controller = makeController(
      { emit }, { seriesFor: () => Promise.resolve('A7') },
    );
    await controller.emitInvoice(dto({ series: 'A' }), USER);
    // Se aqui saísse 'A', duas caixas voltavam a partilhar cadeia.
    expect(emit.mock.calls[0][1]).toMatchObject({ series: 'A7' });
  });

  it('posto NÃO registado continua em "A" — a loja não pára por causa disto', async () => {
    const emit = emitOk();
    const controller = makeController({ emit }, { seriesFor: () => Promise.resolve(null) });
    await controller.emitInvoice(dto(), USER);
    expect(emit.mock.calls[0][1]).toMatchObject({ series: 'A' });
  });

  it('posto não registado respeita a série explícita da app antiga', async () => {
    const emit = emitOk();
    const controller = makeController({ emit }, { seriesFor: () => Promise.resolve(null) });
    await controller.emitInvoice(dto({ series: 'B' }), USER);
    expect(emit.mock.calls[0][1]).toMatchObject({ series: 'B' });
  });
});

describe('PosController — série no servidor LOCAL do posto (auditoria 2026-11-09)', () => {
  const prev = process.env.DEVICE_SERIES;
  afterEach(() => { if (prev === undefined) delete process.env.DEVICE_SERIES; else process.env.DEVICE_SERIES = prev; });

  it('no servidor local a série do posto (L…) ganha à série do registo local', async () => {
    process.env.DEVICE_SERIES = 'L7K2';
    const emit = jest.fn(() => Promise.resolve({ id: 'inv-1' }));
    // O registo no servidor LOCAL atribui "A1" de um contador local — colidia com a nuvem.
    const controller = makeController({ emit }, { seriesFor: () => Promise.resolve('A1') });
    await controller.emitInvoice(dto({ deviceKey: 'posto-local-01' }), USER);
    expect(emit).toHaveBeenCalledWith('tenant_1', expect.objectContaining({ series: 'L7K2' }));
  });

  it('na nuvem (sem DEVICE_SERIES) continua a mandar a série do posto registado', async () => {
    delete process.env.DEVICE_SERIES;
    const emit = jest.fn(() => Promise.resolve({ id: 'inv-1' }));
    const controller = makeController({ emit }, { seriesFor: () => Promise.resolve('A3') });
    await controller.emitInvoice(dto({ deviceKey: 'posto-nuvem-01', series: 'Z' }), USER);
    expect(emit).toHaveBeenCalledWith('tenant_1', expect.objectContaining({ series: 'A3' }));
  });
});

describe('PosController — venda com rede exige turno aberto', () => {
  const noSeries = { seriesFor: () => Promise.resolve(null) };

  it('sem turno, a venda com rede é recusada e nada é emitido', async () => {
    const emit = jest.fn();
    const controller = makeController({ emit, findByClientOpId: () => Promise.resolve(null) }, noSeries, null);
    await expect(controller.emitInvoice(dto({ paymentType: 'CASH' } as Partial<EmitInvoiceDto>), USER)).rejects.toThrow(/abra o turno/);
    expect(emit).not.toHaveBeenCalled();
  });

  it('venda da fila offline continua a sincronizar sem turno', async () => {
    const emit = jest.fn(() => Promise.resolve({ id: 'inv-9' }));
    const controller = makeController({ emit }, noSeries, null);
    await expect(controller.emitInvoice(dto({ offline: true, clientOpId: OP_ID }), USER)).resolves.toEqual({ id: 'inv-9' });
  });

  it('reenvio de venda já emitida devolve o original mesmo com o turno fechado', async () => {
    const original = { id: 'inv-1', number: 'FT A/9' };
    const emit = jest.fn();
    const controller = makeController({ emit, findByClientOpId: () => Promise.resolve(original) }, noSeries, null);
    await expect(controller.emitInvoice(dto({ clientOpId: OP_ID }), USER)).resolves.toEqual(original);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('PosController — produtos por loja', () => {
  const LOJA = '11111111-1111-4111-8111-111111111111';
  const OUTRA = '22222222-2222-4222-8222-222222222222';
  const gerente = { ...USER, role: 'STORE_MANAGER', storeId: LOJA } as JwtPayload;
  const admin = { ...USER, role: 'COMPANY_ADMIN', storeId: undefined } as JwtPayload;
  const make = () => {
    const repo = {
      listProducts: jest.fn(() => Promise.resolve([])),
      createProduct: jest.fn(() => Promise.resolve({})),
      updateProduct: jest.fn(() => Promise.resolve({})),
      setProductStores: jest.fn(() => Promise.resolve({ updated: 1 })),
    };
    const c = new PosController(repo as never, {} as never, {} as never, {} as never, { requireTenantSchema: () => 't' } as never,
      { assertCanCreate: () => Promise.resolve() } as never, {} as never, {} as never, {} as never);
    return { c, repo };
  };

  it('a caixa pede só o que se vende na sua loja; o painel continua a receber tudo', async () => {
    const { c, repo } = make();
    await c.listProducts(gerente, undefined, '300', undefined, '1');
    expect(repo.listProducts).toHaveBeenLastCalledWith('t', LOJA, false, { q: '', limit: 300, offset: 0, forSale: true });
    await c.listProducts(gerente, undefined, '300');
    expect(repo.listProducts).toHaveBeenLastCalledWith('t', LOJA, false, { q: '', limit: 300, offset: 0 });
  });

  it('procura por id: ignora o que não é um id', async () => {
    const { c, repo } = make();
    await c.productsByIds(gerente, `${LOJA},x';--,${LOJA}`);
    expect(repo.listProducts).toHaveBeenLastCalledWith('t', LOJA, false, { ids: [LOJA], forSale: true });
    await expect(c.productsByIds(gerente, '')).resolves.toEqual([]);
  });

  it('o gerente de uma loja cria na dele e não decide pelas outras', async () => {
    const { c, repo } = make();
    const novo = { code: 'P', name: 'Produto', ivaCode: 'NOR', unitPrice: 1 };
    await c.createProduct({ ...novo, storeIds: [OUTRA] } as never, gerente);
    expect(repo.createProduct).toHaveBeenLastCalledWith('t', expect.objectContaining({ storeIds: [LOJA] }));
    await expect(c.updateProduct('id', { storeIds: [] } as never, gerente)).rejects.toThrow('direção');
    expect(() => c.setProductStores({ ids: [LOJA], storeIds: [] } as never, gerente)).toThrow('direção');
    await c.updateProduct('id', { unitPrice: 2 } as never, gerente);
    expect(repo.updateProduct).toHaveBeenCalledTimes(1);
  });

  it('a direção escolhe; sem produtos indicados é recusado', async () => {
    const { c, repo } = make();
    await c.setProductStores({ unassigned: true, storeIds: [OUTRA] } as never, admin);
    expect(repo.setProductStores).toHaveBeenCalledWith('t', { unassigned: true, storeIds: [OUTRA] });
    expect(() => c.setProductStores({ storeIds: [OUTRA] } as never, admin)).toThrow('Escolha os produtos');
  });
});
