/**
 * Fase E — matriz RBAC DINÂMICA. Lê todas as rotas dos *.controller.ts com o
 * @Roles exigido (método > classe) e @Public. Para cada rota chama:
 *   • sem token (tem de dar 401, salvo @Public);
 *   • cada papel ABAIXO do exigido (tem de dar 403 — nunca 2xx).
 * Só chama papéis que NÃO deviam passar: se o guard estiver certo, nada é escrito.
 * Parâmetros :id → UUID aleatório; corpo vazio.
 */
import fs from 'node:fs';
import path from 'node:path';
import { S, call, roleTokens, uuid, login, Results } from './common.mjs';

const LEVEL = { SUPER_ADMIN: 0, COMPANY_ADMIN: 1, REGIONAL_MANAGER: 2, STORE_MANAGER: 3, SHIFT_SUPERVISOR: 4, CASHIER: 5, ATTENDANT: 6 };
const ROOT = 'apps/api/src';

function routes() {
  const out = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return walk(p);
    if (!p.endsWith('.controller.ts')) return;
    const src = fs.readFileSync(p, 'utf8');
    const parts = src.split(/(?=@Controller\()/);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      // Decoradores de classe ANTES de @Controller (ex.: @Public() @Controller(...)) ficam no fim da parte anterior.
      const before = parts[i - 1].slice(-300).split(/\n\s*\n|\}\s*\n/).pop() ?? '';
      const prefix = (part.match(/@Controller\(\s*(?:\{[^}]*path:\s*)?['"`]([^'"`]*)['"`]/) ?? [])[1] ?? '';
      const head = before + part.slice(0, part.indexOf('class '));
      const classRole = (head.match(/@Roles\(\s*Role\.([A-Z_]+)/) ?? [])[1] ?? null;
      const classPublic = /@Public\(\)/.test(head);
      const body = part.slice(part.indexOf('class '));
      const re = /((?:[ \t]*@[A-Za-z]+\((?:[^()]|\([^()]*\))*\)[^\n]*\n)+)\s*(?:async\s+)?\w+\s*\(/g;
      let m;
      while ((m = re.exec(body))) {
        const deco = m[1];
        const v = deco.match(/@(Get|Post|Patch|Put|Delete)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/);
        if (!v) continue;
        const role = (deco.match(/@Roles\(\s*Role\.([A-Z_]+)/) ?? [])[1] ?? classRole;
        out.push({
          method: v[1].toUpperCase(),
          url: `/${prefix}/${v[2] ?? ''}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1'),
          role, public: classPublic || /@Public\(\)/.test(deco), file: p.replace(ROOT + '/', ''),
        });
      }
    }
  });
  walk(ROOT);
  return out;
}

const R = new Results('e-rbac-matriz');
const all = routes();
const T = await roleTokens();
let superTok = null;
{
  const x = await call('POST', '/auth/super-admin/login', { body: { email: 'superadmin@plataforma.qa.test', password: 'QaSuper!2026x' } });
  superTok = x.body?.tokens?.accessToken ?? x.body?.accessToken ?? null;
  if (!superTok) console.log('super admin login falhou', x.status, JSON.stringify(x.body).slice(0, 200));
}

const findings = [];
let calls = 0;
const fill = (u) => u.replace(/:[A-Za-z_]+/g, () => uuid());
const SKIP = /^\/(health|auth\/logout)$/;
for (const r of all) {
  if (SKIP.test(r.url)) continue;
  const url = fill(r.url);
  const body = r.method === 'GET' || r.method === 'DELETE' ? undefined : {};
  if (!r.public) {
    const x = await call(r.method, url, { body }); calls++;
    if (x.status !== 401) findings.push({ kind: 'SEM_TOKEN', ...r, status: x.status, body: JSON.stringify(x.body).slice(0, 140) });
  }
  if (r.public) continue;
  if (!r.role) {
    const x = await call(r.method, url, { token: T.ATTENDANT, body }); calls++;
    findings.push({ kind: 'SEM_ROLES', ...r, as: 'ATTENDANT', status: x.status, body: JSON.stringify(x.body).slice(0, 140) });
    continue;
  }
  const req = LEVEL[r.role];
  for (const [role, tok] of Object.entries(T)) {
    if (LEVEL[role] <= req) continue;
    const x = await call(r.method, url, { token: tok, body }); calls++;
    if (x.status < 300 || x.status >= 500 || (x.status !== 403 && x.status !== 400 && x.status !== 404 && x.status !== 422 && x.status !== 409))
      findings.push({ kind: x.status < 300 ? 'ESCALADA' : x.status >= 500 ? 'ERRO_5XX' : 'OUTRO', ...r, as: role, status: x.status, body: JSON.stringify(x.body).slice(0, 140) });
    else if (x.status !== 403) findings.push({ kind: 'NAO_403 (validação antes da autorização?)', ...r, as: role, status: x.status, body: JSON.stringify(x.body).slice(0, 140) });
  }
  // Tenant admin NUNCA acede a rotas de plataforma.
  if (r.role === 'SUPER_ADMIN') {
    const x = await call(r.method, url, { token: T.COMPANY_ADMIN, body }); calls++;
    if (x.status < 300) findings.push({ kind: 'ESCALADA_PLATAFORMA', ...r, as: 'COMPANY_ADMIN', status: x.status });
  }
}
// Token de SUPER_ADMIN em rotas de tenant sem empresa: não pode rebentar (5xx).
if (superTok) {
  for (const r of all.filter((x) => x.method === 'GET' && x.role && x.role !== 'SUPER_ADMIN').slice(0, 400)) {
    const x = await call('GET', fill(r.url), { token: superTok }); calls++;
    if (x.status >= 500) findings.push({ kind: 'SUPER_ADMIN_5XX', ...r, status: x.status, body: JSON.stringify(x.body).slice(0, 140) });
  }
}

fs.mkdirSync(process.env.AUDIT_OUT ?? 'AUDIT/evidence', { recursive: true });
fs.writeFileSync(`${process.env.AUDIT_OUT ?? 'AUDIT/evidence'}/e-rbac-matriz-findings.json`, JSON.stringify({ routes: all.length, calls, findings }, null, 1));
const by = (k) => findings.filter((f) => f.kind === k);
R.check('E-RBAC-01', `nenhuma rota não pública responde sem token (${all.filter((r) => !r.public).length} rotas)`, by('SEM_TOKEN').length === 0, by('SEM_TOKEN').map((f) => `${f.method} ${f.url}=${f.status}`).join('; '));
R.check('E-RBAC-02', 'nenhum papel inferior obtém 2xx', by('ESCALADA').length === 0, by('ESCALADA').map((f) => `${f.as} ${f.method} ${f.url}=${f.status}`).join('; '));
R.check('E-RBAC-03', 'COMPANY_ADMIN nunca acede a rotas SUPER_ADMIN', by('ESCALADA_PLATAFORMA').length === 0, by('ESCALADA_PLATAFORMA').map((f) => `${f.method} ${f.url}`).join('; '));
R.check('E-RBAC-04', 'sem 5xx em chamadas de papéis não autorizados', by('ERRO_5XX').length === 0, by('ERRO_5XX').map((f) => `${f.as} ${f.method} ${f.url}=${f.status}`).join('; '));
R.check('E-RBAC-05', 'SUPER_ADMIN em rotas de empresa não rebenta (5xx)', by('SUPER_ADMIN_5XX').length === 0, by('SUPER_ADMIN_5XX').map((f) => `${f.method} ${f.url}`).join('; '));
console.log(`${all.length} rotas, ${calls} chamadas, ${findings.length} achados`);
const counts = {};
for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
console.log(counts);
R.save();
