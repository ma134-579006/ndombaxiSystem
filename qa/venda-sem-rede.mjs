/**
 * QA — VENDA SEM INTERNET QUE SOBE COM A SESSÃO DE OUTRA PESSOA (API e base locais, nunca produção).
 *
 * A caixa diz quem vendeu. Prova-se que a venda fica em nome dessa pessoa e que indicar o nome de um
 * colega não serve para lhe pôr dinheiro em falta, fechar-lhe o turno ou fugir às regras:
 *   SR-NOME   a venda fica em nome de quem a fez e a auditoria diz quem a enviou
 *   SR-CAIXA  o dinheiro só entra no turno do colega se esse turno foi aberto na mesma caixa
 *   SR-TURNO  a partir de outra caixa ninguém fecha o turno do colega nem lhe tira dinheiro
 *   SR-LOJA   nome de alguém de outra loja, de quem não vende ou inventado: recusado e escrito na auditoria
 *   SR-CONTA  no fim, o turno do colega bate certo ao cêntimo
 * Uso: node qa/venda-sem-rede.mjs     Saída: qa/out/venda-sem-rede.json
 */
import fs from 'node:fs';
import { call, ok, db, uuid, Report, round2 } from './lib.mjs';

const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const R = new Report('venda-sem-rede');
const mail = (n) => `${n}@grupo-kwanza.qa.test`;
const j = (v) => JSON.stringify(v ?? null).slice(0, 220);

async function staff(nick) {
  const u = S.users[mail(nick)];
  const r = await ok('POST', '/auth/login/staff', { body: { email: mail(nick), pin: u.pin } });
  return { token: r.accessToken, id: u.id, name: u.name ?? nick };
}
async function fechar(t) {
  const cur = await call('GET', '/cashbox/session/current', { token: t });
  if (cur.body?.id) await call('POST', '/cashbox/session/close', { token: t, body: { countedCash: Number(cur.body.opening_float ?? 0) } });
}

async function main() {
  const c = await db(S.A.schema);
  const um = async (sql, v) => (await c.query(sql, v)).rows[0];
  // João (caixa1) e a Maria (caixa7) são da mesma loja; o caixa2 é de outra; o contabilista não vende.
  const joao = await staff('caixa1'), maria = await staff('caixa7'), outra = await staff('caixa2'), gerente = await staff('gerente-sup1');
  const contabilista = S.users[mail('contabilista')], prod = S.products[0].code, caixaA = `qa-sr-a-${uuid()}`, caixaB = `qa-sr-b-${uuid()}`;
  for (const x of [joao, maria, outra, gerente]) await fechar(x.token);
  const turnoJoao = (await ok('POST', '/cashbox/session/open', { token: joao.token, body: { openingFloat: 1000, deviceKey: caixaA } })).id;
  const turnoMaria = (await ok('POST', '/cashbox/session/open', { token: maria.token, body: { openingFloat: 500, deviceKey: caixaB } })).id;

  /** Uma venda da fila, enviada por `quem` a dizer que foi `operatorId`. */
  const vender = async (quem, extra) => {
    const r = await call('POST', '/pos/invoices', { token: quem.token, body: { lines: [{ productCode: prod, quantity: 1 }], paymentType: 'CASH', tendered: 1e7, offline: true, clientOpId: uuid(), ...extra } });
    if (r.status >= 300) return { status: r.status, body: r.body };
    const f = await um('SELECT i.cashier_id, u.name FROM invoices i LEFT JOIN users u ON u.id = i.cashier_id WHERE i.id = $1', [r.body.id]);
    const m = await um(`SELECT session_id, amount FROM cash_movements WHERE reference_id = $1 AND type = 'SALE'`, [r.body.id]);
    const a = await um(`SELECT actor_id, details FROM tenant_audit_log WHERE action = 'SALE_EMITTED' AND entity_id = $1`, [r.body.id]);
    return { status: r.status, vendedor: f?.cashier_id, nome: f?.name, turno: m?.session_id ?? null, valor: Number(m?.amount ?? 0), aud: a?.details ?? {}, actor: a?.actor_id };
  };
  /** Uma operação de turno da fila. */
  const turno = async (quem, op, payload, entity = 'cashSession') => {
    const r = await call('POST', '/sync/push', { token: quem.token, body: { ops: [{ opId: uuid(), seq: 1, entity, op, localId: uuid(), createdAt: new Date().toISOString(), payload }] } });
    return r.body?.results?.[0] ?? { status: r.status, message: j(r.body) };
  };
  let noTurnoDoJoao = 0;

  const a1 = await vender(maria, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaA });
  noTurnoDoJoao += a1.valor;
  R.check('SR-NOME-1', 'a venda do João, enviada com a sessão da Maria, fica em nome do João', a1.vendedor === joao.id && a1.actor === joao.id, j(a1));
  R.check('SR-NOME-2', 'a auditoria diz que foi a Maria que a enviou', a1.aud.syncedById === maria.id && !!a1.aud.syncedBy, j(a1.aud));
  R.check('SR-CAIXA-1', 'na mesma caixa, o dinheiro entra no turno do João', a1.turno === turnoJoao && a1.valor > 0, j(a1));

  const a2 = await vender(maria, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaB });
  R.check('SR-CAIXA-2', 'de outra caixa, o dinheiro não vai para a gaveta do João: fica no turno de quem enviou', a2.status < 300 && a2.turno === turnoMaria, j(a2));
  const a3 = await vender(maria, { operatorId: joao.id, shiftOperatorId: joao.id });
  R.check('SR-CAIXA-3', 'sem dizer de que caixa vem, também não', a3.status < 300 && a3.turno === turnoMaria, j(a3));
  const a4 = await vender(maria, { shiftOperatorId: joao.id, deviceKey: caixaB });
  R.check('SR-CAIXA-4', 'uma venda da própria Maria entra no turno dela', a4.vendedor === maria.id && a4.turno === turnoMaria && !a4.aud.syncedBy, j(a4));
  const a5 = await vender(gerente, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaA });
  noTurnoDoJoao += a5.valor;
  R.check('SR-NOME-3', 'enviada com a sessão do gerente, continua em nome do João e no turno dele', a5.vendedor === joao.id && a5.turno === turnoJoao && a5.aud.syncedById === gerente.id, j(a5));

  const f1 = await turno(maria, 'update', { countedCash: 0, operatorId: joao.id, deviceKey: caixaB });
  const f2 = await turno(maria, 'update', { countedCash: 0, operatorId: joao.id });
  const aberto = (await um('SELECT status FROM cash_sessions WHERE id = $1', [turnoJoao])).status;
  R.check('SR-TURNO-1', 'a partir de outra caixa a Maria não fecha o turno do João', f1.status === 'rejected' && f2.status === 'rejected' && aberto === 'OPEN', j([f1, f2, aberto]));
  const s1 = await turno(maria, 'create', { type: 'CASH_OUT', amount: 300, reference: 'QA', operatorId: joao.id, deviceKey: caixaB }, 'cashMovement');
  R.check('SR-TURNO-2', 'nem regista uma sangria em nome dele', s1.status === 'rejected' && !(await um(`SELECT 1 FROM cash_movements WHERE session_id = $1 AND type = 'CASH_OUT'`, [turnoJoao])), j(s1));
  const s2 = await turno(maria, 'create', { type: 'CASH_IN', amount: 250, reference: 'QA reforço', operatorId: joao.id, deviceKey: caixaA }, 'cashMovement');
  const am = await um(`SELECT actor_id, details FROM tenant_audit_log WHERE action = 'CASH_IN' AND entity_id = $1`, [s2.serverId]);
  noTurnoDoJoao += s2.status === 'applied' ? 250 : 0;
  R.check('SR-TURNO-3', 'um reforço feito na caixa do João fica em nome dele, com quem o enviou', s2.status === 'applied' && am?.actor_id === joao.id && am?.details?.syncedById === maria.id, j([s2.status, am]));

  const l1 = await vender(outra, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaA });
  R.check('SR-LOJA-1', 'quem é de outra loja não vende em nome do João: fica em nome de quem enviou e na auditoria', l1.vendedor === outra.id && l1.turno === null && !!l1.aud.operatorRefused && !l1.aud.syncedBy, j(l1));
  const l4 = await vender(outra, { shiftOperatorId: joao.id, deviceKey: caixaA });
  R.check('SR-LOJA-4', 'nem põe dinheiro no turno dele, mesmo sabendo qual é a caixa', l4.vendedor === outra.id && l4.turno === null, j(l4));
  const l2 = await vender(maria, { operatorId: contabilista.id, deviceKey: caixaB });
  R.check('SR-LOJA-2', 'nem em nome de quem não pode usar a caixa', l2.vendedor === maria.id && !!l2.aud.operatorRefused, j(l2));
  const falso = uuid(), l3 = await vender(maria, { operatorId: falso, deviceKey: caixaB });
  R.check('SR-LOJA-3', 'nem em nome de alguém que não existe', l3.vendedor === maria.id && l3.aud.operatorRefused === falso, j(l3));

  const fim = await call('POST', '/cashbox/session/close', { token: joao.token, body: { countedCash: round2(1000 + noTurnoDoJoao) } });
  R.check('SR-CONTA-1', 'o turno do João fecha certo ao cêntimo, só com o que passou pela caixa dele', fim.status < 300 && Number(fim.body?.difference) === 0, j({ st: fim.status, esperado: fim.body?.expected, contado: fim.body?.counted, dif: fim.body?.difference }));
  const reaberto = await turno(maria, 'create', { openingFloat: 700, operatorId: joao.id, deviceKey: caixaA });
  const novo = await um(`SELECT id, opened_by, store_id, (SELECT details FROM tenant_audit_log a WHERE a.action = 'SHIFT_OPEN' AND a.entity_id = s.id::text) AS aud FROM cash_sessions s WHERE opened_by = $1 AND status = 'OPEN'`, [joao.id]);
  R.check('SR-TURNO-4', 'o turno aberto pelo João sem internet fica em nome dele, na loja dele, com a caixa e quem o enviou', reaberto.status === 'applied' && novo?.store_id === S.stores.SUP1 && novo.aud?.deviceKey === caixaA && novo.aud?.syncedById === maria.id, j([reaberto.status, novo]));
  const fecho = await turno(maria, 'update', { countedCash: 700, operatorId: joao.id, deviceKey: caixaA });
  R.check('SR-TURNO-5', 'e fecha-se pela fila da mesma caixa', fecho.status === 'applied', j(fecho.status));

  // Um turno sem a caixa escrita (aberto por um programa antigo) não serve de porta: o dinheiro fica com quem enviou.
  const semCaixa = (await ok('POST', '/cashbox/session/open', { token: joao.token, body: { openingFloat: 100 } })).id;
  await c.query(`UPDATE cash_sessions SET opened_at = '2027-01-02T09:00:00+01:00' WHERE id = $1`, [semCaixa]);
  const a6 = await vender(maria, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaB }), a7 = await vender(maria, { operatorId: joao.id, shiftOperatorId: joao.id, deviceKey: caixaA });
  R.check('SR-CAIXA-5', 'um turno sem a caixa escrita não recebe dinheiro enviado por outra pessoa', a6.turno === turnoMaria && a7.turno === turnoMaria, j([a6.turno, a7.turno]));

  for (const x of [joao, maria, outra, gerente]) await fechar(x.token);
  await c.end();
  const sum = R.summary();
  fs.mkdirSync('qa/out', { recursive: true });
  fs.writeFileSync('qa/out/venda-sem-rede.json', JSON.stringify(sum, null, 2));
  console.log(`\n${sum.passed}/${sum.total} PASS`);
  if (sum.failed) process.exit(1);
}
main().catch((e) => { console.error('FAIL ', e?.message ?? e); process.exit(1); });
