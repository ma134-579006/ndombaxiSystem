import { IdempotencyInterceptor } from './idempotency.interceptor';

/** AUD-008: a resposta guardada de um X-Client-Op-Id só serve a MESMA operação (método + rota). */
describe('IdempotencyInterceptor — ligação à operação (AUD-008)', () => {
  function make(stored: { op: string; local_id: string }) {
    const tx = {
      $queryRaw: jest.fn(async (q: { strings: string[] }) => {
        const sql = q.strings.join('?');
        if (sql.includes('INSERT INTO sync_operations')) return []; // já existe
        return [{ status: 'applied', ...stored, result: { status: 201, body: { id: 'segredo' } }, stale: false }];
      }),
      $executeRaw: jest.fn(),
    };
    const prisma = { runInTenant: (_s: string, fn: (t: typeof tx) => unknown) => fn(tx) };
    const i = new IdempotencyInterceptor(prisma as never) as unknown as {
      reserve(s: string, op: string, a: unknown, m: string, u: string): Promise<{ kind: string; body?: unknown }>;
    };
    return i;
  }
  const op = '11111111-1111-4111-8111-111111111111';

  it('reenvio da mesma operação devolve a resposta guardada', async () => {
    const r = await make({ op: 'POST', local_id: '/pos/customers' }).reserve('t', op, { sub: 'u2' }, 'POST', '/pos/customers');
    expect(r).toEqual({ kind: 'done', status: 201, body: { id: 'segredo' } });
  });

  it('mesmo UUID noutra rota ou método → outra operação (sem devolver a resposta)', async () => {
    expect((await make({ op: 'POST', local_id: '/pos/customers' }).reserve('t', op, {}, 'POST', '/cash/sessions')).kind).toBe('other');
    expect((await make({ op: 'POST', local_id: '/pos/customers' }).reserve('t', op, {}, 'DELETE', '/pos/customers')).kind).toBe('other');
  });
});
