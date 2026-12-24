/**
 * FARMÁCIA — lotes e validades com duas lojas: vende-se primeiro o que expira mais cedo, o caducado não se vende e
 * abate-se, medicamento com receita só com o número dela e nunca na loja online, transferência com o lote atrás,
 * contagem, devolução e gerente que só mexe na sua loja.
 * Prova: os lotes acompanham sempre o stock de cada loja.
 */
import { dia as D, r2, uuid, pedir, Pessoa, PASS } from './base.mjs';

const NOMES = ['Farmácia Central', 'Farmácia Popular do Prenda', 'Farmácia Nova Vida', 'Farmácia Mbinda', 'Farmácia São Paulo', 'Farmácia Kianda'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.produtos.PARA && e.loja ? [['POST', '/inventory/write-off', { productId: e.produtos.PARA.id, warehouseId: e.loja, quantity: 1, reason: 'outra empresa' }]] : [];

export async function dia(e, q) {
  const { dono, gerente: g, caixa: c, cliente } = e, f = e.feitio, S = `"${e.schema}"`, isento = { ivaCode: 'ISE', exemptionCode: 'M10' };
  for (const [code, n, preco, o] of [['PARA', 'Paracetamol 1 g', 450, { activeIngredient: 'Paracetamol' }], ['AMOX', 'Amoxicilina 500 mg', 1200, { activeIngredient: 'Amoxicilina', requiresPrescription: true }], ['PENSO', 'Pensos rápidos', 350, { stock: 40 }]]) if (!await e.artigo(code, n, preco, { ...isento, ...o })) return;
  const id = (x) => e.produtos[x].id, l1 = e.loja, l2 = (await dono.faz('POST', '/staff/stores', { code: 'F2', name: `Loja do Bairro ${e.i}`, address: 'Rua 2, Luanda' }, 'abrir a segunda loja'))?.id; if (!l2) return;
  const lotes = async (code, loja) => Object.fromEntries((await q(`SELECT COALESCE(batch_code, '?') AS c, SUM(quantity)::float AS n FROM ${S}.product_batches WHERE product_id = $1 AND warehouse_id = $2 GROUP BY 1`, [id(code), loja])).map((x) => [x.c, x.n]));
  const naLoja = async (code, loja) => Number((await q(`SELECT COALESCE(SUM(quantity), 0)::float AS n FROM ${S}.stock_items WHERE product_id = $1 AND warehouse_id = $2`, [id(code), loja]))[0].n);
  const lote = async (code, batchCode, quantity, dias) => { if (await g.faz('POST', '/inventory/batches', { productId: id(code), warehouseId: l1, batchCode, quantity, expiryDate: D(dias) }, 'dar entrada de um lote')) e.gasta(code, -quantity); };
  if (f === 'distraído') { await g.nega('POST', '/inventory/batches', { productId: id('PARA'), warehouseId: l1, batchCode: 'ERRO', quantity: -5, expiryDate: D(30) }, 'lote com quantidade negativa'); await g.nega('POST', '/inventory/batches', { productId: id('PARA'), warehouseId: uuid(), batchCode: 'ERRO', quantity: 5 }, 'lote numa loja que não existe'); }
  await lote('PARA', 'L1', 10, 20); await lote('PARA', 'L2', 50, 300); await lote('PARA', 'VELHO', 6, 1); await lote('AMOX', 'A1', 30, 200);
  // Passaram uns dias: o lote «VELHO» caducou na prateleira.
  await q(`UPDATE ${S}.product_batches SET expiry_date = $1 WHERE batch_code = 'VELHO'`, [D(-3)]);

  /* ── balcão ── */
  const v1 = await e.balcao([['PARA', 12]], 0); let l = await lotes('PARA', l1);
  if (v1) e.exige('não se vendeu primeiro o lote que expira mais cedo', (l.L1 ?? 0) === 0 && l.L2 === 48 && l.VELHO === 6, JSON.stringify(l));
  await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'PARA', quantity: 50 }], paymentType: 'CARD', deviceKey: e.posto, clientOpId: uuid() }, 'vender comprimidos caducados', /validade|caduc|expir|stock/i);
  await c.nega('POST', '/pos/invoices', { lines: [{ productCode: 'AMOX', quantity: 1 }], paymentType: 'CASH', deviceKey: e.posto, clientOpId: uuid() }, 'vender com receita sem o número dela', /receita/i);
  await e.balcao([['AMOX', 2], ['PENSO', 1]], 1, { prescriptionRef: `RX-${1000 + e.i}/2026` });
  const rx = await q(`SELECT details->>'prescriptionRef' AS n FROM ${S}.tenant_audit_log WHERE action = 'SALE_EMITTED' AND details ? 'prescriptionRef'`); e.exige('o número da receita não ficou na auditoria', rx.length === 1 && rx[0].n === `RX-${1000 + e.i}/2026`, JSON.stringify(rx));

  /* ── loja online: vê-se, mas não se compra ── */
  const loja = `/store/${e.code}`, cat = await cliente.get(`${loja}/catalog`, 'ver a loja online'), lst = cat?.items ?? cat?.products ?? cat ?? [], am = lst.find?.((x) => x.code === 'AMOX');
  if (am) e.exige('a loja online não avisa que o medicamento precisa de receita', am.needsPrescription === true, JSON.stringify(am).slice(0, 160));
  await cliente.nega('POST', `${loja}/checkout`, { lines: [{ productCode: 'AMOX', quantity: 1 }], customerName: 'Cliente Online', customerPhone: '923000222', deliveryMethod: 'PICKUP', paymentMethod: 'BANK_TRANSFER', geoLat: -8.8383, geoLng: 13.2344, geoAccuracy: 15, geoSource: 'GPS', geoConsent: true }, 'comprar na internet um medicamento com receita', /receita/i);

  /* ── segunda loja: o gerente dela só mexe no que é dela ── */
  const email = `gerente2-${e.i}@pharmacy.test`; let g2 = null;
  if (await dono.faz('POST', '/staff/users', { name: `Gerente do Bairro ${e.i}`, email, role: 'STORE_MANAGER', storeId: l2, password: PASS, pin: String(200_000 + e.i), mustResetPw: false }, 'contratar o gerente da segunda loja')) { const r = await pedir('POST', '/auth/login', { corpo: { email, password: PASS }, de: g.de + 70_000 }); const t = r.j?.tokens?.accessToken ?? r.j?.accessToken; if (t) g2 = new Pessoa(e, 'gerente da outra loja', t, g.de); else e.achar('o gerente da segunda loja não consegue entrar', `${r.s}`); }
  if (await g.faz('POST', '/inventory/transfer', { productId: id('PARA'), fromWarehouseId: l1, toWarehouseId: l2, quantity: 10 }, 'mandar stock para a outra loja')) {
    e.exige('o lote não foi com a mercadoria', (await lotes('PARA', l2)).L2 === 10 && (await lotes('PARA', l1)).L2 === 38, JSON.stringify([await lotes('PARA', l1), await lotes('PARA', l2)])); e.confere('a transferência não deixou o stock certo na outra loja', 10, await naLoja('PARA', l2)); }
  await g.nega('POST', '/inventory/transfer', { productId: id('PARA'), fromWarehouseId: l1, toWarehouseId: l2, quantity: 9999 }, 'transferir mais do que há', /insuficiente/i); await g.nega('POST', '/inventory/transfer', { productId: id('PARA'), fromWarehouseId: l1, toWarehouseId: l1, quantity: 1 }, 'transferir para a mesma loja', /diferentes/);
  if (g2) {
    await g2.nega('POST', '/inventory/write-off', { productId: id('PARA'), warehouseId: l1, quantity: 1, reason: 'Quebra' }, 'o gerente abater stock de outra loja', /sua loja/); const vist = await g2.get('/pharmacy/expiring?days=365', 'ver os lotes da sua loja'); if (vist) e.exige('o gerente vê lotes de outra loja', vist.length > 0 && vist.every((x) => x.warehouse_id === l2), JSON.stringify(vist.map((x) => x.store_name)).slice(0, 120));
    // Pedido de transferência com aprovação do dono: o stock só anda na receção.
    const p = await g2.faz('POST', '/inventory/transfers', { productId: id('PENSO'), fromStoreId: l1, toStoreId: l2, quantity: 5, note: 'Acabaram' }, 'pedir stock à outra loja');
    if (p) { if (f !== 'rigoroso') await g2.nega('POST', `/inventory/transfers/${p.id}/approve`, {}, 'o gerente aprovar o seu próprio pedido'); await dono.faz('POST', `/inventory/transfers/${p.id}/approve`, {}, 'aprovar o pedido'); e.confere('o stock andou antes de a loja o receber', 0, await naLoja('PENSO', l2)); await g2.cobra(`/inventory/transfers/${p.id}/receive`, {}, 'receber o pedido', () => 'x'); e.confere('receber o pedido não pôs o stock na loja', 5, await naLoja('PENSO', l2)); }
  }

  /* ── abater o caducado, contar a prateleira, devolver, comprar ── */
  const velho = (await g.get('/pharmacy/expiring?days=30', 'ver os lotes a expirar'))?.find((x) => x.batch_code === 'VELHO'); e.exige('o lote caducado não aparece na lista', !!velho && Number(velho.days_left) < 0, JSON.stringify(velho ?? null));
  if (velho) {
    await g.nega('POST', '/inventory/write-off', { productId: id('PARA'), warehouseId: l1, quantity: 60, reason: 'Caducado', batchId: velho.id }, 'abater mais do que o lote tem', /só tem/); if (f === 'desconfiado') await c.nega('POST', '/inventory/write-off', { productId: id('PARA'), warehouseId: l1, quantity: 1, reason: 'x' }, 'o caixa abater stock');
    if (await g.faz('POST', '/inventory/write-off', { productId: id('PARA'), warehouseId: l1, quantity: 6, reason: 'Caducado', batchId: velho.id }, 'abater o lote caducado')) { e.gasta('PARA', 6); l = await lotes('PARA', l1); e.exige('abater um lote mexeu noutro', (l.VELHO ?? 0) === 0 && l.L2 === 38, JSON.stringify(l)); }
  }
  const ct = await g.faz('POST', '/inventory/counts', { warehouseId: l1, notes: 'Contagem do mês' }, 'começar uma contagem');
  if (ct) {
    await g.nega('POST', '/inventory/counts', { warehouseId: l1 }, 'duas contagens ao mesmo tempo', /aberta/); const tem = await naLoja('PARA', l1); await g.faz('POST', `/inventory/counts/${ct.id}/item`, { productId: id('PARA'), countedQty: tem - 3 }, 'contar um artigo');
    if (await g.cobra(`/inventory/counts/${ct.id}/close`, {}, 'fechar a contagem', () => 'x')) { e.gasta('PARA', 3); const s = Object.values(await lotes('PARA', l1)).reduce((a, b) => a + b, 0); e.confere('depois de contar, os lotes não batem com a prateleira', await naLoja('PARA', l1), s); }
  }
  if (v1) { const n = await g.faz('POST', `/pos/invoices/${v1.id}/return`, { items: [{ productCode: 'PARA', quantity: 2 }], reason: 'Troca de medicamento', clientOpId: uuid() }, 'devolver parte de uma venda');
    if (n) { const val = r2(e.produtos.PARA.bruto * 2); e.gasta('PARA', -2); e.devolveu(v1, val); await g.nega('POST', `/pos/invoices/${v1.id}/return`, { items: [{ productCode: 'PARA', quantity: 11 }], reason: 'Outra vez', clientOpId: uuid() }, 'devolver mais do que se comprou'); } }
  if (await g.faz('POST', '/erp/stock/entry', { productId: id('AMOX'), warehouseId: l1, quantity: 20, unitCost: 700, batchCode: 'A2', expiryDate: D(400) }, 'entrada de stock com lote')) { e.gasta('AMOX', -20); e.exige('a entrada com lote não criou o lote', (await lotes('AMOX', l1)).A2 === 20, JSON.stringify(await lotes('AMOX', l1))); }
  await e.balcao([['PENSO', 3], ['PARA', 1]], 3);
  const [kpi, ver] = [await g.get('/pharmacy/metrics', 'ver os números da farmácia'), (await q(`SELECT (SELECT COUNT(*)::int FROM ${S}.product_batches WHERE quantity > 0 AND expiry_date < CURRENT_DATE) AS exp, (SELECT COUNT(*)::int FROM ${S}.product_batches WHERE quantity > 0 AND expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30) AS soon`))[0]];
  if (kpi) { e.confere('os números da farmácia: expirados', ver.exp, kpi.expired); e.confere('os números da farmácia: a expirar', ver.soon, kpi.expiring); }
  e.esperado = { 'Lotes expirados': '0', 'Exigem receita': '1' }; e.receita = true; e.loja2 = l2; e.outraLoja = Object.fromEntries(await Promise.all(Object.keys(e.produtos).map(async (x) => [x, await naLoja(x, l2)])));
}
