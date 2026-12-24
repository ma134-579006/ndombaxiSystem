/**
 * OS RELATÓRIOS DIZEM TODOS O MESMO — usado pela simulação por ramo (modulos/base.mjs) e pela prova relatorios-certos.mjs.
 *
 * Conta-se primeiro na base, da forma mais simples, o que a empresa vendeu (faturas válidas menos devoluções) e como lhe pagaram;
 * depois pergunta-se o mesmo a cada relatório do painel. Uma venda anulada vale zero em todo o lado, uma devolução desconta-se
 * uma vez, e uma venda paga em dinheiro e cartão conta em cada um pela sua parte.
 *
 *   get(url)  pede à API como o dono da empresa        q(sql)  lê a base (S = "esquema")
 *   confere(assunto, certo, visto, folga)              exige(assunto, ok, exemplo)
 */
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100, soma = (l, f) => r2((l ?? []).reduce((s, x) => s + Number(f(x) ?? 0), 0));

export async function cruzaRelatorios({ get, q, S, confere, exige, de = '2020-01-01', ate = '2099-12-31' }) {
  const um = async (sql) => (await q(sql))[0], p = `from=${de}&to=${ate}`;
  const validas = `FROM ${S}.invoices i WHERE i.status = 'N' AND i.doc_type IN ('FT','FS')`, devolvidas = `FROM ${S}.invoices nc JOIN ${S}.invoices o ON o.id = nc.source_invoice_id WHERE nc.doc_type = 'NC' AND o.status = 'N'`;
  const t = await um(`SELECT ((SELECT COALESCE(SUM(gross_total), 0) ${validas}) - (SELECT COALESCE(SUM(nc.gross_total), 0) ${devolvidas}))::float AS bruto,
    ((SELECT COALESCE(SUM(net_total), 0) ${validas}) - (SELECT COALESCE(SUM(nc.net_total), 0) ${devolvidas}))::float AS liquido,
    ((SELECT COALESCE(SUM(iva_total), 0) ${validas}) - (SELECT COALESCE(SUM(nc.iva_total), 0) ${devolvidas}))::float AS iva,
    (SELECT COUNT(*) ${validas})::int AS vendas,
    ((SELECT COALESCE(SUM(gross_total), 0) ${validas} AND i.customer_id IS NOT NULL) - (SELECT COALESCE(SUM(nc.gross_total), 0) ${devolvidas} AND o.customer_id IS NOT NULL))::float AS clientes,
    ((SELECT COALESCE(SUM(gross_total), 0) ${validas} AND i.cashier_id IS NOT NULL) - (SELECT COALESCE(SUM(nc.gross_total), 0) ${devolvidas} AND o.cashier_id IS NOT NULL))::float AS vendedores`);
  const folga = 0.02 + t.vendas * 0.005;
  const ver = async (nome, url, faz) => { const r = await get(url, `ver o relatório ${nome}`); if (r) await faz(r); };
  for (const [nome, url] of [['por vendedor', 'sales-by-user'], ['por categoria', 'sales-by-category'], ['por loja', 'sales-by-store'], ['por marca', 'sales-by-brand'], ['por hora', 'sales-by-time?by=hour'], ['por dia', 'sales-by-time?by=day']])
    await ver(nome, `/reports/${url}${url.includes('?') ? '&' : '?'}${p}`, (l) => confere(`relatório ${nome}: o total não é o que se vendeu`, t.bruto, soma(l, (x) => x.gross), folga));
  await ver('de impostos', `/reports/tax-map?${p}`, (l) => { confere('relatório de impostos: IVA errado', t.iva, soma(l, (x) => x.iva), folga); confere('relatório de impostos: base errada', t.liquido, soma(l, (x) => x.net), folga); });
  await ver('de lucros', `/profit/summary?${p}`, (r) => { confere('lucros: vendas com IVA erradas', t.bruto, r.salesGross, folga); confere('lucros: vendas sem IVA erradas', t.liquido, r.salesNet, folga); });
  await ver('de comissões', `/commissions?${p}`, (r) => confere('comissões: contam o que foi devolvido', t.vendedores, r.totalSales, folga));
  await ver('do fluxo de caixa', `/cashflow/summary?${p}`, (r) => confere('fluxo de caixa: vendas erradas', t.bruto, r.salesTotal, folga));
  await ver('dos clientes', '/pos/customers/stats', (r) => confere('clientes: total comprado errado', t.clientes, r.totalSpent, folga));

  // Página Documentos: a nota de crédito de uma venda anulada não desconta outra vez (a lista traz no máximo 1000).
  await ver('Documentos', `/reports/documents?${p}`, (l) => { if (l.length < 1000) confere('documentos: o total não é o que se vendeu', t.bruto, soma(l.filter((x) => x.status !== 'A' && !x.of_annulled), (x) => (x.doc_type === 'NC' ? -1 : 1) * Number(x.gross_total)), folga); });
  // Mais Vendidos: com e sem IVA, artigo a artigo (há artigos isentos; nada de proporções).
  await ver('Mais Vendidos', '/dashboard/top-products?limit=100', (l) => { if (l.length < 100) { confere('mais vendidos: total com IVA errado', t.bruto, soma(l, (x) => x.grossTotal), folga); confere('mais vendidos: total sem IVA errado', t.liquido, soma(l, (x) => x.netTotal), folga); } });

  // Contabilidade: conta documentos (a fatura anulada e a nota de crédito dela dão zero juntas).
  const c = '/reports/accounting';
  await ver('Mapa de Impostos (contabilidade)', `${c}/tax-map?${p}`, (r) => { confere('contabilidade, mapa de impostos: IVA errado', t.iva, soma(r.rows, (x) => x.iva), folga); confere('contabilidade, mapa de impostos: base errada', t.liquido, soma(r.rows, (x) => x.base), folga); });
  await ver('Vendas Diárias (contabilidade)', `${c}/daily-sales?${p}`, (r) => confere('contabilidade, vendas diárias: total errado', t.bruto, soma(r.rows, (x) => x.gross), folga));
  await ver('Produtos (contabilidade)', `${c}/products?${p}`, (r) => confere('contabilidade, produtos: total errado', t.bruto, r.totals?.total, folga));
  await ver('Documentos (contabilidade)', `${c}/documents?${p}`, (r) => confere('contabilidade, documentos: total errado', t.bruto, soma(r.totalsByType, (x) => x.gross), folga));

  // Como se pagou: o que entrou por cada meio menos o que voltou por ele.
  const meios = Object.fromEntries((await q(`SELECT COALESCE(m.payment_type, 'CASH') AS m, SUM(CASE WHEN m.type = 'SALE' THEN m.amount ELSE -m.amount END)::float AS v FROM ${S}.cash_movements m JOIN ${S}.invoices i ON i.id = m.reference_id WHERE m.type IN ('SALE','REFUND') AND i.status = 'N' GROUP BY 1`)).map((x) => [x.m, r2(x.v)]));
  const semTurno = await um(`SELECT COUNT(*)::int AS n FROM ${S}.invoices i WHERE i.status = 'N' AND ((i.doc_type IN ('FT','FS') AND NOT EXISTS (SELECT 1 FROM ${S}.cash_movements m WHERE m.type = 'SALE' AND m.reference_id = i.id)) OR (i.doc_type = 'NC' AND NOT EXISTS (SELECT 1 FROM ${S}.cash_movements m WHERE m.type = 'REFUND' AND m.reference = i.number)))`);
  for (const [nome, url, linhas] of [['formas de pagamento', `/reports/payment-methods?${p}`, (r) => r], ['tipos de pagamento (contabilidade)', `${c}/payment-types?${p}`, (r) => r.rows]])
    await ver(nome, url, (r) => {
      const l = linhas(r) ?? []; confere(`${nome}: o total não é o que se vendeu`, t.bruto, soma(l, (x) => x.total), folga);
      if (!semTurno.n) for (const m of new Set([...Object.keys(meios), ...l.map((x) => x.method)])) confere(`${nome}: ${m} errado`, meios[m] ?? 0, soma(l.filter((x) => x.method === m), (x) => x.total), 0.02);
    });
  // Curva ABC: nenhum artigo vale mais nem menos do que as suas vendas sem IVA.
  const linhas = await q(`SELECT ii.product_id::text AS id, SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.net_amount ELSE ii.net_amount END)::float AS v FROM ${S}.invoice_items ii JOIN ${S}.invoices i ON i.id = ii.invoice_id LEFT JOIN ${S}.invoices o ON o.id = i.source_invoice_id
    WHERE ii.product_id IS NOT NULL AND ((i.doc_type IN ('FT','FS') AND i.status = 'N') OR (i.doc_type = 'NC' AND o.status = 'N')) GROUP BY 1`);
  await ver('Curva ABC', `/inventory/abc?${p}`, (r) => { const abc = new Map(r.rows.map((x) => [x.productId, Number(x.salesValue)])), mau = linhas.filter((x) => abc.has(x.id) && Math.abs(Math.max(0, x.v) - abc.get(x.id)) > 0.02); exige('curva ABC: vendas do artigo erradas', !mau.length, mau.slice(0, 3).map((x) => `certo ${r2(x.v)}, mostra ${abc.get(x.id)}`).join(' | ')); });
  return t;
}
