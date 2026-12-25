/**
 * LPS Vendas simulado numa cópia do sistema (CI: vendas-simulacao.yml). Nunca apontar à produção.
 *
 * Uma empresa com 3 lojas e várias caixas a vender ao mesmo tempo: vendas em numerário, TPA e
 * pagamento misto, reenvios da mesma venda (rede a falhar), duplo clique, as últimas unidades
 * disputadas por várias caixas, anulações e devoluções em simultâneo, sangrias, fecho do turno a
 * meio de vendas, API a reiniciar e ligações à base cortadas. No fim confere tudo na base de dados:
 * numeração e cadeia de hash sem buracos, stock certo, fechos certos, painel = base de dados.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(path.resolve(process.env.NODE_PATH ?? '.', 'x.js'));
const { Client } = require('pg');

const OUT = process.env.OUT ?? '.';
const N_VENDAS = Math.max(40, Number(process.env.VENDAS) || 1500);
const PORT = Number(process.env.PORT) || 3000;
const API_DIR = path.resolve('apps/api');
const linhas = [];
let erros = 0;
const log = (t) => { linhas.push(t); console.log(t); };
const ok = (c, t) => { if (!c) erros++; log(`${c ? 'OK  ' : 'ERRO'} ${t}`); return c; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const r2 = (n) => Math.round(n * 100) / 100;
const t0 = Date.now();
const secs = (t) => ((Date.now() - t) / 1000).toFixed(1) + ' s';

let api = null;
function startApi() {
  api = spawn('node', ['dist/main.js'], { cwd: API_DIR, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const f = fs.createWriteStream(path.join(OUT, 'api.log'), { flags: 'a' });
  api.stdout.pipe(f); api.stderr.pipe(f);
}
async function apiUp(ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await req('GET', '/health').catch(() => ({ s: 0 }))).s === 200) return true; await wait(1000); }
  return false;
}
async function restartApi() { api.kill('SIGKILL'); await wait(500); startApi(); return apiUp(); }

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const tempos = {};
function req(method, url, body, { token, timeout = 60_000 } = {}) {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const t = Date.now();
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: url, agent, timeout,
      headers: { 'content-type': 'application/json', ...(data ? { 'content-length': data.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(parts).toString('utf8');
        let j = null; try { j = JSON.parse(txt); } catch { /* texto */ }
        const k = `${method} ${url.replace(/\/[0-9a-f-]{36}/g, '/:id').replace(/\?.*$/, '')}`;
        (tempos[k] ??= []).push(Date.now() - t);
        resolve({ s: res.statusCode, j, txt });
      });
    });
    r.on('timeout', () => r.destroy(new Error('tempo esgotado')));
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const msg = (r) => `${r.s} ${(r.j?.message ?? r.txt ?? '').toString().slice(0, 160)}`;
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i).catch((e) => ({ erro: String(e?.message ?? e) })); } }));
  return out;
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
const q = (sql, p) => db.query(sql, p).then((r) => r.rows);

/** Venda com reenvio quando a rede falha (como a fila da Caixa: mesma chave). */
async function vender(cx, lines, extra = {}) {
  const body = { lines, paymentType: 'CASH', deviceKey: cx.deviceKey, clientOpId: randomUUID(), ...extra };
  for (let tent = 0; tent < 6; tent++) {
    const r = await req('POST', '/pos/invoices', body, { token: cx.tok }).catch((e) => ({ s: 0, txt: String(e.message) }));
    if (r.s === 0 || r.s === 502 || r.s === 503) { await wait(800 + tent * 700); continue; }
    return { ...r, clientOpId: body.clientOpId };
  }
  return { s: 0, txt: 'rede', clientOpId: body.clientOpId };
}

try {
  await db.connect();
  startApi();
  ok(await apiUp(300_000), `a API arrancou (${secs(t0)})`);

  // ── 1. Empresa (o dono regista-se) e plataforma ──
  const sa = await req('POST', '/auth/super-admin/login', { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD });
  const saTok = sa.j?.accessToken ?? sa.j?.tokens?.accessToken;
  ok(!!saTok, `super admin entra (${sa.s})`);
  const reg = await req('POST', '/onboarding/register-simple', { email: 'dono@mercado.test', phone: '923111222', password: 'Dono-Mercado-2026', planTier: 'BUSINESS', businessType: 'RETAIL', acceptTerms: true, termsVersion: '2026-12-16', nif: '500000077' });
  ok(reg.s < 300 && reg.j?.tokens, `o dono regista a empresa (${msg(reg)})`);
  const emp = (await q(`SELECT id, code, "schemaName" FROM nexus_public.companies WHERE code = $1`, [reg.j.companyCode]))[0];
  const ap = await req('POST', `/super-admin/tenants/${emp.id}/approve`, {}, { token: saTok });
  ok(ap.s < 300 || /não está pendente/.test(msg(ap)), `super admin aprova (${msg(ap)})`);
  await q(`UPDATE nexus_public.companies SET status = 'ACTIVE', name = 'Mercado Simulado' WHERE id = $1`, [emp.id]);
  const S = `"${emp.schemaName}"`;
  const login = async (email, password) => {
    const r = await req('POST', '/auth/login', { companyCode: emp.code, email, password });
    return { r, tok: r.j?.accessToken ?? r.j?.tokens?.accessToken };
  };
  const dono = await login('dono@mercado.test', 'Dono-Mercado-2026');
  ok(!!dono.tok, `o dono entra (${msg(dono.r)})`);
  const T = dono.tok;

  // Super admin vê a empresa na lista (e não rebenta com ela).
  const tl = await req('GET', '/super-admin/tenants', undefined, { token: saTok });
  ok(tl.s === 200, `super admin lista as empresas (${tl.s})`);

  // ── 2. Lojas e funcionários ──
  for (const [code, name] of [['BAIXA', 'Loja da Baixa'], ['TALATONA', 'Loja de Talatona']]) {
    const r = await req('POST', '/staff/stores', { code, name }, { token: T });
    ok(r.s < 300, `cria a ${name} (${msg(r)})`);
  }
  const lojas = (await req('GET', '/staff/stores', undefined, { token: T })).j ?? [];
  ok(lojas.length >= 3, `3 lojas (${lojas.length})`);
  // As três vendem o mesmo catálogo: liga-se a partilha (numa empresa nova vem desligada).
  const partilha = await req('PATCH', '/site/settings', { shareProducts: true }, { token: T });
  ok(partilha.s < 300 && partilha.j?.share_products === true, `partilha os produtos entre as lojas (${msg(partilha)})`);
  const principal = lojas.find((l) => l.isDefault ?? l.is_default) ?? lojas[0];
  const caixas = [];
  for (let i = 0; i < 8; i++) {
    const loja = lojas[i % lojas.length];
    const email = `caixa${i}@mercado.test`;
    const r = await req('POST', '/staff/users', { name: `Caixa ${i}`, email, role: 'CASHIER', storeId: loja.id, password: 'Caixa-Sim-2026', mustResetPw: false }, { token: T });
    if (!ok(r.s < 300, `funcionário Caixa ${i} (${loja.name}) criado (${msg(r)})`)) continue;
    const l = await login(email, 'Caixa-Sim-2026');
    if (!ok(!!l.tok, `Caixa ${i} entra (${msg(l.r)})`)) continue;
    caixas.push({ i, email, loja, tok: l.tok, deviceKey: `posto-sim-${i}-${randomUUID().slice(0, 8)}` });
  }
  const g = await req('POST', '/staff/users', { name: 'Gerente', email: 'gerente@mercado.test', role: 'REGIONAL_MANAGER', password: 'Gerente-Sim-2026', mustResetPw: false }, { token: T });
  ok(g.s < 300, `gerente criado (${msg(g)})`);
  const gerente = (await login('gerente@mercado.test', 'Gerente-Sim-2026')).tok;
  ok(!!gerente, 'gerente entra');

  // ── 3. Produtos: 400 com stock partilhado + 5 «últimas unidades» por loja ──
  const vals = [];
  for (let k = 0; k < 400; k++) vals.push([`M${String(k).padStart(4, '0')}`, `Artigo ${k}`, 100 + rnd(20000) + (k % 7 === 0 ? 0.5 : 0), 100000]);
  for (let k = 0; k < vals.length; k += 200) {
    const chunk = vals.slice(k, k + 200); const params = [];
    const rows = chunk.map((v, j) => { params.push(...v); const b = j * 4; return `($${b + 1}, $${b + 2}, 'OUT', 'Isento', $${b + 3}, $${b + 4}, TRUE)`; });
    await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, shared_stock) VALUES ${rows.join(',')}`, params);
  }
  // O stock partilhado vive na loja principal (stock_items); o espelho products.stock_qty = soma.
  await q(`INSERT INTO ${S}.stock_items (product_id, warehouse_id, quantity) SELECT id, $1::uuid, stock_qty FROM ${S}.products ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = EXCLUDED.quantity`, [principal.id]);
  const ultimas = [];
  for (let k = 0; k < 5; k++) {
    const code = `U${k}`;
    const p = (await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, shared_stock) VALUES ($1, $2, 'OUT', 'Isento', 2500, 0, FALSE) RETURNING id`, [code, `Última unidade ${k}`]))[0];
    for (const l of lojas) await q(`INSERT INTO ${S}.stock_items (product_id, warehouse_id, quantity) VALUES ($1, $2, 5)`, [p.id, l.id]);
    await q(`UPDATE ${S}.products SET stock_qty = $2 WHERE id = $1`, [p.id, 5 * lojas.length]);
    ultimas.push(code);
  }
  await q(`UPDATE ${S}.company_settings SET allow_negative_stock = FALSE`).catch(() => undefined);
  const stockIni = new Map((await q(`SELECT p.code, si.warehouse_id, si.quantity::float AS q FROM ${S}.stock_items si JOIN ${S}.products p ON p.id = si.product_id`)).map((r) => [`${r.code}|${r.warehouse_id}`, r.q]));
  const codigos = vals.map((v) => v[0]);

  // ── 4. Cada caixa regista o posto e abre o turno ──
  const sem = await req('POST', '/pos/invoices', { lines: [{ productCode: codigos[0], quantity: 1 }], paymentType: 'CASH' }, { token: caixas[0].tok });
  ok(sem.s === 409, `vender sem turno aberto é recusado (${msg(sem)})`);
  for (const cx of caixas) {
    const d = await req('POST', '/devices/register', { deviceKey: cx.deviceKey, name: `${cx.loja.name} - Caixa ${cx.i}`, platform: 'windows', storeId: cx.loja.id }, { token: cx.tok });
    cx.series = d.j?.series;
    ok(d.s < 300 && cx.series, `Caixa ${cx.i}: posto registado, série ${cx.series} (${msg(d)})`);
    // Três cliques em «Abrir caixa» → um só turno.
    const abre = await Promise.all([0, 1, 2].map(() => req('POST', '/cashbox/session/open', { openingFloat: 10000, deviceKey: cx.deviceKey }, { token: cx.tok })));
    ok(abre.filter((r) => r.s < 300).length === 1, `Caixa ${cx.i}: 3 cliques em «Abrir» → 1 turno (${abre.map((r) => r.s).join(',')})`);
  }
  const series = new Set(caixas.map((c) => c.series));
  ok(series.size === caixas.length, `cada caixa tem a sua série (${series.size}/${caixas.length})`);

  // ── 5. Vendas em todas as caixas ao mesmo tempo ──
  const tv = Date.now();
  const vendas = [];
  const linhasAleatorias = () => Array.from({ length: 1 + rnd(4) }, () => ({ productCode: pick(codigos), quantity: pick([1, 1, 1, 2, 3, 0.5, 1.25]) }));
  await Promise.all(caixas.map(async (cx) => {
    const n = Math.ceil(N_VENDAS / caixas.length);
    for (let k = 0; k < n; k++) {
      const extra = { paymentType: pick(['CASH', 'CASH', 'CASH', 'CARD', 'TRANSFER']) };
      const lines = linhasAleatorias();
      const r = await vender(cx, lines, extra);
      vendas.push({ cx, r, lines, tipo: extra.paymentType });
      // Duplo clique: a mesma venda (mesma chave) enviada duas vezes ao mesmo tempo.
      if (k % 25 === 3) {
        const body = { lines, paymentType: 'CASH', deviceKey: cx.deviceKey, clientOpId: randomUUID() };
        const [a, b] = await Promise.all([req('POST', '/pos/invoices', body, { token: cx.tok }), req('POST', '/pos/invoices', body, { token: cx.tok })]);
        const n1 = a.j?.number, n2 = b.j?.number;
        ok(a.s < 300 && b.s < 300 && n1 === n2, `Caixa ${cx.i}: duplo clique → 1 só documento (${a.s}/${b.s} ${n1}=${n2})`);
        if (a.s < 300) vendas.push({ cx, r: a, lines, tipo: 'CASH' });
      }
    }
  }));
  const okV = vendas.filter((v) => v.r.s < 300);
  ok(okV.length >= vendas.length * 0.98, `${okV.length}/${vendas.length} vendas emitidas em ${secs(tv)} (${(okV.length / ((Date.now() - tv) / 1000)).toFixed(1)}/s)`);
  const falhas = vendas.filter((v) => v.r.s >= 300);
  if (falhas.length) log(`     falhas: ${[...new Set(falhas.map((v) => msg(v.r)))].slice(0, 5).join(' | ')}`);

  // Pagamento misto (parte numerário + parte TPA): a soma tem de bater com o total.
  for (const cx of caixas.slice(0, 3)) {
    const lines = [{ productCode: codigos[10], quantity: 2 }];
    const preco = Number((await q(`SELECT unit_price FROM ${S}.products WHERE code = $1`, [codigos[10]]))[0].unit_price) * 2;
    const r = await vender(cx, lines, { payments: [{ type: 'CASH', amount: r2(preco / 2) }, { type: 'CARD', amount: r2(preco - r2(preco / 2)) }] });
    ok(r.s < 300, `Caixa ${cx.i}: pagamento misto aceite (${msg(r)})`);
    if (r.s < 300) vendas.push({ cx, r, lines, tipo: 'MISTO' });
    const errado = await vender(cx, lines, { payments: [{ type: 'CASH', amount: 1 }, { type: 'CARD', amount: 1 }] });
    ok(errado.s === 400, `Caixa ${cx.i}: pagamento misto que não soma o total é recusado (${msg(errado)})`);
  }

  // Dados maus vindos do posto: nunca erro 500.
  const maus = [
    [{ lines: [{ productCode: 'NAO-EXISTE', quantity: 1 }] }, 'produto inexistente'],
    [{ lines: [{ productCode: codigos[1], quantity: 0 }] }, 'quantidade 0'],
    [{ lines: [{ productCode: codigos[1], quantity: -3 }] }, 'quantidade negativa'],
    [{ lines: [{ productCode: codigos[1], quantity: 99999999 }] }, 'quantidade gigante'],
    [{ lines: [] }, 'sem linhas'],
    [{ lines: [{ productCode: codigos[1], quantity: 1, discountRate: 0.9 }] }, 'desconto de 90 % sem PIN do gerente'],
    [{ lines: [{ productCode: codigos[1], quantity: 1 }], operationDate: '2099-01-01' }, 'data futura'],
    [{ lines: [{ productCode: codigos[1], quantity: 1 }], paymentType: 'BITCOIN' }, 'meio de pagamento inventado'],
  ];
  for (const [b, nome] of maus) {
    const r = await req('POST', '/pos/invoices', { paymentType: 'CASH', deviceKey: caixas[0].deviceKey, ...b }, { token: caixas[0].tok });
    ok(r.s >= 400 && r.s < 500, `posto envia ${nome} → recusado sem erro do servidor (${msg(r)})`);
  }

  // ── 6. Últimas unidades: 4 caixas da mesma loja disputam 5 unidades (2 de cada vez) ──
  for (const code of ultimas.slice(0, 3)) {
    const daLoja = caixas.filter((c) => c.loja.id === caixas[0].loja.id);
    const tent = await Promise.all([...daLoja, ...daLoja].map((cx) => vender(cx, [{ productCode: code, quantity: 2 }])));
    const vendidas = tent.filter((r) => r.s < 300).length;
    for (const [k, r] of tent.entries()) if (r.s < 300) vendas.push({ cx: [...daLoja, ...daLoja][k], r, lines: [{ productCode: code, quantity: 2 }], tipo: 'CASH' });
    const saldo = (await q(`SELECT si.quantity::float AS q FROM ${S}.stock_items si JOIN ${S}.products p ON p.id = si.product_id WHERE p.code = $1 AND si.warehouse_id = $2`, [code, caixas[0].loja.id]))[0].q;
    ok(vendidas === 2 && saldo === 1, `${code}: ${tent.length} pedidos de 2 un. sobre 5 → ${vendidas} vendidas, sobra ${saldo} (nunca negativo)`);
  }

  // ── 7. Contratempos: API reinicia e ligações à base cortadas a meio das vendas ──
  const antes = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.invoices`))[0].n;
  const emCurso = Promise.all(caixas.map(async (cx) => { const out = []; for (let k = 0; k < 15; k++) { const lines = linhasAleatorias(); const r = await vender(cx, lines); out.push({ cx, r, lines, tipo: 'CASH' }); } return out; }));
  await wait(1500);
  await q(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle'`).catch(() => undefined);
  await wait(1500);
  ok(await restartApi(), 'API reiniciada a meio das vendas e voltou');
  const depois = (await emCurso).flat();
  vendas.push(...depois);
  const okDepois = depois.filter((v) => v.r.s < 300).length;
  ok(okDepois >= depois.length * 0.95, `vendas durante a queda: ${okDepois}/${depois.length} emitidas (com reenvio)`);
  const dup = await q(`SELECT client_op_id, COUNT(*)::int AS n FROM ${S}.invoices WHERE client_op_id IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1`);
  ok(dup.length === 0, `nenhuma venda em duplicado depois dos reenvios (${dup.length})`);
  log(`     faturas: ${antes} → ${(await q(`SELECT COUNT(*)::int AS n FROM ${S}.invoices`))[0].n}`);

  // ── 8. Anulações e devoluções (gerente), também em simultâneo ──
  const emitidas = vendas.filter((v) => v.r.s < 300 && v.r.j?.id);
  const paraAnular = emitidas.slice(0, 12);
  for (const v of paraAnular) {
    const [a, b] = await Promise.all([
      req('POST', `/pos/invoices/${v.r.j.id}/cancel`, { reason: 'Cliente desistiu da compra' }, { token: gerente }),
      req('POST', `/pos/invoices/${v.r.j.id}/cancel`, { reason: 'Cliente desistiu da compra' }, { token: gerente }),
    ]);
    ok([a, b].filter((r) => r.s < 300).length === 1, `anulação em duplo clique → 1 só nota de crédito (${a.s}/${b.s})`);
  }
  const caixaAnula = await req('POST', `/pos/invoices/${emitidas[20].r.j.id}/cancel`, { reason: 'Tentativa do caixa' }, { token: emitidas[20].cx.tok });
  ok(caixaAnula.s === 403, `o caixa não pode anular (${msg(caixaAnula)})`);
  // Devoluções parciais concorrentes: nunca se devolve mais do que se vendeu.
  const comQtd = emitidas.filter((v) => !paraAnular.includes(v) && v.lines.length === 1 && v.lines[0].quantity >= 2).slice(0, 8);
  for (const v of comQtd) {
    const { productCode, quantity } = v.lines[0];
    const metade = r2(quantity / 2 + 0.5);
    const tent = await Promise.all([0, 1, 2].map(() => req('POST', `/pos/invoices/${v.r.j.id}/return`, { items: [{ productCode, quantity: metade }], reason: 'Artigo com defeito', clientOpId: randomUUID() }, { token: gerente })));
    const feitas = tent.filter((r) => r.s < 300).length;
    ok(feitas * metade <= quantity + 1e-9, `devoluções em simultâneo de ${metade} sobre ${quantity} vendidas → ${feitas} aceites (${tent.map((r) => r.s).join(',')})`);
  }
  const demais = comQtd[0] && await req('POST', `/pos/invoices/${comQtd[0].r.j.id}/return`, { items: [{ productCode: comQtd[0].lines[0].productCode, quantity: 999 }], reason: 'Demais' }, { token: gerente });
  if (demais) ok(demais.s === 400, `devolver mais do que se vendeu é recusado (${msg(demais)})`);
  const anulada = paraAnular[0] && await req('POST', `/pos/invoices/${paraAnular[0].r.j.id}/return`, { items: [{ productCode: paraAnular[0].lines[0].productCode, quantity: paraAnular[0].lines[0].quantity }], reason: 'Já anulada' }, { token: gerente });
  if (anulada) ok(anulada.s === 400 || anulada.s === 409, `devolver de uma venda já anulada é recusado (${msg(anulada)})`);

  // ── 9. Sangrias e reforços ──
  const cx0 = caixas[0];
  const sangriaGrande = await req('POST', '/cashbox/session/movement', { type: 'CASH_OUT', amount: 999_999_999, reference: 'Sangria impossível' }, { token: cx0.tok });
  ok(sangriaGrande.s === 400, `sangria maior do que a gaveta é recusada (${msg(sangriaGrande)})`);
  for (const cx of caixas) {
    await req('POST', '/cashbox/session/movement', { type: 'CASH_IN', amount: 5000, reference: 'Reforço de troco' }, { token: cx.tok });
    await req('POST', '/cashbox/session/movement', { type: 'CASH_OUT', amount: 3000, reference: 'Sangria para o cofre' }, { token: cx.tok });
  }

  // ── 10. Fecho do turno com vendas a chegar no mesmo instante ──
  const corrida = caixas[1];
  const xAntes = await req('GET', '/cashbox/report/x', undefined, { token: corrida.tok });
  ok(xAntes.s === 200, `relatório X da Caixa ${corrida.i} (${xAntes.s})`);
  const vendasCorrida = Promise.all(Array.from({ length: 12 }, () => vender(corrida, [{ productCode: pick(codigos), quantity: 1 }])));
  await wait(60);
  const fecho = await req('POST', '/cashbox/session/close', { countedCash: 0, notes: 'fecho a meio' }, { token: corrida.tok });
  const rc = await vendasCorrida;
  ok(fecho.s < 300, `fecho com vendas a chegar (${msg(fecho)})`);
  const sess = (await q(`SELECT id, total_sales::float AS t, sales_count AS n FROM ${S}.cash_sessions WHERE opened_by = (SELECT id FROM ${S}.users WHERE email = $1) ORDER BY opened_at DESC LIMIT 1`, [corrida.email]).catch(() => []))[0];
  if (sess) {
    const mov = (await q(`SELECT COALESCE(SUM(amount),0)::float AS t, COUNT(DISTINCT reference_id)::int AS n FROM ${S}.cash_movements WHERE session_id = $1 AND type = 'SALE'`, [sess.id]))[0];
    ok(Math.abs(mov.t - sess.t) < 0.01 && mov.n === sess.n, `o fecho conta todas as vendas do turno (fecho ${sess.t} / ${sess.n}; movimentos ${mov.t} / ${mov.n})`);
  }
  const semTurno = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.invoices i WHERE i.doc_type IN ('FT','FS') AND i.cashier_id = (SELECT id FROM ${S}.users WHERE email = $1) AND NOT EXISTS (SELECT 1 FROM ${S}.cash_movements m WHERE m.reference_id = i.id AND m.type = 'SALE')`, [corrida.email]).catch(() => [{ n: -1 }]))[0].n;
  ok(semTurno === 0, `nenhuma venda da Caixa ${corrida.i} ficou fora de um turno (${semTurno}); depois do fecho: ${rc.filter((r) => r.s === 409).length} recusadas com «Caixa fechada»`);

  // Fecho certo das restantes caixas: conta o esperado (relatório X) → «OK».
  for (const cx of caixas.filter((c) => c !== corrida)) {
    const x = await req('GET', '/cashbox/report/x', undefined, { token: cx.tok });
    const f = await req('POST', '/cashbox/session/close', { countedCash: x.j?.expectedCash ?? 0 }, { token: cx.tok });
    ok(f.s < 300 && f.j?.verdict === 'OK', `Caixa ${cx.i}: fecho sem quebra (esperado ${x.j?.expectedCash}; ${f.j?.verdict ?? msg(f)})`);
  }
  const depoisFecho = await vender(caixas[2], [{ productCode: codigos[3], quantity: 1 }]);
  ok(depoisFecho.s === 409, `vender depois de fechar o turno é recusado (${msg(depoisFecho)})`);

  // ── 11. Base de dados: numeração, cadeia de hash, stock e painel ──
  const docs = await q(`SELECT doc_type, series, year, sequence, number, hash, previous_hash FROM ${S}.invoices WHERE fiscal_engine = 'LPS' ORDER BY doc_type, series, year, sequence`);
  const porSerie = new Map();
  for (const d of docs) { const k = `${d.doc_type} ${d.series}/${d.year}`; (porSerie.get(k) ?? porSerie.set(k, []).get(k)).push(d); }
  let buracos = 0, cadeia = 0;
  for (const [, l] of porSerie) l.forEach((d, i) => { if (d.sequence !== i + 1) buracos++; if (i > 0 && (d.previous_hash ?? '') !== l[i - 1].hash) cadeia++; });
  ok(buracos === 0, `numeração sem buracos nem repetidos em ${porSerie.size} séries (${docs.length} documentos; ${buracos} falhas)`);
  ok(cadeia === 0, `cadeia de hash intacta (${cadeia} quebras)`);
  const nums = new Set(docs.map((d) => d.number));
  ok(nums.size === docs.length, `números de documento únicos (${nums.size}/${docs.length})`);

  // Stock: inicial − vendido + devolvido (anulações e devoluções) = saldo, por produto e loja.
  const movs = await q(`SELECT p.code, si.warehouse_id, si.quantity::float AS q, COALESCE((SELECT SUM(m.quantity) FROM ${S}.stock_movements m WHERE m.product_id = si.product_id AND m.warehouse_id = si.warehouse_id), 0)::float AS mov FROM ${S}.stock_items si JOIN ${S}.products p ON p.id = si.product_id`);
  const stockErr = movs.filter((m) => Math.abs((stockIni.get(`${m.code}|${m.warehouse_id}`) ?? 0) + m.mov - m.q) > 1e-6);
  ok(stockErr.length === 0, `stock por loja = inicial + movimentos (${stockErr.length} diferenças${stockErr[0] ? `, ex.: ${stockErr[0].code}` : ''})`);
  const vendido = new Map((await q(`SELECT ii.product_code, SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.quantity ELSE ii.quantity END)::float AS q FROM ${S}.invoices i JOIN ${S}.invoice_items ii ON ii.invoice_id = i.id GROUP BY 1`)).map((r) => [r.product_code, r.q]));
  const espelho = await q(`SELECT p.code, p.stock_qty::float AS sq, COALESCE((SELECT SUM(quantity) FROM ${S}.stock_items si WHERE si.product_id = p.id), 0)::float AS soma FROM ${S}.products p`);
  const espErr = espelho.filter((p) => Math.abs(p.sq - p.soma) > 1e-6);
  ok(espErr.length === 0, `stock do produto = soma das lojas (${espErr.length} diferenças)`);
  const ini = new Map(); for (const [k, v] of stockIni) { const c = k.split('|')[0]; ini.set(c, (ini.get(c) ?? 0) + v); }
  const vendErr = espelho.filter((p) => Math.abs((ini.get(p.code) ?? 0) - (vendido.get(p.code) ?? 0) - p.sq) > 1e-6);
  ok(vendErr.length === 0, `stock = inicial − vendido + devolvido (${vendErr.length} diferenças${vendErr[0] ? `, ex.: ${vendErr[0].code}` : ''})`);

  // Turnos: o esperado guardado = fundo + numerário − reembolsos + reforços − sangrias.
  const turnos = await q(`SELECT s.id, s.opening_float::float AS f, s.expected_cash::float AS e,
      COALESCE(SUM(m.amount) FILTER (WHERE m.type = 'SALE' AND m.payment_type = 'CASH'), 0)::float AS vc,
      COALESCE(SUM(m.amount) FILTER (WHERE m.type = 'REFUND' AND COALESCE(m.payment_type,'CASH') = 'CASH'), 0)::float AS rc,
      COALESCE(SUM(m.amount) FILTER (WHERE m.type = 'CASH_IN'), 0)::float AS ci,
      COALESCE(SUM(m.amount) FILTER (WHERE m.type = 'CASH_OUT'), 0)::float AS co
    FROM ${S}.cash_sessions s LEFT JOIN ${S}.cash_movements m ON m.session_id = s.id WHERE s.status = 'CLOSED' GROUP BY s.id`);
  const tErr = turnos.filter((t) => Math.abs(r2(t.f + t.vc - t.rc + t.ci - t.co) - t.e) > 0.01);
  ok(turnos.length >= caixas.length && tErr.length === 0, `${turnos.length} fechos: esperado bate com os movimentos (${tErr.length} diferenças)`);
  const abertos = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.cash_sessions WHERE status = 'OPEN'`))[0].n;
  ok(abertos === 0, `nenhum turno ficou aberto (${abertos})`);

  // Painel do dono = base de dados.
  const hoje = await req('GET', '/dashboard/sales/today', undefined, { token: T });
  // Vendas líquidas de devoluções parciais (a regra dos Relatórios e dos Lucros).
  const dbHoje = (await q(`SELECT (SELECT COUNT(*) FROM ${S}.invoices WHERE status = 'N' AND doc_type IN ('FT','FS'))::int AS n,
      ((SELECT COALESCE(SUM(gross_total),0) FROM ${S}.invoices WHERE status = 'N' AND doc_type IN ('FT','FS'))
     - (SELECT COALESCE(SUM(nc.gross_total),0) FROM ${S}.invoices nc JOIN ${S}.invoices src ON src.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND src.status <> 'A'))::float AS g`))[0];
  const lucros = await req('GET', `/profit/summary?from=${new Date().toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`, undefined, { token: T });
  const g1 = Number(hoje.j?.grossTotal ?? hoje.j?.gross ?? NaN);
  ok(hoje.s === 200 && Math.abs(g1 - dbHoje.g) < 0.01, `painel «Vendas de hoje» = vendas − devoluções na base de dados (${g1} / ${r2(dbHoje.g)})`);
  const serie = await req('GET', '/dashboard/sales/series?range=today', undefined, { token: T });
  ok(serie.s === 200 && Math.abs(Number(serie.j?.summary?.grossTotal) - dbHoje.g) < 0.01, `gráfico do dia = «Vendas de hoje» (${serie.j?.summary?.grossTotal} / ${r2(dbHoje.g)})`);
  if (lucros.s === 200) log(`     Lucros (resumo do dia): ${JSON.stringify(lucros.j).slice(0, 200)}`);
  const porLoja = await req('GET', '/dashboard/sales/by-store', undefined, { token: T });
  const somaLojas = (porLoja.j ?? []).reduce((s, l) => s + Number(l.grossTotal), 0);
  ok(porLoja.s === 200 && Math.abs(somaLojas - dbHoje.g) < 0.01, `«Vendas por loja» somadas = «Vendas de hoje» (${r2(somaLojas)} / ${dbHoje.g})`);
  const top = await req('GET', '/dashboard/top-products?limit=100', undefined, { token: T });
  if (top.s === 200) {
    const dbTop = new Map((await q(`SELECT code, SUM(q)::float AS q FROM (
        SELECT ii.product_code AS code, ii.quantity AS q FROM ${S}.invoices i JOIN ${S}.invoice_items ii ON ii.invoice_id = i.id WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')
        UNION ALL
        SELECT nii.product_code, -nii.quantity FROM ${S}.invoices nc JOIN ${S}.invoice_items nii ON nii.invoice_id = nc.id JOIN ${S}.invoices src ON src.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND src.status <> 'A'
      ) x GROUP BY code`)).map((r) => [r.code, r.q]));
    const topErr = (top.j ?? []).filter((t) => Math.abs((dbTop.get(t.productCode) ?? 0) - t.quantity) > 1e-6);
    ok(topErr.length === 0, `«Mais vendidos» = vendido − devolvido (${topErr.length} diferenças)`);
  }
  // Lista de vendas do caixa (só as suas da loja) e 2.ª via.
  const lista = await req('GET', '/pos/invoices', undefined, { token: caixas[3].tok });
  ok(lista.s === 200 && Array.isArray(lista.j ?? lista.j?.items), `histórico de vendas no POS (${lista.s})`);
  const via = await req('GET', `/pos/invoices/${emitidas[5].r.j.id}`, undefined, { token: emitidas[5].cx.tok });
  ok(via.s === 200, `2.ª via de uma venda (${via.s})`);

  // ── 12. Cliente na loja online: só se vende o que a fatura online pode tirar (loja principal) ──
  const outra = lojas.find((l) => l.id !== principal.id);
  const soOutra = (await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, shared_stock, show_online) VALUES ('ONL-OUTRA', 'Só noutra loja', 'OUT', 'Isento', 3000, 7, FALSE, TRUE) RETURNING id`))[0];
  await q(`INSERT INTO ${S}.stock_items (product_id, warehouse_id, quantity) VALUES ($1, $2, 7)`, [soOutra.id, outra.id]);
  const naPrincipal = (await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, shared_stock, show_online) VALUES ('ONL-PRINC', 'Na loja principal', 'OUT', 'Isento', 3000, 4, FALSE, TRUE) RETURNING id`))[0];
  await q(`INSERT INTO ${S}.stock_items (product_id, warehouse_id, quantity) VALUES ($1, $2, 4)`, [naPrincipal.id, principal.id]);
  await q(`UPDATE ${S}.products SET show_online = TRUE WHERE code IN ('M0001','M0002')`);
  const cat = await req('GET', `/store/${emp.code}/catalog`);
  if (ok(cat.s === 200, `cliente abre a montra da loja online (${msg(cat)})`)) {
    const by = new Map((cat.j?.products ?? []).map((p) => [p.code, p]));
    ok(by.get('ONL-OUTRA')?.inStock === false, `artigo que só existe numa loja secundária aparece esgotado online (${JSON.stringify(by.get('ONL-OUTRA')?.inStock)})`);
    ok(by.get('ONL-PRINC')?.inStock === true && by.get('ONL-PRINC')?.stockQty === 4, `artigo da loja principal aparece com 4 em stock (${by.get('ONL-PRINC')?.stockQty})`);
    const geo = { geoLat: -8.8383, geoLng: 13.2344, geoConsent: true, customerName: 'Cliente Simulado', customerPhone: '923000999' };
    const enc = await req('POST', `/store/${emp.code}/checkout`, { ...geo, lines: [{ productCode: 'ONL-OUTRA', quantity: 1 }] });
    ok(enc.s === 400, `encomendar o artigo que a loja principal não tem é recusado antes de pagar (${msg(enc)})`);
    const enc2 = await req('POST', `/store/${emp.code}/checkout`, { ...geo, lines: [{ productCode: 'ONL-PRINC', quantity: 5 }] });
    ok(enc2.s === 400, `encomendar mais do que há é recusado (${msg(enc2)})`);
    const enc3 = await req('POST', `/store/${emp.code}/checkout`, { ...geo, lines: [{ productCode: 'ONL-PRINC', quantity: 2 }] });
    ok(enc3.s < 300, `encomenda válida aceite (${msg(enc3)})`);
  }

  // Auditoria e SAF-T.
  const ver = await req('GET', '/audit/verify', undefined, { token: T });
  ok(ver.s === 200 && ver.j?.valid === true, `cadeia de auditoria íntegra (${msg(ver)})`);
  const now = new Date();
  const saft = await req('GET', `/pos/saft/validate?year=${now.getFullYear()}&month=${now.getMonth() + 1}`, undefined, { token: T }, );
  ok(saft.s === 200, `validação do SAF-T do mês responde (${saft.s}; ${JSON.stringify(saft.j ?? {}).slice(0, 200)})`);

  // O dono termina a configuração inicial com a empresa já a vender: o código não muda
  // (os caixas continuam a entrar) e a loja principal passa a ter o nome da empresa.
  const cs = await req('POST', '/onboarding/complete-setup', { name: 'Mercado Simulado', nif: '500000077', address: 'Rua da Missão 12', city: 'Luanda', responsibleRole: 'OWNER', usage: 'POS' }, { token: T });
  ok(cs.s < 300 && cs.j?.companyCode === emp.code, `o dono conclui a configuração e o código da empresa mantém-se (${msg(cs)})`);
  const relog = await login(caixas[0].email, 'Caixa-Sim-2026');
  ok(!!relog.tok, `o caixa continua a entrar com o código de sempre (${relog.r.s})`);
  const lojasDepois = (await req('GET', '/staff/stores', undefined, { token: T })).j ?? [];
  const princ = lojasDepois.find((l) => l.is_default ?? l.isDefault);
  ok(princ?.name === 'Mercado Simulado — Loja Principal', `loja principal com o nome da empresa («${princ?.name}»)`);
  const turnoNome = (await q(`SELECT opened_by_name FROM ${S}.cash_sessions ORDER BY opened_at LIMIT 1`))[0]?.opened_by_name;
  ok(turnoNome && !turnoNome.includes('@'), `o turno guarda o nome do funcionário, não o e-mail («${turnoNome}»)`);

  // Sair: o token de renovação deixa de servir.
  const lg = await req('POST', '/auth/login', { companyCode: emp.code, email: caixas[4].email, password: 'Caixa-Sim-2026' });
  const rt = lg.j?.refreshToken ?? lg.j?.tokens?.refreshToken;
  if (rt) {
    await req('POST', '/auth/logout', { refreshToken: rt });
    const rf = await req('POST', '/auth/refresh', { refreshToken: rt });
    ok(rf.s === 401 || rf.s === 403, `depois de sair, a sessão não se renova (${rf.s})`);
  }
} catch (e) {
  ok(false, `a simulação parou: ${e?.stack ?? e}`);
} finally {
  const tab = Object.entries(tempos).map(([k, v]) => { v.sort((a, b) => a - b); return `| ${k} | ${v.length} | ${v[Math.floor(v.length / 2)]} ms | ${v[Math.floor(v.length * 0.95)]} ms |`; });
  const md = [`# LPS Vendas — simulação (${erros ? `${erros} ERROS` : 'TUDO CERTO'})`, '', '```', ...linhas, '```', '', '| pedido | n | mediana | p95 |', '|---|---|---|---|', ...tab].join('\n');
  fs.writeFileSync(path.join(OUT, 'resultado.md'), md);
  api?.kill('SIGKILL');
  await db.end().catch(() => undefined);
  log(erros ? `${erros} ERROS` : 'TUDO CERTO');
  process.exit(erros ? 1 : 0);
}
