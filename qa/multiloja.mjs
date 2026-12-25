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
 *   ML-EQUIPA quem atende ou gere uma loja tem de ter a sua; não muda com o turno aberto
 *   ML-VARIAS várias lojas por pessoa (escolhe ao entrar, sem PIN nas suas) e transferência com histórico
 *   ML-PROD   cada caixa só mostra (e só vende) os produtos da sua loja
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

/** PRODUTOS POR LOJA: o que a caixa de uma loja mostra não é o catálogo da empresa inteira. */
async function produtosPorLoja({ c, A, cx1, cx2 }) {
  const pre = `ML${Date.now().toString().slice(-7)}`;
  const novo = async (n, over = {}, token = A) => (await ok('POST', '/pos/products', { token, body: { code: `${pre}${n}`, name: `Multiloja ${pre} ${n}`, ivaCode: 'NOR', unitPrice: 1000, costPrice: 500, stockQty: 0, ...over } }));
  const entra = (p, loja, q) => ok('POST', '/erp/stock/entry', { token: A, body: { productId: p.id, warehouseId: loja, quantity: q, unitCost: 500 } });
  const ve = async (cx, p) => {
    const lista = await ok('GET', `/pos/products?limit=20&caixa=1&q=${pre}`, { token: cx.token });
    const porId = await ok('GET', `/pos/products/by-ids?ids=${p.id}`, { token: cx.token });
    const noTexto = lista.some((x) => x.id === p.id);
    if (noTexto !== porId.some((x) => x.id === p.id)) throw new Error('a pesquisa e a procura por id não concordam');
    return noTexto;
  };
  const vende = (cx, p) => call('POST', '/pos/invoices', { token: cx.token, body: { lines: [{ productCode: p.code, quantity: 1 }], paymentType: 'CASH', tendered: 1e6, clientOpId: uuid() } });
  const par = async (p) => `${(await ve(cx1, p)) ? 'SUP1' : '-'} ${(await ve(cx2, p)) ? 'SUP2' : '-'}`;
  const semStock = (on) => ok('PATCH', '/site/settings', { token: A, body: { allowSellWithoutStock: on } });
  const partilha = (body, token = A) => call('PATCH', '/site/settings', { token, body });
  await semStock(false); await partilha({ shareProducts: false, shareStock: false });
  // Produto de antes de haver loja escolhida (é o que as empresas que já existiam têm).
  const antigo = async (n, over) => { const p = await novo(n, over); await c.query('UPDATE products SET store_ids = NULL WHERE id = $1', [p.id]); return p; };

  // Pelo stock: só onde o produto já teve unidades.
  const y = await antigo('Y');
  R.check('ML-PROD-1', 'sem stock em loja nenhuma aparece nas duas (ainda não se sabe de quem é)', (await par(y)) === 'SUP1 SUP2', await par(y));
  await entra(y, ST.SUP2, 3);
  R.check('ML-PROD-2', 'com stock só na SUP2 não aparece na caixa da SUP1', (await par(y)) === '- SUP2', await par(y));
  await ok('POST', '/erp/stock/transfer', { token: A, body: { productId: y.id, fromStoreId: ST.SUP2, toStoreId: ST.SUP1, quantity: 1 } });
  R.check('ML-PROD-3', 'transferido para a SUP1 passa a aparecer nas duas', (await par(y)) === 'SUP1 SUP2', await par(y));
  const v = await vende(cx1, y);
  R.check('ML-PROD-4', 'vendida a última unidade da SUP1, continua lá (esgotado, não desaparece)', v.status < 300 && (await par(y)) === 'SUP1 SUP2', `${v.status} ${await par(y)}`);
  const pt = await novo('P', { sharedStock: true, stockQty: 5 });
  R.check('ML-PROD-5', 'stock partilhado aparece em todas', (await par(pt)) === 'SUP1 SUP2', await par(pt));

  // Vender sem stock não mistura as lojas; partilhar produtos sim.
  const z = await antigo('Z'); await entra(z, ST.SUP2, 3);
  await semStock(true);
  R.check('ML-PARTILHA-1', 'vender sem stock não põe os produtos de uma loja na outra', (await par(z)) === '- SUP2', await par(z));
  await partilha({ shareProducts: true });
  R.check('ML-PROD-6', 'com «partilhar produtos» ligado, o que não tem loja aparece em todas', (await par(z)) === 'SUP1 SUP2', await par(z));
  await ok('PATCH', `/pos/products/${z.id}`, { token: A, body: { storeIds: [ST.SUP2] } });
  R.check('ML-PROD-7', 'escolhida a SUP2 na ficha, sai da caixa da SUP1', (await par(z)) === '- SUP2', await par(z));
  const nao = await vende(cx1, z), sim = await vende(cx2, z);
  R.check('ML-PROD-8', 'a SUP1 não o vende, nem por um carrinho antigo; a SUP2 vende', nao.status === 400 && /nesta loja/.test(nao.body?.message ?? '') && sim.status < 300, `${nao.status} ${nao.body?.message} / ${sim.status}`);
  const mem = await ok('GET', `/pos/products/changes?limit=5000&since=${encodeURIComponent(new Date(Date.now() - 600_000).toISOString())}`, { token: cx1.token });
  R.check('ML-PROD-9', 'a memória do aparelho da SUP1 fica a saber que não é dela', mem.items.find((x) => x.id === z.id)?.in_store === false && mem.items.find((x) => x.id === y.id)?.in_store === true);
  const painel = await ok('GET', `/pos/products/all?limit=50&loja=${ST.SUP2}&q=${pre}`, { token: A });
  const semLoja = await ok('GET', `/pos/products/all?limit=50&loja=NONE&q=${pre}`, { token: A });
  R.check('ML-PROD-10', 'o painel filtra por loja e pelos que não têm loja', painel.length === 1 && painel[0].id === z.id && !semLoja.some((x) => x.id === z.id) && semLoja.some((x) => x.id === y.id), `${painel.length} / ${semLoja.length}`);
  await entra(z, ST.SUP1, 2);
  R.check('ML-PROD-11', 'entrada de stock na SUP1: passa a vender-se lá também', (await par(z)) === 'SUP1 SUP2', await par(z));
  await semStock(false);

  // Vários de uma vez, e os que ainda não têm loja.
  const lote = await ok('POST', '/pos/products/stores', { token: A, body: { ids: [y.id, z.id], storeIds: [ST.SUP1] } });
  R.check('ML-PROD-12', 'várias lojas de uma vez: os dois ficam só na SUP1', lote.updated === 2 && (await par(y)) === 'SUP1 -' && (await par(z)) === 'SUP1 -', `${lote.updated} ${await par(y)} ${await par(z)}`);
  const antes = (await c.query('SELECT count(*)::int n FROM products WHERE COALESCE(cardinality(store_ids),0) = 0 AND NOT is_ingredient')).rows[0].n;
  const resto = await ok('POST', '/pos/products/stores', { token: A, body: { unassigned: true, storeIds: [ST.SUP2, ST.SUP1] } });
  const yFicou = (await c.query('SELECT store_ids::text[] AS s FROM products WHERE id = $1', [y.id])).rows[0].s;
  R.check('ML-PROD-13', 'dar loja aos que não têm: todos esses, e só esses', resto.updated === antes && yFicou.length === 1 && yFicou[0] === ST.SUP1, `${resto.updated}/${antes}`);
  await c.query('UPDATE products SET store_ids = NULL');
  const todas = await ok('PATCH', `/pos/products/${z.id}`, { token: A, body: { storeIds: (await ok('GET', '/staff/stores', { token: A })).filter((s) => s.is_active).map((s) => s.id) } });
  R.check('ML-PROD-14', 'todas as lojas marcadas guarda-se como «todas»', !(todas.store_ids ?? []).length, JSON.stringify(todas.store_ids));

  // Gerente de uma loja.
  const ger = await staff('gerente-sup1');
  const g = await novo('G', {}, ger.token);
  R.check('ML-PROD-15', 'o produto que o gerente da SUP1 cria é da SUP1', (await par(g)) === 'SUP1 -', await par(g));
  const m1 = await call('PATCH', `/pos/products/${g.id}`, { token: ger.token, body: { storeIds: [] } });
  const m2 = await call('POST', '/pos/products/stores', { token: ger.token, body: { ids: [g.id], storeIds: [] } });
  const m3 = await call('PATCH', `/pos/products/${g.id}`, { token: ger.token, body: { unitPrice: 1200 } });
  R.check('ML-PROD-16', 'o gerente não decide pelas outras lojas, mas continua a editar o produto', m1.status === 403 && m2.status === 403 && m3.status === 200, `${m1.status} ${m2.status} ${m3.status}`);
  const falsa = await call('PATCH', `/pos/products/${z.id}`, { token: A, body: { storeIds: [uuid()] } });
  R.check('ML-PROD-17', 'loja inexistente é recusada', falsa.status === 400, falsa.status);
  // Administrador sem loja: a caixa dele vende pela loja principal.
  const deposito = (await c.query('SELECT id FROM stores WHERE is_active ORDER BY is_default DESC, created_at LIMIT 1')).rows[0].id;
  await ok('PATCH', `/pos/products/${y.id}`, { token: A, body: { storeIds: [deposito] } });
  const adm = await ok('GET', `/pos/products?limit=20&caixa=1&q=${pre}`, { token: A });
  R.check('ML-PROD-18', 'administrador sem loja: a caixa mostra a loja principal', adm.some((x) => x.id === y.id) && !adm.some((x) => x.id === g.id), adm.map((x) => x.name.slice(-1)).join(','));

  // PARTILHA ENTRE LOJAS (Configurações → Stock). Desligada: cada produto novo nasce numa loja.
  await partilha({ shareProducts: false });
  const lojasDe = async (p) => (await c.query('SELECT store_ids::text[] AS s FROM products WHERE id = $1', [p.id])).rows[0].s ?? [];
  const n1 = await novo('N1');
  R.check('ML-PARTILHA-2', 'sem partilha, o produto do administrador fica na loja principal', JSON.stringify(await lojasDe(n1)) === JSON.stringify([deposito]), (await lojasDe(n1)).join());
  const n2 = await novo('N2', { storeIds: [ST.SUP1, ST.SUP2] });
  R.check('ML-PARTILHA-3', 'e quem o cria pode escolher várias', (await par(n2)) === 'SUP1 SUP2', await par(n2));
  const n3 = await novo('N3', { storeIds: [] });
  R.check('ML-PARTILHA-4', 'marcar todas vale mesmo sem partilha', (await par(n3)) === 'SUP1 SUP2' && (await lojasDe(n3)).length > 2, `${await par(n3)} ${(await lojasDe(n3)).length}`);

  // Stock partilhado: vende-se numa loja o que está noutra, e o total bate certo.
  await semStock(false);
  const st = await novo('ST', { storeIds: [ST.SUP1, ST.SUP2] }); await entra(st, ST.SUP2, 3);
  const estado = async (p) => (await c.query('SELECT shared_stock AS s, stock_qty::float8 AS q FROM products WHERE id = $1', [p.id])).rows[0];
  const v0 = await vende(cx1, st);
  await ok('PATCH', '/site/settings', { token: A, body: { shareStock: true } });
  const v1 = await vende(cx1, st), e1 = await estado(st);
  R.check('ML-PARTILHA-5', 'com o stock partilhado, a SUP1 vende o que está na SUP2 (antes não)', v0.status === 400 && v1.status < 300 && e1.s && e1.q === 2, `${v0.status} ${v1.status} ${JSON.stringify(e1)}`);
  const n4 = await novo('N4');
  R.check('ML-PARTILHA-6', 'um produto novo já nasce com o stock partilhado', (await estado(n4)).s === true);
  await ok('PATCH', '/site/settings', { token: A, body: { shareStock: false } });
  const e2 = await estado(st);
  R.check('ML-PARTILHA-7', 'ao desligar volta tudo atrás, menos o que já era partilhado à mão', !e2.s && e2.q === 2 && !(await estado(n4)).s && (await estado(pt)).s, JSON.stringify([e2, await estado(pt)]));
  const g1 = await partilha({ shareProducts: true }, ger.token), g2 = await partilha({ shareStock: true }, ger.token);
  R.check('ML-PARTILHA-8', 'o gerente de uma loja não decide a partilha', g1.status === 403 && g2.status === 403, `${g1.status} ${g2.status}`);

  // Quem criou.
  const de = await ok('GET', `/pos/products/${g.id}/origin`, { token: A });
  const aud = (await c.query(`SELECT actor_id::text AS a, details ->> 'storeId' AS s FROM tenant_audit_log WHERE action = 'PRODUCT_CREATED' AND entity_id = $1`, [g.id])).rows[0];
  R.check('ML-PARTILHA-9', 'fica registado quem criou o produto e em que loja', !!de.by && !!de.store && aud?.a === ger.user.id && aud?.s === ST.SUP1, JSON.stringify({ de, aud }));
  await ok('PATCH', '/site/settings', { token: A, body: { shareProducts: true } });
  await c.query('UPDATE products SET store_ids = NULL, is_active = CASE WHEN code LIKE $1 THEN FALSE ELSE is_active END', [`${pre}%`]);
}

/** FUNCIONÁRIOS POR LOJA. */
async function equipaPorLoja({ c, A, cx1 }) {
  const n = Date.now().toString().slice(-7);
  const cria = (nick, role, storeId) => call('POST', '/staff/users', { token: A, body: { name: `QA equipa ${nick}`, email: mail(`eq-${nick}-${n}`), role, storeId, password: S.pass, pin: '482915', mustResetPw: false } });
  const sem = await cria('sem', 'CASHIER');
  R.check('ML-EQUIPA-1', 'operador de caixa sem loja é recusado, com explicação', sem.status === 400 && /loja onde/.test(sem.body?.message ?? ''), `${sem.status} ${sem.body?.message}`);
  const falsa = await cria('falsa', 'CASHIER', uuid());
  R.check('ML-EQUIPA-2', 'loja inexistente é recusada', falsa.status === 400, falsa.status);
  const dir = await cria('dir', 'REGIONAL_MANAGER');
  R.check('ML-EQUIPA-3', 'gerente regional pode ficar com todas', dir.status < 300, dir.status);
  const nova = await ok('POST', '/staff/stores', { token: A, body: { code: `E${n}`.slice(0, 8), name: `Loja da Equipa ${n}` } });
  const com = await cria('com', 'CASHIER', nova.id);
  const id = (com.body?.user ?? com.body)?.id;
  R.check('ML-EQUIPA-4', 'com loja é criado nela', com.status < 300 && (com.body?.user ?? com.body)?.store_id === nova.id, com.status);
  const fecha = await call('PATCH', `/staff/stores/${nova.id}`, { token: A, body: { isActive: false } });
  const apaga = await call('DELETE', `/staff/stores/${nova.id}`, { token: A });
  R.check('ML-EQUIPA-5', 'loja com equipa não se desativa nem se elimina', fecha.status === 400 && apaga.status === 400 && /funcionário/.test(fecha.body?.message ?? ''), `${fecha.status} ${apaga.status} ${fecha.body?.message}`);
  const tira = await call('PATCH', `/staff/users/${id}`, { token: A, body: { storeId: null } });
  const sobe = await call('PATCH', `/staff/users/${id}`, { token: A, body: { storeId: null, role: 'REGIONAL_MANAGER' } });
  const desce = await call('PATCH', `/staff/users/${id}`, { token: A, body: { role: 'CASHIER' } });
  R.check('ML-EQUIPA-6', 'não se tira a loja a um caixa; promovido pode; despromovido volta a precisar', tira.status === 400 && sobe.status === 200 && desce.status === 400, `${tira.status} ${sobe.status} ${desce.status}`);
  const semEquipa = await call('PATCH', `/staff/stores/${nova.id}`, { token: A, body: { isActive: false } });
  R.check('ML-EQUIPA-7', 'sem equipa a loja já se desativa, e não aceita funcionários', semEquipa.status === 200 && (await call('PATCH', `/staff/users/${id}`, { token: A, body: { storeId: nova.id } })).status === 400, semEquipa.status);
  const turno = await call('PATCH', `/staff/users/${cx1.user.id}`, { token: A, body: { storeId: ST.SUP3 } });
  R.check('ML-EQUIPA-8', 'com o turno aberto não muda de loja', turno.status === 400 && /turno/.test(turno.body?.message ?? ''), `${turno.status} ${turno.body?.message}`);
  // Contas antigas (antes de a loja ser obrigatória): continuam a entrar e a ser editadas.
  await c.query('UPDATE users SET store_id = NULL, role = $2 WHERE id = $1', [id, 'CASHIER']);
  const antiga = await call('POST', '/auth/login/staff', { body: { email: mail(`eq-com-${n}`), pin: '482915' } });
  const edita = await call('PATCH', `/staff/users/${id}`, { token: A, body: { name: 'QA equipa antiga' } });
  const muda = await call('PATCH', `/staff/users/${id}`, { token: A, body: { storeId: ST.SUP2 } });
  const ficha = (await c.query('SELECT store_id FROM users WHERE id = $1', [id])).rows[0];
  const reg = (await c.query(`SELECT count(*)::int n FROM nexus_public.audit_logs WHERE action = 'STAFF_STORE_CHANGED' AND "entityId" = $1`, [id])).rows[0].n;
  R.check('ML-EQUIPA-9', 'conta antiga sem loja entra, edita-se e recebe a loja (fica registado)', antiga.status < 300 && edita.status === 200 && muda.status === 200 && ficha.store_id === ST.SUP2 && reg > 0, `${antiga.status} ${edita.status} ${muda.status} ${reg}`);
  for (const u of [id, (dir.body?.user ?? dir.body)?.id]) await call('POST', `/staff/users/${u}/deactivate`, { token: A });
}

/** VÁRIAS LOJAS por pessoa e TRANSFERÊNCIA entre lojas da mesma empresa. */
async function variasLojas({ c, A, ger }) {
  const n = Date.now().toString().slice(-7), nick = `vl-${n}`, email = mail(nick), pin = '593746';
  const cria = await ok('POST', '/staff/users', { token: A, body: { name: 'QA várias lojas', email, role: 'CASHIER', storeId: ST.SUP1, storeIds: [ST.SUP1, ST.SUP2], password: S.pass, pin, mustResetPw: false } });
  const u = cria.user;
  R.check('ML-VARIAS-1', 'criado em duas lojas, com a SUP1 como base', u.store_id === ST.SUP1 && [...(u.store_ids ?? [])].sort().join() === [ST.SUP1, ST.SUP2].sort().join(), JSON.stringify(u.store_ids));
  const pass = await ok('GET', `/passes/staff/${u.id}`, { token: A });
  const e = await ok('POST', '/auth/login/pass', { body: { code: pass.code } });
  const ms = await ok('GET', '/auth/my-stores', { token: e.accessToken });
  R.check('ML-VARIAS-2', 'entra com o pass e recebe as suas duas lojas para escolher', jwtPayload(e.accessToken).storeId === ST.SUP1 && ms.mine.length === 2 && ms.mine.includes(ST.SUP2) && !ms.openShift, JSON.stringify(ms.mine));
  const vai = await call('POST', '/auth/switch-store', { token: e.accessToken, body: { storeId: ST.SUP2 } });
  R.check('ML-VARIAS-3', 'escolhe a SUP2 sem PIN de ninguém', vai.status === 200 && jwtPayload(vai.body.accessToken).storeId === ST.SUP2 && !vai.body.approvedBy, vai.status);
  const outra = await call('POST', '/auth/switch-store', { token: vai.body.accessToken, body: { storeId: ST.SUP3 } });
  R.check('ML-VARIAS-4', 'para uma loja que não é dele continua a precisar de PIN', outra.status === 403, outra.status);
  const s = await ok('POST', '/cashbox/session/open', { token: vai.body.accessToken, body: { openingFloat: 100 } });
  const comTurno = await ok('GET', '/auth/my-stores', { token: vai.body.accessToken });
  const presa = await call('POST', '/auth/switch-store', { token: vai.body.accessToken, body: { storeId: ST.SUP1 } });
  const naSup2 = (await c.query('SELECT store_id FROM cash_sessions WHERE id = $1', [s.id])).rows[0]?.store_id;
  R.check('ML-VARIAS-5', 'o turno fica na loja escolhida e, aberto, não o deixa trocar', comTurno.openShift === true && presa.status === 400 && naSup2 === ST.SUP2, `${presa.status}`);
  const preso = await call('PATCH', `/staff/users/${u.id}`, { token: A, body: { storeId: ST.SUP3, storeIds: [] } });
  R.check('ML-VARIAS-6', 'nem se transfere com o turno aberto', preso.status === 400 && /turno/.test(preso.body?.message ?? ''), preso.status);
  await fecharTurno(vai.body.accessToken);
  // Transferência: de onde, para onde, quem e porquê.
  const t = await call('PATCH', `/staff/users/${u.id}`, { token: A, body: { storeId: ST.SUP3, storeIds: [], reason: 'reforço da equipa' } });
  R.check('ML-VARIAS-7', 'transferido para a SUP3: deixa as antigas', t.status === 200 && t.body.store_id === ST.SUP3 && !t.body.store_ids, `${t.status} ${JSON.stringify(t.body.store_ids)}`);
  const hist = await ok('GET', `/staff/users/${u.id}/store-history`, { token: A });
  const nomes = Object.fromEntries((await ok('GET', '/staff/stores', { token: A })).map((x) => [x.id, x.name]));
  R.check('ML-VARIAS-8', 'o histórico diz de onde, para onde, quem e o motivo', hist[0]?.details?.from === nomes[ST.SUP2] && hist[0]?.details?.to === nomes[ST.SUP3] && hist[0]?.details?.reason === 'reforço da equipa' && !!hist[0]?.by, JSON.stringify(hist[0]));
  const alheio = await call('GET', `/staff/users/${u.id}/store-history`, { token: ger.token });
  const proprio = await call('GET', `/staff/users/${S.users[mail('caixa1')].id}/store-history`, { token: ger.token });
  R.check('ML-VARIAS-13', 'o gerente só vê as mudanças de quem trabalha na sua loja', alheio.status === 403 && proprio.status === 200, `${alheio.status} ${proprio.status}`);
  const depois = await ok('POST', '/auth/login/staff', { body: { email, pin } });
  const so = await ok('GET', '/auth/my-stores', { token: depois.accessToken });
  const volta = await call('POST', '/auth/switch-store', { token: depois.accessToken, body: { storeId: ST.SUP1 } });
  R.check('ML-VARIAS-9', 'entra já na SUP3, sem escolha, e a SUP1 deixou de ser dele', jwtPayload(depois.accessToken).storeId === ST.SUP3 && so.mine.length < 2 && volta.status === 403, `${so.mine.length} ${volta.status}`);
  const fica = await ok('PATCH', `/staff/users/${u.id}`, { token: A, body: { storeId: ST.SUP1, storeIds: [ST.SUP1, ST.SUP3] } });
  R.check('ML-VARIAS-10', 'transferir a continuar também na antiga: fica com as duas', fica.store_id === ST.SUP1 && fica.store_ids?.length === 2, JSON.stringify(fica.store_ids));
  const caixa = await call('PATCH', `/staff/users/${u.id}`, { token: depois.accessToken, body: { storeIds: [ST.SUP1, ST.SUP2] } });
  const gerente = await call('PATCH', `/staff/users/${u.id}`, { token: ger.token, body: { storeId: ST.SUP2 } });
  R.check('ML-VARIAS-11', 'nem o próprio nem o gerente de uma loja o transferem', caixa.status === 403 && gerente.status === 403, `${caixa.status} ${gerente.status}`);
  const falsa = await call('PATCH', `/staff/users/${u.id}`, { token: A, body: { storeIds: [ST.SUP1, uuid()] } });
  R.check('ML-VARIAS-12', 'loja inexistente na lista é recusada', falsa.status === 400, falsa.status);
  await call('POST', `/staff/users/${u.id}/deactivate`, { token: A });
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

  await produtosPorLoja({ c, A, cx1, cx2 });
  await equipaPorLoja({ c, A, cx1 });
  await variasLojas({ c, A, ger });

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
