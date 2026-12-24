/**
 * Base das simulações por ramo: pessoas que usam a API verdadeira, um livro com o que cada empresa
 * DEVIA ter (stock, gaveta, vendas) e a lista de achados. Só localhost (ver ../lib.mjs).
 *
 * Cada empreendedor tem um feitio, e é ele que decide como faz as coisas:
 *   rigoroso     faz tudo pela ordem certa e confere os números
 *   distraído    engana-se primeiro (campos vazios, números impossíveis, passos fora de ordem)
 *   apressado    carrega duas vezes em tudo o que mexe em dinheiro
 *   desconfiado  experimenta o que não devia poder (o caixa a fazer de gerente, ver dados de outros)
 *   teimoso      repete o que já foi feito ou recusado e tenta voltar atrás
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { API, jwtPayload, round2, signup } from '../lib.mjs';
import { cruzaRelatorios } from '../relatorios.mjs';

const { IVA_RATE } = createRequire(path.resolve('apps/api/package.json'))('@nexus/agt-xml');
export const uuid = randomUUID, r2 = round2, r3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;
export const FEITIOS = ['rigoroso', 'distraído', 'apressado', 'desconfiado', 'teimoso'];
/** Dia de Luanda (UTC+1), com deslocamento em dias. */
export const dia = (d = 0) => new Date(Date.now() + 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);
/** Hora de Luanda dentro de `min` minutos, como o painel a escreve (sem fuso). */
export const hora = (min) => new Date(Date.now() + 3_600_000 + min * 60_000).toISOString().slice(0, 16);
/** Preço com IVA, como a API o mostra. */
export const bruto = (preco, iva = 'NOR') => r2(preco * (1 + (IVA_RATE[iva] ?? 0) / 100));
export const PASS = 'Modulos-LPS-2026';

/* ── HTTP: cada pessoa vem do seu endereço (127.x.y.z), como na vida real ── */
const U = new URL(API), agente = new http.Agent({ keepAlive: true, maxSockets: 400 });
const ip = (i) => `127.${1 + ((i >> 16) & 0x7f)}.${(i >> 8) & 0xff}.${(i & 0xff) || 1}`;
export const tempos = [];
export function pedir(metodo, url, { corpo, token, op, de = 1, espera = 60_000 } = {}) {
  const dados = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo)), t = performance.now();
  return new Promise((res) => {
    const fim = (s, j, txt) => { const ms = performance.now() - t; tempos.push(ms); res({ s, j, txt, ms }); };
    const r = http.request({ host: U.hostname, port: U.port, method: metodo, path: url, localAddress: ip(de), agent: agente, timeout: espera,
      headers: { 'content-type': 'application/json', ...(dados ? { 'content-length': dados.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(op ? { 'x-client-op-id': op } : {}) } }, (x) => {
      const p = []; x.on('data', (c) => p.push(c)); x.on('error', (e) => fim(0, null, e.message));
      x.on('end', () => { const txt = Buffer.concat(p).toString('utf8'); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch { /* texto */ } fim(x.statusCode, j, txt); });
    });
    r.on('timeout', () => r.destroy(new Error('tempo esgotado'))); r.on('error', (e) => fim(0, null, e.message));
    if (dados) r.write(dados); r.end();
  });
}
export const diz = (r) => `${r.s} ${(Array.isArray(r.j?.message) ? r.j.message.join('; ') : r.j?.message ?? r.txt ?? '').toString().slice(0, 200)}`;
const ficha = (r) => r.j?.tokens?.accessToken ?? r.j?.accessToken;
/** O mesmo pedido, sem os números de cada caso: junta os achados iguais. */
const molde = (url) => url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id').replace(/\/store\/[^/]+/, '/store/:loja').replace(/(service-order\/)[^/?]+/, '$1:token').replace(/\?.*/, '');
/** Um aviso que a pessoa lê tem de estar em português e dizer o que se passa. */
const INGLES = /\b(must (be|not|contain)|should not|is not allowed|bad request|internal server|forbidden resource|unauthorized|not found|invalid input|violates|duplicate key|constraint|undefined|null value|cannot |unexpected)\b/i;

/* ── achados: agrupados por assunto, com exemplos ── */
export const achados = new Map(), contas = {};
export const conta = (k, n = 1) => { contas[k] = (contas[k] ?? 0) + n; };

/** Uma pessoa com sessão aberta numa empresa. */
export class Pessoa {
  constructor(e, papel, token, de) { this.e = e; this.papel = papel; this.token = token; this.de = de; }
  async pede(metodo, url, corpo, op) {
    const r = await pedir(metodo, url, { corpo, token: this.token, de: this.de, op });
    if (op && r.s === 503 && /ainda está a ser processada/.test(diz(r))) return r; // a mesma operação, a correr: é a resposta certa
    if (r.s >= 500 || r.s === 0) this.e.achar(`erro ${r.s || 'de ligação'}: ${metodo} ${molde(url)}`, `${this.papel}: ${diz(r)} ← ${JSON.stringify(corpo ?? null).slice(0, 160)}`);
    return r;
  }
  /** Tem de correr bem. Devolve a resposta (ou null). */
  async faz(metodo, url, corpo, nome) {
    const r = await this.pede(metodo, url, corpo); conta('passos');
    if (r.s >= 300 && r.s < 500) this.e.achar(`recusou o que devia aceitar: ${nome}`, `${this.papel}: ${diz(r)}`);
    return r.s < 300 && r.s > 0 ? r.j ?? {} : null;
  }
  get(url, nome = `ver ${molde(url)}`) { return this.faz('GET', url, undefined, nome); }
  /** Tem de ser recusado, com um aviso em português que se perceba. */
  async nega(metodo, url, corpo, nome, texto) {
    const r = await this.pede(metodo, url, corpo); conta('recusas');
    if (r.s > 0 && r.s < 400) { this.e.achar(`aceitou o que devia recusar: ${nome}`, `${this.papel}: ${r.s} ${JSON.stringify(r.j).slice(0, 160)}`); return r; }
    if (r.s >= 500 || r.s === 0) return r;
    const msg = Array.isArray(r.j?.message) ? r.j.message.join('; ') : String(r.j?.message ?? '');
    if (!msg || INGLES.test(msg)) this.e.achar(`aviso que não se percebe: ${nome}`, `${r.s} «${msg}»`);
    else if (texto && !texto.test(msg)) this.e.achar(`aviso errado: ${nome}`, `${r.s} «${msg}»`);
    return r;
  }
  /** Mexe em dinheiro: o apressado carrega duas vezes, o teimoso repete no fim. Só pode nascer um documento. */
  async cobra(url, corpo, nome, chave = (j) => j?.invoiceId ?? j?.id) {
    // Dividir a conta é das poucas cobranças em que pedir outra vez é legítimo (outro amigo, outra cerveja): quem distingue as duas é
    // o número da operação que o painel manda quando não teve resposta (RetryGuard).
    const e = this.e, op = /split-invoice$/.test(url) ? randomUUID() : undefined;
    if (e.feitio !== 'apressado') {
      const r1 = await this.pede('POST', url, corpo, op); conta('passos'); if (r1.s >= 300 && r1.s < 500) e.achar(`recusou o que devia aceitar: ${nome}`, `${this.papel}: ${diz(r1)}`);
      const j = r1.s < 300 && r1.s > 0 ? r1.j ?? {} : null;
      if (j && e.feitio === 'teimoso') { const r = await this.pede('POST', url, corpo, op); if (r.s < 300 && r.s > 0 && chave(r.j) !== chave(j)) e.achar(`repetir deu outro documento: ${nome}`, `${chave(j)} ≠ ${chave(r.j)}`); }
      return j;
    }
    const [a, b] = await Promise.all([this.pede('POST', url, corpo, op), this.pede('POST', url, corpo, op)]); conta('duplos cliques');
    const boas = [a, b].filter((r) => r.s < 300 && r.s > 0);
    if (!boas.length) { e.achar(`recusou o que devia aceitar: ${nome}`, `duplo clique: ${diz(a)} | ${diz(b)}`); return null; }
    if (boas.length === 2 && chave(a.j) !== chave(b.j)) e.achar(`duplo clique deu dois documentos: ${nome}`, `${chave(a.j)} e ${chave(b.j)}`);
    for (const r of [a, b]) if (r.s >= 400 && r.s < 500 && INGLES.test(diz(r))) e.achar(`aviso que não se percebe: ${nome} (2.º clique)`, diz(r));
    return boas[0].j ?? {};
  }
}

export class Empresa {
  constructor(i, ramo, nome) {
    this.i = i; this.ramo = ramo; this.nome = nome; this.feitio = FEITIOS[i % FEITIOS.length];
    /** O livro: o que devia haver. `lojas[loja][código]`. */
    this.stock = {}; this.gaveta = 0; this.vendido = 0; this.documentos = 0; this.produtos = {}; this.vivo = false;
  }
  achar(assunto, exemplo) {
    const a = achados.get(assunto) ?? { n: 0, empresas: new Set(), exemplos: [] }; a.n++; a.empresas.add(this.i);
    if (a.exemplos.length < 4) a.exemplos.push(`${this.nome} (${this.feitio}${this.passo ? `, ${this.passo}` : ''}): ${exemplo}`.slice(0, 420)); achados.set(assunto, a);
  }
  confere(assunto, certo, visto, folga = 0.011) {
    conta('contas conferidas'); const a = Number(certo), b = Number(visto);
    if (!(Math.abs(a - b) <= folga)) { this.achar(assunto, `devia ser ${certo}, está ${visto}`); return false; } return true;
  }
  exige(assunto, ok, exemplo = '') { conta('contas conferidas'); if (!ok) this.achar(assunto, exemplo); return !!ok; }

  /** Regista-se, contrata um gerente e um caixa, e todos entram com e-mail e senha. */
  async nasce() {
    const de = 1000 + this.i * 4, dono = `dono${this.i}@${this.ramo.toLowerCase()}.test`;
    const r = await pedir('POST', '/onboarding/register-simple', { corpo: signup({ email: dono, password: PASS, planTier: 'ENTERPRISE', businessType: this.ramo }), de, espera: 180_000 });
    if (!(r.s < 300 && ficha(r))) { this.achar('a empresa não se conseguiu registar', diz(r)); return; }
    this.dono = new Pessoa(this, 'dono', ficha(r), de); this.schema = jwtPayload(this.dono.token).tenantSchema;
    // Com o nome vem o código definitivo da empresa (é o endereço da loja online).
    this.code = (await this.dono.faz('POST', '/onboarding/complete-setup', { name: this.nome, nif: `5${String(400_000_000 + this.i)}` }, 'acabar o registo'))?.companyCode; if (!this.code) return;
    for (const [k, role, nome] of [['gerente', 'STORE_MANAGER', 'Gerente'], ['caixa', 'CASHIER', 'Caixa']]) {
      const email = `${k}${this.i}@${this.ramo.toLowerCase()}.test`, pin = String(100_000 + ((this.i * 7919 + (k === 'caixa' ? 1 : 0)) % 899_999));
      if (!await this.dono.faz('POST', '/staff/users', { name: `${nome} ${this.i}`, email, role, password: PASS, pin, mustResetPw: false }, `contratar ${nome.toLowerCase()}`)) return;
      const l = await pedir('POST', '/auth/login', { corpo: { email, password: PASS }, de: de + (k === 'caixa' ? 1 : 2) });
      if (!ficha(l)) { this.achar(`o ${nome.toLowerCase()} não consegue entrar`, diz(l)); return; }
      this[k] = new Pessoa(this, nome.toLowerCase(), ficha(l), de + (k === 'caixa' ? 1 : 2));
    }
    this.cliente = new Pessoa(this, 'cliente na internet', undefined, de + 3);
    const lojas = await this.dono.get('/staff/stores', 'ver as lojas'); this.loja = lojas?.find?.((x) => x.is_default ?? x.isDefault)?.id ?? lojas?.[0]?.id;
    this.posto = `posto-${this.ramo}-${this.i}-${uuid().slice(0, 8)}`;
    await this.caixa.faz('POST', '/devices/register', { deviceKey: this.posto, name: 'Caixa 1', platform: 'windows' }, 'registar a caixa');
    if (this.feitio === 'distraído') await this.caixa.nega('POST', '/pos/invoices', { lines: [{ productCode: 'X', quantity: 1 }], paymentType: 'CASH', clientOpId: uuid() }, 'vender com a caixa fechada');
    this.turno = await this.caixa.cobra('/cashbox/session/open', { openingFloat: 5000, deviceKey: this.posto }, 'abrir a caixa'); this.gaveta = 5000;
    this.vivo = !!this.turno;
  }

  /** Um artigo com stock na loja principal. Preço SEM IVA. */
  async artigo(code, name, preco, o = {}) {
    const { stock = 0, ...mais } = o, iva = o.ivaCode ?? 'NOR';
    const corpo = { code, name, ivaCode: iva, unitPrice: preco, costPrice: r2(preco * 0.6), stockQty: stock, unit: 'UN', ...mais };
    if (this.feitio === 'distraído' && !this.enganou) { this.enganou = true; await this.dono.nega('POST', '/pos/products', { ...corpo, name: '' }, 'criar um artigo sem nome'); await this.dono.nega('POST', '/pos/products', { ...corpo, unitPrice: -5 }, 'criar um artigo com preço negativo'); }
    const r = await this.dono.faz('POST', '/pos/products', corpo, 'criar um artigo'); if (!r) return null;
    this.produtos[code] = { id: r.id, code, name, preco, iva, bruto: bruto(preco, iva), kg: o.unit === 'KG' }; this.stock[code] = stock; return this.produtos[code];
  }
  gasta(code, q) { this.stock[code] = r3((this.stock[code] ?? 0) - q); }

  /** Como o cliente paga: roda entre dinheiro certo, com troco, cartão, transferência e misto. */
  paga(total, k = 0) {
    const t = r2(total), v = (this.i + k) % 5;
    if (v === 0) return { corpo: { paymentType: 'CASH', tendered: t }, dinheiro: t };
    if (v === 1) return { corpo: { paymentType: 'CASH', tendered: Math.ceil(t / 1000) * 1000 }, dinheiro: t };
    if (v === 2) return { corpo: { paymentType: 'CARD' }, dinheiro: 0 };
    if (v === 3) return { corpo: { paymentType: 'TRANSFER' }, dinheiro: 0 };
    // Misto: umas empresas pagam mais em dinheiro, outras mais no cartão.
    const a = r2(Math.floor(t * [0.5, 0.3, 0.7][this.i % 3])); return { corpo: { payments: [{ type: 'CASH', amount: a }, { type: 'CARD', amount: r2(t - a) }] }, dinheiro: a };
  }
  /** Escreve no livro o que se cobrou num módulo. A fatura arredonda por linha: os cêntimos de diferença ficam na maior parcela. */
  cobrou(total, valor, pg) {
    const t = Number(total), [a, b] = pg.corpo.payments ?? []; this.vendeu(t, a ? r2(a.amount + (a.amount >= b.amount ? t - valor : 0)) : pg.dinheiro ? t : 0);
  }
  /** Escreve no livro uma venda feita. */
  vendeu(total, dinheiro) { this.vendido = r2(this.vendido + Number(total)); this.gaveta = r2(this.gaveta + dinheiro); this.documentos++; conta('documentos'); }

  /** Venda ao balcão, com o que sai do stock escrito no livro. */
  async balcao(linhas, k, mais = {}, sai = null) {
    const total = r2(linhas.reduce((s, l) => s + r2(this.produtos[l[0]].bruto * l[1]), 0)), pg = this.paga(total, k), op = uuid();
    const corpo = { lines: linhas.map(([c, q]) => ({ productCode: c, quantity: q })), ...pg.corpo, paymentType: pg.corpo.paymentType ?? 'CASH', deviceKey: this.posto, clientOpId: op, ...mais };
    const j = await this.caixa.cobra('/pos/invoices', corpo, 'vender ao balcão'); if (!j) return null;
    this.confere('o total da fatura não é a soma dos preços mostrados', total, j.grossTotal, 0.02 * linhas.length + 0.001);
    for (const [c, q] of sai ?? linhas) this.gasta(c, q);
    // O dinheiro que entra na gaveta é o do documento.
    const total2 = Number(j.grossTotal), dinheiro = pg.corpo.payments ? pg.dinheiro : pg.dinheiro ? total2 : 0;
    this.vendeu(total2, dinheiro); return { ...j, total: total2, dinheiro, outro: r2(total2 - dinheiro), linhas };
  }
  /** Devolve-se por onde se pagou: primeiro pela maior parcela, nunca mais do que lá entrou. Da gaveta só sai a parte em dinheiro. */
  devolveu(v, valor) {
    // Devolver artigo a artigo arredonda cada nota de crédito: a soma pode passar uns cêntimos o que se pagou (ficam na maior parcela).
    const n = Number(valor), primeiro = (v.maior ??= v.dinheiro >= v.outro ? 'dinheiro' : 'outro'), sobra = Math.max(0, r2(n - v.dinheiro - v.outro));
    const sai = r2(primeiro === 'dinheiro' ? Math.min(n, v.dinheiro) + sobra : Math.max(0, r2(n - v.outro)) - sobra);
    this.vendido = r2(this.vendido - n); this.gaveta = r2(this.gaveta - sai); v.dinheiro = Math.max(0, r2(v.dinheiro - sai)); v.outro = Math.max(0, r2(v.outro - (n - sai)));
  }
}

/** As contas de cada empresa no fim do dia, iguais para todos os ramos. */
export async function provas(e, q, outra) {
  const S = `"${e.schema}"`;
  const st = await q(`SELECT p.code, p.stock_qty::float AS tem, COALESCE((SELECT SUM(si.quantity) FROM ${S}.stock_items si WHERE si.product_id = p.id), 0)::float AS lojas FROM ${S}.products p`);
  for (const l of st) {
    if (e.stock[l.code] !== undefined) e.confere('stock errado no fim do dia', r3(e.stock[l.code]), l.tem, 0.0011);
    e.confere('o stock do artigo não é a soma das lojas', l.tem, l.lojas, 0.0011);
  }
  const lotes = await q(`SELECT p.code, SUM(b.quantity)::float AS lotes, COALESCE((SELECT SUM(si.quantity) FROM ${S}.stock_items si WHERE si.product_id = b.product_id AND si.warehouse_id = b.warehouse_id), 0)::float AS tem
    FROM ${S}.product_batches b JOIN ${S}.products p ON p.id = b.product_id GROUP BY p.code, b.product_id, b.warehouse_id`);
  for (const l of lotes) e.exige('há mais nos lotes do que na prateleira', l.lotes <= Math.max(0, l.tem) + 0.0011, `${l.code}: lotes ${l.lotes}, prateleira ${l.tem}`);
  e.exige('lotes com quantidade negativa', !(await q(`SELECT 1 FROM ${S}.product_batches WHERE quantity < 0 LIMIT 1`)).length);
  // Numeração: sem repetidos e sem buracos em cada série.
  for (const n of await q(`SELECT doc_type || ' ' || series AS s, COUNT(*)::int AS n, COUNT(DISTINCT number)::int AS d, MAX(sequence)::int AS m FROM ${S}.invoices GROUP BY 1, year`)) e.exige('numeração fiscal com repetidos ou buracos', n.n === n.d && n.n === n.m, JSON.stringify(n));
  // O painel, os documentos e o livro dizem o mesmo.
  const liq = Number((await q(`SELECT ((SELECT COALESCE(SUM(gross_total), 0) FROM ${S}.invoices WHERE status = 'N' AND doc_type IN ('FT','FS')) - (SELECT COALESCE(SUM(nc.gross_total), 0) FROM ${S}.invoices nc JOIN ${S}.invoices o ON o.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND o.status = 'N'))::float AS t`))[0].t);
  e.confere('as vendas do dia não batem com o que se vendeu', e.vendido, liq, 0.05);
  const hoje = await e.dono.get('/dashboard/sales/today', 'ver as vendas de hoje'); if (hoje) e.confere('o painel mostra outro total de vendas', liq, hoje.grossTotal, 0.05);
  const m = await e.dono.get('/vertical/metrics', 'ver o resumo do ramo'); e.resumo = m;
  if (m) { e.exige('o resumo do ramo tem números estragados', !/NaN|undefined|null|Infinity/.test(JSON.stringify(m.kpis)), JSON.stringify(m.kpis).slice(0, 200));
    const v = m.kpis.find((k) => /^Vendas/.test(k.label)); if (v) e.confere('o resumo do ramo mostra outras vendas', liq, Number(v.value.replace(/[^\d,-]/g, '').replace(',', '.')), 0.005); } // ao cêntimo, como nos outros ecrãs
  // Todos os relatórios do painel e da contabilidade contam a mesma história.
  await cruzaRelatorios({ get: (u, n) => e.dono.get(u, n), q, S, confere: (a, b, c, d) => e.confere(a, b, c, d), exige: (a, b, c) => e.exige(a, b, c) });
  // Outra empresa não se vê nem se mexe.
  if (outra?.ultima && e.feitio === 'desconfiado') for (const [met, url, corpo] of outra.ultima) await e.dono.nega(met, url, corpo, `mexer em dados de outra empresa (${met} ${molde(url)})`);
  const aud = await e.dono.get('/audit/verify', 'verificar a auditoria'); if (aud) e.exige('a cadeia da auditoria está partida', aud.valid === true, JSON.stringify(aud).slice(0, 160));
  // A gaveta: o que devia lá estar é o que o sistema espera, e fecha sem diferença.
  const x = await e.caixa.get('/cashbox/report/x', 'ver a caixa a meio do turno');
  if (x) e.confere('a caixa espera outro dinheiro', e.gaveta, x.expectedCash ?? x.expected, 0.02);
  const f = await e.caixa.cobra('/cashbox/session/close', { countedCash: e.gaveta }, 'fechar a caixa', () => 'fecho'); if (f) e.confere('a caixa fecha com diferença', 0, f.difference ?? 0, 0.02);
}
