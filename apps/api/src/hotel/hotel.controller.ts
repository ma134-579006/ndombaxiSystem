import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { workerOf } from '../common/vertical-scope';
import { HotelService } from './hotel.service';
import { ChangeRoomDto, CheckOutDto, CreateHousekeepingDto, CreateMaintenanceDto, CreateReservationDto, CreateRoomDto, ExtendStayDto, FolioItemDto, ReservationStatusDto, RoomStatusDto, StatusOnlyDto, UpdateReservationDto, UpdateRoomDto } from './dto/hotel.dto';

/** Hotelaria — quartos, reservas e conta do hóspede (vertical HOSPITALITY). */
@ApiTags('hotel')
@Controller('hotel')
export class HotelController {
  constructor(
    private readonly svc: HotelService,
    private readonly ctx: TenantContext,
  ) {}

  @Get('dashboard')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Centro de comando do hotel (receção, hoje, atrasados, limpeza, vendas)' })
  dashboard(@CurrentUser() u: JwtPayload) { return this.svc.getDashboard(this.ctx.requireTenantSchema(), workerOf(u).storeId); }

  @Get('rooms')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista quartos' })
  rooms(@CurrentUser() u: JwtPayload) { return this.svc.listRooms(this.ctx.requireTenantSchema(), workerOf(u).storeId); }

  @Get('room-map')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Mapa de quartos com a reserva ativa e a próxima chegada' })
  roomMap(@CurrentUser() u: JwtPayload) { return this.svc.roomMap(this.ctx.requireTenantSchema(), workerOf(u).storeId); }

  @Get('available')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Quartos livres entre duas datas' })
  available(@CurrentUser() u: JwtPayload, @Query('checkIn') ci: string, @Query('checkOut') co: string, @Query('except') except?: string) { return this.svc.publicRooms(this.ctx.requireTenantSchema(), ci, co, { storeId: workerOf(u).storeId, except }); }

  @Post('rooms')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cria um quarto' })
  createRoom(@Body() dto: CreateRoomDto, @CurrentUser() u: JwtPayload) { return this.svc.createRoom(this.ctx.requireTenantSchema(), dto, workerOf(u).storeId ?? dto.storeId ?? null); }

  @Patch('rooms/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Altera preço, IVA, nome, lotação ou foto de um quarto' })
  updateRoom(@Param('id') id: string, @Body() dto: UpdateRoomDto, @CurrentUser() u: JwtPayload) { return this.svc.updateRoom(this.ctx.requireTenantSchema(), id, dto, workerOf(u)); }

  @Delete('rooms/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Remove (desativa) um quarto sem reservas ativas' })
  removeRoom(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.removeRoom(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post('rooms/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o estado físico do quarto (livre, limpeza, manutenção, bloqueado)' })
  roomStatus(@Param('id') id: string, @Body() dto: RoomStatusDto, @CurrentUser() u: JwtPayload) { return this.svc.setRoomStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(u)); }

  // ── Housekeeping (limpeza) ─────────────────────────────────
  @Get('housekeeping')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista tarefas de limpeza' })
  housekeeping(@CurrentUser() u: JwtPayload, @Query('status') status?: string) { return this.svc.listHousekeeping(this.ctx.requireTenantSchema(), status, workerOf(u).storeId); }

  @Post('housekeeping')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cria tarefa de limpeza' })
  createHousekeeping(@Body() dto: CreateHousekeepingDto, @CurrentUser() u: JwtPayload) { return this.svc.createHousekeeping(this.ctx.requireTenantSchema(), dto, workerOf(u)); }

  @Post('housekeeping/:id/done')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Conclui a limpeza (liberta o quarto se não restarem tarefas)' })
  doneHousekeeping(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.doneHousekeeping(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  // ── Manutenção ─────────────────────────────────────────────
  @Get('maintenance')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista manutenções' })
  maintenance(@CurrentUser() u: JwtPayload, @Query('status') status?: string) { return this.svc.listMaintenance(this.ctx.requireTenantSchema(), status, workerOf(u).storeId); }

  @Post('maintenance')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Abre uma manutenção (quarto fica em manutenção)' })
  createMaintenance(@Body() dto: CreateMaintenanceDto, @CurrentUser() u: JwtPayload) { return this.svc.createMaintenance(this.ctx.requireTenantSchema(), dto, workerOf(u)); }

  @Post('maintenance/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o estado da manutenção (em reparação/concluída)' })
  maintenanceStatus(@Param('id') id: string, @Body() dto: StatusOnlyDto, @CurrentUser() u: JwtPayload) { return this.svc.setMaintenanceStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(u)); }

  // ── Reservas ───────────────────────────────────────────────
  @Get('reservations')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista reservas' })
  list(@CurrentUser() u: JwtPayload, @Query('status') status?: string) { return this.svc.list(this.ctx.requireTenantSchema(), status, workerOf(u).storeId); }

  @Get('pending-online')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Nº de reservas da loja online por confirmar' })
  async pendingOnline(@CurrentUser() u: JwtPayload) { return { count: await this.svc.pendingOnline(this.ctx.requireTenantSchema(), workerOf(u).storeId) }; }

  @Post('reservations')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cria uma reserva' })
  create(@Body() dto: CreateReservationDto, @CurrentUser() u: JwtPayload) { return this.svc.create(this.ctx.requireTenantSchema(), workerOf(u), dto); }

  @Get('reservations/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Detalhe da reserva (com folio)' })
  get(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.get(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Patch('reservations/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Corrige a reserva: hóspede, contacto, notas e datas' })
  update(@Param('id') id: string, @Body() dto: UpdateReservationDto, @CurrentUser() u: JwtPayload) { return this.svc.update(this.ctx.requireTenantSchema(), id, dto, workerOf(u)); }

  @Post('reservations/:id/confirm')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Confirma uma reserva feita na loja online' })
  confirm(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.confirm(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post('reservations/:id/room')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Muda o hóspede de quarto (a conta segue com ele)' })
  changeRoom(@Param('id') id: string, @Body() dto: ChangeRoomDto, @CurrentUser() u: JwtPayload) { return this.svc.changeRoom(this.ctx.requireTenantSchema(), id, dto.roomId, dto.useRate === true, workerOf(u)); }

  @Post('reservations/:id/folio')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Adiciona consumo/extra à conta do hóspede' })
  addFolio(@Param('id') id: string, @Body() dto: FolioItemDto, @CurrentUser() u: JwtPayload) { return this.svc.addFolio(this.ctx.requireTenantSchema(), id, dto, workerOf(u)); }

  @Delete('folio/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Remove um item do folio (fica na auditoria)' })
  removeFolio(@Param('id') id: string, @CurrentUser() u: JwtPayload) { return this.svc.removeFolio(this.ctx.requireTenantSchema(), id, workerOf(u)); }

  @Post('reservations/:id/status')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Check-in, cancelar, não comparência ou reativar' })
  status(@Param('id') id: string, @Body() dto: ReservationStatusDto, @CurrentUser() u: JwtPayload) { return this.svc.setStatus(this.ctx.requireTenantSchema(), id, dto.status, workerOf(u), dto.reason); }

  @Post('reservations/:id/extend')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Estende a estadia (mais noites): recalcula noites e total' })
  extend(@Param('id') id: string, @Body() dto: ExtendStayDto, @CurrentUser() u: JwtPayload) { return this.svc.extend(this.ctx.requireTenantSchema(), id, dto.checkOut, workerOf(u)); }

  @Post('reservations/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Check-out: fatura a estadia e os consumos com o pagamento indicado' })
  invoice(@Param('id') id: string, @Body() dto: CheckOutDto, @CurrentUser() u: JwtPayload) { return this.svc.invoice(this.ctx.requireTenantSchema(), id, workerOf(u), dto); }
}
