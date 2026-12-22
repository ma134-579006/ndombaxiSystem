/**
 * Duas empresas no MESMO aparelho. Cada teste tem o nome do desastre que evita.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { belongsTo, companyKey, createCompanyScope, deviceIdentityHint, readCacheKey } from '../company';
import { SyncEngine } from '../engine';
import { NetMonitor } from '../net';
import { MemoryAdapter } from '../storage/memory';
import { SqliteAdapter, type SqlBridge } from '../storage/sqlite';
import type { OutboxOp, PullChange } from '../types';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

test('o talão da empresa A nunca se lê com a chave da empresa B', () => {
  assert.notEqual(readCacheKey('/fiscal/receipt-info', 'LOJA-A'), readCacheKey('/fiscal/receipt-info', 'LOJA-B'));
  assert.equal(readCacheKey('/x', ' Loja-A '), readCacheKey('/x', 'loja-a'), 'maiúsculas não criam outra empresa');
  assert.equal(companyKey('turno.local', null), 'turno.local', 'sem empresa vale a chave de sempre');
});

test('a venda feita em A não é de B; a venda antiga é de quem usava o aparelho', () => {
  assert.equal(belongsTo({ company: 'a' }, 'B', null), false);
  assert.equal(belongsTo({ company: 'a' }, 'A', null), true);
  assert.equal(belongsTo({}, 'b', 'a'), false, 'sem marca → do dono antigo');
  assert.equal(belongsTo({}, 'a', 'a'), true);
  assert.equal(belongsTo({}, 'b', null), true, 'dono desconhecido → nada fica preso');
});

test('o dono dos dados antigos fixa-se uma vez e não muda quando entra outra empresa', () => {
  const s = memory();
  s.setItem('ultima', 'Loja-A');
  const scope = createCompanyScope({ store: () => s, ownerKey: 'dono', hints: [(x) => x.getItem('ultima')] });
  assert.equal(scope.legacyOwner(), 'loja-a');
  s.setItem('ultima', 'loja-b');
  scope.setSource(() => 'loja-b');
  assert.equal(scope.current(), 'loja-b');
  assert.equal(scope.legacyOwner(), 'loja-a');
  assert.equal(scope.owns({}), false);
  assert.equal(scope.owns({}, 'loja-a'), true, 'com a credencial de A, sobe');
});

test('localStorage bloqueado ou estragado não rebenta a app', () => {
  const bad = createCompanyScope({ store: () => { throw new Error('bloqueado'); }, ownerKey: 'd', hints: [(x) => x.getItem('u')] });
  assert.equal(bad.current(), null);
  assert.equal(bad.owns({ company: 'a' }), true);
  const s = memory(); s.setItem('ndombaxi.durable.k', '{estragado');
  assert.equal(deviceIdentityHint('k')(s), null);
  s.setItem('ndombaxi.durable.k', '{"companyCode":"A1"}');
  assert.equal(deviceIdentityHint('k')(s), 'A1');
});

function engineFor(company: string, storage: MemoryAdapter, sent: string[], since: (string | null)[], legacyOwner: string | null = null) {
  const change: PullChange = { entity: 'store', id: `loja-de-${company}`, data: {}, version: 1, updatedAt: '2026-12-22T00:00:00Z', deleted: false } as PullChange;
  return new SyncEngine({
    storage, entities: ['store'], company, legacyOwner,
    net: new NetMonitor({ healthUrl: 'http://x/health', fetchImpl: (async () => new Response('ok')) as typeof fetch }),
    transport: {
      push: async (ops: OutboxOp[]) => { sent.push(...ops.map((o) => `${company}:${String((o.payload as { n: string }).n)}`)); return { results: ops.map((o) => ({ opId: o.opId, status: 'applied' as const })) }; },
      pull: async (q: { since: string | null }) => { since.push(q.since); return { changes: [change], cursor: `cursor-${company}`, hasMore: false }; },
    } as never,
  });
}

test('o que ficou por subir em A não sobe com a sessão de B, e sobe quando A volta', async () => {
  const storage = new MemoryAdapter(); const sent: string[] = []; const since: (string | null)[] = [];
  const a = engineFor('a', storage, sent, since);
  await storage.open();
  await a.enqueue({ entity: 'customer', op: 'create', payload: { n: 'cliente-A' } }); // motor parado = sem rede
  const b = engineFor('b', storage, sent, since);
  await b.start(); await b.enqueue({ entity: 'customer', op: 'create', payload: { n: 'cliente-B' } });
  await b.sync();
  assert.deepEqual(sent, ['b:cliente-B']);
  assert.equal(b.getStatus().pending, 0, 'o aviso «a enviar» não fica aceso por causa de A');
  await b.stop();
  const a2 = engineFor('a', storage, sent, since);
  await a2.start(); await a2.sync(); await a2.stop();
  assert.deepEqual(sent, ['b:cliente-B', 'a:cliente-A']);
});

test('ao entrar outra empresa a cópia recomeça do zero, sem o cursor nem os registos da anterior', async () => {
  const storage = new MemoryAdapter(); const since: (string | null)[] = [];
  for (const c of ['a', 'a', 'b']) { const e = engineFor(c, storage, [], since); await e.start(); await e.sync(); await e.stop(); }
  assert.equal(since[0], null);
  assert.ok(since.includes('cursor-a'), 'a mesma empresa continua de onde ia');
  assert.equal(since[since.lastIndexOf('cursor-a') + 1], null, 'B começa sem cursor');
  assert.deepEqual((await storage.entityList('store')).map((r) => r.id), ['loja-de-b']);
});

test('SQLite: a empresa guarda-se sem mudar a tabela e as operações antigas continuam a ler-se', async () => {
  const rows: Record<string, unknown>[] = [];
  const cols = ['opId', 'seq', 'entity', 'op', 'localId', 'payload', 'baseVersion', 'createdAt', 'attempts', 'nextAttemptAt', 'status', 'lastError', 'lastErrorCode'];
  const sql: SqlBridge = {
    query: (async () => rows) as SqlBridge['query'], batch: async () => undefined,
    exec: async (q, p = []) => { if (/INSERT INTO outbox/.test(q)) rows.push(Object.fromEntries(cols.map((c, i) => [c, p[i]]))); },
  };
  const s = new SqliteAdapter(sql); await s.open();
  const op = { opId: '1', seq: 1, entity: 'customer', op: 'create', localId: 'l', payload: { nome: 'Ana' }, baseVersion: null, createdAt: 'x', attempts: 0, nextAttemptAt: 0, status: 'PENDING' } as OutboxOp;
  await s.outboxAppend({ ...op, company: 'a' }); await s.outboxAppend({ ...op, opId: '2' });
  const [nova, antiga] = await s.outboxAll();
  assert.equal(nova.company, 'a'); assert.deepEqual(nova.payload, { nome: 'Ana' });
  assert.equal(antiga.company, undefined); assert.deepEqual(antiga.payload, { nome: 'Ana' });
});
