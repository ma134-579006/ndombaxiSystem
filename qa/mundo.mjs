/**
 * MUNDO LPS — uma economia inteira dentro de uma cópia isolada do sistema.
 *
 * 1. NASCER   1 000 empresas registam-se pela API verdadeira; cada uma contrata um gerente e
 *             um caixa, cria produtos com IVA, dá entrada de stock e abre a caixa.
 *             1 000 associados entram no LPS Kwanza.
 * 2. VIVER    cada empresa vende (numerário, TPA, transferência, misto), devolve, anula,
 *             repete vendas (duplo clique / fila sem internet) e fecha a caixa.
 * 3. PROVAR   as contas de CADA empresa batem certo entre módulos: stock, movimentos, caixa,
 *             painel, numeração fiscal; nenhuma vê dados de outra; os funcionários de qualquer
 *             empresa conseguem entrar (a 1.ª e a 1 000.ª).
 * 4. CARGA    10 → 1 000 utilizadores ao mesmo tempo, com latência, erros, CPU, memória,
 *             ligações e bloqueios da base. Pára sozinha se passar os limites.
 *
 * Só dados fictícios e só em localhost (ver lib.mjs). Uso: node qa/mundo.mjs
 *   EMPRESAS=1000 ASSOCIADOS=1000 PRODUTOS=8 VENDAS=6 NIVEIS=10,50,100,250,500,1000 SEGUNDOS=25
 */
import fs from 'node:fs';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { API, db, jwtPayload, pct, round2, signup, sleep } from './lib.mjs';

const n = (k, d) => Number(process.env[k] ?? d);
const EMPRESAS = n('EMPRESAS', 1000), ASSOCIADOS = n('ASSOCIADOS', 1000), PRODUTOS = n('PRODUTOS', 8), VENDAS = n('VENDAS', 6), SEGUNDOS = n('SEGUNDOS', 25);
const NIVEIS = (process.env.NIVEIS ?? '10,50,100,250,500,1000').split(',').filter(Boolean).map(Number);
const PASS = 'Mundo-LPS-2026';
const OUT = process.env.OUT ?? 'qa/out'; fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now(); const seg = (t) => `${((Date.now() - t) / 1000).toFixed(1)} s`;
const rel = { inicio: new Date().toISOString(), provas: [], numeros: {}, fases: {}, carga: [], motivos: {} };
const prova = (id, desc, ok, extra = '') => { rel.provas.push({ id, desc, ok: !!ok, extra: String(extra).slice(0, 400) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${extra !== '' ? ` — ${String(extra).slice(0, 260)}` : ''}`); return !!ok; };

/* ── HTTP: cada pessoa vem do seu próprio endereço (127.x.y.z), como na vida real ── */
const U = new URL(API); const agente = new http.Agent({ keepAlive: true, maxSockets: 2000 });
const ip = (i) => `127.${1 + ((i >> 16) & 0x7f)}.${(i >> 8) & 0xff}.${(i & 0xff) || 1}`;
function pedir(metodo, url, { corpo, token, de = 1, espera = 60_000 } = {}) {
  const dados = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo)); const t = performance.now();
  return new Promise((res) => {
    const fim = (s, j, txt) => res({ s, j, txt, ms: performance.now() - t });
    const r = http.request({ host: U.hostname, port: U.port, method: metodo, path: url, localAddress: ip(de), agent: agente, timeout: espera,
      headers: { 'content-type': 'application/json', ...(dados ? { 'content-length': dados.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (x) => {
      const p = []; x.on('data', (c) => p.push(c)); x.on('error', (e) => fim(0, null, e.message));
      x.on('end', () => { const txt = Buffer.concat(p).toString('utf8'); let j = null; try { j = JSON.parse(txt); } catch { /* texto */ } fim(x.statusCode, j, txt); });
    });
    r.on('timeout', () => r.destroy(new Error('tempo esgotado'))); r.on('error', (e) => fim(0, null, e.message));
    if (dados) r.write(dados); r.end();
  });
}
const diz = (r) => `${r.s} ${(r.j?.message ?? r.txt ?? '').toString().slice(0, 140)}`;
const tk = (r) => r.j?.tokens?.accessToken ?? r.j?.accessToken;
async function varios(lista, quantos, fn) {
  const out = new Array(lista.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(quantos, lista.length) }, async () => { while (k < lista.length) { const i = k++; out[i] = await fn(lista[i], i).catch((e) => ({ erro: e.message })); } }));
  return out;
}
const conta = (mapa, chave) => { mapa[chave] = (mapa[chave] ?? 0) + 1; };

/* ── nomes e preços fictícios, coerentes com o ramo ── */
const PROVINCIAS = ['Luanda', 'Benguela', 'Huambo', 'Huíla', 'Cabinda', 'Malanje', 'Uíge', 'Namibe'];
const RAMOS = [['Mercearia', 'RETAIL'], ['Farmácia', 'RETAIL'], ['Boutique', 'RETAIL'], ['Ferragens', 'RETAIL'], ['Eletrónica', 'RETAIL'], ['Cosmética', 'RETAIL'], ['Papelaria', 'RETAIL'], ['Oficina', 'SERVICES']];
const LUGARES = ['Palanca', 'Imbondeiro', 'Kianda', 'Mussulo', 'Welwitschia', 'Kwanza', 'Cunene', 'Maiombe', 'Kissama', 'Talatona'];
const BENS = { Mercearia: ['Arroz 5 kg', 'Óleo 1 L', 'Massa', 'Açúcar', 'Leite', 'Sabão', 'Sal', 'Farinha', 'Atum', 'Café'], Farmácia: ['Máscara', 'Álcool gel', 'Penso', 'Termómetro', 'Vitamina C', 'Luvas'], Boutique: ['Vestido', 'Camisa', 'Calças', 'Sapato', 'Bolsa', 'Cinto'], Ferragens: ['Martelo', 'Prego', 'Tinta', 'Cimento', 'Torneira', 'Fechadura'], Eletrónica: ['Cabo USB', 'Carregador', 'Auricular', 'Rato', 'Teclado', 'Pilhas'], Cosmética: ['Creme', 'Batom', 'Perfume', 'Champô', 'Escova', 'Verniz'], Papelaria: ['Caderno', 'Caneta', 'Resma A4', 'Agrafador', 'Pasta', 'Lápis'], Oficina: ['Óleo motor', 'Filtro', 'Vela', 'Pastilhas', 'Correia', 'Lâmpada'] };
const lista = Array.from({ length: EMPRESAS }, (_, i) => { const [ramo, tipo] = RAMOS[i % RAMOS.length]; return { i, ramo, tipo, nome: `${ramo} ${LUGARES[(i * 7) % LUGARES.length]} ${i + 1}`, dono: `dono${i}@mundo.test`, gerente: `gerente${i}@mundo.test`, caixa: `caixa${i}@mundo.test` }; });

/* ── medidor de recursos: API (/proc), ligações, bloqueios e esperas da base ── */
// Se a base cair a meio, regista-se e volta-se a ligar: queremos saber que caiu, não morrer com ela.
let c0 = await db(); let quedas = 0;
const ligar = (c) => { c.on('error', (e) => { quedas++; rel.motivos[`base caiu: ${e.message}`] = quedas; c0 = null; }); return c; }; ligar(c0);
const q = async (sql, p) => { for (let i = 0; ; i++) { try { c0 ??= ligar(await db()); return (await c0.query(sql, p)).rows; } catch (e) { if (i >= 20 || !/terminat|ECONN|starting up|recovery|shutting|not queryable|closed/i.test(e.message)) throw e; c0 = null; await sleep(1500); } } };
const pidApi = (() => { try { return fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).find((d) => { try { return fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').startsWith('node\0dist/main.js'); } catch { return false; } }) ?? null; } catch { return null; } })();
const cpuTicks = () => { if (!pidApi) return 0; try { const s = fs.readFileSync(`/proc/${pidApi}/stat`, 'utf8').split(') ')[1].split(' '); return Number(s[11]) + Number(s[12]); } catch { return 0; } };
const memApi = () => { try { return Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pidApi}/status`, 'utf8'))[1]) / 1024; } catch { return 0; } };
function medidor() {
  let vivo = true; const a = []; let tk0 = cpuTicks(), tt = Date.now(); let dl0 = null;
  const corre = (async () => {
    let m = await db(); m.on('error', () => { m = null; });
    while (vivo) {
      await sleep(1000); const agora = Date.now(); const t1 = cpuTicks();
      m ??= await db().catch(() => null); if (!m) continue;
      const r = (await m.query(`SELECT (SELECT COUNT(*) FROM pg_stat_activity WHERE datname = current_database())::int AS lig,
        (SELECT COUNT(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock')::int AS esperas, (SELECT COUNT(*) FROM pg_locks)::int AS bloqueios,
        (SELECT deadlocks FROM pg_stat_database WHERE datname = current_database())::int AS dl`).catch(() => ({ rows: [{}] }))).rows[0];
      dl0 ??= r.dl; a.push({ cpu: ((t1 - tk0) / 100) / ((agora - tt) / 1000) * 100, mem: memApi(), ...r }); tk0 = t1; tt = agora;
    }
    await m?.end().catch(() => undefined);
  })();
  return async () => { vivo = false; await corre; const max = (k) => Math.max(0, ...a.map((x) => x[k] ?? 0)); return { cpu: Math.round(a.reduce((s, x) => s + x.cpu, 0) / (a.length || 1)), mem: Math.round(max('mem')), ligacoes: max('lig'), esperas: max('esperas'), bloqueios: max('bloqueios'), deadlocks: (a.at(-1)?.dl ?? 0) - (dl0 ?? 0) }; };
}
const gravar = () => fs.writeFileSync(`${OUT}/mundo.json`, JSON.stringify({ ...rel, fim: new Date().toISOString(), duracao: seg(t0) }, null, 1));

try {
  /* ═══ 1. NASCER ═══ */
  let t = Date.now(); let marco = Date.now(); const ritmo = []; let feitas = 0;
  await varios(lista, 6, async (e) => {
    const r = await pedir('POST', '/onboarding/register-simple', { corpo: signup({ email: e.dono, password: PASS, planTier: 'ENTERPRISE', businessType: e.tipo }), de: 1000 + e.i, espera: 180_000 });
    if (!(r.s < 300 && tk(r))) { conta(rel.motivos, `registo: ${diz(r)}`); return; }
    e.token = tk(r); e.schema = jwtPayload(e.token).tenantSchema; e.code = r.j.companyCode; e.viva = true;
    const s = await pedir('POST', '/onboarding/complete-setup', { token: e.token, corpo: { name: e.nome, nif: `5${String(400000000 + e.i)}` }, de: 1000 + e.i });
    if (s.s >= 300) conta(rel.motivos, `arranque: ${diz(s)}`);
    feitas++; if (feitas % 100 === 0) { ritmo.push([feitas, round2((Date.now() - marco) / 100)]); console.log(`     ${feitas} empresas (${round2((Date.now() - marco) / 100)} ms cada)`); marco = Date.now(); }
  });
  let vivas = lista.filter((e) => e.viva);
  rel.fases.empresas = { ms: Date.now() - t, ritmo };
  prova('N-1', `${EMPRESAS} empresas registam-se pela API`, vivas.length === EMPRESAS, `${vivas.length} em ${seg(t)}; ms por empresa ao longo do crescimento: ${ritmo.map((r) => r.join('→')).join(' · ')}`);

  t = Date.now(); let nProd = 0, nFunc = 0, nForn = 0, nCli = 0;
  await varios(vivas, 12, async (e) => {
    const o = { token: e.token, de: 1000 + e.i };
    for (const [email, role, nome] of [[e.gerente, 'STORE_MANAGER', 'Gerente'], [e.caixa, 'CASHIER', 'Caixa']]) {
      const r = await pedir('POST', '/staff/users', { ...o, corpo: { name: `${nome} ${e.i}`, email, role, password: PASS, pin: String(100000 + ((e.i * 7919 + (role === 'CASHIER' ? 1 : 0)) % 899999)), mustResetPw: false } });
      if (r.s < 300) nFunc++; else conta(rel.motivos, `funcionário: ${diz(r)}`);
    }
    e.produtos = [];
    for (let k = 0; k < PRODUTOS; k++) {
      const bem = BENS[e.ramo][k % BENS[e.ramo].length]; const custo = 200 + ((e.i * 131 + k * 977) % 9000); const iva = k % 4 === 3 ? 'ISE' : 'NOR';
      const r = await pedir('POST', '/pos/products', { ...o, corpo: { code: `P${k}`, name: `${bem} ${k + 1}`, ivaCode: iva, ...(iva === 'ISE' ? { exemptionCode: 'M10' } : {}), unitPrice: Math.round(custo * 1.35), costPrice: custo, stockQty: 100, unit: 'UN' } });
      if (r.s < 300) { nProd++; e.produtos.push({ id: r.j.id, code: `P${k}`, preco: Math.round(custo * 1.35), iva }); } else conta(rel.motivos, `produto: ${diz(r)}`);
    }
    const f = await pedir('POST', '/erp/suppliers', { ...o, corpo: { code: 'F1', name: `Fornecedor ${e.i}`, nif: `54${String(e.i).padStart(8, '0')}` } }); if (f.s < 300) nForn++;
    const c = await pedir('POST', '/pos/customers', { ...o, corpo: { name: `Cliente ${e.i}`, phone: `92${String(1000000 + e.i).padStart(7, '0')}` } }); if (c.s < 300) { nCli++; e.cliente = c.j.id; }
  });
  prova('N-2', 'cada empresa contrata um gerente e um caixa', nFunc === vivas.length * 2, `${nFunc} funcionários`);
  prova('N-3', 'cada empresa cria os seus produtos com stock', nProd === vivas.length * PRODUTOS, `${nProd} produtos, ${nForn} fornecedores, ${nCli} clientes em ${seg(t)}`);

  await q(`INSERT INTO nexus_public.kwanza_associates (id, name, phone, email, "passwordHash", code, status, province, interests, "createdAt", "updatedAt")
    SELECT gen_random_uuid(), 'Associado ' || g, '95' || lpad(g::text, 7, '0'), 'associado' || g || '@mundo.test', 'x', upper(substr(md5(g::text || 'm'), 1, 6)), 'ACTIVE', $2, ARRAY['Moda'], now(), now()
    FROM generate_series(1, $1::int) g ON CONFLICT DO NOTHING`, [ASSOCIADOS, PROVINCIAS[0]]);
  const nAss = (await q(`SELECT COUNT(*)::int AS n FROM nexus_public.kwanza_associates`))[0].n;
  prova('N-4', `${ASSOCIADOS} associados no LPS Kwanza`, nAss >= ASSOCIADOS * 0.97, nAss);

  /* ═══ 2. VIVER ═══ */
  // Os caixas entram SEM código de empresa, como na vida real: só e-mail e senha.
  t = Date.now(); const lat = [];
  await varios(vivas, 24, async (e) => { const r = await pedir('POST', '/auth/login', { corpo: { email: e.caixa, password: PASS }, de: 20000 + e.i }); lat.push(r.ms); if (r.s < 300) e.tCaixa = tk(r); else { e.semLogin = diz(r); conta(rel.motivos, `login do caixa: ${diz(r)}`); } });
  const entram = vivas.filter((e) => e.tCaixa); const primeira = vivas.findIndex((e) => !e.tCaixa);
  prova('V-1', 'os caixas de TODAS as empresas entram só com e-mail e senha', entram.length === vivas.length, `${entram.length}/${vivas.length}; 1.ª que falha: ${primeira < 0 ? 'nenhuma' : `empresa ${primeira + 1} (${vivas[primeira].semLogin})`}; p50 ${Math.round(pct(lat, 50))} ms, p95 ${Math.round(pct(lat, 95))} ms`);
  rel.numeros.loginP50 = Math.round(pct(lat, 50)); rel.numeros.loginP95 = Math.round(pct(lat, 95));
  await varios(vivas.filter((e) => !e.tCaixa), 24, async (e) => { const r = await pedir('POST', '/auth/login', { corpo: { companyCode: e.code, email: e.caixa, password: PASS }, de: 20000 + e.i }); e.tCaixa = tk(r); });
  const ativas = vivas.filter((e) => e.tCaixa && e.produtos.length);

  t = Date.now(); let nV = 0, nDup = 0, nDev = 0, nAnul = 0; const latV = []; const r2 = round2;
  await varios(ativas, 40, async (e) => {
    const o = { token: e.tCaixa, de: 20000 + e.i }; e.posto = `posto-${e.i}-${randomUUID().slice(0, 8)}`; e.vendas = []; e.esperado = Object.fromEntries(e.produtos.map((p) => [p.code, 100]));
    await pedir('POST', '/devices/register', { ...o, corpo: { deviceKey: e.posto, name: 'Caixa 1', platform: 'windows' } });
    const ab = await pedir('POST', '/cashbox/session/open', { ...o, corpo: { openingFloat: 5000, deviceKey: e.posto } }); if (ab.s >= 300) conta(rel.motivos, `abrir caixa: ${diz(ab)}`);
    for (let k = 0; k < VENDAS; k++) {
      const linhas = [...new Set([k % e.produtos.length, (k * 3 + 1) % e.produtos.length])].map((x, j) => ({ productCode: e.produtos[x].code, quantity: 1 + ((k + j) % 3) }));
      const corpo = { lines: linhas, paymentType: ['CASH', 'CASH', 'CARD', 'TRANSFER'][k % 4], deviceKey: e.posto, clientOpId: randomUUID(), ...(k % 3 === 0 && e.cliente ? { customerId: e.cliente } : {}) };
      const [r, dup] = await Promise.all([pedir('POST', '/pos/invoices', { ...o, corpo }), k === 1 ? pedir('POST', '/pos/invoices', { ...o, corpo }) : null]);
      latV.push(r.ms); if (r.s >= 300) { conta(rel.motivos, `venda: ${diz(r)}`); continue; }
      nV++; e.vendas.push({ id: r.j.id, linhas, total: Number(r.j.grossTotal), tipo: corpo.paymentType, numero: r.j.number }); for (const l of linhas) e.esperado[l.productCode] -= l.quantity;
      if (dup && dup.s < 300 && dup.j.number === r.j.number) nDup++;
    }
    // Uma devolução e uma anulação, feitas pelo dono.
    const [a, b] = e.vendas; const d = { token: e.token, de: 1000 + e.i };
    if (a) { const l = a.linhas[0]; const r = await pedir('POST', `/pos/invoices/${a.id}/return`, { ...d, corpo: { items: [{ productCode: l.productCode, quantity: 1 }], reason: 'Artigo com defeito', clientOpId: randomUUID() } }); if (r.s < 300) { nDev++; e.esperado[l.productCode] += 1; } else conta(rel.motivos, `devolução: ${diz(r)}`); }
    if (b) { const r = await pedir('POST', `/pos/invoices/${b.id}/cancel`, { ...d, corpo: { reason: 'Cliente desistiu da compra' } }); if (r.s < 300) { nAnul++; for (const l of b.linhas) e.esperado[l.productCode] += l.quantity; } else conta(rel.motivos, `anulação: ${diz(r)}`); }
  });
  const segV = (Date.now() - t) / 1000;
  prova('V-2', 'as vendas de todas as empresas passam', nV === ativas.length * VENDAS, `${nV}/${ativas.length * VENDAS} em ${segV.toFixed(1)} s (${(nV / segV).toFixed(1)}/s), p95 ${Math.round(pct(latV, 95))} ms`);
  prova('V-3', 'duplo clique dá sempre um só documento', nDup === ativas.length, `${nDup}/${ativas.length}`);
  prova('V-4', 'devoluções e anulações', nDev === ativas.length && nAnul === ativas.length, `${nDev} devoluções, ${nAnul} anulações`);

  /* ═══ 3. PROVAR ═══ */
  const erros = { stock: [], mov: [], serie: [], painel: [], isol: [], caixa: [] };
  await varios(ativas, 6, async (e) => {
    const S = `"${e.schema}"`; const o = { token: e.token, de: 1000 + e.i };
    const st = await q(`SELECT p.code, p.stock_qty::float AS q, COALESCE((SELECT SUM(si.quantity) FROM ${S}.stock_items si WHERE si.product_id = p.id), 0)::float AS s FROM ${S}.products p`);
    for (const l of st) { if (l.q !== e.esperado[l.code]) erros.stock.push(`${e.i}/${l.code}: ${l.q} ≠ ${e.esperado[l.code]}`); if (l.q !== l.s) erros.mov.push(`${e.i}/${l.code}: ${l.q} ≠ ${l.s}`); }
    const num = await q(`SELECT number FROM ${S}.invoices`); if (new Set(num.map((x) => x.number)).size !== num.length) erros.serie.push(e.i);
    const outra = ativas[(ativas.indexOf(e) + 1) % ativas.length];
    const [painel, prod, alheia, caixa] = await Promise.all([pedir('GET', '/dashboard/sales/today', o), pedir('GET', '/pos/products?limit=100', o), outra !== e && outra.vendas[0] ? pedir('GET', `/pos/invoices/${outra.vendas[0].id}`, o) : null, pedir('GET', '/cashbox/report/x', { token: e.tCaixa, de: 20000 + e.i })]);
    e.painel = painel.j;
    // Mesma regra do sistema: FT/FS válidas menos devoluções parciais de documentos não anulados.
    const liq = (await q(`SELECT ((SELECT COALESCE(SUM(gross_total), 0) FROM ${S}.invoices WHERE status = 'N' AND doc_type IN ('FT','FS')) - (SELECT COALESCE(SUM(nc.gross_total), 0) FROM ${S}.invoices nc JOIN ${S}.invoices o ON o.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND nc.status = 'N' AND o.status <> 'A'))::float AS t`).catch((x) => [{ erro: x.message }]))[0];
    if (liq.erro) erros.painel.push(`${e.i}: ${liq.erro}`);
    const mostrado = Number(painel.j?.grossTotal ?? NaN);
    if (!liq.erro && !(Math.abs(mostrado - liq.t) <= 0.05)) erros.painel.push(`${e.i}: painel ${mostrado} ≠ documentos ${liq.t}`);
    if ((prod.j?.items ?? prod.j ?? []).length !== PRODUTOS) erros.isol.push(`${e.i}: vê ${(prod.j?.items ?? prod.j ?? []).length} produtos`);
    if (alheia && alheia.s < 400) erros.isol.push(`${e.i} leu a fatura de ${outra.i} (${alheia.s})`);
    if (caixa.s < 300) e.esperadoCaixa = Number(caixa.j?.expectedCash ?? caixa.j?.expected ?? 0); else conta(rel.motivos, `relatório X: ${diz(caixa)}`);
  });
  const dizE = (l) => (l.length ? `${l.length} erros: ${l.slice(0, 3).join(' | ')}` : `${ativas.length} empresas`);
  prova('P-1', 'stock de cada produto = 100 − vendido + devolvido + anulado', !erros.stock.length, dizE(erros.stock));
  prova('P-2', 'stock do produto = soma dos armazéns', !erros.mov.length, dizE(erros.mov));
  prova('P-3', 'numeração fiscal sem repetidos em nenhuma empresa', !erros.serie.length, dizE(erros.serie));
  prova('P-4', 'o painel mostra o mesmo que os documentos', !erros.painel.length, `${dizE(erros.painel)}; ex.: ${JSON.stringify(ativas[0]?.painel ?? null).slice(0, 160)}`);
  prova('P-5', 'nenhuma empresa vê dados de outra', !erros.isol.length, dizE(erros.isol));
  const fechos = await varios(ativas, 24, (e) => pedir('POST', '/cashbox/session/close', { token: e.tCaixa, de: 20000 + e.i, corpo: { countedCash: e.esperadoCaixa ?? 0 } }));
  const difs = fechos.filter((r) => r.s < 300 && Math.abs(Number(r.j?.difference ?? 0)) > 0.05).length;
  prova('P-6', 'todas as caixas fecham sem diferença', fechos.every((r) => r.s < 300) && !difs, `${fechos.filter((r) => r.s < 300).length}/${ativas.length} fechadas, ${difs} com diferença${fechos.some((r) => r.s >= 300) ? ' — ' + diz(fechos.find((r) => r.s >= 300)) : ''}`);
  const cat = (await q(`SELECT (SELECT COUNT(*) FROM pg_class WHERE relkind = 'r')::int AS tabelas, (SELECT COUNT(*) FROM pg_class WHERE relkind = 'i')::int AS indices, pg_database_size(current_database())::bigint AS bytes`))[0];
  Object.assign(rel.numeros, { empresas: vivas.length, funcionarios: nFunc, associados: nAss, produtos: nProd, fornecedores: nForn, clientes: nCli, vendas: nV, devolucoes: nDev, anulacoes: nAnul, tabelas: cat.tabelas, indices: cat.indices, baseMB: Math.round(Number(cat.bytes) / 1048576) });
  gravar();

  /* ═══ 4. CARGA ═══ */
  await varios(ativas, 24, (e) => pedir('POST', '/cashbox/session/open', { token: e.tCaixa, de: 20000 + e.i, corpo: { openingFloat: 0, deviceKey: e.posto } }));
  console.log('\nutiliz.  ped/s  vendas/s  erros   p50    p95    p99   login95  CPU%  MB  lig. bloq. esperas deadl.');
  for (const vus of NIVEIS) {
    const fim = Date.now() + SEGUNDOS * 1000; const l = [], lg = [], falhas = {}; let ped = 0, er = 0, ven = 0; const parar = medidor();
    const passo = async (r) => { ped++; l.push(r.ms); if (r.s === 0 || r.s >= 500 || r.s === 429) { er++; conta(falhas, diz(r).slice(0, 90)); } return r; };
    await Promise.all(Array.from({ length: vus }, async (_, v) => {
      const e = ativas[(v * 37) % ativas.length]; let token = e.tCaixa; const de = 40000 + v; await sleep(Math.random() * 2000);
      for (let k = v; Date.now() < fim; k++) {
        const o = { token, de }; const z = k % 10;
        if (z === 0) { const r = await passo(await pedir('POST', '/auth/login', { corpo: { companyCode: e.code, email: e.caixa, password: PASS }, de })); lg.push(r.ms); token = tk(r) ?? token; }
        else if (z <= 3) await passo(await pedir('GET', `/pos/products?q=${encodeURIComponent(BENS[e.ramo][k % 6].slice(0, 4))}`, o));
        else if (z <= 6) { const r = await passo(await pedir('POST', '/pos/invoices', { ...o, corpo: { lines: [{ productCode: `P${k % PRODUTOS}`, quantity: 1 }], paymentType: 'CASH', deviceKey: e.posto, clientOpId: randomUUID() } })); if (r.s < 300) ven++; else if (r.s < 500 && r.s !== 0) conta(falhas, `venda ${diz(r)}`.slice(0, 90)); }
        else if (z === 7) await passo(await pedir('GET', '/dashboard/sales/today', { token: e.token, de }));
        else if (z === 8) await passo(await pedir('GET', '/pos/customers?limit=50', o));
        else await passo(await pedir('GET', '/cashbox/session/current', o));
        await sleep(500 + Math.random() * 1000); // uma pessoa a trabalhar, não um robô
      }
    }));
    const rec = await parar(); const linha = { vus, pedidosS: round2(ped / SEGUNDOS), vendasS: round2(ven / SEGUNDOS), erros: round2((er / (ped || 1)) * 100), p50: Math.round(pct(l, 50)), p95: Math.round(pct(l, 95)), p99: Math.round(pct(l, 99)), loginP95: Math.round(pct(lg, 95)), ...rec, falhas };
    rel.carga.push(linha); gravar();
    console.log([vus, linha.pedidosS, linha.vendasS, `${linha.erros}%`, linha.p50, linha.p95, linha.p99, linha.loginP95, rec.cpu, rec.mem, rec.ligacoes, rec.bloqueios, rec.esperas, rec.deadlocks].map((x) => String(x).padEnd(8)).join(''), Object.keys(falhas).length ? JSON.stringify(falhas).slice(0, 300) : '');
    if (linha.erros > 20 || linha.p95 > 20_000) { console.log(`     paragem: limite atingido com ${vus} utilizadores`); break; }
  }
  const boa = rel.carga.filter((x) => x.erros < 1 && x.p95 < 2000).at(-1);
  rel.numeros.capacidade = boa?.vus ?? 0;
  prova('C-1', 'a carga não deixa documentos repetidos nem deadlocks', rel.carga.every((x) => x.deadlocks === 0), `capacidade confortável (p95 < 2 s, < 1 % de erros): ${boa?.vus ?? 0} utilizadores`);
  prova('C-3', 'a base de dados nunca caiu', quedas === 0, `${quedas} quedas`);
  const vivo = await pedir('GET', '/health'); prova('C-2', 'a API continua de pé depois da carga', vivo.s === 200, diz(vivo).slice(0, 80));
} catch (e) { prova('X', 'a simulação chegou ao fim', false, e.stack); }

console.log(`\nmotivos de recusa: ${JSON.stringify(rel.motivos, null, 1)}`);
gravar(); await c0?.end().catch(() => undefined);
const N = rel.numeros; const md = [`## Mundo LPS (dados fictícios) — ${seg(t0)}`, '', `${N.empresas ?? 0} empresas · ${N.funcionarios ?? 0} funcionários · ${N.associados ?? 0} associados · ${N.produtos ?? 0} produtos · ${N.vendas ?? 0} vendas · ${N.tabelas ?? '?'} tabelas · ${N.baseMB ?? '?'} MB`, '', '| | Prova | Detalhe |', '|---|---|---|', ...rel.provas.map((p) => `| ${p.ok ? '✅' : '❌'} | ${p.id} ${p.desc} | ${p.extra.replace(/\|/g, '/').replace(/\n/g, ' ')} |`), '', '| Utilizadores | Pedidos/s | Vendas/s | Erros | p50 | p95 | p99 | Login p95 | CPU API | Memória | Ligações | Bloqueios |', '|---|---|---|---|---|---|---|---|---|---|---|---|', ...rel.carga.map((c) => `| ${c.vus} | ${c.pedidosS} | ${c.vendasS} | ${c.erros} % | ${c.p50} ms | ${c.p95} ms | ${c.p99} ms | ${c.loginP95} ms | ${c.cpu} % | ${c.mem} MB | ${c.ligacoes} | ${c.bloqueios} |`)].join('\n');
fs.writeFileSync(`${OUT}/mundo.md`, md);
process.exit(rel.provas.every((p) => p.ok) ? 0 : 1);
