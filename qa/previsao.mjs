/**
 * QA — PREVISÃO DO MÊS no Dashboard (só localhost): sem histórico não inventa; com 8 semanas de vendas
 * fictícias dá a conta que uma pessoa faria à mão; e cada gerente só vê a sua loja.
 * Uso: node qa/previsao.mjs   (depois de qa/seed-empresa.mjs; deixa o histórico fictício na base de testes)
 */
import fs from 'node:fs';
import { call, db, ok, Report, uuid } from './lib.mjs';

const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')); const R = new Report('previsao');
const entrar = async (email) => { const r = await ok('POST', '/auth/login', { body: { email, password: S.pass } }); return r.tokens?.accessToken ?? r.accessToken; };
const [adm, sup1, armazem] = await Promise.all(['admin', 'gerente-sup1', 'compras'].map((n) => entrar(`${n}@grupo-kwanza.qa.test`)));
const ver = (t) => ok('GET', '/dashboard/sales/month-forecast', { token: t }); const c = await db(S.A.schema);
const hoje = (await c.query(`SELECT ((now() AT TIME ZONE 'Africa/Luanda')::date)::text AS d`)).rows[0].d;

const antes = await ver(adm); R.check('PM-1', 'só com vendas de hoje não inventa: diz quantos dias faltam', antes.ready === false && antes.restGross === 0 && (antes.readyIn === null || antes.readyIn === 14), JSON.stringify(antes));

/* Uma venda verdadeira serve de molde (a empresa de testes pode ainda não ter nenhuma). */
if (!(await call('GET', '/cashbox/session/current', { token: sup1 })).body?.id) await call('POST', '/cashbox/session/open', { token: sup1, body: { openingFloat: 10000 } });
const produto = (await c.query(`SELECT p.code FROM products p JOIN stock_items s ON s.product_id = p.id WHERE s.warehouse_id = $1 AND s.quantity > 5 AND p.is_active LIMIT 1`, [S.stores.SUP1])).rows[0]?.code;
const venda = await call('POST', '/pos/invoices', { token: sup1, body: { docType: 'FT', paymentType: 'CASH', clientOpId: uuid(), lines: [{ productCode: produto, quantity: 1 }] } });
if (venda.status >= 300) throw new Error(`venda-modelo: ${venda.status} ${JSON.stringify(venda.body).slice(0, 200)}`);

/* 8 semanas fictícias na loja SUP1: 1 000 Kz por dia, 5 000 ao sábado, fechada ao domingo. */
const m = (await c.query(`SELECT i.id FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id WHERE i.status = 'N' AND i.doc_type IN ('FT','FS') AND i.store_id = $1 LIMIT 1`, [S.stores.SUP1])).rows[0]
  ?? (await c.query(`SELECT i.id FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id WHERE i.status = 'N' AND i.doc_type IN ('FT','FS') LIMIT 1`)).rows[0];
await c.query(`SET session_replication_role = replica`);
await c.query(`CREATE TEMP TABLE qa_dias AS SELECT gen_random_uuid() AS id, d::date AS dia, row_number() OVER ()::int AS n, CASE WHEN extract(dow FROM d) = 6 THEN 5000 ELSE 1000 END::numeric AS g
  FROM generate_series($1::date - 56, $1::date - 1, '1 day') d WHERE extract(dow FROM d) <> 0`, [hoje]);
await c.query(`INSERT INTO invoices SELECT (jsonb_populate_record(NULL::invoices, to_jsonb(i) || jsonb_build_object('id', q.id, 'number', 'FT QAPREV/' || q.n, 'client_op_id', NULL, 'series', 'QAPREV', 'sequence', q.n, 'store_id', $2::uuid, 'invoice_date', q.dia, 'system_entry_date', (q.dia + time '12:00') AT TIME ZONE 'Africa/Luanda',
  'created_at', (q.dia + time '12:00') AT TIME ZONE 'Africa/Luanda', 'gross_total', q.g, 'net_total', round(q.g / 1.14, 2), 'iva_total', q.g - round(q.g / 1.14, 2)))).* FROM invoices i CROSS JOIN qa_dias q WHERE i.id = $1`, [m.id, S.stores.SUP1]);
await c.query(`INSERT INTO invoice_items SELECT (jsonb_populate_record(NULL::invoice_items, to_jsonb(x) || jsonb_build_object('id', gen_random_uuid(), 'invoice_id', q.id, 'gross_amount', q.g, 'net_amount', round(q.g / 1.14, 2), 'iva_amount', q.g - round(q.g / 1.14, 2)))).*
  FROM (SELECT * FROM invoice_items WHERE invoice_id = $1 LIMIT 1) x CROSS JOIN qa_dias q`, [m.id]);
await c.query(`SET session_replication_role = DEFAULT`);

/* A mesma conta, feita à parte. */
const valor = (d) => { const w = new Date(d).getUTCDay(); return w === 0 ? 0 : w === 6 ? 5000 : 1000; }; const [y, me, di] = hoje.split('-').map(Number); const fim = new Date(Date.UTC(y, me, 0)).getUTCDate();
const vendidoHoje = async (loja) => Number((await c.query(`SELECT COALESCE(SUM(CASE WHEN doc_type = 'NC' THEN -gross_total ELSE gross_total END), 0) AS g FROM invoices i WHERE (system_entry_date AT TIME ZONE 'Africa/Luanda')::date = $1::date AND status = 'N'
  AND (doc_type IN ('FT','FS') OR (doc_type = 'NC' AND EXISTS (SELECT 1 FROM invoices s WHERE s.id = i.source_invoice_id AND s.status <> 'A'))) AND ($2::uuid IS NULL OR store_id = $2)`, [hoje, loja])).rows[0].g);
const conta = async (loja) => { let t = Math.max(0, valor(Date.UTC(y, me - 1, di)) - await vendidoHoje(loja)); for (let d = di + 1; d <= fim; d++) t += valor(Date.UTC(y, me - 1, d)); return Math.round(t * 100) / 100; };
const g = await ver(sup1), eg = await conta(S.stores.SUP1); R.check('PM-2', 'gerente da loja: a previsão é a conta certa (sábados fortes, domingos fechados)', g.ready && Math.abs(g.restGross - eg) < 0.02, `${g.restGross} / ${eg}, faltam ${g.daysLeft} dias`);
const a = await ver(adm), ea = await conta(null); R.check('PM-3', 'administrador: conta todas as lojas', a.ready && Math.abs(a.restGross - ea) < 0.02, `${a.restGross} / ${ea}`);
R.check('PM-4', 'sem IVA é menor do que com IVA', a.restNet > 0 ? a.restNet < a.restGross : a.restGross === 0, `${a.restNet} / ${a.restGross}`);
const x = await ver(armazem); R.check('PM-5', 'gerente de outra loja não vê a previsão desta', x.restGross === 0, JSON.stringify(x));
const soma = async (t) => (await ok('GET', '/dashboard/sales/by-day?days=60', { token: t })).reduce((s, d) => s + d.grossTotal, 0); const [sa, sb, sc] = [await soma(adm), await soma(sup1), await soma(armazem)];
R.check('PM-6', 'vendas por dia: cada gerente só recebe a sua loja', sb >= 60_000 && sc < 60_000 && sa >= sb, `todas ${Math.round(sa)}, SUP1 ${Math.round(sb)}, armazém ${Math.round(sc)}`);
/* Fluxo de Caixa: cada venda no SEU dia (saía um dia antes) — a loja SUP1 vende ao sábado 5 000 e fecha ao domingo. */
const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) - n * 864e5).toISOString().slice(0, 10); const serie = new Map((await ok('GET', `/cashflow/series?from=${dia(56)}&to=${dia(8)}`, { token: adm })).map((d) => [d.day, d.inflow]));
const errados = Array.from({ length: 49 }, (_, i) => dia(8 + i)).filter((d) => (serie.get(d) ?? 0) !== valor(Date.parse(`${d}T00:00:00Z`)));
R.check('PM-7', 'fluxo de caixa: as vendas aparecem no dia em que foram feitas', serie.size > 0 && errados.length === 0, errados.length ? `${errados.length} dias errados, ex.: ${errados[0]} = ${serie.get(errados[0]) ?? 0}` : `${serie.size} dias certos`);
R.check('PM-8', 'fluxo de caixa: data que não existe é recusada com aviso', (await call('GET', '/cashflow/series?from=2026-02-31', { token: adm })).status === 400);
await c.end(); process.exit(R.summary().failed ? 1 : 0);
