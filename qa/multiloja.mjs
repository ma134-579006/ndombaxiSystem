/**
 * QA — MULTI-LOJA e MULTI-CAIXA (API local + Postgres de teste, nunca produção).
 *
 * Empresa de QA: lojas SUP1, SUP2, SUP3 (cada uma com 2 caixas), gerente da SUP1,
 * gestor regional e administrador. Verifica, com dados reais na base:
 *   ML-LOGIN  o login do caixa leva a loja certa (SUP1 / SUP2)
 *   ML-TURNO  o turno fica com a loja do funcionário e o nome do caixa (aparelho)
 *   ML-VENDA  a venda fica na loja do funcionário
 *   ML-HIST   histórico e 2.ª via: um caixa NÃO vê vendas de outra loja
 *   ML-TURNOS histórico de turnos do gerente: só a sua loja
 *   ML-STOCK  /erp/stock e /erp/stock/low: só a loja do funcionário
 *   ML-TROCA  trocar de loja: sem PIN recusa; PIN de gerente de OUTRA loja recusa;
 *             PIN do gerente da loja de destino aceita; com turno aberto recusa;
 *             a sessão nova passa a ver só a loja nova; admin troca sem PIN.
 * Uso: node qa/multiloja.mjs     Saída: qa/out/multiloja.json
 */
import fs from 'node:fs';
import { call, ok, db, uuid, Report, jwtPayload } from './lib.mjs';

const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const R = new Report('multiloja');
const ST = S.stores;
const mail = (n) => `${n}@grupo-kwanza.qa.test`;

async function staff(nick) {
  const u = S.users[mail(nick)];
  const r = await ok('POST', '/auth/login/staff', { body: { email: mail(nick), pin: u.pin } });
  return { token: r.accessToken, jwt: jwtPayload(r.accessToken), user: u };
}

async function fecharTurno(t) {
  const cur = await call('GET', '/cashbox/session/current', { token: t });
  if (cur.body && cur.body.id) await call('POST', '/cashbox/session/close', { token: t, body: { countedCash: Number(cur.body.opening_float ?? 0) } });
}

async function main() {
  const c = await db(S.A.schema);
  const admin = await ok('POST', '/auth/login', { body: { email: mail('admin'), password: S.pass } });
  const A = admin.tokens?.accessToken ?? admin.accessToken;

  // Estado inicial conhecido: caixa2 na SUP2 (um teste anterior pode tê-lo trocado).
  await c.query('UPDATE users SET store_id = $1 WHERE email = $2', [ST.SUP2, mail('caixa2')]);

  const cx1 = await staff('caixa1');   // SUP1
  const cx2 = await staff('caixa2');   // SUP2
  R.check('ML-LOGIN-1', 'caixa1 entra com a loja SUP1', cx1.jwt.storeId === ST.SUP1, cx1.jwt.storeName);
  R.check('ML-LOGIN-2', 'caixa2 entra com a loja SUP2', cx2.jwt.storeId === ST.SUP2, cx2.jwt.storeName);

  // ── Aparelhos (caixas) ──
  const dev1 = `qa-ml-${uuid()}`;
  await ok('POST', '/devices/register', { token: cx1.token, body: { deviceKey: dev1, platform: 'web', name: 'SUP1 - Caixa 2 (QA)' } }).catch(() => null);
  await c.query('UPDATE devices SET name = $1 WHERE device_key = $2', ['SUP1 - Caixa 2 (QA)', dev1]);

  // ── Turnos ──
  await fecharTurno(cx1.token); await fecharTurno(cx2.token);
  const o1 = await call('POST', '/cashbox/session/open', { token: cx1.token, body: { openingFloat: 1000, deviceKey: dev1, storeId: ST.SUP3 } });
  const o2 = await call('POST', '/cashbox/session/open', { token: cx2.token, body: { openingFloat: 500 } });
  const s1 = (await c.query('SELECT store_id, register_code FROM cash_sessions WHERE id = $1', [o1.body?.id])).rows[0];
  const s2 = (await c.query('SELECT store_id FROM cash_sessions WHERE id = $1', [o2.body?.id])).rows[0];
  R.check('ML-TURNO-1', 'turno do caixa1 fica na SUP1 (mesmo pedindo outra loja)', s1?.store_id === ST.SUP1, JSON.stringify(s1));
  R.check('ML-TURNO-2', 'turno do caixa1 guarda o nome do caixa (aparelho)', s1?.register_code === 'SUP1 - Caixa 2 (QA)', s1?.register_code);
  R.check('ML-TURNO-3', 'turno do caixa2 fica na SUP2', s2?.store_id === ST.SUP2, JSON.stringify(s2));

  // ── Vendas em cada loja ──
  const prod = S.products[0];
  const v1 = await call('POST', '/pos/invoices', { token: cx1.token, body: { lines: [{ productCode: prod.code, quantity: 1 }], paymentType: 'CASH', tendered: 1e7, clientOpId: uuid(), deviceKey: dev1 } });
  const v2 = await call('POST', '/pos/invoices', { token: cx2.token, body: { lines: [{ productCode: prod.code, quantity: 1 }], paymentType: 'CASH', tendered: 1e7, clientOpId: uuid() } });
  R.check('ML-VENDA-0', 'as duas vendas são emitidas', v1.status < 300 && v2.status < 300, `${v1.status} ${v2.status} ${JSON.stringify(v1.body).slice(0, 120)}`);
  const iv1 = (await c.query('SELECT store_id FROM invoices WHERE id = $1', [v1.body?.id])).rows[0];
  const iv2 = (await c.query('SELECT store_id FROM invoices WHERE id = $1', [v2.body?.id])).rows[0];
  R.check('ML-VENDA-1', 'venda do caixa1 fica na SUP1', iv1?.store_id === ST.SUP1);
  R.check('ML-VENDA-2', 'venda do caixa2 fica na SUP2', iv2?.store_id === ST.SUP2);

  // ── Histórico e 2.ª via ──
  const hoje = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10); // o dia é o de Luanda (UTC+1)
  const h1 = await ok('GET', `/pos/invoices?from=${hoje}&to=${hoje}`, { token: cx1.token });
  const h2 = await ok('GET', `/pos/invoices?from=${hoje}&to=${hoje}`, { token: cx2.token });
  const hA = await ok('GET', `/pos/invoices?from=${hoje}&to=${hoje}`, { token: A });
  const ids = (l) => new Set(l.map((x) => x.id));
  R.check('ML-HIST-1', 'caixa1 vê a sua venda e NÃO a da SUP2', ids(h1).has(v1.body?.id) && !ids(h1).has(v2.body?.id), `${h1.length} vendas`);
  R.check('ML-HIST-2', 'caixa2 vê a sua venda e NÃO a da SUP1', ids(h2).has(v2.body?.id) && !ids(h2).has(v1.body?.id), `${h2.length} vendas`);
  R.check('ML-HIST-3', 'administrador vê as duas lojas', ids(hA).has(v1.body?.id) && ids(hA).has(v2.body?.id));
  const lojasNoHist = (await c.query(`SELECT DISTINCT COALESCE(store_id::text,'-') s FROM invoices WHERE id = ANY($1::uuid[])`, [h1.map((x) => x.id)])).rows.map((r) => r.s);
  R.check('ML-HIST-4', 'todo o histórico do caixa1 é da SUP1', lojasNoHist.every((s) => s === ST.SUP1 || s === '-'), lojasNoHist.join(','));
  const det = await call('GET', `/pos/invoices/${v2.body?.id}`, { token: cx1.token });
  R.check('ML-HIST-5', '2.ª via de uma venda da SUP2 é recusada ao caixa1', det.status >= 400, det.status);
  const detOk = await call('GET', `/pos/invoices/${v1.body?.id}`, { token: cx1.token });
  R.check('ML-HIST-6', '2.ª via da própria venda funciona', detOk.status === 200, detOk.status);

  // ── Turnos (gerente da SUP1) ──
  const ger = await staff('gerente-sup1');
  const ts = await ok('GET', '/cashbox/sessions', { token: ger.token });
  R.check('ML-TURNOS-1', 'gerente da SUP1 vê o turno do caixa1 e NÃO o do caixa2', ts.some((t) => t.id === o1.body?.id) && !ts.some((t) => t.id === o2.body?.id), `${ts.length} turnos`);

  // ── Stock ──
  const sk = await ok('GET', '/erp/stock', { token: cx1.token });
  R.check('ML-STOCK-1', '/erp/stock do caixa1 só tem a SUP1', sk.length > 0 && sk.every((r) => r.warehouse_id === ST.SUP1), `${sk.length} linhas`);
  const skA = await ok('GET', '/erp/stock', { token: A });
  R.check('ML-STOCK-2', '/erp/stock do administrador tem várias lojas', new Set(skA.map((r) => r.warehouse_id)).size > 1);
  const low = await ok('GET', '/erp/stock/low', { token: cx2.token });
  R.check('ML-STOCK-3', '/erp/stock/low do caixa2 só tem a SUP2', low.every((r) => r.warehouse_id === ST.SUP2), `${low.length} linhas`);

  // ── Trocar de loja ──
  const ms = await ok('GET', '/auth/my-stores', { token: cx2.token });
  R.check('ML-TROCA-0', 'lista de lojas com a loja actual', ms.current === ST.SUP2 && ms.stores.length >= 3 && ms.canSwitchFreely === false, `${ms.stores.length} lojas`);
  const comTurno = await call('POST', '/auth/switch-store', { token: cx2.token, body: { storeId: ST.SUP1, approvalPin: ger.user.pin } });
  R.check('ML-TROCA-1', 'com o turno aberto não troca', comTurno.status === 400, `${comTurno.status} ${comTurno.body?.message}`);
  await fecharTurno(cx2.token);
  const semPin = await call('POST', '/auth/switch-store', { token: cx2.token, body: { storeId: ST.SUP1 } });
  R.check('ML-TROCA-2', 'sem PIN de gerente não troca', semPin.status === 403, semPin.status);
  const pinErrado = await call('POST', '/auth/switch-store', { token: cx2.token, body: { storeId: ST.SUP3, approvalPin: ger.user.pin } });
  R.check('ML-TROCA-3', 'PIN do gerente da SUP1 não autoriza ir para a SUP3', pinErrado.status === 403, pinErrado.status);
  const outroCaixa = await call('POST', '/auth/switch-store', { token: cx2.token, body: { storeId: ST.SUP1, approvalPin: S.users[mail('caixa7')].pin } });
  R.check('ML-TROCA-4', 'PIN de outro CAIXA não autoriza', outroCaixa.status === 403, outroCaixa.status);
  const troca = await call('POST', '/auth/switch-store', { token: cx2.token, body: { storeId: ST.SUP1, approvalPin: ger.user.pin } });
  const nj = troca.body?.accessToken ? jwtPayload(troca.body.accessToken) : {};
  R.check('ML-TROCA-5', 'PIN do gerente da SUP1 deixa o caixa2 ir para a SUP1', troca.status === 200 && nj.storeId === ST.SUP1, `${troca.status} ${troca.body?.storeName} aprovado por ${troca.body?.approvedBy}`);
  const gravado = (await c.query('SELECT store_id FROM users WHERE email = $1', [mail('caixa2')])).rows[0]?.store_id;
  R.check('ML-TROCA-6', 'a loja nova fica gravada no funcionário', gravado === ST.SUP1);
  const audit = (await c.query(`SELECT count(*)::int n FROM nexus_public.audit_logs WHERE action = 'STORE_SWITCH' AND "entityId" = $1`, [cx2.user.id]).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n;
  R.check('ML-TROCA-7', 'troca registada na auditoria', audit > 0, `registos: ${audit}`);
  const hNovo = await ok('GET', `/pos/invoices?from=${hoje}&to=${hoje}`, { token: troca.body.accessToken });
  R.check('ML-TROCA-8', 'com a sessão nova vê as vendas da SUP1 e já não as da SUP2', ids(hNovo).has(v1.body?.id) && !ids(hNovo).has(v2.body?.id));
  const skNovo = await ok('GET', '/erp/stock', { token: troca.body.accessToken });
  R.check('ML-TROCA-9', 'com a sessão nova o stock é o da SUP1', skNovo.every((r) => r.warehouse_id === ST.SUP1));
  const relog = await staff('caixa2');
  R.check('ML-TROCA-10', 'no próximo login continua na SUP1', relog.jwt.storeId === ST.SUP1, relog.jwt.storeName);
  const adm = await call('POST', '/auth/switch-store', { token: (await staff('gestor')).token, body: { storeId: ST.SUP3 } });
  R.check('ML-TROCA-11', 'gestor regional troca sem PIN', adm.status === 200, `${adm.status} ${adm.body?.storeName}`);
  const inv = await call('POST', '/auth/switch-store', { token: cx1.token, body: { storeId: uuid() } });
  R.check('ML-TROCA-12', 'loja inexistente é recusada', inv.status === 400, inv.status);

  // Repor: caixa2 volta à SUP2, gestor sem loja; fecha o turno do caixa1.
  await c.query('UPDATE users SET store_id = $1 WHERE email = $2', [ST.SUP2, mail('caixa2')]);
  await c.query('UPDATE users SET store_id = NULL WHERE email = $1', [mail('gestor')]);
  await fecharTurno(cx1.token);
  await c.end();
  const sum = R.summary();
  fs.mkdirSync('qa/out', { recursive: true });
  fs.writeFileSync('qa/out/multiloja.json', JSON.stringify(sum, null, 2));
  console.log(`\n${sum.passed}/${sum.total} PASS`);
  if (sum.failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
