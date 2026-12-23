import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { workerOf } from '../common/vertical-scope';
import { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { ClinicService } from './clinic.service';
import { HospitalService } from './hospital.service';
import { CreateAppointmentDto, CreateConsultationDto, CreatePatientDto, StatusDto, UpdateAppointmentDto, UpdateConsultationDto, UpdatePatientDto } from './dto/clinic.dto';
import { AdmitDto, AssignInsurerDto, BedDto, ClaimStatusDto, DischargeDto, ExamDto, InsurerDto, InsurerInvoiceDto, PrescriptionDto, ProfessionalDto, TransferBedDto, TriageDto, TriageStatusDto, UpdateBedDto, UpdateExamDto, UpdateInsurerDto, UpdateProfessionalDto, VitalsDto } from './dto/hospital.dto';

/** Clínica / Hospital (HIS) — pacientes, agenda, consultas, profissionais,
 *  receitas (dispensa FEFO na farmácia), leitos/internação, triagem e exames. */
@ApiTags('clinic')
@Controller('clinic')
export class ClinicController {
  constructor(
    private readonly svc: ClinicService,
    private readonly hospital: HospitalService,
    private readonly ctx: TenantContext,
  ) {}

  @Get('metrics')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'KPIs da clínica (marcações hoje, consultas, pacientes, receita)' })
  metrics(@CurrentUser() user: JwtPayload) { return this.svc.metrics(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Get('dashboard')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Centro de comando da clínica (agenda de hoje, fila, pacientes, vendas)' })
  dashboard(@CurrentUser() user: JwtPayload) { return this.svc.getDashboard(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  // ── Pacientes ──────────────────────────────────────────────
  @Get('patients')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista pacientes (pesquisa por nome/telefone)' })
  async patients(@CurrentUser() user: JwtPayload, @Query('search') search?: string) {
    const schema = this.ctx.requireTenantSchema();
    const rows = (await this.svc.listPatients(schema, search)) as Record<string, unknown>[];
    // Receção/caixa: lista administrativa (as notas clínicas ficam de fora).
    return (await this.hospital.canSeeClinical(schema, user)) ? rows : rows.map(({ notes: _n, ...r }) => r);
  }

  @Post('patients')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Regista um paciente' })
  createPatient(@Body() dto: CreatePatientDto) { return this.svc.createPatient(this.ctx.requireTenantSchema(), dto); }

  @Get('patients/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Ficha do paciente (com histórico de consultas)' })
  async getPatient(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    const r = await this.svc.getPatient(schema, id);
    if (await this.hospital.canSeeClinical(schema, user)) return r;
    // Sem acesso clínico: ficha administrativa + histórico SEM sintomas/diagnóstico/receita.
    const { notes: _n, ...patient } = r.patient;
    const consultations = (r.consultations as Record<string, unknown>[]).map(({ symptoms: _s, diagnosis: _d, prescription: _p, ...c }) => c);
    return { patient, consultations };
  }

  @Patch('patients/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Atualiza dados do paciente' })
  async updatePatient(@Param('id') id: string, @Body() dto: UpdatePatientDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    if (dto.notes !== undefined) await this.hospital.assertClinical(schema, user); // notas clínicas
    return this.svc.updatePatient(schema, id, dto);
  }

  // ── Agenda (marcações) ─────────────────────────────────────
  @Get('appointments')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Agenda do dia (ou próximas)' })
  appointments(@CurrentUser() user: JwtPayload, @Query('day') day?: string) { return this.svc.listAppointments(this.ctx.requireTenantSchema(), day, workerOf(user).storeId); }

  @Get('appointments/pending-online')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Nº de marcações da loja online por confirmar' })
  async pendingOnline(@CurrentUser() user: JwtPayload) { return { count: await this.svc.pendingOnline(this.ctx.requireTenantSchema(), workerOf(user).storeId) }; }

  @Post('appointments')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cria uma marcação' })
  createAppointment(@Body() dto: CreateAppointmentDto, @CurrentUser() user: JwtPayload) { return this.svc.createAppointment(this.ctx.requireTenantSchema(), workerOf(user), dto); }

  @Patch('appointments/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Remarca ou confirma uma marcação' })
  updateAppointment(@Param('id') id: string, @Body() dto: UpdateAppointmentDto, @CurrentUser() user: JwtPayload) { return this.svc.updateAppointment(this.ctx.requireTenantSchema(), id, dto, workerOf(user)); }

  @Post('appointments/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o estado da marcação (realizada/cancelada/faltou)' })
  apptStatus(@Param('id') id: string, @Body() dto: StatusDto, @CurrentUser() user: JwtPayload) { return this.svc.setAppointmentStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(user)); }

  // ── Consultas ──────────────────────────────────────────────
  @Post('consultations')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Regista uma consulta (sintomas, diagnóstico, receita)' })
  async createConsultation(@Body() dto: CreateConsultationDto, @CurrentUser() user: JwtPayload) {
    // A receção pode abrir a consulta (para faturar); sintomas/diagnóstico/receita só o profissional.
    if (dto.symptoms || dto.diagnosis || dto.prescription) await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user);
    return this.svc.createConsultation(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Get('consultations/unbilled')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Consultas com valor ainda por faturar' })
  unbilled(@CurrentUser() user: JwtPayload) { return this.svc.unbilledConsultations(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Patch('consultations/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Corrige a consulta (o valor só enquanto não estiver faturada)' })
  async updateConsultation(@Param('id') id: string, @Body() dto: UpdateConsultationDto, @CurrentUser() user: JwtPayload) {
    if ([dto.symptoms, dto.diagnosis, dto.prescription, dto.notes].some((v) => v !== undefined)) await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user);
    return this.svc.updateConsultation(this.ctx.requireTenantSchema(), id, dto, workerOf(user));
  }

  @Post('consultations/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura a consulta (documento fiscal AGT)' })
  invoiceConsultation(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.svc.invoiceConsultation(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  // ═══ HOSPITAL (HIS) ════════════════════════════════════════

  // ── Prontuário eletrónico ──────────────────────────────────
  @Get('patients/:id/record')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Prontuário do paciente (consultas, receitas, vitais, internações, exames)' })
  async patientRecord(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    await this.hospital.assertClinical(schema, user);
    return this.hospital.patientRecord(schema, id);
  }

  // ── Profissionais de saúde ─────────────────────────────────
  @Get('professionals')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista profissionais de saúde (por categoria)' })
  professionals(@Query('category') category?: string) { return this.hospital.listProfessionals(this.ctx.requireTenantSchema(), category); }

  @Post('professionals')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Regista um profissional (médico, enfermeiro…)' })
  createProfessional(@Body() dto: ProfessionalDto) { return this.hospital.createProfessional(this.ctx.requireTenantSchema(), dto); }

  @Patch('professionals/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Atualiza profissional (plantão, consultório, horário…)' })
  updateProfessional(@Param('id') id: string, @Body() dto: UpdateProfessionalDto) { return this.hospital.updateProfessional(this.ctx.requireTenantSchema(), id, dto); }

  // ── Receitas médicas + farmácia ────────────────────────────
  @Get('medications')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Medicamentos da farmácia (stock, princípio ativo, próxima validade)' })
  medications(@Query('search') search?: string) { return this.hospital.listMedications(this.ctx.requireTenantSchema(), search); }

  @Get('prescriptions')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista receitas médicas' })
  prescriptions(@CurrentUser() user: JwtPayload, @Query('status') status?: string, @Query('patientId') patientId?: string) {
    return this.hospital.listPrescriptions(this.ctx.requireTenantSchema(), status, patientId, workerOf(user).storeId);
  }

  @Post('prescriptions')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Emite uma receita médica (medicamentos + posologia)' })
  async createPrescription(@Body() dto: PrescriptionDto, @CurrentUser() user: JwtPayload) {
    await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user); // só profissionais prescrevem
    return this.hospital.createPrescription(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Get('prescriptions/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Detalhe da receita (itens + stock da farmácia)' })
  getPrescription(@Param('id') id: string, @CurrentUser() user: JwtPayload) { return this.hospital.getPrescription(this.ctx.requireTenantSchema(), id, workerOf(user)); }

  @Post('prescriptions/:id/dispense')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'DISPENSA a receita: baixa o stock da farmácia por lote (FEFO) + auditoria' })
  dispense(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.hospital.dispensePrescription(this.ctx.requireTenantSchema(), id, workerOf(user));
  }

  @Post('prescriptions/:id/cancel')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cancela a receita (se ainda não dispensada)' })
  cancelPrescription(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.hospital.cancelPrescription(this.ctx.requireTenantSchema(), id, workerOf(user));
  }

  @Post('prescriptions/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura a receita dispensada (venda de farmácia — documento fiscal AGT)' })
  invoicePrescription(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.invoicePrescription(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  // ── Sinais vitais ──────────────────────────────────────────
  @Post('vitals')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Regista sinais vitais do paciente (prontuário)' })
  async addVitals(@Body() dto: VitalsDto, @CurrentUser() user: JwtPayload) {
    await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user);
    return this.hospital.addVitals(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  // ── Leitos / internação ────────────────────────────────────
  @Get('beds')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Mapa de leitos (com o paciente internado em cada um)' })
  beds(@CurrentUser() user: JwtPayload) { return this.hospital.listBeds(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Post('beds')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cria um leito (enfermaria/UTI/isolamento/quarto)' })
  createBed(@Body() dto: BedDto, @CurrentUser() user: JwtPayload) { return this.hospital.createBed(this.ctx.requireTenantSchema(), dto, workerOf(user).storeId); }

  @Patch('beds/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Altera a diária, a ala ou a sala de um leito, ou retira-o' })
  updateBed(@Param('id') id: string, @Body() dto: UpdateBedDto, @CurrentUser() user: JwtPayload) { return this.hospital.updateBed(this.ctx.requireTenantSchema(), id, dto, workerOf(user)); }

  @Post('beds/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o estado do leito (livre/limpeza/manutenção/bloqueado)' })
  bedStatus(@Param('id') id: string, @Body() dto: StatusDto, @CurrentUser() user: JwtPayload) { return this.hospital.setBedStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(user)); }

  @Get('admissions')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista internações' })
  async admissions(@CurrentUser() user: JwtPayload, @Query('status') status?: string) {
    const rows = (await this.hospital.listAdmissions(this.ctx.requireTenantSchema(), status, workerOf(user).storeId)) as Record<string, unknown>[];
    return (await this.hospital.canSeeClinical(this.ctx.requireTenantSchema(), user)) ? rows : rows.map(({ reason: _r, notes: _n, ...r }) => r); // o motivo do internamento é clínico
  }

  @Post('admissions')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Interna um paciente num leito livre' })
  admit(@Body() dto: AdmitDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.admitPatient(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Post('admissions/:id/transfer')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o paciente internado para outro leito livre' })
  transferBed(@Param('id') id: string, @Body() dto: TransferBedDto, @CurrentUser() user: JwtPayload) { return this.hospital.transferBed(this.ctx.requireTenantSchema(), id, dto.bedId, workerOf(user)); }

  @Post('admissions/:id/discharge')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Alta/óbito: fecha a internação, calcula diárias e liberta o leito' })
  async discharge(@Param('id') id: string, @Body() dto: DischargeDto, @CurrentUser() user: JwtPayload) {
    if (dto?.outcome === 'DECEASED') await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user); // o óbito é declarado por um profissional
    return this.hospital.dischargePatient(this.ctx.requireTenantSchema(), id, workerOf(user), dto?.outcome);
  }

  @Post('admissions/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura a internação (documento fiscal AGT) — só após a alta' })
  invoiceAdmission(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.invoiceAdmission(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  // ── Emergência / triagem ───────────────────────────────────
  @Get('emergency')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fila de emergência ativa (ordenada por risco de Manchester)' })
  emergency(@CurrentUser() user: JwtPayload) { return this.hospital.emergencyQueue(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Post('emergency')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Regista chegada à emergência (triagem + classificação de risco)' })
  triage(@Body() dto: TriageDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.registerTriage(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Post('emergency/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Avança o estado do episódio de emergência' })
  async triageStatus(@Param('id') id: string, @Body() dto: TriageStatusDto, @CurrentUser() user: JwtPayload) {
    if (dto.status === 'DECEASED') await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user);
    return this.hospital.setTriageStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(user), { risk: dto.risk });
  }

  // ── Exames ─────────────────────────────────────────────────
  @Get('exams')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista exames (pedido→colheita→laboratório→resultado)' })
  async exams(@CurrentUser() user: JwtPayload, @Query('status') status?: string) {
    const rows = (await this.hospital.listExams(this.ctx.requireTenantSchema(), status, workerOf(user).storeId)) as Record<string, unknown>[];
    return (await this.hospital.canSeeClinical(this.ctx.requireTenantSchema(), user)) ? rows : rows.map(({ result_text: _r, ...r }) => r); // resultados: só profissionais e direção
  }

  @Post('exams')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Solicita um exame' })
  requestExam(@Body() dto: ExamDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.requestExam(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Post('exams/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Avança o estado do exame (+ resultado/laudo)' })
  async examStatus(@Param('id') id: string, @Body() dto: UpdateExamDto, @CurrentUser() user: JwtPayload) {
    if (dto.resultText !== undefined) await this.hospital.assertClinical(this.ctx.requireTenantSchema(), user);
    return this.hospital.updateExam(this.ctx.requireTenantSchema(), id, dto, workerOf(user));
  }

  @Post('exams/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura o exame (documento fiscal AGT; aplica coparticipação do convénio)' })
  invoiceExam(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.hospital.invoiceExam(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  // ── Convénios / Seguros ────────────────────────────────────
  @Get('insurers')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista convénios/seguros de saúde' })
  insurers() { return this.hospital.listInsurers(this.ctx.requireTenantSchema()); }

  @Post('insurers')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Regista um convénio (com % de cobertura)' })
  createInsurer(@Body() dto: InsurerDto) { return this.hospital.createInsurer(this.ctx.requireTenantSchema(), dto); }

  @Patch('insurers/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Altera a cobertura, o NIF ou o plano de um convénio, ou retira-o' })
  updateInsurer(@Param('id') id: string, @Body() dto: UpdateInsurerDto) { return this.hospital.updateInsurer(this.ctx.requireTenantSchema(), id, dto); }

  @Post('insurers/:id/invoice')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Fatura ao convénio, a crédito, a parte coberta dos atos por cobrar' })
  invoiceInsurer(@Param('id') id: string, @Body() dto: InsurerInvoiceDto, @CurrentUser() user: JwtPayload) { return this.hospital.invoiceInsurer(this.ctx.requireTenantSchema(), id, workerOf(user), dto); }

  @Get('patients/:id/coverage')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Convénio do paciente e quanto cobre (para mostrar a conta antes de cobrar)' })
  async coverage(@Param('id') id: string) {
    const c = await this.hospital.resolvePatientCoverage(this.ctx.requireTenantSchema(), id);
    return c ? { insurer: c.name, coveragePct: c.coveragePct } : { insurer: null };
  }

  @Post('patients/:id/insurer')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Atribui (ou remove) o convénio do paciente' })
  assignInsurer(@Param('id') id: string, @Body() dto: AssignInsurerDto) {
    return this.hospital.assignPatientInsurer(this.ctx.requireTenantSchema(), id, dto?.insurerId ?? null);
  }

  @Get('claims')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Sinistros de convénio (parte a receber das seguradoras)' })
  claims(@CurrentUser() user: JwtPayload, @Query('status') status?: string) { return this.hospital.listClaims(this.ctx.requireTenantSchema(), status, workerOf(user).storeId); }

  @Post('claims/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Avança o estado do sinistro (submetido/pago/rejeitado)' })
  claimStatus(@Param('id') id: string, @Body() dto: ClaimStatusDto, @CurrentUser() user: JwtPayload) { return this.hospital.setClaimStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(user), dto.method); }

  @Post('claims/:id/invoice-patient')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cobra ao paciente a parte que o convénio recusou' })
  invoiceClaim(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) { return this.hospital.invoiceRejectedClaim(this.ctx.requireTenantSchema(), id, workerOf(user), dto); }
}
