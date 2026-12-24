import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService, assertValidSchemaName } from '../prisma/prisma.service';
import { fiscalGuardStatements } from './fiscal-guards';
import { USER_DIRECTORY_GLOBAL, USER_DIRECTORY_PENDING, userDirectoryDrop, userDirectoryTenant } from './user-directory';

/**
 * Divide um ficheiro SQL em statements (parser SIMPLES: strip de comentários
 * '--' linha-a-linha + split por ';'). Exportado para ser testável.
 * GUARDA: rejeita blocos '$$' (função/DO) — seriam partidos ao meio e aplicados
 * corrompidos silenciosamente. Falhar já, com mensagem clara, é a opção segura.
 */
export function splitSqlStatements(raw: string, sourceName: string): string[] {
  if (raw.includes('$$')) {
    throw new Error(
      `${sourceName} contém blocos '$$' (função/DO) que o parser simples não suporta — ` +
      `use regras/statements simples ou substitua o parser antes de adicionar funções.`,
    );
  }
  const stripped = raw
    .split('\n')
    .map((line) => { const i = line.indexOf('--'); return i >= 0 ? line.slice(0, i) : line; })
    .join('\n');
  return stripped.split(';').map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Instruções por bloco: poucas idas à base sem acumular bloqueios a mais numa só transação. */
const BATCH_SIZE = 120;

/**
 * Bloco `DO` que corre as instruções por ordem. Por omissão, a que falhar é registada (em
 * `lps.lote`) e as outras seguem; com `strict`, o primeiro erro desfaz tudo. As instruções vêm
 * sempre dos ficheiros do sistema (nunca de utilizadores) e vão como texto entre aspas.
 */
export function batchSql(statements: string[], strict = false): string {
  const list = statements.map((s) => `'${s.replace(/'/g, "''")}'`).join(',\n');
  const run = strict ? 'EXECUTE s; n := n + 1;' : `BEGIN EXECUTE s; n := n + 1;
    EXCEPTION WHEN OTHERS THEN errs := errs || to_jsonb(left(split_part(SQLERRM, E'\\n', 1), 160)); END;`;
  return `DO $lote$
DECLARE s TEXT; n INT := 0; errs JSONB := '[]'::jsonb;
BEGIN
  FOREACH s IN ARRAY ARRAY[${list}]::text[] LOOP
    ${run}
  END LOOP;
  PERFORM set_config('lps.lote', jsonb_build_object('ok', n, 'errs', errs)::text, true);
END $lote$`;
}

/**
 * Sobe quando muda a LÓGICA do `ensureSchema` (e não só os .sql): força um novo
 * alinhamento de todas as empresas no arranque seguinte.
 */
const SCHEMA_LOGIC_VERSION = 1;

/**
 * Provisiona, migra e remove os schemas PostgreSQL isolados de cada tenant
 * (§3.1, §3.3). No arranque, alinha automaticamente todos os tenants existentes
 * com o template atual (auto-cura de "deriva de schema").
 */
@Injectable()
export class TenantProvisioningService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TenantProvisioningService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolve um ficheiro SQL em `prisma/` de forma robusta.
   *
   * BUG histórico: usar `process.cwd()` falhava em produção — a Render arranca
   * `node apps/api/dist/main.js` a partir da RAIZ do repo, logo o template (em
   * apps/api/prisma) não era encontrado → "Falha ao provisionar a empresa".
   * Solução: tentar candidatos relativos ao ficheiro compilado e ao cwd.
   */
  private resolvePrismaFile(name: string): string {
    const candidates = [
      join(__dirname, '..', '..', 'prisma', name), // dist/tenancy → apps/api/prisma
      join(__dirname, '..', 'prisma', name),
      join(process.cwd(), 'prisma', name), // cwd = apps/api (dev)
      join(process.cwd(), 'apps', 'api', 'prisma', name), // cwd = raiz do repo
    ];
    const found = candidates.find((p) => existsSync(p));
    if (!found) throw new Error(`${name} não encontrado. Testado: ${candidates.join(' | ')}`);
    return found;
  }

  /** Lê um ficheiro SQL, substitui {{SCHEMA}}, remove comentários e divide em statements. */
  private statementsFromFile(name: string, schema: string): string[] {
    const raw = readFileSync(this.resolvePrismaFile(name), 'utf-8').replaceAll('{{SCHEMA}}', schema);
    return splitSqlStatements(raw, name);
  }

  /** Gera um nome de schema único: tenant_<8 hex>. */
  generateSchemaName(): string {
    return `tenant_${randomBytes(4).toString('hex')}`;
  }

  /**
   * Corre várias instruções numa SÓ ida à base de dados, pela ordem dada, cada uma com o seu
   * próprio tratamento de erro. Criar uma empresa são ~750 instruções: uma a uma, com a base longe
   * do servidor, quem se registava esperava vários segundos só em idas e voltas.
   */
  private async runBatch(statements: string[]): Promise<{ ok: number; errors: string[] }> {
    let ok = 0;
    const errors: string[] = [];
    for (let i = 0; i < statements.length; i += BATCH_SIZE) {
      const [, rows] = await this.prisma.$transaction([
        this.prisma.$executeRawUnsafe(batchSql(statements.slice(i, i + BATCH_SIZE))),
        this.prisma.$queryRawUnsafe<{ r: string }[]>(`SELECT current_setting('lps.lote', true) AS r`),
      ]);
      const res = JSON.parse(rows[0]?.r || '{}') as { ok?: number; errs?: string[] };
      ok += res.ok ?? 0;
      errors.push(...(res.errs ?? []));
    }
    return { ok, errors };
  }

  /** Cria o schema do tenant aplicando o template DDL (atómico). */
  async createTenantSchema(schema: string): Promise<void> {
    assertValidSchemaName(schema);
    const statements = this.statementsFromFile('tenant_template.sql', schema);
    // Tudo ou nada: um erro no template desfaz a empresa inteira.
    await this.prisma.$transaction(
      async (tx) => {
        for (let i = 0; i < statements.length; i += BATCH_SIZE) await tx.$executeRawUnsafe(batchSql(statements.slice(i, i + BATCH_SIZE), true));
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    // Aplica TAMBÉM as migrações idempotentes ao CRIAR a empresa. Algumas colunas/
    // tabelas existem só em tenant_migrations.sql (não no template) — sem isto, toda
    // a empresa NOVA nascia sem elas (ex.: users.last_seen_at, customers.staff_read_at)
    // e funcionalidades como o chat partiam até ao próximo arranque (migrateAllTenants).
    // Best-effort por statement: nunca derruba a criação da empresa.
    const migrations = this.statementsFromFile('tenant_migrations.sql', schema);
    const mig = await this.runBatch(migrations);
    if (mig.errors.length) {
      this.logger.warn(
        `createTenantSchema(${schema}): ${mig.errors.length}/${migrations.length} migração(ões) falharam — ex.: ${[...new Set(mig.errors)].slice(0, 3).join(' | ')}`,
      );
    }
    this.logger.log(`Tenant schema provisioned: ${schema} (${statements.length} template + ${mig.ok}/${migrations.length} migrações)`);
    // Tabelas acabadas de criar, vazias e sem ninguém a usá-las: índices sem CONCURRENTLY, num só bloco.
    await this.ensureForeignKeyIndexes(schema, true);
    await this.ensureFiscalGuards(schema);
    await this.joinUserDirectory(schema);
  }

  /**
   * Gatilhos fiscais (ver fiscal-guards.ts). Best-effort por statement, mas as
   * falhas ficam a WARN: sem eles a imutabilidade fica só nas regras.
   */
  async ensureFiscalGuards(schema: string): Promise<number> {
    assertValidSchemaName(schema);
    const { errors } = await this.runBatch(fiscalGuardStatements(schema))
      .catch((err) => ({ errors: [err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'erro'] }));
    for (const e of errors) this.logger.warn(`guarda fiscal falhou (${schema}): ${e}`);
    return errors.length;
  }

  /**
   * Alinha um schema existente com o template atual (idempotente):
   *  • reaplica o template → cria TABELAS em falta (CREATE ... IF NOT EXISTS);
   *  • aplica as migrações → adiciona COLUNAS em falta (ALTER ... ADD COLUMN IF NOT EXISTS).
   * Best-effort por statement: um statement que falhe não impede os restantes.
   */
  async ensureSchema(schema: string): Promise<{ applied: number; failed: number }> {
    assertValidSchemaName(schema);
    const hash = this.currentSchemaHash();
    const statements = [
      ...this.statementsFromFile('tenant_template.sql', schema),
      ...this.statementsFromFile('tenant_migrations.sql', schema),
    ];
    let applied = 0;
    let failed = 0;
    // As falhas NÃO podem ficar invisíveis (nível debug): a deriva de schema já
    // causou bugs reais em produção (ex.: venda 42883). Guarda amostras e loga
    // um resumo a WARN no fim.
    const samples: string[] = [];
    for (const stmt of statements) {
      try { await this.prisma.$executeRawUnsafe(stmt); applied += 1; }
      catch (err) {
        failed += 1;
        const msg = err instanceof Error ? err.message.split('\n')[0].slice(0, 160) : 'erro';
        if (samples.length < 3 && !samples.includes(msg)) samples.push(msg);
        this.logger.debug(`ensureSchema(${schema}) stmt falhou: ${msg}`);
      }
    }
    if (failed > 0) {
      this.logger.warn(
        `ensureSchema(${schema}): ${failed}/${statements.length} statement(s) falharam — ex.: ${samples.join(' | ')}`,
      );
    }
    await this.fixInvoiceItemsProductFk(schema);
    await this.ensureForeignKeyIndexes(schema);
    failed += await this.ensureFiscalGuards(schema);
    // Só regista "alinhado" se NADA falhou: com falhas, o próximo arranque tenta de novo.
    if (failed === 0) await this.storeSchemaHash(schema, hash);
    return { applied, failed };
  }

  /** Impressão digital do que `ensureSchema` aplica: os dois .sql + a versão da lógica. */
  private currentSchemaHash(): string {
    const h = createHash('sha256');
    h.update(`logic:${SCHEMA_LOGIC_VERSION}\n`);
    for (const f of ['tenant_template.sql', 'tenant_migrations.sql']) h.update(readFileSync(this.resolvePrismaFile(f)));
    // Os gatilhos fiscais também fazem parte do alinhamento (mudam → realinha).
    h.update(fiscalGuardStatements('{{SCHEMA}}').join(';\n'));
    return h.digest('hex');
  }

  /** Impressão digital com que este schema foi alinhado da última vez (null = nunca/desconhecida). */
  private async storedSchemaHash(schema: string): Promise<string | null> {
    assertValidSchemaName(schema);
    try {
      const ex = await this.prisma.$queryRawUnsafe<{ r: string | null }[]>(
        `SELECT to_regclass('"${schema}"._schema_version')::text AS r`,
      );
      if (!ex[0]?.r) return null;
      const rows = await this.prisma.$queryRawUnsafe<{ hash: string }[]>(
        `SELECT hash FROM "${schema}"."_schema_version" WHERE id = 1`,
      );
      return rows[0]?.hash ?? null;
    } catch {
      return null;
    }
  }

  private async storeSchemaHash(schema: string, hash: string): Promise<void> {
    assertValidSchemaName(schema);
    try {
      await this.prisma.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "${schema}"."_schema_version" (id SMALLINT PRIMARY KEY DEFAULT 1, hash TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
      );
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO "${schema}"."_schema_version" (id, hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET hash = EXCLUDED.hash, applied_at = now()`,
        hash,
      );
    } catch (err) {
      this.logger.warn(`${schema}: não consegui registar a versão do esquema: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 120) : 'erro'}`);
    }
  }

  /**
   * Alinha o schema SÓ se os .sql (ou a lógica) mudaram desde a última vez.
   * Antes, CADA arranque da API repetia ~360 instruções por empresa, uma a uma,
   * pela rede até à base de dados — e no Render grátis a API arranca sempre que
   * acorda: minutos de carga em segundo plano que deixavam o site lento logo a
   * seguir. Devolve true se correu o alinhamento completo.
   */
  async ensureSchemaIfOutdated(schema: string): Promise<boolean> {
    if ((await this.storedSchemaHash(schema)) === this.currentSchemaHash()) return false;
    await this.ensureSchema(schema);
    return true;
  }

  /**
   * ÍNDICE EM CADA LIGAÇÃO (FK) que ainda não o tem.
   *
   * Ao eliminar um registo (ex.: um produto), o PostgreSQL verifica CADA tabela que
   * o referencia. Sem índice nessa coluna percorre a tabela inteira, uma vez por
   * registo eliminado: com o histórico de vendas de uma empresa real, eliminar os
   * produtos migrados passava de ~1 s para minutos, os lotes passavam o limite da
   * transação e "uns eliminavam, outros davam erro". O mesmo valia para clientes,
   * fornecedores, lojas… — por isso é genérico, para todas as FKs do schema.
   *
   * CONCURRENTLY: não bloqueia vendas enquanto o índice é criado numa tabela grande.
   * Idempotente e best-effort (nunca derruba o arranque).
   */
  async ensureForeignKeyIndexes(schema: string, novo = false): Promise<number> {
    assertValidSchemaName(schema);
    let criados = 0;
    try {
      const faltam = await this.prisma.$queryRawUnsafe<{ tbl: string; col: string }[]>(
        `SELECT t.relname AS tbl, a.attname AS col
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND n.nspname = $1 AND array_length(c.conkey, 1) = 1
            AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1])`,
        schema,
      );
      const validas = faltam.filter((f) => /^[a-z_][a-z0-9_]*$/.test(f.tbl) && /^[a-z_][a-z0-9_]*$/.test(f.col));
      if (novo) {
        return (await this.runBatch(validas.map((f) => `CREATE INDEX IF NOT EXISTS "${`${f.tbl}_${f.col}_fkidx`.slice(0, 63)}" ON "${schema}"."${f.tbl}" ("${f.col}")`))).ok;
      }
      for (const f of validas) {
        const nome = `${f.tbl}_${f.col}_fkidx`.slice(0, 63);
        try {
          await this.prisma.$executeRawUnsafe(
            `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${nome}" ON "${schema}"."${f.tbl}" ("${f.col}")`,
          );
          criados += 1;
        } catch (err) {
          this.logger.debug(`${schema}: índice ${nome} não criado: ${err instanceof Error ? err.message.split('\n')[0] : 'erro'}`);
        }
      }
      if (criados > 0) this.logger.log(`${schema}: ${criados} índice(s) criados em ligações (FK) — eliminações rápidas.`);
    } catch (err) {
      this.logger.warn(`${schema}: verificação de índices FK falhou: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 140) : 'erro'}`);
    }
    return criados;
  }

  /**
   * `invoice_items.product_id` nasceu com ON DELETE SET NULL. Só que as regras fiscais
   * (DP 71/25: `fiscal_no_update_invoice_items … DO INSTEAD NOTHING`) reescrevem o UPDATE
   * interno que o PostgreSQL faz para cumprir o SET NULL → erro XX000 «referential integrity
   * query … gave unexpected result» e NENHUM produto podia ser eliminado (nem os nunca vendidos).
   * Com NO ACTION a verificação passa a ser um SELECT (não reescrito): elimina-se o que nunca
   * foi vendido; o código já DESATIVA os produtos com vendas. Idempotente: só altera se ainda
   * for SET NULL; best-effort (nunca derruba o arranque).
   */
  async fixInvoiceItemsProductFk(schema: string): Promise<boolean> {
    try {
      const rows = await this.prisma.$queryRawUnsafe<{ confdeltype: string }[]>(
        `SELECT c.confdeltype FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname = 'invoice_items' AND c.conname = 'invoice_items_product_id_fkey'`,
        schema,
      );
      if (!rows.length || rows[0].confdeltype !== 'n') return false; // ausente ou já corrigido
      await this.prisma.$transaction([
        this.prisma.$executeRawUnsafe(`ALTER TABLE "${schema}"."invoice_items" DROP CONSTRAINT invoice_items_product_id_fkey`),
        this.prisma.$executeRawUnsafe(
          `ALTER TABLE "${schema}"."invoice_items" ADD CONSTRAINT invoice_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES "${schema}"."products"(id)`,
        ),
      ]);
      this.logger.log(`${schema}: invoice_items.product_id corrigido (SET NULL → NO ACTION) — produtos já se podem eliminar.`);
      return true;
    } catch (err) {
      this.logger.warn(`${schema}: não foi possível corrigir invoice_items_product_id_fkey: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 140) : 'erro'}`);
      return false;
    }
  }

  /** Remove completamente o schema do tenant (§2.2 — excluir empresa). */
  async dropTenantSchema(schema: string): Promise<void> {
    assertValidSchemaName(schema);
    await this.prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    for (const stmt of userDirectoryDrop(schema)) await this.prisma.$executeRawUnsafe(stmt).catch(() => undefined);
    this.logger.warn(`Tenant schema dropped: ${schema}`);
  }

  private directoryGlobal: Promise<void> | null = null;
  /** Tabelas e função do diretório (uma vez por processo; o bloqueio serve para várias réplicas). */
  private ensureUserDirectory(): Promise<void> {
    this.directoryGlobal ??= this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('user_directory'))`);
      for (const stmt of USER_DIRECTORY_GLOBAL) await tx.$executeRawUnsafe(stmt);
    }, { timeout: 60_000, maxWait: 30_000 }).catch((e) => { this.directoryGlobal = null; throw e; });
    return this.directoryGlobal;
  }

  /** Liga a empresa ao diretório de utilizadores. Se falhar, o login procura nela diretamente. */
  async joinUserDirectory(schema: string): Promise<boolean> {
    assertValidSchemaName(schema);
    try {
      await this.ensureUserDirectory();
      await this.prisma.$transaction(async (tx) => {
        for (const stmt of userDirectoryTenant(schema)) await tx.$executeRawUnsafe(stmt);
      }, { timeout: 60_000, maxWait: 30_000 });
      return true;
    } catch (err) {
      this.logger.warn(`${schema}: fora do diretório de utilizadores: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 160) : 'erro'}`);
      return false;
    }
  }

  /** No arranque: liga ao diretório as empresas que ainda não estão. */
  async syncUserDirectory(): Promise<void> {
    try {
      await this.ensureUserDirectory();
      const pend = await this.prisma.$queryRawUnsafe<{ schema_name: string }[]>(USER_DIRECTORY_PENDING);
      let ok = 0;
      for (const p of pend) if (await this.joinUserDirectory(p.schema_name).catch(() => false)) ok += 1;
      if (pend.length) this.logger.log(`Diretório de utilizadores: ${ok}/${pend.length} empresa(s) ligadas.`);
    } catch (err) {
      this.logger.warn(`Diretório de utilizadores indisponível: ${err instanceof Error ? err.message.split('\n')[0] : 'erro'}`);
    }
  }

  /** Lista todos os schemas de tenant. */
  async listTenantSchemas(): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<{ schema_name: string }[]>(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'tenant_%' ORDER BY schema_name`,
    );
    return rows.map((r) => r.schema_name);
  }

  /**
   * Empresas cujas faturas estão SEM as regras/gatilhos que as tornam imutáveis. Os backups
   * feitos até 12/2026 não incluíam as regras: uma base reposta deles ficava desprotegida e,
   * como a versão do esquema também era reposta, constava como alinhada.
   */
  private async schemasWithoutFiscalGuards(): Promise<Set<string>> {
    try {
      const rows = await this.prisma.$queryRawUnsafe<{ s: string }[]>(
        `SELECT n.nspname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relname = 'invoices' AND c.relkind = 'r' AND n.nspname LIKE 'tenant\\_%'
            AND (NOT EXISTS (SELECT 1 FROM pg_rewrite r WHERE r.ev_class = c.oid AND r.rulename = 'fiscal_no_delete_invoices')
              OR NOT EXISTS (SELECT 1 FROM pg_rewrite r WHERE r.ev_class = c.oid AND r.rulename = 'fiscal_no_update_invoices')
              OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'fiscal_guard_invoice_update'))`);
      return new Set(rows.map((r) => r.s));
    } catch (err) {
      this.logger.warn(`Não consegui verificar as proteções fiscais: ${err instanceof Error ? err.message.split('\n')[0] : 'erro'}`);
      return new Set();
    }
  }

  /** Migra TODOS os tenants para o template atual (auto-cura da deriva de schema). */
  async migrateAllTenants(): Promise<void> {
    let schemas: string[];
    try { schemas = await this.listTenantSchemas(); }
    catch (err) { this.logger.warn(`Não consegui listar tenants p/ migração: ${err instanceof Error ? err.message : 'erro'}`); return; }
    this.logger.log(`Auto-migração de ${schemas.length} tenant(s)…`);
    let ok = 0;
    let saltados = 0;
    const semProtecao = await this.schemasWithoutFiscalGuards();
    for (const schema of schemas) {
      if (semProtecao.has(schema)) {
        this.logger.warn(`${schema}: sem as proteções fiscais da base (reposto de um backup antigo?) — a repor.`);
        await this.ensureSchema(schema).catch((err) => this.logger.warn(`Reposição das proteções falhou em ${schema}: ${err instanceof Error ? err.message : 'erro'}`));
      }
      try { if (!(await this.ensureSchemaIfOutdated(schema))) saltados += 1; ok += 1; }
      catch (err) { this.logger.warn(`Migração falhou em ${schema}: ${err instanceof Error ? err.message : 'erro'}`); }
    }
    this.logger.log(`Auto-migração concluída: ${ok}/${schemas.length} tenant(s) alinhados (${saltados} já estavam em dia).`);
  }

  /**
   * Backfill único: marca as subscrições de TESTE GRÁTIS já existentes como
   * `isTrial` para que a sua validade passe a ser DINÂMICA (startsAt + trialDays
   * actuais). Sem isto, só as novas empresas teriam o trial dinâmico.
   */
  async backfillTrialFlags(): Promise<void> {
    try {
      const r = await this.prisma.subscription.updateMany({
        where: { isTrial: false, amountKz: 0, durationMonths: 0, status: 'ACTIVE', reviewNote: { startsWith: 'Período de teste' } },
        data: { isTrial: true },
      });
      if (r.count > 0) this.logger.log(`Backfill: ${r.count} subscrição(ões) de teste marcadas como dinâmicas.`);
    } catch (err) {
      this.logger.warn(`Backfill de trials falhou: ${err instanceof Error ? err.message : 'erro'}`);
    }
  }

  /** No arranque, alinha os tenants em segundo plano (não bloqueia o boot). */
  onApplicationBootstrap(): void {
    // Pedido que tropeça numa coluna nova antes de a vez da empresa chegar: alinha-se na hora (uma vez por empresa de cada vez).
    const emCurso = new Map<string, Promise<boolean>>();
    this.prisma.alignSchema = (schema) => {
      const p = emCurso.get(schema) ?? this.ensureSchemaIfOutdated(schema).finally(() => emCurso.delete(schema)); emCurso.set(schema, p); return p;
    };
    // O diretório vem DEPOIS da migração: a coluna `phone` tem de existir em todas as empresas.
    setTimeout(() => { void this.migrateAllTenants().then(() => this.syncUserDirectory()); void this.backfillTrialFlags(); }, 3_000);
  }
}
