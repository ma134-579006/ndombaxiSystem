/**
 * CLÍNICA — um dia de atendimento: ficha do paciente, agenda, sinais vitais, consulta, receita com alergia, farmácia,
 * exames, emergência que acaba em internamento, mudança de leito, alta, convénio e marcação feita na loja online.
 * Prova: cada ato cobra-se uma vez; o convénio paga a parte dele e o paciente a outra; nenhum leito fica preso;
 * o medicamento sai do lote certo; o aviso de alergia aparece sempre.
 */
import { conta, dia as D, hora, r2 } from './base.mjs';

const NOMES = ['Clínica Boa Esperança', 'Centro Médico Kilamba', 'Clínica Sagrada Saúde', 'Policlínica Talatona', 'Consultório Dra. Neusa', 'Centro de Saúde Viana'];
export const nome = (i) => `${NOMES[i % NOMES.length]} ${i + 1}`;
export const antes = (e) => e.paciente ? [['GET', `/clinic/patients/${e.paciente}`], ['GET', `/clinic/patients/${e.paciente}/record`], ['POST', `/clinic/vitals`, { patientId: e.paciente, heartRate: 70 }]] : [];

export async function dia(e, q) {
  const { gerente: g, caixa: c, cliente } = e, f = e.feitio, S = `"${e.schema}"`;
  for (const [code, n, preco, stock, ativo] of [['AMOX', 'Amoxicilina 500 mg', 1200, 40, 'Amoxicilina'], ['PARA', 'Paracetamol 1 g', 450, 100, 'Paracetamol'], ['IBUP', 'Ibuprofeno 400 mg', 600, 30, 'Ibuprofeno']]) if (!await e.artigo(code, n, preco, { stock, activeIngredient: ativo, requiresPrescription: code === 'AMOX', ivaCode: 'ISE', exemptionCode: 'M10' })) return;
  const medico = `Dra. Neusa Pinto ${e.i}`; if (!await g.faz('POST', '/clinic/professionals', { name: medico, category: 'MEDICO', specialty: 'Clínica geral', licenseNumber: `OM-${e.i}` }, 'criar um médico')) return;
  if (f === 'desconfiado') await c.nega('POST', '/clinic/professionals', { name: 'Falso médico' }, 'o caixa criar um médico');

  /* ── fichas ── */
  if (f === 'distraído') { await c.nega('POST', '/clinic/patients', { name: '  ' }, 'paciente sem nome'); await c.nega('POST', '/clinic/patients', { name: 'Bebé', birthDate: D(30) }, 'nascer no futuro', /futuro/); }
  const nif = `00${String(4_000_000 + e.i).padStart(7, '0')}LA04`, joana = e.paciente = (await c.faz('POST', '/clinic/patients', { name: `Joana Manuel ${e.i}`, phone: '923456789', nif, birthDate: '1988-03-14', sex: 'F', bloodType: 'O+', allergies: 'Penicilina' }, 'criar uma ficha'))?.id; if (!joana) return;
  await c.nega('POST', '/clinic/patients', { name: 'Outra pessoa', nif }, 'duas fichas com o mesmo NIF', /Já existe/);
  const pedro = (await c.faz('POST', '/clinic/patients', { name: `Pedro Capita ${e.i}`, birthDate: '1975-09-02', sex: 'M' }, 'criar uma ficha'))?.id;

  /* ── agenda ── */
  const quando = hora(90), m1 = await c.faz('POST', '/clinic/appointments', { patientId: joana, professional: medico, scheduledAt: quando, reason: 'Dores de garganta' }, 'marcar uma consulta');
  await c.nega('POST', '/clinic/appointments', { patientId: pedro, professional: medico, scheduledAt: quando }, 'dois pacientes à mesma hora no mesmo médico');
  const enc = await c.faz('POST', '/clinic/appointments', { patientId: pedro, professional: medico, scheduledAt: quando, overlap: true }, 'encaixar um paciente'); if (enc) await c.faz('POST', `/clinic/appointments/${enc.id}/status`, { status: 'CANCELLED' }, 'cancelar uma marcação');
  const on = await cliente.faz('POST', `/store/${e.code}/appointment`, { patientName: 'Marta Online', patientPhone: '926777888', professional: medico, scheduledAt: hora(26 * 60), reason: 'Consulta de rotina' }, 'marcar na loja online');
  if (on) { const n = await c.get('/clinic/appointments/pending-online', 'ver as marcações online'); e.confere('a marcação online não aparece por confirmar', 1, n?.count ?? n); const id = on.id ?? (await q(`SELECT id::text FROM ${S}.clinic_appointments WHERE source = 'ONLINE' LIMIT 1`))[0]?.id; await c.faz('PATCH', `/clinic/appointments/${id}`, { confirm: true }, 'confirmar a marcação online'); const d = await c.get('/clinic/appointments/pending-online', 'ver as marcações online'); e.confere('a marcação confirmada continua por confirmar', 0, d?.count ?? d); }

  /* ── consulta ── */
  await c.nega('POST', '/clinic/vitals', { patientId: joana, systolic: 80, diastolic: 120 }, 'tensão trocada', /máxima/); await c.nega('POST', '/clinic/vitals', { patientId: joana, temperatureC: 370 }, 'temperatura impossível', /fora do possível/);
  await c.faz('POST', '/clinic/vitals', { patientId: joana, temperatureC: 38.4, systolic: 125, diastolic: 82, heartRate: 92, spo2: 98, weightKg: 64 }, 'medir os sinais vitais');
  const taxa = 12_000 + (e.i % 13) * 250, con = await c.faz('POST', '/clinic/consultations', { appointmentId: m1?.id, patientId: joana, professional: medico, symptoms: 'Garganta inflamada, febre', diagnosis: 'Amigdalite', fee: taxa }, 'registar a consulta');
  const cobraAto = async (url, valor, k, nomeAcao) => { const pg = e.paga(valor, k), j = await c.cobra(url, pg.corpo, nomeAcao, (x) => x?.invoiceId ?? 'convénio'); if (j?.grossTotal != null) { e.confere(`${nomeAcao}: a fatura não é o preço combinado`, valor, j.grossTotal, 0.02); e.cobrou(j.grossTotal, valor, pg); } return j; };
  if (con) { await cobraAto(`/clinic/consultations/${con.id}/invoice`, taxa, 0, 'faturar a consulta'); await c.nega('PATCH', `/clinic/consultations/${con.id}`, { fee: 1 }, 'mudar o preço de uma consulta já faturada', /faturada/); const falta = await c.get('/clinic/consultations/unbilled', 'ver as consultas por faturar'); e.exige('a consulta paga continua por faturar', !(falta ?? []).some?.((x) => x.id === con.id)); }

  /* ── receita: alérgica à penicilina ── */
  const id = (x) => e.produtos[x].id, itens = [{ productId: id('AMOX'), medication: 'Amoxicilina 500 mg', dosage: '500 mg', posology: '8/8 h', duration: '7 dias', quantity: 2 }];
  await c.nega('POST', '/clinic/prescriptions', { patientId: joana, professional: medico, items: [] }, 'receita sem medicamentos', /pelo menos/);
  await c.nega('POST', '/clinic/prescriptions', { patientId: joana, professional: medico, items: itens }, 'receitar a quem é alérgico sem avisar', /alérgic/);
  const rx = await c.faz('POST', '/clinic/prescriptions', { patientId: joana, professional: medico, items: [{ productId: id('PARA'), medication: 'Paracetamol 1 g', posology: '8/8 h', quantity: 10 }, { medication: 'Pastilhas para a garganta', quantity: 1 }] }, 'passar uma receita');
  if (rx) {
    await c.nega('POST', `/clinic/prescriptions/${rx.id}/invoice`, { paymentType: 'CASH' }, 'cobrar medicamentos por entregar', /depois de dispensada/);
    const v = await c.get(`/clinic/prescriptions/${rx.id}`, 'ver a receita'), val = r2(e.produtos.PARA.bruto * 10); if (v) e.confere('a receita mostra outro total', val, v.total);
    if (await c.cobra(`/clinic/prescriptions/${rx.id}/dispense`, {}, 'entregar os medicamentos', () => 'x')) e.gasta('PARA', 10);
    await cobraAto(`/clinic/prescriptions/${rx.id}/invoice`, val, 1, 'faturar os medicamentos'); await g.nega('POST', `/clinic/prescriptions/${rx.id}/cancel`, {}, 'anular uma receita já entregue', /dispensada/);
  }
  // O médico viu o aviso e insiste: fica na auditoria.
  const rx2 = await c.faz('POST', '/clinic/prescriptions', { patientId: joana, professional: medico, allergyOk: true, items: itens }, 'receitar depois de ver o aviso');
  if (rx2) { const a = await q(`SELECT 1 FROM ${S}.tenant_audit_log WHERE action = 'PRESCRIPTION_ALLERGY_OVERRIDE' AND entity_id = $1`, [rx2.id]); e.exige('receitar a quem é alérgico não ficou na auditoria', a.length === 1); await g.faz('POST', `/clinic/prescriptions/${rx2.id}/cancel`, {}, 'anular uma receita'); await c.nega('POST', `/clinic/prescriptions/${rx2.id}/dispense`, {}, 'entregar uma receita anulada', /cancelada/); }
  const rx3 = await c.faz('POST', '/clinic/prescriptions', { patientId: pedro, professional: medico, items: [{ productId: id('IBUP'), medication: 'Ibuprofeno', quantity: 500 }] }, 'passar uma receita grande'); if (rx3) await c.nega('POST', `/clinic/prescriptions/${rx3.id}/dispense`, {}, 'entregar mais do que há', /insuficiente/i);

  /* ── exames ── */
  const preco = 8_500, ex = await c.faz('POST', '/clinic/exams', { patientId: joana, examType: 'Hemograma', requestedBy: medico, fee: preco }, 'pedir um exame');
  if (ex) {
    await c.nega('POST', `/clinic/exams/${ex.id}/status`, { resultText: 'Normal' }, 'escrever o resultado antes do exame', /ao concluir/); for (const s of ['COLLECTED', 'IN_LAB']) await c.faz('POST', `/clinic/exams/${ex.id}/status`, { status: s }, 'avançar o exame'); await c.faz('POST', `/clinic/exams/${ex.id}/status`, { status: 'DONE', resultText: 'Leucócitos 11 200' }, 'escrever o resultado');
    await cobraAto(`/clinic/exams/${ex.id}/invoice`, preco, 2, 'faturar o exame'); await c.nega('POST', `/clinic/exams/${ex.id}/status`, { status: 'CANCELLED' }, 'cancelar um exame entregue'); }
  await c.nega('POST', '/clinic/exams', { examType: 'Raio X', fee: 100 }, 'exame de ninguém', /paciente/i);

  /* ── convénio a 80 % ── */
  const seg = await g.faz('POST', '/clinic/insurers', { name: `ENSA Saúde ${e.i}`, plan: 'Plus', coveragePct: 80, nif: `54${String(17_000_000 + e.i)}` }, 'criar um convénio');
  let coberto = 0;
  if (seg && pedro) {
    await c.faz('POST', `/clinic/patients/${pedro}/insurer`, { insurerId: seg.id }, 'pôr o convénio no paciente');
    const t2 = 20_000, c2 = await c.faz('POST', '/clinic/consultations', { patientId: pedro, professional: medico, symptoms: 'Dores no joelho', diagnosis: 'Entorse', fee: t2 }, 'registar a consulta');
    if (c2) { const parte = r2(t2 * 0.2), pg = e.paga(parte, 3), j = await c.cobra(`/clinic/consultations/${c2.id}/invoice`, pg.corpo, 'faturar com convénio');
      if (j) { e.confere('ao paciente do convénio não se cobrou só a parte dele', parte, j.grossTotal, 0.02); e.confere('a parte do convénio está errada', t2 * 0.8, j.covered); e.cobrou(j.grossTotal, parte, pg); coberto = r2(t2 * 0.8); } }
  }

  /* ── emergência → internamento → mudança de leito → alta ── */
  const cama = {}; for (const [code, ward, rate] of [['ENF-01', 'ENFERMARIA', 15_000], ['UTI-01', 'UTI', 60_000]]) cama[code] = (await g.faz('POST', '/clinic/beds', { code, ward, dailyRate: rate }, 'criar um leito'))?.id;
  await g.nega('POST', '/clinic/beds', { code: 'enf-01' }, 'dois leitos com o mesmo código', /Já existe/);
  const tri = await c.faz('POST', '/clinic/emergency', { patientName: `António Desconhecido ${e.i}`, complaint: 'Dor no peito', risk: 'YELLOW' }, 'registar uma emergência');
  if (tri && cama['ENF-01']) {
    await c.faz('POST', `/clinic/emergency/${tri.id}/status`, { status: 'IN_CARE', risk: 'RED' }, 'atender a emergência'); await c.nega('POST', `/clinic/emergency/${tri.id}/status`, { status: 'ADMITTED' }, 'internar sem escolher o leito', /escolha o leito/);
    const adm = await c.cobra('/clinic/admissions', { bedId: cama['UTI-01'], triageId: tri.id, professional: medico }, 'internar'); const leito = async (x) => ((await c.get('/clinic/beds', 'ver os leitos')) ?? []).find((b) => b.id === cama[x])?.status;
    if (adm?.id) {
      e.exige('o leito não ficou ocupado', (await leito('UTI-01')) === 'OCCUPIED'); await c.nega('POST', '/clinic/admissions', { patientId: joana, bedId: cama['UTI-01'] }, 'dois pacientes no mesmo leito', /não está livre/); await c.nega('POST', `/clinic/beds/${cama['UTI-01']}/status`, { status: 'FREE' }, 'pôr livre um leito ocupado', /internado/);
      await c.nega('POST', `/clinic/admissions/${adm.id}/invoice`, { paymentType: 'CASH' }, 'faturar sem dar alta', /alta/);
      await c.faz('POST', `/clinic/admissions/${adm.id}/transfer`, { bedId: cama['ENF-01'] }, 'mudar de leito'); e.exige('o leito de onde saiu não foi para limpeza', (await leito('UTI-01')) === 'CLEANING');
      const alta = await c.faz('POST', `/clinic/admissions/${adm.id}/discharge`, { outcome: 'DISCHARGED' }, 'dar alta'); e.exige('o leito ficou preso depois da alta', (await leito('ENF-01')) === 'CLEANING');
      if (alta) { e.confere('o internamento de um dia não cobrou um dia', 15_000, alta.total); await cobraAto(`/clinic/admissions/${adm.id}/invoice`, Number(alta.total), 4, 'faturar o internamento'); }
      if (f === 'teimoso') await c.nega('POST', `/clinic/admissions/${adm.id}/discharge`, {}, 'dar alta duas vezes', /fechada/);
      for (const x of ['UTI-01', 'ENF-01']) await c.faz('POST', `/clinic/beds/${cama[x]}/status`, { status: 'FREE' }, 'limpar o leito');
    }
  }
  /* ── o convénio paga no fim do mês ── */
  if (coberto) {
    const sin = ((await c.get('/clinic/claims', 'ver as contas dos convénios')) ?? []).filter?.((x) => x.insurer_id === seg.id) ?? []; e.confere('a conta do convénio não é a soma do que cobriu', coberto, sin.reduce((s, x) => s + Number(x.covered), 0));
    let j = await g.cobra(`/clinic/insurers/${seg.id}/invoice`, { dueDate: D(30) }, 'faturar ao convénio'); if (j?.grossTotal != null) { e.confere('a fatura ao convénio está errada', coberto, j.grossTotal, 0.02); e.vendeu(j.grossTotal, 0); }
    await g.nega('POST', `/clinic/insurers/${seg.id}/invoice`, { dueDate: D(30) }, 'faturar o convénio duas vezes');
    const doConvenio = async (st) => ((await c.get(`/clinic/claims?status=${st}`, 'ver as contas dos convénios')) ?? []).filter?.((x) => x.insurer_id === seg.id) ?? [], soma = (l) => r2(l.reduce((t, x) => t + Number(x.covered), 0));
    if (j?.invoiceId && e.i % 2) {
      // A seguradora devolveu a fatura: nota de crédito, os atos voltam a «por faturar» e fatura-se outra vez.
      const vivo = (await doConvenio('SUBMITTED'))[0]; if (vivo) await g.nega('POST', `/clinic/claims/${vivo.id}/status`, { status: 'REJECTED' }, 'recusar um ato com a fatura do convénio de pé', /nota de crédito/);
      const nc = await g.cobra(`/pos/invoices/${j.invoiceId}/cancel`, { reason: 'NIF errado' }, 'anular a fatura do convénio', (x) => x?.creditNoteNumber ?? 'nc'); if (nc) e.vendido = r2(e.vendido - Number(nc.grossTotal));
      e.confere('anulada a fatura do convénio, os atos não voltaram a ficar por faturar', coberto, soma(await doConvenio('PENDING')));
      j = await g.cobra(`/clinic/insurers/${seg.id}/invoice`, { dueDate: D(30) }, 'faturar outra vez ao convénio'); if (j?.grossTotal != null) { e.confere('a segunda fatura ao convénio está errada', coberto, j.grossTotal, 0.02); e.vendeu(j.grossTotal, 0); }
    }
    // O convénio paga um dos atos e duas pessoas carregam em «Recebido» ao mesmo tempo: um só recibo.
    const um = j?.invoiceId ? (await doConvenio('SUBMITTED'))[0] : null;
    if (um) {
      await Promise.all([0, 1].map(() => g.pede('POST', `/clinic/claims/${um.id}/status`, { status: 'PAID', method: 'TRANSFER' }))); conta('duplos cliques');
      const [p] = await q(`SELECT COALESCE(SUM(p.amount), 0)::float AS t FROM ${S}.receivable_payments p JOIN ${S}.receivables r ON r.id = p.receivable_id WHERE r.invoice_id = $1`, [j.invoiceId]);
      e.confere('o que o convénio pagou não é o que ficou recebido', Number(um.covered), p.t, 0.011); e.confere('o ato pago pelo convénio não ficou como recebido', 1, (await doConvenio('PAID')).filter((x) => x.id === um.id).length);
    }
  }
  const pr = await g.get(`/clinic/patients/${joana}/record`, 'ver o prontuário'); if (pr) e.exige('o prontuário não tem tudo', pr.consultations?.length === 1 && pr.prescriptions?.length === 2 && pr.vitals?.length === 1 && pr.exams?.length === 1, JSON.stringify({ c: pr.consultations?.length, r: pr.prescriptions?.length, v: pr.vitals?.length, x: pr.exams?.length }));
  const pn = await c.get('/clinic/dashboard', 'ver o painel da clínica'); if (pn) e.exige('o painel da clínica tem números estragados', !/NaN|undefined/.test(JSON.stringify(pn)));
  e.receita = true; e.esperado = { Emergência: '0', Internados: '0', 'Receitas por dispensar': '1' };
}
