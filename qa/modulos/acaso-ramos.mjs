/**
 * O QUE CADA RAMO FAZ NA TARDE AO ACASO (ver acaso.mjs): reservas que se atropelam, mesas que mudam, comem e dividem a conta,
 * ordens de serviço que vão e voltam, agenda e camas da clínica, mercadoria a passar de loja. Cada ação sabe, pelo livro que a
 * simulação guarda, se o sistema tem de aceitar ou recusar, e quanto tem de cobrar.
 */
import { conta, diz, dia as D, hora, r2, r3, uuid } from './base.mjs';
import { gasto } from './restaurante.mjs';

const PT = /\b(must|should|not|is|invalid|error|undefined|null)\b/i;
/** Pode recusar, mas a falar português; devolve a resposta só se aceitou. */
async function tenta(p, metodo, url, corpo, nome) { const r = await p.pede(metodo, url, corpo); if (r.s >= 400 && r.s < 500 && PT.test(diz(r).replace(/«[^»]*»/g, ''))) p.e.achar(`aviso que não se percebe: ${nome}`, diz(r)); return r.s < 300 && r.s > 0 ? r.j ?? {} : null; }
/** Tem de dar o que o livro diz: aceitar se `pode`, recusar se não. */
async function deve(p, pode, metodo, url, corpo, nome) { conta('decisões conferidas'); return pode ? p.faz(metodo, url, corpo, `${nome} (ao acaso, podia)`) : (await p.nega(metodo, url, corpo, `${nome} (ao acaso, não podia)`), null); }

/**
 * Cobrar no mesmo instante em que um colega junta mais um artigo à conta: ou o artigo entra na fatura, ou a fatura não sai e
 * cobra-se outra vez, ou o artigo é recusado. Nunca fica por cobrar.
 */
const cobraEnquantoJuntam = async (e, c, g, base, junta, corpo, valor, extra) => {
  const pg = { corpo: { paymentType: 'CARD' }, dinheiro: 0 }, [f1, m] = await Promise.all([c.pede('POST', `${base}/invoice`, pg.corpo), g.pede('POST', junta, corpo)]); let f = f1;
  if (f.s === 409) f = await c.pede('POST', `${base}/invoice`, pg.corpo);
  if (f.s >= 300 && f.s < 500) e.achar('ao acaso: juntaram um artigo enquanto se cobrava e a conta ficou por cobrar', diz(f)); if (!(f.s > 0 && f.s < 300)) return null;
  const total = r2(valor + (m.s > 0 && m.s < 300 ? extra : 0)); e.confere('ao acaso: um artigo junto enquanto se cobrava ficou fora da fatura', total, f.j.grossTotal, 0.08); e.cobrou(f.j.grossTotal, total, pg); return f.j;
};

const hotel = (e, s) => {
  const { gerente: g, caixa: c } = e, quartos = [], res = [];
  const ativa = (r) => r.st === 'BOOKED' || r.st === 'CHECKED_IN', livre = (q, de, ate, menos) => !res.some((r) => r !== menos && r.q === q && ativa(r) && r.de < ate && de < r.ate);
  const prepara = async () => { if (quartos.length) return; for (const n of [201, 202, 203]) { const taxa = 9000 + s.ate(20) * 500, cap = s.entre(1, 3), r = await g.faz('POST', '/hotel/rooms', { code: `${n}`, name: `Quarto ${n}`, capacity: cap, rate: taxa, floor: '2' }, 'criar um quarto (ao acaso)'); const id = (Array.isArray(r) ? r[0] : r)?.id; if (id) quartos.push({ id, taxa, cap }); } };
  const limpa = async (q) => { for (const t of (await c.get('/hotel/housekeeping', 'ver as limpezas')) ?? []) if (t.status === 'PENDING' && (t.room_id ?? t.roomId) === q.id) await c.faz('POST', `/hotel/housekeeping/${t.id}/done`, {}, 'concluir a limpeza (ao acaso)'); };
  const total = (r) => r2((r.ate - r.de) * r.taxa + r.extra);
  return {
    reservar: [6, async () => { await prepara(); const q = s.de(quartos); if (!q) return; const de = s.entre(1, 9), ate = de + s.entre(1, 4), gente = s.entre(1, q.cap + 1); const j = await deve(c, gente <= q.cap && livre(q, de, ate), 'POST', '/hotel/reservations', { roomId: q.id, guestName: `Hóspede ${res.length}`, checkIn: D(de), checkOut: D(ate), guests: gente }, 'reservar'); if (j?.id) res.push({ id: j.id, q, de, ate, taxa: q.taxa, extra: 0, st: 'BOOKED' }); }],
    'dois ao mesmo quarto': [2, async () => { await prepara(); const q = s.de(quartos); if (!q) return; const de = s.entre(1, 9), ate = de + 2, podia = livre(q, de, ate); const rs = await Promise.all([0, 1].map((k) => c.pede('POST', '/hotel/reservations', { roomId: q.id, guestName: `Par ${k}`, checkIn: D(de + k), checkOut: D(ate + k), guests: 1 }))), ok = rs.map((r, k) => ({ r, k })).filter((x) => x.r.s < 300 && x.r.s > 0); e.exige('ao acaso: o mesmo quarto ficou para duas pessoas', ok.length <= 1 && (podia || ok.every((x) => livre(q, de + x.k, ate + x.k))), rs.map(diz).join(' | ')); for (const { r, k } of ok) res.push({ id: r.j.id, q, de: de + k, ate: ate + k, taxa: q.taxa, extra: 0, st: 'BOOKED' }); }],
    'cancelar a reserva': [2, async () => { const r = s.de(res.filter((x) => x.st === 'BOOKED')); if (r && await c.faz('POST', `/hotel/reservations/${r.id}/status`, { status: 'CANCELLED' }, 'cancelar a reserva (ao acaso)')) r.st = 'CANCELLED'; }],
    'reativar a reserva': [2, async () => { const r = s.de(res.filter((x) => x.st === 'CANCELLED')); if (r && await deve(c, livre(r.q, r.de, r.ate, r), 'POST', `/hotel/reservations/${r.id}/status`, { status: 'BOOKED' }, 'reativar a reserva')) r.st = 'BOOKED'; }],
    'mudar de quarto': [2, async () => { const r = s.de(res.filter((x) => x.st === 'BOOKED')), q = s.de(quartos.filter((x) => x !== r?.q)); if (r && q && q.cap >= 3 && await deve(c, livre(q, r.de, r.ate, r), 'POST', `/hotel/reservations/${r.id}/room`, { roomId: q.id, useRate: false }, 'mudar a reserva de quarto')) r.q = q; }],
    prolongar: [2, async () => { const r = s.de(res.filter(ativa)); if (!r) return; const ate = r.ate + s.entre(1, 3); if (await deve(c, livre(r.q, r.de, ate, r), 'POST', `/hotel/reservations/${r.id}/extend`, { checkOut: D(ate) }, 'prolongar')) r.ate = ate; }],
    'ver os livres': [2, async () => { await prepara(); const de = s.entre(1, 9), ate = de + s.entre(1, 3), l = await c.get(`/hotel/available?checkIn=${D(de)}&checkOut=${D(ate)}`, 'ver os quartos livres'); const ids = new Set((l?.rooms ?? l ?? []).map?.((x) => x.id)); if (l) e.exige('ao acaso: a lista de quartos livres está errada', quartos.every((q) => ids.has(q.id) === livre(q, de, ate)), `${D(de)} a ${D(ate)}: ${quartos.map((q, k) => `20${k + 1} ${livre(q, de, ate) ? 'livre' : 'ocupado'}/${ids.has(q.id) ? 'mostra' : 'não mostra'}`).join(', ')}`); }],
    'estadia completa': [3, async () => {
      await prepara(); const q = s.de(quartos.filter((x) => livre(x, 0, 1))); if (!q) return; await limpa(q); let ate = s.entre(1, 3); while (ate > 1 && !livre(q, 0, ate)) ate--; const j = await c.faz('POST', '/hotel/reservations', { roomId: q.id, guestName: 'De passagem', checkIn: D(0), checkOut: D(ate), guests: 1 }, 'reservar para hoje (ao acaso)'); if (!j) return; const r = { id: j.id, q, de: 0, ate, taxa: q.taxa, extra: 0, st: 'BOOKED' }; res.push(r);
      if (!await c.faz('POST', `/hotel/reservations/${r.id}/status`, { status: 'CHECKED_IN' }, 'dar entrada (ao acaso)')) return; r.st = 'CHECKED_IN'; const pecas = [];
      for (let k = s.ate(4); k > 0; k--) { if (s.sorte(0.5) && e.stock.AGUA - pecas.length * 3 > 6) { const n = s.entre(1, 3); if (await c.faz('POST', `/hotel/reservations/${r.id}/folio`, { productCode: 'AGUA', quantity: n }, 'lançar um consumo (ao acaso)')) { r.extra = r2(r.extra + r2(e.produtos.AGUA.bruto * n)); pecas.push(n); } } else { const v = s.entre(1, 30) * 250; if (await c.faz('POST', `/hotel/reservations/${r.id}/folio`, { description: 'Serviço', unitPrice: v, quantity: 1 }, 'lançar um serviço (ao acaso)')) r.extra = r2(r.extra + v); } }
      const v = await c.get(`/hotel/reservations/${r.id}`, 'ver a conta do hóspede'); if (v) e.confere('ao acaso: a conta do hóspede está errada', total(r), v.reservation.total, 0.03);
      if (s.sorte(0.3)) { if (await cobraEnquantoJuntam(e, c, g, `/hotel/reservations/${r.id}`, `/hotel/reservations/${r.id}/folio`, { description: 'Lavandaria', unitPrice: 1500, quantity: 1 }, total(r), 1500)) { for (const n of pecas) e.gasta('AGUA', n); r.st = 'CHECKED_OUT'; } return; }
      const pg = e.paga(total(r), s.ate(5)), f = await c.cobra(`/hotel/reservations/${r.id}/invoice`, pg.corpo, 'fazer a saída (ao acaso)'); if (f) { e.confere('ao acaso: a fatura do hotel não é a conta', total(r), f.grossTotal, 0.08); e.cobrou(f.grossTotal, total(r), pg); for (const n of pecas) e.gasta('AGUA', n); r.st = 'CHECKED_OUT'; }
    }],
  };
};

const restaurante = (e, s) => {
  const { gerente: g, caixa: c } = e, mesas = [], abertas = []; const PRATOS = ['FRANGO', 'FUNJE', 'CUCA', 'AGUA'];
  const prepara = async () => { if (mesas.length) return; for (const n of [1, 2, 3]) { const m = await g.faz('POST', '/restaurant/tables', { name: `Acaso ${n}`, seats: 4 }, 'criar uma mesa (ao acaso)'); if (m?.id) mesas.push(m.id); } };
  const total = (l) => r2(l.reduce((t, i) => t + r2(i.p * i.q), 0)), sai = (l) => { for (const i of l) if (i.x === 'FRANGO' || i.x === 'FUNJE') gasto(e, i.x, i.q); else e.gasta(i.x, i.q); };
  const sync = async (o) => { const v = await c.get(`/restaurant/orders/${o.id}`, 'ver a comanda'); if (!v) return; e.confere('ao acaso: o total da mesa está errado', total(o.l), v.order.total, 0.011); const vivos = (v.items ?? []).filter((x) => Number(x.quantity) > 0 && !x.cancelled_at); for (const i of o.l) i.id = vivos.find((x) => x.product_code === i.x && Math.abs(Number(x.quantity) - i.q) < 0.001 && !o.l.some((k) => k !== i && k.id === x.id))?.id ?? i.id; };
  return {
    'abrir mesa': [3, async () => { await prepara(); const m = s.de(mesas.filter((x) => !abertas.some((o) => o.m === x))); if (!m) return; const j = await c.faz('POST', '/restaurant/orders', { tableId: m, guests: s.entre(1, 4) }, 'abrir uma mesa (ao acaso)'); if (j?.id) abertas.push({ id: j.id, m, l: [] }); }],
    lançar: [7, async () => { const o = s.de(abertas); if (!o) return; const x = s.de(PRATOS), q = s.entre(1, 3); if ((x === 'CUCA' || x === 'AGUA') && e.stock[x] < 20) return; if (await tenta(c, 'POST', `/restaurant/orders/${o.id}/items`, { productCode: x, quantity: q }, 'lançar na mesa (ao acaso)')) { o.l.push({ x, q, p: e.produtos[x].bruto }); await sync(o); } }],
    'tirar da mesa': [2, async () => { const o = s.de(abertas.filter((k) => k.l.some((i) => i.id))); if (!o) return; const i = s.de(o.l.filter((k) => k.id)); if (await tenta(c, 'DELETE', `/restaurant/items/${i.id}`, undefined, 'tirar da mesa (ao acaso)')) { o.l.splice(o.l.indexOf(i), 1); await sync(o); } }],
    'mudar de mesa': [2, async () => { const o = s.de(abertas), m = s.de(mesas.filter((x) => x !== o?.m)); if (o && m && await deve(c, !abertas.some((k) => k.m === m), 'POST', `/restaurant/orders/${o.id}/transfer`, { tableId: m }, 'mudar de mesa')) o.m = m; }],
    'dividir a conta': [3, async () => {
      const o = s.de(abertas.filter((k) => k.l.filter((i) => i.id).length > 1)); if (!o) return; const esc = s.varios(o.l.filter((i) => i.id), s.entre(1, o.l.length - 1)).map((i) => ({ i, q: s.entre(1, i.q) })), parte = esc.map(({ i, q }) => ({ ...i, q })); if (esc.length === o.l.length && esc.every(({ i, q }) => i.q === q)) return;
      const pg = e.paga(total(parte), s.ate(5)), f = await c.cobra(`/restaurant/orders/${o.id}/split-invoice`, { ...pg.corpo, items: esc.map(({ i, q }) => ({ itemId: i.id, quantity: q })) }, 'dividir a conta (ao acaso)'); if (!f) return;
      e.confere('ao acaso: a parte da conta está errada', total(parte), f.grossTotal, 0.05); e.cobrou(f.grossTotal, total(parte), pg); sai(parte); for (const { i, q } of esc) i.q -= q; o.l = o.l.filter((i) => i.q > 0); for (const i of o.l) i.id = undefined; await sync(o);
    }],
    'pagar a mesa': [3, async () => { const o = s.de(abertas.filter((k) => k.l.length)); if (!o) return; const t = total(o.l), pg = e.paga(t, s.ate(5)), f = await c.cobra(`/restaurant/orders/${o.id}/invoice`, pg.corpo, 'pagar a mesa (ao acaso)'); if (!f) return; e.confere('ao acaso: a conta da mesa está errada', t, f.grossTotal, 0.05); e.cobrou(f.grossTotal, t, pg); sai(o.l); abertas.splice(abertas.indexOf(o), 1); }],
    'fechar a noite': [0, async () => { for (const o of [...abertas]) if (await g.faz('POST', `/restaurant/orders/${o.id}/cancel`, { reason: 'Fim da noite' }, 'cancelar uma mesa (ao acaso)')) abertas.splice(abertas.indexOf(o), 1); }],
  };
};

const servicos = (e, s) => {
  const { gerente: g, caixa: c } = e, os = [], PECAS = ['FILTRO', 'OLEO5', 'PASTILHA']; const total = (o) => r2(o.l.reduce((t, i) => t + r2(i.p * i.q), 0));
  const sync = async (o) => { const v = await c.get(`/service-orders/${o.id}`, 'ver a ordem'); if (!v) return; const d = v.order ?? v; o.st = d.status; e.confere('ao acaso: o total da ordem está errado', total(o), d.total, 0.03); const it = v.items ?? []; for (const i of o.l) i.id ??= it.find((x) => (i.x ? x.product_code === i.x : x.description === i.nome) && !o.l.some((k) => k.id === x.id))?.id; };
  return {
    'abrir ordem': [3, async () => { const j = await c.faz('POST', '/service-orders', { customerName: `Cliente ${os.length}`, customerPhone: '923111222', equipmentLabel: 'Carro', problem: 'Ao acaso' }, 'abrir uma ordem (ao acaso)'); if (j?.id) os.push({ id: j.id, l: [], st: 'OPEN' }); }],
    'juntar à ordem': [7, async () => { const o = s.de(os.filter((k) => !k.fim)); if (!o) return; const peca = s.sorte(0.5), x = s.de(PECAS), q = s.entre(1, 2), nome = `Trabalho ${o.l.length}-${s.ate(1e6)}`, p = peca ? e.produtos[x].bruto : s.entre(2, 60) * 500; if (peca && e.stock[x] < 4) return; if (await tenta(c, 'POST', `/service-orders/${o.id}/items`, peca ? { kind: 'PART', productCode: x, quantity: q } : { kind: 'LABOR', description: nome, unitPrice: p, quantity: q, ivaCode: 'NOR' }, 'juntar à ordem (ao acaso)')) { const igual = peca && o.l.find((i) => i.x === x && i.p === p); if (igual) igual.q += q; else o.l.push(peca ? { x, q, p } : { nome, q, p }); await sync(o); } /* a mesma peça soma à linha que já existe */ }],
    'corrigir a ordem': [3, async () => { const o = s.de(os.filter((k) => !k.fim && k.l.some((i) => i.id))); if (!o) return; const i = s.de(o.l.filter((k) => k.id)); if (s.sorte(0.5)) { const q = s.entre(1, 3); if (await tenta(c, 'PATCH', `/service-orders/items/${i.id}`, { quantity: q }, 'corrigir a quantidade (ao acaso)')) i.q = q; } else if (await tenta(c, 'DELETE', `/service-orders/items/${i.id}`, undefined, 'tirar da ordem (ao acaso)')) o.l.splice(o.l.indexOf(i), 1); await sync(o); }],
    'andar com a ordem': [6, async () => { const o = s.de(os.filter((k) => !k.fim)); if (!o) return; const para = s.de(['QUOTED', 'APPROVED', 'IN_PROGRESS', 'READY', 'OPEN']); if (para === 'APPROVED' && o.st === 'QUOTED') await tenta(c, 'POST', `/service-orders/${o.id}/approve-quote`, { approvedBy: 'Telefone' }, 'aprovar o orçamento (ao acaso)'); else await tenta(c, 'POST', `/service-orders/${o.id}/status`, { status: para }, 'mudar o estado da ordem (ao acaso)'); await sync(o); }],
    'cobrar a ordem': [3, async () => { const o = s.de(os.filter((k) => !k.fim && k.l.length && k.st !== 'QUOTED')); if (!o) return; const pecas = o.l.filter((i) => i.x), t = total(o), pg = e.paga(t, s.ate(5)); if (pecas.some((i) => e.stock[i.x] < pecas.filter((k) => k.x === i.x).reduce((n, k) => n + k.q, 0))) return; if (s.sorte(0.3)) { if (await cobraEnquantoJuntam(e, c, g, `/service-orders/${o.id}`, `/service-orders/${o.id}/items`, { kind: 'LABOR', description: 'Lavagem de última hora', unitPrice: 1500, quantity: 1, ivaCode: 'NOR' }, t, 1500)) { for (const i of pecas) e.gasta(i.x, i.q); o.fim = true; } return; } const f = await c.cobra(`/service-orders/${o.id}/invoice`, pg.corpo, 'cobrar a ordem (ao acaso)'); if (!f) return; e.confere('ao acaso: a fatura da ordem está errada', t, f.grossTotal, 0.08); e.cobrou(f.grossTotal, t, pg); for (const i of pecas) e.gasta(i.x, i.q); o.fim = true; }],
    'desistir da ordem': [1, async () => { const o = s.de(os.filter((k) => !k.fim)); if (o && await g.faz('POST', `/service-orders/${o.id}/status`, { status: 'CANCELLED', reason: 'Desistiu' }, 'cancelar uma ordem (ao acaso)')) o.fim = true; }],
    'fechar as ordens': [0, async () => { for (const o of os.filter((k) => !k.fim)) if (await g.faz('POST', `/service-orders/${o.id}/status`, { status: 'CANCELLED', reason: 'Fim do dia' }, 'cancelar uma ordem (ao acaso)')) o.fim = true; }],
  };
};

const clinica = (e, s, q) => {
  const { gerente: g, caixa: c } = e, med = [], pac = [], marc = [], camas = [], dentro = [];
  const prepara = async () => { if (med.length) return; for (const n of [1, 2]) { const nome = `Dr. Acaso ${n} ${e.i}`; if (await g.faz('POST', '/clinic/professionals', { name: nome, category: 'MEDICO' }, 'criar um médico (ao acaso)')) med.push(nome); } for (const n of [1, 2, 3]) { const p = await c.faz('POST', '/clinic/patients', { name: `Paciente ${n} ao acaso` }, 'criar uma ficha (ao acaso)'); if (p?.id) pac.push(p.id); const b = await g.faz('POST', '/clinic/beds', { code: `AC-${n}`, ward: 'ENFERMARIA', dailyRate: 5000 * n }, 'criar um leito (ao acaso)'); if (b?.id) camas.push({ id: b.id, taxa: 5000 * n, st: 'FREE' }); } };
  const h = (n) => hora(48 * 60 + n * 120).slice(0, 13) + ':00', ocupado = (m, n, menos) => marc.some((x) => x !== menos && x.ativa && x.m === m && x.n === n), noutra = (p, n, menos) => marc.some((x) => x !== menos && x.ativa && x.p === p && x.n === n); // o paciente também não está em dois sítios
  return {
    marcar: [5, async () => { await prepara(); const m = s.de(med), p = s.de(pac), n = s.ate(6); if (!m || !p) return; const j = await deve(c, !ocupado(m, n) && !noutra(p, n), 'POST', '/clinic/appointments', { patientId: p, professional: m, scheduledAt: h(n), reason: 'Ao acaso' }, 'marcar consulta'); if (j?.id) marc.push({ id: j.id, m, p, n, ativa: true }); }],
    desmarcar: [2, async () => { const x = s.de(marc.filter((k) => k.ativa)); if (x && await c.faz('POST', `/clinic/appointments/${x.id}/status`, { status: 'CANCELLED' }, 'desmarcar (ao acaso)')) x.ativa = false; }],
    remarcar: [3, async () => { const x = s.de(marc.filter((k) => k.ativa)), n = s.ate(6); if (x && n !== x.n && await deve(c, !ocupado(x.m, n, x) && !noutra(x.p, n, x), 'PATCH', `/clinic/appointments/${x.id}`, { scheduledAt: h(n) }, 'remarcar consulta')) x.n = n; }],
    internar: [3, async () => { await prepara(); const b = s.de(camas), p = s.de(pac.filter((k) => !dentro.some((x) => x.p === k))); if (!b || !p) return; const j = await deve(c, b.st === 'FREE', 'POST', '/clinic/admissions', { patientId: p, bedId: b.id, professional: med[0] }, 'internar'); if (j?.id) { b.st = 'OCCUPIED'; dentro.push({ id: j.id, p, b }); } }],
    'mudar de leito': [2, async () => { const x = s.de(dentro), b = s.de(camas.filter((k) => k !== x?.b)); if (x && b && await deve(c, b.st === 'FREE', 'POST', `/clinic/admissions/${x.id}/transfer`, { bedId: b.id }, 'mudar de leito')) { x.b.st = 'CLEANING'; b.st = 'OCCUPIED'; x.b = b; x.mudou = true; } }],
    'dar alta e cobrar': [3, async () => { const x = s.de(dentro); if (!x) return; const a = await c.faz('POST', `/clinic/admissions/${x.id}/discharge`, { outcome: 'DISCHARGED' }, 'dar alta (ao acaso)'); if (!a) return; x.b.st = 'CLEANING'; dentro.splice(dentro.indexOf(x), 1); const t = Number(a.total); if (!x.mudou) e.confere('ao acaso: o internamento está mal contado', x.b.taxa, t); if (!(t > 0)) return; const pg = e.paga(t, s.ate(5)), f = await c.cobra(`/clinic/admissions/${x.id}/invoice`, pg.corpo, 'cobrar o internamento (ao acaso)', (j) => j?.invoiceId ?? 'x'); if (f) { e.confere('ao acaso: a fatura do internamento está errada', t, f.grossTotal, 0.03); e.cobrou(f.grossTotal, t, pg); } }],
    'limpar o leito': [3, async () => { const b = s.de(camas.filter((k) => k.st === 'CLEANING')); if (b && await c.faz('POST', `/clinic/beds/${b.id}/status`, { status: 'FREE' }, 'limpar o leito (ao acaso)')) b.st = 'FREE'; }],
    consulta: [3, async () => { await prepara(); const p = s.de(pac), t = s.entre(4, 40) * 500; if (!p) return; const j = await c.faz('POST', '/clinic/consultations', { patientId: p, professional: med[0], symptoms: 'Ao acaso', diagnosis: 'Ao acaso', fee: t }, 'registar uma consulta (ao acaso)'); if (!j?.id) return; const pg = e.paga(t, s.ate(5)), f = await c.cobra(`/clinic/consultations/${j.id}/invoice`, pg.corpo, 'cobrar a consulta (ao acaso)', (x) => x?.invoiceId ?? 'x'); if (f) { e.confere('ao acaso: a fatura da consulta está errada', t, f.grossTotal, 0.03); e.cobrou(f.grossTotal, t, pg); } }],
    'fim do turno clínico': [0, async () => { void q; for (const x of [...dentro]) { if (await c.faz('POST', `/clinic/admissions/${x.id}/discharge`, { outcome: 'DISCHARGED' }, 'dar alta (ao acaso)')) dentro.splice(dentro.indexOf(x), 1); } }],
  };
};

const farmacia = (e, s) => ({
  'mandar para a outra loja': [4, async () => { const x = s.de(['PARA', 'PENSO', 'AMOX']), ida = s.sorte(0.6), aqui = r3(e.stock[x] - (e.outraLoja[x] ?? 0)), la = e.outraLoja[x] ?? 0, k = s.entre(1, 8), tem = ida ? aqui : la; if (await deve(e.dono, tem >= k, 'POST', '/inventory/transfer', { productId: e.produtos[x].id, fromWarehouseId: ida ? e.loja : e.loja2, toWarehouseId: ida ? e.loja2 : e.loja, quantity: k }, 'transferir entre lojas')) e.outraLoja[x] = r3(la + (ida ? k : -k)); }],
  'entrada com lote': [2, async () => { const x = s.de(['PARA', 'AMOX']), k = s.entre(1, 20); if (await e.gerente.faz('POST', '/inventory/batches', { productId: e.produtos[x].id, warehouseId: e.loja, batchCode: `AC-${uuid().slice(0, 6)}`, quantity: k, expiryDate: D(s.entre(40, 700)) }, 'dar entrada de um lote (ao acaso)')) e.gasta(x, -k); }],
});

export const RAMO_AO_ACASO = { HOSPITALITY: hotel, RESTAURANT: restaurante, SERVICES: servicos, CLINIC: clinica, PHARMACY: farmacia };
/** O que se faz no fim, para o dia fechar limpo. */
export const FIM = { RESTAURANT: 'fechar a noite', CLINIC: 'fim do turno clínico', SERVICES: 'fechar as ordens' };
