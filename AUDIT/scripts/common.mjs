/**
 * AUDITORIA — utilitários comuns aos testes dinâmicos (só ambiente de TESTE local).
 * Reaproveita qa/lib.mjs (que recusa correr fora de localhost).
 * Variáveis: QA_API (http://127.0.0.1:3901), QA_DB, QA_STATE (gerado por qa/seed-empresa.mjs).
 */
import fs from 'node:fs';
import { call, ok, db, uuid, jwtPayload } from '../../qa/lib.mjs';

export { call, ok, db, uuid, jwtPayload };
export const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
export const PASS = S.pass;

const cache = new Map();
export async function login(email, password = PASS) {
  if (cache.has(email)) return cache.get(email);
  const r = await call('POST', '/auth/login', { body: { email, password } });
  const t = r.body?.tokens?.accessToken ?? r.body?.accessToken;
  if (!t) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  cache.set(email, t);
  return t;
}

/** Tokens por papel (empresa A). */
export async function roleTokens() {
  return {
    COMPANY_ADMIN: S.A.token,
    REGIONAL_MANAGER: await login('gestor@grupo-kwanza.qa.test'),
    STORE_MANAGER: await login('gerente-sup1@grupo-kwanza.qa.test'),
    SHIFT_SUPERVISOR: await login('supervisor-sup1@grupo-kwanza.qa.test'),
    CASHIER: await login('caixa1@grupo-kwanza.qa.test'),
    ATTENDANT: await login('limitado@grupo-kwanza.qa.test'),
  };
}

/** Garante turno aberto para o token dado. */
export async function ensureShift(token, openingFloat = 10000) {
  const cur = await call('GET', '/cashbox/session/current', { token });
  if (cur.status === 200 && cur.body && cur.body.id) return cur.body;
  return ok('POST', '/cashbox/session/open', { token, body: { openingFloat } });
}

export async function stockOf(schema, productId, storeId) {
  const c = await db(schema);
  try {
    const p = await c.query('SELECT stock_qty FROM products WHERE id=$1', [productId]);
    let w = null;
    if (storeId) {
      const r = await c.query('SELECT quantity FROM stock_items WHERE product_id=$1 AND warehouse_id=$2', [productId, storeId]);
      w = r.rows[0] ? Number(r.rows[0].quantity) : null;
    }
    return { global: Number(p.rows[0]?.stock_qty), store: w };
  } finally { await c.end(); }
}

export class Results {
  constructor(name) { this.name = name; this.rows = []; }
  check(id, desc, pass, evidence = '') {
    const e = typeof evidence === 'string' ? evidence : JSON.stringify(evidence);
    this.rows.push({ id, desc, pass: !!pass, evidence: e.slice(0, 600) });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${desc}${e ? ` — ${e.slice(0, 300)}` : ''}`);
  }
  save() {
    const out = process.env.AUDIT_OUT ?? 'AUDIT/evidence';
    fs.mkdirSync(out, { recursive: true });
    const p = this.rows.filter((r) => r.pass).length;
    fs.writeFileSync(`${out}/${this.name}.json`, JSON.stringify({ name: this.name, at: new Date().toISOString(), total: this.rows.length, passed: p, failed: this.rows.length - p, rows: this.rows }, null, 1));
    console.log(`\n${this.name}: ${p}/${this.rows.length} PASS`);
  }
}
