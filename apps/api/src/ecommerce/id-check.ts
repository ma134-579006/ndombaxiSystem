import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AiConfigService } from '../ai/ai-config.service';
import { AiProviderClient } from '../ai/ai-provider.client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Compara o documento de identidade enviado no registo do LPS Kwanza com o que as Finanças devolveram
 * pelo NIF. A IA configurada no Super Admin (capacidade CHAT, com visão) lê o nome e o número do
 * documento; a comparação em si é feita aqui, sem IA, para ser previsível. Tudo automático, sem intervenção humana:
 *   MATCH     nome (e, se lido, número) coincidem → conta criada
 *   MISMATCH  o documento é de outra pessoa → registo recusado
 *   UNCLEAR   leitura incompleta ou nome só em parte → registo recusado, pede fotografia nítida
 *   PENDING   IA indisponível → conta criada; nova tentativa automática a cada 10 min (48 h);
 *             se depois não conferir, a conta é bloqueada automaticamente
 */
export type IdCheckStatus = 'MATCH' | 'MISMATCH' | 'UNCLEAR' | 'PENDING';
export interface IdRead { name: string | null; number: string | null; kind: string | null }
export interface IdCheck { status: IdCheckStatus; read: IdRead | null; nameScore: number; numberMatch: boolean | null; note: string }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'SA', 'LDA', 'S', 'A', 'SU']);
const words = (s: string) => norm(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w));
const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Fração dos nomes do documento que aparecem no nome oficial (e vice-versa): o menor dos dois. */
export function nameScore(official: string, read: string): number {
  const a = words(official); const b = words(read);
  if (!a.length || !b.length) return 0;
  const inA = b.filter((w) => a.includes(w)).length / b.length;
  const inB = a.filter((w) => b.includes(w)).length / a.length;
  return Math.round(Math.min(inA, inB) * 100) / 100;
}

export function compareId(official: { name: string; nif: string }, read: IdRead | null): IdCheck {
  if (!read || (!read.name && !read.number)) return { status: 'UNCLEAR', read, nameScore: 0, numberMatch: null, note: 'Não foi possível ler o documento.' };
  const score = read.name ? nameScore(official.name, read.name) : 0;
  const numberMatch = read.number ? plain(read.number) === plain(official.nif) : null;
  if (score >= 0.75 && numberMatch !== false) return { status: 'MATCH', read, nameScore: score, numberMatch, note: 'Documento confere com o NIF.' };
  if (numberMatch === true && score >= 0.5) return { status: 'MATCH', read, nameScore: score, numberMatch, note: 'Número do documento igual ao NIF.' };
  if (numberMatch === false && read.name && score < 0.34) return { status: 'MISMATCH', read, nameScore: score, numberMatch, note: 'O documento não corresponde ao NIF.' };
  return { status: 'UNCLEAR', read, nameScore: score, numberMatch, note: 'Leitura inconclusiva.' };
}

/** Extrai o JSON da resposta do modelo. */
export function parseRead(reply: string): IdRead | null {
  const m = reply.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() && !/^(null|n\/a|-)$/i.test(v.trim()) ? v.trim().slice(0, 120) : null);
    return { name: str(j.nome ?? j.name), number: str(j.numero ?? j.number ?? j.nif), kind: str(j.tipo ?? j.kind) };
  } catch { return null; }
}

@Injectable()
export class IdCheckService implements OnModuleInit {
  private readonly log = new Logger(IdCheckService.name);
  private running = false;
  constructor(private readonly cfg: AiConfigService, private readonly ai: AiProviderClient, private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    setInterval(() => { void this.retryPending(); }, 10 * 60_000).unref();
  }

  /** Volta a ler os documentos que ficaram PENDING (IA indisponível) e decide sozinho. */
  async retryPending() {
    if (this.running) return;
    this.running = true;
    try {
      const rows = await this.prisma.kwanzaAssociate.findMany({ where: { idCheckStatus: 'PENDING', documentUrl: { not: null }, taxId: { not: null }, createdAt: { gt: new Date(Date.now() - 48 * 3600_000) } }, select: { id: true, name: true, taxId: true, documentUrl: true, documentAiUrl: true }, take: 20 });
      for (const r of rows) {
        const c = await this.check(r.documentAiUrl ?? r.documentUrl!, { name: r.name, nif: r.taxId! });
        if (c.status === 'PENDING') break; // IA ainda em baixo: tenta mais tarde
        const ok = c.status === 'MATCH';
        await this.prisma.kwanzaAssociate.update({ where: { id: r.id }, data: { idCheckStatus: c.status, idCheckNote: noteOf(c), ...(ok ? {} : { status: 'BLOCKED', sessionVersion: { increment: 1 } }) } });
        this.log.log(`Documento ${r.id}: ${c.status}${ok ? '' : ' → conta bloqueada'}`);
      }
    } catch (e) { this.log.warn(`Nova leitura de documentos falhou: ${e instanceof Error ? e.message : 'erro'}`); }
    finally { this.running = false; }
  }

  async check(document: string, official: { name: string; nif: string }): Promise<IdCheck> {
    const system = 'Lês documentos de identificação de Angola (Bilhete de Identidade, passaporte, cartão de contribuinte, alvará). '
      + 'Responde APENAS com JSON: {"tipo": "...", "nome": "nome completo tal como escrito", "numero": "número do documento ou NIF"}. '
      + 'Usa null no que não conseguires ler. Não inventes.';
    try {
      const reply = await Promise.race([
        this.cfg.runWithFailover('CHAT', (p, k) => this.ai.chatVision(p, k, system, 'Lê este documento.', document, { maxTokens: 200, temperature: 0 })),
        new Promise<null>((r) => setTimeout(() => r(null), 25_000)),
      ]);
      if (!reply) return { status: 'PENDING', read: null, nameScore: 0, numberMatch: null, note: 'Leitura automática indisponível.' };
      return compareId(official, parseRead(reply));
    } catch (e) {
      this.log.warn(`Leitura do documento falhou: ${e instanceof Error ? e.message : 'erro'}`);
      return { status: 'PENDING', read: null, nameScore: 0, numberMatch: null, note: 'Leitura automática indisponível.' };
    }
  }
}

export const noteOf = (c: IdCheck) => [c.note, c.read?.name ? `Nome lido: ${c.read.name}` : '', c.read?.number ? `Nº lido: ${c.read.number}` : ''].filter(Boolean).join(' · ').slice(0, 300);
