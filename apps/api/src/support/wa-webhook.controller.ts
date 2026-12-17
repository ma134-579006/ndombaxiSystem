import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, InternalServerErrorException, Logger, Post, Query, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'crypto';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { WaBridgeService } from './wa-bridge.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';

const appSecret = (): string => (process.env.WHATSAPP_APP_SECRET ?? '').trim();

interface WaWebhookBody {
  entry?: { changes?: { value?: {
    contacts?: { wa_id?: string; profile?: { name?: string } }[];
    statuses?: { id?: string; status?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }[];
    messages?: { from?: string; id?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; context?: { id?: string }; image?: { caption?: string }; document?: { caption?: string; filename?: string } }[];
  } }[] }[];
}

/**
 * Webhook do WhatsApp (Meta Cloud API): mensagens recebidas no número da plataforma.
 * Configurar na Meta → WhatsApp → Configuração → Webhook: URL `…/webhooks/whatsapp`, token de
 * verificação (Super Admin → Integrações → WhatsApp mostra os dois) e subscrever «messages».
 */
@ApiExcludeController()
@Controller('webhooks/whatsapp')
export class WaWebhookController {
  private readonly log = new Logger(WaWebhookController.name);
  constructor(private readonly bridge: WaBridgeService, private readonly fanout: NotifyFanoutService) {}

  @Public()
  @SkipThrottle()
  @Get()
  async verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string): Promise<string> {
    const expected = Buffer.from(await this.bridge.verifyToken());
    const got = Buffer.from(String(token ?? ''));
    if (mode === 'subscribe' && got.length === expected.length && timingSafeEqual(got, expected)) return challenge;
    throw new ForbiddenException('Token de verificação inválido.');
  }

  @Public()
  @SkipThrottle()
  @Post()
  @HttpCode(200)
  async receive(@Body() body: WaWebhookBody, @Headers('x-hub-signature-256') sig: string | undefined, @Req() req: { rawBody?: Buffer }): Promise<{ ok: true }> {
    // Assinatura da Meta (App Secret em WHATSAPP_APP_SECRET) é obrigatória: sem segredo
    // configurado ou com assinatura inválida o pedido é ignorado (falha fechada).
    const secret = appSecret();
    if (!secret || !req.rawBody) { this.log.warn('Webhook WhatsApp ignorado: falta WHATSAPP_APP_SECRET no servidor.'); return { ok: true }; }
    const expected = `sha256=${createHmac('sha256', secret).update(req.rawBody).digest('hex')}`;
    const a = Buffer.from(String(sig ?? ''));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) { this.log.warn('Webhook WhatsApp com assinatura inválida — ignorado.'); return { ok: true }; }
    for (const e of body?.entry ?? []) {
      for (const ch of e.changes ?? []) {
        const v = ch.value;
        // Estado das mensagens enviadas (entregue, lida, falhou) — a recuperação mostra-o ao utilizador.
        for (const st of v?.statuses ?? []) {
          if (st.id && st.status) await this.fanout.waStatusUpdate(st.id, st.status, st.errors?.[0] ?? null);
        }
        const names = new Map((v?.contacts ?? []).map((c) => [c.wa_id ?? '', c.profile?.name ?? '']));
        for (const m of v?.messages ?? []) {
          const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title
            ?? m.image?.caption ?? m.document?.caption
            ?? (m.type && m.type !== 'text' ? `[${m.type === 'image' ? 'imagem' : m.type === 'audio' ? 'áudio' : m.type === 'document' ? `documento${m.document?.filename ? `: ${m.document.filename}` : ''}` : m.type} enviado pelo WhatsApp — veja no telemóvel]` : '');
          if (!m.from || !m.id || !text) continue;
          // Trata uma a uma e só responde 200 no fim: se falhar, devolve erro e a Meta repete
          // (o wamid é libertado na falha, por isso a repetição volta a ser tratada).
          try { await this.bridge.ingest({ from: m.from, text, wamid: m.id, contextId: m.context?.id ?? null, profileName: names.get(m.from) ?? null }); }
          catch (err) { this.log.warn(`WhatsApp recebido: ${(err as Error).message}`); throw new InternalServerErrorException('Falha temporária — a Meta volta a tentar.'); }
        }
      }
    }
    return { ok: true };
  }

  /** Para o Super Admin configurar o webhook na Meta. */
  @Get('setup')
  @Roles(Role.SUPER_ADMIN)
  async setup(): Promise<{ url: string; verifyToken: string; signed: boolean }> {
    const api = (process.env.PUBLIC_API_URL || 'https://ndombaxi-api-bwwr.onrender.com').replace(/\/+$/, '');
    return { url: `${api}/webhooks/whatsapp`, verifyToken: await this.bridge.verifyToken(), signed: !!appSecret() };
  }
}
