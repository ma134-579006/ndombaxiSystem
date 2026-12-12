/**
 * QA — ponte chat do site ↔ WhatsApp (ambiente LOCAL, sem Meta): webhook de verificação,
 * mensagens recebidas (número novo abre conversa; o mesmo número continua a conversa),
 * pedido de humano no chat do site, WhatsApp do visitante e resposta do Super Admin.
 * Uso: node qa/whatsapp-bridge.mjs   (API local em http://127.0.0.1:3901; qa.env carregado)
 */
const API = process.env.QA_API ?? 'http://127.0.0.1:3901';
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'OK ' : 'FALHA'}  ${name}${extra ? ` — ${extra}` : ''}`); if (!ok) fails++; };
async function call(method, path, { body, token, raw } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  let j = null; try { j = JSON.parse(txt); } catch { /* texto */ }
  return { status: r.status, body: raw ? txt : j };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sa = await call('POST', '/auth/super-admin/login', { body: { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD } });
const tok = sa.body?.accessToken ?? sa.body?.tokens?.accessToken;
check('login do Super Admin', !!tok, String(sa.status));

// 1) Verificação do webhook (Meta)
const bad = await call('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=123');
check('webhook recusa token errado', bad.status === 403, String(bad.status));
const setup = await call('GET', '/webhooks/whatsapp/setup', { token: tok });
check('Super Admin vê URL e token do webhook', setup.status === 200 && /\/webhooks\/whatsapp$/.test(setup.body?.url ?? '') && (setup.body?.verifyToken ?? '').length >= 16, setup.body?.url);
const anon = await call('GET', '/webhooks/whatsapp/setup');
check('token do webhook não é público', anon.status === 401 || anon.status === 403, String(anon.status));
const ok = await call('GET', `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(setup.body?.verifyToken ?? '')}&hub.challenge=987654`, { raw: true });
check('webhook devolve o challenge com o token certo', ok.status === 200 && ok.body === '987654', `${ok.status} ${ok.body}`);

// 2) Mensagem recebida de um número novo → conversa nova no painel
const num = `2449${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const wa = (id, text, ctx) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: num, profile: { name: 'Cliente QA WhatsApp' } }], messages: [{ from: num, id, type: 'text', text: { body: text }, ...(ctx ? { context: { id: ctx } } : {}) }] } }] }] });
const p1 = await call('POST', '/webhooks/whatsapp', { body: wa(`wamid.QA1.${num}`, 'Olá, quero saber os preços do plano Business') });
check('webhook aceita mensagem (200)', p1.status === 200, String(p1.status));
await sleep(1500);
let chats = await call('GET', '/super-admin/support/chats', { token: tok });
const c1 = (chats.body ?? []).find((c) => c.visitor_name === 'Cliente QA WhatsApp');
check('número novo abre conversa no painel (modo humano)', !!c1 && c1.status === 'HUMAN', c1 ? `${c1.status} · ${c1.last_body}` : 'sem conversa');

// 3) Repetição do mesmo webhook (a Meta repete) → não duplica; nova mensagem → mesma conversa
await call('POST', '/webhooks/whatsapp', { body: wa(`wamid.QA1.${num}`, 'Olá, quero saber os preços do plano Business') });
await call('POST', '/webhooks/whatsapp', { body: wa(`wamid.QA2.${num}`, 'E aceitam Multicaixa Express?') });
await sleep(1500);
const m1 = c1 ? await call('GET', `/super-admin/support/chats/${c1.id}/messages`, { token: tok }) : { body: [] };
const vis = (m1.body ?? []).filter((m) => m.sender === 'VISITOR');
check('mensagens do mesmo número ficam na mesma conversa, sem duplicados', vis.length === 2, vis.map((m) => m.body).join(' | '));

// 4) Resposta do Super Admin no painel → entra na conversa
if (c1) {
  const rep = await call('POST', `/super-admin/support/chats/${c1.id}/messages`, { token: tok, body: { body: 'Olá! O Business custa 45 000 Kz/mês e aceitamos Multicaixa Express.' } });
  check('Super Admin responde no painel', rep.status < 300, String(rep.status));
}

// 5) Chat do site: pedir humano → modo humano; visitante deixa o WhatsApp
const st = await call('POST', '/public/support/chats', { body: { name: 'Visitante QA' } });
const chatId = st.body?.chatId;
const esc = await call('POST', `/public/support/chats/${chatId}/messages`, { body: { body: 'Quero falar com um humano, por favor' } });
check('pedido de humano escala a conversa', esc.body?.escalated === true, JSON.stringify(esc.body).slice(0, 120));
const badWa = await call('POST', `/public/support/chats/${chatId}/whatsapp`, { body: { phone: '123456789' } });
check('WhatsApp inválido é recusado', badWa.status === 400, String(badWa.status));
const goodWa = await call('POST', `/public/support/chats/${chatId}/whatsapp`, { body: { phone: '923 111 222' } });
check('visitante deixa o WhatsApp', goodWa.status < 300 && goodWa.body?.phone === '244923111222', JSON.stringify(goodWa.body));
const num2 = await call('GET', '/public/support/whatsapp');
check('número da equipa (botão) responde sem erro', num2.status === 200 && 'number' in (num2.body ?? {}), JSON.stringify(num2.body));

// 6) O visitante responde no WhatsApp (sem citar) → entra na conversa do site
await call('POST', '/webhooks/whatsapp', { body: { entry: [{ changes: [{ value: { messages: [{ from: '244923111222', id: `wamid.QA3.${Date.now()}`, type: 'text', text: { body: 'Respondo pelo WhatsApp' } }] } }] }] } });
await sleep(1500);
const site = await call('GET', `/public/support/chats/${chatId}/messages`);
check('resposta no WhatsApp aparece no chat do site', (site.body ?? []).some((m) => m.body === 'Respondo pelo WhatsApp'), String((site.body ?? []).length));

console.log(fails ? `\n${fails} FALHA(S)` : '\nTudo OK');
process.exit(fails ? 1 : 0);
