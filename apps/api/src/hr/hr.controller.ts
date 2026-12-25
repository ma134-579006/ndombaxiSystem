import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  NotFoundException,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { StaffService } from '../staff/staff.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { CreateEmployeeDto, UpdateEmployeeDto } from './dto/employee.dto';
import { ProcessPayrollDto } from './dto/payroll.dto';
import { HrRepository } from './hr.repository';
import { PayrollService } from './payroll.service';

@ApiTags('hr')
@Controller('hr')
@Roles(Role.STORE_MANAGER)
export class HrController {
  private readonly log = new Logger(HrController.name);
  constructor(
    private readonly employees: HrRepository,
    private readonly payroll: PayrollService,
    private readonly ctx: TenantContext,
    private readonly staff: StaffService,
  ) {}

  // ── Trabalhadores ──────────────────────────────────────────
  @Get('employees')
  @ApiOperation({ summary: 'Lista trabalhadores' })
  @ApiQuery({ name: 'all', required: false, description: 'Incluir inactivos/cessados' })
  async listEmployees(@Query('all') all?: string) {
    const schema = this.ctx.requireTenantSchema();
    // Contas sem ficha (criadas na Equipa, na Caixa ou no registo) passam a aparecer.
    await this.employees.syncAccounts(schema).catch((e) => this.log.warn(`fichas em falta: ${(e as Error).message}`));
    return this.employees.list(schema, all === 'true');
  }

  @Get('employees/:id')
  @ApiOperation({ summary: 'Detalhe de um trabalhador' })
  getEmployee(@Param('id') id: string) {
    return this.employees.get(this.ctx.requireTenantSchema(), id);
  }

  @Post('employees')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Cria trabalhador' })
  async createEmployee(@Body() dto: CreateEmployeeDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    // Todo o funcionário nasce COM acesso ao sistema (email + senha obrigatórios):
    // primeiro a conta (valida email único, papel e limite do plano), depois a
    // ficha ligada a ela. Se a ficha falhar, a conta acabada de criar é desfeita (e-mail livre).
    const role = dto.role ?? (/caixa|operador/i.test(dto.position ?? '') ? 'CASHIER'
      : /gerente|gestor|manager/i.test(dto.position ?? '') ? 'STORE_MANAGER' : 'ATTENDANT');
    const { user: account } = await this.staff.createStaff(schema, { sub: user.sub, role: user.role }, {
      name: dto.fullName, email: dto.email, role, storeId: dto.storeId, storeIds: dto.storeIds, password: dto.password, pin: dto.pin,
    });
    try {
      const emp = await this.employees.create(schema, { ...dto, userId: account.id });
      return { ...emp, user_email: account.email, user_role: account.role };
    } catch (e) {
      // Desfaz a conta (liberta o e-mail): corrigir o erro e voltar a gravar tem de funcionar.
      await this.staff.discardFailedCreate(schema, { sub: user.sub, role: user.role }, account.id).catch(() => undefined);
      throw e;
    }
  }

  @Patch('employees/:id')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Actualiza trabalhador' })
  updateEmployee(@Param('id') id: string, @Body() dto: UpdateEmployeeDto) {
    return this.employees.update(this.ctx.requireTenantSchema(), id, dto);
  }

  @Post('employees/:id/terminate')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Cessa o contrato de um trabalhador' })
  async terminateEmployee(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body('date') date?: string) {
    const schema = this.ctx.requireTenantSchema();
    await this.guardOwnAccess(schema, id, user, 'cessar');
    return this.employees.terminate(schema, id, date);
  }

  @Post('employees/:id/reactivate')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Reativa um trabalhador cessado/suspenso (repõe acesso)' })
  reactivateEmployee(@Param('id') id: string) {
    return this.employees.reactivate(this.ctx.requireTenantSchema(), id);
  }

  @Delete('employees/:id')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Elimina um trabalhador (cessa se tiver histórico de folha)' })
  async removeEmployee(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    await this.guardOwnAccess(schema, id, user, 'eliminar');
    return this.employees.remove(schema, id);
  }

  /** Ninguém se cessa/elimina a si próprio, nem fica a empresa sem administrador ativo. */
  private async guardOwnAccess(schema: string, id: string, user: JwtPayload, what: string): Promise<void> {
    const l = await this.employees.linkedUser(schema, id);
    if (!l) throw new NotFoundException('Funcionário não encontrado.');
    if (l.user_id && l.user_id === user.sub) throw new BadRequestException(`Não pode ${what} a sua própria ficha.`);
    if (l.role === 'COMPANY_ADMIN' && l.admins <= 1) throw new BadRequestException(`Não pode ${what} o único administrador da empresa.`);
  }

  // ── Processamento salarial ─────────────────────────────────
  @Get('payroll/runs')
  @ApiOperation({ summary: 'Lista folhas salariais processadas' })
  listRuns() {
    return this.payroll.listRuns(this.ctx.requireTenantSchema());
  }

  @Get('payroll/runs/:id')
  @ApiOperation({ summary: 'Detalhe de uma folha salarial (com linhas)' })
  getRun(@Param('id') id: string) {
    return this.payroll.getRun(this.ctx.requireTenantSchema(), id);
  }

  @Post('payroll/runs')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Processa a folha salarial de um período (INSS + IRT)' })
  processRun(@Body() dto: ProcessPayrollDto) {
    return this.payroll.process(this.ctx.requireTenantSchema(), dto.year, dto.month, dto.adjustments ?? []);
  }

  @Post('payroll/runs/:id/pay')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Marca a folha salarial como paga' })
  payRun(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.payroll.markPaid(this.ctx.requireTenantSchema(), id, {
      id: user.sub, name: user.name ?? user.email ?? null,
    });
  }
}
