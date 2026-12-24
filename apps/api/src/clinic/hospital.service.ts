import { BadRequestException, ConflictException, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IvaCode, round2 } from '@nexus/agt-xml';
import { luandaDate, luandaYear } from '../common/luanda-date';
import { netForGross } from '../common/billing-guard';
import { assertInStore, inStore, type Worker } from '../common/vertical-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { grossOf, productLine, VerticalBillingService } from '../pos/vertical-billing.service';
import { ReceivablesService } from '../receivables/receivables.service';
import { StockService } from '../erp/stock.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { allocateDocumentNumber, formatCounterNumber } from '../common/document-counter';
import { takeLots } from '../common/stock-lots';
import { allergyHits } from './allergies';

const IVA_NOR = 14; // taxa normal — os preços de atos clínicos são guardados COM IVA incluído

const PROF_CATEGORIES = ['MEDICO', 'ENFERMEIRO', 'TECNICO', 'RECECAO', 'LABORATORIO', 'FARMACIA', 'ADMIN', 'OUTRO'];
const TRIAGE_RISKS = ['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE'];
/** Episódio de emergência: só anda para a frente. Internar faz-se ao escolher o leito, para não haver «internados» sem cama. */
const TRIAGE_NEXT: Record<string, string[]> = { WAITING: ['IN_CARE', 'DISCHARGED', 'DECEASED'], IN_CARE: ['OBSERVATION', 'DISCHARGED', 'DECEASED'], OBSERVATION: ['IN_CARE', 'DISCHARGED', 'DECEASED'], DISCHARGED: [], ADMITTED: [], DECEASED: [] };
const BED_WARDS = ['ENFERMARIA', 'UTI', 'ISOLAMENTO', 'QUARTO'];
const EXAM_NEXT: Record<string, string[]> = { REQUESTED: ['COLLECTED', 'IN_LAB', 'DONE', 'CANCELLED'], COLLECTED: ['IN_LAB', 'DONE', 'CANCELLED'], IN_LAB: ['DONE', 'COLLECTED'], DONE: ['DELIVERED', 'IN_LAB'], DELIVERED: [], CANCELLED: [] };
const ACT_TABLE = { CONSULTATION: Prisma.sql`clinic_consultations`, EXAM: Prisma.sql`clinic_exams`, ADMISSION: Prisma.sql`clinic_admissions` } as const;
export type ActSource = keyof typeof ACT_TABLE;
const ACT_LABEL: Record<string, string> = { CONSULTATION: 'Consulta', EXAM: 'Exame', ADMISSION: 'Internação', PRESCRIPTION: 'Medicamentos' };
export interface ActBill { invoiceId: string | null; invoiceNumber: string | null; grossTotal?: number; covered: number; copay: number; insurer: string | null; fiscal?: unknown }
/** O ato (tabela com o nome `a`) já está cobrado: tem fatura do paciente ou, se 100 % coberto, está na conta do convénio. */
export const billed = (source: ActSource): Prisma.Sql => Prisma.sql`(a.invoice_id IS NOT NULL OR EXISTS (SELECT 1 FROM clinic_insurer_claims k WHERE k.source_type = ${source} AND k.source_id = a.id))`;
const like = (v: string) => `%${v.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * HOSPITAL (HIS) — domínio clínico enterprise por cima do núcleo do tenant.
 * Mesma engenharia do restaurante: entidades próprias do setor, e a FARMÁCIA
 * liga-se ao stock sagrado apenas pelo livro de movimentos (a dispensa da
 * receita baixa os medicamentos por lote FEFO, como as fichas técnicas baixam
 * ingredientes). Nada do módulo comercial é alterado. Prontuário = derivado,
 * append-only, auditado.
 */
@Injectable()
export class HospitalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditService,
    private readonly billing: VerticalBillingService,
    private readonly receivables: ReceivablesService,
  ) {}

  // ── Profissionais de saúde ─────────────────────────────────
  listProfessionals(schema: string, category?: string) {
    const cond = category && PROF_CATEGORIES.includes(category)
      ? Prisma.sql` AND category = ${category}` : Prisma.empty;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT * FROM clinic_professionals WHERE is_active = TRUE${cond} ORDER BY category, name`));
  }

  async createProfessional(schema: string, dto: {
    name: string; category?: string; licenseNumber?: string; specialty?: string;
    subspecialty?: string; office?: string; schedule?: string; onCall?: boolean; userId?: string | null;
  }) {
    if (!dto.name?.trim()) throw new BadRequestException('Indique o nome do profissional.');
    const cat = PROF_CATEGORIES.includes(dto.category ?? '') ? dto.category : 'MEDICO';
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_professionals (name, category, license_number, specialty, subspecialty, office, schedule, on_call, user_id)
        VALUES (${dto.name.trim()}, ${cat}, ${dto.licenseNumber?.trim() || null}, ${dto.specialty?.trim() || null},
                ${dto.subspecialty?.trim() || null}, ${dto.office?.trim() || null}, ${dto.schedule?.trim() || null}, ${!!dto.onCall},
                ${dto.userId || null}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  async updateProfessional(schema: string, id: string, dto: {
    name?: string; licenseNumber?: string; specialty?: string; office?: string; schedule?: string; onCall?: boolean; isActive?: boolean;
    /** Conta de acesso do profissional ('' ou null = desligar). Dá acesso aos dados clínicos. */
    userId?: string | null; category?: string;
  }) {
    return this.prisma.runInTenant(schema, async (tx) => {
      if (dto.userId !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE clinic_professionals SET user_id = ${dto.userId || null}::uuid, updated_at = now() WHERE id = ${id}::uuid`);
      }
      if (dto.category && PROF_CATEGORIES.includes(dto.category)) {
        await tx.$executeRaw(Prisma.sql`UPDATE clinic_professionals SET category = ${dto.category} WHERE id = ${id}::uuid`);
      }
      const n = await tx.$executeRaw(Prisma.sql`UPDATE clinic_professionals SET
          name = COALESCE(${dto.name?.trim() || null}, name),
          license_number = COALESCE(${dto.licenseNumber ?? null}, license_number),
          specialty = COALESCE(${dto.specialty ?? null}, specialty),
          office = COALESCE(${dto.office ?? null}, office),
          schedule = COALESCE(${dto.schedule ?? null}, schedule),
          on_call = COALESCE(${dto.onCall ?? null}, on_call),
          is_active = COALESCE(${dto.isActive ?? null}, is_active),
          updated_at = now()
        WHERE id = ${id}::uuid`);
      if (!n) throw new NotFoundException('Profissional não encontrado.');
      return { ok: true as const };
    });
  }

  // ── IVA dos atos de saúde ──────────────────────────────────
  /**
   * Linha fiscal de um ato de saúde (consulta, exame, internamento) a partir do
   * valor COM IVA guardado. A empresa escolhe em Configurações: taxa normal (14%)
   * ou ISENTO (serviços médicos e sanitários) — nesse caso o valor é todo líquido
   * e a linha leva o motivo de isenção exigido pela AGT.
   */
  async clinicalLine(schema: string, description: string, gross: number, quantity = 1) {
    const code = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ c: string | null }[]>(Prisma.sql`SELECT clinical_iva_code AS c FROM site_settings LIMIT 1`),
    ).then((r) => r[0]?.c ?? 'NOR').catch(() => 'NOR');
    if (code === 'ISE') {
      return { description, unitPrice: round2(gross), ivaCode: IvaCode.ISE, quantity,
        exemptionCode: 'M22', exemptionReason: 'Isento nos termos da alínea m) do artigo 12.º do CIVA' };
    }
    return { description, unitPrice: netForGross(gross, IVA_NOR), ivaCode: IvaCode.NOR, quantity };
  }

  // ── Privacidade clínica ────────────────────────────────────
  /**
   * Quem pode ver/escrever DADOS CLÍNICOS (prontuário, diagnóstico, notas, receitas,
   * sinais vitais): a direção (gerente de loja para cima) e os profissionais de
   * saúde LIGADOS a um utilizador (médico, enfermeiro, técnico, laboratório,
   * farmácia). Receção/caixa veem só os dados administrativos.
   *
   * Transição sem partir clínicas existentes: enquanto a empresa não tiver NENHUM
   * profissional ligado a um utilizador, mantém-se o acesso de antes (todos). A
   * restrição liga-se sozinha quando o primeiro profissional é associado à sua conta.
   */
  async canSeeClinical(schema: string, user: { sub?: string; role?: string }): Promise<boolean> {
    if (['SUPER_ADMIN', 'COMPANY_ADMIN', 'REGIONAL_MANAGER', 'STORE_MANAGER'].includes(String(user.role))) return true;
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRaw<{ linked: boolean; me: boolean }[]>(Prisma.sql`
        SELECT EXISTS (SELECT 1 FROM clinic_professionals WHERE user_id IS NOT NULL AND is_active) AS linked,
               EXISTS (SELECT 1 FROM clinic_professionals WHERE user_id = ${user.sub ?? null}::uuid AND is_active
                         AND category IN ('MEDICO','ENFERMEIRO','TECNICO','LABORATORIO','FARMACIA')) AS me`);
      return !r[0]?.linked || !!r[0]?.me;
    });
  }

  async assertClinical(schema: string, user: { sub?: string; role?: string }): Promise<void> {
    if (!(await this.canSeeClinical(schema, user))) {
      throw new ForbiddenException('Dados clínicos: acesso reservado a profissionais de saúde e à direção.');
    }
  }

  // ── Receitas médicas ───────────────────────────────────────
  async createPrescription(schema: string, by: Worker, dto: {
    patientId?: string; patientName?: string; consultationId?: string;
    professionalId?: string; professional?: string; notes?: string;
    /** O médico viu o aviso de alergia e receita na mesma (fica na auditoria). */
    allergyOk?: boolean;
    items: Array<{ productId?: string; medication: string; dosage?: string; posology?: string; route?: string; duration?: string; quantity?: number; notes?: string }>;
  }) {
    // Só itens válidos (objeto com nome do medicamento e quantidade positiva): `items:[null]` dava 500
    // e uma receita só com linhas em branco ficava numerada e vazia.
    const items = (Array.isArray(dto.items) ? dto.items : []).filter((it) => it && typeof it === 'object' && typeof it.medication === 'string' && it.medication.trim());
    if (!items.length) throw new BadRequestException('A receita precisa de pelo menos 1 medicamento.');
    for (const it of items) {
      if (it.quantity !== undefined && !(Number(it.quantity) > 0)) throw new BadRequestException(`Quantidade inválida para ${it.medication}.`);
    }
    if (!dto.patientId && !dto.patientName?.trim()) throw new BadRequestException('Indique o paciente da receita.');
    dto = { ...dto, items };
    return this.prisma.runInTenant(schema, async (tx) => {
      let patientName = dto.patientName?.trim() || null, allergies: string | null = null;
      if (dto.patientId) {
        const p = await tx.$queryRaw<{ name: string; allergies: string | null }[]>(Prisma.sql`SELECT name, allergies FROM clinic_patients WHERE id = ${dto.patientId}::uuid`);
        if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
        patientName = p[0].name; allergies = p[0].allergies;
      }
      // SEGURANÇA DO PACIENTE: a ficha diz a que é alérgico; receitar esse medicamento tem de ser uma decisão, não uma distração.
      const ids = dto.items.map((i) => i.productId).filter((x): x is string => !!x);
      const active = new Map(ids.length ? (await tx.$queryRaw<{ id: string; name: string; active_ingredient: string | null }[]>(Prisma.sql`SELECT id, name, active_ingredient FROM products WHERE id IN (${Prisma.join(ids.map((i) => Prisma.sql`${i}::uuid`))})`)).map((p) => [p.id, `${p.name} ${p.active_ingredient ?? ''}`]) : []);
      const hits = allergyHits(allergies, dto.items.map((i) => ({ medication: i.medication, more: i.productId ? active.get(i.productId) : undefined })));
      if (hits.length && !dto.allergyOk) throw new ConflictException({ statusCode: 409, code: 'ALLERGY', message: `Atenção: ${patientName} é alérgico(a) a «${allergies}». Confirme se quer mesmo receitar ${hits.join(', ')}.`, medications: hits });
      const year = luandaYear();
      const seq = await allocateDocumentNumber(tx, 'RX', year);
      const number = formatCounterNumber('RX', year, seq);
      const rx = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_prescriptions (number, store_id, consultation_id, patient_id, patient_name, professional_id, professional, notes, created_by)
        VALUES (${number}, ${by.storeId}::uuid, ${dto.consultationId || null}::uuid, ${dto.patientId || null}::uuid, ${patientName},
                ${dto.professionalId || null}::uuid, ${dto.professional?.trim() || null}, ${dto.notes?.trim() || null}, ${by.id}::uuid)
        RETURNING id`);
      for (const it of dto.items) {
        if (!it.medication?.trim()) continue;
        const qty = Number(it.quantity) > 0 ? Number(it.quantity) : 1;
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO clinic_prescription_items (prescription_id, product_id, medication, dosage, posology, route, duration, quantity, notes)
          VALUES (${rx[0].id}::uuid, ${it.productId || null}::uuid, ${it.medication.trim()}, ${it.dosage?.trim() || null},
                  ${it.posology?.trim() || null}, ${it.route?.trim() || null}, ${it.duration?.trim() || null}, ${qty}, ${it.notes?.trim() || null})`);
      }
      if (hits.length) await this.audit.recordInTx(tx, { actorId: by.id, actorName: by.name, action: 'PRESCRIPTION_ALLERGY_OVERRIDE', entity: 'clinic_prescription', entityId: rx[0].id, details: { number, patient: patientName, allergies, medications: hits } });
      return { id: rx[0].id, number };
    });
  }

  listPrescriptions(schema: string, status?: string, patientId?: string, storeId?: string | null) {
    const condS = Prisma.sql` AND ${inStore(Prisma.sql`p.store_id`, storeId)}${status ? Prisma.sql` AND p.status = ${status}` : Prisma.empty}`;
    const condP = patientId ? Prisma.sql` AND p.patient_id = ${patientId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT p.*, (SELECT COUNT(*)::int FROM clinic_prescription_items i WHERE i.prescription_id = p.id) AS item_count,
               EXISTS (SELECT 1 FROM clinic_prescription_items i WHERE i.prescription_id = p.id AND i.product_id IS NOT NULL AND i.dispensed_qty > 0) AS has_billable
        FROM clinic_prescriptions p WHERE TRUE${condS}${condP}
        ORDER BY p.issued_at DESC LIMIT 200`));
  }

  getPrescription(schema: string, id: string, w: Pick<Worker, 'storeId'>) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rx = await tx.$queryRaw<(Record<string, unknown> & { store_id: string | null })[]>(Prisma.sql`SELECT p.*, pt.allergies, pt.birth_date, pt.phone AS patient_phone, pr.license_number, pr.specialty
        FROM clinic_prescriptions p LEFT JOIN clinic_patients pt ON pt.id = p.patient_id LEFT JOIN clinic_professionals pr ON pr.id = p.professional_id WHERE p.id = ${id}::uuid`);
      if (!rx[0]) throw new NotFoundException('Receita não encontrada.');
      assertInStore(rx[0].store_id, w, 'Esta receita');
      const items = await tx.$queryRaw<{ product_id: string | null; unit_price: string | null; iva_code: string | null; quantity: string; dispensed_qty: string | null }[]>(Prisma.sql`
        SELECT i.*, pr.code AS product_code, pr.stock_qty AS product_stock, pr.unit_price, pr.iva_code
        FROM clinic_prescription_items i LEFT JOIN products pr ON pr.id = i.product_id
        WHERE i.prescription_id = ${id}::uuid ORDER BY i.medication`);
      // O mesmo cálculo da fatura (invoicePrescription): o que se mostra é o que se cobra.
      const total = round2(items.reduce((s, it) => s + (it.product_id && Number(it.unit_price) > 0 ? grossOf(it.unit_price!, it.iva_code ?? 'NOR') * Number(Number(it.dispensed_qty) > 0 ? it.dispensed_qty : it.quantity) : 0), 0));
      return { prescription: rx[0], items, total };
    });
  }

  /**
   * DISPENSA da receita na farmácia — a engenharia do restaurante:
   * 1) valida TUDO antes de tocar no stock (nunca fica meio-dispensada);
   * 2) baixa cada medicamento pelo livro de movimentos (OUT, nunca negativo);
   * 3) consome os LOTES por validade (FEFO) — rastreabilidade da farmácia;
   * 4) auditoria: quem dispensou, o quê, quanto, de que lote.
   */
  async dispensePrescription(schema: string, id: string, actor: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rx = await tx.$queryRaw<{ id: string; number: string; status: string; patient_name: string | null; store_id: string | null }[]>(
        Prisma.sql`SELECT id, number, status, patient_name, store_id FROM clinic_prescriptions WHERE id = ${id}::uuid FOR UPDATE`);
      if (!rx[0]) throw new NotFoundException('Receita não encontrada.');
      assertInStore(rx[0].store_id, actor, 'Esta receita');
      if (rx[0].status !== 'ISSUED') throw new BadRequestException('Esta receita já foi dispensada ou está cancelada.');

      const items = await tx.$queryRaw<{ id: string; product_id: string | null; medication: string; quantity: string; name: string | null; stock_qty: string | null }[]>(
        Prisma.sql`SELECT i.id, i.product_id, i.medication, i.quantity, p.name, p.stock_qty
                   FROM clinic_prescription_items i LEFT JOIN products p ON p.id = i.product_id
                   WHERE i.prescription_id = ${id}::uuid`);
      if (!items.length) throw new BadRequestException('A receita não tem medicamentos.');
      // Farmácia da loja de quem dispensa: antes os lotes saíam de qualquer loja.
      const wh = actor.storeId ?? rx[0].store_id ?? await StockService.resolveDefaultWarehouse(tx);

      // 1) Validação total ANTES de consumir (como a fornada): stock suficiente.
      for (const it of items) {
        if (!it.product_id) continue; // medicamento externo (sem stock na farmácia)
        const need = Number(it.quantity);
        // Unidades de lotes CADUCADOS não se dispensam (continuam no saldo até à baixa).
        const here = wh ? (await tx.$queryRaw<{ stock: string | null; expired: string }[]>(Prisma.sql`SELECT
          (SELECT quantity FROM stock_items WHERE product_id = ${it.product_id}::uuid AND warehouse_id = ${wh}::uuid) AS stock,
          (SELECT COALESCE(SUM(quantity), 0) FROM product_batches WHERE product_id = ${it.product_id}::uuid AND warehouse_id = ${wh}::uuid AND quantity > 0 AND expiry_date < ${luandaDate()}::date) AS expired`))[0] : undefined;
        const have = Math.max(0, Number(wh ? here?.stock ?? 0 : it.stock_qty ?? 0) - Number(here?.expired ?? 0));
        if (have < need) {
          throw new BadRequestException(
            `Stock insuficiente na farmácia: ${it.name ?? it.medication} (disponível ${have}, receita pede ${need}).`);
        }
      }

      // 2+3) Consome pelo livro de movimentos + lotes FEFO.
      const dispensedDetail: Array<{ medication: string; qty: number; batches: Array<{ code: string | null; qty: number }> }> = [];
      for (const it of items) {
        const need = Number(it.quantity);
        if (it.product_id) {
          if (wh) {
            await StockService.applyMovement(tx, {
              productId: it.product_id, warehouseId: wh, type: 'OUT', quantity: -need,
              reference: `Dispensa ${rx[0].number}`, createdBy: actor.id ?? null, allowNegative: false,
            });
          } else {
            await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = stock_qty - ${need}, updated_at = now() WHERE id = ${it.product_id}::uuid`);
          }
          // FEFO: abate dos lotes por validade mais próxima; fica escrito de que lote saiu (rastreabilidade).
          const batches = wh ? (await takeLots(tx, it.product_id, wh, need)).map((l) => ({ code: l.code, qty: l.qty })) : [];
          dispensedDetail.push({ medication: it.medication, qty: need, batches });
        }
        await tx.$executeRaw(Prisma.sql`UPDATE clinic_prescription_items SET dispensed_qty = ${need} WHERE id = ${it.id}::uuid`);
      }

      await tx.$executeRaw(Prisma.sql`UPDATE clinic_prescriptions
        SET status = 'DISPENSED', dispensed_at = now(), dispensed_by = ${actor.id}::uuid WHERE id = ${id}::uuid`);

      // 4) Auditoria clínica: nada se dispensa sem rasto.
      await this.audit.recordInTx(tx, {
        actorId: actor.id ?? null, actorName: actor.name ?? null,
        action: 'PRESCRIPTION_DISPENSED', entity: 'clinic_prescription', entityId: id,
        details: { number: rx[0].number, patient: rx[0].patient_name, items: dispensedDetail },
      });
      return { ok: true as const, number: rx[0].number };
    });
  }

  async cancelPrescription(schema: string, id: string, actor: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rx = await tx.$queryRaw<{ status: string; number: string; store_id: string | null }[]>(
        Prisma.sql`SELECT status, number, store_id FROM clinic_prescriptions WHERE id = ${id}::uuid FOR UPDATE`);
      if (!rx[0]) throw new NotFoundException('Receita não encontrada.');
      assertInStore(rx[0].store_id, actor, 'Esta receita');
      if (rx[0].status === 'CANCELLED') return { ok: true as const };
      if (rx[0].status === 'DISPENSED') throw new BadRequestException('Receita já dispensada — não pode ser cancelada.');
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_prescriptions SET status = 'CANCELLED' WHERE id = ${id}::uuid`);
      await this.audit.recordInTx(tx, {
        actorId: actor.id ?? null, actorName: actor.name ?? null,
        action: 'PRESCRIPTION_CANCELLED', entity: 'clinic_prescription', entityId: id,
        details: { number: rx[0].number },
      });
      return { ok: true as const };
    });
  }

  /**
   * Fatura a receita DISPENSADA (venda de farmácia — documento fiscal AGT).
   * Só os itens com medicamento da farmácia (product_id) entram na fatura, ao
   * preço NET e IVA REAIS do produto; itens externos ficam de fora. Mesmo motor
   * fiscal das consultas/internações. Guarda invoice_id (não fatura 2×).
   */
  async invoicePrescription(schema: string, id: string, w: Worker, pay: VerticalPayDto) {
    const { rx, items } = await this.prisma.runInTenant(schema, async (tx) => {
      const rx = (await tx.$queryRaw<{ number: string; status: string; invoice_id: string | null; patient_id: string | null; store_id: string | null }[]>(
        Prisma.sql`SELECT number, status, invoice_id, patient_id, store_id FROM clinic_prescriptions WHERE id = ${id}::uuid`))[0];
      if (!rx) throw new NotFoundException('Receita não encontrada.');
      assertInStore(rx.store_id, w, 'Esta receita');
      const items = await tx.$queryRaw<{ code: string; dispensed_qty: string; unit_price: string | null; iva_code: string | null }[]>(
        Prisma.sql`SELECT p.code, i.dispensed_qty, p.unit_price, p.iva_code FROM clinic_prescription_items i JOIN products p ON p.id = i.product_id
                   WHERE i.prescription_id = ${id}::uuid AND i.dispensed_qty > 0`);
      return { rx, items };
    });
    if (rx.status !== 'DISPENSED') throw new BadRequestException('Só se fatura uma receita depois de dispensada.');
    if (rx.invoice_id) throw new BadRequestException('Receita já faturada.');
    const lines = items.filter((it) => Number(it.unit_price) > 0).map((it) => productLine(it.code, grossOf(it.unit_price!, it.iva_code ?? 'NOR'), it.iva_code ?? 'NOR', Number(it.dispensed_qty), true));
    if (lines.length === 0) throw new BadRequestException('A receita não tem medicamentos faturáveis (todos externos ou sem preço).');
    // Chave fixa por receita: dois cliques ao mesmo tempo emitiam duas faturas. O stock já saiu na dispensa.
    const inv = await this.billing.bill(schema, { ...w, storeId: rx.store_id ?? w.storeId }, { source: 'PRESCRIPTION', id, already: 'Receita já faturada.' }, lines, await this.payer(schema, rx.patient_id, pay), { prescriptionDispensed: true, onIssued: async (tx, inv) => {
      if (!(await tx.$executeRaw(Prisma.sql`UPDATE clinic_prescriptions SET invoice_id = ${inv.id}::uuid WHERE id = ${id}::uuid AND invoice_id IS NULL`))) throw new BadRequestException('Receita já faturada.');
    } });
    return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, fiscal: inv.fiscal };
  }

  // ── Faturação dos atos (consulta, exame, internação) ───────
  /** Quem paga: o cliente e o NIF escolhidos no momento ou, sem escolha, os da ficha do paciente. */
  private async payer(schema: string, patientId: string | null, pay: VerticalPayDto): Promise<VerticalPayDto> {
    if (!patientId || pay.customerId || pay.customerTaxId) return pay;
    const p = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ customer_id: string | null; nif: string | null }[]>(Prisma.sql`SELECT customer_id, nif FROM clinic_patients WHERE id = ${patientId}::uuid`)))[0];
    return { ...pay, customerId: p?.customer_id ?? undefined, customerTaxId: p?.customer_id ? undefined : p?.nif ?? undefined };
  }

  /**
   * Fatura um ato clínico com o pagamento verdadeiro. CONVÉNIO: ao paciente vai só a coparticipação; a parte coberta fica na
   * conta do convénio (sinistro), que depois se fatura à seguradora. Um ato só se cobra uma vez.
   */
  async billAct(schema: string, w: Worker, act: { source: ActSource; id: string; already: string; description: string; gross: number; patientId: string | null; patientName: string | null; storeId: string | null }, pay: VerticalPayDto): Promise<ActBill> {
    const done = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ billed: boolean }[]>(Prisma.sql`SELECT ${billed(act.source)} AS billed FROM ${ACT_TABLE[act.source]} a WHERE a.id = ${act.id}::uuid`));
    if (done[0]?.billed) throw new BadRequestException(act.already);
    const cov = await this.resolvePatientCoverage(schema, act.patientId);
    const covered = cov ? round2((act.gross * cov.coveragePct) / 100) : 0, copay = round2(act.gross - covered);
    const claim = (invoiceId: string | null) => ({ source: act.source, sourceId: act.id, patientId: act.patientId, patientName: act.patientName, gross: act.gross, covered, copay, cov, invoiceId, by: w.id, storeId: act.storeId ?? w.storeId });
    let inv: { id: string; number: string; grossTotal: number; fiscal?: unknown } | null = null;
    if (copay > 0) {
      // A fatura do paciente, a marca no ato e a parte do convénio gravam-se juntas: ou ficam as três ou nenhuma.
      inv = await this.billing.bill(schema, { ...w, storeId: act.storeId ?? w.storeId }, { source: act.source, id: act.id, already: act.already },
        [await this.clinicalLine(schema, `${act.description}${cov ? ` (coparticipação · ${cov.name})` : ''}`, copay)], await this.payer(schema, act.patientId, pay), { onIssued: async (tx, issued) => {
          if (!(await tx.$executeRaw(Prisma.sql`UPDATE ${ACT_TABLE[act.source]} SET invoice_id = ${issued.id}::uuid WHERE id = ${act.id}::uuid AND invoice_id IS NULL`))) throw new BadRequestException(act.already);
          await this.writeClaim(tx, claim(issued.id));
        } });
    } else await this.prisma.runInTenant(schema, (tx) => this.writeClaim(tx, claim(null)));
    return { invoiceId: inv?.id ?? null, invoiceNumber: inv?.number ?? null, grossTotal: inv?.grossTotal, covered, copay, insurer: cov?.name ?? null, fiscal: inv?.fiscal };
  }

  // ── Sinais vitais ──────────────────────────────────────────
  async addVitals(schema: string, by: Worker, dto: {
    patientId: string; consultationId?: string; temperatureC?: number; systolic?: number; diastolic?: number;
    heartRate?: number; respRate?: number; spo2?: number; weightKg?: number; heightCm?: number; notes?: string;
  }) {
    const some = [dto.temperatureC, dto.systolic, dto.diastolic, dto.heartRate, dto.respRate, dto.spo2, dto.weightKg, dto.heightCm].some((v) => v != null);
    if (!some) throw new BadRequestException('Escreva pelo menos uma medição.');
    if (dto.systolic != null && dto.diastolic != null && dto.diastolic >= dto.systolic) throw new BadRequestException('Na tensão arterial, a máxima tem de ser maior do que a mínima.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const p = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM clinic_patients WHERE id = ${dto.patientId}::uuid`);
      if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_vitals (patient_id, consultation_id, temperature_c, systolic, diastolic, heart_rate, resp_rate, spo2, weight_kg, height_cm, notes, recorded_by)
        VALUES (${dto.patientId}::uuid, ${dto.consultationId || null}::uuid, ${dto.temperatureC ?? null}, ${dto.systolic ?? null},
                ${dto.diastolic ?? null}, ${dto.heartRate ?? null}, ${dto.respRate ?? null}, ${dto.spo2 ?? null},
                ${dto.weightKg ?? null}, ${dto.heightCm ?? null}, ${dto.notes?.trim() || null}, ${by.id}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  // ── Prontuário eletrónico (EHR) — linha do tempo derivada, nunca se apaga ──
  async patientRecord(schema: string, patientId: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const patient = await tx.$queryRaw<Record<string, unknown>[]>(
        Prisma.sql`SELECT * FROM clinic_patients WHERE id = ${patientId}::uuid`);
      if (!patient[0]) throw new NotFoundException('Paciente não encontrado.');
      const consultations = await tx.$queryRaw(Prisma.sql`
        SELECT id, professional, symptoms, diagnosis, prescription, notes, fee, invoice_id, created_at
        FROM clinic_consultations WHERE patient_id = ${patientId}::uuid ORDER BY created_at DESC LIMIT 100`);
      const prescriptions = await tx.$queryRaw(Prisma.sql`
        SELECT id, number, professional, status, issued_at, dispensed_at,
               (SELECT COUNT(*)::int FROM clinic_prescription_items i WHERE i.prescription_id = p.id) AS item_count
        FROM clinic_prescriptions p WHERE patient_id = ${patientId}::uuid ORDER BY issued_at DESC LIMIT 100`);
      const vitals = await tx.$queryRaw(Prisma.sql`
        SELECT * FROM clinic_vitals WHERE patient_id = ${patientId}::uuid ORDER BY recorded_at DESC LIMIT 50`);
      const admissions = await tx.$queryRaw(Prisma.sql`
        SELECT id, number, bed_label, professional, reason, status, admitted_at, discharged_at, total
        FROM clinic_admissions WHERE patient_id = ${patientId}::uuid ORDER BY admitted_at DESC LIMIT 50`);
      const exams = await tx.$queryRaw(Prisma.sql`
        SELECT id, exam_type, requested_by, status, result_text, requested_at, done_at
        FROM clinic_exams WHERE patient_id = ${patientId}::uuid ORDER BY requested_at DESC LIMIT 100`);
      return { patient: patient[0], consultations, prescriptions, vitals, admissions, exams };
    });
  }

  // ── Leitos / internação ────────────────────────────────────
  listBeds(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT b.*, a.id AS admission_id, a.number AS admission_number, a.patient_id AS admitted_patient_id, a.patient_name AS admitted_patient, a.admitted_at, a.professional AS admitted_by, a.accrued, a.rate_since, a.daily_rate AS admitted_rate
        FROM clinic_beds b
        LEFT JOIN LATERAL (
          SELECT id, number, patient_id, patient_name, admitted_at, professional, accrued, rate_since, daily_rate FROM clinic_admissions
          WHERE bed_id = b.id AND status = 'ADMITTED' ORDER BY admitted_at DESC LIMIT 1
        ) a ON TRUE
        WHERE b.is_active = TRUE AND ${inStore(Prisma.sql`b.store_id`, storeId)} ORDER BY b.ward, b.sort_order, b.code`));
  }

  async createBed(schema: string, dto: { code: string; ward?: string; room?: string; dailyRate?: number }, storeId?: string | null) {
    const code = dto.code?.trim(); if (!code) throw new BadRequestException('Indique o código do leito (ex.: ENF-01).');
    const ward = BED_WARDS.includes(dto.ward ?? '') ? dto.ward : 'ENFERMARIA';
    return this.prisma.runInTenant(schema, async (tx) => {
      const same = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM clinic_beds WHERE is_active = TRUE AND lower(code) = lower(${code}) AND ${inStore(Prisma.sql`store_id`, storeId)} LIMIT 1`);
      if (same[0]) throw new BadRequestException(`Já existe o leito «${code}».`);
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_beds (code, ward, room, daily_rate, store_id)
        VALUES (${code}, ${ward}, ${dto.room?.trim() || null}, ${Number(dto.dailyRate) || 0}, ${storeId ?? null}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  private async bedOf(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>) {
    const b = (await tx.$queryRaw<{ id: string; code: string; ward: string; status: string; daily_rate: string; is_active: boolean; store_id: string | null; busy: boolean }[]>(Prisma.sql`SELECT b.id, b.code, b.ward, b.status, b.daily_rate, b.is_active, b.store_id,
      EXISTS (SELECT 1 FROM clinic_admissions a WHERE a.bed_id = b.id AND a.status = 'ADMITTED') AS busy FROM clinic_beds b WHERE b.id = ${id}::uuid FOR UPDATE OF b`))[0];
    if (!b) throw new NotFoundException('Leito não encontrado.');
    assertInStore(b.store_id, w, 'Este leito'); return b;
  }

  /** Diária, ala, sala ou retirar o leito. Quem já está internado mantém a diária combinada. */
  async updateBed(schema: string, id: string, dto: { ward?: string; room?: string; dailyRate?: number; isActive?: boolean }, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const b = await this.bedOf(tx, id, w);
      if (dto.isActive === false && b.busy) throw new BadRequestException(`O leito ${b.code} tem um paciente internado.`);
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET ward = COALESCE(${dto.ward && BED_WARDS.includes(dto.ward) ? dto.ward : null}, ward), room = ${dto.room === undefined ? Prisma.sql`room` : Prisma.sql`${dto.room.trim() || null}`},
        daily_rate = COALESCE(${dto.dailyRate ?? null}::numeric, daily_rate), is_active = COALESCE(${dto.isActive ?? null}, is_active) WHERE id = ${id}::uuid`);
      return { ok: true as const };
    });
  }

  /** Livre, limpeza, manutenção ou bloqueado. «Ocupado» vem de internar um paciente (à mão deixava camas ocupadas por ninguém). */
  async setBedStatus(schema: string, id: string, status: string, w: Worker) {
    if (!['FREE', 'CLEANING', 'MAINTENANCE', 'BLOCKED'].includes(status)) throw new BadRequestException('Estado de leito inválido: para o ocupar, interne o paciente.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const b = await this.bedOf(tx, id, w);
      if (b.busy) throw new BadRequestException('O leito tem um paciente internado — dê alta/transfira primeiro.');
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET status = ${status} WHERE id = ${id}::uuid`);
      return { ok: true as const };
    });
  }

  async admitPatient(schema: string, by: Worker, dto: { patientId?: string; patientName?: string; bedId: string; professional?: string; reason?: string; notes?: string; triageId?: string }) {
    return this.prisma.runInTenant(schema, async (tx) => {
      // Vindo da emergência: a triagem fecha-se com o internamento, e quem chegou sem ficha passa a tê-la.
      const tri = dto.triageId ? (await tx.$queryRaw<{ status: string; patient_id: string | null; patient_name: string; complaint: string | null }[]>(Prisma.sql`SELECT status, patient_id, patient_name, complaint FROM clinic_triage WHERE id = ${dto.triageId}::uuid FOR UPDATE`))[0] : null;
      if (dto.triageId && !tri) throw new NotFoundException('Episódio de emergência não encontrado.');
      if (tri && !TRIAGE_NEXT[tri.status]?.length) throw new BadRequestException('Este episódio de emergência já está fechado.');
      let patientId = dto.patientId ?? tri?.patient_id ?? null; const newName = dto.patientName?.trim() || tri?.patient_name || null;
      if (!patientId) {
        if (!newName) throw new BadRequestException('Indique o paciente a internar.');
        patientId = (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO clinic_patients (name) VALUES (${newName}) RETURNING id`))[0].id;
      }
      // FOR UPDATE no paciente: dois internamentos em simultâneo (leitos diferentes) passavam ambos.
      const p = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE id = ${patientId}::uuid FOR UPDATE`);
      if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
      const bed = await this.bedOf(tx, dto.bedId, by);
      if (!bed.is_active) throw new NotFoundException('Leito não encontrado.');
      if (bed.status !== 'FREE' || bed.busy) throw new BadRequestException(`O leito ${bed.code} não está livre.`);
      const already = await tx.$queryRaw<{ number: string }[]>(Prisma.sql`SELECT number FROM clinic_admissions WHERE patient_id = ${patientId}::uuid AND status = 'ADMITTED' LIMIT 1`);
      if (already[0]) throw new BadRequestException(`Este paciente já está internado (${already[0].number}).`);

      const year = luandaYear();
      const seq = await allocateDocumentNumber(tx, 'INT', year);
      const number = formatCounterNumber('INT', year, seq);
      const bedLabel = `${bed.ward} ${bed.code}`;
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_admissions (number, patient_id, patient_name, bed_id, bed_label, professional, reason, daily_rate, total, notes, created_by, store_id)
        VALUES (${number}, ${patientId}::uuid, ${p[0].name}, ${dto.bedId}::uuid, ${bedLabel},
                ${dto.professional?.trim() || null}, ${dto.reason?.trim() || tri?.complaint || null}, ${Number(bed.daily_rate)}, ${Number(bed.daily_rate)},
                ${dto.notes?.trim() || null}, ${by.id}::uuid, ${bed.store_id ?? by.storeId}::uuid)
        RETURNING id`);
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET status = 'OCCUPIED' WHERE id = ${dto.bedId}::uuid`);
      if (dto.triageId) await tx.$executeRaw(Prisma.sql`UPDATE clinic_triage SET status = 'ADMITTED', patient_id = ${patientId}::uuid, attended_at = COALESCE(attended_at, now()), closed_at = now() WHERE id = ${dto.triageId}::uuid`);
      await this.audit.recordInTx(tx, {
        actorId: by.id ?? null, actorName: by.name ?? null,
        action: 'PATIENT_ADMITTED', entity: 'clinic_admission', entityId: rows[0].id,
        details: { number, patient: p[0].name, bed: bedLabel },
      });
      return { id: rows[0].id, number };
    });
  }

  private async admissionOf(tx: Prisma.TransactionClient, id: string, w: Pick<Worker, 'storeId'>) {
    const a = (await tx.$queryRaw<{ id: string; number: string; bed_id: string | null; bed_label: string | null; status: string; daily_rate: string; accrued: string | null; since: Date; patient_name: string | null; store_id: string | null }[]>(
      Prisma.sql`SELECT id, number, bed_id, bed_label, status, daily_rate, accrued, COALESCE(rate_since, admitted_at) AS since, patient_name, store_id FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`))[0];
    if (!a) throw new NotFoundException('Internação não encontrada.');
    assertInStore(a.store_id, w, 'Esta internação');
    if (a.status !== 'ADMITTED') throw new BadRequestException('Esta internação já foi fechada.');
    return a;
  }

  /**
   * MUDAR DE LEITO (enfermaria → UTI, avaria…): o internamento é o mesmo. Os dias completos ficam à diária do leito antigo e o
   * dia em curso passa à do novo; o leito antigo vai para limpeza. A mensagem «transfira primeiro» mandava fazer o que não existia.
   */
  async transferBed(schema: string, id: string, bedId: string, w: Worker) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const a = await this.admissionOf(tx, id, w); const bed = await this.bedOf(tx, bedId, w);
      if (a.bed_id === bedId) throw new BadRequestException('O paciente já está neste leito.');
      if (!bed.is_active || bed.status !== 'FREE' || bed.busy) throw new BadRequestException(`O leito ${bed.code} não está livre.`);
      const whole = Math.max(0, Math.floor((Date.now() - new Date(a.since).getTime()) / 86_400_000)), label = `${bed.ward} ${bed.code}`;
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_admissions SET bed_id = ${bedId}::uuid, bed_label = ${label}, daily_rate = ${Number(bed.daily_rate)},
        accrued = COALESCE(accrued, 0) + ${round2(whole * Number(a.daily_rate))}, accrued_days = COALESCE(accrued_days, 0) + ${whole}, rate_since = ${new Date(new Date(a.since).getTime() + whole * 86_400_000)}::timestamptz WHERE id = ${id}::uuid`);
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET status = 'OCCUPIED' WHERE id = ${bedId}::uuid`);
      if (a.bed_id) await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET status = 'CLEANING' WHERE id = ${a.bed_id}::uuid`);
      await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'PATIENT_BED_CHANGED', entity: 'clinic_admission', entityId: id, details: { number: a.number, patient: a.patient_name, from: a.bed_label, to: label } });
      return { ok: true as const, bedLabel: label };
    });
  }

  /** Alta/óbito: fecha a internação, calcula diárias e liberta o leito (→ limpeza). */
  async dischargePatient(schema: string, id: string, by: Worker, outcome = 'DISCHARGED') {
    const status = ['DISCHARGED', 'DECEASED'].includes(outcome) ? outcome : 'DISCHARGED';
    return this.prisma.runInTenant(schema, async (tx) => {
      const a = await this.admissionOf(tx, id, by);
      // Diárias: dias já fechados nos leitos anteriores + os deste leito (o dia começado conta; no mínimo 1 no total).
      const before = (await tx.$queryRaw<{ d: number }[]>(Prisma.sql`SELECT COALESCE(accrued_days, 0)::int AS d FROM clinic_admissions WHERE id = ${id}::uuid`))[0]?.d ?? 0;
      const here = Math.max(before ? 0 : 1, Math.ceil((Date.now() - new Date(a.since).getTime()) / 86_400_000)), days = before + here;
      const total = round2(Number(a.accrued ?? 0) + here * Number(a.daily_rate));
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_admissions
        SET status = ${status}, discharged_at = now(), total = ${total}, days = ${days} WHERE id = ${id}::uuid`);
      if (a.bed_id) await tx.$executeRaw(Prisma.sql`UPDATE clinic_beds SET status = 'CLEANING' WHERE id = ${a.bed_id}::uuid`);
      await this.audit.recordInTx(tx, {
        actorId: by.id ?? null, actorName: by.name ?? null,
        action: status === 'DECEASED' ? 'PATIENT_DECEASED' : 'PATIENT_DISCHARGED',
        entity: 'clinic_admission', entityId: id,
        details: { number: a.number, patient: a.patient_name, days, total },
      });
      return { ok: true as const, days, total };
    });
  }

  listAdmissions(schema: string, status?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT a.*, ${billed('ADMISSION')} AS billed FROM clinic_admissions a WHERE ${inStore(Prisma.sql`a.store_id`, storeId)}${status ? Prisma.sql` AND a.status = ${status}` : Prisma.empty} ORDER BY a.admitted_at DESC LIMIT 200`));
  }

  /** Fatura a internação (documento fiscal AGT). Só depois da alta — o total só está fechado quando as diárias foram calculadas. */
  async invoiceAdmission(schema: string, id: string, w: Worker, pay: VerticalPayDto): Promise<ActBill> {
    const a = (await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ number: string; status: string; total: string; patient_id: string | null; patient_name: string | null; bed_label: string | null; store_id: string | null }[]>(
        Prisma.sql`SELECT number, status, total, patient_id, patient_name, bed_label, store_id FROM clinic_admissions WHERE id = ${id}::uuid`)))[0];
    if (!a) throw new NotFoundException('Internação não encontrada.');
    assertInStore(a.store_id, w, 'Esta internação');
    if (a.status === 'ADMITTED') throw new BadRequestException('Dê alta ao paciente antes de faturar (as diárias ainda não estão fechadas).');
    if (!(Number(a.total) > 0)) throw new BadRequestException('A internação não tem valor a faturar.');
    return this.billAct(schema, w, { source: 'ADMISSION', id, already: 'Internação já faturada.', description: `Internação ${a.number}${a.bed_label ? ` — ${a.bed_label}` : ''}`, gross: Number(a.total), patientId: a.patient_id, patientName: a.patient_name, storeId: a.store_id }, pay);
  }

  // ── Emergência / triagem ───────────────────────────────────
  async registerTriage(schema: string, by: Worker, dto: {
    patientId?: string; patientName?: string; complaint?: string; risk?: string; room?: string; professional?: string;
  }) {
    let name = dto.patientName?.trim();
    const risk = TRIAGE_RISKS.includes(dto.risk ?? '') ? dto.risk : 'GREEN';
    return this.prisma.runInTenant(schema, async (tx) => {
      if (dto.patientId) {
        const p = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE id = ${dto.patientId}::uuid`);
        if (p[0]) name = p[0].name;
      }
      if (!name) throw new BadRequestException('Indique o paciente (nome ou ficha).');
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_triage (store_id, patient_id, patient_name, complaint, risk, room, professional, created_by)
        VALUES (${by.storeId}::uuid, ${dto.patientId || null}::uuid, ${name}, ${dto.complaint?.trim() || null}, ${risk},
                ${dto.room?.trim() || null}, ${dto.professional?.trim() || null}, ${by.id}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  async setTriageStatus(schema: string, id: string, status: string, w: Worker, x: { risk?: string } = {}) {
    if (status === 'ADMITTED') throw new BadRequestException('Para internar, escolha o leito.');
    if (!(status in TRIAGE_NEXT)) throw new BadRequestException('Estado de triagem inválido.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = (await tx.$queryRaw<{ status: string; risk: string; patient_name: string; store_id: string | null }[]>(Prisma.sql`SELECT status, risk, patient_name, store_id FROM clinic_triage WHERE id = ${id}::uuid FOR UPDATE`))[0];
      if (!r) throw new NotFoundException('Episódio de emergência não encontrado.');
      assertInStore(r.store_id, w, 'Este episódio');
      // Reavaliar o risco (Manchester) sem mudar de fase: um doente em espera pode piorar.
      const risk = x.risk && TRIAGE_RISKS.includes(x.risk) ? x.risk : r.risk;
      if (r.status !== status && !TRIAGE_NEXT[r.status]?.includes(status)) throw new BadRequestException('Este episódio já não pode passar a esse estado.');
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_triage SET status = ${status}, risk = ${risk}${status === 'IN_CARE' ? Prisma.sql`, attended_at = COALESCE(attended_at, now())` : Prisma.empty}${['DISCHARGED', 'DECEASED'].includes(status) ? Prisma.sql`, closed_at = now()` : Prisma.empty} WHERE id = ${id}::uuid`);
      if (status === 'DECEASED' || risk !== r.risk) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: status === 'DECEASED' ? 'PATIENT_DECEASED' : 'TRIAGE_RISK_CHANGED', entity: 'clinic_triage', entityId: id, details: { patient: r.patient_name, from: r.risk, to: risk } });
      return { ok: true as const };
    });
  }

  /** Fila de emergência ativa, ordenada por risco (Manchester) e chegada. */
  emergencyQueue(schema: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT *, FLOOR(EXTRACT(EPOCH FROM (now() - arrived_at)) / 60)::int AS wait_min
        FROM clinic_triage WHERE status IN ('WAITING','IN_CARE','OBSERVATION') AND ${inStore(Prisma.sql`store_id`, storeId)}
        ORDER BY CASE risk WHEN 'RED' THEN 0 WHEN 'ORANGE' THEN 1 WHEN 'YELLOW' THEN 2 WHEN 'GREEN' THEN 3 ELSE 4 END, arrived_at`));
  }

  // ── Exames ─────────────────────────────────────────────────
  async requestExam(schema: string, by: Worker, dto: { patientId?: string; patientName?: string; examType: string; requestedBy?: string; fee?: number }) {
    if (!dto.examType?.trim()) throw new BadRequestException('Indique o tipo de exame.');
    return this.prisma.runInTenant(schema, async (tx) => {
      let name = dto.patientName?.trim() || null;
      if (dto.patientId) {
        const p = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_patients WHERE id = ${dto.patientId}::uuid`);
        if (!p[0]) throw new NotFoundException('Paciente não encontrado.');
        name = p[0].name;
      }
      // Um exame sem paciente não entra no prontuário de ninguém nem se sabe a quem entregar.
      if (!name) throw new BadRequestException('Indique o paciente do exame.');
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_exams (patient_id, patient_name, exam_type, requested_by, fee, created_by, store_id)
        VALUES (${dto.patientId || null}::uuid, ${name}, ${dto.examType.trim()}, ${dto.requestedBy?.trim() || null},
                ${Number(dto.fee) || 0}, ${by.id}::uuid, ${by.storeId}::uuid)
        RETURNING id`);
      return rows[0];
    });
  }

  /** Avança o exame e guarda o resultado. Um resultado já escrito só se corrige deixando na auditoria o que lá estava. */
  async updateExam(schema: string, id: string, dto: { status?: string; resultText?: string; fee?: number }, w: Worker) {
    if (dto.status && !(dto.status in EXAM_NEXT)) throw new BadRequestException('Estado de exame inválido.');
    return this.prisma.runInTenant(schema, async (tx) => {
      const e = (await tx.$queryRaw<{ status: string; result_text: string | null; exam_type: string; patient_name: string | null; store_id: string | null; billed: boolean }[]>(Prisma.sql`SELECT a.status, a.result_text, a.exam_type, a.patient_name, a.store_id, ${billed('EXAM')} AS billed FROM clinic_exams a WHERE a.id = ${id}::uuid FOR UPDATE`))[0];
      if (!e) throw new NotFoundException('Exame não encontrado.');
      assertInStore(e.store_id, w, 'Este exame');
      const status = dto.status ?? e.status, text = dto.resultText === undefined ? e.result_text : dto.resultText.trim() || null;
      if (status !== e.status && !EXAM_NEXT[e.status]?.includes(status)) throw new BadRequestException(e.status === 'CANCELLED' ? 'Exame cancelado.' : 'O exame não pode passar a esse estado.');
      if (status === 'CANCELLED' && e.billed) throw new BadRequestException('Exame já faturado: anule primeiro a fatura.');
      if (dto.fee !== undefined && e.billed) throw new BadRequestException('Exame já faturado: o preço já não muda.');
      if (text !== e.result_text && !['DONE', 'DELIVERED'].includes(status)) throw new BadRequestException('O resultado escreve-se ao concluir o exame.');
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_exams SET status = ${status}, result_text = ${text}, fee = COALESCE(${dto.fee ?? null}::numeric, fee), done_at = ${['DONE', 'DELIVERED'].includes(status) ? Prisma.sql`COALESCE(done_at, now())` : Prisma.sql`NULL`} WHERE id = ${id}::uuid`);
      if (e.result_text && text !== e.result_text) await this.audit.recordInTx(tx, { actorId: w.id, actorName: w.name, action: 'EXAM_RESULT_CHANGED', entity: 'clinic_exam', entityId: id, details: { exam: e.exam_type, patient: e.patient_name, before: e.result_text.slice(0, 2000) } });
      return { ok: true as const };
    });
  }

  listExams(schema: string, status?: string, storeId?: string | null) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT a.*, ${billed('EXAM')} AS billed FROM clinic_exams a WHERE ${inStore(Prisma.sql`a.store_id`, storeId)}${status ? Prisma.sql` AND a.status = ${status}` : Prisma.empty} ORDER BY a.requested_at DESC LIMIT 200`));
  }

  /** Fatura um exame (documento fiscal AGT; com convénio, o paciente paga só a coparticipação). */
  async invoiceExam(schema: string, id: string, w: Worker, pay: VerticalPayDto): Promise<ActBill> {
    const e = (await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ exam_type: string; fee: string; status: string; patient_id: string | null; patient_name: string | null; store_id: string | null }[]>(
        Prisma.sql`SELECT exam_type, fee, status, patient_id, patient_name, store_id FROM clinic_exams WHERE id = ${id}::uuid`)))[0];
    if (!e) throw new NotFoundException('Exame não encontrado.');
    assertInStore(e.store_id, w, 'Este exame');
    if (e.status === 'CANCELLED') throw new BadRequestException('Exame cancelado — não se fatura.');
    if (!(Number(e.fee) > 0)) throw new BadRequestException('Defina o preço do exame antes de faturar.');
    return this.billAct(schema, w, { source: 'EXAM', id, already: 'Exame já faturado.', description: `Exame — ${e.exam_type}`, gross: Number(e.fee), patientId: e.patient_id, patientName: e.patient_name, storeId: e.store_id }, pay);
  }

  /** Cobertura do convénio do paciente (null = sem convénio). PÚBLICO — reutilizado
   *  pela faturação de consultas/internações (mesma coparticipação dos exames). */
  async resolvePatientCoverage(schema: string, patientId: string | null): Promise<{ insurerId: string; name: string; coveragePct: number } | null> {
    if (!patientId) return null;
    return this.prisma.runInTenant(schema, async (tx) => {
      const reg = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('clinic_insurers')::text AS r`);
      if (!reg[0]?.r) return null;
      const rows = await tx.$queryRaw<{ id: string; name: string; coverage_pct: string }[]>(Prisma.sql`
        SELECT i.id, i.name, i.coverage_pct FROM clinic_patients p
        JOIN clinic_insurers i ON i.id = p.insurer_id AND i.is_active = TRUE
        WHERE p.id = ${patientId}::uuid`);
      if (!rows[0]) return null;
      return { insurerId: rows[0].id, name: rows[0].name, coveragePct: Number(rows[0].coverage_pct) };
    });
  }

  /**
   * Regista o sinistro do convénio (a parte coberta) de QUALQUER ato clínico
   * (exame/consulta/internação). Só grava se houver convénio e valor coberto.
   */
  private async writeClaim(tx: Prisma.TransactionClient, d: {
    source: string; sourceId: string; patientId: string | null; patientName: string | null;
    gross: number; covered: number; copay: number; cov: { insurerId: string; name: string } | null; invoiceId: string | null; by: string | null; storeId?: string | null;
  }) {
    if (!d.cov || !(d.covered > 0)) return;
    // Um ato = um sinistro: o lock por ato serializa pedidos em simultâneo e o
    // NOT EXISTS impede cobrar a seguradora duas vezes pelo mesmo ato.
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'claim:' + d.source + ':' + d.sourceId}))`);
    const inserted = await tx.$executeRaw(Prisma.sql`
        INSERT INTO clinic_insurer_claims (insurer_id, insurer_name, patient_id, patient_name, source_type, source_id, invoice_id, gross_total, covered, copay, created_by, store_id)
        SELECT ${d.cov!.insurerId}::uuid, ${d.cov!.name}, ${d.patientId}::uuid, ${d.patientName}, ${d.source}, ${d.sourceId}::uuid, ${d.invoiceId}::uuid, ${d.gross}, ${d.covered}, ${d.copay}, ${d.by}::uuid, ${d.storeId ?? null}::uuid
        WHERE NOT EXISTS (SELECT 1 FROM clinic_insurer_claims WHERE source_type = ${d.source} AND source_id = ${d.sourceId}::uuid)`);
    if (inserted === 0 && !d.invoiceId) {
      const what = d.source === 'ADMISSION' ? 'Internação' : d.source === 'EXAM' ? 'Exame' : 'Consulta';
      throw new BadRequestException(`${what} já faturad${what.endsWith('a') ? 'a' : 'o'}.`);
    }
  }

  // ── Convénios / Seguros ────────────────────────────────────
  listInsurers(schema: string) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`SELECT * FROM clinic_insurers WHERE is_active = TRUE ORDER BY name`));
  }

  async createInsurer(schema: string, dto: { name: string; plan?: string; coveragePct?: number; nif?: string }) {
    if (!dto.name?.trim()) throw new BadRequestException('Indique o nome do convénio.');
    const pct = Number.isFinite(Number(dto.coveragePct)) ? Math.max(0, Math.min(100, Number(dto.coveragePct))) : 80;
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO clinic_insurers (name, plan, coverage_pct, nif)
        VALUES (${dto.name.trim()}, ${dto.plan?.trim() || null}, ${pct}, ${dto.nif?.trim().toUpperCase() || null})
        RETURNING id`);
      return rows[0];
    });
  }

  /** Cobertura, NIF ou retirar o convénio. Os atos já faturados mantêm a cobertura que tinham. */
  async updateInsurer(schema: string, id: string, dto: { name?: string; plan?: string; coveragePct?: number; nif?: string; isActive?: boolean }) {
    const n = await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE clinic_insurers SET name = COALESCE(${dto.name?.trim() || null}, name), plan = ${dto.plan === undefined ? Prisma.sql`plan` : Prisma.sql`${dto.plan.trim() || null}`},
      nif = ${dto.nif === undefined ? Prisma.sql`nif` : Prisma.sql`${dto.nif.trim().toUpperCase() || null}`}, coverage_pct = COALESCE(${dto.coveragePct ?? null}::numeric, coverage_pct), is_active = COALESCE(${dto.isActive ?? null}, is_active) WHERE id = ${id}::uuid`));
    if (!n) throw new NotFoundException('Convénio não encontrado.');
    return { ok: true as const };
  }

  async assignPatientInsurer(schema: string, patientId: string, insurerId: string | null) {
    return this.prisma.runInTenant(schema, async (tx) => {
      let name: string | null = null;
      if (insurerId) {
        const i = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM clinic_insurers WHERE id = ${insurerId}::uuid`);
        if (!i[0]) throw new NotFoundException('Convénio não encontrado.');
        name = i[0].name;
      }
      const n = await tx.$executeRaw(Prisma.sql`UPDATE clinic_patients SET insurer_id = ${insurerId}::uuid, insurer = ${name}, updated_at = now() WHERE id = ${patientId}::uuid`);
      if (!n) throw new NotFoundException('Paciente não encontrado.');
      return { ok: true as const };
    });
  }

  /** Se a fatura do convénio foi anulada, o ato volta a «por faturar»: já não há documento nenhum em nome da seguradora. */
  async listClaims(schema: string, status?: string, storeId?: string | null) {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ status: string; annulled: boolean; claim_invoice_id: string | null; claim_invoice_number: string | null }[]>(Prisma.sql`SELECT k.*, i.number AS claim_invoice_number, (k.status = 'SUBMITTED' AND COALESCE(i.status = 'A', FALSE)) AS annulled FROM clinic_insurer_claims k LEFT JOIN invoices i ON i.id = k.claim_invoice_id
        WHERE ${inStore(Prisma.sql`k.store_id`, storeId)}${status ? Prisma.sql` AND (CASE WHEN k.status = 'SUBMITTED' AND i.status = 'A' THEN 'PENDING' ELSE k.status END) = ${status}` : Prisma.empty} ORDER BY k.created_at DESC LIMIT 200`));
    return rows.map(({ annulled, ...k }) => (annulled ? { ...k, status: 'PENDING', claim_invoice_id: null, claim_invoice_number: null } : k));
  }

  /**
   * FATURA AO CONVÉNIO: junta os atos por cobrar à seguradora numa fatura a crédito em nome dela. Antes a parte coberta ficava
   * «submetida» e «paga» sem nunca sair um documento: a clínica recebia dinheiro que não estava faturado.
   */
  async invoiceInsurer(schema: string, insurerId: string, w: Worker, dto: { claimIds?: string[]; dueDate?: string } = {}) {
    const { ins, claims } = await this.prisma.runInTenant(schema, async (tx) => {
      const ins = (await tx.$queryRaw<{ id: string; name: string; nif: string | null; customer_id: string | null }[]>(Prisma.sql`SELECT id, name, nif, customer_id FROM clinic_insurers WHERE id = ${insurerId}::uuid FOR UPDATE`))[0];
      if (!ins) throw new NotFoundException('Convénio não encontrado.');
      await tx.$executeRaw(Prisma.sql`UPDATE clinic_insurer_claims k SET status = 'PENDING', claim_invoice_id = NULL, submitted_at = NULL FROM invoices i WHERE i.id = k.claim_invoice_id AND i.status = 'A' AND k.status = 'SUBMITTED' AND k.insurer_id = ${insurerId}::uuid`);
      const claims = await tx.$queryRaw<{ id: string; source_type: string; patient_name: string | null; covered: string; day: string }[]>(Prisma.sql`SELECT id, source_type, patient_name, covered, to_char(created_at, 'DD/MM/YYYY') AS day FROM clinic_insurer_claims
        WHERE insurer_id = ${insurerId}::uuid AND status = 'PENDING' AND claim_invoice_id IS NULL AND covered > 0 AND ${inStore(Prisma.sql`store_id`, w.storeId)}
        ${dto.claimIds?.length ? Prisma.sql`AND id IN (${Prisma.join(dto.claimIds.map((c) => Prisma.sql`${c}::uuid`))})` : Prisma.empty} ORDER BY created_at LIMIT 200 FOR UPDATE`);
      if (!claims.length) throw new BadRequestException(`Não há nada por faturar a ${ins.name}.`);
      if (!ins.nif && !ins.customer_id) throw new BadRequestException(`Escreva primeiro o NIF de ${ins.name}: a fatura sai em nome do convénio.`);
      if (!ins.customer_id) {
        // A seguradora passa a cliente (conta corrente, extrato, SAF-T). Se já lá estiver com este NIF, usa-se a ficha que existe.
        const c = (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM customers WHERE tax_id = ${ins.nif} LIMIT 1`))[0]
          ?? (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO customers (name, tax_id) VALUES (${ins.name}, ${ins.nif}) RETURNING id`))[0];
        ins.customer_id = c.id; await tx.$executeRaw(Prisma.sql`UPDATE clinic_insurers SET customer_id = ${c.id}::uuid WHERE id = ${insurerId}::uuid`);
      }
      return { ins, claims };
    });
    const lines = []; for (const c of claims) lines.push(await this.clinicalLine(schema, `${ACT_LABEL[c.source_type] ?? 'Ato clínico'} de ${c.patient_name ?? 'paciente'} (${c.day}) — parte do convénio`, Number(c.covered)));
    const ids = claims.map((c) => c.id).sort();
    const inv = await this.billing.bill(schema, w, { source: 'INSURER', id: ids.join(','), already: 'Estes atos já foram faturados ao convénio.' }, lines, { paymentType: 'CREDIT', customerId: ins.customer_id!, dueDate: dto.dueDate }, { onIssued: async (tx, inv) => {
      // Se outro posto faturou ou recusou algum destes atos entretanto, a fatura não sai.
      const n = await tx.$executeRaw(Prisma.sql`UPDATE clinic_insurer_claims SET status = 'SUBMITTED', claim_invoice_id = ${inv.id}::uuid, submitted_at = now() WHERE id IN (${Prisma.join(ids.map((i) => Prisma.sql`${i}::uuid`))}) AND status = 'PENDING' AND claim_invoice_id IS NULL`);
      if (n !== ids.length) throw new ConflictException('A conta deste convénio mudou agora mesmo noutro posto. Atualize e volte a faturar.');
    } });
    return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, claims: ids.length, fiscal: inv.fiscal };
  }

  /** Recebido (entra como recibo na conta corrente do convénio) ou recusado (passa a poder cobrar-se ao paciente). */
  async setClaimStatus(schema: string, id: string, status: string, w: Worker, method: 'TRANSFER' | 'CASH' | 'CARD' | 'EXPRESS' | 'REFERENCE' = 'TRANSFER') {
    if (!['PAID', 'REJECTED', 'PENDING'].includes(status)) throw new BadRequestException(status === 'SUBMITTED' ? 'Para submeter, fature ao convénio.' : 'Estado inválido.');
    const c = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ status: string; covered: string; store_id: string | null; claim_invoice_id: string | null; annulled: boolean; receivable_id: string | null; left: string | null }[]>(Prisma.sql`
      SELECT k.status, k.covered, k.store_id, k.claim_invoice_id, COALESCE(i.status = 'A', FALSE) AS annulled, r.id AS receivable_id, (r.original_amount - r.paid_amount) AS left
      FROM clinic_insurer_claims k LEFT JOIN invoices i ON i.id = k.claim_invoice_id LEFT JOIN receivables r ON r.invoice_id = k.claim_invoice_id AND r.status <> 'CANCELLED' WHERE k.id = ${id}::uuid`)))[0];
    if (!c) throw new NotFoundException('Sinistro não encontrado.');
    assertInStore(c.store_id, w, 'Este sinistro');
    if (c.status === status) return { ok: true as const };
    if (['PAID', 'PATIENT'].includes(c.status)) throw new BadRequestException('Este valor já foi cobrado.');
    if (status === 'PAID') {
      // Antigos: submetidos antes de haver fatura ao convénio. Marcam-se sem recibo.
      if (!c.claim_invoice_id && c.status !== 'SUBMITTED') throw new BadRequestException('Fature primeiro ao convénio.');
      if (c.annulled) throw new BadRequestException('A fatura do convénio foi anulada: fature de novo.');
    } else if (c.claim_invoice_id && !c.annulled) throw new BadRequestException(`Já há fatura em nome do convénio. Emita primeiro a nota de crédito dessa fatura${status === 'REJECTED' ? ' e depois marque como recusado' : ''}.`);
    const mark = async (tx: Prisma.TransactionClient) => {
      const n = await tx.$executeRaw(Prisma.sql`UPDATE clinic_insurer_claims SET status = ${status}, paid_at = ${status === 'PAID' ? Prisma.sql`now()` : Prisma.sql`NULL`}, claim_invoice_id = ${status === 'PAID' ? Prisma.sql`claim_invoice_id` : Prisma.sql`NULL`} WHERE id = ${id}::uuid AND status = ${c.status}`);
      if (!n) throw new ConflictException('Este valor acabou de ser alterado noutro posto. Atualize e confirme.');
    };
    // O recibo e a marca de recebido gravam-se juntos: dois cliques não dão dois recibos.
    const due = status === 'PAID' ? Math.min(Number(c.covered), Number(c.left ?? 0)) : 0;
    if (c.receivable_id && due > 0) await this.receivables.recordPayment(schema, c.receivable_id, { amount: round2(due), method }, { id: w.id, name: w.name }, mark);
    else await this.prisma.runInTenant(schema, mark);
    return { ok: true as const };
  }

  /** O convénio recusou: o paciente paga a parte que estava coberta. */
  async invoiceRejectedClaim(schema: string, id: string, w: Worker, pay: VerticalPayDto) {
    const c = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ status: string; covered: string; source_type: string; patient_id: string | null; insurer_name: string | null; store_id: string | null }[]>(Prisma.sql`SELECT status, covered, source_type, patient_id, insurer_name, store_id FROM clinic_insurer_claims WHERE id = ${id}::uuid`)))[0];
    if (!c) throw new NotFoundException('Sinistro não encontrado.');
    assertInStore(c.store_id, w, 'Este sinistro');
    if (c.status !== 'REJECTED') throw new BadRequestException('Só se cobra ao paciente o que o convénio recusou.');
    const inv = await this.billing.bill(schema, { ...w, storeId: c.store_id ?? w.storeId }, { source: 'CLAIM', id, already: 'Já cobrado ao paciente.' }, [await this.clinicalLine(schema, `${ACT_LABEL[c.source_type] ?? 'Ato clínico'} — parte recusada por ${c.insurer_name ?? 'convénio'}`, Number(c.covered))], await this.payer(schema, c.patient_id, pay), { onIssued: async (tx, inv) => {
      if (!(await tx.$executeRaw(Prisma.sql`UPDATE clinic_insurer_claims SET status = 'PATIENT', claim_invoice_id = ${inv.id}::uuid, paid_at = now() WHERE id = ${id}::uuid AND status = 'REJECTED'`))) throw new BadRequestException('Já cobrado ao paciente.');
    } });
    return { invoiceId: inv.id, invoiceNumber: inv.number, grossTotal: inv.grossTotal, fiscal: inv.fiscal };
  }

  // ── Farmácia: medicamentos com stock/validade p/ a receita ──
  listMedications(schema: string, search?: string) {
    const cond = search?.trim() ? Prisma.sql` AND (p.name ILIKE ${like(search)} OR p.code ILIKE ${like(search)} OR p.active_ingredient ILIKE ${like(search)})` : Prisma.empty;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(Prisma.sql`
        SELECT p.id, p.code, p.name, p.active_ingredient, p.requires_prescription, p.stock_qty, p.unit,
               (SELECT MIN(b.expiry_date) FROM product_batches b WHERE b.product_id = p.id AND b.quantity > 0 AND b.expiry_date >= ${luandaDate()}::date) AS next_expiry
        FROM products p WHERE p.is_active = TRUE${cond}
        ORDER BY p.name LIMIT 30`));
  }
}
