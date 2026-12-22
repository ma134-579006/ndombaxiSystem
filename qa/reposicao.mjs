/**
 * QA — BACKUP E REPOSIÇÃO: um backup só vale se repuser TUDO. Faz o backup com o mesmo gerador
 * da produção, repõe-no numa base vazia e compara as duas: linhas de cada tabela, índices,
 * chaves, gatilhos e regras. No fim tenta apagar e alterar uma fatura na base REPOSTA.
 *
 * Uso: node qa/reposicao.mjs   (depois de qa/seed-empresa.mjs e de alguma venda; só localhost)
 */
import { createRequire } from 'node:module';
import { DB, db, pg, Report } from './lib.mjs';

const { dumpDatabase, emptyStats } = createRequire(import.meta.url)('../apps/api/dist/platform-backup/pg-dump-lite.js');
const R = new Report('reposicao');
const origem = await db();
const NOVA = 'nexus_reposta';
await origem.query(`DROP DATABASE IF EXISTS ${NOVA}`); await origem.query(`CREATE DATABASE ${NOVA}`);
const url = new URL(DB); url.pathname = `/${NOVA}`;
const destino = new pg.Client({ connectionString: url.toString() }); await destino.connect();

const t = Date.now(); const stats = emptyStats(); let sql = '';
for await (const parte of dumpDatabase(origem, stats)) sql += parte;
R.check('B-1', 'backup gerado', stats.tables > 0 && !stats.skipped.length, `${stats.schemas} esquemas, ${stats.tables} tabelas, ${stats.rows} linhas, ${(sql.length / 1048576).toFixed(1)} MB em ${Date.now() - t} ms ${stats.skipped.join('; ')}`);
const erro = await destino.query(sql).then(() => null, (e) => e.message);
R.check('B-2', 'repõe-se numa base vazia sem erros', !erro, erro ?? '');

const TODOS = `n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'`;
const retrato = async (c) => {
  const q = (s) => c.query(s).then((r) => r.rows.map((x) => x.v).sort());
  return {
    tabelas: await q(`SELECT n.nspname || '.' || c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND ${TODOS}`),
    índices: await q(`SELECT pg_get_indexdef(i.indexrelid) AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${TODOS}`),
    restrições: await q(`SELECT n.nspname || '.' || c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid) AS v FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE k.contype IN ('p','u','c','f') AND ${TODOS}`),
    gatilhos: await q(`SELECT pg_get_triggerdef(t.oid) AS v FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND ${TODOS}`),
    regras: await q(`SELECT pg_get_ruledef(r.oid) AS v FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class JOIN pg_namespace n ON n.oid = c.relnamespace WHERE r.rulename <> '_RETURN' AND ${TODOS}`),
  };
};
const [a, b] = [await retrato(origem), await retrato(destino)];
let k = 3;
for (const nome of Object.keys(a)) {
  const tem = new Set(b[nome]); const falta = a[nome].filter((x) => !tem.has(x));
  R.check(`B-${k++}`, `${nome}: iguais nas duas bases`, !falta.length && a[nome].length === b[nome].length, `${a[nome].length} → ${b[nome].length}${falta.length ? `; falta ${falta[0].slice(0, 160)}` : ''}`);
}
const dif = [];
for (const tb of a.tabelas) { const n = tb.replace(/^([^.]+)\.(.+)$/, '"$1"."$2"'); const [x, y] = await Promise.all([origem.query(`SELECT COUNT(*)::int AS n FROM ${n}`), destino.query(`SELECT COUNT(*)::int AS n FROM ${n}`).catch(() => ({ rows: [{ n: -1 }] }))]); if (x.rows[0].n !== y.rows[0].n) dif.push(`${tb} ${x.rows[0].n}→${y.rows[0].n}`); }
R.check(`B-${k++}`, 'linhas de todas as tabelas', !dif.length, dif.slice(0, 5).join('; ') || `${a.tabelas.length} tabelas`);

const esquemas = (await destino.query(`SELECT "schemaName" AS s FROM nexus_public.companies`)).rows.map((r) => r.s);
let alvo = null;
for (const s of esquemas) { const f = (await destino.query(`SELECT id, gross_total::text AS t FROM "${s}".invoices WHERE status = 'N' LIMIT 1`)).rows[0]; if (f) { alvo = { s, ...f }; break; } }
if (!alvo) R.check(`B-${k++}`, 'há uma fatura para atacar', false, 'emita uma venda antes');
else {
  await destino.query(`DELETE FROM "${alvo.s}".invoices WHERE id = $1`, [alvo.id]).catch(() => undefined);
  await destino.query(`UPDATE "${alvo.s}".invoices SET gross_total = 1 WHERE id = $1`, [alvo.id]).catch(() => undefined);
  const f = (await destino.query(`SELECT gross_total::text AS t FROM "${alvo.s}".invoices WHERE id = $1`, [alvo.id])).rows[0];
  R.check(`B-${k++}`, 'na base reposta, a fatura não se apaga nem se altera', f?.t === alvo.t, f ? `${alvo.t} → ${f.t}` : 'a fatura foi APAGADA');
}
await destino.end(); await origem.query(`DROP DATABASE IF EXISTS ${NOVA}`); await origem.end();
process.exit(R.summary().failed ? 1 : 0);
