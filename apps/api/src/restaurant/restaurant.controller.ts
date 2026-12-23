import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { workerOf } from '../common/vertical-scope';
import { VerticalPayDto } from '../pos/dto/vertical-pay.dto';
import { RestaurantService } from './restaurant.service';
import { AddItemDto, CloseOrderDto, CounterOrderDto, CreateTableDto, KitchenStatusDto, MinutesDto, OpenOrderDto, PriorityDto, ProductionDto, ReasonDto, SetRecipeDto, SetZoneDto, SplitInvoiceDto, TransferOrderDto } from './dto/restaurant.dto';

/** Restauração — mesas, comandas e cozinha (vertical RESTAURANT). */
@ApiTags('restaurant')
@Controller('restaurant')
export class RestaurantController {
  constructor(
    private readonly svc: RestaurantService,
    private readonly ctx: TenantContext,
  ) {}

  @Get('tables')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lista mesas ativas' })
  tables(@CurrentUser() user: JwtPayload) { return this.svc.listTables(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Get('table-map')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Mapa de mesas com a comanda aberta de cada uma' })
  tableMap(@CurrentUser() user: JwtPayload) { return this.svc.tableMap(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Post('tables')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cria uma mesa' })
  createTable(@Body() dto: CreateTableDto, @CurrentUser() user: JwtPayload) { return this.svc.createTable(this.ctx.requireTenantSchema(), dto, workerOf(user).storeId ?? dto.storeId ?? null); }

  @Delete('tables/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Remove (desativa) uma mesa' })
  removeTable(@Param('id') id: string, @CurrentUser() user: JwtPayload) { return this.svc.removeTable(this.ctx.requireTenantSchema(), id, workerOf(user)); }

  @Post('orders')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Abre (ou devolve) a comanda de uma mesa' })
  openOrder(@Body() dto: OpenOrderDto, @CurrentUser() user: JwtPayload) {
    return this.svc.openOrder(this.ctx.requireTenantSchema(), dto.tableId, workerOf(user), dto.guests, dto.customerName);
  }

  @Get('orders/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Detalhe de uma comanda (com itens)' })
  getOrder(@Param('id') id: string, @CurrentUser() user: JwtPayload) { return this.svc.getOrder(this.ctx.requireTenantSchema(), id, workerOf(user)); }

  @Post('orders/:id/items')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lança um item na comanda' })
  addItem(@Param('id') id: string, @Body() dto: AddItemDto, @CurrentUser() user: JwtPayload) {
    return this.svc.addItem(this.ctx.requireTenantSchema(), id, dto.productCode, dto.quantity, workerOf(user), dto.notes);
  }

  @Delete('items/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Remove um item da comanda' })
  removeItem(@Param('id') id: string, @CurrentUser() user: JwtPayload) { return this.svc.removeItem(this.ctx.requireTenantSchema(), id, workerOf(user)); }

  @Post('items/:id/kitchen')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Atualiza o estado de cozinha de um item' })
  kitchenStatus(@Param('id') id: string, @Body() dto: KitchenStatusDto, @CurrentUser() user: JwtPayload) {
    return this.svc.setItemKitchen(this.ctx.requireTenantSchema(), id, dto.status, workerOf(user));
  }

  @Post('orders/:id/invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fatura a comanda (FT ligada à comanda), fecha-a e baixa ingredientes' })
  invoiceOrder(@Param('id') id: string, @Body() dto: VerticalPayDto, @CurrentUser() user: JwtPayload) {
    return this.svc.invoiceOrder(this.ctx.requireTenantSchema(), id, workerOf(user), dto);
  }

  @Get('zones')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Zonas de preparação por categoria (cozinha ou bar)' })
  zones() { return this.svc.listZones(this.ctx.requireTenantSchema()); }

  @Post('zones/:categoryId')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Define a zona de uma categoria: KITCHEN, BAR ou automático (null)' })
  setZone(@Param('categoryId') categoryId: string, @Body() dto: SetZoneDto) {
    return this.svc.setZone(this.ctx.requireTenantSchema(), categoryId, dto.zone ?? null);
  }

  @Post('orders/:id/transfer')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Transfere a comanda para outra mesa livre' })
  transferOrder(@Param('id') id: string, @Body() dto: TransferOrderDto, @CurrentUser() user: JwtPayload) {
    return this.svc.transferOrder(this.ctx.requireTenantSchema(), id, dto.tableId, workerOf(user));
  }

  @Post('orders/:id/split-invoice')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Divide a conta: fatura só os artigos escolhidos; o resto fica na mesa' })
  splitInvoice(@Param('id') id: string, @Body() dto: SplitInvoiceDto, @CurrentUser() user: JwtPayload) {
    const { items, ...pay } = dto;
    return this.svc.splitInvoice(this.ctx.requireTenantSchema(), id, items, workerOf(user), pay);
  }

  @Post('orders/:id/close')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Manda a conta para a caixa ou, com chargeToReservationId, para a conta do quarto' })
  closeOrder(@Param('id') id: string, @Body() dto: CloseOrderDto, @CurrentUser() user: JwtPayload) {
    return this.svc.closeOrder(this.ctx.requireTenantSchema(), id, workerOf(user), dto?.chargeToReservationId);
  }

  // ── Receitas / fichas técnicas ─────────────────────────────
  @Get('recipe/:productId')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Receita (ingredientes) de um prato' })
  getRecipe(@Param('productId') productId: string) { return this.svc.getRecipe(this.ctx.requireTenantSchema(), productId); }

  @Post('recipe/:productId')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Define a receita de um prato (ingredientes + quantidades)' })
  setRecipe(@Param('productId') productId: string, @Body() dto: SetRecipeDto) {
    return this.svc.setRecipe(this.ctx.requireTenantSchema(), productId, dto.items ?? []);
  }

  @Post('recipes/recompute-costs')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Recalcula o custo (ficha técnica) de todos os pratos com receita' })
  recomputeCosts() { return this.svc.recomputeAllRecipeCosts(this.ctx.requireTenantSchema()); }

  @Post('production')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Ordem de produção (fornada): consome os ingredientes e dá entrada do produto acabado' })
  produce(@Body() dto: ProductionDto, @CurrentUser() user: JwtPayload) {
    return this.svc.produce(this.ctx.requireTenantSchema(), dto, workerOf(user));
  }

  @Post('orders/:id/cancel')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cancela a comanda (motivo obrigatório; fica em auditoria quem/porquê)' })
  cancelOrder(
    @Param('id') id: string,
    @Body() dto: ReasonDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.svc.cancelOrder(this.ctx.requireTenantSchema(), id, dto.reason, workerOf(user));
  }

  @Get('kitchen')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Ecrã de cozinha (itens por preparar)' })
  kitchen(@CurrentUser() user: JwtPayload) { return this.svc.kitchen(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Get('dashboard')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Centro de comando do restaurante (serviço, cozinha, cardápio, hoje)' })
  dashboard(@CurrentUser() user: JwtPayload) { return this.svc.getDashboard(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Get('availability')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Disponibilidade dos produtos de produção (🟢 Livre / 🟡 Ocupado / 🔴 Esgotado)' })
  availability() { return this.svc.productionAvailability(this.ctx.requireTenantSchema()); }

  @Get('reports')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Relatório de vendas: comercial vs produção (receita, itens, margem, top produtos)' })
  reports(@CurrentUser() user: JwtPayload, @Query('days') days?: string) {
    return this.svc.salesReport(this.ctx.requireTenantSchema(), Number(days) || 7, workerOf(user).storeId);
  }

  @Post('orders/:id/priority')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Central de Produção: define a prioridade do pedido (0=normal, 1=urgente)' })
  setPriority(@Param('id') id: string, @Body() dto: PriorityDto, @CurrentUser() user: JwtPayload) {
    return this.svc.setOrderPriority(this.ctx.requireTenantSchema(), id, dto.priority, workerOf(user));
  }

  @Get('online-queue')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Encomendas online na cozinha (com tempo estimado e estado de produção)' })
  onlineQueue() { return this.svc.onlineQueue(this.ctx.requireTenantSchema()); }

  @Post('online/:orderId/eta')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cozinha aceita a encomenda online e define o tempo estimado (min)' })
  onlineEta(@Param('orderId') orderId: string, @Body() dto: MinutesDto) {
    return this.svc.setOnlineEta(this.ctx.requireTenantSchema(), orderId, dto.minutes);
  }

  @Post('online/:orderId/kitchen')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Avança o estado de produção da encomenda online (PREPARING/READY)' })
  onlineKitchen(@Param('orderId') orderId: string, @Body() dto: KitchenStatusDto) {
    return this.svc.setOnlineKitchen(this.ctx.requireTenantSchema(), orderId, dto.status);
  }

  // ── Balcão / takeaway ──────────────────────────────────────
  @Post('counter-orders')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Caixa envia um pedido de balcão para a cozinha (sem vender ainda)' })
  createCounterOrder(@Body() dto: CounterOrderDto, @CurrentUser() user: JwtPayload) {
    return this.svc.createCounterOrder(this.ctx.requireTenantSchema(), dto, workerOf(user));
  }

  @Get('counter-orders/ready')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Pedidos de balcão prontos para o caixa chamar e vender' })
  readyCounterOrders(@CurrentUser() user: JwtPayload) { return this.svc.readyCounterOrders(this.ctx.requireTenantSchema(), workerOf(user).storeId); }

  @Post('orders/:id/eta')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cozinha dá o tempo estimado de uma comanda (mesa/balcão)' })
  orderEta(@Param('id') id: string, @Body() dto: MinutesDto, @CurrentUser() user: JwtPayload) {
    return this.svc.setOrderEta(this.ctx.requireTenantSchema(), id, dto.minutes, workerOf(user));
  }

  @Post('orders/:id/served')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Fecha a comanda de balcão depois de vendida no caixa' })
  markServed(@Param('id') id: string, @CurrentUser() user: JwtPayload) { return this.svc.markCounterServed(this.ctx.requireTenantSchema(), id, workerOf(user)); }
}
