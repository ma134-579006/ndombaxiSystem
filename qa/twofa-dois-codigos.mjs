/**
 * QA — verificação em 2 passos com DOIS códigos (e-mail + WhatsApp), ambiente LOCAL.
 * A API tem de correr com TWOFA_DEV_LOG=1 (os códigos vão para o registo em vez de serem enviados)
 * e com o registo em QA_API_LOG. Usa um associado LPS Kwanza com e-mail e telefone.
 * Uso: node qa/twofa-dois-codigos.mjs   (qa.env carregado; correr a partir de apps/api)
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(`${process.cwd()}/`);
const { PrismaClient } = require('@prisma/client');
const argon2 = require('argon2');
const API = process.env.QA_API ?? 'http://127.0.0.1:3901';
const LOG = process.env.QA_API_LOG;
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'OK ' : 'FALHA'}  ${name}${extra ? ` — ${extra}` : ''}`); if (!ok) fails++; };
const post = (path, body) => fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Últimos códigos do registo da API para um destino. */
const codes = (target) => {
  const lines = readFileSync(LOG, 'utf8').split('\n').filter((l) => l.includes('[2FA-DEV]') && l.includes(target));
  const last = lines.at(-1) ?? '';
  return (/código (\d{6})/.exec(last) ?? [])[1] ?? null;
};

const p = new PrismaClient();
const tag = Date.now().toString().slice(-7);
const email = `dois.codigos${tag}@lps.qa.test`;
const phone = `24493${tag}`;
const pw = 'SenhaQA#2026';
const [a] = await p.$queryRawUnsafe(`INSERT INTO nexus_public."kwanza_associates" (id, name, phone, email, "passwordHash", code, status, "createdAt", "updatedAt")
  VALUES (gen_random_uuid(), 'Associado 2 códigos', $1, $2, $3, $4, 'ACTIVE', now(), now()) RETURNING id`, phone, email, await argon2.hash(pw), `D${tag.slice(-5)}`);
await p.twoFactorSetting.create({ data: { subject: `KWANZA:${a.id}`, enabled: true, method: 'EMAIL', email } });

// 1) Login sem código → pede os 2 códigos
const r1 = await post('/kwanza/auth/login', { login: email, password: pw });
check('login pede os 2 códigos (BOTH)', r1.s === 401 && r1.b?.error === 'TwoFaRequired' && r1.b?.channel === 'BOTH' && !!r1.b?.emailTo && !!r1.b?.waTo, `${r1.s} ${r1.b?.message ?? ''}`);
await sleep(800);
const ce = codes(email);
const cw = codes(phone);
check('um código por e-mail e outro por WhatsApp, diferentes', !!ce && !!cw && ce !== cw, `${ce ? 'e-mail ok' : 'sem e-mail'} · ${cw ? 'WhatsApp ok' : 'sem WhatsApp'}`);

// 2) Só um código → recusado
const r2 = await post('/kwanza/auth/login', { login: email, password: pw, twoFaCode: ce });
check('só o código do e-mail não chega', r2.s === 401 && r2.b?.error === 'TwoFaInvalid', `${r2.s} ${r2.b?.message ?? ''}`);
// 3) Código do WhatsApp errado → recusado e diz qual
const wrong = String((Number(cw) + 1) % 1000000).padStart(6, '0');
const r3 = await post('/kwanza/auth/login', { login: email, password: pw, twoFaCode: `${ce}${wrong}` });
check('código do WhatsApp errado é recusado', r3.s === 401 && /WhatsApp/.test(r3.b?.message ?? ''), `${r3.s} ${r3.b?.message ?? ''}`);
// 4) Trocados → recusado
const r4 = await post('/kwanza/auth/login', { login: email, password: pw, twoFaCode: `${cw}${ce}` });
check('códigos trocados são recusados', r4.s === 401, String(r4.s));
// 5) Os dois certos → entra
const r5 = await post('/kwanza/auth/login', { login: email, password: pw, twoFaCode: `${ce}${cw}` });
check('com os 2 códigos certos entra', r5.s < 300 && !!(r5.b?.token ?? r5.b?.accessToken), String(r5.s));
// 6) Reutilizar → recusado
const r6 = await post('/kwanza/auth/login', { login: email, password: pw, twoFaCode: `${ce}${cw}` });
check('os mesmos códigos não servem 2 vezes', r6.s === 401, String(r6.s));
// 7) Desligar a verificação também exige os 2 códigos
const tok = r5.b?.token;
const auth = (path, body) => fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: body ? JSON.stringify(body) : undefined })
  .then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
const d1 = await auth('/kwanza/me/two-factor/disable/request');
check('pedir para desligar envia os 2 códigos', d1.s < 300 && d1.b?.channel === 'BOTH', `${d1.s} ${d1.b?.channel}`);
await sleep(800);
const de = codes(email); const dw = codes(phone);
const d2 = await auth('/kwanza/me/two-factor/disable', { code: de });
check('desligar com um só código é recusado', d2.s === 401, String(d2.s));
const d3 = await auth('/kwanza/me/two-factor/disable', { code: `${de}${dw}` });
check('desligar com os 2 códigos funciona', d3.s < 300 && d3.b?.enabled === false, `${d3.s}`);

await p.$disconnect();
console.log(fails ? `\n${fails} FALHA(S)` : '\nTudo OK');
process.exit(fails ? 1 : 0);
