/**
 * COMÉRCIO (loja, mercearia, boutique…) — encomendar ao fornecedor e receber, vender com troco e pagamento misto,
 * fiado que se paga aos poucos, desconto com PIN do gerente, devolução, anulação, sangria e reforço, encomenda da loja
 * online, entrada, acerto e despesa.
 * Prova: o stock, o custo médio, a gaveta, as dívidas e as vendas batem ao cêntimo.
 */
import { dia as D, r2, uuid } from './base.mjs';

const NOMES = ['Mercearia da Esquina', 'Boutique Welwitschia', 'Ferragens Viana', 'Eletrónica Kilamba', 'Cosméticos Ngana', 'Papelaria Escolar', 'Armazém Palanca'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.venda ? [['GET', `/pos/invoices/${e.venda}`], ['POST', `/pos/invoices/${e.venda}/cancel`, { reason: 'outra empresa' }]] : [];

export async function dia(e, q) {
  const { dono, gerente: g, caixa: c, cliente } = e, f = e.feitio, S = `"${e.schema}"`;
  for (const [code, n, preco, o] of [['ARROZ', 'Arroz 5 kg', 4385.96, { stock: 30 }], ['SABAO', 'Sabão azul', 307.02, { stock: 80 }], ['LEITE', 'Leite 1 L', 850, { stock: 60, ivaCode: 'RED' }], ['LIVRO', 'Caderno A4', 1200, { stock: 25, ivaCode: 'ISE', exemptionCode: 'M10' }]]) if (!await e.artigo(code, n, preco, o)) return;
  const id = (x) => e.produtos[x].id;

  /* ── compra ao fornecedor ── */
  const forn = await g.faz('POST', '/erp/suppliers', { code: 'F1', name: `Distribuidora ${e.i}`, nif: `54${String(20_000_000 + e.i)}` }, 'criar um fornecedor'), custo0 = r2(e.produtos.ARROZ.preco * 0.6);
  if (forn) {
    if (f === 'distraído') await g.nega('POST', '/erp/purchase-orders', { supplierId: forn.id, warehouseId: e.loja, lines: [{ productCode: 'NAOHA', quantity: 1, unitCost: 1 }] }, 'encomendar um artigo que não existe', /não encontrado/);
    const po = await g.faz('POST', '/erp/purchase-orders', { supplierId: forn.id, warehouseId: e.loja, lines: [{ productCode: 'ARROZ', quantity: 20, unitCost: 3000 }, { productCode: 'SABAO', quantity: 40, unitCost: 150 }] }, 'encomendar ao fornecedor');
    if (po) {
      await g.nega('POST', `/erp/purchase-orders/${po.id}/receive`, {}, 'receber antes de confirmar', /CONFIRMED|confirmad/i); await g.faz('POST', `/erp/purchase-orders/${po.id}/confirm`, {}, 'confirmar a encomenda');
      if (await g.cobra(`/erp/purchase-orders/${po.id}/receive`, {}, 'receber a encomenda', () => 'x')) { e.gasta('ARROZ', -20); e.gasta('SABAO', -40); const cp = Number((await q(`SELECT cost_price::float AS c FROM ${S}.products WHERE code = 'ARROZ'`))[0].c); e.confere('o custo médio depois da compra está errado', r2((30 * custo0 + 20 * 3000) / 50), cp, 0.02); }
    }
  }

  /* ── balcão ── */
  const cli = (await c.faz('POST', '/pos/customers', { name: `Dona Isabel ${e.i}`, phone: `93${String(1_000_000 + e.i).padStart(7, '0')}`, taxId: `00${String(5_000_000 + e.i).padStart(7, '0')}LA04` }, 'criar um cliente'))?.id;
  if (f === 'distraído') { await c.nega('POST', '/pos/invoices', { lines: [], paymentType: 'CASH', deviceKey: e.posto, clientOpId: uuid() }, 'vender nada'); await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'ARROZ', quantity: 0 }], paymentType: 'CASH', deviceKey: e.posto, clientOpId: uuid() }, 'vender zero unidades'); await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'ARROZ', quantity: 1 }], paymentType: 'CASH', tendered: 100, deviceKey: e.posto, clientOpId: uuid() }, 'receber menos do que o total'); }
  const v1 = await e.balcao([['ARROZ', 1], ['SABAO', 3], ['LEITE', 2]], 0, { customerId: cli }), v2 = await e.balcao([['LIVRO', 2], ['SABAO', 1]], 4); e.venda = v1?.id;
  await e.balcao([['LEITE', 6]], 2); await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'LIVRO', quantity: 999 }], paymentType: 'CARD', deviceKey: e.posto, clientOpId: uuid() }, 'vender mais do que há', /stock|insuficiente/i);
  await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'ARROZ', quantity: 1 }], payments: [{ type: 'CASH', amount: 10 }, { type: 'CARD', amount: 10 }], paymentType: 'CASH', deviceKey: e.posto, clientOpId: uuid() }, 'pagamento misto que não chega');

  /* ── desconto: só com o PIN do gerente ── */
  const pin = String(100_000 + ((e.i * 7919) % 899_999)), desc = { lines: [{ productCode: 'ARROZ', quantity: 1, discountRate: 0.1 }], paymentType: 'CARD', deviceKey: e.posto };
  await c.nega('POST', '/pos/invoices', { ...desc, clientOpId: uuid() }, 'o caixa dar desconto sozinho', /aprovação|PIN/); await c.nega('POST', '/pos/invoices', { ...desc, clientOpId: uuid(), approvalPin: '000001' }, 'desconto com o PIN errado', /PIN/);
  const vd = await c.cobra('/pos/invoices', { ...desc, clientOpId: uuid(), approvalPin: pin }, 'desconto com o PIN do gerente'); if (vd) { e.confere('o desconto não foi o combinado', r2(e.produtos.ARROZ.preco * 0.9 * 1.14), vd.grossTotal, 0.03); e.vendeu(vd.grossTotal, 0); e.gasta('ARROZ', 1); }

  /* ── fiado ── */
  if (cli) {
    await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'ARROZ', quantity: 1 }], paymentType: 'CREDIT', deviceKey: e.posto, clientOpId: uuid() }, 'fiado sem dizer a quem', /cliente/i);
    const val = r2(e.produtos.ARROZ.bruto * 2), vf = await c.cobra('/pos/invoices', { lines: [{ productCode: 'ARROZ', quantity: 2 }], paymentType: 'CREDIT', customerId: cli, dueDate: D(30), deviceKey: e.posto, clientOpId: uuid() }, 'vender fiado');
    if (vf) {
      e.vendeu(vf.grossTotal, 0); e.gasta('ARROZ', 2); const r = ((await g.get('/receivables?filter=open', 'ver quem deve')) ?? []).find?.((x) => (x.invoice_id ?? x.invoiceId) === vf.id); e.exige('a venda fiada não aparece nas dívidas', !!r);
      if (r) { e.confere('a dívida não é o valor da venda', val, r.original_amount ?? r.originalAmount, 0.03); const deve = Number(r.original_amount ?? r.originalAmount), metade = r2(deve / 2); await g.nega('POST', `/receivables/${r.id}/payment`, { amount: deve + 1, method: 'TRANSFER' }, 'receber mais do que se deve', /superior/); const p1 = await g.faz('POST', `/receivables/${r.id}/payment`, { amount: metade, method: 'TRANSFER' }, 'receber parte da dívida'); if (p1) e.confere('o que falta pagar está errado', r2(deve - metade), p1.outstanding); const p2 = await g.faz('POST', `/receivables/${r.id}/payment`, { amount: r2(deve - metade), method: 'TRANSFER' }, 'receber o resto da dívida'); if (p2) e.exige('a dívida paga continua aberta', p2.status === 'PAID', JSON.stringify(p2)); await g.nega('POST', `/receivables/${r.id}/payment`, { amount: 1, method: 'TRANSFER' }, 'receber uma dívida já paga', /liquidada/); }
    }
  }

  /* ── devolver, anular, mexer na gaveta ── */
  if (v1) { const n = await g.faz('POST', `/pos/invoices/${v1.id}/return`, { items: [{ productCode: 'SABAO', quantity: 1 }], reason: 'Embalagem aberta', clientOpId: uuid() }, 'devolver parte de uma venda'); if (n) { const val = e.produtos.SABAO.bruto; e.confere('a devolução não devolveu o preço pago', val, n.refundTotal, 0.02); e.gasta('SABAO', -1); e.vendido = r2(e.vendido - n.refundTotal); if (v1.sóDinheiro) e.gaveta = r2(e.gaveta - n.refundTotal); } }
  if (v2) { if (f === 'desconfiado') await c.nega('POST', `/pos/invoices/${v2.id}/cancel`, { reason: 'Engano' }, 'o caixa anular uma fatura'); await g.nega('POST', `/pos/invoices/${v2.id}/cancel`, {}, 'anular sem dizer porquê'); const a = await g.cobra(`/pos/invoices/${v2.id}/cancel`, { reason: 'Cliente desistiu' }, 'anular uma fatura', (j) => j?.creditNoteNumber ?? j?.creditNote ?? 'nc'); if (a) { e.gasta('LIVRO', -2); e.gasta('SABAO', -1); e.vendido = r2(e.vendido - v2.total); if (v2.sóDinheiro) e.gaveta = r2(e.gaveta - v2.total); await g.nega('POST', `/pos/invoices/${v2.id}/return`, { items: [{ productCode: 'LIVRO', quantity: 1 }], reason: 'x', clientOpId: uuid() }, 'devolver uma venda anulada'); } }
  if (await c.faz('POST', '/cashbox/session/movement', { type: 'CASH_IN', amount: 2000, reference: 'Trocos' }, 'reforçar a caixa')) e.gaveta += 2000; if (await c.faz('POST', '/cashbox/session/movement', { type: 'CASH_OUT', amount: 1500, reference: 'Táxi' }, 'tirar dinheiro da caixa')) e.gaveta -= 1500; await c.nega('POST', '/cashbox/session/movement', { type: 'CASH_OUT', amount: 9_000_000 }, 'tirar mais do que há na gaveta', /superior/);

  /* ── loja online ── */
  const loja = `/store/${e.code}`, enc = await cliente.faz('POST', `${loja}/checkout`, { lines: [{ productCode: 'LEITE', quantity: 3 }, { productCode: 'LIVRO', quantity: 1 }], customerName: 'Cliente Online', customerPhone: '923000333', deliveryMethod: 'PICKUP', paymentMethod: 'BANK_TRANSFER', geoLat: -8.8383, geoLng: 13.2344, geoAccuracy: 15, geoSource: 'GPS', geoConsent: true }, 'encomendar na loja online');
  if (enc?.id) { const val = r2(r2(e.produtos.LEITE.bruto * 3) + e.produtos.LIVRO.bruto); e.confere('a loja online cobra outro preço', val, enc.total ?? enc.grossTotal ?? enc.amount, 0.03); const p = await dono.cobra(`/ecommerce/orders/${enc.id}/pay`, {}, 'confirmar o pagamento da encomenda', (j) => j?.invoiceNumber ?? 'x'); if (p) { e.vendeu(val, 0); e.gasta('LEITE', 3); e.gasta('LIVRO', 1); } }

  /* ── entrada, acerto e despesa ── */
  if (await g.faz('POST', '/erp/stock/entry', { productId: id('LEITE'), warehouseId: e.loja, quantity: 24, unitCost: 500 }, 'entrada de stock')) e.gasta('LEITE', -24);
  const tem = e.stock.SABAO; if (await g.faz('POST', '/erp/stock/adjust', { productId: id('SABAO'), warehouseId: e.loja, newQuantity: tem - 2, reason: 'Partidos' }, 'acertar o stock')) e.gasta('SABAO', 2); await g.nega('POST', '/erp/stock/adjust', { productId: id('SABAO'), warehouseId: e.loja, newQuantity: -4 }, 'acertar para menos de zero', /negativo/);
  if (await g.faz('POST', '/inventory/write-off', { productId: id('ARROZ'), warehouseId: e.loja, quantity: 1, reason: 'Saco rasgado' }, 'dar baixa')) e.gasta('ARROZ', 1);
  await e.balcao([['SABAO', 5]], 1);
  for (const u of ['/dashboard/sales/last7days', '/inventory/abc', '/inventory/replenishment', '/inventory/valuation', '/erp/stock', '/receivables/summary']) { const r = await g.get(u, `ver ${u}`); if (r) e.exige(`números estragados em ${u}`, !/NaN|undefined/.test(JSON.stringify(r))); }
}
