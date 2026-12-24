/**
 * QA — DIRETÓRIO DE UTILIZADORES: entrar só com e-mail (ou telemóvel) e senha, seja qual for a
 * empresa, e o diretório acompanhar SEMPRE a tabela de cada uma (criar, mudar, desativar, SQL
 * direto, base reposta sem gatilhos). Uso: node qa/diretorio.mjs  (depois de seed-empresa)
 */
import fs from 'node:fs';
import { call, db, jwtPayload, ok, Report, signup } from './lib.mjs';

const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const R = new Report('diretorio'); const c = await db(); const tag = String(Date.now()).slice(-7);
const PASS = 'QaTeste#2026x'; const T = S.A.token; const schema = jwtPayload(T).tenantSchema;
const entra = (email, password = PASS) => call('POST', '/auth/login', { body: { email, password } });
const igual = async () => {
  const es = (await c.query(`SELECT "schemaName" AS s FROM nexus_public.companies`)).rows.map((r) => r.s); let dif = 0;
  for (const s of es) dif += (await c.query(`SELECT COUNT(*)::int AS n FROM (SELECT id, email, is_active FROM "${s}".users) u FULL JOIN (SELECT user_id, email, is_active FROM public.user_directory WHERE schema_name = '${s}') d ON d.user_id = u.id WHERE d.email IS DISTINCT FROM u.email OR d.is_active IS DISTINCT FROM u.is_active`)).rows[0].n;
  return dif;
};
R.check('D-1', 'todas as empresas estão no diretório', (await c.query(`SELECT COUNT(*)::int AS n FROM nexus_public.companies c WHERE NOT EXISTS (SELECT 1 FROM public.user_directory_ready r WHERE r.schema_name = c."schemaName")`)).rows[0].n === 0);
R.check('D-2', 'diretório igual às tabelas das empresas', (await igual()) === 0);

const email = `dir-${tag}@grupo-kwanza.qa.test`; const phone = `93${tag}`;
const u = await ok('POST', '/staff/users', { token: T, body: { name: 'QA Diretório', email, role: 'CASHIER', storeId: S.stores?.SUP1, password: PASS, phone, mustResetPw: false } });
const id = u.user?.id ?? u.id;
R.check('D-3', 'funcionário novo entra só com o e-mail', (await entra(email)).status < 300);
await c.query(`UPDATE "${schema}".users SET phone = $1 WHERE id = $2`, [phone, id]);
R.check('D-4', 'e com o telemóvel', (await entra(phone)).status < 300);
await c.query(`UPDATE "${schema}".users SET email = $1 WHERE id = $2`, [`novo-${email}`, id]);
const [velho, novo] = [await entra(email), await entra(`novo-${email}`)];
R.check('D-5', 'e-mail alterado: o antigo deixa de servir e o novo serve', velho.status === 401 && novo.status < 300, `${velho.status}/${novo.status}`);
const rep = await call('POST', '/onboarding/register-simple', { body: signup({ email: `NOVO-${email}`, password: PASS, planTier: 'ENTERPRISE', businessType: 'RETAIL' }) });
R.check('D-6', 'o e-mail de um funcionário não regista outra empresa (nem em maiúsculas)', rep.status === 409 || rep.status === 400, rep.status);
await c.query(`UPDATE "${schema}".users SET is_active = FALSE WHERE id = $1`, [id]);
R.check('D-7', 'funcionário desativado não entra', (await entra(`novo-${email}`)).status >= 400);
await c.query(`UPDATE "${schema}".users SET is_active = TRUE WHERE id = $1`, [id]);

// Base reposta de um backup antigo: sem gatilho nem registo de pronta. O login não pode falhar.
await c.query(`DROP TRIGGER user_directory_sync ON "${schema}".users`); await c.query(`DELETE FROM public.user_directory_ready WHERE schema_name = $1`, [schema]); await c.query(`DELETE FROM public.user_directory WHERE schema_name = $1`, [schema]);
R.check('D-8', 'empresa ainda fora do diretório: entra na mesma', (await entra(`novo-${email}`)).status < 300);
await c.end();
process.exit(R.summary().failed ? 1 : 0);
