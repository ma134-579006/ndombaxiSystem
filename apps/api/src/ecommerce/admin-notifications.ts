import { Body, Controller, Delete, Get, Injectable, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsString } from 'class-validator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ROLE_LEVEL, Role } from '../rbac/roles.enum';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '@nexus/types';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenancy/tenant-context';
import { NotifyFanoutService, type WaReplyTarget } from '../common/notify/notify-fanout.service';
import { kz, type RichDetails } from '../common/mail/mail-template';

export interface AdminNotificationInput { kind: string; title: string; body?: string | null; section?: string | null; ref?: string | null; reply?: WaReplyTarget | null; push?: 'message' | 'notification'; exceptPhone?: string | null }

/**
 * Avisos das lojas online (loja da empresa e LPS Kwanza) que também chegam aos SUPERVISORES:
 * encomendas, mensagens de associados/clientes, pedidos de afiliação, avaliações e reclamações.
 * O resto (saques, banimentos, avisos financeiros) fica para a gerência e o administrador,
 * que recebem TODOS os avisos.
 */
export const SUPERVISOR_KINDS = ['ORDER', 'BOOKING', 'SERVICE_REQUEST', 'APPOINTMENT', 'KWANZA_MESSAGE', 'KWANZA_REQUEST', 'KWANZA_REVIEW', 'KWANZA_COMPLAINT'] as const;
const forSupervisor = (kind: string) => (SUPERVISOR_KINDS as readonly string[]).includes(kind);

/**
 * Central de notificações do painel de cada empresa: encomendas da loja online, pedidos e
 * mensagens dos associados do LPS Kwanza, saques… Cada notificação pode ser marcada como lida
 * ou eliminada (uma a uma ou várias de uma vez).
 */
@Injectable()
export class AdminNotificationsService {
  constructor(private readonly prisma: PrismaService, private readonly fanout: NotifyFanoutService) {}

  async push(schema: string, n: AdminNotificationInput): Promise<void> {
    // Também por e-mail e WhatsApp — enviados pelo servidor, chegam mesmo a quem não está online.
    // Por nível de acesso: avisos das lojas online (encomendas, mensagens, pedidos, avaliações,
    // reclamações) → supervisor de turno para cima; os restantes (saques…) → gerente de loja para
    // cima. O administrador da empresa recebe sempre tudo. Encomendas levam cliente, entrega e produtos.
    const isOrder = n.kind === 'ORDER';
    const rich = isOrder && n.ref ? await this.orderDigest(schema, n.ref).catch(() => null) : null;
    // Encomendas e mensagens de associados: quem recebe pode responder no próprio WhatsApp.
    const reply = n.reply ?? (isOrder && n.ref ? { kind: 'ORDER', schema, target: n.ref } : null);
    this.fanout.toRole(schema, forSupervisor(n.kind) ? Role.SHIFT_SUPERVISOR : Role.STORE_MANAGER, { title: n.title, body: n.body, section: n.section, ref: n.ref, rich, reply, push: n.push, exceptPhone: n.exceptPhone ?? null });
    await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`
      INSERT INTO admin_notifications (kind, title, body, section, ref)
      VALUES (${n.kind.slice(0, 40)}, ${n.title.slice(0, 160)}, ${(n.body ?? '').slice(0, 400) || null}, ${n.section ?? null}, ${n.ref ?? null})`)).catch(() => undefined);
  }

  /** Resumo de uma encomenda online para a notificação: cliente, contacto, entrega, pagamento e produtos. */
  async orderDigest(schema: string, orderId: string): Promise<RichDetails | null> {
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
    return this.prisma.runInTenant(schema, async (tx) => {
      const o = (await tx.$queryRaw<{ order_number: string; customer_name: string | null; customer_phone: string | null; customer_email: string | null;
        shipping_address: string | null; province: string | null; municipality: string | null; neighborhood: string | null;
        payment_method: string | null; delivery_method: string | null; notes: string | null; net_total: unknown; iva_total: unknown; gross_total: unknown;
        coupon_discount: unknown; geo_lat: number | null; geo_lng: number | null }[]>(Prisma.sql`
        SELECT order_number, customer_name, customer_phone, customer_email, shipping_address, province, municipality, neighborhood,
               payment_method, delivery_method, notes, net_total, iva_total, gross_total, coupon_discount, geo_lat, geo_lng
        FROM web_orders WHERE id = ${orderId}::uuid`))[0];
      if (!o) return null;
      const items = await tx.$queryRaw<{ description: string; product_code: string | null; quantity: unknown; unit_price: unknown; gross_amount: unknown; image_url: string | null }[]>(Prisma.sql`
        SELECT i.description, i.product_code, i.quantity, i.unit_price, i.gross_amount, p.image_url
        FROM web_order_items i LEFT JOIN products p ON p.id = i.product_id
        WHERE i.order_id = ${orderId}::uuid ORDER BY i.line_number`);
      const n = (v: unknown) => Number(v ?? 0);
      const where = [o.shipping_address, o.neighborhood, o.municipality, o.province].filter((x) => x && String(x).trim()).join(', ');
      const details: Array<[string, string]> = [['Encomenda', o.order_number]];
      if (o.customer_name) details.push(['Cliente', o.customer_name]);
      if (o.customer_phone) details.push(['Telefone', o.customer_phone]);
      if (o.customer_email) details.push(['E-mail', o.customer_email]);
      details.push(['Entrega', o.delivery_method === 'PICKUP' ? 'Levantamento na loja' : `Entrega ao domicílio${where ? ` — ${where}` : ''}`]);
      if (o.geo_lat != null && o.geo_lng != null) details.push(['Localização GPS', `https://maps.google.com/?q=${o.geo_lat},${o.geo_lng}`]);
      if (o.payment_method) details.push(['Pagamento', o.payment_method]);
      if (o.notes) details.push(['Notas', o.notes.slice(0, 200)]);
      const totals: Array<[string, string]> = [['Subtotal (sem IVA)', kz(n(o.net_total))], ['IVA', kz(n(o.iva_total))]];
      if (n(o.coupon_discount) > 0) totals.push(['Desconto (cupão)', `− ${kz(n(o.coupon_discount))}`]);
      totals.push(['Total a pagar', kz(n(o.gross_total))]);
      return {
        details,
        items: items.map((i) => ({ name: i.description, code: i.product_code, qty: n(i.quantity), unit: n(i.unit_price), total: n(i.gross_amount), image: i.image_url })),
        totals,
      };
    });
  }

  /** `ordersOnly`: o supervisor de turno vê no sino só os avisos das lojas online (o resto é da gerência). */
  async list(schema: string, unreadOnly = false, ordersOnly = false) {
    const kinds = [...SUPERVISOR_KINDS];
    return this.prisma.runInTenant(schema, async (tx) => {
      const items = await tx.$queryRaw<{ id: string; kind: string; title: string; body: string | null; section: string | null; ref: string | null; read_at: Date | null; created_at: Date }[]>(Prisma.sql`
        SELECT id, kind, title, body, section, ref, read_at, created_at FROM admin_notifications
        WHERE (${unreadOnly} = FALSE OR read_at IS NULL) AND (${ordersOnly} = FALSE OR kind = ANY(${kinds}::text[])) ORDER BY created_at DESC LIMIT 200`);
      const unread = await tx.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n FROM admin_notifications WHERE read_at IS NULL AND (${ordersOnly} = FALSE OR kind = ANY(${kinds}::text[]))`);
      return {
        unread: Number(unread[0]?.n ?? 0),
        items: items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, body: i.body, section: i.section, ref: i.ref, read: !!i.read_at, createdAt: i.created_at.toISOString() })),
      };
    });
  }

  async read(schema: string, ids: string[] | 'all', read = true, ordersOnly = false) {
    // O supervisor só vê (e só pode marcar) os avisos das lojas online.
    const scope = ordersOnly ? Prisma.sql`AND kind = ANY(${[...SUPERVISOR_KINDS]}::text[])` : Prisma.empty;
    await this.prisma.runInTenant(schema, (tx) => (ids === 'all'
      ? tx.$executeRaw(Prisma.sql`UPDATE admin_notifications SET read_at = ${read ? Prisma.sql`now()` : null} WHERE ${read ? Prisma.sql`read_at IS NULL` : Prisma.sql`TRUE`} ${scope}`)
      : ids.length ? tx.$executeRaw(Prisma.sql`UPDATE admin_notifications SET read_at = ${read ? Prisma.sql`now()` : null} WHERE id = ANY(${ids}::uuid[]) ${scope}`) : Promise.resolve(0)));
    return { ok: true as const };
  }

  async remove(schema: string, ids: string[] | 'all') {
    await this.prisma.runInTenant(schema, (tx) => (ids === 'all'
      ? tx.$executeRaw(Prisma.sql`DELETE FROM admin_notifications`)
      : ids.length ? tx.$executeRaw(Prisma.sql`DELETE FROM admin_notifications WHERE id = ANY(${ids}::uuid[])`) : Promise.resolve(0)));
    return { ok: true as const };
  }
}

class IdsDto { @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) ids!: string[]; }

@ApiTags('notifications')
@Controller('notifications')
export class AdminNotificationsController {
  constructor(private readonly n: AdminNotificationsService, private readonly ctx: TenantContext) {}

  @Get() @Roles(Role.SHIFT_SUPERVISOR) @ApiOperation({ summary: 'Notificações do painel (mais recentes primeiro); o supervisor vê só as encomendas' })
  list(@Query('unread') unread?: string, @CurrentUser() user?: JwtPayload) {
    const ordersOnly = !user || ROLE_LEVEL[user.role as Role] > ROLE_LEVEL[Role.STORE_MANAGER];
    return this.n.list(this.ctx.requireTenantSchema(), unread === '1', ordersOnly);
  }

  @Post('read') @Roles(Role.SHIFT_SUPERVISOR) @ApiOperation({ summary: 'Marca como lidas' })
  read(@Body() d: IdsDto, @CurrentUser() user?: JwtPayload) {
    const ordersOnly = !user || ROLE_LEVEL[user.role as Role] > ROLE_LEVEL[Role.STORE_MANAGER];
    return this.n.read(this.ctx.requireTenantSchema(), d.ids, true, ordersOnly);
  }

  @Post('unread') @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Marca como não lidas' })
  unread(@Body() d: IdsDto) { return this.n.read(this.ctx.requireTenantSchema(), d.ids, false); }

  @Post('read-all') @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Marca todas como lidas' })
  readAll() { return this.n.read(this.ctx.requireTenantSchema(), 'all', true); }

  @Post('delete') @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Elimina as notificações indicadas' })
  removeMany(@Body() d: IdsDto) { return this.n.remove(this.ctx.requireTenantSchema(), d.ids); }

  @Delete('all') @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Elimina todas' })
  removeAll() { return this.n.remove(this.ctx.requireTenantSchema(), 'all'); }

  @Delete(':id') @Roles(Role.STORE_MANAGER) @ApiOperation({ summary: 'Elimina uma notificação' })
  remove(@Param('id') id: string) { return this.n.remove(this.ctx.requireTenantSchema(), [id]); }
}
