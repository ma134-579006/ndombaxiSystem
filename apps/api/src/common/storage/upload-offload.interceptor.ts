import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { AsyncResource } from 'node:async_hooks';
import { from, Observable } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { MediaR2Service } from '../../ecommerce/media-r2';

/** Abaixo disto (≈3 KB) fica embutido: ícones minúsculos não valem um pedido. */
const MIN_LEN = 4096;
/** No máximo 20 ficheiros por pedido; os restantes ficam como vieram. */
const MAX_FILES = 20;
/** Rotas que precisam do ficheiro em bruto (IA, cópias de segurança, migração). */
const SKIP = /^\/(?:api\/)?(?:ai|backup|platform-backup|migration)(?:\/|$)/i;
const CANDIDATE = /^data:(?:image\/(?:png|jpe?g|webp|gif|avif)|video\/(?:mp4|webm|quicktime)|application\/(?:pdf|vnd\.openxmlformats-officedocument\.[a-z.]+));base64,/i;

/**
 * UPLOADS NO CLOUDFLARE R2 — painel, caixa e lojas.
 *
 * As apps enviam imagens/ficheiros embutidos no pedido (data URL). Guardados na
 * base de dados, enchiam a memória do servidor: cada lista de produtos trazia
 * megabytes de base64. Aqui, ANTES do controlador, cada imagem/PDF do corpo vai
 * para o R2 (configurado no Super Admin) e é trocada pelo endereço público.
 *
 * Só com sessão iniciada (as rotas públicas nunca escrevem no bucket). Tipos
 * aceites: imagens (PNG, JPEG, WebP, GIF, AVIF), vídeos (MP4, WebM, MOV) e
 * documentos (PDF, Word, Excel, PowerPoint), com os bytes conferidos (nunca SVG).
 * R2 desligado ou falha → o pedido segue exatamente como antes (nada se perde).
 */
@Injectable()
export class UploadOffloadInterceptor implements NestInterceptor {
  private readonly logger = new Logger(UploadOffloadInterceptor.name);
  constructor(private readonly r2: MediaR2Service) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const m = req.method.toUpperCase();
    if ((m !== 'POST' && m !== 'PUT' && m !== 'PATCH') || !req.body || typeof req.body !== 'object') return next.handle();
    // Só a EQUIPA de uma empresa ou o Super Admin: pedidos anónimos e clientes finais
    // das lojas nunca escrevem no bucket público.
    const u = req.user as { tenantSchema?: string; role?: string } | undefined;
    if (!u || !(u.tenantSchema || u.role === 'SUPER_ADMIN')) return next.handle();
    if (SKIP.test(req.path || req.url || '')) return next.handle();
    // Junta as candidatas sem tocar em nada (barato) — a maioria dos pedidos não tem nenhuma.
    const found: { holder: Record<string, unknown> | unknown[]; key: string | number; value: string }[] = [];
    collect(req.body, found, 0);
    if (found.length === 0) return next.handle();
    // O pedido continua DEPOIS do envio para o R2, num callback de promessa: sem isto perdia o
    // contexto da sessão (AsyncLocalStorage) e o controlador respondia «Esta operação exige
    // uma sessão de empresa» em qualquer gravação com imagem. bind() guarda o contexto de agora.
    const go = AsyncResource.bind(() => next.handle());
    return from(this.offload(found)).pipe(switchMap(() => go()));
  }

  private async offload(found: { holder: Record<string, unknown> | unknown[]; key: string | number; value: string }[]) {
    if (!(await this.r2.enabled())) return;
    // 4 de cada vez: rápido sem martelar o R2.
    const list = found.slice(0, MAX_FILES);
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async (f) => {
        const url = await this.r2.upload(f.value).catch(() => null);
        if (url) (f.holder as Record<string | number, unknown>)[f.key] = url;
      }));
    }
    if (found.length > MAX_FILES) this.logger.warn(`Pedido com ${found.length} ficheiros: só os primeiros ${MAX_FILES} foram para o R2.`);
  }
}

function collect(v: unknown, out: { holder: Record<string, unknown> | unknown[]; key: string | number; value: string }[], depth: number) {
  if (depth > 8 || out.length > MAX_FILES) return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => {
      if (typeof x === 'string') { if (x.length >= MIN_LEN && CANDIDATE.test(x)) out.push({ holder: v, key: i, value: x }); }
      else collect(x, out, depth + 1);
    });
    return;
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      const x = o[k];
      if (typeof x === 'string') { if (x.length >= MIN_LEN && CANDIDATE.test(x)) out.push({ holder: o, key: k, value: x }); }
      else collect(x, out, depth + 1);
    }
  }
}
