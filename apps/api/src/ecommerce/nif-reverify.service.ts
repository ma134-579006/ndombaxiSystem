import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NifLookupService } from './nif-lookup';

const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);
const EVERY_MS = 15 * 60_000;
const BATCH = 20;

/** Palavras do nome sem acentos/maiúsculas. */
const tokens = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
/**
 * O nome da conta corresponde ao das Finanças? Todas as palavras da conta estão no nome oficial E cobrem
 * pelo menos 3 palavras (ou o nome oficial inteiro, se for mais curto) — duas palavras soltas não chegam.
 */
export function sameName(official: string, account: string): boolean {
  const ot = tokens(official); const o = new Set(ot); const a = new Set(tokens(account));
  return a.size >= Math.min(3, o.size) && a.size >= 2 && [...a].every((t) => o.has(t));
}

/**
 * Quando as Finanças estão fora do ar, o associado cria a conta na mesma (NIF por confirmar).
 * Este serviço volta a consultar esses NIFs a cada 15 min e, quando as Finanças regressam,
 * marca-os como confirmados (ou anota «NIF não encontrado» para a empresa verificar) — sem ninguém
 * ter de fazer nada.
 */
@Injectable()
export class NifReverifyService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(NifReverifyService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly nifs: NifLookupService) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Uma ronda: devolve quantos NIFs ficaram confirmados. */
  async run(): Promise<number> {
    if (this.running || this.nifs.isDown()) return 0;
    this.running = true;
    let ok = 0;
    try {
      const rows = await this.prisma.$queryRaw<{ id: string; taxId: string; name: string }[]>(Prisma.sql`
        SELECT id, "taxId", name FROM ${T('kwanza_associates')}
        WHERE "taxIdVerified" = FALSE AND "taxId" IS NOT NULL AND COALESCE("idCheckNote", '') NOT LIKE '%NIF não encontrado nas Finanças%' AND COALESCE("idCheckNote", '') NOT LIKE '%nome diferente nas Finanças%'
        ORDER BY "createdAt" DESC LIMIT ${BATCH}`);
      for (const a of rows) {
        const r = await this.nifs.lookup(a.taxId);
        if (r.found && !sameName(r.info.name, a.name)) {
          // NIF de OUTRA pessoa? Não confirma: fica anotado para a empresa verificar.
          const note = `NIF com nome diferente nas Finanças: ${r.info.name} (nome na conta: ${a.name}) — verificar`;
          await this.prisma.$executeRaw(Prisma.sql`
            UPDATE ${T('kwanza_associates')} SET "idCheckNote" = CONCAT_WS(' · ', NULLIF("idCheckNote", ''), ${note}::text), "updatedAt" = now()
            WHERE id = ${a.id}::uuid`);
        } else if (r.found) {
          const note = `NIF confirmado nas Finanças: ${r.info.name}`;
          await this.prisma.$executeRaw(Prisma.sql`
            UPDATE ${T('kwanza_associates')} SET "taxIdVerified" = TRUE,
              "idCheckNote" = CONCAT_WS(' · ', NULLIF("idCheckNote", ''), ${note}::text), "updatedAt" = now()
            WHERE id = ${a.id}::uuid`);
          ok++;
        } else if (r.reason === 'NOT_FOUND' || r.reason === 'INVALID') {
          // Anota e passa ao seguinte (não volta a ser escolhido): só UNAVAILABLE pára a ronda.
          const note = r.reason === 'INVALID' ? 'NIF não encontrado nas Finanças — formato inválido, verificar' : 'NIF não encontrado nas Finanças — verificar';
          await this.prisma.$executeRaw(Prisma.sql`
            UPDATE ${T('kwanza_associates')} SET "idCheckNote" = CONCAT_WS(' · ', NULLIF("idCheckNote", ''), ${note}::text), "updatedAt" = now()
            WHERE id = ${a.id}::uuid`);
        } else break; // UNAVAILABLE: voltaram a cair — tenta na próxima ronda
      }
      if (ok) this.log.log(`NIFs confirmados automaticamente: ${ok}`);
    } catch (e) {
      this.log.warn(`Re-verificação de NIF falhou: ${e instanceof Error ? e.message : 'erro'}`);
    } finally {
      this.running = false;
    }
    return ok;
  }
}
