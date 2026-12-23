/**
 * HOTEL — receção: chegada sem reserva, consumos do quarto, jantar no restaurante lançado na conta, mais uma noite,
 * mudança de quarto, saída antecipada, reservas que se pisam, reserva feita na loja online, avaria e limpeza.
 * Prova: o hóspede paga o que a conta mostra; o mesmo quarto nunca se vende duas vezes; nenhum quarto fica preso.
 */
import { dia as D, r2 } from './base.mjs';

const NOMES = ['Hotel Mussulo', 'Residencial Serra da Leba', 'Pensão Kalandula', 'Hotel Baía Azul', 'Hospedaria Tundavala', 'Hotel Welwitschia'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.estadia ? [['GET', `/hotel/reservations/${e.estadia}`], ['POST', `/hotel/reservations/${e.estadia}/status`, { status: 'CANCELLED', reason: 'outra empresa' }]] : [];

export async function dia(e) {
  const { gerente: g, caixa: c, cliente } = e, f = e.feitio;
  if (!await e.artigo('AGUA', 'Água 1,5 L', 350, { stock: 60 }) || !await e.artigo('SUMO', 'Sumo natural', 877.19, { stock: 40 })) return;
  const diaria = 18_000 + (e.i % 9) * 750, q = {};
  if (f === 'desconfiado') await c.nega('POST', '/hotel/rooms', { name: 'Quarto do caixa', rate: 1 }, 'o caixa criar um quarto');
  if (f === 'distraído') { await g.nega('POST', '/hotel/rooms', { name: '   ', rate: 1000 }, 'quarto sem nome'); await g.nega('POST', '/hotel/rooms', { name: 'Quarto', rate: -1 }, 'quarto com preço negativo'); }
  for (const [code, cap, rate] of [['101', 2, diaria], ['102', 3, r2(diaria * 1.25)], ['103', 2, diaria], ['104', 1, r2(diaria * 0.8)]]) {
    const r = await g.faz('POST', '/hotel/rooms', { code, name: `Quarto ${code}`, capacity: cap, rate, floor: '1' }, 'criar um quarto'); q[code] = (Array.isArray(r) ? r[0] : r)?.id; if (!q[code]) { e.achar('criar um quarto não devolve o quarto', JSON.stringify(r).slice(0, 120)); return; }
  }
  await g.nega('POST', '/hotel/rooms', { code: '101', name: 'Outro 101', rate: 1000 }, 'dois quartos com o mesmo número', /Já existe/);
  const estado = async (code) => (await c.get('/hotel/room-map', 'ver o mapa dos quartos'))?.find((x) => x.id === q[code])?.status;
  const reservar = (quarto, de, ate, mais = {}) => c.faz('POST', '/hotel/reservations', { roomId: q[quarto], guestName: `Hóspede ${e.i}`, guestPhone: '923000111', checkIn: D(de), checkOut: D(ate), guests: 1, ...mais }, 'fazer uma reserva');
  const ver = (id) => c.get(`/hotel/reservations/${id}`, 'ver a conta do hóspede');
  const passa = (id, status, mais = {}) => c.faz('POST', `/hotel/reservations/${id}/status`, { status, ...mais }, status === 'CHECKED_IN' ? 'dar entrada' : 'mudar a reserva');

  /* ── chega sem reserva e fica 2 noites, depois mais uma, noutro quarto ── */
  if (f === 'distraído') {
    await c.nega('POST', '/hotel/reservations', { roomId: q['101'], checkIn: D(2), checkOut: D(1) }, 'sair antes de entrar', /posterior/);
    await c.nega('POST', '/hotel/reservations', { roomId: q['101'], checkIn: D(-9), checkOut: D(-7) }, 'reservar no passado', /já passou/);
    await c.nega('POST', '/hotel/reservations', { roomId: q['104'], checkIn: D(0), checkOut: D(1), guests: 5 }, 'mais hóspedes do que camas', /capacidade/);
  }
  const a = (await reservar('101', 0, 2, { guests: 2 }))?.id; if (!a) return; e.estadia = a;
  if (f !== 'rigoroso') await c.nega('POST', `/hotel/reservations/${a}/invoice`, { paymentType: 'CASH' }, 'faturar antes da entrada', /ainda não deu entrada/);
  await passa(a, 'CHECKED_IN'); e.exige('o quarto não aparece ocupado depois da entrada', (await estado('101')) === 'OCCUPIED');
  await c.nega('POST', `/hotel/rooms/${q['101']}/status`, { status: 'AVAILABLE' }, 'pôr livre um quarto com hóspede', /tem um hóspede/);
  await c.nega('POST', '/hotel/reservations', { roomId: q['101'], guestName: 'Outro', checkIn: D(1), checkOut: D(3) }, 'vender um quarto ocupado', /já tem a reserva/);
  let conta = 2 * diaria;
  const lanca = async (corpo, valor) => { if (await c.faz('POST', `/hotel/reservations/${a}/folio`, corpo, 'lançar um consumo')) conta = r2(conta + valor); };
  await lanca({ productCode: 'AGUA', quantity: 2 }, r2(e.produtos.AGUA.bruto * 2)); await lanca({ description: 'Lavandaria', unitPrice: 2500, quantity: 1 }, 2500);
  if (f === 'distraído') { await c.nega('POST', `/hotel/reservations/${a}/folio`, { description: 'Táxi' }, 'consumo sem preço', /preço/i); await c.nega('POST', `/hotel/reservations/${a}/folio`, { productCode: 'NAOHA', quantity: 1 }, 'consumo de um artigo que não existe'); }
  // Jantar no restaurante do hotel, na conta do quarto: o stock sai já.
  const mesa = (await g.faz('POST', '/restaurant/tables', { name: 'Mesa 1' }, 'criar uma mesa'))?.id, com = mesa && (await c.faz('POST', '/restaurant/orders', { tableId: mesa, guests: 2 }, 'abrir uma mesa'))?.id;
  if (com) {
    await c.faz('POST', `/restaurant/orders/${com}/items`, { productCode: 'SUMO', quantity: 3 }, 'lançar um artigo na mesa');
    if (await c.faz('POST', `/restaurant/orders/${com}/close`, { chargeToReservationId: a }, 'pôr o jantar na conta do quarto')) { conta = r2(conta + r2(e.produtos.SUMO.bruto * 3)); e.gasta('SUMO', 3); }
    await c.nega('POST', `/restaurant/orders/${com}/invoice`, { paymentType: 'CASH' }, 'cobrar outra vez o jantar que foi para o quarto');
  }
  let v = await ver(a); if (v) e.confere('a conta do hóspede não é a soma das noites e dos consumos', conta, v.reservation.total, 0.02);
  await c.nega('POST', `/hotel/reservations/${a}/extend`, { checkOut: D(1) }, 'prolongar para trás', /posterior/);
  if (await c.faz('POST', `/hotel/reservations/${a}/extend`, { checkOut: D(3) }, 'ficar mais uma noite')) conta = r2(conta + diaria);
  // Muda de quarto mantendo o preço combinado.
  await c.faz('POST', `/hotel/reservations/${a}/room`, { roomId: q['102'], useRate: false }, 'mudar de quarto');
  e.exige('o quarto que ficou vazio não foi para limpeza', (await estado('101')) === 'CLEANING'); e.exige('o quarto novo não ficou ocupado', (await estado('102')) === 'OCCUPIED');
  v = await ver(a); if (v) e.confere('mudar de quarto mudou o preço combinado', conta, v.reservation.total, 0.02);
  await c.nega('POST', `/hotel/reservations/${a}/invoice`, { paymentType: 'CASH', nights: 40 }, 'cobrar noites que não houve', /Noites a cobrar/);
  if (f === 'desconfiado') await c.nega('POST', `/hotel/reservations/${a}/status`, { status: 'CANCELLED', reason: 'o hóspede saiu' }, 'o caixa apagar uma estadia com contas', /gerência/);
  const pg = e.paga(conta), fa = await c.cobra(`/hotel/reservations/${a}/invoice`, pg.corpo, 'fazer a saída');
  if (fa) { e.confere('a fatura não é o que a conta mostrava', conta, fa.grossTotal, 0.06); e.vendeu(fa.grossTotal, pg.dinheiro === conta ? Number(fa.grossTotal) : pg.dinheiro); e.gasta('AGUA', 2); }
  e.exige('o quarto não foi para limpeza depois da saída', (await estado('102')) === 'CLEANING');
  await c.nega('POST', `/hotel/reservations/${a}/folio`, { description: 'Minibar', unitPrice: 100 }, 'lançar consumos depois da saída', /fechada/);
  if (f === 'teimoso') await c.nega('POST', `/hotel/reservations/${a}/status`, { status: 'CHECKED_IN' }, 'voltar atrás depois da fatura', /faturada/);
  // Limpeza: concluir devolve o quarto à venda.
  for (const t of (await c.get('/hotel/housekeeping', 'ver as limpezas')) ?? []) if (t.status === 'PENDING') await c.faz('POST', `/hotel/housekeeping/${t.id}/done`, {}, 'concluir a limpeza');
  for (const x of ['101', '102']) e.exige('o quarto limpo não voltou a ficar livre', (await estado(x)) === 'AVAILABLE', `${x}: ${await estado(x)}`);

  /* ── duas pessoas querem o mesmo quarto nas mesmas noites ── */
  const [r1, r22] = await Promise.all([1, 2].map((n) => c.pede('POST', '/hotel/reservations', { roomId: q['103'], guestName: `Casal ${n}`, checkIn: D(5), checkOut: D(8), guests: 2 })));
  e.exige('o mesmo quarto foi vendido duas vezes', [r1, r22].filter((x) => x.s < 300).length === 1, `${r1.s} e ${r22.s}`);
  await c.nega('POST', '/hotel/reservations', { roomId: q['103'], checkIn: D(7), checkOut: D(9) }, 'reserva que se sobrepõe na última noite', /já tem a reserva/);
  const enc = await reservar('103', 8, 9); e.exige('não deixa entrar no dia em que o outro sai', !!enc);
  const fut = [r1, r22].find((x) => x.s < 300)?.j;
  if (fut) {
    await c.nega('POST', `/hotel/reservations/${fut.id}/status`, { status: 'CHECKED_IN' }, 'dar entrada antes do dia', /é para/); await c.nega('POST', `/hotel/reservations/${fut.id}/status`, { status: 'NO_SHOW' }, 'dar como faltoso antes do dia', /Ainda não passou/);
    await passa(fut.id, 'CANCELLED'); await passa(fut.id, 'BOOKED'); await passa(fut.id, 'CANCELLED');
    // Enquanto esteve cancelada outra pessoa ficou com as datas: já não se reativa.
    if (await reservar('103', 5, 7)) await c.nega('POST', `/hotel/reservations/${fut.id}/status`, { status: 'BOOKED' }, 'reativar por cima de outra reserva', /já tem a reserva/);
  }

  /* ── reserva feita pelo cliente na loja online ── */
  const loja = `/store/${e.code}`, livres = (await cliente.get(`${loja}/rooms?checkIn=${D(5)}&checkOut=${D(6)}`, 'ver os quartos na loja online'))?.rooms ?? [];
  e.exige('a loja online mostra um quarto já reservado', !livres.some((x) => x.id === q['103'])); e.exige('a loja online não mostra os quartos livres', livres.some((x) => x.id === q['101']));
  const on = await cliente.faz('POST', `${loja}/reservation`, { roomId: q['101'], guestName: 'Ana Online', guestPhone: '924555666', checkIn: D(5), checkOut: D(7), guests: 1 }, 'reservar na loja online');
  await cliente.nega('POST', `${loja}/reservation`, { roomId: q['101'], guestName: 'Outra', checkIn: D(6), checkOut: D(8) }, 'reservar na loja um quarto já tomado', /já tem a reserva/);
  if (on) {
    e.confere('a loja online diz outro preço', 2 * diaria, on.total); e.confere('a reserva online não aparece por confirmar', 1, (await c.get('/hotel/pending-online', 'ver as reservas por confirmar'))?.count);
    await c.faz('POST', `/hotel/reservations/${on.id}/confirm`, {}, 'confirmar a reserva online'); e.confere('a reserva confirmada continua por confirmar', 0, (await c.get('/hotel/pending-online', 'ver as reservas por confirmar'))?.count);
  }

  /* ── avaria no 104 ── */
  const av = await c.faz('POST', '/hotel/maintenance', { roomId: q['104'], problem: 'Ar condicionado avariado' }, 'registar uma avaria');
  if (av) {
    e.exige('o quarto avariado continua à venda', (await estado('104')) === 'MAINTENANCE'); await c.nega('POST', '/hotel/reservations', { roomId: q['104'], checkIn: D(0), checkOut: D(1) }, 'reservar um quarto avariado', /manutenção|Indisponível|indisponível/);
    const mid = av.id ?? (await c.get('/hotel/maintenance', 'ver as avarias'))?.[0]?.id; if (mid) { for (const s of ['IN_REPAIR', 'DONE']) await c.faz('POST', `/hotel/maintenance/${mid}/status`, { status: s }, 'avançar a avaria'); e.exige('o quarto arranjado não voltou a ficar livre', (await estado('104')) === 'AVAILABLE', await estado('104')); }
  }

  /* ── saída antecipada: combinou 3 noites, fica 1 ── */
  const s = (await reservar('104', 0, 3))?.id;
  if (s) { await passa(s, 'CHECKED_IN'); const val = r2(diaria * 0.8), p2 = e.paga(val, 2), fs = await c.cobra(`/hotel/reservations/${s}/invoice`, { ...p2.corpo, nights: 1 }, 'sair mais cedo');
    if (fs) { e.confere('a saída antecipada não cobra só a noite que ficou', val, fs.grossTotal, 0.03); e.vendeu(fs.grossTotal, p2.dinheiro === val ? Number(fs.grossTotal) : p2.dinheiro); } }

  /* ── o hóspede desaparece no próprio dia: só a gerência apaga a estadia ── */
  const z = (await reservar('102', 0, 1))?.id;
  if (z) { await passa(z, 'CHECKED_IN'); await g.nega('POST', `/hotel/reservations/${z}/status`, { status: 'CANCELLED' }, 'anular uma estadia sem dizer porquê', /motivo/i); await g.faz('POST', `/hotel/reservations/${z}/status`, { status: 'CANCELLED', reason: 'Entrada feita por engano' }, 'anular uma estadia'); e.exige('o quarto da estadia anulada ficou preso', (await estado('102')) === 'CLEANING'); }
  const painel = await c.get('/hotel/dashboard', 'ver o painel do hotel'); if (painel) e.exige('o painel do hotel tem números estragados', !/NaN|undefined/.test(JSON.stringify(painel)));
  e.esperado = { 'Reservas por confirmar': '0', 'Ocupação agora': '0%' };
}
