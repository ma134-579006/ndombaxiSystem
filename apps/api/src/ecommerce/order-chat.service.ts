import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AssistantService } from '../ai/assistant.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';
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
 * (disponível depois da encomenda aprovada/paga). Quando nenhum membro da
 * equipa está online, o assistente OpenManus responde automaticamente,
 * esclarecendo as dúvidas do cliente.
 */
@Injectable()
export class OrderChatService implements OnModuleInit {
  private readonly logger = new Logger(OrderChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly assistant: AssistantService,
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
      const u = link.userId ? await this.prisma.runInTenant(link.schema, (tx) => tx.$queryRaw<{ id: string; name: string }[]>(
        Prisma.sql`SELECT id::text AS id, name FROM users WHERE id = ${link.userId}::uuid AND is_active = TRUE`)).catch(() => []) : [];
      if (!u[0]) return;
      await this.postStaffMessage(link.schema, link.target, text, u[0].id, u[0].name);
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
    // A equipa (supervisor, gerente e administrador) recebe no WhatsApp e no telemóvel/computador;
    // responde ali mesmo e a resposta chega ao cliente.
    void this.toStaff(schema, orderId, message.sender_name, body).catch((e) => this.logger.warn(`aviso à equipa: ${(e as Error).message}`));
    if (viaWhatsapp) return { message };

    // Fallback OpenManus: se nenhum membro da equipa estiver online, responde já.
    if (!this.realtime.isStaffOnline(schema)) {
      const assistant = await this.replyWithAssistant(schema, orderId, body);
      if (assistant) return { message, assistant };
    }
    return { message };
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
    void this.toBuyer(schema, orderId, body).catch((e) => this.logger.warn(`aviso ao comprador: ${(e as Error).message}`));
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
  private async toBuyer(schema: string, orderId: string, body: string): Promise<void> {
    const { o, empresa, link } = await this.orderInfo(schema, orderId);
    if (!o?.customer_phone) return;
    await this.fanout.converse(o.customer_phone, empresa, `Mensagem de ${empresa} sobre a encomenda ${o.order_number}\n\n${body.slice(0, 1500)}`, link,
      { kind: 'ORDER_BUYER', schema, target: orderId });
  }

  /** Mensagem do cliente → equipa (WhatsApp com resposta + notificação). */
  private async toStaff(schema: string, orderId: string, who: string, body: string): Promise<void> {
    const { o } = await this.orderInfo(schema, orderId);
    await this.fanout.converseToRole(schema, Role.SHIFT_SUPERVISOR,
      `Mensagem de ${who} — encomenda ${o?.order_number ?? ''}\n\n«${body.slice(0, 1200)}»`,
      `?s=orders&ref=${encodeURIComponent(orderId)}`, { kind: 'ORDER', target: orderId });
  }

  /** Gera e regista uma resposta do assistente (best-effort). */
  private async replyWithAssistant(
    schema: string,
    orderId: string,
    customerText: string,
  ): Promise<OrderMessageRow | null> {
    try {
      const { displayName } = await this.assistant.greeting();
      const result = await this.assistant.chat(
        [
          {
            role: 'user',
            content: `Sou um cliente de uma loja online com uma encomenda já paga. ${customerText}`,
          },
        ],
        { channel: 'chat' },
      );
      return await this.insert(schema, orderId, 'ASSISTANT', displayName, result.reply);
    } catch (err) {
      // Sem provedor de IA configurado ou falha de rede — não bloqueia o chat.
      this.logger.debug(
        `Fallback OpenManus indisponível: ${err instanceof Error ? err.message : 'desconhecido'}`,
      );
      return null;
    }
  }
}
