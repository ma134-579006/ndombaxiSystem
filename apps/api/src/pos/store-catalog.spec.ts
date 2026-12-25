import type { Prisma } from '@prisma/client';
import { excludesStore, posStore, soldInStoreSql, validStores } from './store-catalog';

const tx = (rows: { id: string }[]) => ({ $queryRaw: () => Promise.resolve(rows) }) as unknown as Prisma.TransactionClient;
const A = 'a', B = 'b', C = 'c';
const ativas = new Set([A, B]);

describe('Lojas onde se vende um produto', () => {
  it('escolha vazia ou só com lojas desativadas não exclui ninguém', () => {
    expect(excludesStore(null, A, ativas)).toBe(false);
    expect(excludesStore([], A, ativas)).toBe(false);
    expect(excludesStore([C], A, ativas)).toBe(false);
  });

  it('escolhida outra loja, esta fica de fora', () => {
    expect(excludesStore([B], A, ativas)).toBe(true);
    expect(excludesStore([A, B], A, ativas)).toBe(false);
    expect(excludesStore([C, B], A, ativas)).toBe(true);
  });

  it('todas as lojas marcadas guarda-se como «todas»; loja que não existe é recusada', async () => {
    const lojas = tx([{ id: A }, { id: B }]);
    await expect(validStores(lojas, undefined)).resolves.toEqual([]);
    await expect(validStores(lojas, [A, A])).resolves.toEqual([A]);
    await expect(validStores(lojas, [B, A])).resolves.toEqual([]);
    await expect(validStores(lojas, [A, C])).rejects.toThrow('não existe');
  });

  it('empresa que não partilha produtos: «todas» fica escrito loja a loja, e sem escolha continua sem escolha', async () => {
    const lojas = tx([{ id: A }, { id: B }]);
    await expect(validStores(lojas, undefined, false)).resolves.toEqual([]);
    await expect(validStores(lojas, [], false)).resolves.toEqual([A, B]);
    await expect(validStores(lojas, [B, A], false)).resolves.toEqual([B, A]);
    await expect(validStores(tx([{ id: A }]), [], false)).resolves.toEqual([]);
  });

  it('quem não tem loja vende pela principal, se houver mais do que uma', async () => {
    await expect(posStore(tx([{ id: A }, { id: B }]), null)).resolves.toBe(A);
    await expect(posStore(tx([{ id: A }]), null)).resolves.toBeNull();
    await expect(posStore(tx([]), B)).resolves.toBe(B);
  });

  it('a regra só usa a coluna e as receitas onde existem', () => {
    expect(soldInStoreSql(null, { stores: true, recipes: true }).sql).toBe('TRUE');
    const antiga = soldInStoreSql(A, { stores: false, recipes: false }).sql;
    expect(antiga).not.toMatch(/store_ids|product_recipes/);
    expect(soldInStoreSql(A, { stores: true, recipes: true }).sql).toMatch(/store_ids &&[\s\S]*product_recipes/);
  });
});
