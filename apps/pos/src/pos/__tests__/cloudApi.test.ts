import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOUD_APIS, pickCloudApi } from '../../cloudApi';

const [RENDER, RAILWAY, PROXY] = CLOUD_APIS;
const ok = (project = 'P1') => ({ ok: true, project });
const down = { ok: false, project: null };

test('ordem: Render preferido, Railway, ponte do site', () => {
  assert.match(RENDER, /onrender\.com$/);
  assert.match(RAILWAY, /railway\.app$/);
  assert.match(PROXY, /\/papi$/);
});

test('Render suspenso → Railway', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: ok(), [PROXY]: ok() }, null), RAILWAY);
});

test('Render de volta e do MESMO projeto → Render (automático)', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('P1'), [RAILWAY]: ok('P1'), [PROXY]: ok('P1') }, null), RENDER);
});

test('Render de OUTRO projeto nunca é usado', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('OUTRO'), [RAILWAY]: ok('P1'), [PROXY]: ok('P1') }, null), RAILWAY);
});

test('aparelho antigo (certificado do Railway/Render recusado) → ponte do site', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: down, [PROXY]: ok() }, null), PROXY);
});

test('Railway em baixo mas Render conhecido do projeto → Render', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('P1'), [RAILWAY]: down, [PROXY]: down }, 'P1'), RENDER);
});

test('Railway em baixo, Render sem referência → ponte (nunca um servidor desconhecido)', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('P1'), [RAILWAY]: down, [PROXY]: ok('P1') }, null), PROXY);
});

test('tudo em baixo → nenhum (fica no atual)', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: down, [PROXY]: down }, 'P1'), null);
});
