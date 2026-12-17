import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOUD_APIS, pickCloudApi } from '../../cloudApi';

const [RENDER, RAILWAY, PROXY] = CLOUD_APIS;
const ok = (project = 'P1') => ({ ok: true, project });
const down = { ok: false, project: null };

test('ordem: Render principal, Railway, ponte do site', () => {
  assert.match(RENDER, /onrender\.com$/);
  assert.match(RAILWAY, /railway\.app$/);
  assert.match(PROXY, /\/papi$/);
});

test('Render ativo → Render', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('P1'), [RAILWAY]: ok('P1'), [PROXY]: ok('P1') }, null), RENDER);
});

test('Render em baixo e Railway do projeto conhecido → Railway', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: ok('P1'), [PROXY]: ok('P1') }, 'P1'), RAILWAY);
});

test('Railway de OUTRO projeto (endereço reaproveitado) nunca é usado', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: ok('OUTRO'), [PROXY]: down }, 'P1'), null);
});

test('Render em baixo, sem referência → ponte (nunca um servidor desconhecido)', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: ok('P1'), [PROXY]: ok('P1') }, null), PROXY);
});

test('aparelho antigo (certificado do Railway/Render recusado) → ponte do site', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: down, [PROXY]: ok() }, null), PROXY);
});

test('Railway desligado (fim da conta) → Render continua', () => {
  assert.equal(pickCloudApi({ [RENDER]: ok('P1'), [RAILWAY]: down, [PROXY]: down }, null), RENDER);
});

test('tudo em baixo → nenhum (fica no atual)', () => {
  assert.equal(pickCloudApi({ [RENDER]: down, [RAILWAY]: down, [PROXY]: down }, 'P1'), null);
});
