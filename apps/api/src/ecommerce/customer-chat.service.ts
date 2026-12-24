import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotifyFanoutService, samePhone } from '../common/notify/notify-fanout.service';
import { Role } from '../rbac/roles.enum';
import { ShopAiService } from './shop-ai.service';

const STORE_URL = (process.env.STORE_URL || 'https://loja.lpsvendas.com.de').replace(/\/+$/, '');

export interface CustomerMsgRow {
  id: string;
  customer_id: string;
  sender_type: 'CUSTOMER' | 'STAFF' | 'ASSISTANT';
  sender_id: string | null;
  sender_name: string;
  body: string;
  /** Produtos de que o assistente fala (a loja mostra-os com foto e preço). */
  product_codes?: string[] | null;
  created_at: Date;
}
export interface CustomerContactRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  online: boolean;
  last_seen_at: Date | null;
  unread: number;
  last_at: Date | null;
}

const ONLINE_C = Prisma.sql`(c.last_seen_at IS NOT NULL AND c.last_seen_at > now() - interval '45 seconds')`;

/**
 * Chat LIVRE entre a equipa (gestor/caixa) e os clientes registados da loja
 * online — sem precisar de encomenda. Presença (online/offline) dos dois lados,
 * não-lidas por cliente, e apagar mensagens (estilo rede social).
 */
@Injectable()
export class CustomerChatService implements OnModuleInit {
  private readonly log = new Logger(CustomerChatService.name);
  constructor(private readonly prisma: PrismaService, private readonly fanout: NotifyFanoutService, private readonly shopAi: ShopAiService) {}

  /**
   * Ponte com o WhatsApp: a equipa recebe as mensagens do cliente e responde no WhatsApp
   * (CCHAT); o cliente recebe as respostas no WhatsApp e responde ali (CCHAT_C). Tudo fica
   * também na conversa do sistema.
   */
  onModuleInit(): void {
    this.fanout.onReply('CCHAT', async ({ text, link }) => {
      if (!link.schema) return;
      const u = await this.fanout.staffMember(link.schema, link.userId);
      if (u) await this.staffSend(link.schema, link.target, u, text);
    });
    this.fanout.onReply('CCHAT_C', async ({ text, link }) => {
      if (!link.schema) return;
      const rows = await this.prisma.runInTenant(link.schema, (tx) => tx.$queryRaw<CustomerMsgRow[]>(Prisma.sql`
        INSERT INTO customer_messages (customer_id, sender_type, sender_name, body)
        SELECT id, 'CUSTOMER', name, ${text} FROM customers WHERE id = ${link.target}::uuid
        RETURNING id, customer_id, sender_type, sender_id, sender_name, body, created_at`));
      if (rows[0]) void this.afterCustomer(link.schema, rows[0], true);
    });
  }

  /** Mensagem do cliente: a IA responde (se puder) e a equipa é avisada — com destaque se a IA não soube. */
  private async afterCustomer(schema: string, m: CustomerMsgRow, viaWhatsapp: boolean): Promise<void> {
    void this.toStaff(schema, m, false, viaWhatsapp).catch((e) => this.log.warn(`aviso à equipa: ${(e as Error).message}`));
    const needHuman = await this.aiReply(schema, m, viaWhatsapp).catch((e) => { this.log.warn(`IA: ${(e as Error).message}`); return false; });
    if (needHuman) await this.toStaff(schema, m, true, viaWhatsapp).catch(() => undefined);
  }

  private async toStaff(schema: string, m: CustomerMsgRow, needHuman = false, viaWhatsapp = false): Promise<void> {
    // O cliente que também é da equipa (mesmo número) não recebe a própria mensagem — só quando
    // escreveu desse WhatsApp (número provado pela Meta); senão ninguém da equipa fica de fora.
    const own = viaWhatsapp ? await this.customerPhone(schema, m.customer_id) : null;
    if (needHuman) {
      await this.fanout.converseToRole(schema, Role.SHIFT_SUPERVISOR, `⚠ O cliente ${m.sender_name} precisa de uma pessoa da equipa`, '', { kind: 'CCHAT', target: m.customer_id }, 'notification', own);
      return;
    }
    await this.fanout.converseToRole(schema, Role.SHIFT_SUPERVISOR, `Mensagem do cliente ${m.sender_name}\n\n«${m.body.slice(0, 1200)}»`, '', { kind: 'CCHAT', target: m.customer_id }, 'message', own);
  }

  private async customerPhone(schema: string, customerId: string): Promise<string | null> {
    const c = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ phone: string | null }[]>(Prisma.sql`SELECT phone FROM customers WHERE id = ${customerId}::uuid`)).catch(() => []);
    return c[0]?.phone ?? null;
  }

  /**
   * A IA do LPS Vendas responde ao cliente enquanto ninguém da equipa respondeu nas últimas 24 h.
   * Sem IA disponível não responde nada: a mensagem fica à espera da equipa.
   */
  private async aiReply(schema: string, m: CustomerMsgRow, viaWhatsapp: boolean): Promise<boolean> {
    const hist = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ sender_type: string; body: string; created_at: Date }[]>(Prisma.sql`
      SELECT sender_type, body, created_at FROM customer_messages
      WHERE customer_id = ${m.customer_id}::uuid AND deleted_at IS NULL AND id <> ${m.id}::uuid
      ORDER BY created_at DESC LIMIT 12`));
    const human = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT 1 AS n FROM customer_messages WHERE customer_id = ${m.customer_id}::uuid AND sender_type = 'STAFF' AND created_at > now() - interval '24 hours' LIMIT 1`));
    if (human.length) return false;
    const co = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } });
    const reply = await this.shopAi.reply(`cchat|${schema}|${m.customer_id}`, `Loja online: ${co?.name ?? 'loja'}. Cliente: ${m.sender_name}.`,
      hist.slice(0, 8).reverse().map((h) => ({ from: h.sender_type === 'CUSTOMER' ? 'client' as const : 'shop' as const, text: h.body })), m.body, { schema, customerId: m.customer_id });
    if (!reply) return false;
    // A equipa pode ter respondido entretanto: nesse caso a IA cala-se.
    const name = await this.shopAi.name();
    const rows = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<CustomerMsgRow[]>(Prisma.sql`
      INSERT INTO customer_messages (customer_id, sender_type, sender_name, body, product_codes)
      SELECT ${m.customer_id}::uuid, 'ASSISTANT', ${name}, ${reply.text}, ${reply.products?.length ? reply.products : null}::text[]
      WHERE NOT EXISTS (SELECT 1 FROM customer_messages WHERE customer_id = ${m.customer_id}::uuid AND sender_type = 'STAFF' AND created_at > ${m.created_at})
      RETURNING id, customer_id, sender_type, sender_id, sender_name, body, created_at`));
    if (rows[0] && viaWhatsapp) await this.toCustomer(schema, rows[0]);
    return !!rows[0] && reply.needHuman;
  }

  private async toCustomer(schema: string, m: CustomerMsgRow): Promise<void> {
    const c = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ phone: string | null }[]>(Prisma.sql`SELECT phone FROM customers WHERE id = ${m.customer_id}::uuid`)))[0];
    if (!c?.phone) return;
    // Quem escreveu (equipa) não recebe a própria mensagem se também for este cliente.
    if (m.sender_id && samePhone(c.phone, await this.fanout.userPhone(schema, m.sender_id))) return;
    const co = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true, code: true } });
    await this.fanout.converse(c.phone, co?.name ?? 'Loja', `Mensagem de ${co?.name ?? 'a loja'} (${m.sender_name})\n\n${m.body.slice(0, 1500)}`,
      `${STORE_URL}/${encodeURIComponent(co?.code ?? '')}`, { kind: 'CCHAT_C', schema, target: m.customer_id });
  }

  // ── Lado da EQUIPA (staff autenticado) ─────────────────────
  /** Clientes para conversar (com online + não-lidas). Os 100 mais relevantes. */
  contacts(schema: string): Promise<CustomerContactRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<CustomerContactRow[]>(
        Prisma.sql`
          SELECT c.id, c.name, c.email, c.phone, ${ONLINE_C} AS online, c.last_seen_at,
            (SELECT COUNT(*)::int FROM customer_messages m
               WHERE m.customer_id = c.id AND m.sender_type = 'CUSTOMER' AND m.deleted_at IS NULL
                 AND m.created_at > COALESCE(c.staff_read_at, to_timestamp(0))) AS unread,
            (SELECT MAX(m2.created_at) FROM customer_messages m2 WHERE m2.customer_id = c.id AND m2.deleted_at IS NULL) AS last_at
          FROM customers c
          ORDER BY unread DESC, online DESC, last_at DESC NULLS LAST, c.last_seen_at DESC NULLS LAST, c.name
          LIMIT 100`,
      ),
    );
  }

  staffMessages(schema: string, customerId: string): Promise<CustomerMsgRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<CustomerMsgRow[]>(
        Prisma.sql`SELECT id, customer_id, sender_type, sender_id, sender_name, body, product_codes, created_at
                   FROM customer_messages WHERE customer_id = ${customerId}::uuid AND deleted_at IS NULL
                   ORDER BY created_at ASC LIMIT 300`,
      ),
    );
  }

  async staffSend(schema: string, customerId: string, sender: { id: string; name: string }, body: string): Promise<CustomerMsgRow> {
    const text = body.trim().slice(0, 2000);
    if (!text) throw new BadRequestException('Mensagem vazia.');
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<CustomerMsgRow[]>(
        Prisma.sql`INSERT INTO customer_messages (customer_id, sender_type, sender_id, sender_name, body)
                   VALUES (${customerId}::uuid, 'STAFF', ${sender.id}::uuid, ${sender.name}, ${text})
                   RETURNING id, customer_id, sender_type, sender_id, sender_name, body, created_at`,
      ),
    );
    if (rows[0]) void this.toCustomer(schema, rows[0]).catch((e) => this.log.warn(`aviso ao cliente: ${(e as Error).message}`));
    return rows[0];
  }

  async staffRead(schema: string, customerId: string): Promise<{ ok: true }> {
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(Prisma.sql`UPDATE customers SET staff_read_at = now() WHERE id = ${customerId}::uuid`),
    );
    return { ok: true };
  }

  async remove(schema: string, ids: string[]): Promise<{ deleted: number }> {
    if (!ids.length) return { deleted: 0 };
    return this.prisma.runInTenant(schema, async (tx) => {
      const idList = Prisma.join(ids.map((i) => Prisma.sql`${i}::uuid`));
      const n = await tx.$executeRaw(
        Prisma.sql`UPDATE customer_messages SET deleted_at = now() WHERE id IN (${idList}) AND deleted_at IS NULL`,
      );
      return { deleted: Number(n) };
    });
  }

  async staffUnread(schema: string): Promise<{ count: number }> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS n FROM customer_messages m
                   JOIN customers c ON c.id = m.customer_id
                   WHERE m.sender_type = 'CUSTOMER' AND m.deleted_at IS NULL
                     AND m.created_at > COALESCE(c.staff_read_at, to_timestamp(0))`,
      ),
    );
    return { count: rows[0]?.n ?? 0 };
  }

  // ── Lado do CLIENTE (token de cliente → email) ─────────────
  private async resolveCustomer(tx: Prisma.TransactionClient, email: string): Promise<{ id: string; name: string } | null> {
    const r = await tx.$queryRaw<{ id: string; name: string }[]>(
      Prisma.sql`SELECT id, name FROM customers WHERE lower(email) = ${email.toLowerCase()} LIMIT 1`,
    );
    return r[0] ?? null;
  }

  /** Conversa do cliente com a loja + se há equipa online. Marca presença e lido. */
  async customerThread(schema: string, email: string): Promise<{ messages: CustomerMsgRow[]; staffOnline: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const c = await this.resolveCustomer(tx, email);
      if (!c) return { messages: [], staffOnline: false };
      await tx.$executeRaw(Prisma.sql`UPDATE customers SET last_seen_at = now(), customer_read_at = now() WHERE id = ${c.id}::uuid`);
      const messages = await tx.$queryRaw<CustomerMsgRow[]>(
        Prisma.sql`SELECT id, customer_id, sender_type, sender_id, sender_name, body, product_codes, created_at
                   FROM customer_messages WHERE customer_id = ${c.id}::uuid AND deleted_at IS NULL
                   ORDER BY created_at ASC LIMIT 300`,
      );
      const on = await tx.$queryRaw<{ online: boolean }[]>(
        Prisma.sql`SELECT EXISTS (SELECT 1 FROM users WHERE is_active = TRUE AND last_seen_at > now() - interval '45 seconds') AS online`,
      );
      return { messages, staffOnline: !!on[0]?.online };
    });
  }

  async customerSend(schema: string, email: string, name: string | undefined, body: string): Promise<CustomerMsgRow> {
    const text = body.trim().slice(0, 2000);
    if (!text) throw new BadRequestException('Mensagem vazia.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const c = await this.resolveCustomer(tx, email);
      if (!c) throw new BadRequestException('Cliente não encontrado.');
      await tx.$executeRaw(Prisma.sql`UPDATE customers SET last_seen_at = now() WHERE id = ${c.id}::uuid`);
      const rows = await tx.$queryRaw<CustomerMsgRow[]>(
        Prisma.sql`INSERT INTO customer_messages (customer_id, sender_type, sender_name, body)
                   VALUES (${c.id}::uuid, 'CUSTOMER', ${name?.trim() || c.name}, ${text})
                   RETURNING id, customer_id, sender_type, sender_id, sender_name, body, created_at`,
      );
      return rows[0];
    }).then((row) => {
      void this.afterCustomer(schema, row, false);
      return row;
    });
  }
}
