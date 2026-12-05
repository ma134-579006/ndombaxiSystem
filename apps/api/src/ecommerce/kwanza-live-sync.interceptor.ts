import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { KwanzaService } from './kwanza.service';

/** Gravações que podem mudar o que o marketplace mostra (produto, preço, imagens, stock, categorias…). */
const AFFECTS = /\/(products?|stock|inventory|catalog|categor|sync|promotions?|prices?|purchas|imports?|migration|store-settings|storefront)(\/|$|\?)/i;
/** Rotas do próprio Kwanza já sincronizam sozinhas. */
const SELF = /\/(ecommerce\/)?kwanza(\/|$)/i;

/**
 * LPS KWANZA EM TEMPO REAL: depois de a equipa de uma empresa gravar produtos (no painel,
 * no caixa ou pela sincronização offline), o marketplace e as publicações dos associados
 * dessa empresa são atualizados ~2 s depois — preço, imagens, descrição, stock.
 */
@Injectable()
export class KwanzaLiveSyncInterceptor implements NestInterceptor {
  constructor(private readonly k: KwanzaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const m = req.method.toUpperCase();
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next.handle();
    const schema = (req.user as { tenantSchema?: string } | undefined)?.tenantSchema;
    const path = req.path || req.url || '';
    if (!schema || SELF.test(path) || !AFFECTS.test(path)) return next.handle();
    return next.handle().pipe(tap(() => this.k.scheduleSyncBySchema(schema)));
  }
}
