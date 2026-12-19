import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../common/mail/mail.service';
import { NotifyFanoutService, samePhone, waNumber } from '../common/notify/notify-fanout.service';
import type { ShopAiAnswer } from '../ecommerce/shop-ai.service';

const PANEL = (process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/$/, '');
const chatLink = (id: string) => `${PANEL}/?s=support&chat=${encodeURIComponent(id)}`;

/**
 * Ponte chat do site ↔ WhatsApp (Meta Cloud API).
 *
 *  - Visitante pede um humano (ou escreve numa conversa já com humano) → o Super Admin recebe
 *    e-mail E WhatsApp, com link direto para a conversa no painel.
 *  - O admin responde no painel OU responde à mensagem no WhatsApp → a resposta entra na
 *    conversa do site e, se o visitante deixou o número, segue também para o WhatsApp dele.
 *  - O visitante responde no WhatsApp → a mensagem entra na conversa do site.
 *  - Alguém escreve diretamente para o número do WhatsApp → abre-se uma conversa nova no painel.
 *
 * Cada mensagem enviada fica ligada à conversa (wa_threads: wamid → conversa), por isso a
 * resposta com «Responder» (citação) vai sempre para a conversa certa.
 */
@Injectable()
export class WaBridgeService implements OnModuleInit {
  private readonly log = new Logger(WaBridgeService.name);
  private verifyTokenCache: string | null = null;
  /** IA do LPS Vendas para responder aos clientes no WhatsApp (registada pelo SupportService). */
  private aiResponder: ((chatId: string, text: string) => Promise<ShopAiAnswer | null>) | null = null;
  setAiResponder(fn: (chatId: string, text: string) => Promise<ShopAiAnswer | null>): void { this.aiResponder = fn; }

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly fanout: NotifyFanoutService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(`ALTER TABLE public.support_chats ADD COLUMN IF NOT EXISTS visitor_phone TEXT`);
      // Número confirmado: só conversas com o número confirmado recebem mensagens do WhatsApp sem citação.
      await this.prisma.$executeRawUnsafe(`ALTER TABLE public.support_chats ADD COLUMN IF NOT EXISTS visitor_phone_verified BOOLEAN NOT NULL DEFAULT false`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE public.support_chats ADD COLUMN IF NOT EXISTS last_mail_at TIMESTAMPTZ`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE public.support_chats ADD COLUMN IF NOT EXISTS phone_changes INT NOT NULL DEFAULT 0`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE public.support_chats ADD COLUMN IF NOT EXISTS confirm_sent_to TEXT`);
      // Mensagens recebidas já tratadas (a Meta repete o webhook) — na BD, vale com várias instâncias e após reinício.
      await this.prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public.wa_seen (wamid TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await this.prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public.wa_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS public.wa_threads (
          wamid TEXT PRIMARY KEY,
          chat_id UUID NOT NULL REFERENCES public.support_chats(id) ON DELETE CASCADE,
          phone TEXT NOT NULL,
          role TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await this.prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS wa_threads_phone_idx ON public.wa_threads (phone, created_at DESC)`);
    } catch (e) {
      this.log.error('Falha a garantir as tabelas da ponte WhatsApp', e instanceof Error ? e.stack : undefined);
    }
  }

  private async chat(id: string): Promise<{ id: string; visitor_name: string | null; visitor_phone: string | null; visitor_phone_verified: boolean; status: string } | null> {
    const r = await this.prisma.$queryRaw<{ id: string; visitor_name: string | null; visitor_phone: string | null; visitor_phone_verified: boolean; status: string }[]>(
      Prisma.sql`SELECT id::text AS id, visitor_name, visitor_phone, visitor_phone_verified, status FROM public.support_chats WHERE id = ${id}::uuid`).catch(() => []);
    return r[0] ?? null;
  }

  /**
   * Conversa de suporte do número (verificada), aberta ou nova — usada pelo assistente para
   * escrever primeiro (seguimento depois da compra) e receber as respostas seguintes.
   */
  async visitorChat(phone: string, name: string | null): Promise<string> {
    const t = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id::text AS id FROM public.support_chats WHERE visitor_phone = ${phone} AND visitor_phone_verified AND status <> 'CLOSED'
      ORDER BY last_msg_at DESC LIMIT 1`);
    if (t[0]) return t[0].id;
    const r = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO public.support_chats (visitor_name, visitor_phone, visitor_phone_verified, status)
      VALUES (${(name ?? '').trim().slice(0, 80) || `WhatsApp +${phone}`}, ${phone}, true, 'BOT') RETURNING id::text AS id`);
    return r[0].id;
  }

  /** Mensagem enviada pelo assistente ao visitante: fica na conversa e liga as respostas a ela. */
  async botSaid(wamid: string | null, chatId: string, phone: string, text: string): Promise<void> {
    await this.remember(wamid, chatId, phone, 'VISITOR');
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.support_messages (chat_id, sender, body) VALUES (${chatId}::uuid, 'BOT', ${text})`).catch(() => undefined);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE public.support_chats SET last_msg_at = now() WHERE id = ${chatId}::uuid`).catch(() => undefined);
  }

  private async remember(wamid: string | null, chatId: string, phone: string, role: 'ADMIN' | 'VISITOR'): Promise<void> {
    if (!wamid || wamid === 'ok') return;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.wa_threads (wamid, chat_id, phone, role) VALUES (${wamid}, ${chatId}::uuid, ${phone}, ${role})
      ON CONFLICT (wamid) DO NOTHING`).catch(() => undefined);
  }

  /**
   * Token de verificação do webhook (Meta): WHATSAPP_VERIFY_TOKEN ou um token aleatório gerado
   * uma vez e guardado na BD (não é derivado de nenhuma chave do servidor).
   */
  async verifyToken(): Promise<string> {
    const env = (process.env.WHATSAPP_VERIFY_TOKEN ?? '').trim();
    if (env) return env;
    if (this.verifyTokenCache) return this.verifyTokenCache;
    const fresh = `lps-${randomBytes(24).toString('hex')}`;
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.wa_meta (key, value) VALUES ('verify_token', ${fresh}) ON CONFLICT (key) DO NOTHING`);
    const r = await this.prisma.$queryRaw<{ value: string }[]>(Prisma.sql`SELECT value FROM public.wa_meta WHERE key = 'verify_token'`);
    this.verifyTokenCache = r[0]?.value ?? fresh;
    return this.verifyTokenCache;
  }

  /**
   * O visitante deixou o WhatsApp para receber as respostas lá. O número fica por confirmar:
   * só depois de a pessoa responder no WhatsApp a uma mensagem nossa desta conversa é que as
   * mensagens desse número (sem citação) entram nesta conversa — ninguém «apanha» conversas alheias.
   * Cada conversa só muda de número 3 vezes.
   */
  async setVisitorPhone(chatId: string, raw: string): Promise<{ ok: true; phone: string }> {
    const phone = waNumber(raw);
    if (!phone) throw new Error('Número de WhatsApp inválido.');
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public.support_chats SET visitor_phone = ${phone}, visitor_phone_verified = false, phone_changes = phone_changes + 1
      WHERE id = ${chatId}::uuid AND status <> 'CLOSED' AND phone_changes < 3 AND visitor_phone IS DISTINCT FROM ${phone}`);
    if (!n) {
      const c = await this.chat(chatId);
      if (c?.visitor_phone !== phone) throw new Error('Não é possível alterar o número desta conversa.');
    }
    return { ok: true, phone };
  }

  /** Visitante escreveu (pediu humano ou já está com humano) → avisa o Super Admin por e-mail e WhatsApp. */
  async onVisitorMessage(chatId: string, text: string, isNew: boolean, needHuman = false, quiet = false, fromWa = false): Promise<void> {
    const c = await this.chat(chatId);
    if (!c) return;
    const name = c.visitor_name?.trim() || (c.visitor_phone ? `+${c.visitor_phone}` : 'Visitante do site');
    const link = chatLink(chatId);
    const title = needHuman ? '⚠ O cliente precisa de uma pessoa' : isNew ? 'Novo pedido de atendimento' : 'Nova mensagem no chat';
    // WhatsApp: todas as mensagens (é uma conversa) — o admin responde citando a mensagem.
    this.fanout.pushTo({ audience: 'platform', userId: 'super' }, 'message', link);
    if (quiet) return;
    for (const admin of await this.fanout.waAdminNumbers()) {
      // O admin que escreve do próprio WhatsApp não recebe a cópia (só com o número provado pela Meta;
      // o número escrito no chat do site não pode silenciar um admin).
      if (fromWa && samePhone(admin, c.visitor_phone)) continue;
      const id = await this.fanout.waConverse(admin, 'Suporte',
        `${title}\nDe: ${name}${c.visitor_phone ? ` (WhatsApp +${c.visitor_phone})` : ''}\n\n«${text.slice(0, 700)}»\n\nResponda a esta mensagem para responder ao visitante, ou abra a conversa:`, link);
      await this.remember(id, chatId, admin, 'ADMIN');
    }
    // E-mail: o pedido e depois no máximo 1 a cada 10 minutos por conversa (reserva atómica na BD).
    const claimed = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE public.support_chats SET last_mail_at = now()
      WHERE id = ${chatId}::uuid AND (${isNew || needHuman} OR last_mail_at IS NULL OR last_mail_at < now() - interval '10 minutes')`).catch(() => 0);
    if (!claimed) return;
    const admins = await this.prisma.platformUser.findMany({ where: { isActive: true, role: 'SUPER_ADMIN' }, select: { email: true, name: true } }).catch(() => []);
    for (const a of admins) {
      await this.mail.sendRich(a.email, `Suporte: ${title} — ${name}`, {
        greeting: `Olá ${a.name},`,
        intro: isNew ? 'Um visitante pediu para falar com uma pessoa no chat do site. Responda o quanto antes.' : 'O visitante enviou uma nova mensagem na conversa.',
        rich: { details: [['Visitante', name], ['WhatsApp', c.visitor_phone ? `+${c.visitor_phone}` : 'não indicado'], ['Mensagem', text.slice(0, 600)]] },
        link, cta: 'Responder agora', signature: 'LPS Vendas · Suporte',
      }).catch((e) => this.log.warn(`e-mail suporte: ${(e as Error).message}`));
    }
  }

  /** Resposta do admin (painel ou WhatsApp) → segue para o WhatsApp do visitante, se o deixou. */
  async onAdminReply(chatId: string, text: string): Promise<void> {
    const c = await this.chat(chatId);
    if (!c?.visitor_phone) return;
    if (!c.visitor_phone_verified) {
      // Número ainda por confirmar (foi escrito no site): só UMA mensagem, a pedir confirmação.
      // As seguintes só seguem depois de a pessoa responder a essa mensagem no WhatsApp.
      // Reserva atómica: o pedido de confirmação só sai UMA vez por conversa e número.
      const claimed = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE public.support_chats SET confirm_sent_to = visitor_phone
        WHERE id = ${chatId}::uuid AND confirm_sent_to IS DISTINCT FROM visitor_phone`).catch(() => 0);
      if (!claimed) return;
      // Sem o texto da resposta: só um pedido de confirmação (não serve para enviar mensagens a terceiros).
      const id = await this.fanout.waConverse(c.visitor_phone, 'Suporte',
        'A equipa do LPS Vendas respondeu ao seu pedido no chat do site. Para receber as respostas aqui no WhatsApp, responda a esta mensagem com «SIM». Se não fez nenhum pedido, ignore.');
      await this.remember(id, chatId, c.visitor_phone, 'VISITOR');
      return;
    }
    const id = await this.fanout.waConverse(c.visitor_phone, 'Suporte', `Resposta da equipa LPS Vendas:\n${text.slice(0, 3000)}`);
    await this.remember(id, chatId, c.visitor_phone, 'VISITOR');
  }

  /**
   * Mensagem recebida no WhatsApp (webhook da Meta). Decide a conversa:
   *  1) resposta citada a uma mensagem nossa → a conversa dessa mensagem;
   *  2) vinda do número do admin → a última conversa avisada a esse admin;
   *  3) visitante com conversa aberta → essa conversa;
   *  4) número novo → conversa nova (alguém escreveu diretamente para o WhatsApp).
   */
  async ingest(m: { from: string; text: string; wamid: string; contextId?: string | null; profileName?: string | null }): Promise<void> {
    // Idempotência: a Meta pode repetir o webhook — cada wamid só é tratado uma vez.
    const fresh = await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.wa_seen (wamid) VALUES (${m.wamid}) ON CONFLICT (wamid) DO NOTHING`);
    if (!fresh) return;
    if (Math.random() < 0.02) void this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.wa_seen WHERE at < now() - interval '7 days'`).catch(() => undefined);
    try { await this.handle(m); }
    catch (e) {
      // Falhou a meio: liberta o wamid para a repetição da Meta voltar a tentar (não se perde a mensagem).
      await this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.wa_seen WHERE wamid = ${m.wamid}`).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Confirmação do telemóvel pela mensagem RECEBIDA: o código vem num WhatsApp enviado pela própria
   * pessoa, por isso prova que o número é dela (sem modelo da Meta nem verificação da empresa).
   * Só confirma se a mensagem vier do número que a pessoa indicou na aplicação.
   */
  /** Tentativas por número (10 em 10 min): ninguém fica a adivinhar códigos pelo WhatsApp. */
  private phoneTries = new Map<string, { n: number; at: number }>();
  private async confirmPhoneByWa(from: string, text: string): Promise<boolean> {
    const m = /^\s*LPS\W{0,3}(\d{6})\s*$/i.exec(text);
    if (!m) return false;
    const reply = (t: string) => this.fanout.waPlain(from, t).catch(() => null);
    const now = Date.now();
    const tr = this.phoneTries.get(from);
    const cur = tr && tr.at > now - 600_000 ? tr : { n: 0, at: now };
    if (cur.n >= 10) return true; // demasiadas tentativas: ignora em silêncio
    cur.n++; this.phoneTries.set(from, cur);
    if (this.phoneTries.size > 5000) for (const [k, v] of this.phoneTries) if (v.at < now - 600_000) this.phoneTries.delete(k);
    // O hash inclui o número de onde veio a mensagem: um código só serve vindo do número para que foi pedido.
    const phone = from.slice(-9);
    const hash = createHash('sha256').update(`wa-phone:${phone}:${m[1]}`).digest('hex');
    const row = (await this.prisma.$queryRaw<{ schema_name: string; user_id: string; phone: string; valid: boolean }[]>(Prisma.sql`
      SELECT schema_name, user_id::text AS user_id, phone, expires_at > now() AS valid FROM public.phone_wa_codes WHERE code_hash = ${hash}`).catch(() => []))[0];
    if (!row || !row.valid || row.phone !== phone || !/^[a-z0-9_]+$/i.test(row.schema_name)) {
      await reply('Código inválido ou expirado. Peça um novo na aplicação LPS Vendas e envie-o a partir do número que indicou.');
      return true;
    }
    const n = await this.prisma.runInTenant(row.schema_name, (tx) => tx.$executeRaw(Prisma.sql`
      UPDATE users u SET phone = ${row.phone}, phone_verified_at = now(), phone_verified_num = ${row.phone}, phone_pending = NULL, phone_code_hash = NULL, phone_code_exp = NULL,
        phone_code_tries = 0, notify_email = TRUE, notify_whatsapp = TRUE, updated_at = now()
      WHERE u.id = ${row.user_id}::uuid AND u.is_active = TRUE
        AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id <> u.id AND o.is_active = TRUE
          AND right(regexp_replace(coalesce(o.phone, ''), '\\D', '', 'g'), 9) = ${row.phone})`)).catch(() => null);
    // Falha da base de dados: o código continua válido para tentar outra vez.
    if (n === null) { await reply('Falha temporária. Envie a mesma mensagem daqui a um minuto.'); return true; }
    await this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.phone_wa_codes WHERE code_hash = ${hash}`).catch(() => undefined);
    this.phoneTries.delete(from);
    await reply(n ? '✅ Número confirmado na LPS Vendas. Já pode voltar à aplicação.' : 'Não foi possível confirmar: este número já está noutra conta da empresa.');
    return true;
  }

  private async handle(m: { from: string; text: string; wamid: string; contextId?: string | null; profileName?: string | null }): Promise<void> {
    const from = waNumber(m.from);
    const text = m.text.trim().slice(0, 3000);
    if (!from || !text) return;
    void this.fanout.waMarkRead(m.wamid);
    // «LPS 123456» = confirmação do telemóvel de um utilizador (não abre conversa de suporte).
    if (await this.confirmPhoneByWa(from, text)) return;
    const admins = await this.fanout.waAdminNumbers();
    const isAdmin = admins.includes(from);
    // Cada mensagem recebida abre a janela de 24 h da Meta para este número (contacto do cliente).
    if (!isAdmin) void this.fanout.waContact(from, { name: m.profileName, source: 'whatsapp', inbound: true });

    let chatId: string | null = null;
    let role: 'ADMIN' | 'VISITOR' | null = null;
    if (m.contextId) {
      const t = await this.prisma.$queryRaw<{ chat_id: string; role: string; phone: string }[]>(
        Prisma.sql`SELECT chat_id::text AS chat_id, role, phone FROM public.wa_threads WHERE wamid = ${m.contextId}`).catch(() => []);
      // Só conta se quem responde é o destinatário dessa mensagem.
      if (t[0] && t[0].phone === from) {
        chatId = t[0].chat_id;
        role = t[0].role === 'ADMIN' && isAdmin ? 'ADMIN' : 'VISITOR';
        // O visitante respondeu a uma mensagem enviada para o número dele → número confirmado.
        if (role === 'VISITOR') {
          const n = await this.prisma.$executeRaw(Prisma.sql`
            UPDATE public.support_chats SET visitor_phone_verified = true WHERE id = ${chatId}::uuid AND visitor_phone = ${from} AND NOT visitor_phone_verified`).catch(() => 0);
          // Acabou de confirmar: envia as respostas da equipa que ficaram à espera (as 3 últimas).
          if (n) {
            const last = await this.prisma.$queryRaw<{ body: string }[]>(Prisma.sql`
              SELECT body FROM public.support_messages WHERE chat_id = ${chatId}::uuid AND sender = 'ADMIN' ORDER BY created_at DESC LIMIT 3`).catch(() => []);
            for (const r of last.reverse()) {
              const id = await this.fanout.waConverse(from, 'Suporte', `Resposta da equipa LPS Vendas:\n${r.body.slice(0, 3000)}`);
              await this.remember(id, chatId, from, 'VISITOR');
            }
          }
        }
      }
    }
    // Resposta a um aviso de encomenda, ao chat de um cliente ou a uma conversa do LPS Kwanza
    // (de qualquer pessoa da equipa, do comprador ou do associado) → volta ao sistema e segue.
    if (!chatId && await this.fanout.routeReply(from, text, m.contextId ?? null)) return;
    // Resposta a uma mensagem do chat da equipa (colega ↔ colega) → volta ao chat do painel.
    if (!chatId && (!isAdmin || m.contextId) && await this.fanout.staffReplyFromWa(from, text, m.contextId ?? null).catch(() => false)) return;
    if (!chatId && isAdmin) {
      // Sem citação: só é seguro se houver UMA conversa ativa com este admin nas últimas 48 h.
      const t = await this.prisma.$queryRaw<{ chat_id: string }[]>(Prisma.sql`
        SELECT DISTINCT t.chat_id::text AS chat_id FROM public.wa_threads t JOIN public.support_chats c ON c.id = t.chat_id
        WHERE t.phone = ${from} AND t.role = 'ADMIN' AND t.created_at > now() - interval '48 hours' AND c.status <> 'CLOSED'
        LIMIT 2`).catch(() => []);
      if (t.length > 1) {
        await this.fanout.waConverse(from, 'Suporte', 'Há várias conversas abertas. Para responder ao visitante certo, deslize para a direita na mensagem dele (Responder) e escreva a resposta.');
        return;
      }
      if (t[0]) { chatId = t[0].chat_id; role = 'ADMIN'; }
      else {
        await this.fanout.waConverse(from, 'Suporte', 'Não encontrei a conversa. Para responder a um visitante, deslize para a direita numa mensagem de pedido e escreva a resposta.');
        return;
      }
    }
    if (!chatId) {
      const t = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT id::text AS id FROM public.support_chats WHERE visitor_phone = ${from} AND visitor_phone_verified AND status <> 'CLOSED' AND last_msg_at > now() - interval '7 days'
        ORDER BY last_msg_at DESC LIMIT 1`).catch(() => []);
      chatId = t[0]?.id ?? null;
      role = 'VISITOR';
    }

    if (role === 'ADMIN' && chatId) {
      await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.support_messages (chat_id, sender, body) VALUES (${chatId}::uuid, 'ADMIN', ${text})`);
      await this.prisma.$executeRaw(Prisma.sql`UPDATE public.support_chats SET status = 'HUMAN', unread_admin = 0, last_msg_at = now() WHERE id = ${chatId}::uuid`);
      // Avisos em «melhor esforço»: a mensagem já está gravada — uma falha aqui não pode levar a Meta a repetir (duplicava).
      await this.onAdminReply(chatId, text).catch((e) => this.log.warn(`aviso ao visitante: ${(e as Error).message}`));
      return;
    }

    let isNew = false;
    if (!chatId) {
      const name = (m.profileName ?? '').trim().slice(0, 80) || `WhatsApp +${from}`;
      const r = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO public.support_chats (visitor_name, visitor_phone, visitor_phone_verified, status) VALUES (${name}, ${from}, true, 'HUMAN') RETURNING id::text AS id`);
      chatId = r[0].id;
      isNew = true;
    }
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO public.support_messages (chat_id, sender, body) VALUES (${chatId}::uuid, 'VISITOR', ${text})`);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE public.support_chats SET status = 'HUMAN', unread_admin = unread_admin + 1, last_msg_at = now() WHERE id = ${chatId}::uuid`);
    // Quem responde ao cliente é a IA do LPS Vendas, até o admin responder (aí a conversa fica
    // só entre os dois). Quem trabalha no sistema não recebe respostas automáticas. Sem IA
    // disponível não sai nada: a mensagem fica à espera do admin.
    // Em segundo plano: a Meta recebe já a confirmação do webhook.
    void this.answerVisitor(chatId, from, text, isNew, isAdmin).catch((e) => this.log.warn(`IA/aviso: ${(e as Error).message}`));
  }

  private async answerVisitor(chatId: string, from: string, text: string, isNew: boolean, isAdmin: boolean): Promise<void> {
    let needHuman = false;
    let quiet = false;
    if (!isAdmin && this.aiResponder && !(await this.fanout.isSystemUser(from).catch(() => true))) {
      const answer = await this.aiResponder(chatId, text).catch(() => null);
      // O admin pode ter respondido enquanto a IA pensava: nesse caso a IA cala-se.
      const late = answer ? await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT 1 AS n FROM public.support_messages WHERE chat_id = ${chatId}::uuid AND sender = 'ADMIN' AND created_at > now() - interval '1 minute' LIMIT 1`).catch(() => [{ n: 1 }]) : [];
      if (answer && !late.length) {
        // Texto simples, como uma pessoa escreve (sem cabeçalhos de aviso).
        const id = await this.fanout.waPlain(from, answer.text);
        if (id) {
          await this.botSaid(id, chatId, from, answer.text);
          needHuman = answer.needHuman;
          quiet = !!answer.quiet && !answer.needHuman;
          // Cartão com foto; se a Meta recusar a foto, o produto segue em texto (nunca se perde).
          for (const c of (answer.cards ?? []).slice(0, 3)) {
            const ok = await this.fanout.waImage(from, c.image, c.caption).catch(() => null);
            if (!ok) await this.fanout.waPlain(from, c.caption).catch(() => null);
          }
        }
      }
    }
    // O admin recebe a mensagem (WhatsApp, notificação e e-mail), com destaque quando a IA não soube.
    // Pedidos que o assistente resolveu sozinho (catálogo, consentimento) ficam só no painel.
    await this.onVisitorMessage(chatId, text, isNew, needHuman, quiet, true).catch((e) => this.log.warn(`aviso ao admin: ${(e as Error).message}`));
  }
}
