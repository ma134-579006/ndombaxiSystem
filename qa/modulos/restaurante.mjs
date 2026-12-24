/**
 * RESTAURANTE — um dia de serviço: ficha técnica dos pratos, fornada de pão, mesas, cozinha, mudar de mesa,
 * dividir a conta, pedido ao balcão, mesa que paga na caixa e comanda cancelada.
 * Prova: o que o cliente vê na comanda é o que paga; os ingredientes saem na medida da receita; nada se cobra duas vezes.
 */
import { bruto, r2, r3, uuid } from './base.mjs';

const NOMES = ['Muxiluanda', 'Sabores da Ilha', 'Kitanda da Avó', 'Tia Maria', 'Mufete & Companhia', 'Pastelaria Kianda', 'Churrasqueira do Zé', 'Cantinho do Funje'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.mesas ? [['GET', `/restaurant/orders/${e.comandaA}`], ['POST', '/restaurant/orders', { tableId: e.mesas[0] }]] : [];

/** Receita de cada prato: ingrediente → quantidade e quebra (%). */
const RECEITAS = { FRANGO: [['PEITO', 0.4, 10], ['ARROZ', 0.2, 0], ['OLEO', 0.03, 0]], FUNJE: [['FUBA', 0.25, 0], ['PEIXE', 0.3, 20], ['OLEO', 0.05, 0]], PAO: [['FARINHA', 0.12, 5]] };
export const gasto = (e, prato, q) => { for (const [ing, por, quebra] of RECEITAS[prato]) e.gasta(ing, por * (1 + quebra / 100) * q); };

export async function dia(e) {
  const { dono, gerente: g, caixa: c } = e, f = e.feitio;
  /* ── cardápio e despensa ── */
  for (const [code, n, preco, stock] of [['PEITO', 'Peito de frango', 2500, 40], ['ARROZ', 'Arroz', 900, 50], ['OLEO', 'Óleo', 1500, 20], ['FUBA', 'Fuba de bombó', 700, 30], ['PEIXE', 'Peixe seco', 4200, 25], ['FARINHA', 'Farinha de trigo', 650, 60]]) if (!await e.artigo(code, n, preco, { stock, unit: 'KG', isIngredient: true })) return;
  for (const [code, n, preco, o] of [['FRANGO', 'Frango grelhado', 4500 + (e.i % 7) * 130, {}], ['FUNJE', 'Funje de peixe', 3900 + (e.i % 5) * 75, {}], ['CUCA', 'Cerveja', 700, { stock: 96 }], ['AGUA', 'Água 0,5 L', 263.16, { stock: 120 }], ['PAO', 'Pão', 87.72, { isProduction: true }]]) if (!await e.artigo(code, n, preco, o)) return;
  const id = (x) => e.produtos[x].id;
  if (f === 'distraído') { await g.nega('POST', `/restaurant/recipe/${id('FRANGO')}`, { items: [{ ingredientCode: 'NAOHA', quantity: 1 }] }, 'receita com um ingrediente que não existe'); await g.nega('POST', `/restaurant/recipe/${id('FRANGO')}`, { items: [{ ingredientCode: 'FRANGO', quantity: 1 }] }, 'prato que é ingrediente de si próprio'); }
  for (const [prato, its] of Object.entries(RECEITAS)) await g.faz('POST', `/restaurant/recipe/${id(prato)}`, { items: its.map(([ingredientCode, quantity, wastePct]) => ({ ingredientCode, quantity, wastePct })) }, 'gravar a receita');
  if (f === 'desconfiado') { await c.nega('POST', `/restaurant/recipe/${id('FRANGO')}`, { items: [] }, 'o caixa mudar uma receita'); await c.nega('POST', '/restaurant/tables', { name: 'Mesa do caixa' }, 'o caixa criar uma mesa'); }

  /* ── fornada ── */
  const fornada = 30 + (e.i % 4) * 5;
  await g.nega('POST', '/restaurant/production', { productCode: 'PAO', quantity: 90_000 }, 'fornada sem farinha que chegue', /insuficiente/i);
  if (f === 'distraído') await g.nega('POST', '/restaurant/production', { productCode: 'CUCA', quantity: 5 }, 'fornada de um artigo sem receita');
  const p = await g.faz('POST', '/restaurant/production', { productCode: 'PAO', quantity: fornada }, 'registar uma fornada');
  if (p) { gasto(e, 'PAO', fornada); e.gasta('PAO', -fornada); }

  /* ── sala ── */
  e.mesas = []; for (const n of [1, 2, 3, 4]) { const m = await g.faz('POST', '/restaurant/tables', { name: `Mesa ${n}`, seats: 4 }, 'criar uma mesa'); if (!m) return; e.mesas.push(m.id); }
  await g.nega('POST', '/restaurant/tables', { name: 'mesa 1' }, 'duas mesas com o mesmo nome', /Já existe/);

  const abrir = async (mesa, pessoas) => (await c.faz('POST', '/restaurant/orders', { tableId: e.mesas[mesa], guests: pessoas, customerName: `Cliente ${e.i}` }, 'abrir uma mesa'))?.id;
  const ver = (o) => c.get(`/restaurant/orders/${o}`, 'ver a comanda');
  const lancar = async (o, itens) => { for (const [productCode, quantity] of itens) await c.faz('POST', `/restaurant/orders/${o}/items`, { productCode, quantity }, 'lançar um artigo na mesa'); };
  const total = (itens) => r2(itens.reduce((s, [x, q]) => s + r2(e.produtos[x].bruto * q), 0));
  /** O que sai do stock quando se vendem estes artigos (o pão já feito sai da prateleira). */
  const sai = (itens) => { for (const [x, q] of itens) if (x === 'PAO' || !RECEITAS[x]) e.gasta(x, q); else gasto(e, x, q); };

  // Mesa 1: jantar completo, com cozinha e mudança de mesa.
  const A = [['FRANGO', 2], ['CUCA', 3], ['AGUA', 1], ['PAO', 4]], a = e.comandaA = await abrir(0, 3); if (!a) return;
  if (f === 'distraído') { await c.nega('POST', `/restaurant/orders/${a}/invoice`, { paymentType: 'CASH' }, 'faturar uma mesa vazia', /não tem artigos/); await c.nega('POST', `/restaurant/orders/${a}/items`, { productCode: 'NADA', quantity: 1 }, 'lançar um artigo que não existe'); await c.nega('POST', `/restaurant/orders/${a}/items`, { productCode: 'CUCA', quantity: -2 }, 'lançar uma quantidade negativa'); }
  if (f === 'apressado') e.exige('dois cliques abriram duas comandas na mesma mesa', (await abrir(0, 3)) === a);
  await lancar(a, A);
  // Enganou-se e tira um artigo: o total tem de acompanhar.
  await lancar(a, [['CUCA', 5]]); let v = await ver(a); const engano = v?.items?.find((x) => x.product_code === 'CUCA' && Number(x.quantity) === 5);
  if (engano) await c.faz('DELETE', `/restaurant/items/${engano.id}`, undefined, 'tirar um artigo da mesa');
  v = await ver(a); if (v) e.confere('o total da comanda não é a soma dos artigos', total(A), v.order.total);
  for (const it of v?.items ?? []) for (const s of ['PREPARING', 'READY', 'SERVED']) await c.faz('POST', `/restaurant/items/${it.id}/kitchen`, { status: s }, 'avançar na cozinha');
  const b = await abrir(1, 2); await lancar(b, [['FUNJE', 1]]);
  await c.nega('POST', `/restaurant/orders/${a}/transfer`, { tableId: e.mesas[1] }, 'passar para uma mesa ocupada', /ocupada/);
  await c.faz('POST', `/restaurant/orders/${a}/transfer`, { tableId: e.mesas[2] }, 'mudar de mesa');
  await g.nega('DELETE', `/restaurant/tables/${e.mesas[2]}`, undefined, 'apagar uma mesa com a conta aberta', /aberta/);
  const pa = e.paga(total(A)), fa = await c.cobra(`/restaurant/orders/${a}/invoice`, pa.corpo, 'faturar a mesa');
  if (fa) { e.confere('a fatura da mesa não é o total da comanda', total(A), fa.grossTotal, 0.03); e.cobrou(fa.grossTotal, total(A), pa); sai(A); }
  await c.nega('POST', `/restaurant/orders/${a}/items`, { productCode: 'CUCA', quantity: 1 }, 'lançar numa conta já faturada', /faturada|aberta/);
  const mapa = await c.get('/restaurant/table-map', 'ver o mapa das mesas'); if (mapa) e.exige('a mesa continua ocupada depois de paga', !mapa.find((t) => t.id === e.mesas[2])?.order_id);

  // Mesa 2: dois amigos dividem a conta.
  await lancar(b, [['CUCA', 4], ['PAO', 2]]); v = await ver(b);
  const cerveja = v?.items?.find((x) => x.product_code === 'CUCA'), funje = v?.items?.find((x) => x.product_code === 'FUNJE');
  if (cerveja && funje) {
    await c.nega('POST', `/restaurant/orders/${b}/split-invoice`, { items: [{ itemId: cerveja.id, quantity: 9 }], paymentType: 'CASH' }, 'dividir mais do que há na mesa', /só há/);
    const parte = [['FUNJE', 1], ['CUCA', 1]], pg = e.paga(total(parte), 1);
    const s = await c.cobra(`/restaurant/orders/${b}/split-invoice`, { ...pg.corpo, items: [{ itemId: funje.id, quantity: 1 }, { itemId: cerveja.id, quantity: 1 }] }, 'dividir a conta');
    // Dois cliques a dividir são duas partes diferentes para o servidor: o 2.º tem de ser recusado porque o prato já saiu da mesa.
    if (s) { e.confere('a parte paga não é a soma dos artigos escolhidos', total(parte), s.grossTotal, 0.03); e.cobrou(s.grossTotal, total(parte), pg); sai(parte); }
    const resto = [['CUCA', 3], ['PAO', 2]]; v = await ver(b); if (v) e.confere('depois de dividir, a mesa não fica com o resto', total(resto), v.order.total);
    const pr = e.paga(total(resto), 2), fr = await c.cobra(`/restaurant/orders/${b}/invoice`, pr.corpo, 'faturar o resto da mesa');
    if (fr) { e.confere('o resto da conta está errado', total(resto), fr.grossTotal, 0.03); e.cobrou(fr.grossTotal, total(resto), pr); sai(resto); }
  }

  // Mesa 3: desistiram antes de comer. Só a gerência cancela, com motivo, e o stock não mexe.
  const d = await abrir(3, 2); await lancar(d, [['FRANGO', 1]]);
  await c.nega('POST', `/restaurant/orders/${d}/cancel`, { reason: 'desistiram' }, 'o caixa cancelar uma comanda');
  await g.nega('POST', `/restaurant/orders/${d}/cancel`, {}, 'cancelar sem dizer porquê', /motivo/i);
  await g.faz('POST', `/restaurant/orders/${d}/cancel`, { reason: 'Os clientes desistiram' }, 'cancelar uma comanda');
  if (f === 'teimoso') { await g.nega('POST', `/restaurant/orders/${d}/cancel`, { reason: 'outra vez' }, 'cancelar duas vezes', /já estava|cancelada/); await c.nega('POST', `/restaurant/orders/${d}/invoice`, { paymentType: 'CASH' }, 'faturar uma comanda cancelada', /cancelada/); }

  // Balcão: a caixa manda para a cozinha e cobra quando está pronto.
  const B = [['FUNJE', 2], ['AGUA', 2]], k = await c.faz('POST', '/restaurant/counter-orders', { items: B.map(([productCode, quantity]) => ({ productCode, quantity })), customerName: 'Dona Rosa' }, 'mandar um pedido para a cozinha');
  if (k) {
    const kds = await c.get('/restaurant/kitchen', 'ver a cozinha'); e.exige('o pedido do balcão não chega à cozinha', JSON.stringify(kds ?? '').includes(k.id));
    for (const it of (await ver(k.id))?.items ?? []) await c.faz('POST', `/restaurant/items/${it.id}/kitchen`, { status: 'READY' }, 'avançar na cozinha');
    const pronto = (await c.get('/restaurant/counter-orders/ready', 'ver os pedidos por cobrar'))?.find((x) => x.id === k.id); e.exige('o pedido pronto não aparece na caixa', pronto?.ready === true, JSON.stringify(pronto ?? null).slice(0, 120));
    const j = await e.balcao(B, 3, { restaurantOrderId: k.id }, []); if (j) { sai(B); const depois = (await c.get('/restaurant/counter-orders/ready', 'ver os pedidos por cobrar'))?.some((x) => x.id === k.id); e.exige('um pedido pago continua por cobrar', !depois); }
  }

  // Mesa que paga na caixa: a mesa fica livre e a conta não se perde.
  const m = await abrir(0, 1), M = [['FRANGO', 1], ['AGUA', 1]]; await lancar(m, M);
  await c.faz('POST', `/restaurant/orders/${m}/close`, {}, 'mandar a conta para a caixa');
  const lista = await c.get('/restaurant/counter-orders/ready', 'ver os pedidos por cobrar'); e.exige('a conta da mesa não aparece na caixa', !!lista?.some((x) => x.id === m));
  const jm = await e.balcao(M, 4, { restaurantOrderId: m }, []); if (jm) sai(M);

  /* ── devolução e fecho ── */
  const x = await e.balcao([['CUCA', 6], ['PAO', 5]], 0);
  if (x) {
    if (f === 'desconfiado') await c.nega('POST', `/pos/invoices/${x.id}/cancel`, { reason: 'engano' }, 'o caixa anular uma fatura');
    const n = await g.faz('POST', `/pos/invoices/${x.id}/return`, { items: [{ productCode: 'CUCA', quantity: 2 }], reason: 'Garrafas partidas', clientOpId: uuid() }, 'devolver parte de uma venda');
    if (n) { const v2 = r2(bruto(e.produtos.CUCA.preco) * 2); e.gasta('CUCA', -2); e.devolveu(x, v2); }
  }
  const rel = await g.get('/restaurant/reports?days=1', 'ver o relatório do restaurante'); if (rel) e.exige('o relatório do restaurante tem números estragados', !/NaN|undefined/.test(JSON.stringify(rel)));
  await c.get('/restaurant/dashboard', 'ver o painel do restaurante'); await c.get('/restaurant/availability', 'ver o que há para vender');
  e.esperado = { 'Contas abertas': '0' };
  void dono; void r3; e.fora = [...Object.keys(RECEITAS), ...new Set(Object.values(RECEITAS).flat().map((x) => x[0]))]; // pratos e ingredientes têm as suas regras
}
