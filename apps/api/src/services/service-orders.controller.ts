import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { workerOf } from '../common/vertical-scope';
import { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { ServiceOrdersService } from './service-orders.service';
import { AddServiceItemDto, ApproveQuoteDto, CreateEquipmentDto, CreateServiceOrderDto, ReceiveVehicleDto, ScheduleDto, ServiceStatusDto, UpdateEquipmentDto, UpdateServiceItemDto, UpdateServiceOrderDto } from './dto/service-order.dto';

/** Serviços — Ordens de Serviço (vertical SERVICES). */
@ApiTags('service-orders')
@Controller('service-orders')
export class ServiceOrdersController {
  constructor(
    private readonly svc: ServiceOrdersService,
    private readonly ctx: TenantContext,
  ) {}

  @Get()
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista ordens de serviço (estado, por cobrar, pesquisa)' })
  list(@CurrentUser() u: JwtPayload, @Query('status') status?: string, @Query('q') q?: string) { return this.svc.list(this.ctx.requireTenantSchema(), status, workerOf(u).storeId, q); }

  @Get('pending-online')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Nº de pedidos de serviço da loja online por tratar' })
  async pendingOnline(@CurrentUser() u: JwtPayload) { return { count: await this.svc.pendingOnline(this.ctx.requireTenantSchema(), workerOf(u).storeId) }; }

  @Get('dashboard')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Centro de comando dos Serviços (pipeline, prontas, online, vendas de hoje)' })
  dashboard(@CurrentUser() u: JwtPayload) { return this.svc.dashboard(this.ctx.requireTenantSchema(), workerOf(u).storeId); }

  // ── Equipamentos / viaturas ────────────────────────────────
  @Get('equipments')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista equipamentos/viaturas (opcional: por cliente)' })
  equipments(@Query('customerId') customerId?: string) { return this.svc.listEquipments(this.ctx.requireTenantSchema(), customerId); }

  @Post('equipments')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Regista um equipamento/viatura' })
  createEquipment(@Body() dto: CreateEquipmentDto) { return this.svc.createEquipment(this.ctx.requireTenantSchema(), dto); }

  @Patch('equipments/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Corrige os dados de um equipamento/viatura (ou retira-o da lista)' })
  updateEquipment(@Param('id') id: string, @Body() dto: UpdateEquipmentDto) { return this.svc.updateEquipment(this.ctx.requireTenantSchema(), id, dto); }

  @Post()
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Abre uma ordem de serviço' })
  create(@Body() dto: CreateServiceOrderDto, @CurrentUser() user: JwtPayload) {
    return this.svc.create(this.ctx.requireTenantSchema(), workerOf(user), dto);
  }

  @Get('agenda')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Agenda da oficina (OS com marcação, por tratar)' })
  agenda(@CurrentUser() u: JwtPayload) { return this.svc.agenda(this.ctx.requireTenantSchema(), workerOf(u).storeId); }

  @Get(':id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Detalhe de uma OS (com itens)' })
  get(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.get(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Patch(':id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Atualiza diagnóstico/técnico/notas da OS' })
  update(@Param('id') id: string, @Body() dto: UpdateServiceOrderDto, @CurrentUser() u: JwtPayload) {
    return this.svc.update(this.ctx.requireTenantSchema(), id, dto, workerOf(u));
  }

  @Post(':id/items')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Adiciona peça/mão-de-obra à OS' })
  addItem(@Param('id') id: string, @Body() dto: AddServiceItemDto, @CurrentUser() u: JwtPayload) {
    return this.svc.addItem(this.ctx.requireTenantSchema(), id, dto, workerOf(u));
  }

  @Patch('items/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Corrige a quantidade (ou o preço da mão-de-obra) de um item' })
  updateItem(@Param('id') id: string, @Body() dto: UpdateServiceItemDto, @CurrentUser() u: JwtPayload) { return this.svc.updateItem(this.ctx.requireTenantSchema(), id, dto, workerOf(u)); }

  @Delete('items/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Remove um item da OS' })
  removeItem(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.removeItem(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post(':id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o estado da OS (orçamento, aprovado, em curso, pronto, entregue)' })
  status(@Param('id') id: string, @Body() dto: ServiceStatusDto, @CurrentUser() u: JwtPayload) {
    return this.svc.setStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(u), { reason: dto.reason, unpaid: dto.unpaid });
  }

  @Post(':id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura a OS (documento fiscal AGT) com o pagamento indicado e marca entregue' })
  invoice(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.svc.invoice(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  // ── MECÂNICA (oficina auto) ────────────────────────────────
  @Post(':id/receive')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Receção do veículo (KM, combustível, estado, checklist, fotos, assinatura, tempo, agenda)' })
  receive(@Param('id') id: string, @Body() dto: ReceiveVehicleDto, @CurrentUser() u: JwtPayload) {
    return this.svc.receiveVehicle(this.ctx.requireTenantSchema(), id, dto, workerOf(u));
  }

  @Post(':id/approve-quote')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Aprova o orçamento da OS (estado APPROVED)' })
  approveQuote(@Param('id') id: string, @Body() dto: ApproveQuoteDto, @CurrentUser() user: JwtPayload) {
    return this.svc.approveQuote(this.ctx.requireTenantSchema(), id, workerOf(user), dto.approvedBy);
  }

  @Post(':id/start-work')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Inicia o trabalho (cronómetro) → EM CURSO' })
  startWork(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.startWork(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post(':id/finish-work')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Conclui o trabalho (calcula tempo real) → PRONTA' })
  finishWork(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.finishWork(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post(':id/schedule')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Marca/agenda a OS (data-hora)' })
  schedule(@Param('id') id: string, @Body() dto: ScheduleDto, @CurrentUser() u: JwtPayload) {
    return this.svc.setSchedule(this.ctx.requireTenantSchema(), id, dto.scheduledAt, workerOf(u));
  }
}
