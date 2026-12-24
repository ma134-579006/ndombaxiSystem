/**
 * TARDE AO ACASO — depois do dia combinado, cada empreendedor faz o que lhe apetece: vende, devolve aos bocados, anula, muda preços
 * a meio, fecha e abre a caixa, vende fiado, deixa três clientes levar as últimas unidades ao mesmo tempo. A ordem é sorteada a
 * partir do número da empresa (repete-se igual para se poder investigar), por isso mil empresas são mil tardes diferentes.
 * O livro da empresa (base.mjs) diz sempre o que devia acontecer; no fim as contas têm de bater ao cêntimo.
 */
import { bruto, conta, dia as D, r2, r3, uuid } from './base.mjs';

/** Números ao acaso, sempre os mesmos para a mesma empresa. */
export function sorteio(semente) {
  let a = (semente * 2654435761) >>> 0;
  const um = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const ate = (n) => Math.floor(um() * n);
  return { um, ate, entre: (x, y) => x + ate(y - x + 1), de: (l) => l[ate(l.length)], sorte: (p) => um() < p, varios: (l, n) => { const c = [...l], s = []; while (c.length && s.length < n) s.push(...c.splice(ate(c.length), 1)); return s; } };
}
/** Arredonda ao cêntimo sem o erro das contas binárias (1,005 → 1,01), como o servidor. */
const cent = (n) => Math.round(Number((n * 100).toFixed(6))) / 100;
const linha = (preco, q, desc, taxa) => { const net = cent(q * preco * (1 - desc)); return { net, total: cent(net + cent(net * taxa)) }; };

export async function tarde(e, q, passos = 28) {
  const { dono, gerente: g, caixa: c } = e, s = sorteio(e.i * 31 + e.ramo.length * 7919), fora = new Set(e.fora ?? []), S = `"${e.schema}"`;
  const pin = String(100_000 + ((e.i * 7919) % 899_999)), vendas = []; let turno = 1, clientes = [];
  /** O que se pode vender ao balcão nesta loja. */
  const tem = (x) => r3((e.stock[x] ?? 0) - (e.outraLoja?.[x] ?? 0)), artigos = () => Object.keys(e.produtos).filter((x) => !fora.has(x) && tem(x) >= 1);
  const taxa = (x) => bruto(100, e.produtos[x].iva) / 100 - 1;

  const vender = async (o = {}) => {
    const escolha = s.varios(artigos(), s.entre(1, 4)); if (!escolha.length) return null;
    const ls = escolha.map((x) => ({ x, q: e.produtos[x].kg ? s.entre(5, Math.min(3000, Math.floor(tem(x) * 1000))) / 1000 : s.entre(1, Math.min(4, Math.floor(tem(x)))), desc: s.sorte(0.12) ? s.de([0.05, 0.1, 0.25, 0.333]) : 0, preco: e.produtos[x].preco, taxa: taxa(x) }));
    const total = cent(ls.reduce((t, l) => t + linha(l.preco, l.q, l.desc, l.taxa).total, 0)), pg = o.fiado ? { corpo: { paymentType: 'CREDIT', customerId: o.fiado, dueDate: D(30) }, dinheiro: 0 } : e.paga(total, s.ate(5));
    const j = await c.cobra('/pos/invoices', { lines: ls.map((l) => ({ productCode: l.x, quantity: l.q, ...(l.desc ? { discountRate: l.desc } : {}) })), paymentType: 'CASH', ...pg.corpo, ...(ls.some((l) => l.desc) ? { approvalPin: pin } : {}), ...(e.receita ? { prescriptionRef: 'RX-ACASO' } : {}), deviceKey: e.posto, clientOpId: uuid() }, o.fiado ? 'vender fiado (ao acaso)' : 'vender ao balcão (ao acaso)');
    if (!j) return null;
    e.confere('ao acaso: o total da fatura não é a soma dos artigos', total, j.grossTotal, 0.001);
    const t = Number(j.grossTotal), din = pg.corpo.payments ? pg.dinheiro : pg.dinheiro ? t : 0;
    for (const l of ls) e.gasta(l.x, l.q); e.vendeu(t, din);
    const v = { id: j.id, ls: ls.map((l) => ({ ...l, resta: l.q })), total: t, voltou: 0, dinheiro: din, outro: r2(t - din), turno, fiado: o.fiado ? { deve: t, pago: 0 } : null }; vendas.push(v); return v;
  };
  /** O que sai da gaveta quando se devolve `n`: nada se o turno dessa venda já fechou (quem devolve não tem caixa aberta). */
  const volta = (v, n) => {
    v.voltou = r2(v.voltou + n); const aberta = v.turno === turno, antes = e.gaveta;
    if (v.fiado) { const falta = r2(v.fiado.deve - v.fiado.pago), aMais = Math.max(0, r2(n - falta)); e.vendido = r2(e.vendido - n); if (aberta) e.gaveta = r2(e.gaveta - aMais); v.fiado.deve = Math.max(v.fiado.pago, r2(v.fiado.deve - n)); return; }
    e.devolveu(v, n); if (!aberta) e.gaveta = antes;
  };
  const vivas = () => vendas.filter((v) => !v.anulada && v.ls.some((l) => l.resta > 0));

  const ACOES = {
    vender: [9, vender],
    devolver: [4, async () => {
      const v = s.de(vivas()); if (!v) return; const ls = s.varios(v.ls.filter((l) => l.resta > 0), s.entre(1, 2)).map((l) => ({ l, q: e.produtos[l.x].kg ? s.entre(1, Math.round(l.resta * 1000)) / 1000 : s.entre(1, l.resta) }));
      const n = await g.cobra(`/pos/invoices/${v.id}/return`, { items: ls.map(({ l, q: k }) => ({ productCode: l.x, quantity: k })), reason: 'Devolução', clientOpId: uuid() }, 'devolver artigos (ao acaso)', (j) => j?.creditNoteNumber); if (!n) return;
      const certo = cent(ls.reduce((t, { l, q: k }) => t + linha(l.preco, k, l.desc, l.taxa).total, 0)); e.confere('ao acaso: a devolução não é o preço que se pagou', certo, n.refundTotal, 0.011);
      for (const { l, q: k } of ls) { l.resta = r3(l.resta - k); e.gasta(l.x, -k); v.bocados = (v.bocados ?? 0) + 1; } volta(v, Number(n.refundTotal));
      if (!v.ls.some((l) => l.resta > 0)) e.confere('ao acaso: devolver tudo aos bocados não dá o total da venda', v.total, v.voltou, 0.01 * (v.ls.length + v.bocados) + 0.001);
    }],
    'devolver demais': [1, async () => { const v = s.de(vendas); if (!v) return; const l = s.de(v.ls); await g.nega('POST', `/pos/invoices/${v.id}/return`, { items: [{ productCode: l.x, quantity: l.resta + 1 }], reason: 'x', clientOpId: uuid() }, 'devolver mais do que resta (ao acaso)'); }],
    anular: [2, async () => {
      const v = s.de(vendas.filter((x) => !x.anulada)); if (!v) return; const resta = v.ls.some((l) => l.resta > 0);
      if (v.fiado?.pago > 0) { await g.nega('POST', `/pos/invoices/${v.id}/cancel`, { reason: 'Engano' }, 'anular uma venda fiada que já tem dinheiro recebido', /recebidos/); return; }
      if (!resta) { await g.nega('POST', `/pos/invoices/${v.id}/cancel`, { reason: 'Engano' }, 'anular uma venda já toda devolvida'); return; }
      const n = await g.cobra(`/pos/invoices/${v.id}/cancel`, { reason: 'Engano' }, 'anular (ao acaso)', (j) => j?.creditNoteNumber ?? 'nc'); if (!n) return;
      const falta = r2(v.total - v.voltou); e.confere('ao acaso: anular não devolve o que falta', falta, n.grossTotal, 0.001 + (v.voltou ? 0.01 * v.ls.length : 0)); // cada nota de crédito arredonda as suas linhas
      for (const l of v.ls) { if (l.resta) e.gasta(l.x, -l.resta); l.resta = 0; } volta(v, Number(n.grossTotal)); v.anulada = true; if (v.fiado) v.fiado.deve = 0;
    }],
    gaveta: [1, async () => { const val = s.entre(1, 40) * 50, entra = s.sorte(0.5) || e.gaveta < val; if (await c.faz('POST', '/cashbox/session/movement', { type: entra ? 'CASH_IN' : 'CASH_OUT', amount: val, reference: 'Ao acaso' }, 'mexer na gaveta (ao acaso)')) e.gaveta = r2(e.gaveta + (entra ? val : -val)); }],
    stock: [2, async () => {
      const x = s.de(Object.keys(e.produtos).filter((k) => !fora.has(k))); if (!x) return; const productId = e.produtos[x].id, k = s.entre(1, 12), como = s.ate(3);
      if (como === 0) { if (await g.faz('POST', '/erp/stock/entry', { productId, warehouseId: e.loja, quantity: k, unitCost: r2(e.produtos[x].preco * 0.5) }, 'entrada de stock (ao acaso)')) e.gasta(x, -k); }
      else if (como === 1) { const novo = s.entre(0, 60); if (novo !== tem(x) && await g.faz('POST', '/erp/stock/adjust', { productId, warehouseId: e.loja, newQuantity: novo, reason: 'Contagem' }, 'acertar o stock (ao acaso)')) e.stock[x] = r3(novo + (e.outraLoja?.[x] ?? 0)); }
      else if (tem(x) >= k) { if (await g.faz('POST', '/inventory/write-off', { productId, warehouseId: e.loja, quantity: k, reason: 'Estragou-se' }, 'dar baixa (ao acaso)')) e.gasta(x, k); }
      else await g.nega('POST', '/inventory/write-off', { productId, warehouseId: e.loja, quantity: tem(x) + 1, reason: 'Estragou-se' }, 'dar baixa de mais do que há (ao acaso)');
    }],
    'mudar o preço': [1, async () => { const x = s.de(artigos()); if (!x) return; const p = e.produtos[x], novo = r2(p.preco * (0.7 + s.um() * 0.8)); if (await g.faz('PATCH', `/pos/products/${p.id}`, { unitPrice: novo }, 'mudar o preço (ao acaso)')) { p.preco = novo; p.bruto = bruto(novo, p.iva); } }],
    'fechar e abrir': [1, async () => {
      const engano = s.sorte(0.4) ? s.entre(-20, 20) * 50 : 0, contado = Math.max(0, r2(e.gaveta + engano)), f = await c.cobra('/cashbox/session/close', { countedCash: contado }, 'fechar o turno (ao acaso)', () => 'fecho'); if (!f) return;
      e.confere('ao acaso: a diferença do fecho está errada', r2(contado - e.gaveta), f.difference ?? 0, 0.011); turno++;
      await c.nega('POST', '/cashbox/session/movement', { type: 'CASH_IN', amount: 10 }, 'mexer na gaveta com a caixa fechada');
      const fundo = s.entre(0, 20) * 500; if (await c.cobra('/cashbox/session/open', { openingFloat: fundo, deviceKey: e.posto }, 'abrir outro turno (ao acaso)')) e.gaveta = fundo;
    }],
    'as últimas': [1, async () => {
      const x = s.de(artigos().filter((k) => tem(k) >= 2 && tem(k) === Math.floor(tem(k)))); if (!x) return; const k = Math.floor(tem(x) / 2) + (s.sorte(0.5) ? 1 : 0), cabem = Math.min(3, Math.floor(tem(x) / k)); // k > metade: só um cliente leva
      const rs = await Promise.all([1, 2, 3].map(() => c.pede('POST', '/pos/invoices', { lines: [{ productCode: x, quantity: k }], paymentType: 'CARD', deviceKey: e.posto, clientOpId: uuid(), ...(e.receita ? { prescriptionRef: 'RX-ACASO' } : {}) }))); conta('corridas às últimas unidades');
      const ok = rs.filter((r) => r.s < 300 && r.s > 0), P = e.produtos[x];
      for (const r of ok) { const t = Number(r.j.grossTotal); e.gasta(x, k); e.vendeu(t, 0); vendas.push({ id: r.j.id, ls: [{ x, q: k, resta: k, desc: 0, preco: P.preco, taxa: taxa(x) }], total: t, voltou: 0, dinheiro: 0, outro: t, turno, fiado: null }); }
      e.exige('ao acaso: três clientes às últimas unidades venderam a mais ou a menos', ok.length === cabem, `${x}: havia ${r3(tem(x) + ok.length * k)}, cada um queria ${k}, venderam-se ${ok.length} (cabiam ${cabem}): ${rs.map((r) => `${r.s} ${String(r.j?.message ?? '').slice(0, 50)}`).join(' | ')}`);
    }],
    fiado: [2, async () => { if (!clientes.length || s.sorte(0.3)) { const n = await c.faz('POST', '/pos/customers', { name: `Freguês ${clientes.length + 1} de ${e.nome}`, phone: `95${String(e.i * 10 + clientes.length).padStart(7, '0')}` }, 'criar um cliente (ao acaso)'); if (n) clientes.push(n.id); } if (clientes.length) await vender({ fiado: s.de(clientes) }); }],
    'pagar a dívida': [2, async () => {
      const v = s.de(vendas.filter((x) => x.fiado && !x.anulada && x.fiado.deve - x.fiado.pago > 1)); if (!v) return; const [r] = await q(`SELECT id::text FROM ${S}.receivables WHERE invoice_id = $1`, [v.id]), falta = r2(v.fiado.deve - v.fiado.pago), val = s.sorte(0.4) ? falta : r2(1 + s.um() * (falta - 1));
      const p = r && await g.faz('POST', `/receivables/${r.id}/payment`, { amount: val, method: 'TRANSFER' }, 'receber uma dívida (ao acaso)'); if (p) { v.fiado.pago = r2(v.fiado.pago + val); e.confere('ao acaso: a dívida que falta está errada', r2(falta - val), p.outstanding, 0.011); }
    }],
    'a mesma venda outra vez': [1, async () => {
      const x = s.de(artigos()); if (!x) return; const op = uuid(), corpo = { lines: [{ productCode: x, quantity: 1 }], paymentType: 'TRANSFER', deviceKey: e.posto, clientOpId: op, ...(e.receita ? { prescriptionRef: 'RX-ACASO' } : {}) }, j = await c.faz('POST', '/pos/invoices', corpo, 'vender (ao acaso)'); if (!j) return;
      const t = Number(j.grossTotal); e.gasta(x, 1); e.vendeu(t, 0); vendas.push({ id: j.id, ls: [{ x, q: 1, resta: 1, desc: 0, preco: e.produtos[x].preco, taxa: taxa(x) }], total: t, voltou: 0, dinheiro: 0, outro: t, turno, fiado: null });
      const r = await c.pede('POST', '/pos/invoices', corpo); e.exige('ao acaso: a fila que reenvia a mesma venda fez outra fatura', r.s >= 400 || r.j?.id === j.id, `${j.id} e ${r.j?.id}`);
    }],
    'tirar do catálogo': [1, async () => {
      const x = s.de(artigos()); if (!x) return; const id = e.produtos[x].id; if (!await g.faz('PATCH', `/pos/products/${id}`, { isActive: false }, 'tirar um artigo do catálogo (ao acaso)')) return;
      await c.nega('POST', '/pos/invoices', { lines: [{ productCode: x, quantity: 1 }], paymentType: 'CARD', deviceKey: e.posto, clientOpId: uuid() }, 'vender um artigo fora do catálogo (ao acaso)'); await g.faz('PATCH', `/pos/products/${id}`, { isActive: true }, 'voltar a pôr o artigo (ao acaso)');
    }],
    ...(e.acoes?.(s) ?? {}),
  };
  const saco = Object.entries(ACOES).flatMap(([k, [peso]]) => Array(peso).fill(k));
  for (let n = 0; n < passos; n++) { const k = s.de(saco); e.passo = `${n + 1}.º: ${k}`; await ACOES[k][1](); conta('passos ao acaso'); }
  if (e.aoFim) { e.passo = e.aoFim; await ACOES[e.aoFim][1](); }
  e.passo = ''; for (const v of vendas.filter((x) => x.fiado && !x.anulada)) { const [r] = await q(`SELECT original_amount::float AS o, paid_amount::float AS p FROM ${S}.receivables WHERE invoice_id = $1`, [v.id]); if (r) { e.confere('ao acaso: o que o freguês deve está errado', v.fiado.deve, r.o, 0.011); e.confere('ao acaso: o que o freguês já pagou está errado', v.fiado.pago, r.p, 0.011); } }
  void dono;
}
