import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueDay, localIso } from '../../format';

/* Datas da caixa: o dia é o do relógio da loja, nunca o de Londres. */
process.env.TZ = 'Africa/Luanda';

test('à meia-noite e meia em Luanda já é o dia novo (em UTC ainda era o anterior)', () => {
  const d = new Date('2026-12-22T23:30:00Z');
  assert.equal(d.toISOString().slice(0, 10), '2026-12-22');
  assert.equal(localIso(d), '2026-12-23');
});

test('2.ª via: o documento leva a data em que foi emitido, não a de hoje', () => {
  assert.equal(issueDay('2026-01-05T10:15:00.000Z'), '2026-01-05');
  assert.equal(issueDay('2026-01-04T23:30:00.000Z'), '2026-01-05');
  assert.equal(issueDay('2026-01-05'), '2026-01-05');
});

test('sem data (venda de agora) ou com data estragada usa o dia de hoje', () => {
  assert.equal(issueDay(), localIso());
  assert.equal(issueDay('não é data'), localIso());
});
