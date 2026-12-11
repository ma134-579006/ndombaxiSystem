/**
 * QA — PASS do funcionário (API local): ver/gerar pass, entrar com o pass (QR e código de
 * barras numérico), desbloqueio, permissões da equipa e Super Admin.
 * Uso: node qa/pass.mjs   (API local em 127.0.0.1:3901 com o seed de qa/seed-empresa.mjs)
 */
import { call } from './lib.mjs';

const PASS = 'QaTeste!2026x';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const toBarcode = (code) => { let n = 0n; for (const c of code.slice(3)) n = n * 32n + BigInt(ALPHA.indexOf(c)); return `77${n.toString().padStart(26, '0')}`; };
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'OK ' : 'FALHOU'} ${name}${extra ? ` — ${extra}` : ''}`); if (!cond) fails++; };
const tok = (r) => r.body?.accessToken ?? r.body?.tokens?.accessToken;

const admin = await call('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: PASS } });
check('login do admin da empresa', admin.status < 300, String(admin.status));
const A = tok(admin);

const me = await call('GET', '/passes/me', { token: A });
check('GET /passes/me', me.status === 200 && /^LPS[A-Z0-9]{17}$/.test(me.body.code), `${me.body.name} · ${me.body.role} · ${me.body.companyName}`);
const me2 = await call('GET', '/passes/me', { token: A });
check('o código é estável', me2.body.code === me.body.code);

const lp = await call('POST', '/auth/login/pass', { body: { code: me.body.code } });
check('entrar com o pass (QR)', lp.status === 200 && lp.body.kind === 'TENANT' && !!lp.body.accessToken, `${lp.status} ${lp.body.companyCode ?? lp.body.message ?? ''}`);
const lb = await call('POST', '/auth/login/pass', { body: { code: toBarcode(me.body.code) } });
check('entrar com o pass (código de barras numérico)', lb.status === 200 && !!lb.body.accessToken, String(lb.status));
const lw = await call('POST', '/auth/login/pass', { body: { code: 'LPSAAAAAAAAAAAAAAAAA' } });
check('pass falso é recusado', lw.status === 401, String(lw.status));

const vp = await call('POST', '/auth/verify-pass', { token: A, body: { code: me.body.code } });
check('desbloquear com o próprio pass', vp.status === 200 && vp.body.ok === true);

const staff = await call('GET', '/staff/users', { token: A });
const cashier = staff.body.find((u) => u.role === 'CASHIER');
const sp = await call('GET', `/passes/staff/${cashier.id}`, { token: A });
check('gestor vê o pass de um operador', sp.status === 200 && sp.body.name === cashier.name, `${sp.body.name} · ${sp.body.role} · ${sp.body.storeName}`);
const vpo = await call('POST', '/auth/verify-pass', { token: A, body: { code: sp.body.code } });
check('pass de outra pessoa NÃO desbloqueia a minha sessão', vpo.status === 200 && vpo.body.ok === false);

const lc = await call('POST', '/auth/login/pass', { body: { code: sp.body.code } });
check('operador entra com o pass', lc.status === 200, String(lc.status));
const C = tok(lc);
const cs = await call('GET', `/passes/staff/${(staff.body.find((u) => u.role === 'COMPANY_ADMIN') ?? { id: me.body.id }).id}`, { token: C });
check('operador NÃO vê o pass do admin', cs.status === 403 || cs.status === 400 || cs.status === 404, String(cs.status));

const rg = await call('POST', `/passes/staff/${cashier.id}/regenerate`, { token: A });
check('gerar novo pass do operador', rg.status === 200 && rg.body.code !== sp.body.code);
const old = await call('POST', '/auth/login/pass', { body: { code: sp.body.code } });
check('o pass antigo deixa de funcionar', old.status === 401, String(old.status));
const neu = await call('POST', '/auth/login/pass', { body: { code: rg.body.code } });
check('o pass novo funciona', neu.status === 200, String(neu.status));

const sa = await call('POST', '/auth/super-admin/login', { body: { email: process.env.SUPER_ADMIN_EMAIL, password: process.env.SUPER_ADMIN_PASSWORD } });
check('login do Super Admin', sa.status < 300, String(sa.status));
const sap = await call('GET', '/passes/me', { token: tok(sa) });
check('pass do Super Admin', sap.status === 200 && /^LPS/.test(sap.body.code), `${sap.body.name} · ${sap.body.role}`);
const sal = await call('POST', '/auth/login/pass', { body: { code: sap.body.code } });
check('Super Admin entra com o pass', sal.status === 200 && sal.body.kind === 'PLATFORM', String(sal.status));

console.log(fails ? `\n${fails} FALHA(S)` : '\nTUDO OK');
process.exit(fails ? 1 : 0);
