import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ShopAiService } from './shop-ai.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { NotifyFanoutService, samePhone } from '../common/notify/notify-fanout.service';
import { Role } from '../rbac/roles.enum';

const STORE_URL = (process.env.STORE_URL || 'https://loja.lpsvendas.com.de').replace(/\/+$/, '');

export interface OrderMessageRow {
  id: string;
  order_id: string;
  sender_type: string; // CUSTOMER / STAFF / ASSISTANT
  sender_id: string | null;
  sender_name: string;
  body: string;
  created_at: Date;
}

/** A conversa fica aberta desde a compra; só a encomenda anulada não aceita mensagens. */
const CLOSED = ['CANCELLED'];

/**
 * Conversa em tempo real entre o cliente e a equipa da loja, por encomenda
 * (aberta desde a compra). A IA do LPS Vendas responde ao cliente até alguém
 * da equipa responder; a partir daí a conversa é só entre o cliente e a equipa.
 * Sem IA disponível, a mensagem fica à espera da equipa.
 */
@Injectable()
export class OrderChatService implements OnModuleInit {
  private readonly logger = new Logger(OrderChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly shopAi: ShopAiService,
    private readonly fanout: NotifyFanoutService,
  ) {}

  /**
   * Respostas dadas no WhatsApp:
   *  - ORDER: alguém da equipa respondeu ao aviso da encomenda (ou a uma mensagem do cliente)
   *    → entra na conversa da encomenda e segue para o WhatsApp do comprador;
   *  - ORDER_BUYER: o comprador respondeu → entra na conversa e segue para a equipa.
   */
  onModuleInit(): void {
    this.fanout.onReply('ORDER', async ({ text, link }) => {
      if (!link.schema) return;
      const u = await this.fanout.staffMember(link.schema, link.userId);
      if (!u) return;
      await this.postStaffMessage(link.schema, link.target, text, u.id, u.name);
    });
    this.fanout.onReply('ORDER_BUYER', async ({ text, link }) => {
      if (!link.schema) return;
      await this.postCustomerMessage(link.schema, link.target, text, undefined, true);
    });
  }

  /** Garante que a encomenda existe e já está aprovada (chat aberto). */
  private async requireOpenOrder(
    schema: string,
    orderId: string,
  ): Promise<{ id: string; status: string; customer_name: string }> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ id: string; status: string; customer_name: string }[]>(
        Prisma.sql`SELECT id, status, customer_name FROM web_orders
                   WHERE id = ${orderId}::uuid LIMIT 1`,
      ),
    );
    if (!rows[0]) throw new NotFoundException('Encomenda não encontrada');
    if (CLOSED.includes(rows[0].status)) throw new BadRequestException('Esta encomenda foi anulada.');
    return rows[0];
  }

  list(schema: string, orderId: string): Promise<OrderMessageRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<OrderMessageRow[]>(
        Prisma.sql`SELECT * FROM order_messages WHERE order_id = ${orderId}::uuid
                   ORDER BY created_at`,
      ),
    );
  }

  private async insert(
    schema: string,
    orderId: string,
    senderType: string,
    senderName: string,
    body: string,
    senderId?: string | null,
  ): Promise<OrderMessageRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<OrderMessageRow[]>(
        Prisma.sql`INSERT INTO order_messages
            (order_id, sender_type, sender_id, sender_name, body)
          VALUES (${orderId}::uuid, ${senderType}, ${senderId ?? null}::uuid,
                  ${senderName}, ${body})
          RETURNING *`,
      ),
    );
    const msg = rows[0];
    // Entrega em tempo real: room da encomenda (cliente) + room do tenant (equipa).
    this.realtime.publishToOrder(schema, orderId, 'order.message', msg);
    this.realtime.publish(schema, 'order.message', msg);
    return msg;
  }

  /** Mensagem enviada pelo CLIENTE (montra pública). */
  async postCustomerMessage(
    schema: string,
    orderId: string,
    body: string,
    senderName?: string,
    viaWhatsapp = false,
  ): Promise<{ message: OrderMessageRow; assistant?: OrderMessageRow }> {
    const order = await this.requireOpenOrder(schema, orderId);
    const message = await this.insert(
      schema,
      orderId,
      'CUSTOMER',
      senderName?.trim() || order.customer_name,
      body,
    );
    // A IA responde primeiro (enquanto ninguém da equipa respondeu); depois a equipa (supervisor,
    // gerente e administrador) recebe no WhatsApp e no telemóvel/computador — com destaque quando
    // a IA não soube responder — e responde ali mesmo.
    void this.toStaff(schema, orderId, message.sender_name, body, viaWhatsapp).catch((e) => this.logger.warn(`aviso à equipa: ${(e as Error).message}`));
    const after = async () => {
      const ai = await this.replyWithAssistant(schema, orderId, body);
      if (ai?.needHuman) void this.needHuman(schema, orderId, message.sender_name, viaWhatsapp).catch(() => undefined);
      return ai?.row ?? null;
    };
    // Pelo WhatsApp responde-se já à Meta; a IA e os avisos seguem em segundo plano.
    if (viaWhatsapp) {
      void after().then((a) => a && this.toBuyer(schema, orderId, a.body, a.sender_name)).catch(() => undefined);
      return { message };
    }
    const assistant = await after();
    return assistant ? { message, assistant } : { message };
  }

  /** Mensagem enviada pela EQUIPA (gestor/admin no back-office). */
  async postStaffMessage(
    schema: string,
    orderId: string,
    body: string,
    senderId: string,
    senderName: string,
  ): Promise<OrderMessageRow> {
    await this.requireOpenOrder(schema, orderId);
    const msg = await this.insert(schema, orderId, 'STAFF', senderName || 'Equipa da loja', body, senderId);
    // Quem escreveu (membro da equipa) não recebe a própria mensagem se também for o comprador.
    void this.fanout.userPhone(schema, senderId).then((me) => this.toBuyer(schema, orderId, body, undefined, me))
      .catch((e) => this.logger.warn(`aviso ao comprador: ${(e as Error).message}`));
    return msg;
  }

  private async orderInfo(schema: string, orderId: string) {
    const o = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ order_number: string; customer_phone: string | null }[]>(
      Prisma.sql`SELECT order_number, customer_phone FROM web_orders WHERE id = ${orderId}::uuid`)))[0];
    const c = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true, code: true } });
    const kw = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM nexus_public."kwanza_orders" WHERE "orderId" = ${orderId}::uuid LIMIT 1`).catch(() => []);
    return { o, empresa: c?.name ?? 'Loja', link: kw.length ? `${STORE_URL}/kwanza#/compras` : `${STORE_URL}/${encodeURIComponent(c?.code ?? '')}` };
  }

  /** Mensagem da equipa → WhatsApp do comprador (que pode responder ali). */
  private async toBuyer(schema: string, orderId: string, body: string, who?: string, exceptPhone: string | null = null): Promise<void> {
    const { o, empresa, link } = await this.orderInfo(schema, orderId);
    if (!o?.customer_phone || samePhone(o.customer_phone, exceptPhone)) return;
    await this.fanout.converse(o.customer_phone, empresa, `Mensagem de ${empresa}${who ? ` (${who})` : ''} sobre a encomenda ${o.order_number}\n\n${body.slice(0, 1500)}`, link,
      { kind: 'ORDER_BUYER', schema, target: orderId });
  }

  /** A IA não soube responder (ou o cliente quer uma pessoa): aviso em destaque à equipa. */
  // O número do comprador só exclui alguém da equipa quando a mensagem veio DESSE WhatsApp (número
  // provado pela Meta). Um número escrito à mão na montra não pode silenciar a equipa.
  private async needHuman(schema: string, orderId: string, who: string, viaWhatsapp = false): Promise<void> {
    const { o } = await this.orderInfo(schema, orderId);
    await this.fanout.converseToRole(schema, Role.SHIFT_SUPERVISOR,
      `⚠ ${who} precisa de uma pessoa da equipa — encomenda ${o?.order_number ?? ''}`,
      `?s=orders&ref=${encodeURIComponent(orderId)}`, { kind: 'ORDER', target: orderId }, 'notification', viaWhatsapp ? o?.customer_phone ?? null : null);
  }

  /** Mensagem do cliente → equipa (WhatsApp com resposta + notificação). */
  private async toStaff(schema: string, orderId: string, who: string, body: string, viaWhatsapp = false): Promise<void> {
    const { o } = await this.orderInfo(schema, orderId);
    await this.fanout.converseToRole(schema, Role.SHIFT_SUPERVISOR,
      `Mensagem de ${who} — encomenda ${o?.order_number ?? ''}\n\n«${body.slice(0, 1200)}»`,
      `?s=orders&ref=${encodeURIComponent(orderId)}`, { kind: 'ORDER', target: orderId }, 'message', viaWhatsapp ? o?.customer_phone ?? null : null);
  }

  /**
   * Resposta da IA (melhor esforço): só enquanto ninguém da equipa respondeu nesta encomenda.
   * Sem IA disponível devolve null e a mensagem fica à espera da equipa.
   */
  private async replyWithAssistant(schema: string, orderId: string, customerText: string): Promise<{ row: OrderMessageRow; needHuman: boolean } | null> {
    try {
      const ctx = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ human: boolean; order_number: string; status: string; total: string | null; email: string | null }[]>(Prisma.sql`
        SELECT EXISTS (SELECT 1 FROM order_messages WHERE order_id = o.id AND sender_type = 'STAFF') AS human,
               o.order_number, o.status, o.gross_total::text AS total, o.customer_email AS email
        FROM web_orders o WHERE o.id = ${orderId}::uuid`));
      const o = ctx[0];
      if (!o || o.human) return null;
      const items = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ name: string; qty: string }[]>(Prisma.sql`
        SELECT description AS name, (quantity::float8)::text AS qty FROM web_order_items WHERE order_id = ${orderId}::uuid ORDER BY line_number LIMIT 10`)).catch(() => []);
      const hist = (await this.list(schema, orderId)).slice(-9, -1)
        .map((m) => ({ from: m.sender_type === 'CUSTOMER' ? 'client' as const : 'shop' as const, text: m.body }));
      const co = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } });
      const context = `Loja: ${co?.name ?? 'loja online'}. Encomenda ${o.order_number}, estado ${o.status}` +
        `${o.total ? `, total ${Number(o.total).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) /* 10.000,25 — como na loja */} Kz` : ''}${items.length ? `. Artigos: ${items.map((i) => `${i.qty} × ${i.name}`).join('; ')}` : ''}.`;
      const reply = await this.shopAi.reply(`order|${schema}|${orderId}`, context, hist, customerText, { schema, email: o.email });
      if (!reply) return null;
      // Grava só se a equipa não respondeu enquanto a IA pensava (verificação e escrita atómicas).
      const name = await this.shopAi.name();
      const rows = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<OrderMessageRow[]>(Prisma.sql`
        INSERT INTO order_messages (order_id, sender_type, sender_id, sender_name, body)
        SELECT ${orderId}::uuid, 'ASSISTANT', NULL, ${name}, ${reply.text}
        WHERE NOT EXISTS (SELECT 1 FROM order_messages WHERE order_id = ${orderId}::uuid AND sender_type = 'STAFF')
        RETURNING *`));
      const row = rows[0];
      if (!row) return null;
      this.realtime.publishToOrder(schema, orderId, 'order.message', row);
      this.realtime.publish(schema, 'order.message', row);
      return { row, needHuman: reply.needHuman };
    } catch (err) {
      this.logger.debug(`IA da encomenda indisponível: ${err instanceof Error ? err.message : 'desconhecido'}`);
      return null;
    }
  }
}
