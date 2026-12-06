/**
 * Fase C — lucro/margem dos relatórios vs dados ORIGINAIS (recalculados na BD).
 */
import { S, call, ok, db, login, Results } from './common.mjs';

const R = new Results('c-relatorios');
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const admin = S.A.token;
const c = await db(S.A.schema);
const today = new Date().toISOString().slice(0, 10);

// Oráculo: FT/FS não anuladas − NC parciais (cuja origem não está anulada), por linhas.
const base = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) net, COALESCE(SUM(ii.iva_amount),0) iva, COALESCE(SUM(ii.gross_amount),0) gross,
  COALESCE(SUM(ii.unit_cost*ii.quantity),0) cost, COUNT(DISTINCT i.id) n
  FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id WHERE i.status<>'A' AND i.doc_type IN ('FT','FS')`)).rows[0];
const nc = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) net, COALESCE(SUM(ii.iva_amount),0) iva, COALESCE(SUM(ii.gross_amount),0) gross,
  COALESCE(SUM(ii.unit_cost*ii.quantity),0) cost
  FROM invoices n JOIN invoice_items ii ON ii.invoice_id=n.id JOIN invoices s ON s.id=n.source_invoice_id WHERE n.doc_type='NC' AND s.status<>'A'`)).rows[0];
const exp = (await c.query('SELECT COALESCE(SUM(amount),0) t FROM expenses')).rows[0].t;
const o = {
  salesNet: r2(base.net - nc.net), ivaTotal: r2(base.iva - nc.iva), salesGross: r2(base.gross - nc.gross),
  costTotal: r2(base.cost - nc.cost),
};
o.grossProfit = r2(o.salesNet - o.costTotal);
o.marginPct = o.salesNet > 0 ? r2((o.grossProfit / o.salesNet) * 100) : 0;
o.netProfit = r2(o.grossProfit - Number(exp));

const s = await ok('GET', `/profit/summary?from=2026-01-01&to=${today}`, { token: admin });
for (const k of ['salesNet', 'ivaTotal', 'salesGross', 'costTotal', 'grossProfit', 'marginPct', 'netProfit']) {
  R.check(`C-REL-${k}`, `/profit/summary.${k} = oráculo`, Math.abs(Number(s[k]) - o[k]) < 0.011, `API=${s[k]} oráculo=${o[k]}`);
}
// Série temporal: soma dos pontos deve bater com o resumo (mesmo período).
const ser = await ok('GET', `/profit/series?from=2026-01-01&to=${today}`, { token: admin });
const serNet = r2(ser.reduce((a, p) => a + Number(p.salesNet), 0));
R.check('C-REL-SERIE', 'Σ série temporal (vendas líquidas) = resumo (com devoluções parciais)', Math.abs(serNet - Number(s.salesNet)) < 0.011, `série=${serNet} resumo=${s.salesNet} (NC parciais=${nc.net})`);
// Por produto: soma = resumo.
const bp = await ok('GET', `/profit/by-product?from=2026-01-01&to=${today}`, { token: admin });
const bpNet = r2((bp.items ?? bp).reduce((a, p) => a + Number(p.salesNet ?? p.sales_net ?? p.net ?? 0), 0));
R.check('C-REL-PRODUTO', 'Σ lucro por produto (vendas líquidas) = resumo', Math.abs(bpNet - Number(s.salesNet)) < 0.011, `por-produto=${bpNet} resumo=${s.salesNet}`);

// Âmbito de loja: gerente SUP1 pede storeId de outra loja → ignora.
const g1 = await login('gerente-sup1@grupo-kwanza.qa.test');
const sg = await ok('GET', `/profit/summary?from=2026-01-01&to=${today}&storeId=${S.stores.SUP2}`, { token: g1 });
const sup1 = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) net FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id WHERE i.status<>'A' AND i.doc_type IN ('FT','FS') AND i.store_id=$1`, [S.stores.SUP1])).rows[0].net;
const ncs1 = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) net FROM invoices n JOIN invoice_items ii ON ii.invoice_id=n.id JOIN invoices s ON s.id=n.source_invoice_id WHERE n.doc_type='NC' AND s.status<>'A' AND n.store_id=$1`, [S.stores.SUP1])).rows[0].net;
R.check('C-REL-LOJA', 'gerente SUP1 com storeId=SUP2 recebe só os números da SUP1', Math.abs(Number(sg.salesNet) - r2(sup1 - ncs1)) < 0.011, `API=${sg.salesNet} SUP1=${r2(sup1 - ncs1)}`);

// Fronteira do dia em hora de Luanda (UTC+1): fatura SINTÉTICA (série própria ZTZ, hash válido)
// às 00:30 de hoje em Luanda = 23:30 UTC de ontem. O relatório do dia de hoje tem de a incluir.
{
  const { createHash } = await import('node:crypto');
  const lDay = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
  const at = new Date(`${lDay}T00:30:00+01:00`);
  const seq = (await c.query("SELECT COALESCE(MAX(sequence),0)+1 n FROM invoices WHERE series='ZTZ'")).rows[0].n;
  const prev = (await c.query("SELECT hash FROM invoices WHERE series='ZTZ' ORDER BY sequence DESC LIMIT 1")).rows[0]?.hash ?? '0'.repeat(64);
  const number = `FT ZTZ${lDay.slice(0, 4)}/${String(seq).padStart(4, '0')}`;
  const sign = `${lDay};${lDay}T00:30:00;${number};1.14;${prev}`;
  const id = (await c.query(`INSERT INTO invoices (number, doc_type, series, year, sequence, invoice_date, system_entry_date, net_total, iva_total, gross_total, signable_string, previous_hash, hash, status)
    VALUES ($1,'FT','ZTZ',$2,$3,$4,$5,1,0.14,1.14,$6,$7,$8,'N') RETURNING id`, [number, Number(lDay.slice(0, 4)), seq, lDay, at, sign, prev, createHash('sha256').update(sign).digest('hex')])).rows[0].id;
  await c.query(`INSERT INTO invoice_items (invoice_id, line_number, product_code, description, quantity, unit_price, iva_code, iva_rate, net_amount, iva_amount, gross_amount, unit_cost)
    VALUES ($1,1,'ZTZ','venda sintética 00:30 Luanda',1,1,'NOR',14,1,0.14,1.14,0)`, [id]);
  const day = await ok('GET', `/profit/summary?from=${lDay}&to=${lDay}`, { token: admin });
  const oracleDay = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) n FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id
     WHERE i.status<>'A' AND i.doc_type IN ('FT','FS') AND (i.system_entry_date AT TIME ZONE 'Africa/Luanda')::date = $1::date`, [lDay])).rows[0].n;
  const ncDay = (await c.query(`SELECT COALESCE(SUM(ii.net_amount),0) n FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id JOIN invoices s ON s.id=i.source_invoice_id
     WHERE i.doc_type='NC' AND s.status<>'A' AND (i.system_entry_date AT TIME ZONE 'Africa/Luanda')::date = $1::date`, [lDay])).rows[0].n;
  R.check('C-REL-TZ', 'relatório do dia (hora de Luanda) inclui a venda das 00:30 e bate com o oráculo por dia de Luanda',
    Math.abs(Number(day.salesNet) - r2(oracleDay - ncDay)) < 0.011, `API dia ${lDay}=${day.salesNet} oráculo=${r2(oracleDay - ncDay)} (venda sintética ${number} às ${at.toISOString()})`);
}
await c.end();
R.save();
