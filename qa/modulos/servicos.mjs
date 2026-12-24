/**
 * SERVIÇOS — oficina e assistência: receber a viatura, orçamento, aprovação (também pelo cliente, na página dele),
 * trabalho, fatura e entrega; levar já e pagar depois; cancelar; garantia; marcação na agenda.
 * Prova: o cliente paga o que aprovou; as peças saem uma vez e só quando se montam; nada se entrega de borla sem se saber.
 */
import { hora, r2 } from './base.mjs';

const NOMES = ['Oficina Kilamba', 'Auto Reparadora Viana', 'TecnoFix', 'Recauchutagem Benfica', 'Clínica do Telemóvel', 'Mecânica do Sr. Pedro'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.os ? [['GET', `/service-orders/${e.os}`], ['POST', `/service-orders/${e.os}/items`, { kind: 'LABOR', description: 'x', unitPrice: 1 }]] : [];

export async function dia(e, q) {
  const { gerente: g, caixa: c, cliente } = e, f = e.feitio;
  for (const [code, n, preco, stock] of [['FILTRO', 'Filtro de óleo', 3947.37, 25], ['OLEO5', 'Óleo 5W30 (5 L)', 12_500, 18], ['PASTILHA', 'Pastilhas de travão', 21_052.63, 8]]) if (!await e.artigo(code, n, preco, { stock })) return;
  const cli = (await c.faz('POST', '/pos/customers', { name: `Carlos Bento ${e.i}`, phone: `92${String(3_000_000 + e.i).padStart(7, '0')}` }, 'criar um cliente'))?.id;
  const eq = (await c.faz('POST', '/service-orders/equipments', { customerId: cli, customerName: `Carlos Bento ${e.i}`, kind: 'VEHICLE', label: 'Toyota Hilux', plate: `LD-${10 + (e.i % 89)}-${20 + (e.i % 70)}-HX`, km: 84_000 }, 'registar uma viatura'))?.id;
  if (f === 'distraído') { await c.nega('POST', '/service-orders/equipments', { label: '' }, 'viatura sem nome'); await c.nega('POST', '/service-orders', { equipmentId: '00000000-0000-4000-8000-000000000000', problem: 'x' }, 'ordem com uma viatura que não existe'); }

  const abrir = async (corpo) => (await c.faz('POST', '/service-orders', { customerId: cli, equipmentId: eq, problem: 'Barulho ao travar', warrantyDays: 90, ...corpo }, 'abrir uma ordem'))?.id;
  const ver = (id) => c.get(`/service-orders/${id}`, 'ver a ordem'), de = (v) => v?.order ?? v;
  const junta = (id, corpo) => c.faz('POST', `/service-orders/${id}/items`, corpo, 'juntar um item'), passa = (p, id, status, mais = {}) => p.faz('POST', `/service-orders/${id}/status`, { status, ...mais }, `pôr a ordem em ${status}`);
  const peca = (code, q) => r2(e.produtos[code].bruto * q);
  const fatura = async (id, valor, k, pecas, nomeAcao = 'faturar a ordem') => { const pg = e.paga(valor, k), j = await c.cobra(`/service-orders/${id}/invoice`, pg.corpo, nomeAcao); if (!j) return null;
    e.confere('a fatura da ordem não é o que o cliente viu', valor, j.grossTotal, 0.05); e.cobrou(j.grossTotal, valor, pg); for (const [x, q] of pecas) e.gasta(x, q); return j; };

  /* ── revisão completa, com orçamento aprovado ao balcão ── */
  const a = e.os = await abrir(); if (!a) return;
  await c.faz('POST', `/service-orders/${a}/receive`, { kmIn: 84_210, fuelLevel: 'HALF', vehicleState: 'Risco na porta', checklist: [{ key: 'pneus', label: 'Pneus', ok: true }], estMinutes: 120 }, 'receber a viatura');
  if (f === 'distraído') { await c.nega('POST', `/service-orders/${a}/status`, { status: 'QUOTED' }, 'orçamento sem nada lá dentro', /Junte/); await c.nega('POST', `/service-orders/${a}/items`, { kind: 'PART', productCode: 'NAOHA', quantity: 1 }, 'peça que não existe'); await c.nega('POST', `/service-orders/${a}/items`, { kind: 'LABOR', quantity: 1, unitPrice: 100 }, 'mão-de-obra sem descrição', /descrição/); await c.nega('POST', `/service-orders/${a}/invoice`, { paymentType: 'CASH' }, 'faturar uma ordem vazia', /não tem itens/); }
  const mao = 15_000 + (e.i % 11) * 500; let total = 0;
  if (await junta(a, { kind: 'LABOR', description: 'Revisão e travões', unitPrice: mao, quantity: 1, ivaCode: 'NOR' })) total = r2(total + mao);
  if (await junta(a, { kind: 'PART', productCode: 'PASTILHA', quantity: 1 })) total = r2(total + peca('PASTILHA', 1));
  if (await junta(a, { kind: 'PART', productCode: 'OLEO5', quantity: 2 })) total = r2(total + peca('OLEO5', 2));
  let v = await ver(a); if (v) e.confere('o total da ordem não é a soma dos itens', total, de(v).total, 0.02);
  // Afinal é só um óleo.
  const oleo = v?.items?.find((x) => x.product_code === 'OLEO5'); if (oleo && await c.faz('PATCH', `/service-orders/items/${oleo.id}`, { quantity: 1 }, 'corrigir a quantidade')) total = r2(total - peca('OLEO5', 1));
  await passa(c, a, 'QUOTED'); await c.nega('POST', `/service-orders/${a}/status`, { status: 'IN_PROGRESS' }, 'começar sem o cliente aprovar', /ainda não foi aprovado/);
  await c.faz('POST', `/service-orders/${a}/approve-quote`, { approvedBy: 'Carlos Bento (telefone)' }, 'aprovar o orçamento');
  await c.faz('POST', `/service-orders/${a}/start-work`, {}, 'começar o trabalho'); if (f === 'teimoso') await c.pede('POST', `/service-orders/${a}/start-work`, {});
  const st = await c.get('/pos/products?q=OLEO5', 'procurar um artigo'); const lista = st?.items ?? st ?? []; const tem = lista.find?.((x) => x.code === 'OLEO5'); if (tem) e.confere('a peça saiu do stock antes de ser faturada', e.stock.OLEO5, tem.stockQty ?? tem.stock_qty, 0.001);
  await c.faz('POST', `/service-orders/${a}/finish-work`, {}, 'acabar o trabalho');
  if (f === 'desconfiado') await c.nega('POST', `/service-orders/${a}/status`, { status: 'DELIVERED' }, 'o caixa entregar sem faturar', /gerência/);
  await fatura(a, total, 0, [['PASTILHA', 1], ['OLEO5', 1]]);
  v = await ver(a); if (v) e.exige('a ordem faturada não ficou entregue', de(v).status === 'DELIVERED', de(v).status);
  await c.nega('POST', `/service-orders/${a}/items`, { kind: 'LABOR', description: 'Lavagem', unitPrice: 1000 }, 'mudar uma ordem já faturada', /fechada|faturada/); await g.nega('POST', `/service-orders/${a}/status`, { status: 'CANCELLED', reason: 'engano' }, 'cancelar uma ordem faturada', /faturada/);

  /* ── o cliente pede na loja online e aprova na página dele ── */
  const loja = `/store/${e.code}`, on = await cliente.faz('POST', `${loja}/service-request`, { customerName: 'Joana Online', customerPhone: '925111222', equipmentType: 'DEVICE', equipmentLabel: 'Samsung A54', problem: 'O ecrã partiu' }, 'pedir um serviço na loja online');
  if (on) {
    e.confere('o pedido online não aparece por ver', 1, (await c.get('/service-orders/pending-online', 'ver os pedidos online'))?.count);
    await c.faz('POST', `/service-orders/${on.id}/receive`, { imei: '356789101112131' }, 'receber o equipamento'); e.confere('o pedido recebido continua por ver', 0, (await c.get('/service-orders/pending-online', 'ver os pedidos online'))?.count);
    const val = 27_500; await junta(on.id, { kind: 'SERVICE', description: 'Trocar o ecrã', unitPrice: val, quantity: 1 }); await passa(c, on.id, 'QUOTED');
    const pag = await cliente.get(`${loja}/service-order/${on.trackToken}`, 'ver a ordem na página do cliente'); if (pag) e.exige('a página do cliente não mostra o orçamento', JSON.stringify(pag).includes('27500'), JSON.stringify(pag).slice(0, 160));
    await cliente.nega('POST', `${loja}/service-order/${on.trackToken}/quote`, { approve: true, total: 100 }, 'aprovar um valor que já mudou', /alterou/);
    if (f === 'teimoso') { for (let k = 0; k < 3; k++) await cliente.faz('POST', `${loja}/service-order/${on.trackToken}/quote`, { approve: false, total: val }, 'recusar o orçamento');
      const [av] = await q(`SELECT COUNT(*)::int AS n FROM "${e.schema}".admin_notifications WHERE ref = $1 AND title LIKE '%recusado%'`, [on.id]); e.confere('recusar o orçamento várias vezes encheu a oficina de avisos', 1, av.n);
      await passa(c, on.id, 'OPEN').catch(() => null); await passa(c, on.id, 'QUOTED'); }
    await cliente.faz('POST', `${loja}/service-order/${on.trackToken}/quote`, { approve: true, total: val }, 'aprovar o orçamento na página'); await cliente.nega('POST', `${loja}/service-order/${on.trackToken}/quote`, { approve: false, total: val }, 'recusar depois de aprovar', /já não está/);
    await cliente.nega('GET', `${loja}/service-order/aaaaaaaaaaaaaaaaaaaaaaaa`, undefined, 'espreitar a ordem de outra pessoa');
    // Leva já e paga ao fim do mês: fica «por cobrar» até haver fatura.
    await passa(c, on.id, 'READY'); await passa(c, on.id, 'DELIVERED', { unpaid: true });
    const deve = await c.get('/service-orders?status=UNPAID', 'ver as entregues por cobrar'); e.exige('a ordem entregue sem pagar não aparece por cobrar', !!deve?.some?.((x) => x.id === on.id));
    await fatura(on.id, val, 1, [], 'cobrar depois de entregar'); e.exige('a ordem paga continua por cobrar', !(await c.get('/service-orders?status=UNPAID', 'ver as entregues por cobrar'))?.some?.((x) => x.id === on.id));
  }

  /* ── desistiu a meio: as peças não saem ── */
  const d = await abrir({ problem: 'Perda de óleo' });
  if (d) { await junta(d, { kind: 'PART', productCode: 'FILTRO', quantity: 2 }); await passa(c, d, 'IN_PROGRESS'); await c.nega('POST', `/service-orders/${d}/status`, { status: 'CANCELLED' }, 'cancelar com o trabalho começado sem dizer porquê', /motivo/i); await passa(c, d, 'CANCELLED', { reason: 'O cliente vendeu o carro' }); if (f === 'teimoso') await c.nega('POST', `/service-orders/${d}/invoice`, { paymentType: 'CASH' }, 'faturar uma ordem cancelada', /cancelada/); }

  /* ── garantia: a gerência entrega sem cobrar, com o motivo escrito ── */
  const w = await abrir({ problem: 'Voltou o barulho' });
  if (w) { await junta(w, { kind: 'LABOR', description: 'Afinar travões', unitPrice: 5000, quantity: 1 }); await g.nega('POST', `/service-orders/${w}/status`, { status: 'DELIVERED' }, 'entregar de borla sem dizer porquê', /Indique/); await passa(g, w, 'DELIVERED', { reason: 'Garantia da reparação anterior' }); e.exige('a garantia aparece como dinheiro por receber', !(await c.get('/service-orders?status=UNPAID', 'ver as entregues por cobrar'))?.some?.((x) => x.id === w)); }

  /* ── marcação para amanhã e venda ao balcão ── */
  const m = await abrir({ problem: 'Mudar o óleo' });
  if (m) { await c.nega('POST', `/service-orders/${m}/schedule`, { scheduledAt: 'depois do almoço' }, 'marcação sem data', /inválida/); const h = hora(24 * 60); await c.faz('POST', `/service-orders/${m}/schedule`, { scheduledAt: h }, 'marcar na agenda');
    const ag = await c.get('/service-orders/agenda', 'ver a agenda'); e.exige('a marcação não aparece na agenda', JSON.stringify(ag ?? '').includes(m)); }
  await e.balcao([['FILTRO', 1], ['OLEO5', 1]], 2);
  const pn = await c.get('/service-orders/dashboard', 'ver o painel dos serviços'); if (pn) { e.exige('o painel dos serviços tem números estragados', !/NaN|undefined/.test(JSON.stringify(pn))); e.confere('o painel dos serviços mostra outras vendas', Math.round(e.vendido), pn.sales?.total, 1.01); }
  e.esperado = { 'Ordens abertas': '1', 'Entregues por cobrar': '0', 'Prontas a entregar': '0' };
}
