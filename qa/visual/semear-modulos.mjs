/**
 * Uma empresa de cada ramo a meio do dia (mesas abertas, hóspedes no quarto, ordens a andar, doentes internados), para o percurso
 * visual ver os ecrãs dos módulos com gente lá dentro. Usa as mesmas simulações de qa/modulos. Só dados fictícios, só em localhost.
 * Uso: node qa/visual/semear-modulos.mjs   → qa/.modulos.json
 */
import fs from 'node:fs';
import { db } from '../lib.mjs';
import { achados, dia as D, Empresa, hora, PASS } from '../modulos/base.mjs';
import { tarde } from '../modulos/acaso.mjs';
import { RAMO_AO_ACASO } from '../modulos/acaso-ramos.mjs';

const RAMOS = { RESTAURANT: 'restaurante', HOSPITALITY: 'hotel', SERVICES: 'servicos', CLINIC: 'clinica', PHARMACY: 'farmacia' };
const COMPRIDO = 'Domingas Teresa Francisco Sebastião da Conceição Van-Dúnem'; // nomes como os há: é com eles que os ecrãs rebentam
const c = await db(), q = async (sql, p) => (await c.query(sql, p)).rows, sai = {};

/** O que fica a meio em cada ramo. */
const AMEIO = {
  RESTAURANT: async ({ gerente: g, caixa: x }) => {
    for (const [n, area, pratos] of [['Mesa da Família Van-Dúnem Sebastião', 'Esplanada', ['FRANGO', 'CUCA']], ['Mesa 12', 'Sala', ['FUNJE', 'AGUA']]]) {
      const m = await g.faz('POST', '/restaurant/tables', { name: n, area, seats: 6 }, 'criar uma mesa'), o = m && await x.faz('POST', '/restaurant/orders', { tableId: m.id, guests: 4 }, 'abrir a mesa');
      if (o) { for (const p of pratos) await x.faz('POST', `/restaurant/orders/${o.id}/items`, { productCode: p, quantity: 2 }, 'lançar na mesa'); }
    }
  },
  HOSPITALITY: async ({ gerente: g, caixa: x }) => {
    for (const [code, dias, entra] of [['501', 3, true], ['502', 2, false]]) {
      const r = await g.faz('POST', '/hotel/rooms', { code, name: `Quarto ${code}`, category: 'Suíte vista mar', capacity: 2, rate: 45000, floor: '5' }, 'criar um quarto'), id = (Array.isArray(r) ? r[0] : r)?.id; if (!id) continue;
      const v = await x.faz('POST', '/hotel/reservations', { roomId: id, guestName: COMPRIDO, checkIn: D(entra ? 0 : 1), checkOut: D(dias), guests: 2 }, 'reservar'); if (!v || !entra) continue;
      await x.faz('POST', `/hotel/reservations/${v.id}/status`, { status: 'CHECKED_IN' }, 'dar entrada'); await x.faz('POST', `/hotel/reservations/${v.id}/folio`, { description: 'Lavandaria e engomadoria expresso', unitPrice: 7500, quantity: 2 }, 'lançar um serviço');
    }
  },
  SERVICES: async ({ caixa: x }) => {
    for (const [equip, estado] of [['Toyota Hilux 2.8 D-4D cabine dupla · LD-12-34-AB', 'IN_PROGRESS'], ['Gerador Perkins 20 kVA', 'QUOTED']]) {
      const o = await x.faz('POST', '/service-orders', { customerName: COMPRIDO, customerPhone: '923111222', equipmentLabel: equip, problem: 'Faz barulho ao arrancar e perde força nas subidas' }, 'abrir uma ordem'); if (!o) continue;
      await x.faz('POST', `/service-orders/${o.id}/items`, { kind: 'LABOR', description: 'Revisão completa com mudança de óleo e filtros', unitPrice: 35000, quantity: 1, ivaCode: 'NOR' }, 'juntar trabalho'); await x.faz('POST', `/service-orders/${o.id}/items`, { kind: 'PART', productCode: 'FILTRO', quantity: 2 }, 'juntar uma peça');
      await x.faz('POST', `/service-orders/${o.id}/status`, { status: estado }, 'mudar o estado');
    }
  },
  CLINIC: async ({ gerente: g, caixa: x, i }) => {
    const p = await x.faz('POST', '/clinic/patients', { name: COMPRIDO, phone: '923444555' }, 'criar uma ficha'), b = await g.faz('POST', '/clinic/beds', { code: 'QUA-07', ward: 'QUARTO', room: 'Ala nascente, piso 2', dailyRate: 18000 }, 'criar um leito'); if (!p) return;
    if (b) await x.faz('POST', '/clinic/admissions', { patientId: p.id, bedId: b.id, reason: 'Vigilância depois do parto' }, 'internar');
    await g.faz('POST', '/clinic/professionals', { name: `Dra. ${COMPRIDO} ${i}`, category: 'MEDICO' }, 'criar uma médica');
    await x.faz('POST', '/clinic/appointments', { patientId: p.id, professional: `Dra. ${COMPRIDO} ${i}`, scheduledAt: hora(30), reason: 'Consulta de rotina' }, 'marcar');
    await x.faz('POST', '/clinic/exams', { patientId: p.id, examType: 'Ecografia obstétrica do terceiro trimestre', fee: 22000 }, 'pedir um exame');
  },
  PHARMACY: async (e) => { for (const [x, d] of [['PARA', 12], ['AMOX', 25], ['PARA', 3]]) await e.gerente.faz('POST', '/inventory/batches', { productId: e.produtos[x].id, warehouseId: e.loja, batchCode: `LOTE-A-ACABAR-${d}`, quantity: 15, expiryDate: D(d) }, 'dar entrada de um lote');
    // Um lote já fora do prazo (a entrada não o aceita): é o caso em que aparece «Abater».
    await q(`UPDATE "${e.schema}".product_batches SET expiry_date = CURRENT_DATE - 2 WHERE batch_code = 'LOTE-A-ACABAR-3'`); },
};
await Promise.all(Object.entries(RAMOS).map(async ([ramo, f]) => {
  const m = await import(`../modulos/${f}.mjs`), e = new Empresa(900, ramo, m.nome(900)); await e.nasce(); if (!e.vivo) return;
  await m.dia(e, q); e.acoes = (s) => RAMO_AO_ACASO[ramo]?.(e, s, q) ?? {}; await tarde(e, q, 30); e.passo = 'a meio do dia'; await AMEIO[ramo](e);
  sai[ramo] = { nome: e.nome, email: `dono900@${ramo.toLowerCase()}.test`, senha: PASS };
}));
for (const [k, a] of achados) console.log(`■ ${k}: ${a.exemplos[0]}`);
fs.writeFileSync('qa/.modulos.json', JSON.stringify(sai)); console.log(`${Object.keys(sai).length} ramos prontos: ${Object.values(sai).map((x) => x.nome).join(', ')}`);
await c.end(); process.exit(Object.keys(sai).length === 5 && !achados.size ? 0 : 1);
