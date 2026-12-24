import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { round2 } from '@nexus/agt-xml';
import { Prisma } from '@prisma/client';
import { luandaDate, luandaInstant } from '../common/luanda-date';
import { NET_SALES } from '../common/net-sales';
import { assertInStore, inStore, type Worker } from '../common/vertical-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { billed, HospitalService } from './hospital.service';

/** Para onde pode ir uma marcação. Uma consulta já atendida não volta a «marcada». */
const APPT_NEXT: Record<string, string[]> = { SCHEDULED: ['DONE', 'CANCELLED', 'NO_SHOW'], CANCELLED: ['SCHEDULED'], NO_SHOW: ['SCHEDULED', 'CANCELLED'], DONE: [] };
/** Duas marcações do mesmo profissional a menos deste tempo uma da outra são a mesma hora. */
const SLOT_MIN = 15;

/**
 * Clínica / Saúde (vertical CLINIC): pacientes, marcações (agenda) e consultas.
 * Reutiliza a base partilhada — clientes (faturação), caixa, contabilidade.
 */
@Injectable()
export class ClinicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hospital: HospitalService,
  ) {}

  /**
   * Portal do Paciente (loja online, PÚBLICO): médicos disponíveis para marcação,
   * agrupáveis por especialidade. Guardado por to_regclass — clínicas cujo tenant
   * ainda não migrou as tabelas hospitalares devolvem lista vazia (sem rebentar).
   */
  async publicProfessionals(schema: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const reg = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('clinic_professionals')::text AS r`);
      if (!reg[0]?.r) return [] as { name: string; specialty: string | null }[];
      return tx.$queryRaw<{ name: string; specialty: string | null }[]>(Prisma.sql`
        SELECT name, specialty FROM clinic_professionals
        WHERE is_active = TRUE AND category = 'MEDICO'
        ORDER BY specialty NULLS LAST, name`);
    });
  }

  /**
   * Portal do Paciente: garante um clinic_patient ligado ao CLIENTE da loja
   * (por email → customer_id). Idempotente. Devolve o patientId — permite ligar
   * a marcação online a uma ficha real, e a área "A minha saúde" reconhecê-la.
   */
  async ensurePatientForCustomer(schema: string, email: string, name: string, phone?: string): Promise<string | null> {
    const e = email.trim().toLowerCase();
    if (!e) return null;
    return this.prisma.runInTenant(schema, async (tx) => {
      const cust = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM customers WHERE lower(email) = ${e} LIMIT 1`);
      const customerId = cust[0]?.id ?? null;
      if (customerId) {
        const linked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM clinic_patients WHERE customer_id = ${customerId}::uuid AND is_active = TRUE LIMIT 1`);
        if (linked[0]) return linked[0].id;
      }
      // SEGREDO CLÍNICO: o telefone que a pessoa escreve no site não prova quem ela é (e uma família partilha o mesmo).
      // Nunca se liga a conta da loja a uma ficha que já existe: via-se ali a saúde de outra pessoa. Abre-se uma ficha
      // nova e deixa-se o recado à receção, que confirma a identidade ao balcão.
      const mesmoTelefone = phone?.trim()
        ? await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE phone = ${phone.trim()} AND is_active = TRUE ORDER BY created_at LIMIT 1`)
        : [];
      const recado = mesmoTelefone[0] ? `Ficha aberta pela marcação online. Já existe uma ficha com este telefone (${mesmoTelefone[0].name}): confirme a identidade antes de juntar.` : null;
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_patients (customer_id, name, phone, notes)
        VALUES (${customerId}::uuid, ${name.trim() || 'Paciente'}, ${phone?.trim() || null}, ${recado}) RETURNING id`);
      return rows[0].id;
    });
  }

  /**
   * "A minha saúde" (loja, cliente autenticado): a linha do tempo clínica do
   * paciente ligado a este email — consultas/marcações, receitas e exames. Só
   * LEITURA e só o que é do próprio. Guardado por to_regclass (tenant sem tabelas
   * hospitalares devolve estrutura vazia).
   */
  async myClinical(schema: string, email: string) {
    const e = email.trim().toLowerCase();
    return this.prisma.runInTenant(schema, async (tx) => {
      const empty = { patient: null as null | { id: string; name: string }, appointments: [] as unknown[], prescriptions: [] as unknown[], exams: [] as unknown[] };
      const reg = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('clinic_prescriptions')::text AS r`);
      if (!reg[0]?.r) return empty;
      const pats = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
        SELECT p.id, p.name FROM clinic_patients p
        LEFT JOIN customers c ON c.id = p.customer_id
        WHERE p.is_active = TRUE AND lower(c.email) = ${e}
        ORDER BY p.created_at LIMIT 5`);
      if (!pats.length) return empty;
      const ids = pats.map((p) => p.id);
      const appointments = await tx.$queryRaw(Prisma.sql`
        SELECT id, to_char(scheduled_at AT TIME ZONE 'Africa/Luanda', 'YYYY-MM-DD HH24:MI') AS when_label,
               professional, reason, status
        FROM clinic_appointments WHERE patient_id = ANY(${ids}::uuid[])
        ORDER BY scheduled_at DESC LIMIT 50`);
      const prescriptions = await tx.$queryRaw(Prisma.sql`
        SELECT id, number, professional, status, to_char(issued_at AT TIME ZONE 'Africa/Luanda', 'YYYY-MM-DD') AS issued,
               (SELECT COUNT(*)::int FROM clinic_prescription_items i WHERE i.prescription_id = p.id) AS item_count
        FROM clinic_prescriptions p WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY issued_at DESC LIMIT 50`);
      const exams = await tx.$queryRaw(Prisma.sql`
        SELECT id, exam_type, status, result_text, to_char(requested_at AT TIME ZONE 'Africa/Luanda', 'YYYY-MM-DD') AS requested
        FROM clinic_exams WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY requested_at DESC LIMIT 50`);
      return { patient: { id: pats[0].id, name: pats[0].name }, appointments, prescriptions, exams };
    });
  }

  /**
   * Detalhe de uma receita PARA O PRÓPRIO PACIENTE (Portal do Paciente, loja).
   * Verifica que a receita pertence a uma ficha ligada a este email — senão
   * NotFound (nunca expõe receitas de outros). Devolve dados p/ imprimir/PDF.
   */
  async myPrescriptionDetail(schema: string, email: string, id: string) {
    const e = email.trim().toLowerCase();
    return this.prisma.runInTenant(schema, async (tx) => {
      const rx = await tx.$queryRaw<{ id: string; number: string; patient_name: string | null; professional: string | null; notes: string | null; status: string; issued: string }[]>(Prisma.sql`
        SELECT p.id, p.number, p.patient_name, p.professional, p.notes, p.status,
               to_char(p.issued_at AT TIME ZONE 'Africa/Luanda', 'YYYY-MM-DD HH24:MI') AS issued
        FROM clinic_prescriptions p
        JOIN clinic_patients pt ON pt.id = p.patient_id
        JOIN customers c ON c.id = pt.customer_id
        WHERE p.id = ${id}::uuid AND lower(c.email) = ${e} LIMIT 1`);
      if (!rx[0]) throw new NotFoundException('Receita não encontrada.');
      const items = await tx.$queryRaw<{ medication: string; dosage: string | null; posology: string | null; route: string | null; duration: string | null; quantity: string }[]>(Prisma.sql`
        SELECT medication, dosage, posology, route, duration, quantity
        FROM clinic_prescription_items WHERE prescription_id = ${id}::uuid ORDER BY medication`);
      return { prescription: rx[0], items };
    });
  }

  // ── Pacientes ──────────────────────────────────────────────
  listPatients(schema: string, search?: string) {
    const q = (search ?? '').trim(), like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT id, name, phone, nif, birth_date, sex, blood_type, allergies, notes, customer_id, insurer, insurer_id
        FROM clinic_patients WHERE is_active = TRUE ${q ? Prisma.sql`AND (name ILIKE ${like} OR phone ILIKE ${like} OR nif ILIKE ${like})` : Prisma.empty} ORDER BY name LIMIT 200`));
  }

  async createPatient(schema: string, dto: { name: string; phone?: string; nif?: string; birthDate?: string; sex?: string; bloodType?: string; allergies?: string; notes?: string }) {
    if (!dto.name?.trim()) throw new BadRequestException('Indique o nome do paciente.');
    if (dto.birthDate && dto.birthDate > luandaDate()) throw new BadRequestException('A data de nascimento é no futuro.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const nif = dto.nif?.trim().toUpperCase() || null;
      if (nif) {
        const same = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE is_active = TRUE AND upper(nif) = ${nif} LIMIT 1`);
        if (same[0]) throw new ConflictException(`Já existe uma ficha com este NIF: ${same[0].name}.`);
      }
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_patients (name, phone, nif, birth_date, sex, blood_type, allergies, notes)
        VALUES (${dto.name.trim()}, ${dto.phone?.trim() || null}, ${nif},
                ${dto.birthDate ? Prisma.sql`${dto.birthDate}::date` : Prisma.sql`NULL`}, ${dto.sex || null},
                ${dto.bloodType?.trim().toUpperCase() || null}, ${dto.allergies?.trim() || null}, ${dto.notes?.trim() || null})
        RETURNING id`);
      return rows[0];
    });
  }

  async getPatient(schema: string, id: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const p = await tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`SELECT * FROM clinic_patients WHERE id = ${id}::uuid`);
      if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
      const consults = await tx.$queryRaw(Prisma.sql`SELECT id, professional, symptoms, diagnosis, prescription, notes, fee, invoice_id, created_at, ${billed('CONSULTATION')} AS billed
        FROM clinic_consultations a WHERE patient_id = ${id}::uuid ORDER BY created_at DESC LIMIT 100`);
      return { patient: p[0], consultations: consults };
    });
  }

  async updatePatient(schema: string, id: string, dto: { name?: string; phone?: string; nif?: string; birthDate?: string; sex?: string; allergies?: string; notes?: string; bloodType?: string }) {
    if (dto.name !== undefined && !dto.name.trim()) throw new BadRequestException('Indique o nome do paciente.');
    if (dto.birthDate && dto.birthDate > luandaDate()) throw new BadRequestException('A data de nascimento é no futuro.');
    const sets = ([[Prisma.sql`name`, dto.name], [Prisma.sql`phone`, dto.phone], [Prisma.sql`nif`, dto.nif?.toUpperCase()], [Prisma.sql`sex`, dto.sex], [Prisma.sql`allergies`, dto.allergies], [Prisma.sql`notes`, dto.notes], [Prisma.sql`blood_type`, dto.bloodType?.toUpperCase()]] as const)
      .filter(([, v]) => v !== undefined).map(([c, v]) => Prisma.sql`${c} = ${v!.trim() || null}`);
    if (dto.birthDate !== undefined) sets.push(Prisma.sql`birth_date = ${dto.birthDate || null}::date`);
    if (!sets.length) return { ok: true };
    sets.push(Prisma.sql`updated_at = now()`);
    const n = await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE clinic_patients SET ${Prisma.join(sets, ', ')} WHERE id = ${id}::uuid`));
    if (!n) throw new NotFoundException('Paciente não encontrado.');
    return { ok: true };
  }

  // ── Marcações (agenda) ─────────────────────────────────────
  /** Agenda por dia (ou próximas, se sem data), com a consulta que saiu de cada marcação (para faturar). */
  listAppointments(schema: string, day?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT ap.id, ap.patient_id, ap.patient_name, ap.patient_phone, ap.professional, ap.scheduled_at, ap.reason, ap.status, ap.source,
          (ap.source = 'ONLINE' AND ap.status = 'SCHEDULED' AND ap.confirmed_at IS NULL) AS to_confirm, c.id AS consultation_id, c.fee, c.billed
        FROM clinic_appointments ap
        LEFT JOIN LATERAL (SELECT a.id, a.fee, ${billed('CONSULTATION')} AS billed FROM clinic_consultations a WHERE a.appointment_id = ap.id ORDER BY a.created_at DESC LIMIT 1) c ON TRUE
        WHERE ${inStore(Prisma.sql`ap.store_id`, storeId)} AND ${day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Prisma.sql`ap.scheduled_at::date = ${day}::date` : Prisma.sql`ap.scheduled_at >= now() - interval '1 day'`}
        ORDER BY ap.scheduled_at LIMIT 300`));
  }

  /** Marcações da loja online que ainda ninguém confirmou. */
  async pendingOnline(schema: string, storeId?: string | null): Promise<number> {
    const r = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM clinic_appointments
      WHERE source = 'ONLINE' AND status = 'SCHEDULED' AND confirmed_at IS NULL AND scheduled_at >= CURRENT_DATE AND ${inStore(Prisma.sql`store_id`, storeId)}`));
    return r[0]?.n ?? 0;
  }

  /** Hora escolhida: em hora de Luanda, sem ser no passado (a receção pode registar quem chegou hoje mais cedo) nem daqui a anos. */
  private when(v: string, online: boolean): Date {
    const at = luandaInstant(v); if (!at) throw new BadRequestException('Data ou hora inválida.');
    if (at.getTime() < (online ? Date.now() : Date.parse(`${luandaDate()}T00:00:00+01:00`))) throw new BadRequestException(online ? 'Escolha uma hora que ainda não passou.' : 'Esse dia já passou.');
    if (at.getTime() > Date.now() + 366 * 86_400_000) throw new BadRequestException('Só se marca até um ano à frente.');
    return at;
  }
  /** O mesmo médico não atende dois pacientes à mesma hora. O bloqueio por profissional impede duas marcações em simultâneo. */
  private async assertSlot(tx: Prisma.TransactionClient, professional: string | null, at: Date, except?: string): Promise<void> {
    if (!professional) return;
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`clinic_slot:${professional.toLowerCase()}`} || current_schema()))`);
    const c = await tx.$queryRaw<{ t: string }[]>(Prisma.sql`SELECT to_char(scheduled_at, 'HH24:MI') AS t FROM clinic_appointments
      WHERE status = 'SCHEDULED' AND lower(professional) = lower(${professional}) AND id <> ${except ?? '00000000-0000-0000-0000-000000000000'}::uuid
        AND scheduled_at > ${at}::timestamptz - make_interval(mins => ${SLOT_MIN}::int) AND scheduled_at < ${at}::timestamptz + make_interval(mins => ${SLOT_MIN}::int) ORDER BY scheduled_at LIMIT 1`);
    if (c[0]) throw new ConflictException(`${professional} já tem uma marcação às ${c[0].t}. Escolha outra hora.`);
  }

  /** O mesmo paciente não está em duas consultas à mesma hora; e dois toques no botão não fazem duas marcações iguais. */
  private async assertPatientFree(tx: Prisma.TransactionClient, p: { id: string | null; name: string; phone: string | null }, professional: string | null, at: Date, except?: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`clinic_patient:${p.id ?? p.name.toLowerCase()}`} || current_schema()))`);
    const same = (await tx.$queryRaw<{ professional: string | null }[]>(Prisma.sql`SELECT professional FROM clinic_appointments WHERE status = 'SCHEDULED' AND scheduled_at = ${at}::timestamptz AND id <> ${except ?? '00000000-0000-0000-0000-000000000000'}::uuid
      AND CASE WHEN patient_id IS NOT NULL AND ${p.id}::uuid IS NOT NULL THEN patient_id = ${p.id}::uuid ELSE lower(patient_name) = lower(${p.name}) AND COALESCE(patient_phone, '') = COALESCE(${p.phone}, '') END LIMIT 1`))[0];
    if (!same) return;
    const other = same.professional && same.professional.toLowerCase() !== (professional ?? '').toLowerCase();
    throw new ConflictException(other ? `${p.name} já tem uma marcação a essa hora com ${same.professional}. Escolha outra hora.` : 'Esta marcação já existe.');
  }

  async createAppointment(schema: string, w: Worker, dto: { patientId?: string; patientName?: string; patientPhone?: string; professional?: string; scheduledAt: string; reason?: string; source?: string; overlap?: boolean }) {
    const online = dto.source === 'ONLINE', at = this.when(dto.scheduledAt, online), professional = dto.professional?.trim() || null;
    return this.prisma.runInTenant(schema, async (tx) => {
      let patientName = dto.patientName?.trim() || null, phone = dto.patientPhone?.trim() || null;
      if (dto.patientId) {
        const p = await tx.$queryRaw<{ name: string; phone: string | null }[]>(Prisma.sql`SELECT name, phone FROM clinic_patients WHERE id = ${dto.patientId}::uuid`);
        if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
        patientName = patientName ?? p[0].name; phone = phone ?? p[0].phone;
      }
      if (!patientName) throw new BadRequestException('Indique o paciente.');
      if (!dto.overlap || online) await this.assertSlot(tx, professional, at);
      await this.assertPatientFree(tx, { id: dto.patientId ?? null, name: patientName, phone }, professional, at);
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_appointments (patient_id, patient_name, patient_phone, professional, scheduled_at, reason, source, store_id, confirmed_at)
        VALUES (${dto.patientId ?? null}::uuid, ${patientName}, ${phone}, ${professional}, ${at}::timestamptz, ${dto.reason?.trim() || null}, ${online ? 'ONLINE' : 'MANUAL'}, ${w.storeId}::uuid, ${online ? null : Prisma.sql`now()`})
        RETURNING id`);
      return rows[0];
    });
  }

  private async lockAppointment(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>) {
    const a = (await tx.$queryRaw<{ id: string; status: string; patient_id: string | null; patient_name: string | null; patient_phone: string | null; professional: string | null; scheduled_at: Date; store_id: string | null }[]>(
      Prisma.sql`SELECT id, status, patient_id, patient_name, patient_phone, professional, scheduled_at, store_id FROM clinic_appointments WHERE id = ${id}::uuid FOR UPDATE`))[0];
    if (!a) throw new NotFoundException('Marcação não encontrada.');
    assertInStore(a.store_id, w, 'Esta marcação'); return a;
  }

  async setAppointmentStatus(schema: string, id: string, status: string, w: Worker) {
    if (!(status in APPT_NEXT)) throw new BadRequestException('Estado inválido.');
    await this.prisma.runInTenant(schema, async (tx) => {
      const a = await this.lockAppointment(tx, id, w); if (a.status === status) return;
      if (!APPT_NEXT[a.status]?.includes(status)) throw new BadRequestException(a.status === 'DONE' ? 'Esta marcação já foi atendida.' : 'A marcação não pode passar a esse estado.');
      if (status === 'NO_SHOW' && new Date(a.scheduled_at).getTime() > Date.now()) throw new BadRequestException('Ainda não chegou a hora da marcação.');
      if (status === 'SCHEDULED') { this.when(new Date(a.scheduled_at).toISOString(), false); await this.assertSlot(tx, a.professional, new Date(a.scheduled_at), id); await this.assertPatientFree(tx, { id: a.patient_id, name: a.patient_name ?? '', phone: a.patient_phone }, a.professional, new Date(a.scheduled_at), id); }
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_appointments SET status = ${status}, updated_at = now() WHERE id = ${id}::uuid`);
    });
    return { ok: true };
  }

  /** Remarcar (outra hora ou outro profissional) e confirmar uma marcação feita na loja online. */
  async updateAppointment(schema: string, id: string, dto: { scheduledAt?: string; professional?: string; reason?: string; overlap?: boolean; confirm?: boolean }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const a = await this.lockAppointment(tx, id, w);
      if (!['SCHEDULED', 'NO_SHOW'].includes(a.status)) throw new BadRequestException('Só se altera uma marcação por atender.');
      const moved = dto.scheduledAt !== undefined || dto.professional !== undefined, at = dto.scheduledAt ? this.when(dto.scheduledAt, false) : new Date(a.scheduled_at), who = dto.professional === undefined ? a.professional : dto.professional.trim() || null;
      if (moved && !dto.overlap) await this.assertSlot(tx, who, at, id);
      if (moved) await this.assertPatientFree(tx, { id: a.patient_id, name: a.patient_name ?? '', phone: a.patient_phone }, who, at, id);
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_appointments SET scheduled_at = ${at}::timestamptz, professional = ${who}, reason = ${dto.reason === undefined ? Prisma.sql`reason` : Prisma.sql`${dto.reason.trim() || null}`},
        status = ${dto.scheduledAt ? 'SCHEDULED' : a.status}, confirmed_at = COALESCE(confirmed_at, now()), updated_at = now() WHERE id = ${id}::uuid`);
      return { ok: true };
    });
  }

  // ── Consultas ──────────────────────────────────────────────
  /** Quem foi atendido fica com ficha: as marcações pela loja online ou só com o nome não apareciam no histórico de ninguém. */
  private async patientFor(tx: Prisma.TransactionClient, id: string | null, name: string | null, phone: string | null): Promise<{ id: string; name: string } | null> {
    if (id) { const p = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE id = ${id}::uuid`); if (!p[0]) throw new NotFoundException('Paciente não encontrado.'); return { id, name: p[0].name }; }
    if (!name) return null;
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO clinic_patients (name, phone) VALUES (${name}, ${phone}) RETURNING id`);
    return { id: rows[0].id, name };
  }

  async createConsultation(schema: string, by: Worker, dto: { appointmentId?: string; patientId?: string; patientName?: string; professional?: string; symptoms?: string; diagnosis?: string; prescription?: string; notes?: string; fee?: number }) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const a = dto.appointmentId ? await this.lockAppointment(tx, dto.appointmentId, by) : null;
      if (a && a.status !== 'SCHEDULED' && a.status !== 'NO_SHOW') throw new BadRequestException(a.status === 'DONE' ? 'Esta marcação já foi atendida.' : 'Marcação cancelada: reative-a primeiro.');
      const p = await this.patientFor(tx, dto.patientId ?? a?.patient_id ?? null, dto.patientName?.trim() || a?.patient_name || null, a?.patient_phone ?? null);
      if (!p) throw new BadRequestException('Indique o paciente.');
      if (a) await tx.$executeRaw(Prisma.sql`UPDATE clinic_appointments SET status = 'DONE', patient_id = ${p.id}::uuid, confirmed_at = COALESCE(confirmed_at, now()), updated_at = now() WHERE id = ${a.id}::uuid`);
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_consultations (appointment_id, patient_id, patient_name, professional, symptoms, diagnosis, prescription, notes, fee, created_by, store_id)
        VALUES (${a?.id ?? null}::uuid, ${p.id}::uuid, ${p.name}, ${dto.professional?.trim() || a?.professional || null},
                ${dto.symptoms?.trim() || null}, ${dto.diagnosis?.trim() || null}, ${dto.prescription?.trim() || null},
                ${dto.notes?.trim() || null}, ${dto.fee ?? 0}, ${by.id}::uuid, ${a?.store_id ?? by.storeId}::uuid)
        RETURNING id`);
      return { id: rows[0].id, patientId: p.id };
    });
  }

  /** Corrigir a consulta. O valor só muda enquanto não estiver faturada (antes não havia onde o escrever depois). */
  async updateConsultation(schema: string, id: string, dto: { symptoms?: string; diagnosis?: string; prescription?: string; notes?: string; fee?: number }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const c = (await tx.$queryRaw<{ store_id: string | null; billed: boolean }[]>(Prisma.sql`SELECT a.store_id, ${billed('CONSULTATION')} AS billed FROM clinic_consultations a WHERE a.id = ${id}::uuid FOR UPDATE`))[0];
      if (!c) throw new NotFoundException('Consulta não encontrada.');
      assertInStore(c.store_id, w, 'Esta consulta');
      if (dto.fee !== undefined && c.billed) throw new BadRequestException('Consulta já faturada: o valor já não muda.');
      const sets = ([[Prisma.sql`symptoms`, dto.symptoms], [Prisma.sql`diagnosis`, dto.diagnosis], [Prisma.sql`prescription`, dto.prescription], [Prisma.sql`notes`, dto.notes]] as const).filter(([, v]) => v !== undefined).map(([k, v]) => Prisma.sql`${k} = ${v!.trim() || null}`);
      if (dto.fee !== undefined) sets.push(Prisma.sql`fee = ${dto.fee}`);
      if (sets.length) await tx.$executeRaw(Prisma.sql`UPDATE clinic_consultations SET ${Prisma.join(sets, ', ')} WHERE id = ${id}::uuid`);
      return { ok: true };
    });
  }

  /** Consultas com valor ainda por cobrar (a receção não as via em lado nenhum). */
  unbilledConsultations(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw(Prisma.sql`SELECT a.id, a.patient_id, a.patient_name, a.professional, a.fee, a.created_at FROM clinic_consultations a
      WHERE a.fee > 0 AND NOT ${billed('CONSULTATION')} AND ${inStore(Prisma.sql`a.store_id`, storeId)} ORDER BY a.created_at DESC LIMIT 100`));
  }

  /** Fatura a consulta (documento fiscal AGT) — taxa da consulta como linha de serviço. Com convénio, o paciente paga só a coparticipação. */
  async invoiceConsultation(schema: string, id: string, w: Worker, pay: VerticalPayDto) {
    const c = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ fee: string; patient_id: string | null; patient_name: string | null; professional: string | null; store_id: string | null }[]>(
      Prisma.sql`SELECT fee, patient_id, patient_name, professional, store_id FROM clinic_consultations WHERE id = ${id}::uuid`)))[0];
    if (!c) throw new NotFoundException('Consulta não encontrada.');
    assertInStore(c.store_id, w, 'Esta consulta');
    if (!(Number(c.fee) > 0)) throw new BadRequestException('Defina o valor da consulta antes de faturar.');
    return this.hospital.billAct(schema, w, { source: 'CONSULTATION', id, already: 'Consulta já faturada.', description: `Consulta médica${c.professional ? ` — ${c.professional}` : ''}`, gross: Number(c.fee), patientId: c.patient_id, patientName: c.patient_name, storeId: c.store_id }, pay);
  }

  /** KPIs do dia para o dashboard da clínica. */
  async metrics(schema: string, storeId?: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId);
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = (await tx.$queryRaw<{ today: number; done: number; patients: number; revenue: number; unbilled: number }[]>(Prisma.sql`
        SELECT (SELECT COUNT(*)::int FROM clinic_appointments WHERE scheduled_at::date = CURRENT_DATE AND status = 'SCHEDULED' AND ${mine}) AS today,
               (SELECT COUNT(*)::int FROM clinic_consultations WHERE created_at::date = CURRENT_DATE AND ${mine}) AS done,
               (SELECT COUNT(*)::int FROM clinic_patients WHERE is_active = TRUE) AS patients,
               (SELECT COALESCE(SUM(s.gross), 0)::float8 FROM ${NET_SALES} s WHERE s.invoice_date > CURRENT_DATE - 30 AND ${inStore(Prisma.sql`s.store_id`, storeId)}) AS revenue,
               (SELECT COUNT(*)::int FROM clinic_consultations a WHERE a.fee > 0 AND NOT ${billed('CONSULTATION')} AND ${inStore(Prisma.sql`a.store_id`, storeId)}) AS unbilled`))[0];
      return { todayAppointments: r?.today ?? 0, todayConsultations: r?.done ?? 0, patients: r?.patients ?? 0, revenue30: r?.revenue ?? 0, unbilled: r?.unbilled ?? 0 };
    });
  }

  /**
   * CENTRO DE COMANDO da clínica (mesma engenharia do restaurante/hotel):
   * agenda de HOJE (com pacientes/profissional/hora e estado), fila de espera,
   * KPIs do dia, pacientes, e vendas faturadas por canal. Só LEITURA.
   */
  async getDashboard(schema: string, storeId?: string | null) {
    const mine = inStore(Prisma.sql`store_id`, storeId);
    return this.prisma.runInTenant(schema, async (tx) => {
      // ── Hoje: contagens por estado + próximas ────────────────
      const counts = await tx.$queryRaw<{ scheduled: number; done_appt: number; no_show: number; cancelled: number; overdue: number }[]>(Prisma.sql`
        SELECT COUNT(*) FILTER (WHERE status = 'SCHEDULED')::int AS scheduled,
               COUNT(*) FILTER (WHERE status = 'DONE')::int AS done_appt,
               COUNT(*) FILTER (WHERE status = 'NO_SHOW')::int AS no_show,
               COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
               COUNT(*) FILTER (WHERE status = 'SCHEDULED' AND scheduled_at < now())::int AS overdue
        FROM clinic_appointments WHERE scheduled_at::date = CURRENT_DATE AND ${mine}`);
      const consultsToday = await tx.$queryRaw<{ n: number; fee: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS n, COALESCE(SUM(fee),0)::float8 AS fee
        FROM clinic_consultations WHERE created_at::date = CURRENT_DATE AND ${mine}`);

      // Agenda do dia (SCHEDULED), ordenada por hora, com o essencial p/ a receção.
      // A hora é formatada na hora LOCAL de Angola (Africa/Luanda) — senão
      // aparecia em UTC (uma marcação das 08:30 mostrava 07:30).
      const agenda = await tx.$queryRaw<{ id: string; time_label: string; patient_name: string | null; professional: string | null; reason: string | null; status: string; overdue: boolean }[]>(Prisma.sql`
        SELECT id, to_char(scheduled_at AT TIME ZONE 'Africa/Luanda', 'HH24:MI') AS time_label,
               patient_name, professional, reason, status,
               (scheduled_at < now()) AS overdue
        FROM clinic_appointments
        WHERE scheduled_at::date = CURRENT_DATE AND status = 'SCHEDULED' AND ${mine}
        ORDER BY scheduled_at`);

      // ── Pacientes ────────────────────────────────────────────
      const patients = await tx.$queryRaw<{ active: number; new_today: number }[]>(Prisma.sql`
        SELECT COUNT(*) FILTER (WHERE is_active = TRUE)::int AS active,
               COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE)::int AS new_today
        FROM clinic_patients`);

      // ── Vendas faturadas de HOJE por canal (mesma fonte fiscal) ──
      const sales = await tx.$queryRaw<{ total: number; online: number; invoices: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(s.gross), 0)::float8 AS total, COALESCE(SUM(s.sale), 0)::int AS invoices,
          COALESCE(SUM(s.gross) FILTER (WHERE EXISTS (SELECT 1 FROM web_orders w WHERE w.invoice_id = COALESCE(src.source_invoice_id, s.id))
            OR EXISTS (SELECT 1 FROM clinic_consultations c JOIN clinic_appointments ap ON ap.id = c.appointment_id WHERE ap.source = 'ONLINE' AND c.invoice_id = COALESCE(src.source_invoice_id, s.id))), 0)::float8 AS online
        FROM ${NET_SALES} s JOIN invoices src ON src.id = s.id WHERE s.invoice_date = CURRENT_DATE AND ${inStore(Prisma.sql`s.store_id`, storeId)}`);

      // ── KPIs hospitalares (HIS) — guardados: tenants antigos podem ainda não
      // ter as tabelas (migração chega no arranque). Nunca rebenta o painel.
      const regBeds = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('clinic_beds')::text AS r`);
      let hospital = { admitted: 0, bedsFree: 0, bedsTotal: 0, emergencyWaiting: 0, emergencyRed: 0, onCallDoctors: 0, examsPending: 0, rxToDispense: 0 };
      if (regBeds[0]?.r) {
        const h = await tx.$queryRaw<{ admitted: number; beds_free: number; beds_total: number; ew: number; er: number; oncall: number; exams: number; rx: number }[]>(Prisma.sql`
          SELECT (SELECT COUNT(*)::int FROM clinic_admissions WHERE status = 'ADMITTED' AND ${mine}) AS admitted,
                 (SELECT COUNT(*)::int FROM clinic_beds WHERE is_active = TRUE AND status = 'FREE' AND ${mine}) AS beds_free,
                 (SELECT COUNT(*)::int FROM clinic_beds WHERE is_active = TRUE AND ${mine}) AS beds_total,
                 (SELECT COUNT(*)::int FROM clinic_triage WHERE status = 'WAITING' AND ${mine}) AS ew,
                 (SELECT COUNT(*)::int FROM clinic_triage WHERE status IN ('WAITING','IN_CARE') AND risk = 'RED' AND ${mine}) AS er,
                 (SELECT COUNT(*)::int FROM clinic_professionals WHERE is_active = TRUE AND category = 'MEDICO' AND on_call = TRUE) AS oncall,
                 (SELECT COUNT(*)::int FROM clinic_exams WHERE status IN ('REQUESTED','COLLECTED','IN_LAB') AND ${mine}) AS exams,
                 (SELECT COUNT(*)::int FROM clinic_prescriptions WHERE status = 'ISSUED' AND ${mine}) AS rx`);
        const hh = h[0];
        if (hh) hospital = { admitted: hh.admitted, bedsFree: hh.beds_free, bedsTotal: hh.beds_total, emergencyWaiting: hh.ew, emergencyRed: hh.er, onCallDoctors: hh.oncall, examsPending: hh.exams, rxToDispense: hh.rx };
      }

      const c = counts[0] ?? { scheduled: 0, done_appt: 0, no_show: 0, cancelled: 0, overdue: 0 };
      const ct = consultsToday[0] ?? { n: 0, fee: 0 };
      const p = patients[0] ?? { active: 0, new_today: 0 };
      const sl = sales[0] ?? { total: 0, online: 0, invoices: 0 };
      const online = round2(sl.online);
      return {
        today: {
          scheduled: c.scheduled, done: ct.n, noShow: c.no_show, cancelled: c.cancelled, overdue: c.overdue,
          agenda: agenda.map((a) => ({
            id: a.id,
            time: a.time_label,
            patient: a.patient_name ?? '—',
            professional: a.professional ?? '—',
            reason: a.reason ?? '',
            overdue: a.overdue,
          })),
        },
        patients: { active: p.active, newToday: p.new_today },
        hospital,
        sales: { total: round2(sl.total), online, counter: round2(sl.total - online), invoices: sl.invoices },
      };
    });
  }
}
