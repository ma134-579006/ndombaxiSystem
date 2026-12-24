/**
 * QA — MOTOR FISCAL EXTERNO (Cegid Vendus) contra o SIMULADOR LOCAL (qa/vendus-mock.mjs).
 * Testes 1–20 da missão + NC, SAF-T, landing e isolamento da chave. Só localhost.
 * Nada aqui é uma emissão real nem uma aceitação da AGT.
 *
 * A API tem de estar a correr com VENDUS_BASE_URL=http://127.0.0.1:3997/ws,
 * VENDUS_TIMEOUT_MS=8000 e FISCAL_ENGINE_SCHEDULER=off.
 *
 * Uso: node qa/vendus-motor.mjs
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { call, ok, db, uuid, signup, Report } from './lib.mjs';
import { startVendusMock } from './vendus-mock.mjs';

const require = createRequire(import.meta.url);
const R = new Report('vendus-motor');
const tok = (r) => r.tokens?.accessToken ?? r.accessToken;
const tag = String(Date.now()).slice(-6);
const apiKey = `qa-vendus-${randomBytes(18).toString('base64url')}`;
const mock = await startVendusMock({ apiKey });
const ctl = (body) => fetch('http://127.0.0.1:3997/__control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const mstate = async () => (await fetch('http://127.0.0.1:3997/__control')).json();
const pub = await db('nexus_public');
/** Documento criado no Vendus: com Nº AGT (AGT_ACEITE) ou ainda à espera dele. */
const EMITIDO = new Set(['AGT_ACEITE', 'COMUNICACAO_AGT_PENDENTE']);
const j = (x) => JSON.stringify(x).slice(0, 220);

try {
  // ── Preparação ──────────────────────────────────────────────────────────────
  const argon2 = require('../apps/api/node_modules/argon2');
  const saEmail = `qa-vd-sa-${tag}@qa.test`, saPass = randomBytes(9).toString('base64url');
  await pub.query(`INSERT INTO nexus_public.platform_users (id, email, "passwordHash", name, role, "isActive", "createdAt", "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'QA Vendus', 'SUPER_ADMIN', true, now(), now())`, [saEmail, await argon2.hash(saPass, { type: argon2.argon2id })]);
  const SA = tok(await ok('POST', '/auth/super-admin/login', { body: { email: saEmail, password: saPass } }));
  // Estado global limpo para este cenário (só na BD de QA).
  await pub.query(`DELETE FROM nexus_public.fiscal_engine_settings`);
  await pub.query(`DELETE FROM nexus_public.fiscal_engine_companies`);
  const plan = (await ok('GET', '/public/landing')).plans?.[0]?.tier ?? 'STARTER';
  const nif = `54${tag}07`;
  const email = `qa-vd-${tag}@qa.test`;
  await ok('POST', '/onboarding/register-simple', { body: signup({ email, password: 'QaTeste#2026x', planTier: plan, nif }) });
  let A = tok(await ok('POST', '/auth/login', { body: { email, password: 'QaTeste#2026x' } }));
  await ok('POST', '/onboarding/complete-setup', { token: A, body: { name: `QA Vendus ${tag} Lda`, nif, address: 'Rua 1', city: 'Luanda' } });
  A = tok(await ok('POST', '/auth/login', { body: { email, password: 'QaTeste#2026x' } }));
  const company = (await pub.query(`SELECT id, "schemaName" FROM nexus_public.companies WHERE "responsibleEmail" = $1`, [email])).rows[0];
  const cid = company.id;
  const code = `VD${tag}`;
  await ok('POST', '/pos/products', { token: A, body: { code, name: 'Sabão', ivaCode: 'NOR', unitPrice: 500, costPrice: 0, stockQty: 100 } });
  const cust = await ok('POST', '/pos/customers', { token: A, body: { name: 'Cliente Vendus Lda', taxId: '5417000999' } });
  await call('POST', '/cashbox/session/open', { token: A, body: { openingFloat: 0, registerCode: 'Loja QA - Caixa 1' } });
  const sell = (extra = {}) => call('POST', '/pos/invoices', { token: A, body: { docType: 'FT', paymentType: 'CASH', clientOpId: uuid(), customerId: cust.id, lines: [{ productCode: code, quantity: 2 }], ...extra } });
  const countInvoices = async () => Number((await pub.query(`SELECT COUNT(*)::int AS n FROM "${company.schemaName}".invoices`)).rows[0].n);

  // ── Teste 1 — Super Admin vê a nova opção ──────────────────────────────────
  let ov = await ok('GET', '/super-admin/fiscal-engine', { token: SA });
  let row = ov.companies.find((c) => c.id === cid);
  R.check('V-01', 'Super Admin → motor fiscal lista a empresa (sem ligação, motor LPS legado)', ov.settings.vendusEnabled === false && row?.indicator === 'NAO_CONFIGURADA' && row.effective.legacy === true, j(row));

  // ── Teste 2 — guardar configuração; switch exige validade confirmada ───────
  let r = await call('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusEnabled: true } });
  R.check('V-02a', 'ligar o switch sem validade do fornecedor confirmada → recusado', r.status === 409, `${r.status} ${j(r.body)}`);
  r = await call('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusApiVersion: '9.9' } });
  R.check('V-02b', 'versão da API não publicada → recusada', r.status === 400, `${r.status}`);
  r = await call('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusBaseUrl: 'https://evil.example/ws' } });
  R.check('V-02c', 'URL da API fora de vendus.co.ao → recusado', r.status === 400, `${r.status}`);
  const pdf = Buffer.from('%PDF-1.4\n% Lista de programas validados (evidencia de teste QA)\n%%EOF\n').toString('base64');
  const ev = await ok('POST', '/super-admin/fiscal-engine/evidence', { token: SA, body: { kind: 'PROVIDER_VALIDITY', filename: 'lista-agt.pdf', contentType: 'application/pdf', base64: pdf } });
  r = await call('POST', '/super-admin/fiscal-engine/evidence', { token: SA, body: { kind: 'PROVIDER_VALIDITY', filename: 'x.pdf', contentType: 'application/pdf', base64: Buffer.from('<html>').toString('base64') } });
  R.check('V-02d', 'evidência que não é PDF → recusada', r.status === 400, `${r.status}`);
  const future = new Date(Date.now() + 200 * 86400e3).toISOString().slice(0, 10);
  ov = await ok('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { providerProducer: 'PRIMAVERA- BUSINESS SOFTWARE SOLUTIONS, LDA', providerSoftware: 'Vendus', providerValidationNo: '142/AGT/2019', providerFeCertNo: 'FE/105/AGT/2025', providerVersion: '1', providerValidUntil: future, providerEvidenceId: ev.id, providerVerifiedBy: 'QA' } });
  R.check('V-02e', 'validade do fornecedor com evidência → CONFIRMADO', ov.validity.status === 'CONFIRMADO', j(ov.validity));
  ov = await ok('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusEnabled: true } });
  R.check('V-02f', 'switch "Usar motor fiscal externo — Cegid Vendus" liga', ov.settings.vendusEnabled === true, '');
  r = await call('POST', `/super-admin/fiscal-engine/company/${cid}/activate`, { token: SA });
  R.check('V-02g', 'activar a empresa só pelo switch (sem ligação) → recusado', r.status === 409, `${r.status} ${j(r.body)}`);

  // ── Teste 3 — API KEY de testes (cifrada, nunca devolvida) ─────────────────
  let det = await ok('PUT', `/super-admin/fiscal-engine/company/${cid}/api-key`, { token: SA, body: { apiKey: 'chave-errada-0000000000' } });
  const stored = (await pub.query(`SELECT "apiKeyEnc" FROM nexus_public.fiscal_engine_companies WHERE "companyId" = $1`, [cid])).rows[0].apiKeyEnc;
  R.check('V-03', 'API KEY guardada cifrada (v1:…), resposta só com máscara', /^v1:/.test(stored) && !stored.includes('chave-errada') && !JSON.stringify(det).includes('chave-errada') && det.link.apiKeyMask.endsWith('0000'), det.link.apiKeyMask);

  // ── Teste 4 — autenticação ─────────────────────────────────────────────────
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-04', 'chave errada → CHAVE_INVALIDA / credenciais inválidas', det.test.code === 'CHAVE_INVALIDA' && det.indicator === 'CREDENCIAIS_INVALIDAS', j(det.test));

  // ── Teste 5/6 — conta, NIF e país ──────────────────────────────────────────
  await ok('PUT', `/super-admin/fiscal-engine/company/${cid}/api-key`, { token: SA, body: { apiKey } });
  await ctl({ account: { fiscal_id: '5000000001', country: 'AO' } });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-05', 'conta Vendus de OUTRO contribuinte → NIF_DIFERENTE (não usável)', det.test.code === 'NIF_DIFERENTE' && !det.canActivate, j(det.test));
  await ctl({ account: { fiscal_id: nif, country: 'PT' } });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-06a', 'conta de outro país (PT) → PAIS_DIFERENTE', det.test.code === 'PAIS_DIFERENTE', j(det.test));
  await ctl({ account: { fiscal_id: nif, country: 'AO', company: `QA Vendus ${tag} Lda` } });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-06b', 'conta identificada: mesmo NIF e Angola', det.test.ok && det.link.accountFiscalId === nif && det.link.accountCountry === 'AO', j(det.link));
  // NIF do contribuinte definido no Super Admin (a ficha da empresa no LPS tem outro NIF).
  await ctl({ account: { fiscal_id: '5417000555' } });
  await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { taxpayerNif: '5417000555' } });
  let dn = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-06d', 'NIF do contribuinte no Super Admin → conta desse NIF aceite', dn.test.ok && dn.company.nif === '5417000555', j(dn.test));
  let bad = await call('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { taxpayerNif: '12AB' } });
  R.check('V-06e', 'NIF do contribuinte inválido → recusado', bad.status === 400, `${bad.status}`);
  await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { taxpayerNif: '' } });
  await ctl({ account: { fiscal_id: nif } });
  dn = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-06f', 'NIF vazio → volta a usar o NIF da empresa', dn.test.ok && dn.company.nif === nif, j(dn.test));
  R.check('V-06c', 'impostos: só os de Angola com a mesma taxa (o NOR 23% PT é ignorado)', det.link.taxMap.NOR === 'NOR' && det.catalog.taxes.length === 3, j(det.link.taxMap));

  // ── Teste 7/8 — lojas e caixas; caixa API com subscrição ───────────────────
  R.check('V-07', 'lista caixas e lojas da conta', det.catalog.registers.length === 1 && det.catalog.stores.length === 1, j(det.catalog.registers));
  await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { registerId: '9', paymentMap: { CASH: '3' } } });
  await ctl({ mode: 'subscription-off', times: 1 });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-08a', 'caixa sem subscrição activa → SUBSCRICAO_INACTIVA', det.test.code === 'SUBSCRICAO_INACTIVA' && det.indicator === 'SUBSCRICAO_INACTIVA', j(det.test));
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  // Caixa unificada: a escolhida é POS → o LPS usa a caixa API da conta para todas as caixas.
  await ctl({ addRegister: { id: 11, store_id: 1, title: 'Caixa Loja', type: 'pos', status: 'on', mode: 'normal', subscription_active: 'yes' } });
  await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { registerId: '11' } });
  let dp = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-08c', 'caixa POS escolhida → o LPS passa a usar a caixa API da conta (unificada)', dp.test.ok && dp.link.registerId === '9' && dp.link.registerType === 'api', j({ test: dp.test, reg: dp.link.registerId }));
  await ctl({ register: { type: 'pos' } });
  dp = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-08d', 'conta sem nenhuma caixa API → CAIXA_NAO_API com a indicação do que criar', dp.test.code === 'CAIXA_NAO_API' && dp.indicator === 'CAIXA_NAO_API', j(dp.test));
  await ctl({ register: { type: 'api' } });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  R.check('V-08b', 'caixa do tipo API com subscrição activa', det.test.ok && det.link.registerType === 'api' && det.link.registerSubscription === 'yes', j(det.link));

  // ── Teste 9/10/11 — sincronização sem duplicados ───────────────────────────
  let sy = await ok('POST', '/fiscal-engine/sync/clients', { token: A });
  let sy2 = await ok('POST', '/fiscal-engine/sync/clients', { token: A });
  let ms = await mstate();
  R.check('V-09', 'consulta e sincroniza clientes (1.ª cria, 2.ª actualiza, sem duplicar)', sy.created === 1 && sy2.updated === 1 && sy2.created === 0 && ms.clients === 1, `${j(sy)} ${j(sy2)}`);
  await pub.query(`DELETE FROM "${company.schemaName}".fiscal_engine_links WHERE entity = 'client'`);
  sy = await ok('POST', '/fiscal-engine/sync/clients', { token: A });
  ms = await mstate();
  R.check('V-10', 'cliente já existente no Vendus (vínculo perdido) → liga-se, não duplica', sy.linked === 1 && sy.created === 0 && ms.clients === 1, j(sy));
  sy = await ok('POST', '/fiscal-engine/sync/products', { token: A });
  sy2 = await ok('POST', '/fiscal-engine/sync/products', { token: A });
  ms = await mstate();
  R.check('V-11', 'sincroniza produtos (referência, preço com IVA, imposto AO) sem duplicar', sy.created >= 1 && sy2.created === 0 && ms.products === sy.created, `${j(sy)} ${j(sy2)}`);

  // ── Ligação partilhada entre empresas do MESMO contribuinte ─────────────────
  {
    const email2 = `qa-vd2-${tag}@qa.test`;
    await ok('POST', '/onboarding/register-simple', { body: signup({ email: email2, password: 'QaTeste#2026x', planTier: plan, nif: `54${tag}08` }) });
    const cid2 = (await pub.query(`SELECT id FROM nexus_public.companies WHERE "responsibleEmail" = $1`, [email2])).rows[0].id;
    let cp = await call('POST', `/super-admin/fiscal-engine/company/${cid2}/copy-from`, { token: SA, body: { sourceCompanyId: cid } });
    R.check('V-SH1', 'copiar a ligação para uma empresa de OUTRO NIF → recusado', cp.status === 409 && /mesmo contribuinte/.test(j(cp.body)), `${cp.status}`);
    await ok('PATCH', `/super-admin/fiscal-engine/company/${cid2}`, { token: SA, body: { taxpayerNif: nif } });
    cp = await call('POST', `/super-admin/fiscal-engine/company/${cid2}/copy-from`, { token: SA, body: { sourceCompanyId: cid } });
    const t2 = await ok('POST', `/super-admin/fiscal-engine/company/${cid2}/test`, { token: SA });
    R.check('V-SH2', 'mesmo NIF do contribuinte → ligação copiada (chave cifrada, nunca reescrita) e testada', cp.status < 300 && t2.test.ok && t2.link.apiKeyMask === det.link.apiKeyMask, j(t2.test));
  }

  // ── Teste 12/13/14 — documento em modo testes, consulta e PDF ──────────────
  let t = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/tests`, { token: SA });
  ms = await mstate();
  R.check('V-12', 'cria documento em modo Formação/Testes (mode=tests)', t.ok && ms.docs.some((d) => d.mode === 'tests'), j(t.document));
  R.check('V-13', 'documento de testes consultado: estado CRIADO_NO_VENDUS (nunca "aceite AGT")', t.document.state === 'CRIADO_NO_VENDUS', t.document.state);
  R.check('V-14', 'PDF do documento de testes obtido', t.document.pdf === true, '');

  // Activação: falta a confirmação da FE no Backoffice Vendus.
  r = await call('POST', `/super-admin/fiscal-engine/company/${cid}/activate`, { token: SA });
  R.check('V-14b', 'activar sem confirmar a FE do Vendus → recusado (a chave válida não chega)', r.status === 409 && /fe_vendus/.test(j(r.body)), `${r.status} ${j(r.body)}`);
  await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { feConfirmed: true } });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/activate`, { token: SA });
  R.check('V-14c', 'todas as verificações → motor fiscal activo', det.indicator === 'MOTOR_ACTIVO' && det.effective.engine === 'VENDUS', det.indicator);

  // ── Emissão via POS ────────────────────────────────────────────────────────
  r = await sell();
  const inv1 = r.body;
  const lpsRow = (await pub.query(`SELECT series, fiscal_engine, signature FROM "${company.schemaName}".invoices WHERE id = $1`, [inv1.id])).rows[0];
  R.check('V-E1', 'venda emitida pelo Vendus: número fiscal do Vendus devolvido ao caixa', r.status < 300 && /^FR AO/.test(inv1.fiscal?.number ?? ''), j(inv1.fiscal));
  R.check('V-E2', 'no LPS fica o registo comercial (série interna VND, sem assinatura fiscal do LPS)', lpsRow.series === 'VND' && lpsRow.fiscal_engine === 'VENDUS' && !lpsRow.signature, j(lpsRow));
  R.check('V-E3', 'estado: emitido com Nº AGT (o simulador devolve-o logo, como o Vendus)', EMITIDO.has(inv1.fiscal.state), inv1.fiscal.state);
  const docs = await ok('GET', '/fiscal-engine/documents', { token: A });
  const d1 = docs.find((d) => d.invoice_id === inv1.id);
  const pdfRes = await fetch(`http://127.0.0.1:3901/fiscal-engine/documents/${d1.id}/pdf`, { headers: { authorization: `Bearer ${A}` } });
  const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
  R.check('V-E4', 'PDF ORIGINAL do Vendus conservado e descarregável sem alterações', pdfRes.status === 200 && pdfBytes.toString('latin1').includes(`Documento ${inv1.fiscal.number}`), `${pdfRes.status} ${pdfBytes.length}B`);
  const det1 = await ok('GET', `/fiscal-engine/documents/${d1.id}`, { token: A });
  R.check('V-E5', 'trilho do documento (A_PREPARAR → A_ENVIAR → CRIADO → emitido)', /A_PREPARAR>A_ENVIAR>CRIADO_NO_VENDUS>(AGT_ACEITE|COMUNICACAO_AGT_PENDENTE)/.test(det1.events.map((e) => e.state).join('>')) && det1.tx_id === `lps-${inv1.id}-FT`, det1.events.map((e) => e.state).join('>'));

  // ── CANAIS: talão térmico, várias lojas/caixas, loja online e loja dos associados ──
  {
    // Talão térmico gerado pelo Vendus (ORIGINAL, 2.ª via e ESC/POS) — o LPS não o redesenha.
    const ph = await ok('GET', `/fiscal-engine/documents/${d1.id}/print?format=html&copy=ORIGINAL`, { token: A });
    let msx = await mstate();
    const q1 = msx.log.filter((l) => l.method === 'GET' && /\/documents\/\d+\/?$/.test(l.path) && l.query?.output).pop()?.query ?? {};
    R.check('V-C1', 'talão térmico (HTML) vem do Vendus: número, versão ORIGINAL e a caixa API da empresa', ph.format === 'html' && ph.data.includes(inv1.fiscal.number) && ph.data.includes('ORIGINAL') && q1.register_id === '9', j(q1));
    const pd = await ok('GET', `/fiscal-engine/documents/${d1.id}/print?format=html&copy=DUPLICATE`, { token: A });
    R.check('V-C2', 'reimpressão pede a 2.ª via (SECOND, valor aceite pelo Vendus real) ao Vendus', pd.data.includes('SECOND'), pd.data.slice(0, 120));
    const pe = await ok('GET', `/fiscal-engine/documents/${d1.id}/print?format=escpos&copy=ORIGINAL`, { token: A });
    const esc = Buffer.from(pe.data, 'base64');
    R.check('V-C3', 'talão ESC/POS (impressora USB) em base64 com o número do Vendus', pe.format === 'escpos' && esc[0] === 0x1b && esc[1] === 0x40 && esc.toString('latin1').includes(inv1.fiscal.number), `${esc.length}B`);
    const notIssued = await call('GET', `/fiscal-engine/documents/${uuid()}/print`, { token: A });
    R.check('V-C4', 'talão de documento inexistente → 404 (nada inventado)', notIssued.status === 404, `${notIssued.status}`);

    // OPERADOR: quem atendeu vai nas observações; a linha do Vendus (o dono da conta) pode esconder-se nos modelos de talão.
    const enviado = (await mstate()).log.filter((l) => l.method === 'POST' && /\/documents\/?$/.test(l.path)).pop()?.body ?? {};
    R.check('V-ATD1', 'o documento leva quem atendeu («Atendido por: …»)', /^Atendido por: \S/.test(String(enviado.notes ?? '')), j(enviado.notes));
    let op = await ok('GET', '/fiscal-engine/receipt-operator', { token: A });
    R.check('V-ATD2', 'vê-se que os modelos de talão escrevem o operador da conta', op.shown === true && op.models.length === 2, j(op));
    op = await ok('POST', '/fiscal-engine/receipt-operator', { token: A, body: { show: false } });
    R.check('V-ATD3', 'desliga-se em todos os modelos', op.shown === false && op.models.every((m) => m.shown === false), j(op));

    // Várias lojas e várias caixas do LPS → todas emitem pela MESMA caixa API do Vendus.
    await pub.query(`UPDATE nexus_public.plans SET "maxStores" = -1, "maxUsers" = -1 WHERE id = (SELECT "planId" FROM nexus_public.companies WHERE id = $1)`, [cid]);
    const lojas = [];
    for (const k of [2, 3]) lojas.push(await ok('POST', '/staff/stores', { token: A, body: { code: `L${k}${tag}`.slice(0, 10), name: `Loja ${k} QA` } }));
    const prodId = (await pub.query(`SELECT id::text FROM "${company.schemaName}".products WHERE code = $1`, [code])).rows[0].id;
    for (const lj of lojas) await ok('POST', '/erp/stock/entry', { token: A, body: { productId: prodId, warehouseId: lj.id, quantity: 20, unitCost: 100 } });
    const caixas = [];
    for (const [i, lj] of lojas.entries()) {
      const em = `qa-vd-cx${i}-${tag}@qa.test`;
      await ok('POST', '/staff/users', { token: A, body: { name: `Caixa ${i} QA`, email: em, role: 'CASHIER', storeId: lj.id, password: 'QaTeste#2026x', pin: `${5300 + i}${tag}`.slice(0, 6), mustResetPw: false } });
      const T = tok(await ok('POST', '/auth/login', { body: { email: em, password: 'QaTeste#2026x' } }));
      await call('POST', '/cashbox/session/open', { token: T, body: { openingFloat: 0, registerCode: 'Loja QA - Caixa 1' } });
      caixas.push({ T, store: lj.id });
    }
    const vendas = await Promise.all(caixas.flatMap((c) => [1, 2].map(() => call('POST', '/pos/invoices', { token: c.T, body: { docType: 'FT', paymentType: 'CASH', clientOpId: uuid(), lines: [{ productCode: code, quantity: 1 }] } }))));
    const nums = vendas.map((v) => v.body?.fiscal?.number);
    const lojasLps = (await pub.query(`SELECT DISTINCT store_id::text AS s FROM "${company.schemaName}".invoices WHERE id = ANY($1::uuid[])`, [vendas.map((v) => v.body?.id).filter(Boolean)])).rows.map((x) => x.s);
    msx = await mstate();
    const regs = new Set(vendas.map((v) => msx.docs.find((d) => d.external_reference === `LPS-${v.body?.id}`)?.register_id).map(String));
    R.check('V-C5', '2 lojas × 2 vendas em simultâneo: todas com número Vendus distinto, sem duplicados', vendas.every((v) => v.status < 300) && nums.every((n) => /^FR AO/.test(n ?? '')) && new Set(nums).size === nums.length, j(vendas.map((v) => v.status < 300 ? v.body.fiscal?.number : `${v.status} ${j(v.body)}`)));
    R.check('V-C6', 'cada venda fica na sua loja no LPS e todas saem pela caixa API do Vendus', lojasLps.length === 2 && regs.size === 1 && regs.has('9'), j({ lojasLps, regs: [...regs] }));

    // Pagamentos da loja online → formas de pagamento do Vendus.
    await ok('PATCH', `/super-admin/fiscal-engine/company/${cid}`, { token: SA, body: { paymentMap: { CASH: '3', CARD: '4', TRANSFER: '4', REFERENCE: '4', EXPRESS: '4' } } });
    const schema = company.schemaName;
    const coCode = (await pub.query(`SELECT code FROM nexus_public.companies WHERE id = $1`, [cid])).rows[0].code;
    await pub.query(`UPDATE "${schema}".products SET show_online = TRUE WHERE code = $1`, [code]);
    const geo = { geoLat: -8.8383, geoLng: 13.2344, geoAccuracy: 8, geoConsent: true };

    // LOJA ONLINE normal: encomenda → gestor confirma o pagamento → fatura pelo Vendus.
    const co1 = await ok('POST', `/store/${coCode}/checkout`, { body: { lines: [{ productCode: code, quantity: 3 }], customerName: 'Cliente Online QA', customerPhone: `92${tag}1`.slice(0, 9), deliveryMethod: 'PICKUP', paymentMethod: 'BANK_TRANSFER', ...geo } });
    const oid = co1.orderId ?? co1.id;
    const paid = await call('POST', `/ecommerce/orders/${oid}/pay`, { token: A });
    const wo = (await pub.query(`SELECT o.status, i.series, i.fiscal_engine, i.id::text AS iid FROM "${schema}".web_orders o JOIN "${schema}".invoices i ON i.id = o.invoice_id WHERE o.id = $1`, [oid])).rows[0];
    msx = await mstate();
    const vdOnline = msx.docs.find((d) => d.external_reference === `LPS-${wo?.iid}`);
    R.check('V-C7', 'loja online: pagamento confirmado → fatura emitida pelo Vendus (não série WEB do LPS)', paid.status < 300 && /^FR AO/.test(paid.body.invoiceNumber ?? '') && wo?.series === 'VND' && wo?.fiscal_engine === 'VENDUS' && !!vdOnline, j({ st: paid.status, n: paid.body.invoiceNumber, wo, b: paid.status >= 300 ? paid.body : undefined }));
    R.check('V-C8', 'transferência bancária da loja → forma de pagamento mapeada no Vendus (FR paga)', vdOnline?.type === 'FR' && String(vdOnline?.payments?.[0]?.id) === '4', j(vdOnline?.payments ?? null));
    const ci = await ok('GET', `/store/${coCode}/orders/${oid}/invoice`);
    R.check('V-C9', 'cliente vê a fatura como documento do Cegid Vendus (número fiscal do Vendus, PDF pronto)', ci.external?.engine === 'VENDUS' && ci.external.number === paid.body.invoiceNumber && ci.external.pdf === true, j(ci.external));
    const cpdf = await fetch(`http://127.0.0.1:3901/store/${coCode}/orders/${oid}/invoice.pdf`);
    const cbytes = Buffer.from(await cpdf.arrayBuffer());
    R.check('V-C10', 'cliente descarrega o PDF ORIGINAL do Vendus da sua encomenda', cpdf.status === 200 && (cpdf.headers.get('content-type') ?? '').includes('pdf') && cbytes.toString('latin1').includes(`Documento ${paid.body.invoiceNumber}`), `${cpdf.status} ${cbytes.length}B`);
    const nopdf = await call('GET', `/store/${coCode}/orders/${uuid()}/invoice.pdf`);
    R.check('V-C11', 'PDF de encomenda sem fatura → recusado', nopdf.status === 400 || nopdf.status === 404, `${nopdf.status}`);

    // Anulação da fatura de uma encomenda online já paga → NC emitida pelo Vendus.
    const ncWeb = await call('POST', `/pos/invoices/${wo.iid}/cancel`, { token: A, body: { reason: 'Cliente devolveu a encomenda online' } });
    msx = await mstate();
    const ciAfter = await ok('GET', `/store/${coCode}/orders/${oid}/invoice`);
    R.check('V-C13', 'anular a fatura da loja online → NC no Vendus e o cliente vê a fatura anulada', ncWeb.status < 300 && /^NC AO/.test(ncWeb.body.fiscal?.number ?? '') && ciAfter.annulled === true, j({ st: ncWeb.status, nc: ncWeb.body.fiscal, annulled: ciAfter.annulled, b: ncWeb.status >= 300 ? ncWeb.body : undefined }));

    // LOJA DOS ASSOCIADOS (LPS Kwanza): compra pelo marketplace → mesma faturação pelo Vendus.
    const pubK = await call('PATCH', `/ecommerce/kwanza/products/${code}`, { token: A, body: { published: true, percent: 10, mode: 'OPEN', allowMarkup: false, maxMarkupPct: null, materials: [] } });
    const kb = await call('POST', '/kwanza/checkout', { body: { companyCode: coCode, lines: [{ productCode: code, quantity: 2 }], name: 'Cliente Associados QA', phone: `93${tag}2`.slice(0, 9), deliveryMethod: 'PICKUP', paymentMethod: 'MULTICAIXA_EXPRESS', device: uuid(), ...geo } });
    const kid = kb.body?.orderId;
    const kpaid = kid ? await call('POST', `/ecommerce/orders/${kid}/pay`, { token: A }) : { status: 0, body: {} };
    const kwo = kid ? (await pub.query(`SELECT i.series, i.fiscal_engine, i.id::text AS iid FROM "${schema}".web_orders o JOIN "${schema}".invoices i ON i.id = o.invoice_id WHERE o.id = $1`, [kid])).rows[0] : null;
    msx = await mstate();
    const vdK = msx.docs.find((d) => d.external_reference === `LPS-${kwo?.iid}`);
    R.check('V-C12', 'loja dos associados: encomenda paga → fatura do Vendus (Multicaixa Express mapeado)', pubK.status < 300 && kb.status < 300 && kpaid.status < 300 && /^FR AO/.test(kpaid.body.invoiceNumber ?? '') && kwo?.fiscal_engine === 'VENDUS' && String(vdK?.payments?.[0]?.id) === '4', j({ pub: pubK.status, ck: kb.status, pay: kpaid.status, n: kpaid.body?.invoiceNumber, b: kb.status >= 300 ? kb.body : pubK.status >= 300 ? pubK.body : undefined }));
  }

  // ── Teste 15 — duplicação / tx_id ──────────────────────────────────────────
  const opId = uuid();
  const a1 = await sell({ clientOpId: opId });
  const a2 = await sell({ clientOpId: opId });
  ms = await mstate();
  const sameRef = ms.docs.filter((d) => d.external_reference === `LPS-${a1.body.id}`).length;
  r = await call('POST', `/fiscal-engine/documents/${d1.id}/retry`, { token: A });
  R.check('V-15a', 'reenvio da mesma venda (clientOpId) → um só documento no Vendus', a2.body.id === a1.body.id && sameRef === 1, `${sameRef}`);
  R.check('V-15b', 'documento já emitido não pode ser reenviado', r.status === 409, `${r.status}`);

  // ── Teste 16 — timeout e resposta perdida: reconcilia, nunca duplica ───────
  await ctl({ mode: 'lost', times: 1 });
  const lost = await sell();
  R.check('V-16a', 'Vendus cria mas a resposta perde-se → ESTADO_DESCONHECIDO (não "falhou")', lost.body.fiscal?.state === 'ESTADO_DESCONHECIDO', j(lost.body.fiscal));
  const lostDoc = (await ok('GET', '/fiscal-engine/documents', { token: A })).find((d) => d.invoice_id === lost.body.id);
  const rec = await ok('POST', `/fiscal-engine/documents/${lostDoc.id}/retry`, { token: A });
  ms = await mstate();
  R.check('V-16b', 'reconciliação por external_reference encontra o documento — sem segundo POST', EMITIDO.has(rec.state) && ms.docs.filter((d) => d.external_reference === `LPS-${lost.body.id}`).length === 1, `${rec.state}`);
  // Vendus LENTO (visto em produção: cria logo, responde 20 s depois): a caixa não fica à espera.
  const postsFor = async () => (await mstate()).log.filter((l) => l.method === 'POST' && l.path.endsWith('/documents/')).length;
  const until = async (id, ms0) => { const t = Date.now(); let f; do { await new Promise((res) => setTimeout(res, 500)); f = await ok('GET', `/fiscal-engine/invoice/${id}`, { token: A }); } while (!f?.number && Date.now() - t < ms0); return { f, s: (Date.now() - t) / 1000 }; };
  let p0 = await postsFor();
  await ctl({ mode: 'slow', times: 1, delayMs: 7000 });
  let t0 = Date.now();
  const slow = await sell();
  let took = (Date.now() - t0) / 1000;
  R.check('V-16c', 'Vendus lento: a caixa recebe resposta em < 6 s', slow.status < 300 && took < 6, `${took.toFixed(1)} s ${j(slow.body.fiscal)}`);
  let w = await until(slow.body.id, 10_000);
  ms = await mstate();
  R.check('V-16d', 'o documento é encontrado em segundos, sem esperar pela resposta nem reenviar', !!w.f?.number && took + w.s < 9 && ms.docs.filter((d) => d.external_reference === `LPS-${slow.body.id}`).length === 1 && (await postsFor()) === p0 + 1, `${(took + w.s).toFixed(1)} s ${w.f?.number}`);
  // Nota de crédito com o Vendus lento.
  const ncs0 = ms.docs.filter((d) => d.type === 'NC').length;
  await ctl({ mode: 'slow', times: 1, delayMs: 7000 });
  t0 = Date.now();
  const ncSlow = await call('POST', `/pos/invoices/${slow.body.id}/cancel`, { token: A, body: { reason: 'Anular com o Vendus lento' } });
  took = (Date.now() - t0) / 1000;
  R.check('V-16e', 'anular com o Vendus lento: resposta em < 6 s', ncSlow.status < 300 && took < 6, `${took.toFixed(1)} s ${j(ncSlow.body)}`);
  await new Promise((res) => setTimeout(res, 5000));
  ms = await mstate();
  R.check('V-16f', 'uma só nota de crédito no Vendus', ms.docs.filter((d) => d.type === 'NC').length === ncs0 + 1, `${ms.docs.filter((d) => d.type === 'NC').length - ncs0}`);
  // Pior caso: só cria DEPOIS de o LPS desistir de esperar. Nunca pode haver segundo envio.
  p0 = await postsFor();
  await ctl({ mode: 'late', times: 1, delayMs: 16_000 });
  const late = await sell();
  w = await until(late.body.id, 45_000);
  ms = await mstate();
  R.check('V-16g', 'Vendus cria só ao fim de 16 s (depois do timeout) → 1 só envio e 1 só documento', !!w.f?.number && ms.docs.filter((d) => d.external_reference === `LPS-${late.body.id}`).length === 1 && (await postsFor()) === p0 + 1, `${w.s.toFixed(1)} s ${w.f?.number} POSTs=${(await postsFor()) - p0}`);
  // Loja, caixa e vendedor: no sistema, nunca no documento enviado ao Vendus.
  const lista = await ok('GET', '/fiscal-engine/documents', { token: A });
  const rep = await ok('GET', '/reports/documents', { token: A });
  const rl = rep.find((d) => d.id === late.body.id), fl = lista.find((d) => d.invoice_id === late.body.id);
  R.check('V-LOJA1', 'lista de documentos traz loja, caixa e vendedor', !!rl && 'register_name' in rl && !!rl.cashier_name && 'store_name' in rl, j(rl && { l: rl.store_name, c: rl.register_name, v: rl.cashier_name }));
  R.check('V-LOJA2', 'AG Tributária traz loja, caixa e vendedor', !!fl && 'register_name' in fl && !!fl.cashier_name, j(fl && { l: fl.store_name, c: fl.register_name, v: fl.cashier_name }));

  // ── Teste 17 — rejeição simulada ───────────────────────────────────────────
  await ctl({ mode: 'reject', times: 1 });
  const rej = await sell();
  R.check('V-17', 'recusa do Vendus (422) → CORRECCAO_NECESSARIA com motivo; venda não apagada', rej.body.fiscal?.state === 'CORRECCAO_NECESSARIA' && /inválidos/.test(rej.body.fiscal?.error ?? ''), j(rej.body.fiscal));

  // ── Teste OFFLINE — venda feita SEM REDE na app (fila do aparelho) ─────────
  // A app guarda a venda e reenvia-a (offline:true, mesma chave) quando a rede
  // volta. Se nesse momento o Vendus/rede ainda falhar, a venda fica registada no
  // LPS e na fila do motor fiscal; quando o Vendus responde, é comunicada.
  await ctl({ mode: 'http500', times: 999 });
  const before = await countInvoices();
  const offOp = uuid();
  const off1 = await sell({ clientOpId: offOp, offline: true });
  R.check('V-OFF1', 'venda offline sobe com o Vendus em baixo → registada no LPS e na fila (não se perde)', off1.status < 300 && !!off1.body.id && off1.body.fiscal?.state !== 'COMUNICACAO_AGT_PENDENTE', `${off1.status} ${j(off1.body.fiscal)}`);
  const off2 = await sell({ clientOpId: offOp, offline: true });
  R.check('V-OFF2', 'a app reenvia a mesma venda (mesma chave) → a mesma fatura, sem duplicar', off2.body.id === off1.body.id && (await countInvoices()) === before + 1, `${off2.body.id === off1.body.id} ${(await countInvoices()) - before}`);
  await ctl({ mode: 'ok' });
  const offDoc = (await ok('GET', '/fiscal-engine/documents', { token: A })).find((d) => d.invoice_id === off1.body.id);
  const rec3 = await ok('POST', `/fiscal-engine/documents/${offDoc.id}/retry`, { token: A }); // = o que o ciclo automático faz
  ms = await mstate();
  R.check('V-OFF3', 'rede/Vendus de volta → a venda offline é comunicada (1 só documento no Vendus, com número)', EMITIDO.has(rec3.state) && !!rec3.number && ms.docs.filter((d) => d.external_reference === `LPS-${off1.body.id}`).length === 1, `${rec3.state} ${rec3.number}`);
  const fi = await ok('GET', `/fiscal-engine/invoice/${off1.body.id}`, { token: A });
  R.check('V-OFF4', 'Nº AGT disponível para o recibo e a 2.ª via da venda offline', !!fi?.agt_number, j(fi));

  // ── NC: anulação e devolução emitidas pelo Vendus ──────────────────────────
  const ncAll = await call('POST', `/pos/invoices/${inv1.id}/cancel`, { token: A, body: { reason: 'Cliente desistiu da compra' } });
  ms = await mstate();
  const ncDoc = ms.docs.filter((d) => d.type === 'NC').pop();
  R.check('V-NC1', 'anulação → NC no Vendus com referência ao documento original', ncAll.status < 300 && /^NC AO/.test(ncAll.body.fiscal?.number ?? '') && !!ncDoc, `${ncAll.status} ${j(ncAll.body.fiscal)}`);
  const ncPart = await call('POST', `/pos/invoices/${a1.body.id}/return`, { token: A, body: { reason: 'Devolução de 1 unidade', items: [{ productCode: code, quantity: 1 }], clientOpId: uuid() } });
  R.check('V-NC2', 'devolução parcial → NC no Vendus só da linha devolvida', ncPart.status < 300 && /^NC AO/.test(ncPart.body.fiscal?.number ?? ''), `${ncPart.status} ${j(ncPart.body.fiscal)}`);
  const pend = await call('POST', `/pos/invoices/${rej.body.id}/cancel`, { token: A, body: { reason: 'Anular documento recusado' } });
  R.check('V-NC3', 'anular venda cujo documento Vendus não existe → recusado (sem NC local)', pend.status === 409, `${pend.status} ${j(pend.body)}`);

  // Anular depois de devolver uma parte: ao Vendus só se pede o que falta creditar (antes pedia-se a venda toda outra vez).
  const ncResto = await call('POST', `/pos/invoices/${a1.body.id}/cancel`, { token: A, body: { reason: 'Anular o que resta' } });
  ms = await mstate();
  const doResto = ms.docs.find((d) => d.number === ncResto.body.fiscal?.number);
  R.check('V-NC4', 'anular uma venda já devolvida em parte → a NC do Vendus só credita o que falta', ncResto.status < 300 && doResto?.items?.length === 1 && Number(doResto.items[0].qty) === 1, `${ncResto.status} ${j(doResto?.items)}`);

  // ── O servidor cai depois de gravar a venda e antes de a pôr na fila ───────
  const S = `"${company.schemaName}"`;
  /** Como se o servidor tivesse caído nesse instante: a venda (ou a NC) existe, a fila não a conhece, e já passaram alguns minutos. */
  const cai = async (id, minutos) => {
    await pub.query(`DELETE FROM ${S}.fiscal_engine_events WHERE document_id IN (SELECT id FROM ${S}.fiscal_engine_documents WHERE invoice_id = $1)`, [id]); await pub.query(`DELETE FROM ${S}.fiscal_engine_documents WHERE invoice_id = $1`, [id]);
    await pub.query('SET session_replication_role = replica'); await pub.query(`UPDATE ${S}.invoices SET system_entry_date = now() - make_interval(mins => $2::int) WHERE id = $1`, [id, minutos]); await pub.query('SET session_replication_role = origin');
  };
  const noVendus = async (id) => (await mstate()).docs.filter((d) => d.external_reference === `LPS-${id}`);
  const verificar = async () => { await ok('POST', `/super-admin/fiscal-engine/company/${cid}/health`, { token: SA }); await new Promise((res) => setTimeout(res, 1500)); };
  await ctl({ mode: 'http500', times: 999 });
  const perdida = await sell({ paymentType: 'CARD' }), recente = await sell(); await cai(perdida.body.id, 5); await cai(recente.body.id, 0);
  await ctl({ mode: 'ok' }); await verificar();
  const achada = await noVendus(perdida.body.id);
  R.check('V-FILA1', 'venda gravada que nunca entrou na fila → entra sozinha e é comunicada uma só vez, com o pagamento certo', achada.length === 1 && String(achada[0].payments?.[0]?.id) === '4', j(achada));
  R.check('V-FILA2', 'uma venda acabada de fazer não se cruza com a caixa (espera 3 minutos)', (await noVendus(recente.body.id)).length === 0, '');
  await cai(recente.body.id, 5); await verificar(); await verificar();
  R.check('V-FILA3', 'verificar duas vezes não emite dois documentos', (await noVendus(recente.body.id)).length === 1, '');
  await ctl({ mode: 'http500', times: 999 });
  const ncCai = await call('POST', `/pos/invoices/${recente.body.id}/cancel`, { token: A, body: { reason: 'Engano no artigo' } }), ncId = ncCai.body.creditNoteId; if (ncId) await cai(ncId, 5);
  await ctl({ mode: 'ok' }); await verificar();
  const ncAchada = ncId ? await noVendus(ncId) : [];
  R.check('V-FILA4', 'nota de crédito gravada que nunca entrou na fila → também é comunicada', ncAchada.length === 1 && ncAchada[0].type === 'NC', `${ncCai.status} ${j(ncAchada)}`);

  // ── Envio em lote de vendas feitas sem rede: o mesmo motor da caixa ────────
  const lote = await call('POST', '/sync/push', { token: A, body: { ops: [{ opId: uuid(), localId: `venda-${tag}`, seq: 1, entity: 'sale', op: 'create', createdAt: new Date().toISOString(), payload: { paymentType: 'CASH', lines: [{ productCode: code, quantity: 1 }] } }] } });
  const doLote = (lote.body.results ?? lote.body)?.[0]?.serverId, linhaLote = doLote ? (await pub.query(`SELECT series, fiscal_engine FROM ${S}.invoices WHERE id = $1`, [doLote])).rows[0] : null;
  R.check('V-LOTE', 'venda sem rede enviada em lote também sai pelo Vendus', linhaLote?.fiscal_engine === 'VENDUS' && linhaLote.series === 'VND' && (await noVendus(doLote)).length === 1, `${lote.status} ${j(linhaLote)} ${j(lote.body)}`);

  // ── SAF-T (AO) do Vendus ───────────────────────────────────────────────────
  const now = new Date();
  const sf = await ok('POST', '/fiscal-engine/saft', { token: A, body: { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 } });
  const hist = await ok('GET', '/fiscal-engine/saft', { token: A });
  R.check('V-SAFT', 'SAF-T do Vendus descodificado, validado no XSD AO e arquivado (incompleto → inválido)', sf.header.namespace === 'urn:OECD:StandardAuditFile-Tax:AO_1.01_01' && sf.valid === false && sf.issues.length > 0 && hist.length === 1, `${sf.valid} ${sf.issues.length} problemas`);
  const lpsSaft = await call('GET', `/pos/saft/validate?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`, { token: A });
  R.check('V-SAFT2', 'SAF-T do LPS não inclui os documentos emitidos pelo Vendus', lpsSaft.status < 300 && Number(lpsSaft.body.documents ?? lpsSaft.body.period?.documents ?? 0) === 0, j({ documents: lpsSaft.body.documents }));

  // ── Landing ────────────────────────────────────────────────────────────────
  let land = await ok('GET', '/public/landing');
  R.check('V-LAND1', 'landing identifica o Cegid Vendus (produtor e nº do registo) quando activo', land.fiscalEngine?.name === 'Cegid Vendus' && land.fiscalEngine.producer.startsWith('PRIMAVERA') && land.agtCertificate === null, j(land.fiscalEngine));

  // ── Teste 18 — credenciais revogadas → suspensão ───────────────────────────
  await ctl({ apiKey: `revogada-${randomBytes(8).toString('hex')}` });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/health`, { token: SA });
  const before18 = await countInvoices();
  r = await sell();
  R.check('V-18', 'chave revogada → motor suspenso, venda recusada (503), sem fallback para o LPS', det.effective.engine === 'SUSPENSO' && r.status === 503 && (await countInvoices()) === before18, `${det.effective.reason} | ${r.status}`);
  await ctl({ apiKey });
  det = await ok('POST', `/super-admin/fiscal-engine/company/${cid}/test`, { token: SA });
  r = await sell();
  R.check('V-18b', 'chave reposta e ligação testada → volta a emitir pelo Vendus', det.effective.engine === 'VENDUS' && r.status < 300 && !!r.body.fiscal?.number, j(det.effective));

  // ── Teste 19 — validade expirada ───────────────────────────────────────────
  await pub.query(`UPDATE nexus_public.fiscal_engine_settings SET "providerValidUntil" = (now() - interval '3 days')::date, "providerFeCertNo" = ''`);
  const before19 = await countInvoices();
  r = await sell();
  R.check('V-19a', 'validação expirada e sem certificado FE → emissão bloqueada (503)', r.status === 503 && /expirada/.test(j(r.body)) && (await countInvoices()) === before19, `${r.status} ${j(r.body)}`);
  await ok('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusEnabled: false } });
  r = await call('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusEnabled: true } });
  R.check('V-19b', 'desligar e voltar a ligar o switch não contorna o bloqueio', r.status === 409, `${r.status}`);
  r = await call('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { providerValidUntil: future, providerVerifiedBy: 'QA' } });
  R.check('V-19c', 'nova validade sem nova evidência → recusada', r.status === 400 && /evidência/.test(j(r.body)), `${r.status} ${j(r.body)}`);
  const ev2 = await ok('POST', '/super-admin/fiscal-engine/evidence', { token: SA, body: { kind: 'PROVIDER_VALIDITY', filename: 'renovacao.pdf', contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4\n% Renovacao (QA)\n%%EOF\n').toString('base64') } });
  await ok('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { providerValidUntil: future, providerEvidenceId: ev2.id, providerVerifiedBy: 'QA' } });
  ov = await ok('PATCH', '/super-admin/fiscal-engine/settings', { token: SA, body: { vendusEnabled: true } });
  r = await sell();
  R.check('V-19d', 'renovação com evidência documental → estado operacional reposto', ov.validity.status === 'CONFIRMADO' && r.status < 300 && !!r.body.fiscal?.number, `${ov.validity.status} ${r.status}`);

  // ── Teste 20 — nenhum motor válido ─────────────────────────────────────────
  await ok('POST', `/super-admin/fiscal-engine/company/${cid}/suspend`, { token: SA, body: { reason: 'Teste QA: nenhum motor autorizado' } });
  const before20 = await countInvoices();
  r = await sell();
  R.check('V-20a', 'emissão suspensa → recusada, sem número fiscal fictício nem série local', r.status === 503 && (await countInvoices()) === before20, `${r.status} ${j(r.body)}`);
  r = await call('POST', `/super-admin/fiscal-engine/company/${cid}/use-lps`, { token: SA, body: { confirmation: 'MUDAR PARA MOTOR PRÓPRIO' } });
  R.check('V-20b', 'mudar para o motor próprio sem validação AGT do LPS → recusado', r.status === 409 && /validação AGT do LPS/.test(j(r.body)), `${r.status}`);
  land = await ok('GET', '/public/landing');
  R.check('V-LAND2', 'sem empresa activa no Vendus → landing deixa de o apresentar como motor em uso', land.fiscalEngine === null, j(land.fiscalEngine));

  // ── Permissões e segredos ──────────────────────────────────────────────────
  r = await call('GET', '/super-admin/fiscal-engine', { token: A });
  R.check('V-P1', 'empresa não acede às rotas do Super Admin', r.status === 403 || r.status === 401, `${r.status}`);
  const st = await ok('GET', '/fiscal-engine/status', { token: A });
  R.check('V-P2', 'empresa vê o estado da própria ligação sem a chave', !!st.indicator && !JSON.stringify(st).includes(apiKey), st.indicator);
  const audit = await pub.query(`SELECT COUNT(*)::int AS n FROM nexus_public.audit_logs WHERE (before::text LIKE $1 OR after::text LIKE $1)`, [`%${apiKey}%`]).catch(() => ({ rows: [{ n: 0 }] }));
  const log = fs.existsSync(process.env.QA_LOG ?? '/tmp/qa-api.log') ? fs.readFileSync(process.env.QA_LOG ?? '/tmp/qa-api.log', 'utf8') : '';
  ms = await mstate();
  R.check('V-P3', 'API KEY nunca no URL, nos registos de auditoria nem no log da API', !ms.urlKeyLeak && audit.rows[0].n === 0 && !log.includes(apiKey), `urlLeak=${ms.urlKeyLeak} audit=${audit.rows[0].n}`);
  const aud = await pub.query(`SELECT action FROM nexus_public.audit_logs WHERE action LIKE 'FISCAL_ENGINE_%'`).catch(() => ({ rows: [] }));
  R.check('V-P4', 'alterações auditadas (chave, teste, activação, suspensão, validade)', ['FISCAL_ENGINE_API_KEY_SET', 'FISCAL_ENGINE_ACTIVATED', 'FISCAL_ENGINE_SUSPENDED', 'FISCAL_ENGINE_SETTINGS_UPDATED'].every((a) => aud.rows.some((x) => x.action === a)), [...new Set(aud.rows.map((x) => x.action))].join(','));
} catch (e) {
  R.check('V-ERRO', 'cenário terminou sem exceção', false, e instanceof Error ? e.stack?.slice(0, 400) : String(e));
} finally {
  await pub.end();
  mock.srv.close();
}

fs.mkdirSync('qa/out', { recursive: true });
const sum = R.summary();
fs.writeFileSync('qa/out/vendus-motor.json', JSON.stringify(sum, null, 1));
console.log(`\n${sum.passed}/${sum.total} passaram; ${sum.failed} falharam`);
process.exit(sum.failed ? 1 : 0);
