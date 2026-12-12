import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Logger, Post, Query, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'crypto';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { WaBridgeService } from './wa-bridge.service';

/** Token de verificação do webhook: WHATSAPP_VERIFY_TOKEN ou derivado da chave do servidor (estável, sem novo segredo). */
export function waVerifyToken(): string {
  const env = (process.env.WHATSAPP_VERIFY_TOKEN ?? '').trim();
  if (env) return env;
  const base = process.env.CONFIG_ENCRYPTION_KEY || process.env.JWT_ACCESS_SECRET || 'lps';
  return `lps-${createHmac('sha256', base).update('whatsapp-webhook').digest('hex').slice(0, 32)}`;
}

interface WaWebhookBody {
  entry?: { changes?: { value?: {
    contacts?: { wa_id?: string; profile?: { name?: string } }[];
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
  constructor(private readonly bridge: WaBridgeService) {}

  @Public()
  @SkipThrottle()
  @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string): string {
    if (mode === 'subscribe' && token && token === waVerifyToken()) return challenge;
    throw new ForbiddenException('Token de verificação inválido.');
  }

  @Public()
  @SkipThrottle()
  @Post()
  @HttpCode(200)
  receive(@Body() body: WaWebhookBody, @Headers('x-hub-signature-256') sig: string | undefined, @Req() req: { rawBody?: Buffer }): { ok: true } {
    // Assinatura da Meta (App Secret em WHATSAPP_APP_SECRET): recusa pedidos forjados.
    const secret = (process.env.WHATSAPP_APP_SECRET ?? '').trim();
    if (secret) {
      const expected = `sha256=${createHmac('sha256', secret).update(req.rawBody ?? Buffer.from(JSON.stringify(body))).digest('hex')}`;
      const a = Buffer.from(String(sig ?? ''));
      const b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) { this.log.warn('Webhook WhatsApp com assinatura inválida — ignorado.'); return { ok: true }; }
    }
    for (const e of body?.entry ?? []) {
      for (const ch of e.changes ?? []) {
        const v = ch.value;
        const names = new Map((v?.contacts ?? []).map((c) => [c.wa_id ?? '', c.profile?.name ?? '']));
        for (const m of v?.messages ?? []) {
          const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title
            ?? m.image?.caption ?? m.document?.caption
            ?? (m.type && m.type !== 'text' ? `[${m.type === 'image' ? 'imagem' : m.type === 'audio' ? 'áudio' : m.type === 'document' ? `documento${m.document?.filename ? `: ${m.document.filename}` : ''}` : m.type} enviado pelo WhatsApp — veja no telemóvel]` : '');
          if (!m.from || !m.id || !text) continue;
          // Responde já à Meta (200) e trata a mensagem em segundo plano.
          void this.bridge.ingest({ from: m.from, text, wamid: m.id, contextId: m.context?.id ?? null, profileName: names.get(m.from) ?? null })
            .catch((err) => this.log.warn(`WhatsApp recebido: ${(err as Error).message}`));
        }
      }
    }
    return { ok: true };
  }

  /** Para o Super Admin configurar o webhook na Meta. */
  @Get('setup')
  @Roles(Role.SUPER_ADMIN)
  setup(): { url: string; verifyToken: string; signed: boolean } {
    const api = (process.env.PUBLIC_API_URL || 'https://ndombaxi-api-bwwr.onrender.com').replace(/\/+$/, '');
    return { url: `${api}/webhooks/whatsapp`, verifyToken: waVerifyToken(), signed: !!(process.env.WHATSAPP_APP_SECRET ?? '').trim() };
  }
}
