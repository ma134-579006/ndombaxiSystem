import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import type { JwtPayload } from '@nexus/types';
import { from, Observable } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { parseDataUrl, r2Enabled, r2Put } from './r2';

/** Abaixo disto (≈3 KB) fica embutido: ícones minúsculos não valem um pedido. */
const MIN_LEN = 4096;
/** Rotas que precisam do ficheiro em bruto (IA, cópias de segurança, migração). */
const SKIP = /^\/(?:api\/)?(?:ai|backup|platform-backup|migration|super-admin\/backup)(?:\/|$)/i;

/**
 * UPLOADS NO CLOUDFLARE R2 — para TODAS as apps (painel, caixa, lojas).
 *
 * As apps enviam imagens/ficheiros embutidos no pedido (data URL). Guardá-los na
 * base de dados enchia a memória do servidor: cada lista de produtos trazia
 * megabytes de base64. Aqui, ANTES do controlador, cada data URL de imagem/PDF
 * do corpo é enviada para o R2 e trocada pelo endereço público — a base de dados
 * e as respostas da API passam a levar só uma ligação curta.
 *
 * Sem R2 configurado (ou se o R2 falhar), o pedido segue exatamente como antes:
 * nenhum upload se perde.
 */
@Injectable()
export class UploadOffloadInterceptor implements NestInterceptor {
  private readonly logger = new Logger(UploadOffloadInterceptor.name);

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http' || !r2Enabled()) return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const m = req.method.toUpperCase();
    if ((m !== 'POST' && m !== 'PUT' && m !== 'PATCH') || !req.body || typeof req.body !== 'object') return next.handle();
    if (SKIP.test(req.path || req.url || '')) return next.handle();
    const auth = req.user as JwtPayload | undefined;
    const prefix = auth?.tenantSchema ? `t/${auth.tenantSchema}` : 'geral';
    return from(this.offload(req.body as unknown, prefix, 0)).pipe(
      switchMap((body) => { req.body = body; return next.handle(); }),
    );
  }

  private async offload(v: unknown, prefix: string, depth: number): Promise<unknown> {
    if (depth > 8) return v;
    if (typeof v === 'string') {
      if (v.length < MIN_LEN || !v.startsWith('data:')) return v;
      const parsed = parseDataUrl(v);
      if (!parsed) return v;
      try {
        return await r2Put(parsed.body, parsed.type, prefix);
      } catch (e) {
        this.logger.warn(`R2 indisponível, mantém embutido: ${e instanceof Error ? e.message : e}`);
        return v;
      }
    }
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const x of v) out.push(await this.offload(x, prefix, depth + 1));
      return out;
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) o[k] = await this.offload(o[k], prefix, depth + 1);
      return o;
    }
    return v;
  }
}
