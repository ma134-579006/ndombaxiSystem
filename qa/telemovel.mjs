/**
 * QA — telemóvel obrigatório (ambiente LOCAL): registo exige telemóvel, perfil valida 9 dígitos,
 * login com o telemóvel (painel e caixa) e avisos sempre pelos dois canais.
 * Uso: node qa/telemovel.mjs   (API local em http://127.0.0.1:3901)
 */
import { TERMS_VERSION } from './lib.mjs';
const API = process.env.QA_API ?? 'http://127.0.0.1:3901';
const PASS = process.env.QA_PASS ?? 'QaTeste!2026x';
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'OK ' : 'FALHA'}  ${name}${extra ? ` — ${extra}` : ''}`); if (!ok) fails++; };
async function call(method, path, { body, token } = {}) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* sem corpo */ }
  return { status: r.status, body: j };
}

const rnd = Math.floor(Math.random() * 1e8).toString().padStart(8, '0');
const email = `qa-tel-${rnd}@exemplo.qa.test`;
const phone = `9${rnd}`;

// 1) registo sem telemóvel → recusado
const r0 = await call('POST', '/onboarding/register-simple', { body: { email, password: 'Senha!Forte2026', planTier: 'STARTER', acceptTerms: true, termsVersion: TERMS_VERSION } });
check('registo sem telemóvel é recusado', r0.status === 400, String(r0.body?.message ?? r0.status));
// 2) telemóvel inválido → recusado
const r1 = await call('POST', '/onboarding/register-simple', { body: { email, phone: '12345', password: 'Senha!Forte2026', planTier: 'STARTER', acceptTerms: true, termsVersion: TERMS_VERSION } });
check('telemóvel com menos de 9 dígitos é recusado', r1.status === 400, String(r1.body?.message ?? r1.status));
// 3) registo com telemóvel (formato com espaços e +244)
const r2 = await call('POST', '/onboarding/register-simple', { body: { email, phone: `+244 ${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`, password: 'Senha!Forte2026', planTier: 'STARTER', acceptTerms: true, termsVersion: TERMS_VERSION } });
check('registo com telemóvel', r2.status === 201 || r2.status === 200, String(r2.body?.message ?? r2.status));
const tok = r2.body?.tokens?.accessToken;
if (tok) {
  const n = await call('GET', '/auth/me/notify', { token: tok });
  check('telemóvel guardado (9 dígitos) e avisos ligados nos dois canais', n.body?.phone === phone && n.body?.notifyEmail === true && n.body?.notifyWhatsapp === true, JSON.stringify(n.body));
  // 4) login com o telemóvel
  const l = await call('POST', '/auth/login', { body: { email: phone, password: 'Senha!Forte2026' } });
  check('login no painel com o telemóvel', l.status === 200 || l.status === 201, String(l.body?.message ?? l.status));
  const l2 = await call('POST', '/auth/login', { body: { email: `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`, password: 'Senha!Forte2026' } });
  check('login com o telemóvel escrito com espaços', l2.status === 200 || l2.status === 201, String(l2.body?.message ?? l2.status));
  const l3 = await call('POST', '/auth/login', { body: { email: phone, password: 'errada!123' } });
  check('telemóvel com senha errada é recusado', l3.status === 401, String(l3.body?.message ?? l3.status));
  // 5) perfil: telemóvel inválido / vazio recusado
  const s1 = await call('PATCH', '/auth/me/notify', { token: tok, body: { phone: '', password: 'Senha!Forte2026' } });
  check('perfil não deixa apagar o telemóvel', s1.status === 400, String(s1.body?.message ?? s1.status));
  const s2 = await call('PATCH', '/auth/me/notify', { token: tok, body: { phone: '812345678', password: 'Senha!Forte2026' } });
  check('perfil recusa número que não começa por 9', s2.status === 400, String(s2.body?.message ?? s2.status));
  const alt = '9' + String(Date.now()).slice(-8);
  const s3 = await call('PATCH', '/auth/me/notify', { token: tok, body: { phone: alt } });
  check('mudar o telemóvel sem senha é recusado', s3.status === 403, String(s3.body?.message ?? s3.status));
}
// 6) utilizador antigo (sem telemóvel) da empresa de teste: login com e-mail continua a funcionar
const a = await call('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: PASS } });
check('login com e-mail continua a funcionar', a.status === 200 || a.status === 201, String(a.body?.message ?? a.status));
const at = a.body?.accessToken;
if (at) {
  const n = await call('GET', '/auth/me/notify', { token: at });
  check('conta antiga: o telemóvel aparece em falta (para o aviso)', n.body?.supported === true, `phone=${n.body?.phone}`);
}
// 7) e-mail inválido / identificador estranho
const w = await call('POST', '/auth/login', { body: { email: 'abc', password: 'x' } });
check('identificador que não é e-mail nem telemóvel é recusado', w.status === 401, String(w.body?.message ?? w.status));

console.log(fails ? `\n${fails} FALHA(S)` : '\nTudo OK');
process.exit(fails ? 1 : 0);
