/**
 * LPS Kwanza simulado numa cópia do sistema (CI: kwanza-simulacao.yml). Nunca apontar à produção.
 *
 * Empresas com milhares de produtos (alguns com dados estranhos), milhares de associados, afiliações,
 * publicações com imagens, compras com o código do associado, pagamentos, comissões, saques e
 * contratempos: API reiniciada a meio das compras, ligações à base cortadas, pedidos em simultâneo.
 * Cada verificação escreve «OK» ou «ERRO» e o resumo vai para resultado.md.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(path.resolve(process.env.NODE_PATH ?? '.', 'x.js'));
const { Client } = require('pg');

const OUT = process.env.OUT ?? '.';
const N_ASSOC = Math.max(30, Number(process.env.ASSOCIADOS) || 1000);
const N_VENDAS = Math.max(20, Number(process.env.VENDAS) || 600);
const PORT = Number(process.env.PORT) || 3000;
const API_DIR = path.resolve('apps/api');
const linhas = [];
let erros = 0;
const log = (t) => { linhas.push(t); console.log(t); };
const ok = (c, t) => { if (!c) erros++; log(`${c ? 'OK  ' : 'ERRO'} ${t}`); return c; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const t0 = Date.now();
const secs = (t) => ((Date.now() - t) / 1000).toFixed(1) + ' s';

/* ── API (processo próprio, para poder reiniciar a meio) ── */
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

/* ── HTTP: cada pessoa simulada vem de um IP próprio (127.x.y.z), como na vida real ── */
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const ipOf = (i) => `127.${1 + ((i >> 16) & 0xff)}.${(i >> 8) & 0xff}.${(i & 0xff) || 1}`;
const tempos = {};
function req(method, url, body, { token, ip = '127.0.0.1', timeout = 60_000 } = {}) {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const t = Date.now();
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: url, localAddress: ip, agent: ip === '127.0.0.1' ? agent : undefined, timeout,
      headers: { 'content-type': 'application/json', ...(data ? { 'content-length': data.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(parts).toString('utf8');
        let j = null; try { j = JSON.parse(txt); } catch { /* texto */ }
        const k = `${method} ${url.replace(/\/[0-9a-f-]{36}/g, '/:id').replace(/\?.*$/, '').replace(/\/(?:p|l|loja)\/[^/]+.*$/, '/…')}`;
        (tempos[k] ??= []).push(Date.now() - t);
        resolve({ s: res.statusCode, j, txt, bytes: Buffer.concat(parts).length });
      });
    });
    r.on('timeout', () => r.destroy(new Error('tempo esgotado')));
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const msg = (r) => `${r.s} ${(r.j?.message ?? r.txt ?? '').toString().slice(0, 160)}`;
/** Corre `fn` sobre a lista com `n` de cada vez. */
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i).catch((e) => ({ erro: String(e?.message ?? e) })); } }));
  return out;
}

/** Envia em blocos de 500, como a app faz; devolve o primeiro erro (ou a última resposta). */
async function emBlocos(items, fn) { let r = { s: 200 }; for (let i = 0; i < items.length; i += 500) { r = await fn(items.slice(i, i + 500)); if (!(r.s < 300)) return r; } return r; }

/* ── base de dados ── */
const db = new Client({ connectionString: process.env.DATABASE_URL });
const q = (sql, p) => db.query(sql, p).then((r) => r.rows);

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
/** Documento de identidade de teste (PDF mínimo, como o servidor exige). */
const DOC = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n% documento de teste da simulacao do LPS Kwanza\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n').toString('base64');
const NOMES = ['Vestido', 'Sapato', 'Bolsa', 'Perfume', 'Creme', 'Batom', 'Peruca', 'Óleo de rícino', 'Escova', 'Colar', 'Brinco', 'Sandália'];

try {
  await db.connect();
  startApi();
  ok(await apiUp(), `a API arrancou (${secs(t0)})`);

  // ── 1. Plataforma e empresas ──
  const sa = await req('POST', '/auth/super-admin/login', { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD });
  ok(sa.s < 300 && !!(sa.j?.accessToken ?? sa.j?.tokens?.accessToken), `super admin entra (${msg(sa)})`);
  const saTok = sa.j?.accessToken ?? sa.j?.tokens?.accessToken;
  const empresas = [];
  for (const [i, nome, nProd] of [[1, 'Loja Grande', 2600], [2, 'Loja Media', 400], [3, 'Loja Pequena', 40]]) {
    const r = await req('POST', '/onboarding/register-simple', { email: `empresa${i}@simulacao.test`, phone: `92300000${i}`, password: 'Empresa-Sim-2026', planTier: 'BUSINESS', businessType: 'RETAIL', acceptTerms: true, termsVersion: '2026-12-16', nif: `50000000${i}` }, { ip: ipOf(900 + i) });
    if (!ok(r.s < 300 && r.j?.tokens, `empresa «${nome}» regista-se (${msg(r)})`)) continue;
    const c = (await q(`SELECT id, code, "schemaName" FROM nexus_public.companies WHERE code = $1`, [r.j.companyCode]))[0];
    const ap = await req('POST', `/super-admin/tenants/${c.id}/approve`, {}, { token: saTok });
    ok(ap.s < 300 || /não está pendente/.test(msg(ap)), `empresa «${nome}» aprovada ou já ativa (${msg(ap)})`);
    // Sem passar pelo assistente de arranque: a simulação só precisa da empresa ativa.
    await q(`UPDATE nexus_public.companies SET status = 'ACTIVE', name = $2 WHERE id = $1`, [c.id, nome]);
    const lg = await req('POST', '/auth/login', { companyCode: c.code, email: `empresa${i}@simulacao.test`, password: 'Empresa-Sim-2026' });
    const tok = lg.j?.accessToken ?? lg.j?.tokens?.accessToken ?? r.j.tokens.accessToken;
    ok(!!tok, `empresa «${nome}» entra (${lg.s})`);
    empresas.push({ ...c, nome, nProd, tok });
  }

  // ── 2. Produtos (alguns com dados que costumam partir importações) ──
  for (const e of empresas) {
    const S = `"${e.schemaName}"`;
    await q(`UPDATE ${S}.company_settings SET allow_negative_stock = TRUE`).catch(() => undefined);
    const vals = [];
    for (let k = 0; k < e.nProd; k++) {
      let name = `${pick(NOMES)} ${k}`;
      if (k % 97 === 5) name = `${pick(NOMES)} 😀 ${k}`;
      if (k % 211 === 7) name = `Produto partido ${k} \uD83D`; // metade de um emoji (importações de Excel)
      if (k % 173 === 9) name = `Aspas "duplas" e 'simples' \\ barra ${k}`;
      const price = k % 151 === 3 ? 0 : 500 + rnd(40000);
      const stock = k % 199 === 11 ? 99999999999 : k % 13 === 0 ? 0 : 1 + rnd(200);
      const img = k % 3 === 0 ? `https://ficheiros.exemplo.test/p/${k}.jpg` : k % 50 === 1 ? PNG : null;
      vals.push([`P${String(k).padStart(5, '0')}`, name, price, stock, img]);
    }
    for (let k = 0; k < vals.length; k += 500) {
      const chunk = vals.slice(k, k + 500);
      const params = []; const rows = chunk.map((v, j) => { params.push(...v); const b = j * 5; return `($${b + 1}, $${b + 2}, 'OUT', 'Isento', $${b + 3}, $${b + 4}, $${b + 5}, TRUE)`; });
      await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, image_url, shared_stock) VALUES ${rows.join(',')} ON CONFLICT (code) DO NOTHING`, params)
        .catch(async (err) => { log(`     produtos: bloco recusado (${err.message}); um a um`); for (const v of chunk) await q(`INSERT INTO ${S}.products (code, name, iva_code, exemption_reason, unit_price, stock_qty, image_url, shared_stock) VALUES ($1,$2,'OUT','Isento',$3,$4,$5,TRUE) ON CONFLICT DO NOTHING`, v).catch(() => undefined); });
    }
    const n = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.products`))[0].n;
    ok(n >= e.nProd * 0.98, `«${e.nome}»: ${n} produtos criados`);
    // A empresa publica TODOS no LPS Kwanza (10 %, preço próprio até 25 %).
    const tp = Date.now();
    const pub = await req('POST', '/ecommerce/kwanza/products/bulk', { all: true, published: true, percent: 10, mode: 'OPEN', allowMarkup: true, maxMarkupPct: 25 }, { token: e.tok, timeout: 300_000 });
    ok(pub.s < 300, `«${e.nome}»: publicar todos (${msg(pub)}) em ${secs(tp)}`);
    const pubN = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.products WHERE kwanza_published`))[0].n;
    const live = (await q(`SELECT COUNT(*)::int AS n FROM nexus_public.kwanza_listings WHERE "companyId" = $1 AND active`, [e.id]))[0].n;
    const semPreco = (await q(`SELECT COUNT(*)::int AS n FROM ${S}.products WHERE kwanza_published AND unit_price <= 0`))[0].n;
    log(`     publicados ${pubN} · no mercado ${live} · sem preço ${semPreco} · resposta ${JSON.stringify(pub.j?.marketplace ?? null)}`);
    ok(live >= pubN - semPreco - (pub.j?.marketplace?.failed ?? 0) && live > 0, `«${e.nome}»: todos os publicados com preço estão no mercado (${live} de ${pubN})`);
    ok(live > 500 || pubN <= 500, `«${e.nome}»: passa dos 500 (o defeito da Loja da Mulher)`);
    e.codes = (await q(`SELECT "productCode" AS c, "grossPrice" AS g, "imageUrl" AS i FROM nexus_public.kwanza_listings WHERE "companyId" = $1 AND active`, [e.id])).map((r) => ({ c: r.c, g: Number(r.g), img: !!r.i, url: r.i ?? null }));
  }
  const grande = empresas[0];

  // ── 3. Associados: alguns pelo registo normal, o resto em massa ──
  const tr = Date.now();
  const reg = await pool(Array.from({ length: 25 }, (_, i) => i), 5, (i) => req('POST', '/kwanza/auth/register', {
    name: `Associado Registo ${i}`, phone: `94${String(1000000 + i).padStart(7, '0')}`, email: `assoc${i}@simulacao.test`, password: 'Assoc-2026', taxId: `00${String(4000000 + i)}LA04${i % 10}`,
    province: 'Luanda', interests: ['Moda'], document: DOC, acceptTerms: true, termsVersion: '2026-12-16',
  }, { ip: ipOf(1000 + i) }));
  const regOk = reg.filter((r) => r.s < 300).length;
  ok(regOk >= 23, `registo de associados pelo site: ${regOk}/25 em ${secs(tr)}${regOk < 25 ? ' — ' + reg.filter((r) => !(r.s < 300)).map((r) => r.erro ?? msg(r)).slice(0, 3).join(' | ') : ''}`);
  const modelo = (await q(`SELECT "passwordHash" FROM nexus_public.kwanza_associates WHERE email = 'assoc0@simulacao.test'`))[0]?.passwordHash;
  if (modelo) {
    const tm = Date.now();
    for (let k = 25; k < N_ASSOC; k += 1000) {
      const n = Math.min(1000, N_ASSOC - k);
      await q(`INSERT INTO nexus_public.kwanza_associates (id, name, phone, email, "passwordHash", code, status, province, interests, "createdAt", "updatedAt")
        SELECT gen_random_uuid(), 'Associado ' || g, '95' || lpad(g::text, 7, '0'), 'a' || g || '@simulacao.test', $1, upper(substr(md5(g::text || 'k'), 1, 6)), 'ACTIVE', 'Luanda', ARRAY['Moda'], now(), now()
        FROM generate_series($2::int, $3::int) g ON CONFLICT DO NOTHING`, [modelo, k, k + n - 1]);
    }
    const tot = (await q(`SELECT COUNT(*)::int AS n FROM nexus_public.kwanza_associates`))[0].n;
    ok(tot >= N_ASSOC * 0.97, `${tot} associados no sistema (${secs(tm)})`);
  }
  const todos = await q(`SELECT id, code, phone, email FROM nexus_public.kwanza_associates WHERE status = 'ACTIVE' ORDER BY "createdAt"`);

  // ── 4. Entrar: 300 associados ao mesmo tempo ──
  const ativos = todos.slice(0, Math.min(300, todos.length));
  const tl = Date.now();
  const logins = await pool(ativos, 40, (a, i) => req('POST', '/kwanza/auth/login', { login: a.phone, password: 'Assoc-2026' }, { ip: ipOf(5000 + i) }));
  ativos.forEach((a, i) => { a.tok = logins[i]?.j?.token; a.ip = ipOf(5000 + i); });
  const nLog = ativos.filter((a) => a.tok).length;
  ok(nLog >= ativos.length * 0.98, `${nLog}/${ativos.length} associados entram ao mesmo tempo em ${secs(tl)}${nLog < ativos.length ? ' — ' + logins.filter((r) => !r?.j?.token).map((r) => r.erro ?? msg(r)).slice(0, 3).join(' | ') : ''}`);
  const live = ativos.filter((a) => a.tok);
  if (!live.length) throw new Error('nenhum associado com sessão: a simulação não pode continuar');

  // ── 5. Mercado do associado: vê TODOS os produtos de todas as empresas ──
  const totalLive = empresas.reduce((s, e) => s + e.codes.length, 0);
  const tmk = Date.now();
  const mk = await pool(live.slice(0, 50), 25, (a) => req('GET', '/kwanza/market', undefined, { token: a.tok, ip: a.ip, timeout: 120_000 }));
  const tam = mk.map((r) => (Array.isArray(r.j) ? r.j.length : -1));
  ok(tam.every((n) => n === totalLive), `o mercado do associado mostra os ${totalLive} produtos (${[...new Set(tam)].join(', ')}) — 50 pedidos em ${secs(tmk)}, ${Math.round((mk[0]?.bytes ?? 0) / 1024)} KB`);
  ok(!mk.some((r) => (r.txt ?? '').includes('data:image')), 'o mercado não leva imagens em base64 (ficava pesado)');

  // ── 6. Afiliações e publicações ──
  const ta = Date.now();
  const afil = await pool(live, 20, (a, i) => {
    const e = i % 5 === 0 ? pick(empresas) : grande;
    const n = i % 10 === 0 ? e.codes.length : 20 + rnd(200); // alguns afiliam-se a TUDO
    const items = [...e.codes].sort(() => Math.random() - 0.5).slice(0, n).map((p) => ({ companyCode: e.code, productCode: p.c }));
    a.items = items; a.emp = e;
    return emBlocos(items, (b) => req('POST', '/kwanza/me/affiliations/bulk', { items: b }, { token: a.tok, ip: a.ip, timeout: 180_000 }));
  });
  const afErr = afil.filter((r) => !(r.s < 300));
  ok(!afErr.length, `${live.length} associados afiliam-se (até ${grande.codes.length} produtos cada) em ${secs(ta)}${afErr.length ? ' — ' + afErr.map((r) => r.erro ?? msg(r)).slice(0, 3).join(' | ') : ''}`);
  const tpb = Date.now();
  const pubs = await pool(live, 20, (a) => emBlocos(a.items, (b) => req('POST', '/kwanza/me/affiliations/publish', { items: b, published: true }, { token: a.tok, ip: a.ip, timeout: 180_000 })));
  ok(pubs.every((r) => r.s < 300), `publicam tudo em ${secs(tpb)} ${pubs.filter((r) => !(r.s < 300)).map((r) => r.erro ?? msg(r)).slice(0, 2).join(' | ')}`);
  // Um associado com TODOS os produtos: «Minhas associações» tem de os mostrar todos, com imagem quando a empresa a tem.
  const tudo = live.find((a, i) => i % 10 === 0 && a.emp === grande) ?? live[0];
  const minhas = await req('GET', '/kwanza/me/affiliations', undefined, { token: tudo.tok, ip: tudo.ip, timeout: 120_000 });
  const rows = Array.isArray(minhas.j) ? minhas.j : [];
  ok(rows.length === tudo.items.length, `minhas associações: ${rows.length} de ${tudo.items.length}`);
  const comImg = new Set(grande.codes.filter((p) => p.img).map((p) => p.c));
  const faltam = rows.filter((r) => comImg.has(r.productCode) && !r.imageUrl);
  ok(!faltam.length, `minhas associações: todos os produtos com imagem da empresa aparecem com ela (${faltam.length} sem)`);
  ok(!(minhas.txt ?? '').includes('data:image'), 'minhas associações sem base64');
  // O associado junta as suas imagens: as da empresa continuam.
  // Produto com imagem da empresa num endereço (não a imagem de teste igual à que o associado envia:
  // imagens iguais mostram-se uma só vez, e o teste falhava quando calhava esse produto).
  const comUrl = new Set(grande.codes.filter((p) => typeof p.url === 'string' && p.url.startsWith('https')).map((p) => p.c));
  const alvo = rows.find((r) => comUrl.has(r.productCode));
  if (alvo) {
    const sp = await req('PUT', '/kwanza/me/posts', { companyCode: alvo.companyCode, productCode: alvo.productCode, price: null, images: [PNG], videoUrl: null, caption: 'Promoção', published: true }, { token: tudo.tok, ip: tudo.ip });
    ok(sp.s < 300, `o associado publica com a sua imagem (${msg(sp)})`);
    const de = (await req('GET', '/kwanza/me/affiliations', undefined, { token: tudo.tok, ip: tudo.ip })).j?.find((r) => r.productCode === alvo.productCode);
    ok(de?.postImages?.length === 1 && de?.companyImages?.length >= 1, `a imagem da empresa continua com a do associado (${de?.postImages?.length} + ${de?.companyImages?.length})`);
    const lst = await req('GET', `/kwanza/listing/${encodeURIComponent(alvo.companyCode)}/${encodeURIComponent(alvo.productCode)}?a=${tudo.code}`);
    const g = [lst.j?.imageUrl, ...(lst.j?.gallery ?? [])].filter(Boolean);
    ok(g.length >= 2, `o cliente vê as duas imagens no produto (${g.length})`);
  }

  // ── 7. Compras (com contratempos a meio) ──
  const vendas = [];
  const orders = Array.from({ length: N_VENDAS }, (_, i) => i);
  const tv = Date.now();
  let reiniciou = false, cortou = false;
  const compras = pool(orders, 15, async (i) => {
    const a = pick(live);
    const linhas2 = Array.from({ length: 1 + rnd(3) }, () => ({ productCode: pick(a.items).productCode, quantity: 1 + rnd(3) }));
    const body = { companyCode: a.emp.code, associateCode: i % 17 === 0 ? 'ZZZZZZ' : a.code, lines: linhas2, name: `Cliente ${i}`, phone: `93${String(1000000 + i).padStart(7, '0')}`,
      address: 'Rua 1', province: 'Luanda', municipality: 'Belas', deliveryMethod: i % 2 ? 'DELIVERY' : 'PICKUP', geoLat: -8.9 + Math.random() / 10, geoLng: 13.2 + Math.random() / 10, geoAccuracy: 20, geoSource: 'GPS', geoConsent: true, device: `d${i}` };
    let r;
    for (let tent = 0; tent < 4; tent++) { r = await req('POST', '/kwanza/checkout', body, { ip: ipOf(20000 + i) }).catch((e) => ({ s: 0, erro: e.message })); if (r.s !== 0 && r.s < 500) break; await wait(1500); }
    vendas.push({ i, a, r, body });
    return r;
  });
  // Contratempos: a API cai a meio das compras e volta; depois, as ligações à base são cortadas.
  await wait(8000); reiniciou = await restartApi(); log(`     contratempo: API reiniciada a meio das compras (${reiniciou ? 'voltou' : 'NÃO voltou'})`);
  await wait(5000); await q(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'nexus' AND pid <> pg_backend_pid()`).catch(() => undefined); cortou = true; log('     contratempo: ligações da API à base cortadas');
  await db.end().catch(() => undefined); await wait(500);
  const db2 = new Client({ connectionString: process.env.DATABASE_URL }); await db2.connect(); Object.assign(db, { query: db2.query.bind(db2) });
  await compras;
  const okV = vendas.filter((v) => v.r?.s < 300);
  const falsoCod = vendas.filter((v) => v.body.associateCode === 'ZZZZZZ');
  log(`     compras: ${okV.length}/${vendas.length} aceites em ${secs(tv)} (${vendas.filter((v) => !(v.r?.s < 300)).map((v) => v.r?.erro ?? msg(v.r)).reduce((m, x) => ((m[x.slice(0, 70)] = (m[x.slice(0, 70)] ?? 0) + 1), m), {}) && ''})`);
  const motivos = {}; vendas.filter((v) => !(v.r?.s < 300)).forEach((v) => { const k = (v.r?.erro ?? msg(v.r)).slice(0, 90); motivos[k] = (motivos[k] ?? 0) + 1; });
  log(`     recusadas: ${JSON.stringify(motivos)}`);
  ok(okV.length >= vendas.length * 0.85, `a maioria das compras passa mesmo com a API a cair (${okV.length}/${vendas.length})`);
  ok(reiniciou && cortou, 'a API voltou depois dos contratempos');
  // Encomendas duplicadas? (o cliente repetiu o pedido depois do erro)
  const dup = (await q(`SELECT COUNT(*)::int AS n FROM (SELECT "orderId" FROM nexus_public.kwanza_commissions GROUP BY "orderId", "productName" HAVING COUNT(*) > 1) x`).catch(() => [{ n: -1 }]))[0].n;
  ok(dup === 0, `nenhuma comissão em dobro (${dup})`);
  const comFalso = (await q(`SELECT COUNT(*)::int AS n FROM nexus_public.kwanza_commissions k JOIN nexus_public.kwanza_associates a ON a.id = k."associateId" WHERE a.code = 'ZZZZZZ'`))[0].n;
  ok(comFalso === 0 && falsoCod.length > 0, `código de associado inválido não gera comissão (${falsoCod.length} compras assim)`);

  // ── 8. A empresa confirma o pagamento (paga) da maioria; cancela algumas ──
  const tpay = Date.now();
  const porEmp = {};
  for (const v of okV) (porEmp[v.a.emp.code] ??= []).push(v);
  let pagas = 0, falhou = 0;
  const canceladas = new Set();
  for (const e of empresas) {
    const lista = porEmp[e.code] ?? [];
    const res = await pool(lista, 6, async (v, i) => {
      const id = v.r.j?.id ?? v.r.j?.orderId;
      if (!id) return { s: 0, erro: 'sem id da encomenda: ' + String(JSON.stringify(v.r.j ?? null)).slice(0, 120) };
      v.orderId = id;
      if (i % 9 === 0) { canceladas.add(String(id)); return req('POST', `/ecommerce/orders/${id}/cancel`, { reason: 'Cliente desistiu' }, { token: e.tok }); }
      return req('POST', `/ecommerce/orders/${id}/pay`, {}, { token: e.tok, timeout: 120_000 });
    });
    pagas += res.filter((r) => r.s < 300).length; falhou += res.filter((r) => !(r.s < 300)).length;
    if (res.some((r) => !(r.s < 300))) log(`     «${e.nome}» pagamento recusado: ${res.filter((r) => !(r.s < 300)).map((r) => r.erro ?? msg(r)).slice(0, 3).join(' | ')}`);
  }
  ok(falhou <= okV.length * 0.02, `a empresa confirma/cancela ${pagas} encomendas em ${secs(tpay)} (${falhou} falharam)`);

  // ── 9. Comissões e saldos batem certo ──
  const chk = await pool(live.slice(0, 120), 20, (a) => req('GET', '/kwanza/me/dashboard', undefined, { token: a.tok, ip: a.ip }));
  const semDash = chk.filter((r) => !(r.s < 300));
  ok(!semDash.length, `painel de 120 associados abre (${semDash.map((r) => r.erro ?? msg(r)).slice(0, 2).join(' | ')})`);
  // Comissões das encomendas canceladas não contam (o painel tira-as, e bem).
  const db0 = (await q(`SELECT a.code, COALESCE(SUM(k.amount),0)::float8 AS total FROM nexus_public.kwanza_commissions k JOIN nexus_public.kwanza_associates a ON a.id = k."associateId" WHERE NOT (k."orderId"::text = ANY($1::text[])) GROUP BY a.code`, [[...canceladas]]));
  const somaBD = new Map(db0.map((r) => [r.code, r.total]));
  let difs = 0;
  live.slice(0, 120).forEach((a, i) => {
    const d = chk[i]?.j; if (!d) return;
    const tot = (d.companies ?? []).reduce((s, c) => s + (c.pending ?? 0) + (c.available ?? 0) + (c.withdrawn ?? 0) + (c.requested ?? 0), 0);
    if (Math.abs(tot - (somaBD.get(a.code) ?? 0)) > 1) difs++;
  });
  ok(difs === 0, `saldos do painel = soma das comissões na base (${difs} diferentes)`);

  // ── 10. Saques: normais, acima do saldo e dois ao mesmo tempo ──
  const comSaldo = live.slice(0, 120).map((a, i) => ({ a, c: (chk[i]?.j?.companies ?? []).find((c) => c.available > 0) })).filter((x) => x.c);
  log(`     associados com saldo disponível: ${comSaldo.length}`);
  let sq = 0, corrida = 0, acima = 0, saqErr = [];
  for (const { a, c } of comSaldo.slice(0, 40)) {
    const acc = await req('POST', '/kwanza/me/accounts', { method: 'Transferência bancária', bank: 'BFA', holder: 'Associado', details: `AO06 0006 0000 ${String(rnd(1e8)).padStart(8, '0')} 1012 3` }, { token: a.tok, ip: a.ip });
    const accs = (await req('GET', '/kwanza/me/accounts', undefined, { token: a.tok, ip: a.ip })).j ?? [];
    const accountId = accs[0]?.id;
    if (!accountId) { saqErr.push('sem conta: ' + msg(acc)); continue; }
    const over = await req('POST', '/kwanza/me/withdrawals', { companyCode: c.companyCode, amount: c.balance + 1000, accountId }, { token: a.tok, ip: a.ip });
    if (over.s >= 400) acima++;
    // Dois saques do saldo todo ao mesmo tempo: só um pode passar.
    const [x, y] = await Promise.all([1, 2].map(() => req('POST', '/kwanza/me/withdrawals', { companyCode: c.companyCode, amount: c.balance, accountId }, { token: a.tok, ip: a.ip })));
    const nOk = [x, y].filter((r) => r.s < 300).length;
    if (nOk === 1) sq++; if (nOk === 2) corrida++;
    if (nOk === 0) saqErr.push(msg(x));
  }
  const tentados = Math.min(40, comSaldo.length);
  ok(acima === tentados, `saque acima do saldo é sempre recusado (${acima}/${tentados})`);
  ok(corrida === 0, `dois saques ao mesmo tempo nunca passam os dois (${corrida} passaram)`);
  ok(sq >= tentados * 0.9, `saques pedidos: ${sq}/${tentados} ${saqErr.slice(0, 3).join(' | ')}`);

  // ── 11. A empresa paga os saques (com comprovativo); o saldo fica a zero ──
  const ws = await req('GET', '/ecommerce/kwanza/withdrawals', undefined, { token: grande.tok });
  const lista = Array.isArray(ws.j) ? ws.j : ws.j?.rows ?? [];
  const pend = lista.filter((w) => w.status === 'REQUESTED');
  const pg = await pool(pend, 5, (w) => req('POST', `/ecommerce/kwanza/withdrawals/${w.id}/pay`, { note: 'Pago', proofUrl: PNG }, { token: grande.tok }));
  ok(pg.every((r) => r.s < 300), `a empresa paga ${pg.length} saques (${pg.filter((r) => !(r.s < 300)).map((r) => msg(r)).slice(0, 2).join(' | ')})`);
  const pago2 = await pool(pend.slice(0, 5), 5, (w) => req('POST', `/ecommerce/kwanza/withdrawals/${w.id}/pay`, { note: 'De novo', proofUrl: PNG }, { token: grande.tok }));
  const dobro = (await q(`SELECT COUNT(*)::int AS n FROM nexus_public.kwanza_withdrawals WHERE status NOT IN ('REQUESTED','PAID','POSTPONED','REJECTED','COMPLAINED','REFUNDED','CLOSED')`).catch(() => [{ n: 0 }]))[0].n;
  ok(pago2.every((r) => r.s >= 400) || dobro === 0, `pagar o mesmo saque duas vezes não estraga nada (${pago2.map((r) => r.s).join(',')})`);

  // ── 12. Mudanças da empresa chegam ao mercado ──
  const S = `"${grande.schemaName}"`;
  const alt = grande.codes[0];
  await q(`UPDATE ${S}.products SET unit_price = unit_price + 1000, image_url = 'https://ficheiros.exemplo.test/novo.jpg' WHERE code = $1`, [alt.c]);
  await q(`UPDATE ${S}.products SET is_active = FALSE WHERE code = $1`, [grande.codes[1].c]);
  const sy = await req('POST', '/ecommerce/kwanza/sync', {}, { token: grande.tok, timeout: 300_000 });
  ok(sy.s < 300, `atualizar o mercado (${msg(sy)}) ${JSON.stringify(sy.j?.marketplace ?? null)}`);
  const l2 = (await q(`SELECT "grossPrice", "imageUrl", active FROM nexus_public.kwanza_listings WHERE "companyId" = $1 AND "productCode" = ANY($2)`, [grande.id, [alt.c, grande.codes[1].c]]));
  ok(l2.some((r) => r.imageUrl === 'https://ficheiros.exemplo.test/novo.jpg' && Number(r.grossPrice) === alt.g + 1000), 'preço e imagem novos chegam ao mercado');
  ok(l2.some((r) => r.active === false), 'produto desativado sai do mercado');

  // ── 13. Tempos ──
  log('\n| Pedido | n | mediana | p95 | máx |\n|---|---|---|---|---|');
  for (const [k, v] of Object.entries(tempos).sort((a, b) => b[1].length - a[1].length)) {
    const s = [...v].sort((a, b) => a - b); const p = (x) => s[Math.min(s.length - 1, Math.floor(s.length * x))];
    log(`| ${k} | ${s.length} | ${p(0.5)} ms | ${p(0.95)} ms | ${s[s.length - 1]} ms |`);
    if (p(0.95) > 15_000) ok(false, `${k} lento: p95 ${p(0.95)} ms`);
  }
  const errosApi = fs.readFileSync(path.join(OUT, 'api.log'), 'utf8').split('\n').filter((l) => /\bERROR\b|Unhandled|TypeError|ReferenceError/.test(l));
  log(`\nErros no registo da API: ${errosApi.length}`);
  errosApi.slice(0, 25).forEach((l) => log('    ' + l.slice(0, 300)));
} catch (e) {
  ok(false, String(e?.stack ?? e));
}
log(`\n${erros ? `${erros} ERRO(S)` : 'TUDO CERTO'} · ${N_ASSOC} associados · ${N_VENDAS} compras · ${secs(t0)}`);
fs.writeFileSync(path.join(OUT, 'resultado.md'), ['## LPS Kwanza — simulação', '', '```', ...linhas, '```'].join('\n'));
try { api?.kill('SIGKILL'); } catch { /* já parou */ }
process.exit(erros ? 1 : 0);
