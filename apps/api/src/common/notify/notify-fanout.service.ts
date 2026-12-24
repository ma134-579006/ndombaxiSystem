import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PHONE9_SQL } from '../phone';
import { richText, type RichDetails } from '../mail/mail-template';
import { assertValidSchemaName } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { IntegrationsService } from '../../integrations/integrations.service';
import { SmsService, type SmsKind } from '../../integrations/sms.service';
import { ROLE_LEVEL, Role } from '../../rbac/roles.enum';

/** Endereço do painel nas mensagens (o link leva o utilizador à página certa depois de entrar). */
const PANEL_URL = (process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/$/, '');
/** A mesma notificação ao mesmo utilizador só sai uma vez em 10 min (evita rajadas). */
const DEDUPE_MS = 10 * 60_000;
/** No máximo 30 envios por utilizador por hora em cada canal (protege a conta de email/WhatsApp). */
const PER_HOUR = 30;
/** Imagem dos avisos no WhatsApp quando a empresa não tem logótipo: o do LPS Vendas (PNG público). */
const LPS_LOGO = process.env.LPS_LOGO_URL || 'https://admin.lpsvendas.com.de/logo.png';
const API_PUBLIC = (process.env.PUBLIC_API_URL || 'https://ndombaxi-api-bwwr.onrender.com').replace(/\/+$/, '');

/**
 * URL pública do logótipo para o WhatsApp (a Meta só aceita JPEG/PNG por https):
 * https direto, ou o logótipo guardado no painel servido pela API; senão o do LPS Vendas.
 */
export function waLogoUrl(logo: string | null | undefined, code: string | null, active: boolean): string {
  const l = (logo ?? '').trim();
  if (/^https:\/\/\S+\.(png|jpe?g)(\?\S*)?$/i.test(l)) return l;
  if (code && active && /^data:image\/(png|jpe?g);/i.test(l)) return `${API_PUBLIC}/kwanza/media/c/${encodeURIComponent(code)}`;
  return LPS_LOGO;
}

export interface FanoutMessage {
  title: string; body?: string | null; section?: string | null;
  /** Registo concreto a abrir (ex.: id da encomenda) — o link leva diretamente a ele. */
  ref?: string | null;
  /** Detalhes ricos (cliente, produtos com imagem/quantidade/preço, totais). */
  rich?: RichDetails | null;
  /** Chave de deduplicação própria (ex.: id da mensagem). */ dedupeKey?: string;
  /**
   * Conversa que se pode responder no WhatsApp: a resposta (citando a mensagem) volta ao sistema
   * e segue para a outra pessoa. O texto completo vai na mensagem.
   */
  reply?: WaReplyTarget | null;
  /** Notificação do telemóvel/computador: «mensagem» (chat) ou «notificação» (o resto). */
  push?: 'message' | 'notification';
  /** Avisos importantes (vendas, saques): vão sempre também por SMS, como as encomendas. */
  smsAlways?: boolean;
  /** Telefone de quem escreveu: nunca recebe de volta a própria mensagem (equipa que também é cliente/associado). */
  exceptPhone?: string | null;
}
/** Para onde volta uma resposta dada no WhatsApp (ver `onReply`). */
export interface WaReplyTarget { kind: string; schema: string | null; target: string }
export interface WaReplyLink extends WaReplyTarget { userId: string | null; phone: string }
export type WaReplyHandler = (r: { text: string; link: WaReplyLink }) => Promise<void>;
/** Push (Web Push / app): quem recebe. */
export interface PushAudience { audience: 'staff' | 'associate' | 'platform'; schema?: string | null; userId: string }
export type PushSender = (to: PushAudience, kind: 'message' | 'notification', url: string) => void;
/** Produto do catálogo do LPS Kwanza (o que o cliente vê no site). */
export interface ShopItem { name: string; price: number; oldPrice: number | null; company: string; inStock: boolean; url: string; image: string | null; category: string | null; /** Só tem a palavra procurada no nome: é outra coisa («Sabonete de chocolate»). */ other?: boolean }
export interface ShopCompany { name: string; code: string; products: number; categories: string[]; url: string }
export interface ShopOrder { number: string; company: string; status: string; total: number | null; at: Date; url: string }
/** Catálogo registado pelo módulo do LPS Kwanza (evita dependências circulares entre módulos). */
export interface ShopCatalog {
  products(query: string, limit: number): Promise<ShopItem[]>;
  news(limit: number): Promise<ShopItem[]>;
  promos(limit: number): Promise<ShopItem[]>;
  companies(query: string, limit: number): Promise<ShopCompany[]>;
  orders(phone: string, limit: number): Promise<ShopOrder[]>;
}
/** Frase para quem pode responder no WhatsApp. */
/** Respostas aceites sem citação (o destinatário é o cliente/associado, não a equipa). */
export const UNCITED_KINDS = ['ORDER_BUYER', 'CCHAT_C', 'KW_AS'];
/** Ligações enviadas a quem trabalha no sistema (equipa da empresa ou admin da plataforma). */
export const STAFF_KINDS = ['ORDER', 'CCHAT', 'KW_CO', 'KW_PL', 'SEC'];
export const WA_REPLY_HINT = '↩ Responda a esta mensagem para responder.';
interface WaSend { id: string | null; error: string | null; code?: number }
interface WaTpl { name: string; logo: string; lang: string }
export type WaTracked = { status: 'ACCEPTED'; track: string; error?: undefined } | { status: 'FAILED'; error: string; track?: undefined };

/** Motivo de recusa/falha da Meta em português (códigos da Cloud API). */
export function waErrorText(code: number | undefined, fallback: string): string {
  switch (code) {
    case 131047: return 'A pessoa não escreveu ao número nas últimas 24 h e o modelo de mensagem ainda não está aprovado na Meta.';
    case 131026: return 'Este número não tem WhatsApp ou não pode receber mensagens.';
    case 131042: return 'Falta o método de pagamento na conta WhatsApp da Meta.';
    case 131049: return 'A Meta não entregou para proteger o destinatário (limite de mensagens de marketing). Tente mais tarde.';
    case 130472: return 'A Meta não entrega mensagens de marketing a este número neste momento.';
    case 131056: return 'Demasiadas mensagens para este número em pouco tempo. Tente daqui a alguns minutos.';
    case 132001: return 'O modelo de mensagem não existe ou ainda não foi aprovado na Meta.';
    case 132000: case 132012: return 'Os dados do modelo de mensagem não correspondem ao modelo aprovado na Meta.';
    case 190: return 'O token da Meta é inválido ou expirou (Super Admin → Integrações → WhatsApp).';
    case 100: return `Pedido inválido para a Meta: ${fallback}`;
    case 131030: return 'O número de destino não está autorizado (conta da Meta ainda em teste).';
    case 368: case 131031: return 'A conta WhatsApp foi restringida pela Meta.';
    default: return fallback.slice(0, 300);
  }
}

interface Recipient { id: string; name: string; email: string | null; phone: string | null; notify_email: boolean; notify_whatsapp: boolean }

/**
 * Mensagem de WhatsApp com aspeto profissional (texto livre, sem modelo da Meta):
 *   *LPS Vendas · Empresa*
 *   ━━━━━━━━━━
 *   *Título*
 *   ▸ Ver no painel: link
 *   _Mensagem automática — não responda._
 */
export function waText(empresa: string, msg: string, link: string, replyable = false): string {
  const head = empresa && empresa !== 'LPS Vendas' ? `*LPS Vendas · ${empresa}*` : '*LPS Vendas*';
  const body = msg.trim().replace(/\n{3,}/g, '\n\n');
  return [head, '━━━━━━━━━━━━', `*${body.split('\n')[0]}*${body.includes('\n') ? `\n${body.split('\n').slice(1).join('\n')}` : ''}`,
    link ? `\n▸ Ver no painel:\n${link}` : '', (replyable ? '\n_Pode responder aqui mesmo: a resposta chega à conversa._' : '\n_Mensagem automática do LPS Vendas — abra o link para responder._')].filter(Boolean).join('\n');
}

/** O mesmo número (com ou sem indicativo)? */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = waNumber(a); const y = waNumber(b);
  return !!x && x === y;
}

/** Número angolano/internacional → formato da Meta (só dígitos, com indicativo). */
export function waNumber(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D+/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('9')) d = `244${d}`; // telemóvel angolano sem indicativo
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/**
 * NOTIFICAÇÕES POR EMAIL E WHATSAPP — tudo o que cai no painel (sino) e as mensagens da equipa
 * chega também ao email e ao WhatsApp de cada utilizador que tem PERMISSÃO para o ver.
 *   • Email: SMTP do Super Admin (MailService). Sem SMTP, não envia (fica no log).
 *   • WhatsApp: Meta Cloud API (Super Admin → Integrações → WhatsApp). Mensagens iniciadas pela
 *     empresa exigem um MODELO aprovado pela Meta (campo «Modelo»); sem modelo só chegam a quem
 *     falou com o número nas últimas 24 h.
 * OBRIGATÓRIO: cada notificação vai SEMPRE pelos dois canais (email e WhatsApp), mesmo sem ninguém
 * com sessão aberta (é o servidor que envia). Nunca bloqueia nem falha o pedido original.
 */
@Injectable()
export class NotifyFanoutService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(NotifyFanoutService.name);
  private readonly recent = new Map<string, number>();
  private readonly hourly = new Map<string, { at: number; n: number }>();
  private readonly companyName = new Map<string, string>();

  constructor(private readonly prisma: PrismaService, private readonly mail: MailService, private readonly integrations: IntegrationsService, private readonly sms: SmsService) {}

  /** SMS direto para o número, pelo chip da empresa (melhor esforço: nunca rebenta quem chama). */
  smsReady(): Promise<boolean> { return this.sms.ready().catch(() => false); }
  smsTo(phone: string | null | undefined, text: string, kind: SmsKind, waSent = false): Promise<boolean> {
    return this.sms.send(phone, text, kind, waSent).catch((e) => { this.log.warn(`SMS: ${(e as Error).message}`); return false; });
  }

  // ── Lembrete «adicione o seu telemóvel» (obrigatório) ──
  // O SERVIDOR envia (não depende de ninguém ter o painel aberto): de 6 em 6 horas procura
  // utilizadores ativos sem telemóvel válido e manda um email a cada um, no máximo a cada 3 dias,
  // até o número ser guardado no perfil.
  private nudgeTimer: NodeJS.Timeout | null = null;
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    // Chat da equipa ↔ WhatsApp: cada mensagem enviada fica ligada à conversa (para a resposta voltar).
    void this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.wa_staff_threads (
        wamid TEXT PRIMARY KEY,
        schema_name TEXT NOT NULL,
        user_id UUID NOT NULL,
        peer_id UUID NOT NULL,
        phone TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).then(() => this.prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS wa_staff_threads_phone_idx ON public.wa_staff_threads (phone, created_at DESC)`))
      .catch((e) => this.log.warn(`wa_staff_threads: ${(e as Error).message}`));
    // Respostas no WhatsApp a avisos de encomendas, chats de clientes e do LPS Kwanza.
    void this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.wa_reply_links (
        wamid TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        schema_name TEXT,
        target TEXT NOT NULL,
        user_id TEXT,
        phone TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).then(() => this.prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS wa_reply_links_phone_idx ON public.wa_reply_links (phone, created_at DESC)`))
      // uncited: a equipa pode responder sem citar (só mensagens de clientes; nunca avisos do sistema).
      .then(() => this.prisma.$executeRawUnsafe(`ALTER TABLE public.wa_reply_links ADD COLUMN IF NOT EXISTS uncited BOOLEAN NOT NULL DEFAULT false`))
      .then(() => this.prisma.$executeRawUnsafe(`DELETE FROM public.wa_reply_links WHERE created_at < now() - interval '30 days'`))
      .catch((e) => this.log.warn(`wa_reply_links: ${(e as Error).message}`));
    // Contactos WhatsApp dos clientes (compras do LPS Kwanza + mensagens recebidas) e consentimento.
    void this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.wa_contacts (
        phone TEXT PRIMARY KEY,
        name TEXT,
        source TEXT NOT NULL DEFAULT 'whatsapp',
        first_order_at TIMESTAMPTZ,
        last_inbound_at TIMESTAMPTZ,
        opt_in BOOLEAN,
        opt_in_at TIMESTAMPTZ,
        opt_out_at TIMESTAMPTZ,
        followup_sent_at TIMESTAMPTZ,
        last_news_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).then(() => this.prisma.$executeRawUnsafe(`
        INSERT INTO public.wa_contacts (phone, source, first_order_at)
        SELECT '244' || right(regexp_replace(phone, '\\D', '', 'g'), 9), 'kwanza_order', MIN("createdAt")
        FROM nexus_public."kwanza_orders" WHERE right(regexp_replace(phone, '\\D', '', 'g'), 9) ~ '^9[0-9]{8}$'
        GROUP BY 1 ON CONFLICT (phone) DO UPDATE SET first_order_at = COALESCE(public.wa_contacts.first_order_at, EXCLUDED.first_order_at)`))
      .catch((e) => this.log.warn(`wa_contacts: ${(e as Error).message}`));
    // Estado de entrega das mensagens seguidas (recuperação de senha/PIN), atualizado pelo webhook.
    void this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.wa_status (
        wamid TEXT PRIMARY KEY,
        track TEXT UNIQUE,
        status TEXT NOT NULL,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).then(() => this.prisma.$executeRawUnsafe(`DELETE FROM public.wa_status WHERE created_at < now() - interval '7 days'`))
      .catch((e) => this.log.warn(`wa_status: ${(e as Error).message}`));
    const run = () => {
      void this.nudgeMissingPhones().catch((e) => this.log.warn(`lembrete telemóvel: ${(e as Error).message}`));
      void this.prisma.$executeRawUnsafe(`DELETE FROM public.wa_reply_links WHERE created_at < now() - interval '30 days'`).catch(() => undefined);
      // Estados de entrega com mais de 7 dias já não servem a ninguém.
      void this.prisma.$executeRawUnsafe(`DELETE FROM public.wa_status WHERE created_at < now() - interval '7 days'`).catch(() => undefined);
    };
    this.nudgeTimer = setInterval(run, 6 * 3600_000);
    setTimeout(run, 3 * 60_000).unref?.();
    this.nudgeTimer.unref?.();
  }
  onModuleDestroy(): void { if (this.nudgeTimer) clearInterval(this.nudgeTimer); }

  async nudgeMissingPhones(): Promise<number> {
    if (!(await this.mail.isEnabled())) return 0;
    const companies = await this.prisma.company.findMany({ where: { status: { notIn: ['SUSPENDED', 'CANCELLED'] } }, select: { schemaName: true, name: true } });
    let sent = 0;
    for (const c of companies) {
      try { assertValidSchemaName(c.schemaName); } catch { continue; }
      const rows = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$queryRaw<{ id: string; name: string; email: string }[]>(Prisma.sql`
        SELECT id::text AS id, name, email FROM users
        WHERE is_active = TRUE AND email IS NOT NULL
          AND ${Prisma.raw(PHONE9_SQL)} !~ '^9[0-9]{8}$'
          AND (phone_nudged_at IS NULL OR phone_nudged_at < now() - interval '3 days')
        LIMIT 200`)).catch(() => [] as { id: string; name: string; email: string }[]);
      for (const u of rows) {
        // Reserva atómica: com várias réplicas da API só uma envia este lembrete.
        const claimed = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET phone_nudged_at = now()
          WHERE id = ${u.id}::uuid AND (phone_nudged_at IS NULL OR phone_nudged_at < now() - interval '3 days')`)).catch(() => 0);
        if (!claimed) continue;
        const link = `${PANEL_URL}/?s=profile&telemovel=1`;
        const text = `Olá ${u.name},\n\nFalta o seu número de telemóvel na conta da ${c.name} no LPS Vendas — é obrigatório.\n\n` +
          `Com ele recebe os avisos por WhatsApp, recupera a senha ou o PIN e pode entrar com o número.\n\n` +
          `Adicione-o agora (1 minuto): ${link}\n\n— ${c.name} · LPS Vendas`;
        const ok = await this.mail.send(u.email, `${c.name}: adicione o seu número de telemóvel`, text).then(() => true, () => false);
        if (!ok) {
          // Falhou: liberta a reserva para tentar na próxima volta.
          await this.prisma.runInTenant(c.schemaName, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET phone_nudged_at = NULL WHERE id = ${u.id}::uuid`)).catch(() => undefined);
          continue;
        }
        sent++;
      }
    }
    if (sent) this.log.log(`Lembrete de telemóvel enviado a ${sent} utilizador(es).`);
    return sent;
  }

  /** Para todos os utilizadores ativos com pelo menos este papel (ex.: notificações do painel = gerente de loja). */
  toRole(schema: string, minRole: Role, m: FanoutMessage): void {
    const roles = (Object.keys(ROLE_LEVEL) as Role[]).filter((r) => ROLE_LEVEL[r] <= ROLE_LEVEL[minRole] && r !== Role.SUPER_ADMIN);
    void this.recipients(schema, Prisma.sql`role IN (${Prisma.join(roles)})`).then((rs) => this.deliver(schema, rs, m)).catch((e) => this.log.warn(`notify(role): ${(e as Error).message}`));
  }

  /** Para um utilizador (ex.: mensagem da equipa para ele). */
  toUser(schema: string, userId: string, m: FanoutMessage): void {
    void this.recipients(schema, Prisma.sql`id = ${userId}::uuid`).then((rs) => this.deliver(schema, rs, m)).catch((e) => this.log.warn(`notify(user): ${(e as Error).message}`));
  }

  /**
   * Chat da equipa: a mensagem chega ao e-mail e ao WhatsApp do colega, COM o texto, e ele pode
   * responder no próprio WhatsApp (a resposta entra no chat do painel — ver `staffReplyFromWa`).
   */
  async staffChat(schema: string, sender: { id: string; name: string }, recipientId: string, text: string): Promise<void> {
    assertValidSchemaName(schema);
    const rs = await this.recipients(schema, Prisma.sql`id = ${recipientId}::uuid`).catch(() => [] as Recipient[]);
    const r = rs[0];
    if (!r) return;
    const empresa = await this.company(schema);
    const link = `${PANEL_URL}/?s=chat&ref=${encodeURIComponent(sender.id)}`;
    this.pushTo({ audience: 'staff', schema, userId: recipientId }, 'message', link);
    const mk = `${r.id}|mail|staff|${sender.id}`;
    // Respeita as preferências do perfil (avisos por e-mail / WhatsApp).
    if (r.notify_email && r.email && this.allow(mk)) {
      const ok = await this.mail.sendRich(r.email, `${empresa}: Nova mensagem de ${sender.name}`, {
        greeting: `Olá ${r.name},`, intro: `${sender.name} enviou-lhe uma mensagem no chat da equipa:`,
        rich: { details: [['De', sender.name], ['Mensagem', text.slice(0, 600)]] },
        link, cta: 'Responder no chat', signature: `${empresa} · LPS Vendas`,
      }).then(() => true, (e) => { this.log.warn(`chat da equipa — e-mail: ${(e as Error).message}`); return false; });
      if (ok) this.mark(mk); // e-mail: no máx. 1 por remetente a cada 10 min (o WhatsApp leva todas)
    }
    if (!r.phone || !r.notify_whatsapp) return;
    const id = await this.waConverse(r.phone, empresa, `Mensagem de ${sender.name}\n\n${text.slice(0, 1500)}\n\nResponda aqui para responder a ${sender.name.split(' ')[0]}, ou abra o chat:`, link);
    if (!id) void this.smsTo(r.phone, `${empresa}: mensagem de ${sender.name}: ${text.slice(0, 160)}`, 'other');
    const to = waNumber(r.phone);
    if (id && id !== 'ok' && to) {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.wa_staff_threads (wamid, schema_name, user_id, peer_id, phone) VALUES (${id}, ${schema}, ${recipientId}::uuid, ${sender.id}::uuid, ${to})
        ON CONFLICT (wamid) DO NOTHING`).catch(() => undefined);
    }
  }

  /**
   * Resposta recebida no WhatsApp a uma mensagem do chat da equipa. Devolve true se tratou
   * (citação de uma mensagem do chat, ou o último chat da equipa deste número nas 24 h).
   */
  async staffReplyFromWa(phone: string, text: string, contextId: string | null): Promise<boolean> {
    const rows = contextId
      ? await this.prisma.$queryRaw<{ schema_name: string; user_id: string; peer_id: string }[]>(Prisma.sql`
          SELECT schema_name, user_id::text AS user_id, peer_id::text AS peer_id FROM public.wa_staff_threads WHERE wamid = ${contextId}`).catch(() => [])
      : await this.prisma.$queryRaw<{ schema_name: string; user_id: string; peer_id: string }[]>(Prisma.sql`
          SELECT schema_name, user_id::text AS user_id, peer_id::text AS peer_id FROM public.wa_staff_threads
          WHERE phone = ${phone} AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1`).catch(() => []);
    const th = rows[0];
    if (!th) return false;
    assertValidSchemaName(th.schema_name);
    const me = await this.prisma.runInTenant(th.schema_name, (tx) => tx.$queryRaw<{ name: string; role: string }[]>(
      Prisma.sql`SELECT name, role::text AS role FROM users WHERE id = ${th.user_id}::uuid AND is_active = TRUE`)).catch(() => []);
    if (!me[0]) return false;
    const body = text.trim().slice(0, 2000);
    await this.prisma.runInTenant(th.schema_name, (tx) => tx.$executeRaw(Prisma.sql`
      INSERT INTO staff_messages (sender_id, recipient_id, sender_name, sender_role, body)
      VALUES (${th.user_id}::uuid, ${th.peer_id}::uuid, ${me[0].name}, ${me[0].role}, ${body})`));
    // E segue para o colega (e-mail + WhatsApp), como qualquer mensagem do chat.
    await this.staffChat(th.schema_name, { id: th.user_id, name: me[0].name }, th.peer_id, body);
    return true;
  }

  // ── Respostas pelo WhatsApp → sistema ─────────────────────
  private readonly replyHandlers = new Map<string, WaReplyHandler>();
  /** Cada módulo regista o que fazer com as respostas do seu tipo (ex.: ORDER, KW_AS). */
  onReply(kind: string, h: WaReplyHandler): void { this.replyHandlers.set(kind, h); }

  /** Liga a mensagem enviada (wamid) à conversa, para a resposta citada voltar ao sítio certo. */
  async waLink(wamid: string | null, phone: string | null | undefined, l: WaReplyTarget & { userId?: string | null; uncited?: boolean }): Promise<void> {
    const to = waNumber(phone);
    if (!wamid || wamid === 'ok' || !to) return;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.wa_reply_links (wamid, kind, schema_name, target, user_id, phone, uncited)
      VALUES (${wamid}, ${l.kind}, ${l.schema ?? null}, ${l.target}, ${l.userId ?? null}, ${to}, ${!!l.uncited})
      ON CONFLICT (wamid) DO NOTHING`).catch(() => undefined);
  }

  /** Conversa por WhatsApp com ligação de resposta (texto livre nas 24 h, senão o modelo aprovado). */
  async converse(phone: string | null | undefined, empresa: string, text: string, link: string, reply: WaReplyTarget & { userId?: string | null; uncited?: boolean }): Promise<boolean> {
    const id = await this.waConverse(phone, empresa, `${text}\n\n${WA_REPLY_HINT}`, link);
    await this.waLink(id, phone, reply);
    if (!id) return this.smsTo(phone, `${empresa}: ${text.slice(0, 180)}${link ? `\n${link}` : ''}`, 'other');
    return true;
  }

  /** Conversa com a equipa (supervisor para cima, por omissão) — cada um pode responder no WhatsApp. */
  async converseToRole(schema: string, minRole: Role, text: string, path: string, reply: Omit<WaReplyTarget, 'schema'>, kind: 'message' | 'notification' = 'message', exceptPhone: string | null = null): Promise<void> {
    assertValidSchemaName(schema);
    const roles = (Object.keys(ROLE_LEVEL) as Role[]).filter((r) => ROLE_LEVEL[r] <= ROLE_LEVEL[minRole] && r !== Role.SUPER_ADMIN);
    const rs = await this.recipients(schema, Prisma.sql`role IN (${Prisma.join(roles)})`).catch(() => [] as Recipient[]);
    const empresa = await this.company(schema);
    const link = `${PANEL_URL}/${path}`;
    // No máximo 15 avisos por WhatsApp por conversa e por hora (rajadas de mensagens de um cliente
    // não esgotam a conta da Meta); a notificação do aparelho e o painel continuam a recebê-las.
    // E no máximo 120 por empresa e por hora, somando todas as conversas.
    const hk = `conv|${schema}|${reply.kind}|${reply.target}`;
    const hc = `conv|${schema}`;
    const wa = !this.overLimit(hk, 8) && !this.overLimit(hc, 120);
    if (wa) { this.bump(hk); this.bump(hc); }
    for (const r of rs) {
      this.pushTo({ audience: 'staff', schema, userId: r.id }, kind, link);
      if (exceptPhone && samePhone(r.phone, exceptPhone)) continue; // sem cópia no WhatsApp para quem escreveu
      // Só as mensagens dos clientes aceitam resposta sem citar; os avisos exigem citação.
      if (wa && r.phone && r.notify_whatsapp) await this.converse(r.phone, empresa, text, link, { ...reply, schema, userId: r.id, uncited: kind === 'message' }).catch(() => false);
    }
  }

  /** Super Admin (números de Integrações → WhatsApp): conversa com resposta. */
  async converseToAdmins(text: string, link: string, reply: WaReplyTarget, exceptPhone: string | null = null, empresa = 'LPS Kwanza'): Promise<void> {
    this.pushTo({ audience: 'platform', userId: 'super' }, 'message', link);
    const hk = `conv|platform|${reply.kind}|${reply.target}`;
    if (this.overLimit(hk, 8) || this.overLimit('conv|platform', 120)) return;
    this.bump(hk); this.bump('conv|platform');
    for (const n of await this.waAdminNumbers()) if (!samePhone(n, exceptPhone)) await this.converse(n, empresa, text, link, reply).catch(() => false);
  }

  /**
   * Mensagem recebida no WhatsApp que responde a uma conversa ligada (encomenda, cliente,
   * LPS Kwanza). Com citação: a ligação exata (e só de quem a recebeu). Sem citação: a última
   * ligação deste número nas 24 h, se for mais recente do que as do chat do site e da equipa.
   */
  async routeReply(phone: string, text: string, contextId: string | null): Promise<boolean> {
    type Row = { kind: string; schema_name: string | null; target: string; user_id: string | null; phone: string; created_at: Date };
    let row: Row | undefined;
    if (contextId) {
      row = (await this.prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT kind, schema_name, target, user_id, phone, created_at FROM public.wa_reply_links WHERE wamid = ${contextId} AND phone = ${phone}`).catch(() => []))[0];
      // Citou uma mensagem sem ligação (ex.: um aviso antigo) que também não é do chat da equipa:
      // trata como resposta sem citação.
      if (!row) {
        const staffChat = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
          SELECT 1 AS n FROM public.wa_staff_threads WHERE wamid = ${contextId} LIMIT 1`).catch(() => [{ n: 1 }]);
        if (staffChat.length) return false;
        contextId = null;
      }
    }
    if (!contextId && !row) {
      // Sem citação: primeiro as conversas do CLIENTE/ASSOCIADO (uma pessoa, uma conversa). A equipa,
      // que fala com muitos, só segue sem citar se tiver UMA conversa aberta nas últimas 24 h; com
      // várias, pede para citar a mensagem certa (uma mensagem solta nunca adivinha o destinatário).
      row = (await this.prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT kind, schema_name, target, user_id, phone, created_at FROM public.wa_reply_links
        WHERE phone = ${phone} AND kind IN (${Prisma.join(UNCITED_KINDS)}) AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1`).catch(() => []))[0];
      let several = false;
      if (!row) {
        const staff = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
          SELECT * FROM (
            SELECT DISTINCT ON (kind, schema_name, target) kind, schema_name, target, user_id, phone, created_at FROM public.wa_reply_links
            WHERE phone = ${phone} AND kind NOT IN (${Prisma.join(UNCITED_KINDS)}) AND uncited AND created_at > now() - interval '24 hours'
            ORDER BY kind, schema_name, target, created_at DESC) x
          ORDER BY created_at DESC LIMIT 2`).catch(() => [] as Row[]);
        row = staff[0];
        several = staff.length > 1;
      }
      if (row) {
        // O chat do site e o chat da equipa mais recentes têm prioridade (seguem os seus caminhos).
        const other = await this.prisma.$queryRaw<{ at: Date | null }[]>(Prisma.sql`
          SELECT GREATEST(
            (SELECT MAX(created_at) FROM public.wa_threads WHERE phone = ${phone}),
            (SELECT MAX(created_at) FROM public.wa_staff_threads WHERE phone = ${phone})) AS at`).catch(() => []);
        if (other[0]?.at && other[0].at > row.created_at) return false;
      }
      if (several) {
        // A mensagem não é entregue a ninguém (nunca se adivinha o destinatário): quem escreveu recebe
        // sempre o pedido para citar a mensagem certa e reenviar.
        await this.waConverse(phone, 'LPS Vendas', 'Tem várias conversas abertas. Para responder à pessoa certa, deslize para a direita na mensagem dela (Responder) e escreva a resposta.').catch(() => null);
        return true;
      }
    }
    if (!row) return false;
    const h = this.replyHandlers.get(row.kind);
    if (!h) return false;
    try {
      await h({ text: text.trim().slice(0, 2000), link: { kind: row.kind, schema: row.schema_name, target: row.target, userId: row.user_id, phone: row.phone } });
    } catch (e) {
      // Recusa definitiva (encomenda anulada, conversa fechada…): avisa quem escreveu e não deixa
      // a Meta repetir. Falhas temporárias (base de dados) sobem para a Meta tentar de novo.
      const status = (e as { getStatus?: () => number }).getStatus?.() ?? 500;
      if (status >= 500) throw e;
      this.log.warn(`resposta pelo WhatsApp recusada (${row.kind}): ${(e as Error).message}`);
      await this.waConverse(phone, 'LPS Vendas', `Não foi possível entregar a sua resposta: ${(e as Error).message}`).catch(() => null);
    }
    return true;
  }

  /**
   * Este número é de alguém da equipa de uma empresa (utilizador do sistema) e não de um cliente?
   * Serve para não mandar a resposta automática de boas-vindas a quem trabalha no sistema.
   */
  private readonly staffPhoneCache = new Map<string, { at: number; v: boolean }>();
  private scanWin = { at: 0, n: 0 };
  async isSystemUser(phone: string): Promise<boolean> {
    const to = waNumber(phone);
    if (!to) return false;
    const c = this.staffPhoneCache.get(to);
    if (c && c.at > Date.now() - (c.v ? 3600_000 : 10 * 60_000)) return c.v;
    let v = (await this.waAdminNumbers()).includes(to);
    if (!v) {
      const seen = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT 1 AS n FROM public.wa_reply_links WHERE phone = ${to} AND kind IN (${Prisma.join(STAFF_KINDS)})
        UNION ALL SELECT 1 FROM public.wa_staff_threads WHERE phone = ${to} LIMIT 1`).catch(() => []);
      v = seen.length > 0;
    }
    let failed = false;
    // Remetentes desconhecidos: no máximo 60 verificações em todas as empresas por minuto.
    if (!v) {
      const now = Date.now();
      if (now - this.scanWin.at > 60_000) this.scanWin = { at: now, n: 0 };
      if (++this.scanWin.n > 60) { failed = true; if (this.scanWin.n === 61) this.log.warn('WhatsApp: mais de 60 remetentes novos por minuto — a IA não responde aos restantes neste minuto'); }
    }
    if (!v && !failed) {
      // Uma só consulta a todas as empresas ativas (nomes de esquema validados antes de entrar no SQL).
      const nine = to.slice(-9);
      const companies = await this.prisma.company.findMany({ where: { status: { notIn: ['SUSPENDED', 'CANCELLED'] } }, select: { schemaName: true } }).catch(() => null);
      const schemas = (companies ?? []).map((c) => c.schemaName).filter((n) => { try { assertValidSchemaName(n); return true; } catch { return false; } });
      if (!companies) failed = true;
      else if (schemas.length) {
        const parts = schemas.map((n) => Prisma.sql`SELECT 1 AS n FROM ${Prisma.raw(`"${n}"`)}.users WHERE is_active = TRUE AND ${Prisma.raw(PHONE9_SQL)} = ${nine}`);
        const u = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM (${Prisma.join(parts, ' UNION ALL ')}) x LIMIT 1`).catch(() => null);
        if (u === null) failed = true;
        else v = u.length > 0;
      }
    }
    // Falha a consultar ou demasiadas verificações: trata como equipa (sem respostas automáticas)
    // e não guarda (a próxima mensagem volta a verificar).
    if (failed) return true;
    if (this.staffPhoneCache.size > 5000) this.staffPhoneCache.clear();
    this.staffPhoneCache.set(to, { at: Date.now(), v });
    return v;
  }

  /**
   * Quem responde pelo WhatsApp em nome da loja tem de continuar ativo E com o cargo
   * (supervisor para cima, por omissão) — perder o cargo corta logo as respostas.
   */
  async staffMember(schema: string, userId: string | null, minRole: Role = Role.SHIFT_SUPERVISOR): Promise<{ id: string; name: string } | null> {
    if (!userId) return null;
    assertValidSchemaName(schema);
    const roles = (Object.keys(ROLE_LEVEL) as Role[]).filter((r) => ROLE_LEVEL[r] <= ROLE_LEVEL[minRole] && r !== Role.SUPER_ADMIN);
    const u = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
      SELECT id::text AS id, name FROM users WHERE id = ${userId}::uuid AND is_active = TRUE AND role IN (${Prisma.join(roles)})`)).catch(() => []);
    return u[0] ?? null;
  }

  // ── Notificações do telemóvel/computador (Web Push e apps) ──
  private pushSender: PushSender | null = null;
  setPushSender(fn: PushSender): void { this.pushSender = fn; }
  pushTo(to: PushAudience, kind: 'message' | 'notification', url: string): void {
    try { this.pushSender?.(to, kind, url); } catch { /* melhor esforço */ }
  }

  /** O WhatsApp está configurado (token + Phone Number ID)? */
  async whatsappReady(): Promise<boolean> {
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    return !!(wa?.secret && String(wa.settings?.phoneNumberId ?? '').trim());
  }

  /**
   * Códigos de confirmação por WhatsApp: a Meta exige um modelo da categoria AUTENTICAÇÃO
   * (authTemplateName, por omissão «codigo_lps»); os de marketing não servem para códigos e não
   * chegam de forma fiável a números novos. Consulta a Meta pela WABA, com cache de 10 min
   * (1 min quando a Meta não responde).
   */
  private tplApproved: { at: number; v: boolean | null; ttl: number } | null = null;
  private tplInFlight: Promise<boolean | null> | null = null;
  private authLang: string | null = null;
  /** true = aprovado, false = a Meta diz que não está aprovado, null = não se sabe (a Meta não respondeu). */
  async whatsappTemplateState(): Promise<boolean | null> {
    const c = this.tplApproved;
    if (c && Date.now() - c.at < c.ttl) return c.v;
    if (this.tplInFlight) return this.tplInFlight; // pedidos em paralelo partilham a mesma consulta
    this.tplInFlight = (async () => {
      const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
      const name = authTemplate(wa);
      const waba = String(wa?.settings?.wabaId ?? '').replace(/\D/g, '');
      if (!wa?.secret || !name || !waba) { this.tplApproved = { at: Date.now(), v: false, ttl: 60_000 }; return false; }
      try {
        const r = await fetch(`https://graph.facebook.com/v20.0/${waba}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,category,language&limit=20`, {
          headers: { authorization: `Bearer ${wa.secret}` }, signal: AbortSignal.timeout(10_000),
        });
        const j = (await r.json().catch(() => ({}))) as { data?: { name?: string; status?: string; category?: string; language?: string }[] };
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const hit = (j.data ?? []).find((t) => t.name === name && t.status === 'APPROVED' && t.category === 'AUTHENTICATION');
        const v = !!hit;
        this.authLang = hit?.language || null; // envia no idioma em que a Meta aprovou o modelo
        this.tplApproved = { at: Date.now(), v, ttl: 10 * 60_000 };
        return v;
      } catch (e) {
        this.log.warn(`Estado do modelo WhatsApp: ${(e as Error).message}`);
        const v = c ? c.v : null; // sem resposta: mantém o último estado conhecido (ou «não se sabe»)
        this.tplApproved = { at: Date.now(), v, ttl: 60_000 };
        return v;
      }
    })().finally(() => { this.tplInFlight = null; });
    return this.tplInFlight;
  }
  /** O modelo de autenticação para códigos está aprovado pela Meta? */
  async whatsappTemplateApproved(): Promise<boolean> { return (await this.whatsappTemplateState()) === true; }

  /**
   * Envia um CÓDIGO de confirmação pelo modelo de autenticação da Meta (corpo com o código e
   * botão «Copiar código»). Devolve se a Meta aceitou. No máximo 5 por número por hora.
   */
  async whatsappCode(phone: string | null | undefined, code: string): Promise<boolean> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId || !/^\d{4,8}$/.test(code)) return false;
    const hk = `wa-code|${to}`;
    if (this.overLimit(hk, 5)) { this.log.warn('Código por WhatsApp: limite de 5/h atingido para um número'); return false; }
    await this.whatsappTemplateState().catch(() => null); // garante o idioma aprovado
    const lang = this.authLang || String(wa.settings?.templateLang ?? '').trim() || 'pt_PT';
    const r = await this.sendWaDetailed(wa.secret, phoneId, {
      messaging_product: 'whatsapp', to, type: 'template',
      template: { name: authTemplate(wa), language: { code: lang }, components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ] },
    });
    if (r.id) { this.bump(hk); return true; }
    this.log.warn(`Código por WhatsApp recusado pela Meta (${r.code ?? '?'}): ${r.error ?? ''}`);
    return false;
  }

  /** Envio direto por WhatsApp (ex.: link de recuperação de senha/PIN). Devolve se a Meta aceitou. */
  async whatsappTo(phone: string | null | undefined, empresa: string, text: string): Promise<boolean> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId) return false;
    // Recuperação de senha/PIN: no máximo 3 mensagens por número por hora (evita spam e custos na Meta).
    const hk = `wa-direct|${to}`;
    if (this.overLimit(hk, 3)) { this.log.warn('Recuperação por WhatsApp: limite de 3/h atingido para um número'); return false; }
    const ok = await this.postWa(wa.secret, phoneId, to, this.tpl(wa), empresa, text, '', LPS_LOGO);
    if (ok) this.bump(hk); // só os envios aceites contam: pedidos de terceiros não esgotam o limite
    return ok;
  }

  /**
   * Conversa por WhatsApp (chat do site ↔ WhatsApp): tenta texto livre (permitido nas 24 h depois
   * de a pessoa escrever) e, se a Meta recusar por estar fora dessa janela, usa o modelo aprovado.
   * Devolve o id da mensagem (wamid), para ligar as respostas à conversa certa.
   */
  async waConverse(phone: string | null | undefined, empresa: string, text: string, link = ''): Promise<string | null> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId) return null;
    const hk = `wa-chat|${to}`;
    if (this.overLimit(hk, 60)) { this.log.warn('WhatsApp (chat): limite de 60/h atingido para um número'); return null; }
    let id = await this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: false, body: waText(empresa, text, link, true).slice(0, 4000) } });
    const template = String(wa.settings?.templateName ?? '').trim();
    if (!id && template) {
      const lang = String(wa.settings?.templateLang ?? '').trim() || 'pt_PT';
      const clean = `${text.replace(/\s+/g, ' ').slice(0, 800)}${link ? ` ${link}` : ''}`;
      id = await this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', to, type: 'template', template: { name: template, language: { code: lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: empresa.slice(0, 60) }, { type: 'text', text: clean }] }] } });
    }
    if (id) this.bump(hk);
    return id;
  }

  /** Telefone de um utilizador da empresa (para não lhe devolver a própria mensagem). */
  async userPhone(schema: string, userId: string | null | undefined): Promise<string | null> {
    if (!userId) return null;
    assertValidSchemaName(schema);
    const r = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ phone: string | null }[]>(Prisma.sql`
      SELECT phone FROM users WHERE id = ${userId}::uuid`)).catch(() => []);
    return r[0]?.phone ?? null;
  }

  /**
   * Mensagem de conversa (texto simples, como uma pessoa escreve) — só dentro da janela de 24 h
   * da Meta; nunca recorre a modelos. Devolve o id da mensagem ou null.
   */
  async waPlain(phone: string | null | undefined, text: string): Promise<string | null> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId) return null;
    const hk = `wa-chat|${to}`;
    if (this.overLimit(hk, 60)) { this.log.warn('WhatsApp (chat): limite de 60/h atingido para um número'); return null; }
    const id = await this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: true, body: text.trim().slice(0, 4000) } });
    if (id) this.bump(hk);
    return id;
  }

  /** Imagem com legenda (cartão de produto) — só dentro da janela de 24 h. */
  async waImage(phone: string | null | undefined, link: string, caption: string): Promise<string | null> {
    const to = waNumber(phone);
    if (!/^https:\/\/\S+$/i.test(link)) return null;
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId) return null;
    const hk = `wa-chat|${to}`;
    if (this.overLimit(hk, 60)) return null;
    const id = await this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', to, type: 'image', image: { link, caption: caption.slice(0, 1000) } });
    if (id) this.bump(hk);
    return id;
  }

  /** Modelo aprovado com variáveis de texto no corpo (ex.: novidades a quem aceitou). */
  async waTemplate(phone: string | null | undefined, name: string, params: string[]): Promise<string | null> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId || !name.trim()) return null;
    const lang = String(wa.settings?.templateLang ?? '').trim() || 'pt_PT';
    return this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', to, type: 'template',
      template: { name: name.trim(), language: { code: lang }, components: [{ type: 'body', parameters: params.map((t) => ({ type: 'text', text: t.replace(/\s+/g, ' ').slice(0, 900) })) }] } });
  }

  /** Definições da integração WhatsApp (campos públicos do Super Admin). */
  async waSettings(): Promise<Record<string, unknown>> {
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    return (wa?.settings ?? {}) as Record<string, unknown>;
  }

  // ── Catálogo do LPS Kwanza e contactos dos clientes ──
  private catalog: ShopCatalog | null = null;
  setShopCatalog(c: ShopCatalog): void { this.catalog = c; }
  shopCatalog(): ShopCatalog | null { return this.catalog; }

  /**
   * Regista (ou atualiza) o contacto WhatsApp de um cliente: na compra do LPS Kwanza e em cada
   * mensagem recebida. Nunca guarda números da equipa como clientes.
   */
  async waContact(phone: string | null | undefined, c: { name?: string | null; source: 'kwanza_order' | 'whatsapp'; ordered?: boolean; inbound?: boolean }): Promise<void> {
    const to = waNumber(phone);
    if (!to) return;
    const name = (c.name ?? '').trim().slice(0, 80) || null;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.wa_contacts (phone, name, source, first_order_at, last_inbound_at)
      VALUES (${to}, ${name}, ${c.source}, ${c.ordered ? new Date() : null}, ${c.inbound ? new Date() : null})
      ON CONFLICT (phone) DO UPDATE SET
        name = COALESCE(public.wa_contacts.name, EXCLUDED.name),
        first_order_at = COALESCE(public.wa_contacts.first_order_at, EXCLUDED.first_order_at),
        last_inbound_at = COALESCE(EXCLUDED.last_inbound_at, public.wa_contacts.last_inbound_at)`).catch((e) => this.log.warn(`wa_contacts: ${(e as Error).message}`));
  }

  /** Marca como lida uma mensagem recebida (os dois vistos azuis no telemóvel de quem escreveu). */
  async waMarkRead(wamid: string): Promise<void> {
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!wa?.secret || !phoneId) return;
    await this.sendWaPayload(wa.secret, phoneId, { messaging_product: 'whatsapp', status: 'read', message_id: wamid }).catch(() => null);
  }

  /** Número do WhatsApp da plataforma (para o botão «Falar no WhatsApp»): definido no painel ou lido da Meta. */
  private waDisplay: { at: number; v: string | null } | null = null;
  async waBusinessNumber(): Promise<string | null> {
    if (this.waDisplay && this.waDisplay.at > Date.now() - 3600_000) return this.waDisplay.v;
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    let v = waNumber(String(wa?.settings?.businessNumber ?? ''));
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!v && wa?.secret && phoneId) {
      try {
        const r = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}?fields=display_phone_number`, { headers: { authorization: `Bearer ${wa.secret}` }, signal: AbortSignal.timeout(10_000) });
        if (r.ok) v = waNumber(String(((await r.json()) as { display_phone_number?: string }).display_phone_number ?? ''));
      } catch { /* sem rede: fica sem botão */ }
    }
    this.waDisplay = { at: Date.now(), v };
    return v;
  }

  /** Número do administrador que recebe os pedidos do chat (Integrações → WhatsApp). */
  async waAdminNumbers(): Promise<string[]> {
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    return String(wa?.settings?.adminPhone ?? '').split(/[,;\s]+/).map((x) => waNumber(x)).filter((x): x is string => !!x).slice(0, 5);
  }

  /** Envia à Meta e devolve o id da mensagem ou o motivo da recusa (em português). */
  private async sendWaDetailed(token: string, phoneId: string, payload: object): Promise<WaSend> {
    try {
      const res = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
      });
      const body = await res.text();
      if (!res.ok) {
        this.log.warn(`WhatsApp ${res.status}: ${body.slice(0, 200)}`);
        let err: { code?: number; message?: string; error_data?: { details?: string } } | undefined;
        try { err = (JSON.parse(body) as { error?: typeof err }).error; } catch { /* corpo não-JSON */ }
        return { id: null, error: waErrorText(err?.code, err?.error_data?.details || err?.message || `HTTP ${res.status}`), code: err?.code };
      }
      let id = 'ok';
      try { id = (JSON.parse(body) as { messages?: { id?: string }[] }).messages?.[0]?.id ?? 'ok'; } catch { /* aceite sem id */ }
      return { id, error: null };
    } catch (e) {
      this.log.warn(`WhatsApp: ${(e as Error).message}`);
      return { id: null, error: `Sem ligação à Meta: ${(e as Error).message}` };
    }
  }

  private async sendWaPayload(token: string, phoneId: string, payload: object): Promise<string | null> {
    return (await this.sendWaDetailed(token, phoneId, payload)).id;
  }

  /** Modelos aprovados na Meta (Integrações → WhatsApp): só texto e com logótipo no cabeçalho. */
  private tpl(wa: { settings?: Record<string, unknown> } | null | undefined): WaTpl {
    return {
      name: String(wa?.settings?.templateName ?? '').trim(),
      logo: String(wa?.settings?.templateLogoName ?? '').trim(),
      lang: String(wa?.settings?.templateLang ?? '').trim() || 'pt_PT',
    };
  }

  private async postWaDetailed(token: string, phoneId: string, to: string, t: WaTpl, empresa: string, msg: string, link: string, image?: string): Promise<WaSend> {
    // O link vai sempre dentro da mensagem e nunca é cortado (só o texto é encurtado).
    // Modelo da Meta: parâmetro numa só linha e corpo até ~1024 carateres; texto livre aceita mais.
    // Com imagem (logótipo da empresa), o texto vai na legenda, que a Meta limita a 1024 carateres.
    // Com modelo aprovado a mensagem chega SEMPRE (mesmo a quem nunca escreveu ao número);
    // o modelo com logótipo leva a imagem da empresa no cabeçalho.
    const useLogo = !!(t.logo && image);
    const template = useLogo ? t.logo : t.name;
    const room = (template ? 900 : image ? 780 : 1500) - (link ? link.length + 1 : 0);
    const clean = `${msg.replace(/\s+/g, ' ').slice(0, Math.max(60, room))}${link ? ` ${link}` : ''}`;
    const body = waText(empresa, msg.slice(0, Math.max(60, room)), link);
    const bodyParams = { type: 'body', parameters: [{ type: 'text', text: empresa.slice(0, 60) }, { type: 'text', text: clean }] };
    const asTemplate = (name: string, withLogo: boolean) => ({
      messaging_product: 'whatsapp', to, type: 'template',
      template: { name, language: { code: t.lang }, components: withLogo ? [{ type: 'header', parameters: [{ type: 'image', image: { link: image } }] }, bodyParams] : [bodyParams] },
    });
    const payload = template
      ? asTemplate(template, useLogo)
      : image
        ? { messaging_product: 'whatsapp', to, type: 'image', image: { link: image, caption: body.slice(0, 1024) } }
        : { messaging_product: 'whatsapp', to, type: 'text', text: { body } };
    const r = await this.sendWaDetailed(token, phoneId, payload);
    if (r.id) return r;
    // Modelo com logótipo recusado (ex.: ainda em revisão) → modelo só de texto.
    if (useLogo && t.name) { const r2 = await this.sendWaDetailed(token, phoneId, asTemplate(t.name, false)); if (r2.id) return r2; }
    // A Meta não conseguiu ir buscar a imagem? Envia o mesmo aviso só em texto.
    if (!template && image) { const r3 = await this.sendWaDetailed(token, phoneId, { messaging_product: 'whatsapp', to, type: 'text', text: { body } }); if (r3.id) return r3; }
    // Modelo recusado (em revisão, nome errado, idioma): tenta texto livre, que a Meta entrega
    // a quem escreveu ao número nas últimas 24 h. Se também falhar, fica o erro do modelo.
    // Só em erros do próprio modelo (1320xx): timeouts, 429 ou 5xx podem já ter sido entregues.
    if (template && r.code && r.code >= 132000 && r.code < 133000) {
      this.log.warn(`WhatsApp: modelo «${template}» recusado (${r.code}); a tentar texto livre`);
      const r4 = await this.sendWaDetailed(token, phoneId, { messaging_product: 'whatsapp', to, type: 'text', text: { body } });
      if (r4.id) return r4;
    }
    return r;
  }

  private async postWa(token: string, phoneId: string, to: string, t: WaTpl, empresa: string, msg: string, link: string, image?: string): Promise<boolean> {
    return !!(await this.postWaDetailed(token, phoneId, to, t, empresa, msg, link, image)).id;
  }

  /**
   * Envio com estado verificável (recuperação de senha/PIN): devolve logo se a Meta aceitou ou
   * recusou (com o motivo) e um código de seguimento; a entrega/leitura/falha chega depois pelo
   * webhook da Meta e fica em `wa_status` (consultado por `waTrackStatus`).
   */
  async whatsappTracked(phone: string | null | undefined, empresa: string, text: string, image?: string): Promise<WaTracked> {
    const to = waNumber(phone);
    if (!to) return { status: 'FAILED', error: 'Não há um número de WhatsApp válido nesta conta.' };
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!wa?.secret || !phoneId) return { status: 'FAILED', error: 'O WhatsApp não está configurado no Super Admin.' };
    const hk = `wa-direct|${to}`;
    if (this.overLimit(hk, 3)) return { status: 'FAILED', error: 'Limite de 3 mensagens por hora para este número. Tente mais tarde.' };
    const r = await this.postWaDetailed(wa.secret, phoneId, to, this.tpl(wa), empresa, text, '', image ?? LPS_LOGO);
    if (!r.id) return { status: 'FAILED', error: r.error ?? 'A Meta recusou a mensagem.' };
    this.bump(hk); // só os envios aceites contam: pedidos de terceiros não esgotam o limite
    const track = randomBytes(16).toString('hex');
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.wa_status (wamid, track, status) VALUES (${r.id}, ${track}, 'ACCEPTED')
      ON CONFLICT (wamid) DO UPDATE SET track = EXCLUDED.track`).catch((e) => this.log.warn(`wa_status: ${(e as Error).message}`));
    return { status: 'ACCEPTED', track };
  }

  /** Estado de uma mensagem seguida (ACCEPTED → SENT → DELIVERED → READ, ou FAILED com motivo). */
  async waTrackStatus(track: string): Promise<{ status: string; error: string | null } | null> {
    if (!/^[0-9a-f]{32}$/.test(track)) return null;
    const r = await this.prisma.$queryRaw<{ status: string; error: string | null }[]>(Prisma.sql`
      SELECT status, error FROM public.wa_status WHERE track = ${track} AND created_at > now() - interval '2 hours'`).catch(() => []);
    return r[0] ?? null;
  }

  /** Webhook da Meta: estado de entrega de uma mensagem enviada (sent/delivered/read/failed). */
  async waStatusUpdate(wamid: string, status: string, err?: { code?: number; title?: string; message?: string; error_data?: { details?: string } } | null): Promise<void> {
    const s = status.toUpperCase();
    if (!['SENT', 'DELIVERED', 'READ', 'FAILED'].includes(s)) return;
    const rank = { ACCEPTED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 } as const;
    const error = s === 'FAILED' ? waErrorText(err?.code, err?.error_data?.details || err?.message || err?.title || 'Falha na entrega') : null;
    // Nunca recua (um «sent» atrasado não apaga um «delivered»); FAILED prevalece.
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public.wa_status SET status = ${s}, error = ${error}, updated_at = now()
      WHERE wamid = ${wamid} AND (CASE status WHEN 'ACCEPTED' THEN 0 WHEN 'SENT' THEN 1 WHEN 'DELIVERED' THEN 2 WHEN 'READ' THEN 3 ELSE 4 END) < ${rank[s as keyof typeof rank]}`).catch(() => undefined);
  }

  /** Logótipo da empresa para os avisos no WhatsApp (cache de 10 min). */
  private readonly logos = new Map<string, { at: number; url: string }>();
  async companyLogo(schema: string): Promise<string> {
    const hit = this.logos.get(schema);
    if (hit && hit.at > Date.now() - 10 * 60_000) return hit.url;
    // Erros transitórios (base de dados) não ficam em cache: só o resultado de uma leitura bem-sucedida.
    const c = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { code: true, status: true } }).catch(() => undefined);
    if (c === undefined) return LPS_LOGO;
    let logo: string | null = null;
    if (c) {
      try {
        assertValidSchemaName(schema);
        logo = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ logo_url: string | null }[]>(Prisma.sql`SELECT logo_url FROM site_settings LIMIT 1`)))[0]?.logo_url ?? null;
      } catch { return LPS_LOGO; }
    }
    const url = waLogoUrl(logo, c?.code ?? null, c?.status === 'ACTIVE');
    if (this.logos.size > 2000) this.logos.clear();
    this.logos.set(schema, { at: Date.now(), url });
    return url;
  }

  private recipients(schema: string, where: Prisma.Sql): Promise<Recipient[]> {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<Recipient[]>(Prisma.sql`
      SELECT id::text AS id, name, email, phone, TRUE AS notify_email, TRUE AS notify_whatsapp
      FROM users WHERE is_active = TRUE AND ${where} LIMIT 50`));
  }

  /** Pode enviar? (não repetido nos últimos 10 min e dentro do limite por hora). Não marca nada. */
  private allow(key: string): boolean {
    const now = Date.now();
    if ((this.recent.get(key) ?? 0) > now - DEDUPE_MS) return false;
    if (this.overLimit(key.split('|').slice(0, 2).join('|'), PER_HOUR)) {
      this.log.warn(`Aviso não enviado: limite de ${PER_HOUR}/h atingido (${key.split('|')[1]})`);
      return false;
    }
    return true;
  }

  /** Marca um envio CONCLUÍDO (só depois de o email/WhatsApp ter sido aceite). */
  private mark(key: string): void {
    const now = Date.now();
    this.recent.set(key, now);
    this.bump(key.split('|').slice(0, 2).join('|'));
    if (this.recent.size > 5000) for (const [k, t] of this.recent) if (t < now - DEDUPE_MS) this.recent.delete(k);
    if (this.hourly.size > 5000) for (const [k, v] of this.hourly) if (v.at < now - 3600_000) this.hourly.delete(k);
  }

  private bump(hk: string): number {
    const now = Date.now();
    const h = this.hourly.get(hk);
    if (!h || h.at < now - 3600_000) { this.hourly.set(hk, { at: now, n: 1 }); return 1; }
    return ++h.n;
  }

  /** Já atingiu o limite por hora desta chave? */
  private overLimit(hk: string, max: number): boolean {
    const h = this.hourly.get(hk);
    return !!h && h.at >= Date.now() - 3600_000 && h.n >= max;
  }

  private async company(schema: string): Promise<string> {
    const hit = this.companyName.get(schema);
    if (hit) return hit;
    const c = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } }).catch(() => null);
    const name = c?.name ?? 'LPS Vendas';
    this.companyName.set(schema, name);
    return name;
  }

  private async deliver(schema: string, rs: Recipient[], m: FanoutMessage): Promise<void> {
    if (!rs.length) return;
    const empresa = await this.company(schema);
    const q = [m.section ? `s=${encodeURIComponent(m.section)}` : '', m.ref ? `ref=${encodeURIComponent(m.ref)}` : ''].filter(Boolean).join('&');
    const link = `${PANEL_URL}/${q ? `?${q}` : ''}`;
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const waToken = wa?.secret ?? null;
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    const t = this.tpl(wa);
    const image = await this.companyLogo(schema).catch(() => LPS_LOGO);
    for (const r of rs) {
      this.pushTo({ audience: 'staff', schema, userId: r.id }, m.push ?? 'notification', link);
      // Quem escreveu (o mesmo número noutra conta) não recebe a cópia no WhatsApp; o e-mail e a
      // notificação dentro da aplicação continuam.
      const echo = !!m.exceptPhone && samePhone(r.phone, m.exceptPhone);
      await this.deliverOne(r, empresa, m, link, 'Abrir no painel', { waToken, phoneId, t, image }, schema, echo);
    }
  }

  /**
   * Contacto fora das empresas (ex.: associado da LPS Kwanza): e-mail E WhatsApp com o link
   * direto (`link` absoluto), mesmo sem a pessoa estar ligada. Respeita os mesmos limites.
   */
  async toContact(c: { id: string; name: string; email: string | null; phone: string | null }, empresa: string, m: FanoutMessage & { link: string; cta?: string }): Promise<void> {
    this.pushTo({ audience: 'associate', userId: c.id }, m.push ?? 'notification', m.link);
    // O mesmo número de quem escreveu: sem cópia no WhatsApp (o e-mail continua).
    const echo = !!m.exceptPhone && samePhone(c.phone, m.exceptPhone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    await this.deliverOne({ ...c, notify_email: true, notify_whatsapp: true }, empresa, m, m.link, m.cta ?? 'Abrir', {
      waToken: wa?.secret ?? null, phoneId: String(wa?.settings?.phoneNumberId ?? '').trim(),
      t: this.tpl(wa), image: LPS_LOGO,
    }, null, echo).catch((e) => this.log.warn(`notificação: ${(e as Error).message}`));
  }

  private async deliverOne(r: Recipient, empresa: string, m: FanoutMessage, link: string, cta: string, w: { waToken: string | null; phoneId: string; t: WaTpl; image?: string }, schema: string | null = null, noWa = false): Promise<void> {
    const { waToken, phoneId, t, image } = w;
    const body = (m.body ?? '').trim();
    {
      const mk = `${r.id}|mail|${m.dedupeKey ?? `${m.title}|${body}`}`;
      if (r.notify_email && r.email && this.allow(mk)) {
        const subject = `${empresa}: ${m.title}`.slice(0, 150);
        const sent = m.rich
          ? this.mail.sendRich(r.email, subject, { greeting: `Olá ${r.name},`, intro: body || undefined, rich: m.rich, link, cta, signature: `${empresa} · LPS Vendas` })
          : this.mail.send(r.email, subject, `Olá ${r.name},\n\n${m.title}${body ? `\n\n${body}` : ''}\n\n${cta}: ${link}\n\n— ${empresa} · LPS Vendas`);
        const ok = await sent.then(() => true, (e) => { this.log.warn(`email: ${(e as Error).message}`); return false; });
        if (ok) this.mark(mk);
      }
      const to = waNumber(r.phone);
      const wk = `${r.id}|wa|${m.dedupeKey ?? `${m.title}|${body}`}`;
      if (!noWa && r.notify_whatsapp && to && waToken && phoneId && this.allow(wk)) {
        // WhatsApp (Meta): só o título e o link — os detalhes (clientes, valores) ficam no painel.
        // Com detalhes ricos (encomendas), segue também o resumo dos produtos e o total.
        // Conversa que se pode responder: leva o texto e a indicação para responder ali mesmo.
        const base = m.rich ? `${m.title}\n${richText(m.rich, 5)}` : m.title;
        const waMsg = m.reply ? `${base}${body && !m.rich ? `\n\n«${body.slice(0, 700)}»` : ''}\n\n${WA_REPLY_HINT}` : base;
        const sent = await this.postWaDetailed(waToken, phoneId, to, t, empresa, waMsg, link, image);
        if (sent.id) {
          this.mark(wk);
          if (m.reply) await this.waLink(sent.id, to, { ...m.reply, schema: m.reply.schema ?? schema, userId: r.id });
        }
      }
      // SMS direto para o número: encomendas, vendas e saques sempre; o resto quando o WhatsApp não saiu.
      const sk = `${r.id}|sms|${m.dedupeKey ?? `${m.title}|${body}`}`;
      if (!noWa && r.phone && this.allow(sk)) {
        const total = m.rich?.totals?.at(-1);
        const items = m.rich?.items?.length ? `\n${m.rich.items.slice(0, 3).map((i) => `${i.qty}x ${i.name.slice(0, 32)}`).join(', ')}${m.rich.items.length > 3 ? ` +${m.rich.items.length - 3}` : ''}` : '';
        const tel = m.rich?.details?.find(([k]) => k === 'Telefone')?.[1];
        const who = m.rich?.details?.find(([k]) => k === 'Cliente')?.[1];
        const sms = m.rich
          ? `${empresa}: ${m.title}${who ? `\n${who}${tel ? ` ${tel}` : ''}` : ''}${items}${total ? `\nTotal ${total[1]}` : ''}`
          : `${empresa}: ${m.title}${body ? `\n${body.slice(0, 160)}` : ''}`;
        if (await this.smsTo(r.phone, sms, m.rich || m.smsAlways ? 'order' : 'other', this.recent.has(wk))) this.mark(sk);
      }
    }
  }
}

/** Nome do modelo de AUTENTICAÇÃO da Meta para códigos (Super Admin; por omissão «codigo_lps»). */
function authTemplate(wa: { settings?: Record<string, unknown> } | null | undefined): string {
  return String(wa?.settings?.authTemplateName ?? '').trim() || 'codigo_lps';
}
