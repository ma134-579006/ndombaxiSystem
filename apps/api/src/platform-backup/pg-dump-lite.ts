/** O mínimo do cliente `pg` que o gerador usa (a biblioteca não traz tipos). */
export interface Queryable {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * Backup COMPLETO da base de dados (todos os esquemas: plataforma e todas as empresas),
 * em SQL simples que se repõe com `psql` numa base vazia:
 *
 *   gunzip -c lps-backup.sql.gz | psql "postgresql://…/base_vazia"
 *
 * Faz o mesmo papel do `pg_dump` (que não existe nos servidores Render/Railway), só
 * com consultas ao catálogo do PostgreSQL:
 *   extensões → esquemas → tipos ENUM → sequências → funções → tabelas → DADOS →
 *   valores das sequências → chaves primárias/únicas/CHECK → índices → chaves
 *   estrangeiras → vistas → triggers → regras.
 * As chaves estrangeiras e os triggers só entram DEPOIS dos dados, por isso a ordem
 * das tabelas não importa e os triggers de imutabilidade fiscal não bloqueiam a reposição.
 *
 * Não inclui: dono/permissões (a base de destino fica com o utilizador que repõe),
 * vistas materializadas, tabelas particionadas e tipos compostos/domínios (o LPS não usa;
 * se aparecerem, ficam assinalados num comentário no fim do ficheiro).
 */

export interface DumpStats {
  schemas: number;
  tables: number;
  rows: number;
  perTable: Record<string, number>;
  skipped: string[];
}

const SYSTEM_SCHEMAS = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND n.nspname NOT LIKE 'pg\\_%'`;

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;
const ql = (s: string) => `'${s.replace(/'/g, "''")}'`;
const qn = (schema: string, name: string) => `${qi(schema)}.${qi(name)}`;

interface TableInfo { schema: string; name: string; oid: number }
interface ColumnInfo { name: string; type: string; notNull: boolean; def: string | null; identity: string; generated: string }

export async function* dumpDatabase(db: Queryable, stats: DumpStats, opts: { batchRows?: number; pagesPerBatch?: number } = {}): AsyncGenerator<string> {
  const batch = Math.max(50, opts.batchRows ?? 1000);
  const ver = (await db.query<{ v: string }>('SHOW server_version')).rows[0]?.v ?? '?';
  yield `-- LPS Vendas — backup completo da base de dados\n-- Gerado em ${new Date().toISOString()} (PostgreSQL ${ver})\n`
    + `-- Repor numa base VAZIA: gunzip -c ficheiro.sql.gz | psql "postgresql://utilizador:senha@host:porta/base"\n\n`
    + `SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSET check_function_bodies = false;\nSET client_min_messages = warning;\n\n`;

  // 1. Extensões (menos plpgsql, que vem sempre).
  const ext = await db.query<{ extname: string }>(`SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname`);
  for (const e of ext.rows) yield `CREATE EXTENSION IF NOT EXISTS ${qi(e.extname)};\n`;

  // 2. Esquemas (sem os do sistema nem os criados por extensões).
  const sch = await db.query<{ nspname: string }>(
    `SELECT n.nspname FROM pg_namespace n
      WHERE ${SYSTEM_SCHEMAS}
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = n.oid AND d.deptype = 'e')
      ORDER BY n.nspname`);
  const schemas = sch.rows.map((r) => r.nspname);
  stats.schemas = schemas.length;
  yield '\n';
  for (const s of schemas) if (s !== 'public') yield `CREATE SCHEMA IF NOT EXISTS ${qi(s)};\n`;

  // 3. Tipos ENUM.
  const enums = await db.query<{ nspname: string; typname: string; labels: string[] }>(
    `SELECT n.nspname, t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder)::text[] AS labels
       FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname = ANY($1) GROUP BY n.nspname, t.typname ORDER BY n.nspname, t.typname`, [schemas]);
  if (enums.rows.length) yield '\n';
  for (const t of enums.rows) yield `CREATE TYPE ${qn(t.nspname, t.typname)} AS ENUM (${t.labels.map(ql).join(', ')});\n`;

  // Tipos que este gerador não reproduz (compostos soltos, domínios, intervalos): assinalar.
  const odd = await db.query<{ nspname: string; typname: string; typtype: string }>(
    `SELECT n.nspname, t.typname, t.typtype FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = ANY($1) AND t.typtype IN ('d', 'r', 'm')
         OR (n.nspname = ANY($1) AND t.typtype = 'c' AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind IN ('r', 'v', 'p', 'm', 'f')))`, [schemas]);
  for (const t of odd.rows) stats.skipped.push(`tipo ${t.nspname}.${t.typname} (${t.typtype})`);

  // 4. Sequências independentes ou de colunas serial (as de IDENTITY nascem com a coluna).
  const seqs = await db.query<{ schemaname: string; sequencename: string; data_type: string; start_value: string; increment_by: string; min_value: string; max_value: string; cycle: boolean; last_value: string | null }>(
    `SELECT s.schemaname, s.sequencename, s.data_type::text, s.start_value::text, s.increment_by::text,
            s.min_value::text, s.max_value::text, s.cycle, s.last_value::text
       FROM pg_sequences s
       JOIN pg_namespace n ON n.nspname = s.schemaname
       JOIN pg_class c ON c.relname = s.sequencename AND c.relnamespace = n.oid
      WHERE s.schemaname = ANY($1)
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'i')
      ORDER BY 1, 2`, [schemas]);
  if (seqs.rows.length) yield '\n';
  for (const q of seqs.rows) {
    yield `CREATE SEQUENCE IF NOT EXISTS ${qn(q.schemaname, q.sequencename)} AS ${q.data_type} INCREMENT BY ${q.increment_by} MINVALUE ${q.min_value} MAXVALUE ${q.max_value} START WITH ${q.start_value}${q.cycle ? ' CYCLE' : ''};\n`;
  }

  // 5. Funções e procedimentos (os das extensões vêm com a extensão).
  const fns = await db.query<{ def: string }>(
    `SELECT pg_get_functiondef(p.oid) AS def
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = ANY($1) AND p.prokind IN ('f', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      ORDER BY n.nspname, p.proname`, [schemas]);
  if (fns.rows.length) yield '\n';
  for (const f of fns.rows) yield `${f.def.trim()};\n\n`;

  // 6. Tabelas (com o nº de páginas no disco: tabela com 0 páginas está vazia e nem se consulta).
  const tbls = await db.query<{ nspname: string; relname: string; oid: number; relkind: string; pages: string }>(
    `SELECT n.nspname, c.relname, c.oid, c.relkind,
            (pg_relation_size(c.oid) / current_setting('block_size')::int)::text AS pages
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1) AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
      ORDER BY n.nspname, c.relname`, [schemas]);
  const tables: (TableInfo & { pages: number })[] = [];
  for (const t of tbls.rows) {
    if (t.relkind === 'p') { stats.skipped.push(`tabela particionada ${t.nspname}.${t.relname}`); continue; }
    tables.push({ schema: t.nspname, name: t.relname, oid: Number(t.oid), pages: Number(t.pages) || 0 });
  }
  stats.tables = tables.length;

  // Colunas de TODAS as tabelas numa só consulta (com o servidor longe da base de dados,
  // uma consulta por tabela custava minutos).
  const colsOf = new Map<number, ColumnInfo[]>();
  const allCols = await db.query<{ attrelid: number; attname: string; type: string; attnotnull: boolean; def: string | null; attidentity: string; attgenerated: string }>(
    `SELECT a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity::text, a.attgenerated::text
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attrelid, a.attnum`, [tables.map((t) => t.oid)]);
  for (const c of allCols.rows) {
    const k = Number(c.attrelid);
    if (!colsOf.has(k)) colsOf.set(k, []);
    colsOf.get(k)!.push({ name: c.attname, type: c.type, notNull: c.attnotnull, def: c.def, identity: c.attidentity ?? '', generated: c.attgenerated ?? '' });
  }
  for (const t of tables) {
    const lines = (colsOf.get(t.oid) ?? []).map((c) => {
      let l = `  ${qi(c.name)} ${c.type}`;
      if (c.generated === 's' && c.def) l += ` GENERATED ALWAYS AS (${c.def}) STORED`;
      else if (c.identity === 'a') l += ' GENERATED ALWAYS AS IDENTITY';
      else if (c.identity === 'd') l += ' GENERATED BY DEFAULT AS IDENTITY';
      else if (c.def) l += ` DEFAULT ${c.def}`;
      if (c.notNull) l += ' NOT NULL';
      return l;
    });
    yield `\nCREATE TABLE ${qn(t.schema, t.name)} (\n${lines.join(',\n')}\n);\n`;
  }

  // 7. Dados — por intervalos de PÁGINAS físicas (ctid >= '(p,0)' AND ctid < '(p+N,0)'),
  // sem ORDER BY: cada consulta lê só essas páginas (TID Range Scan, PostgreSQL 14+).
  // Com «ORDER BY ctid LIMIT» cada bloco reordenava o resto da tabela (tempo ao quadrado).
  const verNum = Number((await db.query<{ v: string }>('SHOW server_version_num')).rows[0]?.v ?? 0);
  const pagesPerBatch = Math.max(8, opts.pagesPerBatch ?? 128);
  for (const t of tables) {
    const cols = (colsOf.get(t.oid) ?? []).filter((c) => c.generated !== 's');
    const key = `${t.schema}.${t.name}`;
    stats.perTable[key] = 0;
    if (!cols.length || t.pages === 0) continue;
    const colList = cols.map((c) => qi(c.name)).join(', ');
    const valsExpr = cols.map((c) => `quote_nullable(${qi(c.name)}::text)`).join(", ',', ");
    const overriding = cols.some((c) => c.identity === 'a') ? ' OVERRIDING SYSTEM VALUE' : '';
    const ranges: [number, number][] = [];
    if (verNum >= 140000) for (let p = 0; p < t.pages; p += pagesPerBatch) ranges.push([p, p + pagesPerBatch]);
    else ranges.push([-1, -1]); // servidor antigo: a tabela de uma vez
    let header = false;
    for (let i = 0; i < ranges.length; i++) {
      const [from, to] = ranges[i];
      // O último intervalo fica aberto: apanha páginas acrescentadas depois de medir o tamanho.
      const where = from < 0 ? '' : i === ranges.length - 1 ? `WHERE ctid >= '(${from},0)'::tid` : `WHERE ctid >= '(${from},0)'::tid AND ctid < '(${to},0)'::tid`;
      const r = await db.query<{ v: string }>(`SELECT concat(${valsExpr}) AS v FROM ${qn(t.schema, t.name)} ${where}`);
      if (!r.rows.length) continue;
      if (!header) { yield `\n-- Dados: ${key}\n`; header = true; }
      for (let j = 0; j < r.rows.length; j += batch) {
        const part = r.rows.slice(j, j + batch);
        yield `INSERT INTO ${qn(t.schema, t.name)} (${colList})${overriding} VALUES\n${part.map((x) => `(${x.v})`).join(',\n')};\n`;
      }
      stats.perTable[key] += r.rows.length;
      stats.rows += r.rows.length;
    }
  }

  // 8. Valores das sequências (para a próxima numeração continuar onde ia).
  if (seqs.rows.length) yield '\n';
  for (const q of seqs.rows) {
    const name = ql(`${qi(q.schemaname)}.${qi(q.sequencename)}`);
    yield q.last_value != null
      ? `SELECT setval(${name}, ${q.last_value}, true);\n`
      : `SELECT setval(${name}, ${q.start_value}, false);\n`;
  }
  // Sequências de IDENTITY: continuar a partir do valor atual.
  const idSeqs = await db.query<{ tbl: string; col: string; last_value: string | null }>(
    `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS tbl, a.attname AS col, s.last_value::text
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_sequences s ON (quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename)) = pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname)
      WHERE n.nspname = ANY($1) AND a.attidentity IN ('a', 'd') AND s.last_value IS NOT NULL`, [schemas]);
  for (const s of idSeqs.rows) yield `SELECT setval(pg_get_serial_sequence(${ql(s.tbl)}, ${ql(s.col)}), ${s.last_value}, true);\n`;
  // Colunas serial: a sequência passa a pertencer à coluna (como no original).
  const owned = await db.query<{ seq: string; tbl: string; col: string }>(
    `SELECT quote_ident(sn.nspname) || '.' || quote_ident(s.relname) AS seq,
            quote_ident(tn.nspname) || '.' || quote_ident(t.relname) AS tbl, quote_ident(a.attname) AS col
       FROM pg_depend d
       JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' JOIN pg_namespace sn ON sn.oid = s.relnamespace
       JOIN pg_class t ON t.oid = d.refobjid JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE d.deptype = 'a' AND sn.nspname = ANY($1)`, [schemas]);
  for (const o of owned.rows) yield `ALTER SEQUENCE ${o.seq} OWNED BY ${o.tbl}.${o.col};\n`;

  // 9. Restrições sem chaves estrangeiras (PK, UNIQUE, CHECK, EXCLUDE) e depois índices.
  const tableOids = tables.map((t) => t.oid);
  const cons = await db.query<{ tbl: string; conname: string; def: string; contype: string }>(
    `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS tbl, k.conname, pg_get_constraintdef(k.oid) AS def, k.contype::text
       FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE k.conrelid = ANY($1::oid[]) AND k.contype IN ('p', 'u', 'c', 'x', 'f')
      ORDER BY CASE k.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 WHEN 'x' THEN 3 ELSE 4 END, 1, 2`, [tableOids]);
  yield '\n';
  for (const k of cons.rows) if (k.contype !== 'f') yield `ALTER TABLE ${k.tbl} ADD CONSTRAINT ${qi(k.conname)} ${k.def};\n`;
  const idx = await db.query<{ indexdef: string }>(
    `SELECT pg_get_indexdef(i.indexrelid) AS indexdef
       FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      WHERE i.indrelid = ANY($1::oid[])
        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      ORDER BY 1`, [tableOids]);
  for (const i of idx.rows) yield `${i.indexdef};\n`;
  yield '\n';
  for (const k of cons.rows) if (k.contype === 'f') yield `ALTER TABLE ${k.tbl} ADD CONSTRAINT ${qi(k.conname)} ${k.def};\n`;

  // 10. Vistas (ordenadas por dependência simples: as que não usam outras vistas primeiro).
  const views = await db.query<{ schemaname: string; viewname: string; definition: string }>(
    `SELECT v.schemaname, v.viewname, v.definition FROM pg_views v WHERE v.schemaname = ANY($1) ORDER BY 1, 2`, [schemas]);
  const pending = [...views.rows];
  const done = new Set<string>();
  for (let pass = 0; pending.length && pass < 10; pass++) {
    for (let i = pending.length - 1; i >= 0; i--) {
      const v = pending[i];
      const usesPending = pending.some((o) => o !== v && v.definition.includes(o.viewname));
      if (usesPending && pass < 9) continue;
      yield `\nCREATE VIEW ${qn(v.schemaname, v.viewname)} AS\n${v.definition.trim().replace(/;$/, '')};\n`;
      done.add(`${v.schemaname}.${v.viewname}`);
      pending.splice(i, 1);
    }
  }
  const mviews = await db.query<{ n: string }>(
    `SELECT n.nspname || '.' || c.relname AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'm' AND n.nspname = ANY($1)`, [schemas]);
  for (const m of mviews.rows) stats.skipped.push(`vista materializada ${m.n}`);

  // 11. Triggers (por último: não disparam durante a reposição dos dados).
  const trg = await db.query<{ def: string }>(
    `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
      WHERE NOT t.tgisinternal AND t.tgrelid = ANY($1::oid[]) ORDER BY 1`, [tableOids]);
  if (trg.rows.length) yield '\n';
  for (const t of trg.rows) yield `${t.def};\n`;

  // 12. REGRAS (CREATE RULE). São elas que impedem apagar e alterar faturas emitidas: sem isto,
  // uma base reposta de um backup ficava com os documentos fiscais desprotegidos, e nada o
  // corrigia depois (a empresa constava como «alinhada»). As vistas já trazem a sua (_RETURN).
  const rules = await db.query<{ def: string }>(
    `SELECT pg_get_ruledef(r.oid) AS def FROM pg_rewrite r
      WHERE r.rulename <> '_RETURN' AND r.ev_class = ANY($1::oid[]) ORDER BY 1`, [tableOids]);
  if (rules.rows.length) yield '\n';
  for (const r of rules.rows) yield `${r.def.trim().replace(/;$/, '')};\n`;

  yield `\n-- Fim do backup: ${stats.schemas} esquemas, ${stats.tables} tabelas, ${stats.rows} linhas.\n`;
  if (stats.skipped.length) yield `-- Não incluído (rever à mão): ${stats.skipped.join('; ')}\n`;
}

export function emptyStats(): DumpStats {
  return { schemas: 0, tables: 0, rows: 0, perTable: {}, skipped: [] };
}
