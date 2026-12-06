/**
 * Fase F — integridade da BD: numeração fiscal sem buracos/duplicados sob
 * concorrência, cadeia de hash, imutabilidade (regras + gatilhos), FKs órfãs.
 */
import { createHash } from 'node:crypto';
import { S, call, ok, db, login, Results } from './common.mjs';

const R = new Results('f-integridade');
const sellers = [];
for (const e of ['caixa1', 'caixa2', 'caixa3', 'caixa4', 'caixa5', 'caixa6']) {
  const t = await login(`${e}@grupo-kwanza.qa.test`);
  const cu = await call('GET', '/cashbox/session/current', { token: t });
  if (!cu.body?.id) await ok('POST', '/cashbox/session/open', { token: t, body: { openingFloat: 0 } });
  sellers.push(t);
}
const c = await db(S.A.schema);
const P = S.products.filter((p) => p.iva === 'NOR')[25];
await c.query('UPDATE stock_items SET quantity=10000 WHERE product_id=$1', [P.id]);
await c.query('UPDATE products SET stock_qty=(SELECT SUM(quantity) FROM stock_items WHERE product_id=$1) WHERE id=$1', [P.id]);
const before = (await c.query("SELECT COALESCE(MAX(sequence),0)::int m FROM invoices WHERE doc_type='FT' AND series='A'")).rows[0].m;

// 1. 120 vendas em paralelo (6 caixas × 20) na mesma série.
const t0 = Date.now();
const res = await Promise.all(Array.from({ length: 120 }, (_, i) => call('POST', '/pos/invoices', { token: sellers[i % 6], body: { lines: [{ productCode: P.code, quantity: 1 }], paymentType: 'CARD' } })));
const ms = Date.now() - t0;
const okN = res.filter((r) => r.status === 201).length;
const errs = [...new Set(res.filter((r) => r.status !== 201).map((r) => `${r.status}:${JSON.stringify(r.body).slice(0, 80)}`))];
R.check('F-NUM-01', '120 vendas simultâneas: todas emitidas (sem 5xx)', okN === 120, `ok=${okN} em ${ms} ms ${errs.join(' | ')}`);
const seqs = (await c.query("SELECT sequence FROM invoices WHERE doc_type='FT' AND series='A' AND sequence > $1 ORDER BY sequence", [before])).rows.map((r) => r.sequence);
const contiguous = seqs.every((s, i) => s === before + 1 + i);
R.check('F-NUM-02', 'numeração FT série A contígua, sem buracos nem duplicados', contiguous && new Set(seqs).size === seqs.length && seqs.length === okN, `de ${before + 1} a ${seqs.at(-1)} (n=${seqs.length})`);

// 2. Toda a numeração de todas as séries.
const gaps = (await c.query(`SELECT doc_type, series, year, COUNT(*)::int n, MIN(sequence) mn, MAX(sequence) mx, COUNT(DISTINCT sequence)::int d
  FROM invoices GROUP BY 1,2,3`)).rows;
const bad = gaps.filter((g) => g.mn !== 1 || g.mx !== g.n || g.d !== g.n);
R.check('F-NUM-03', 'todas as séries começam em 1 e não têm buracos', bad.length === 0, JSON.stringify(gaps));

// 3. Cadeia de hash por série (recalcula SHA-256 do signable_string e liga ao anterior).
const docs = (await c.query('SELECT doc_type, series, year, sequence, number, signable_string, previous_hash, hash, gross_total FROM invoices ORDER BY doc_type, series, year, sequence')).rows;
let broken = [];
const last = new Map();
for (const d of docs) {
  const k = `${d.doc_type}|${d.series}|${d.year}`;
  const prev = last.get(k) ?? '0'.repeat(64);
  const recomputed = createHash('sha256').update(d.signable_string, 'utf8').digest('hex');
  const parts = d.signable_string.split(';');
  if (d.previous_hash !== prev || parts[4] !== prev || parts[2] !== d.number || Number(parts[3]) !== Number(d.gross_total)) broken.push(`${d.number}: ligação/conteúdo`);
  if (recomputed !== d.hash && d.hash.length === 64) broken.push(`${d.number}: hash≠sha256(signable)`);
  last.set(k, d.hash);
}
R.check('F-HASH-01', `cadeia de hash íntegra em ${docs.length} documentos (prev_hash e conteúdo)`, broken.length === 0, broken.slice(0, 5).join('; '));

// 4. Imutabilidade (ataque direto na BD com o utilizador da aplicação).
const inv = (await c.query("SELECT id, number, gross_total, status FROM invoices WHERE doc_type='FT' AND status='N' ORDER BY sequence DESC LIMIT 1")).rows[0];
await c.query('UPDATE invoices SET gross_total = 1 WHERE id=$1', [inv.id]);
let now = (await c.query('SELECT gross_total FROM invoices WHERE id=$1', [inv.id])).rows[0];
R.check('F-IMU-01', 'UPDATE do total de fatura emitida não tem efeito', Number(now.gross_total) === Number(inv.gross_total), `${inv.gross_total} → ${now.gross_total}`);
await c.query('DELETE FROM invoices WHERE id=$1', [inv.id]);
now = (await c.query('SELECT count(*)::int n FROM invoices WHERE id=$1', [inv.id])).rows[0];
R.check('F-IMU-02', 'DELETE de fatura não tem efeito', now.n === 1, now.n);
const item = (await c.query('SELECT id, net_amount FROM invoice_items WHERE invoice_id=$1 LIMIT 1', [inv.id])).rows[0];
await c.query('UPDATE invoice_items SET net_amount = 0 WHERE id=$1', [item.id]);
await c.query('DELETE FROM invoice_items WHERE id=$1', [item.id]);
const it2 = (await c.query('SELECT net_amount FROM invoice_items WHERE id=$1', [item.id])).rows[0];
R.check('F-IMU-03', 'UPDATE/DELETE de linha de fatura não têm efeito', it2 && Number(it2.net_amount) === Number(item.net_amount), JSON.stringify(it2));
const err = async (sql, args) => { try { await c.query(sql, args); return null; } catch (e) { return e.message; } };
let e = await err('TRUNCATE invoices CASCADE');
R.check('F-IMU-04', 'TRUNCATE de faturas dá erro', !!e, e);
const anul = (await c.query("SELECT id FROM invoices WHERE status='A' LIMIT 1")).rows[0];
if (anul) { e = await err("UPDATE invoices SET status='N', doc_state='NORMAL' WHERE id=$1", [anul.id]); R.check('F-IMU-05', 'des-anular fatura (A→N) dá erro', !!e, e); }
e = await err("UPDATE invoices SET status='X' WHERE id=$1", [inv.id]);
R.check('F-IMU-06', 'estado inventado dá erro', !!e, e);
e = await err('DELETE FROM tenant_audit_log WHERE seq = (SELECT MIN(seq) FROM tenant_audit_log)');
R.check('F-IMU-07', 'apagar trilho de auditoria dá erro', !!e, e);
e = await err("UPDATE tenant_audit_log SET details='{}'::jsonb WHERE seq = (SELECT MIN(seq) FROM tenant_audit_log)");
R.check('F-IMU-08', 'alterar conteúdo da auditoria dá erro', !!e, e);
e = await err("UPDATE invoices SET signature_key_version = 999 WHERE id=$1", [inv.id]);
const skv = (await c.query('SELECT signature_key_version FROM invoices WHERE id=$1', [inv.id])).rows[0];
R.check('F-IMU-09', 'signature_key_version de fatura emitida não muda (P4: não coberto pela regra)', skv.signature_key_version !== 999, `${e ?? 'sem erro'} valor=${skv.signature_key_version}`);

// 5. Integridade referencial (órfãos).
const orphans = {
  itemsSemFatura: 'SELECT count(*)::int n FROM invoice_items ii LEFT JOIN invoices i ON i.id=ii.invoice_id WHERE i.id IS NULL',
  ncSemOrigem: "SELECT count(*)::int n FROM invoices n LEFT JOIN invoices o ON o.id=n.source_invoice_id WHERE n.doc_type='NC' AND o.id IS NULL",
  faturasSemLinhas: 'SELECT count(*)::int n FROM invoices i WHERE NOT EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id=i.id)',
  cabecalhoDiferenteDasLinhas: 'SELECT count(*)::int n FROM invoices i JOIN (SELECT invoice_id, SUM(net_amount) n, SUM(iva_amount) v FROM invoice_items GROUP BY 1) s ON s.invoice_id=i.id WHERE s.n<>i.net_total OR s.v<>i.iva_total',
  stockGlobalDiferenteDaSomaDasLojas: 'SELECT count(*)::int n FROM products p JOIN (SELECT product_id, SUM(quantity) q FROM stock_items GROUP BY 1) s ON s.product_id=p.id WHERE s.q<>p.stock_qty',
  movimentosCaixaSemTurno: 'SELECT count(*)::int n FROM cash_movements m LEFT JOIN cash_sessions s ON s.id=m.session_id WHERE s.id IS NULL',
};
const out = {};
for (const [k, q] of Object.entries(orphans)) out[k] = (await c.query(q)).rows[0].n;
R.check('F-FK-01', 'sem linhas órfãs, NC sem origem, faturas sem linhas, cabeçalhos ≠ linhas', !out.itemsSemFatura && !out.ncSemOrigem && !out.faturasSemLinhas && !out.cabecalhoDiferenteDasLinhas && !out.movimentosCaixaSemTurno, JSON.stringify(out));
R.check('F-FK-02', 'stock global do produto = soma dos stocks por loja', !out.stockGlobalDiferenteDaSomaDasLojas, JSON.stringify(out));
const fks = (await c.query("SELECT count(*)::int n FROM information_schema.table_constraints WHERE constraint_schema=$1 AND constraint_type='FOREIGN KEY'", [S.A.schema])).rows[0].n;
R.check('F-FK-03', 'schema da empresa tem FKs declaradas', fks > 50, `${fks} FKs`);
await c.end();
R.save();
