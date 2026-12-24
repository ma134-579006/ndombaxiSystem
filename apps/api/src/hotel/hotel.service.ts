import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { round2 } from '@nexus/agt-xml';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import type { EmitLineInput } from '../pos/invoice.service';
import type { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { assertSameItems, grossOf, IVA_RATE, productLine, serviceLine, VerticalBillingService } from '../pos/vertical-billing.service';
import { luandaDate, luandaYear } from '../common/luanda-date';
import { NET_SALES } from '../common/net-sales';
import { assertInStore, inStore, type Worker } from '../common/vertical-scope';
import { Role, roleHasAtLeast } from '../rbac/roles.enum';

const RES_STATUS = ['BOOKED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW'];
const DAY = 86_400_000, MAX_NIGHTS = 365;
/** Dias entre duas datas AAAA-MM-DD. */
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const isDay = (v: string | undefined): v is string => { if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
const pt = (v: string): string => v.split('-').reverse().join('/');
/** Campo de texto a alterar: não enviado fica como está; vazio (null) apaga-se. */
const field = (col: Prisma.Sql, v: string | null | undefined): Prisma.Sql => (v === undefined ? col : Prisma.sql`${v?.trim() || null}`);
const TOTAL = (id: string) => Prisma.sql`(nights * rate) + COALESCE((SELECT SUM(ROUND(unit_price * quantity, 2)) FROM hotel_folio_items WHERE reservation_id = ${id}::uuid), 0)`;
/** Estado que a receção vê: o físico do quarto e, se estiver livre, «reservado» quando há uma chegada para hoje (ou em atraso). */
const ROOM_STATE = Prisma.sql`CASE WHEN r.status IN ('AVAILABLE','RESERVED') THEN CASE WHEN EXISTS (SELECT 1 FROM hotel_reservations x WHERE x.room_id = r.id
  AND x.status = 'BOOKED' AND x.check_in <= CURRENT_DATE AND x.check_out > CURRENT_DATE) THEN 'RESERVED' ELSE 'AVAILABLE' END ELSE r.status END`;

interface Reservation {
  id: string; number: string; room_id: string | null; room_name: string | null; guest_name: string | null; guest_phone: string | null; customer_id: string | null;
  check_in: string; check_out: string; nights: number; rate: string; guests: number; status: string; total: string; invoice_id: string | null; iva_code: string; store_id: string | null;
  source: string; confirmed_at: Date | null;
}

/** Hotelaria — quartos, reservas e conta do hóspede (folio). */
@Injectable()
export class HotelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: VerticalBillingService,
    private readonly audit: TenantAuditService,
  ) {}

  // ── Quartos ────────────────────────────────────────────────
  listRooms(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT r.id, r.code, r.name, r.room_type, r.category, r.floor, r.capacity, r.rate, r.iva_code, r.photo_url, ${ROOM_STATE} AS status, r.sort_order
        FROM hotel_rooms r WHERE r.is_active = TRUE AND ${inStore(Prisma.sql`r.store_id`, storeId)} ORDER BY r.sort_order, r.code`));
  }

  async createRoom(schema: string, dto: { code?: string; name: string; roomType?: string; category?: string; floor?: string; capacity?: number; rate?: number; ivaCode?: string; photoUrl?: string }, storeId?: string | null) {
    const name = dto.name?.trim(); if (!name) throw new BadRequestException('Indique o nome do quarto.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const code = dto.code?.trim() || name;
      const same = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM hotel_rooms WHERE is_active = TRUE AND lower(code) = lower(${code}) AND ${inStore(Prisma.sql`store_id`, storeId)} LIMIT 1`);
      if (same[0]) throw new BadRequestException(`Já existe um quarto com o número «${code}».`);
      return tx.$queryRaw(Prisma.sql`INSERT INTO hotel_rooms (code, name, room_type, category, floor, capacity, rate, iva_code, photo_url, store_id)
        VALUES (${code}, ${name}, ${dto.roomType?.trim() || null}, ${dto.category?.trim() || null}, ${dto.floor?.trim() || null}, ${dto.capacity ?? 2}, ${dto.rate ?? 0},
                ${dto.ivaCode ?? 'NOR'}, ${dto.photoUrl || null}, ${storeId ?? null}::uuid)
        RETURNING id, code, name, room_type, category, floor, capacity, rate, iva_code, photo_url, status, sort_order`);
    });
  }

  /** Preço, IVA, nome, foto… As reservas já feitas mantêm o preço combinado. */
  async updateRoom(schema: string, id: string, dto: { name?: string; roomType?: string; category?: string; floor?: string | null; capacity?: number; rate?: number; ivaCode?: string; photoUrl?: string }, w: Worker) {
    await this.prisma.runInTenant(schema, async (tx) => {
      await this.room(tx, id, w);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET name = COALESCE(${dto.name?.trim() || null}, name), room_type = COALESCE(${dto.roomType?.trim() || null}, room_type),
        category = COALESCE(${dto.category?.trim() || null}, category), floor = ${field(Prisma.sql`floor`, dto.floor)}, capacity = COALESCE(${dto.capacity ?? null}::int, capacity),
        rate = COALESCE(${dto.rate ?? null}::numeric, rate), iva_code = COALESCE(${dto.ivaCode ?? null}, iva_code), photo_url = COALESCE(${dto.photoUrl || null}, photo_url) WHERE id = ${id}::uuid`);
    });
    return { ok: true };
  }

  private async room(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>) {
    const r = (await tx.$queryRaw<{ id: string; name: string; rate: string; capacity: number | null; is_active: boolean; status: string; iva_code: string; store_id: string | null }[]>(
      Prisma.sql`SELECT id, name, rate, capacity, is_active, status, iva_code, store_id FROM hotel_rooms WHERE id = ${id}::uuid FOR UPDATE`))[0];
    if (!r) throw new NotFoundException('Quarto não encontrado.');
    assertInStore(r.store_id, w, 'Este quarto');
    return r;
  }
  private async guestIn(tx: Prisma.TransactionClient, roomId: string, except?: string): Promise<{ id: string; number: string; guest_name: string | null } | undefined> {
    return (await tx.$queryRaw<{ id: string; number: string; guest_name: string | null }[]>(Prisma.sql`SELECT id, number, guest_name FROM hotel_reservations
      WHERE room_id = ${roomId}::uuid AND status = 'CHECKED_IN' AND id <> ${except ?? '00000000-0000-0000-0000-000000000000'}::uuid LIMIT 1`))[0];
  }

  /**
   * Estado físico posto à mão: livre, limpeza, manutenção ou bloqueado. «Ocupado» e «reservado» vêm das reservas: antes punham-se
   * à mão e o mapa mostrava livre um quarto com um hóspede lá dentro.
   */
  async setRoomStatus(schema: string, id: string, status: string, w: Worker) {
    if (!['AVAILABLE', 'CLEANING', 'MAINTENANCE', 'BLOCKED'].includes(status)) throw new BadRequestException('«Ocupado» e «reservado» vêm das reservas: faça o check-in ou a reserva.');
    await this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.room(tx, id, w); const g = await this.guestIn(tx, id);
      if (g) throw new BadRequestException(`O ${r.name} tem um hóspede (${g.number}). Faça primeiro o check-out ou mude-o de quarto.`);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = ${status} WHERE id = ${id}::uuid`);
      if (status === 'AVAILABLE') await tx.$executeRaw(Prisma.sql`UPDATE hotel_housekeeping SET status = 'DONE', done_at = now() WHERE room_id = ${id}::uuid AND status = 'PENDING'`);
    });
    return { ok: true };
  }

  async removeRoom(schema: string, id: string, w: Worker) {
    await this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.room(tx, id, w);
      const live = await tx.$queryRaw<{ number: string }[]>(Prisma.sql`SELECT number FROM hotel_reservations WHERE room_id = ${id}::uuid AND status IN ('BOOKED','CHECKED_IN') ORDER BY check_in LIMIT 1`);
      if (live[0]) throw new BadRequestException(`O ${r.name} tem reservas ativas (${live[0].number}). Cancele-as ou mude-as de quarto primeiro.`);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET is_active = FALSE WHERE id = ${id}::uuid`);
    });
    return { ok: true };
  }

  /** Mapa de quartos com a reserva ativa (CHECKED_IN) de cada um e a próxima chegada. */
  roomMap(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT r.id, r.code, r.name, r.room_type, r.category, r.floor, r.capacity, r.rate, r.iva_code, ${ROOM_STATE} AS status,
          res.id AS reservation_id, res.guest_name, res.check_out, res.total AS res_total, (res.check_out < CURRENT_DATE) AS overdue,
          nxt.id AS next_id, nxt.guest_name AS next_guest, nxt.check_in AS next_check_in
        FROM hotel_rooms r
        LEFT JOIN LATERAL (
          SELECT id, guest_name, check_out, total FROM hotel_reservations
          WHERE room_id = r.id AND status = 'CHECKED_IN' ORDER BY check_in DESC LIMIT 1
        ) res ON TRUE
        LEFT JOIN LATERAL (
          SELECT id, guest_name, check_in FROM hotel_reservations
          WHERE room_id = r.id AND status = 'BOOKED' AND check_out > CURRENT_DATE ORDER BY check_in LIMIT 1
        ) nxt ON TRUE
        WHERE r.is_active = TRUE AND ${inStore(Prisma.sql`r.store_id`, storeId)} ORDER BY r.sort_order, r.code`));
  }

  // ── Reservas ───────────────────────────────────────────────
  list(schema: string, status?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT id, number, room_name, guest_name, guest_phone, check_in, check_out, nights, status, total, source, (source = 'ONLINE' AND status = 'BOOKED' AND confirmed_at IS NULL) AS to_confirm
        FROM hotel_reservations WHERE ${inStore(Prisma.sql`store_id`, storeId)} ${status && RES_STATUS.includes(status) ? Prisma.sql`AND status = ${status}` : Prisma.empty}
        ORDER BY (source = 'ONLINE' AND status = 'BOOKED' AND confirmed_at IS NULL) DESC, check_in DESC, created_at DESC LIMIT 300`));
  }

  /** Nº de reservas vindas da LOJA ONLINE ainda por confirmar. Antes não havia como as confirmar e o aviso nunca saía. */
  async pendingOnline(schema: string, storeId?: string | null): Promise<number> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM hotel_reservations WHERE source = 'ONLINE' AND status = 'BOOKED' AND confirmed_at IS NULL AND ${inStore(Prisma.sql`store_id`, storeId)}`));
    return rows[0]?.n ?? 0;
  }
  async confirm(schema: string, id: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w); if (r.status !== 'BOOKED') throw new BadRequestException('Só se confirma uma reserva por chegar.');
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET confirmed_at = COALESCE(confirmed_at, now()), updated_at = now() WHERE id = ${id}::uuid`);
      return { ok: true, number: r.number };
    });
  }

  /**
   * Quartos públicos (booking) para a loja. Se forem dadas datas, devolve só os
   * quartos LIVRES nesse período (sem reservas BOOKED/CHECKED_IN a sobrepor) e
   * exclui os bloqueados/manutenção. Sem datas, lista os ativos não bloqueados.
   * `except`: a reserva que se está a mudar de quarto não conta contra si própria.
   */
  publicRooms(schema: string, checkIn?: string, checkOut?: string, o: { storeId?: string | null; except?: string } = {}) {
    const dates = isDay(checkIn) && isDay(checkOut) && checkOut > checkIn;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT r.id, r.code, r.name, r.room_type, r.category, r.floor, r.capacity, r.rate, r.photo_url
        FROM hotel_rooms r WHERE r.is_active = TRUE AND r.status NOT IN ('MAINTENANCE','BLOCKED') AND ${inStore(Prisma.sql`r.store_id`, o.storeId)}
        ${dates ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM hotel_reservations res WHERE res.room_id = r.id AND ${this.busy(checkIn!, checkOut!, o.except)})` : Prisma.empty}
        ORDER BY r.sort_order, r.code`));
  }

  /** Uma reserva ocupa o quarto nestas datas? Quem já devia ter saído e continua lá dentro ocupa-o até sair. */
  private busy(checkIn: string, checkOut: string, except?: string): Prisma.Sql {
    return Prisma.sql`status IN ('BOOKED','CHECKED_IN') AND id <> ${except ?? '00000000-0000-0000-0000-000000000000'}::uuid
      AND check_in < ${checkOut}::date AND (CASE WHEN status = 'CHECKED_IN' THEN GREATEST(check_out, CURRENT_DATE + 1) ELSE check_out END) > ${checkIn}::date`;
  }
  private async assertFree(tx: Prisma.TransactionClient, roomId: string, checkIn: string, checkOut: string, except?: string): Promise<void> {
    const clash = await tx.$queryRaw<{ number: string; ci: string; co: string }[]>(Prisma.sql`SELECT number, to_char(check_in,'YYYY-MM-DD') AS ci, to_char(check_out,'YYYY-MM-DD') AS co
      FROM hotel_reservations WHERE room_id = ${roomId}::uuid AND ${this.busy(checkIn, checkOut, except)} ORDER BY check_in LIMIT 1`);
    if (clash[0]) throw new BadRequestException(`O quarto já tem a reserva ${clash[0].number}, de ${pt(clash[0].ci)} a ${pt(clash[0].co)}.`);
  }
  private checkDates(checkIn: string, checkOut: string, earliest: string): number {
    if (!isDay(checkIn) || !isDay(checkOut)) throw new BadRequestException('Datas inválidas (use AAAA-MM-DD).');
    const n = daysBetween(checkIn, checkOut);
    if (n <= 0) throw new BadRequestException('A data de saída tem de ser posterior à de entrada.');
    if (n > MAX_NIGHTS) throw new BadRequestException(`Uma reserva não pode passar de ${MAX_NIGHTS} noites.`);
    if (checkIn < earliest) throw new BadRequestException('A data de entrada já passou.');
    if (checkIn > luandaDate(Date.now() + 730 * DAY)) throw new BadRequestException('A data de entrada é longe de mais (máximo 2 anos).');
    return n;
  }

  async create(schema: string, w: Worker, dto: { roomId: string; guestName?: string; guestPhone?: string; guestEmail?: string; customerId?: string; notes?: string; checkIn: string; checkOut: string; guests?: number; source?: string }) {
    const online = dto.source === 'ONLINE';
    // À receção aceita-se a entrada de ontem: quem chega depois da meia-noite ainda paga a noite anterior.
    const nights = this.checkDates(dto.checkIn, dto.checkOut, luandaDate(Date.now() - (online ? 0 : DAY)));
    return this.prisma.runInTenant(schema, async (tx) => {
      // FOR UPDATE no quarto: reservas em simultâneo para as mesmas datas passavam ambas o teste de sobreposição.
      const room = await this.room(tx, dto.roomId, w);
      if (!room.is_active || ['MAINTENANCE', 'BLOCKED'].includes(room.status)) throw new BadRequestException('Quarto indisponível (desativado ou em manutenção).');
      if (room.capacity && (dto.guests ?? 1) > Number(room.capacity)) throw new BadRequestException(`O quarto tem capacidade para ${room.capacity} hóspede(s).`);
      await this.assertFree(tx, dto.roomId, dto.checkIn, dto.checkOut);
      const year = luandaYear();
      // Numeração: o COUNT(*)+1 dava números repetidos em simultâneo — serializa por empresa.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('hotel_reservation_number:' || current_schema()))`);
      const cnt = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COALESCE(MAX((regexp_match(number, '([0-9]+)$'))[1]::int), 0) AS n FROM hotel_reservations WHERE number LIKE ${`RES/${year}/%`}`);
      const number = `RES/${year}/${String((cnt[0]?.n ?? 0) + 1).padStart(4, '0')}`;
      const rows = await tx.$queryRaw<{ id: string; number: string }[]>(Prisma.sql`
        INSERT INTO hotel_reservations (number, room_id, room_name, guest_name, guest_phone, guest_email, customer_id, notes, check_in, check_out, nights, rate, iva_code, guests, total, created_by, source, store_id, confirmed_at)
        VALUES (${number}, ${dto.roomId}::uuid, ${room.name}, ${dto.guestName?.trim() || null}, ${dto.guestPhone?.trim() || null}, ${dto.guestEmail?.trim().toLowerCase() || null}, ${dto.customerId ?? null}::uuid, ${dto.notes?.trim() || null},
                ${dto.checkIn}::date, ${dto.checkOut}::date, ${nights}, ${Number(room.rate)}, ${room.iva_code}, ${dto.guests ?? 1}, ${Number(room.rate) * nights}, ${w.id}::uuid, ${online ? 'ONLINE' : 'MANUAL'},
                ${room.store_id ?? w.storeId}::uuid, ${online ? null : Prisma.sql`now()`})
        RETURNING id, number`);
      return { ...rows[0], roomName: room.name, nights, total: Number(room.rate) * nights };
    });
  }

  /** Bloqueia a reserva para a alterar e confirma a loja. */
  private async lock(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>): Promise<Reservation> {
    const r = (await tx.$queryRaw<Reservation[]>(Prisma.sql`SELECT id, number, room_id, room_name, guest_name, guest_phone, customer_id, to_char(check_in,'YYYY-MM-DD') AS check_in, to_char(check_out,'YYYY-MM-DD') AS check_out,
      nights, rate, guests, status, total, invoice_id, iva_code, store_id, source, confirmed_at FROM hotel_reservations WHERE id = ${id}::uuid FOR UPDATE`))[0];
    if (!r) throw new NotFoundException('Reserva não encontrada.');
    assertInStore(r.store_id, w, 'Esta reserva');
    return r;
  }
  /** O folio só muda enquanto a estadia está aberta (reservada ou em curso) e por faturar. */
  private assertOpen(r: Reservation): void {
    if (r.invoice_id || !['BOOKED', 'CHECKED_IN'].includes(r.status)) throw new BadRequestException('A conta desta reserva já está fechada (faturada ou cancelada).');
  }

  /** Corrigir a reserva: hóspede, contacto, notas e datas. Com o hóspede já dentro só se muda a saída. A diária combinada mantém-se. */
  async update(schema: string, id: string, dto: { guestName?: string | null; guestPhone?: string | null; guestEmail?: string | null; customerId?: string; notes?: string | null; guests?: number; checkIn?: string; checkOut?: string }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w); this.assertOpen(r);
      const checkIn = dto.checkIn ?? r.check_in, checkOut = dto.checkOut ?? r.check_out; let nights = r.nights;
      if (checkIn !== r.check_in || checkOut !== r.check_out) {
        if (r.status === 'CHECKED_IN' && checkIn !== r.check_in) throw new BadRequestException('O hóspede já entrou: a data de entrada não muda.');
        nights = this.checkDates(checkIn, checkOut, r.status === 'CHECKED_IN' || checkIn === r.check_in ? r.check_in : luandaDate(Date.now() - DAY));
        if (r.status === 'CHECKED_IN' && checkOut < luandaDate()) throw new BadRequestException('A nova saída já passou: faça o check-out.');
        if (r.room_id) { await this.room(tx, r.room_id, w); await this.assertFree(tx, r.room_id, checkIn, checkOut, id); }
      }
      if (dto.guests && r.room_id) { const room = await this.room(tx, r.room_id, w); if (room.capacity && dto.guests > Number(room.capacity)) throw new BadRequestException(`O quarto tem capacidade para ${room.capacity} hóspede(s).`); }
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET guest_name = ${field(Prisma.sql`guest_name`, dto.guestName)}, guest_phone = ${field(Prisma.sql`guest_phone`, dto.guestPhone)},
        guest_email = ${field(Prisma.sql`guest_email`, dto.guestEmail === null ? null : dto.guestEmail?.toLowerCase())}, customer_id = COALESCE(${dto.customerId ?? null}::uuid, customer_id), notes = ${field(Prisma.sql`notes`, dto.notes)},
        guests = COALESCE(${dto.guests ?? null}::int, guests), check_in = ${checkIn}::date, check_out = ${checkOut}::date, nights = ${nights}, updated_at = now() WHERE id = ${id}::uuid`);
      await this.recompute(tx, id);
      const out = await tx.$queryRaw<{ total: string }[]>(Prisma.sql`SELECT total FROM hotel_reservations WHERE id = ${id}::uuid`);
      return { ok: true, nights, checkIn, checkOut, total: Number(out[0]?.total) };
    });
  }

  /**
   * ESTENDER a estadia (hóspede fica mais noites): valida que a nova saída é posterior e que o quarto está LIVRE no período extra.
   * Mantém a diária congelada na reserva.
   */
  async extend(schema: string, id: string, newCheckOut: string, w: Worker) {
    const cur = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ co: string }[]>(Prisma.sql`SELECT to_char(check_out,'YYYY-MM-DD') AS co FROM hotel_reservations WHERE id = ${id}::uuid`));
    if (cur[0] && isDay(newCheckOut) && newCheckOut <= cur[0].co) throw new BadRequestException('A nova saída tem de ser posterior à atual.');
    return this.update(schema, id, { checkOut: newCheckOut }, w);
  }

  /** MUDAR DE QUARTO (avaria, pedido do hóspede): a conta segue com ele; o quarto antigo vai para limpeza. `useRate`: passa a pagar a diária do novo. */
  async changeRoom(schema: string, id: string, roomId: string, useRate: boolean, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w); this.assertOpen(r);
      if (r.room_id === roomId) throw new BadRequestException('A reserva já está neste quarto.');
      const room = await this.room(tx, roomId, w); const inside = r.status === 'CHECKED_IN';
      if (!room.is_active || ['MAINTENANCE', 'BLOCKED'].includes(room.status) || (inside && room.status === 'CLEANING')) throw new BadRequestException(`O ${room.name} não está pronto (limpeza, manutenção ou bloqueado).`);
      if (room.capacity && r.guests > Number(room.capacity)) throw new BadRequestException(`O quarto tem capacidade para ${room.capacity} hóspede(s).`);
      const from = inside && r.check_in < luandaDate() ? luandaDate() : r.check_in;
      await this.assertFree(tx, roomId, from, r.check_out > from ? r.check_out : luandaDate(Date.parse(`${from}T12:00:00+01:00`) + DAY), id);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET room_id = ${roomId}::uuid, room_name = ${room.name} ${useRate ? Prisma.sql`, rate = ${Number(room.rate)}, iva_code = ${room.iva_code}` : Prisma.empty}, updated_at = now() WHERE id = ${id}::uuid`);
      if (inside) { await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'OCCUPIED' WHERE id = ${roomId}::uuid`); await this.toCleaning(tx, r.room_id, r.room_name); }
      await this.recompute(tx, id);
      await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'HOTEL_ROOM_CHANGED', entity: 'hotel_reservation', entityId: id, details: { number: r.number, from: r.room_name, to: room.name, newRate: useRate ? Number(room.rate) : null } });
      return { ok: true, roomName: room.name };
    });
  }

  async get(schema: string, id: string, w: Pick<Worker, 'storeId'>) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRaw<(Record<string, unknown> & { store_id: string | null; check_in: string; check_out: string; nights: number; status: string })[]>(Prisma.sql`SELECT h.*, to_char(h.check_in,'YYYY-MM-DD') AS check_in, to_char(h.check_out,'YYYY-MM-DD') AS check_out,
        c.name AS customer_name, (h.source = 'ONLINE' AND h.status = 'BOOKED' AND h.confirmed_at IS NULL) AS to_confirm FROM hotel_reservations h LEFT JOIN customers c ON c.id = h.customer_id WHERE h.id = ${id}::uuid`);
      if (!r[0]) throw new NotFoundException('Reserva não encontrada.');
      assertInStore(r[0].store_id, w, 'Esta reserva');
      const folio = await tx.$queryRaw(Prisma.sql`SELECT id, product_code, description, unit_price, quantity, created_at
        FROM hotel_folio_items WHERE reservation_id = ${id}::uuid ORDER BY created_at`);
      // Noites até hoje: a receção vê logo se o hóspede sai antes ou se ficou além do combinado.
      return { reservation: { ...r[0], stayed: r[0].status === 'CHECKED_IN' ? Math.max(1, daysBetween(r[0].check_in, luandaDate())) : r[0].nights }, folio };
    });
  }

  /**
   * CHECK-OUT: fatura a estadia e os consumos, e o quarto vai para limpeza. As noites são as combinadas ou, se o hóspede ficou mais,
   * as que ficou (antes as noites a mais saíam de graça); quem sai antes pode pagar só as que ficou (`nights`). Cada consumo leva
   * o preço que o hóspede viu e o seu IVA. O pagamento é o verdadeiro, na caixa desta loja.
   */
  async invoice(schema: string, id: string, w: Worker, dto: VerticalPayDto & { nights?: number }) {
    const today = luandaDate();
    const { r, nights, lines, folio } = await this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w);
      if (r.invoice_id) throw new BadRequestException('Esta reserva já foi faturada.');
      if (r.status !== 'CHECKED_IN') throw new BadRequestException(r.status === 'BOOKED' ? 'O hóspede ainda não deu entrada: faça primeiro o check-in.' : 'Reserva cancelada — não se fatura.');
      const stayed = Math.max(1, daysBetween(r.check_in, today)), top = Math.max(r.nights, stayed), nights = dto.nights ?? top;
      if (!Number.isInteger(nights) || nights < 1 || nights > top) throw new BadRequestException(`Noites a cobrar: entre 1 e ${top}.`);
      const folio = await tx.$queryRaw<{ product_code: string | null; description: string; unit_price: string; quantity: string; iva_code: string | null; p_iva: string | null; stock_done: boolean }[]>(
        Prisma.sql`SELECT f.product_code, f.description, f.unit_price, f.quantity, f.iva_code, p.iva_code AS p_iva, f.stock_done FROM hotel_folio_items f LEFT JOIN products p ON p.id = f.product_id WHERE f.reservation_id = ${id}::uuid ORDER BY f.created_at`);
      const lines: EmitLineInput[] = Number(r.rate) > 0 ? [serviceLine(`Estadia (${nights} noite${nights === 1 ? '' : 's'}) - ${r.room_name ?? 'Quarto'}`, Number(r.rate), nights, r.iva_code)] : [];
      for (const it of folio) lines.push(it.product_code && it.p_iva ? productLine(it.product_code, Number(it.unit_price), it.p_iva, Number(it.quantity), it.stock_done) : serviceLine(it.description, Number(it.unit_price), Number(it.quantity), it.iva_code ?? 'NOR'));
      if (!lines.length) throw new BadRequestException('A reserva não tem valores para faturar.');
      return { r, nights, lines, folio };
    });
    const inv = await this.billing.bill(schema, { ...w, storeId: r.store_id ?? w.storeId }, { source: 'HOTEL', id, already: 'Esta reserva já foi faturada.' }, lines, { ...dto, customerId: dto.customerId ?? r.customer_id ?? undefined }, { onIssued: async (tx, inv) => {
      const n = await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET invoice_id = ${inv.id}::uuid, status = 'CHECKED_OUT', nights = ${nights}, checked_out_at = now(),
        check_out = GREATEST(check_in + 1, CURRENT_DATE), customer_id = COALESCE(${dto.customerId ?? null}::uuid, customer_id), updated_at = now() WHERE id = ${id}::uuid AND invoice_id IS NULL`);
      if (!n) throw new BadRequestException('Esta reserva já foi faturada.');
      await assertSameItems(tx, Prisma.sql`hotel_folio_items WHERE reservation_id = ${id}::uuid`, folio);
      await this.recompute(tx, id);
      await this.toCleaning(tx, r.room_id, r.room_name);
      if (nights !== r.nights) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'HOTEL_NIGHTS_CHANGED', entity: 'hotel_reservation', entityId: id, details: { number: r.number, booked: r.nights, charged: nights, invoice: inv.number } });
    } });
    return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, fiscal: inv.fiscal };
  }

  private async recompute(tx: Prisma.TransactionClient, id: string) {
    await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET total = ${TOTAL(id)}, updated_at = now() WHERE id = ${id}::uuid`);
  }

  async addFolio(schema: string, id: string, dto: { productCode?: string; description?: string; unitPrice?: number; quantity?: number; ivaCode?: string }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w); this.assertOpen(r);
      const qty = dto.quantity && dto.quantity > 0 ? dto.quantity : 1;
      let description = dto.description?.trim() || '', price = dto.unitPrice ?? 0, productId: string | null = null, productCode: string | null = null;
      if (dto.productCode) {
        const p = await tx.$queryRaw<{ id: string; name: string; unit_price: string; iva_code: string }[]>(
          Prisma.sql`SELECT id, name, unit_price, iva_code FROM products WHERE code = ${dto.productCode} AND is_active = TRUE LIMIT 1`);
        if (!p[0]) throw new NotFoundException('Produto não encontrado.');
        productId = p[0].id; productCode = dto.productCode; description = description || p[0].name; price = grossOf(p[0].unit_price, p[0].iva_code);
      }
      if (!description) throw new BadRequestException('Indique a descrição do consumo.');
      if (!productCode && !(price > 0)) throw new BadRequestException('Indique o preço do consumo.');
      await tx.$executeRaw(Prisma.sql`INSERT INTO hotel_folio_items (reservation_id, product_id, product_code, description, unit_price, quantity, iva_code, created_by)
        VALUES (${id}::uuid, ${productId}::uuid, ${productCode}, ${description}, ${price}, ${qty}, ${productCode ? null : dto.ivaCode && dto.ivaCode in IVA_RATE ? dto.ivaCode : 'NOR'}, ${w.id}::uuid)`);
      await this.recompute(tx, id);
      return { ok: true };
    });
  }

  async removeFolio(schema: string, itemId: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const it = await tx.$queryRaw<{ reservation_id: string; description: string; unit_price: string; quantity: string; stock_done: boolean }[]>(Prisma.sql`SELECT reservation_id, description, unit_price, quantity, stock_done FROM hotel_folio_items WHERE id = ${itemId}::uuid`);
      if (!it[0]) return { ok: true };
      const r = await this.lock(tx, it[0].reservation_id, w); this.assertOpen(r);
      // O que veio do restaurante já foi comido: só a gerência o tira da conta.
      if (it[0].stock_done && !roleHasAtLeast(w.role as Role, Role.STORE_MANAGER)) throw new ForbiddenException('Este consumo veio do restaurante: só a gerência o pode retirar.');
      await tx.$executeRaw(Prisma.sql`DELETE FROM hotel_folio_items WHERE id = ${itemId}::uuid`);
      await this.recompute(tx, r.id);
      await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'HOTEL_FOLIO_REMOVED', entity: 'hotel_reservation', entityId: r.id, details: { number: r.number, room: r.room_name, item: it[0].description, quantity: Number(it[0].quantity), unitPrice: Number(it[0].unit_price) } });
      return { ok: true };
    });
  }

  /** Entrada, cancelamento, não comparência e reativação. O check-out faz-se ao faturar. */
  async setStatus(schema: string, id: string, status: string, w: Worker, reason?: string) {
    if (!RES_STATUS.includes(status)) throw new BadRequestException('Estado inválido.');
    const today = luandaDate(), why = (reason ?? '').trim();
    await this.prisma.runInTenant(schema, async (tx) => {
      const r = await this.lock(tx, id, w);
      if (r.status === status) return;
      // Máquina de estados: faturada = fechada; check-out só pela fatura.
      if (r.invoice_id) throw new BadRequestException('Reserva já faturada — o estado já não pode ser alterado (anule a fatura).');
      if (status === 'CHECKED_OUT') throw new BadRequestException('O check-out faz-se ao faturar a reserva.');
      const allowed: Record<string, string[]> = { BOOKED: ['CHECKED_IN', 'CANCELLED', 'NO_SHOW'], CHECKED_IN: ['CANCELLED'], CHECKED_OUT: [], CANCELLED: ['BOOKED'], NO_SHOW: ['BOOKED', 'CANCELLED'] };
      if (!(allowed[r.status] ?? []).includes(status)) throw new BadRequestException(r.status === 'CHECKED_IN' ? 'O hóspede já entrou.' : 'Esta reserva já não pode mudar para esse estado.');
      if (status === 'CHECKED_IN') {
        if (r.check_in > today) throw new BadRequestException(`A reserva é para ${pt(r.check_in)}. Se o hóspede chegou antes, mude primeiro a data de entrada.`);
        if (r.check_out <= today) throw new BadRequestException(`A reserva acabou a ${pt(r.check_out)}. Mude primeiro as datas.`);
        const room = r.room_id ? await this.room(tx, r.room_id, w) : null; if (!room || !room.is_active) throw new BadRequestException('O quarto desta reserva já não existe: escolha outro.');
        const g = await this.guestIn(tx, room.id, id);
        if (g) throw new ConflictException(`O ${room.name} ainda tem um hóspede (${g.number}${g.guest_name ? `, ${g.guest_name}` : ''}). Faça o check-out dele ou mude de quarto.`);
        const why2: Record<string, string> = { CLEANING: 'está em limpeza: conclua-a primeiro ou mude de quarto', MAINTENANCE: 'está em manutenção: mude de quarto', BLOCKED: 'está bloqueado: mude de quarto' };
        if (why2[room.status]) throw new ConflictException(`O ${room.name} ${why2[room.status]}.`);
        await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'OCCUPIED' WHERE id = ${room.id}::uuid`);
      }
      if (status === 'BOOKED') { // reativar: o quarto pode ter sido vendido a outro entretanto
        if (r.check_out <= today) throw new BadRequestException('As datas desta reserva já passaram: crie uma nova.');
        if (r.room_id) { const room = await this.room(tx, r.room_id, w); if (!room.is_active) throw new BadRequestException('O quarto desta reserva já não existe.'); await this.assertFree(tx, r.room_id, r.check_in, r.check_out, id); }
      }
      if (status === 'NO_SHOW' && r.check_in >= today) throw new BadRequestException('Ainda não passou o dia da chegada.');
      if (r.status === 'CHECKED_IN' && status === 'CANCELLED') {
        // Anular uma estadia em curso apaga uma conta com dinheiro dentro: só a gerência, com o motivo escrito.
        if (!roleHasAtLeast(w.role as Role, Role.STORE_MANAGER)) throw new ForbiddenException('O hóspede já entrou: só a gerência pode anular a estadia. Para ele sair, faça o check-out.');
        if (why.length < 3) throw new BadRequestException('Indique o motivo da anulação (mínimo 3 caracteres).');
        await this.toCleaning(tx, r.room_id, r.room_name);
      }
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_reservations SET status = ${status}, updated_at = now(), checked_in_at = ${status === 'CHECKED_IN' ? Prisma.sql`now()` : Prisma.sql`checked_in_at`},
        confirmed_at = ${status === 'CHECKED_IN' ? Prisma.sql`COALESCE(confirmed_at, now())` : Prisma.sql`confirmed_at`}, cancel_reason = ${status === 'CANCELLED' || status === 'NO_SHOW' ? why || null : null} WHERE id = ${id}::uuid`);
      if (status !== 'CHECKED_IN') await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: `HOTEL_${status === 'BOOKED' ? 'REACTIVATED' : status}`, entity: 'hotel_reservation', entityId: id,
        details: { number: r.number, room: r.room_name, guest: r.guest_name, from: r.status, total: Number(r.total), reason: why || null } });
    });
    return { ok: true };
  }

  /** Quarto que fica vazio: vai para LIMPEZA e gera a tarefa, se não houver já uma. */
  private async toCleaning(tx: Prisma.TransactionClient, roomId: string | null, roomName: string | null): Promise<void> {
    if (!roomId) return;
    await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'CLEANING' WHERE id = ${roomId}::uuid AND status NOT IN ('MAINTENANCE','BLOCKED')`);
    await tx.$executeRaw(Prisma.sql`INSERT INTO hotel_housekeeping (room_id, room_name, task, status) SELECT ${roomId}::uuid, ${roomName}, 'CLEAN', 'PENDING'
      WHERE NOT EXISTS (SELECT 1 FROM hotel_housekeeping WHERE room_id = ${roomId}::uuid AND status = 'PENDING')`);
  }

  // ── Housekeeping (limpeza) ─────────────────────────────────
  listHousekeeping(schema: string, status?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT h.id, h.room_id, h.room_name, h.task, h.status, h.assigned_to, h.notes, h.created_at, h.done_at
        FROM hotel_housekeeping h LEFT JOIN hotel_rooms r ON r.id = h.room_id WHERE ${inStore(Prisma.sql`r.store_id`, storeId)}
        ${status === 'DONE' || status === 'PENDING' ? Prisma.sql`AND h.status = ${status}` : Prisma.empty} ORDER BY (h.status='PENDING') DESC, h.created_at DESC LIMIT 300`));
  }

  async createHousekeeping(schema: string, dto: { roomId: string; task?: string; assignedTo?: string; notes?: string }, w: Worker) {
    const task = ['CLEAN', 'CHANGE_LINEN', 'INSPECT'].includes(dto.task ?? '') ? dto.task : 'CLEAN';
    return this.prisma.runInTenant(schema, async (tx) => {
      const room = await this.room(tx, dto.roomId, w);
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO hotel_housekeeping (room_id, room_name, task, status, assigned_to, notes)
        VALUES (${dto.roomId}::uuid, ${room.name}, ${task}, 'PENDING', ${dto.assignedTo?.trim() || null}, ${dto.notes?.trim() || null}) RETURNING id`);
      // Quarto livre entra em limpeza enquanto a tarefa estiver pendente. Com um hóspede lá dentro continua ocupado.
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'CLEANING' WHERE id = ${dto.roomId}::uuid AND status IN ('AVAILABLE','RESERVED')`);
      return rows[0];
    });
  }

  /** Conclui a limpeza: se não restarem tarefas pendentes, o quarto fica disponível. */
  async doneHousekeeping(schema: string, id: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const hk = await tx.$queryRaw<{ room_id: string | null }[]>(Prisma.sql`SELECT room_id FROM hotel_housekeeping WHERE id = ${id}::uuid FOR UPDATE`);
      if (!hk[0]) throw new NotFoundException('Tarefa não encontrada.');
      const roomId = hk[0].room_id; if (roomId) await this.room(tx, roomId, w);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_housekeeping SET status = 'DONE', done_at = COALESCE(done_at, now()) WHERE id = ${id}::uuid`);
      if (roomId) await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'AVAILABLE' WHERE id = ${roomId}::uuid AND status = 'CLEANING'
        AND NOT EXISTS (SELECT 1 FROM hotel_housekeeping WHERE room_id = ${roomId}::uuid AND status = 'PENDING')`);
      return { ok: true };
    });
  }

  // ── Manutenção ─────────────────────────────────────────────
  listMaintenance(schema: string, status?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT m.id, m.room_id, m.room_name, m.problem, m.status, m.assigned_to, m.created_at, m.done_at
        FROM hotel_maintenance m LEFT JOIN hotel_rooms r ON r.id = m.room_id WHERE ${inStore(Prisma.sql`r.store_id`, storeId)}
        ${['OPEN', 'IN_REPAIR', 'DONE'].includes(status ?? '') ? Prisma.sql`AND m.status = ${status}` : Prisma.empty} ORDER BY (m.status<>'DONE') DESC, m.created_at DESC LIMIT 300`));
  }

  async createMaintenance(schema: string, dto: { roomId: string; problem: string; assignedTo?: string }, w: Worker) {
    if (!dto.problem?.trim()) throw new BadRequestException('Descreva o problema.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const room = await this.room(tx, dto.roomId, w);
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO hotel_maintenance (room_id, room_name, problem, status, assigned_to)
        VALUES (${dto.roomId}::uuid, ${room.name}, ${dto.problem.trim()}, 'OPEN', ${dto.assignedTo?.trim() || null}) RETURNING id`);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'MAINTENANCE' WHERE id = ${dto.roomId}::uuid AND status <> 'OCCUPIED'`);
      return rows[0];
    });
  }

  /** Muda o estado da manutenção; ao concluir a última avaria, o quarto volta a servir (ou vai para limpeza, se a tinha pendente). */
  async setMaintenanceStatus(schema: string, id: string, status: string, w: Worker) {
    if (!['OPEN', 'IN_REPAIR', 'DONE'].includes(status)) throw new BadRequestException('Estado inválido.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const mt = await tx.$queryRaw<{ room_id: string | null }[]>(Prisma.sql`SELECT room_id FROM hotel_maintenance WHERE id = ${id}::uuid FOR UPDATE`);
      if (!mt[0]) throw new NotFoundException('Manutenção não encontrada.');
      const roomId = mt[0].room_id; if (roomId) await this.room(tx, roomId, w);
      await tx.$executeRaw(Prisma.sql`UPDATE hotel_maintenance SET status = ${status}, done_at = ${status === 'DONE' ? Prisma.sql`now()` : Prisma.sql`NULL`} WHERE id = ${id}::uuid`);
      if (roomId && status === 'DONE') {
        await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = CASE WHEN EXISTS (SELECT 1 FROM hotel_housekeeping WHERE room_id = ${roomId}::uuid AND status = 'PENDING') THEN 'CLEANING' ELSE 'AVAILABLE' END
          WHERE id = ${roomId}::uuid AND status = 'MAINTENANCE' AND NOT EXISTS (SELECT 1 FROM hotel_maintenance WHERE room_id = ${roomId}::uuid AND status <> 'DONE')`);
      } else if (roomId) await tx.$executeRaw(Prisma.sql`UPDATE hotel_rooms SET status = 'MAINTENANCE' WHERE id = ${roomId}::uuid AND status <> 'OCCUPIED'`);
      return { ok: true };
    });
  }

  /**
   * CENTRO DE COMANDO do hotel (PMS) — retrato operacional em tempo real, no
   * mesmo padrão do restaurante: receção (ocupação/quartos por estado),
   * movimentos de HOJE (chegadas/saídas previstas, com nomes) e os ATRASADOS (quem
   * já devia ter saído e quem não apareceu), pressão de limpeza/manutenção, e
   * vendas líquidas do dia por canal. Só LEITURA.
   */
  async getDashboard(schema: string, storeId?: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId);
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = (await tx.$queryRaw<{ total: number; available: number; reserved: number; occupied: number; cleaning: number; maintenance: number; blocked: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE s = 'AVAILABLE')::int AS available,
               COUNT(*) FILTER (WHERE s = 'RESERVED')::int AS reserved,
               COUNT(*) FILTER (WHERE s = 'OCCUPIED')::int AS occupied,
               COUNT(*) FILTER (WHERE s = 'CLEANING')::int AS cleaning,
               COUNT(*) FILTER (WHERE s = 'MAINTENANCE')::int AS maintenance,
               COUNT(*) FILTER (WHERE s = 'BLOCKED')::int AS blocked
        FROM (SELECT ${ROOM_STATE} AS s FROM hotel_rooms r WHERE r.is_active = TRUE AND ${inStore(Prisma.sql`r.store_id`, storeId)}) x`))[0];
      const ih = (await tx.$queryRaw<{ n: number; guests: number; folio: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS n, COALESCE(SUM(guests),0)::int AS guests, COALESCE(SUM(total),0)::float8 AS folio
        FROM hotel_reservations WHERE status = 'CHECKED_IN' AND ${mine}`))[0];
      // Chegadas e saídas: as de hoje e as que ficaram para trás (antes desapareciam da lista no dia seguinte).
      const moves = await tx.$queryRaw<{ id: string; number: string; guest_name: string | null; room_name: string | null; nights: number; total: string; status: string; late: boolean }[]>(Prisma.sql`
        SELECT id, number, guest_name, room_name, nights, total, status, (CASE WHEN status = 'BOOKED' THEN check_in ELSE check_out END) < CURRENT_DATE AS late FROM hotel_reservations
        WHERE ${mine} AND ((status = 'BOOKED' AND check_in <= CURRENT_DATE) OR (status = 'CHECKED_IN' AND check_out <= CURRENT_DATE)) ORDER BY 8 DESC, created_at LIMIT 200`);
      const pending = (await tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM hotel_reservations WHERE status = 'BOOKED' AND source = 'ONLINE' AND confirmed_at IS NULL AND ${mine}`))[0];
      const o = (await tx.$queryRaw<{ hk: number; mt: number }[]>(Prisma.sql`
        SELECT (SELECT COUNT(*)::int FROM hotel_housekeeping h LEFT JOIN hotel_rooms r ON r.id = h.room_id WHERE h.status = 'PENDING' AND ${inStore(Prisma.sql`r.store_id`, storeId)}) AS hk,
               (SELECT COUNT(*)::int FROM hotel_maintenance m LEFT JOIN hotel_rooms r ON r.id = m.room_id WHERE m.status <> 'DONE' AND ${inStore(Prisma.sql`r.store_id`, storeId)}) AS mt`))[0];
      // Vendas de hoje, líquidas de devoluções. «Online» = estadias reservadas na loja online e encomendas.
      const sl = (await tx.$queryRaw<{ total: number; online: number; invoices: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(s.gross), 0)::float8 AS total, COALESCE(SUM(s.sale), 0)::int AS invoices,
          COALESCE(SUM(s.gross) FILTER (WHERE EXISTS (SELECT 1 FROM web_orders w WHERE w.invoice_id = COALESCE(src.source_invoice_id, s.id))
            OR EXISTS (SELECT 1 FROM hotel_reservations h WHERE h.source = 'ONLINE' AND h.invoice_id = COALESCE(src.source_invoice_id, s.id))), 0)::float8 AS online
        FROM ${NET_SALES} s JOIN invoices src ON src.id = s.id WHERE s.invoice_date = CURRENT_DATE AND ${inStore(Prisma.sql`s.store_id`, storeId)}`))[0];
      const online = round2(sl.online), row = (m: (typeof moves)[number]) => ({ id: m.id, number: m.number, guest: m.guest_name ?? '—', room: m.room_name ?? '—', nights: Number(m.nights), total: Number(m.total), late: m.late });
      return {
        rooms: { ...r, occupancyPct: r.total > 0 ? Math.round((r.occupied / r.total) * 100) : 0 },
        inHouse: { reservations: ih.n, guests: ih.guests, openFolioValue: ih.folio },
        today: { arrivals: moves.filter((m) => m.status === 'BOOKED').map(row), departures: moves.filter((m) => m.status === 'CHECKED_IN').map(row), pendingOnline: pending?.n ?? 0 },
        ops: { housekeepingPending: o.hk, maintenanceOpen: o.mt },
        sales: { total: round2(sl.total), online, counter: round2(sl.total - online), invoices: sl.invoices },
      };
    });
  }
}
