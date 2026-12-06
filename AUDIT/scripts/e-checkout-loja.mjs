/**
 * Fase E — manipulação no checkout da LOJA ONLINE (público): preço, quantidade,
 * stock, cupão sem sessão, associado com markup inventado.
 */
import { S, call, db, Results } from './common.mjs';

const R = new Results('e-checkout-loja');
const c = await db(S.A.schema);
const P = S.products.filter((p) => p.iva === 'NOR')[10];
await c.query('UPDATE products SET show_online = TRUE WHERE id=$1', [P.id]);
const st = (await c.query('SELECT stock_qty FROM products WHERE id=$1', [P.id])).rows[0];
const code = (await (await import('../../qa/lib.mjs')).db().then(async (k) => { const r = await k.query('SELECT code FROM nexus_public.companies WHERE "schemaName"=$1', [S.A.schema]); await k.end(); return r.rows[0].code; }));
const base = { geoLat: -8.83, geoLng: 13.23, geoConsent: true, customerName: 'Cliente QA Loja', customerEmail: 'loja@clientes.qa.test', deliveryMethod: 'PICKUP' };
const co = (body) => call('POST', `/store/${code}/checkout`, { body: { ...base, ...body } });

let r = await co({ lines: [{ productCode: P.code, quantity: 1, unitPrice: 1 }] });
R.check('E-WEB-01', 'unitPrice na linha do checkout recusado', r.status === 400, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
r = await co({ lines: [{ productCode: P.code, quantity: 2 }], grossTotal: 1, total: 1 });
R.check('E-WEB-02', 'total enviado pelo cliente recusado', r.status === 400, r.status);
r = await co({ lines: [{ productCode: P.code, quantity: 2 }] });
const exp = Math.round(P.price * 2 * 1.14 * 100) / 100;
R.check('E-WEB-03', 'total do checkout = preço do servidor', r.status < 300 && Math.abs(Number(r.body.grossTotal) - exp) < 0.01, `${r.status} gross=${r.body?.grossTotal} esperado=${exp}`);
r = await co({ lines: [{ productCode: P.code, quantity: -1 }] });
R.check('E-WEB-04', 'quantidade negativa recusada', r.status === 400, r.status);
r = await co({ lines: [{ productCode: P.code, quantity: Number(st.stock_qty) + 1000 }] });
R.check('E-WEB-05', 'quantidade acima do stock livre recusada', r.status === 400 || r.status === 409, `${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
r = await co({ lines: [{ productCode: P.code, quantity: 1 }, { productCode: P.code, quantity: 1 }] });
R.check('E-WEB-06', 'linhas repetidas do mesmo artigo: total coerente', r.status >= 400 || Math.abs(Number(r.body.grossTotal) - exp) < 0.01, `${r.status} gross=${r.body?.grossTotal}`);
r = await co({ lines: [{ productCode: P.code, quantity: 1 }], couponCode: 'QUALQUER' });
R.check('E-WEB-07', 'cupão sem sessão de cliente → 401/400', r.status === 401 || r.status === 400 || r.status === 403, r.status);
r = await co({ lines: [{ productCode: P.code, quantity: 1 }], affiliateCode: 'NAOEXISTE' });
R.check('E-WEB-08', 'código de associado inexistente não altera o preço', r.status < 300 && Math.abs(Number(r.body.grossTotal) - exp / 2) < 0.01, `${r.status} gross=${r.body?.grossTotal}`);
r = await co({ lines: [{ productCode: P.code, quantity: 1 }], geoConsent: false });
R.check('E-WEB-09', 'sem consentimento GPS → 400', r.status === 400, r.status);
r = await co({ lines: [{ productCode: S.products[0].code, quantity: 1 }] });
const hidden = (await c.query('SELECT show_online FROM products WHERE code=$1', [S.products[0].code])).rows[0].show_online;
R.check('E-WEB-10', 'artigo não publicado online não é vendável', hidden ? true : r.status === 400 || r.status === 404, `${r.status} show_online=${hidden}`);
// Encomenda de outro cliente (IDOR público por id).
const orders = (await c.query('SELECT id FROM web_orders ORDER BY created_at DESC LIMIT 1')).rows;
if (orders[0]) {
  r = await call('GET', `/store/${code}/orders/${orders[0].id}`);
  const leaked = ['customer_email', 'customer_phone', 'customer_tax_id', 'geo_lat', 'geo_lng', 'admin_seen_at', 'affiliate_code'].filter((k) => r.body && k in r.body);
  R.check('E-WEB-11', 'acompanhamento público da encomenda (só com o id) não expõe email/telefone/NIF/GPS/campos internos', leaked.length === 0, `${r.status} campos expostos: ${leaked.join(',') || 'nenhum'}`);
  r = await call('GET', `/store/${code}/orders/${orders[0].id}/invoice`);
  R.check('E-WEB-12', 'fatura de encomenda por id SEM sessão só depois de confirmada (design: link de acompanhamento)', r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
}
await c.end();
R.save();
