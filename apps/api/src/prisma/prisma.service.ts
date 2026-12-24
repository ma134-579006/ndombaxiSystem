import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';

/** Identificador de schema válido: tenant_xxxxx (hex) ou nexus_public. */
const SCHEMA_NAME_RE = /^(nexus_public|tenant_[a-z0-9]{8,})$/;

export function assertValidSchemaName(schema: string): void {
  if (!SCHEMA_NAME_RE.test(schema)) {
    throw new Error(`Invalid tenant schema name: ${schema}`);
  }
}

/**
 * Garante um POOL CONTIDO de ligações: o Postgres gerido (Aiven) tem poucas
 * "slots"; durante um deploy correm 2 instâncias em simultâneo e, sem limite,
 * o pool por omissão do Prisma esgota-as — a instância nova não consegue
 * arrancar e o deploy fica preso na versão antiga. `connection_limit` no URL
 * resolve de raiz (cada instância usa no máximo 5 ligações).
 */
function withPoolLimits(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', '5');
    if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '30');
    if (!u.searchParams.has('connect_timeout')) u.searchParams.set('connect_timeout', '20');
    // MULTI-TENANT: a mesma ligação salta entre schemas (search_path) e cada
    // tenant tem tabelas com formas ligeiramente diferentes (drift natural das
    // migrações). Com cache de prepared statements, o PostgreSQL rebenta com
    // `0A000: cached plan must not change result type` (ex.: login por e-mail
    // que percorre os tenants). Desligar a cache resolve DE RAIZ.
    if (!u.searchParams.has('statement_cache_size')) u.searchParams.set('statement_cache_size', '0');
    return u.toString();
  } catch {
    return url; // URL inválido → deixa o Prisma reportar o erro original
  }
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  /** Alinha o esquema de uma empresa com a versão desta API; devolve true se mudou alguma coisa (posto pelo TenantProvisioningService). */
  alignSchema: ((schema: string) => Promise<boolean>) | null = null;

  constructor() {
    super({ datasources: { db: { url: withPoolLimits(process.env.DATABASE_URL) } } });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma connected to PostgreSQL (pool contido: máx. 5 ligações)');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Executa `fn` numa transacção com `search_path` fixado ao schema do tenant.
   * Garante o isolamento de dados (§3.1) — qualquer query raw dentro de `fn`
   * só vê o schema do tenant + nexus_public.
   */
  async runInTenant<T>(
    schema: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    assertValidSchemaName(schema);
    // DEADLOCK / conflito de serialização (40P01/40001): o Postgres abortou a
    // transacção inteira (nada ficou gravado) — repetir é seguro e é o que se
    // espera. Antes chegava ao utilizador como "Conflito ao gravar".
    // LIGAÇÃO MORTA no conjunto de ligações (a base reiniciou ou a rede caiu): falha logo no primeiro
    // comando, antes de o trabalho começar — repetir noutra ligação é seguro. Se cair A MEIO do
    // trabalho (ex.: a emitir uma fatura) NÃO se repete aqui: a app recebe «tente de novo».
    for (let tentativa = 1; ; tentativa++) {
      const state = { started: false };
      try {
        return await this.runInTenantOnce(schema, fn, state);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const deadConn = !state.started && /closed the connection|Connection terminated|terminating connection|\b57P0[123]\b|\bP1017\b/i.test(msg);
        // COLUNA OU TABELA NOVA que ainda não chegou a esta empresa (são alinhadas em fundo, a seguir a cada publicação): alinha-se
        // já e repete-se. A transação caiu inteira, por isso nada ficou a meio. Antes o ecrã dava erro até a vez dela chegar.
        if (tentativa === 1 && this.alignSchema && /\b(42703|42P01)\b/.test(msg) && (await this.alignSchema(schema).catch(() => false))) continue;
        if (tentativa >= 3 || !(deadConn || /\b(40P01|40001)\b|deadlock detected|could not serialize/i.test(msg))) throw e;
        await new Promise((r) => setTimeout(r, 20 * tentativa + Math.floor(Math.random() * 30)));
      }
    }
  }

  private runInTenantOnce<T>(
    schema: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    state: { started: boolean } = { started: false },
  ): Promise<T> {
    return this.$transaction(
      async (tx) => {
        // schema já validado contra regex — seguro para interpolação de identifier
        await tx.$executeRawUnsafe(
          `SET LOCAL search_path TO "${schema}", nexus_public`,
        );
        // Fuso de ANGOLA na sessão: CURRENT_DATE, ::date e to_char passam a contar
        // o dia de Luanda (UTC+1). Em UTC, entre as 00:00 e a 01:00 de Luanda os
        // painéis "hoje", a agenda e os relatórios do dia contavam o dia anterior.
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Africa/Luanda'`);
        state.started = true;
        return fn(tx);
      },
      // Timeout alargado para tolerar a latência de uma BD na nuvem em
      // operações mais pesadas (SAF-T, processamento salarial). O default do
      // Prisma (5s) é curto quando a BD não é local.
      { timeout: 30_000, maxWait: 10_000 },
    );
  }
}
