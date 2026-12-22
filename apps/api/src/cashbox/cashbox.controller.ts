import { ArrayMaxSize, IsArray, IsString } from 'class-validator';
import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { assertOwnStore, effectiveStoreId, storeScopeOf } from '../auth/store-scope';
import { CashboxService } from './cashbox.service';
import { InventoryService } from './inventory.service';
import { TenantAuditService } from './tenant-audit.service';
import { AlertsService } from './alerts.service';
import {
  CashMovementDto, CloseSessionDto, CountItemDto, CreateCountDto, OpenSessionDto, StockWriteOffDto,
} from './dto/cashbox.dto';

function actor(u: JwtPayload) {
  return { id: u?.sub ?? null, name: u?.name || u?.email || null };
}

/** Caixa / turnos — operador de caixa (CASHIER) e acima. */
@ApiTags('cashbox')
@Controller('cashbox')
@Roles(Role.CASHIER)
export class CashboxController {
  constructor(
    private readonly cash: CashboxService,
    private readonly ctx: TenantContext,
  ) {}

  @Get('session/current')
  @ApiOperation({ summary: 'Turno aberto do funcionário (ou null)' })
  current(@CurrentUser() u: JwtPayload) {
    return this.cash.currentSession(this.ctx.requireTenantSchema(), u.sub);
  }

  @Post('session/open')
  @ApiOperation({ summary: 'Abrir turno de caixa (fundo de troco)' })
  open(@Body() dto: OpenSessionDto, @CurrentUser() u: JwtPayload) {
    // MULTI-LOJA: o turno é SEMPRE da loja do funcionário (o pedido não escolhe);
    // só a direção (sem loja própria) pode indicar a loja.
    // Administrador: a loja pedida ou, sem pedido, a loja onde está (depois de
    // «Trocar de loja»); sem nenhuma, o turno conta como da loja principal.
    const storeId = effectiveStoreId(u) ?? (u.role === Role.COMPANY_ADMIN ? dto.storeId ?? u.storeId : undefined);
    return this.cash.open(this.ctx.requireTenantSchema(), { ...dto, storeId }, actor(u));
  }

  @Post('session/movement')
  @ApiOperation({ summary: 'Reforço (CASH_IN) ou sangria (CASH_OUT)' })
  movement(@Body() dto: CashMovementDto, @CurrentUser() u: JwtPayload) {
    return this.cash.addMovement(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Post('session/close')
  @ApiOperation({ summary: 'Fechar turno: conta o dinheiro físico → OK/quebra/sobra + recibo' })
  close(@Body() dto: CloseSessionDto, @CurrentUser() u: JwtPayload) {
    return this.cash.close(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Get('report/x')
  @ApiOperation({ summary: 'Relatório X — leitura do turno aberto (sem fechar)' })
  reportX(@CurrentUser() u: JwtPayload) {
    return this.cash.reportX(this.ctx.requireTenantSchema(), u.sub);
  }

  @Get('sessions')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Histórico de turnos (gestor)' })
  sessions(@CurrentUser() u: JwtPayload) {
    return this.cash.listSessions(this.ctx.requireTenantSchema(), 50, effectiveStoreId(u));
  }
}

class DismissAlertsDto { @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) keys!: string[]; }

/** Centro de alertas do gestor (stock baixo, quebras, turnos por fechar). */
@ApiTags('alerts')
@Controller('alerts')
@Roles(Role.STORE_MANAGER)
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly ctx: TenantContext,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Alertas operacionais (stock/caixa)' })
  list() {
    return this.alerts.list(this.ctx.requireTenantSchema());
  }

  @Post('dismiss')
  @ApiOperation({ summary: 'Elimina alertas da lista (pelas chaves)' })
  dismiss(@Body() dto: DismissAlertsDto) {
    return this.alerts.dismiss(this.ctx.requireTenantSchema(), dto.keys);
  }

  @Post('dismiss-all')
  @ApiOperation({ summary: 'Elimina todos os alertas atuais' })
  dismissAll() {
    return this.alerts.dismiss(this.ctx.requireTenantSchema(), 'all');
  }

  @Post('restore')
  @ApiOperation({ summary: 'Volta a mostrar os alertas eliminados' })
  restore() {
    return this.alerts.restoreAll(this.ctx.requireTenantSchema());
  }
}

/** Inventário — gestor da loja (STORE_MANAGER+). */
@ApiTags('inventory')
@Controller('inventory')
@Roles(Role.STORE_MANAGER)
export class InventoryController {
  constructor(
    private readonly inv: InventoryService,
    private readonly ctx: TenantContext,
  ) {}

  /** A contagem pertence à loja do utilizador (gerente de loja)? */
  private async assertCountStore(id: string, u: JwtPayload): Promise<void> {
    const c = (await this.inv.getCount(this.ctx.requireTenantSchema(), id)) as { warehouse_id?: string; warehouseId?: string } | null;
    assertOwnStore(u, c?.warehouse_id ?? c?.warehouseId);
  }

  @Post('write-off')
  @ApiOperation({ summary: 'Baixa de stock (quebra/perda) com motivo — auditada' })
  writeOff(@Body() dto: StockWriteOffDto, @CurrentUser() u: JwtPayload) {
    assertOwnStore(u, dto.warehouseId); // AUD-003: antes abatia stock de outras lojas
    return this.inv.writeOff(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Get('stock-check')
  @ApiOperation({ summary: 'Verifica se o stock mostrado bate com os saldos por loja (só relata)' })
  stockCheck() {
    return this.inv.stockCheck(this.ctx.requireTenantSchema());
  }

  @Post('stock-check/repair')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Cria o saldo por loja dos produtos com stock mas sem saldo (auditado)' })
  stockRepair(@CurrentUser() u: JwtPayload) {
    return this.inv.stockRepair(this.ctx.requireTenantSchema(), actor(u));
  }

  @Get('counts')
  @ApiOperation({ summary: 'Lista folhas de contagem de inventário' })
  listCounts(@CurrentUser() u: JwtPayload) {
    // Gerente de loja: só as contagens da sua loja (revisão #363).
    return this.inv.listCounts(this.ctx.requireTenantSchema(), storeScopeOf(u));
  }

  @Post('counts')
  @ApiOperation({ summary: 'Inicia uma contagem (snapshot do stock do armazém)' })
  createCount(@Body() dto: CreateCountDto, @CurrentUser() u: JwtPayload) {
    assertOwnStore(u, dto.warehouseId);
    return this.inv.createCount(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Get('counts/:id')
  @ApiOperation({ summary: 'Detalhe de uma contagem (itens + diferenças)' })
  async getCount(@Param('id') id: string, @CurrentUser() u: JwtPayload) {
    await this.assertCountStore(id, u);
    return this.inv.getCount(this.ctx.requireTenantSchema(), id);
  }

  @Post('counts/:id/item')
  @ApiOperation({ summary: 'Regista a contagem física de um item' })
  async countItem(@Param('id') id: string, @Body() dto: CountItemDto, @CurrentUser() u: JwtPayload) {
    await this.assertCountStore(id, u);
    return this.inv.countItem(this.ctx.requireTenantSchema(), id, dto);
  }

  @Post('counts/:id/close')
  @ApiOperation({ summary: 'Fecha a contagem e aplica os ajustes ao stock (auditado)' })
  async closeCount(@Param('id') id: string, @CurrentUser() u: JwtPayload) {
    await this.assertCountStore(id, u); // fechar aplica os acertos ao stock da loja da contagem
    return this.inv.closeCount(this.ctx.requireTenantSchema(), id, actor(u));
  }

  // ── Lotes & validade (FEFO) ────────────────────────────────
  @Post('batches')
  @ApiOperation({ summary: 'Regista um lote com validade (dá entrada de stock)' })
  addBatch(
    @Body() dto: { productId: string; warehouseId: string; batchCode?: string; quantity: number; expiryDate?: string },
    @CurrentUser() u: JwtPayload,
  ) {
    assertOwnStore(u, dto.warehouseId);
    return this.inv.addBatch(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Get('batches/expiring')
  @ApiOperation({ summary: 'Lotes a expirar (validade próxima)' })
  expiring(@Query('days') days?: string, @CurrentUser() u?: JwtPayload) {
    return this.inv.expiring(this.ctx.requireTenantSchema(), days ? Number(days) : 30, u ? storeScopeOf(u) : undefined);
  }

  @Post('transfer')
  @ApiOperation({ summary: 'Transferência de stock entre armazéns (guia, auditada)' })
  transfer(
    @Body() dto: { productId: string; fromWarehouseId: string; toWarehouseId: string; quantity: number },
    @CurrentUser() u: JwtPayload,
  ) {
    // AUD-003: o gerente de uma loja indicava OUTRA loja como origem e retirava-lhe stock.
    assertOwnStore(u, dto.fromWarehouseId); // envia-se stock da PRÓPRIA loja
    return this.inv.transfer(this.ctx.requireTenantSchema(), dto, actor(u));
  }

  @Get('forecast')
  @ApiOperation({ summary: 'Previsão de reposição (produtos a esgotar pela velocidade de venda)' })
  forecast(@Query('days') days?: string, @Query('leadDays') leadDays?: string) {
    return this.inv.forecast(this.ctx.requireTenantSchema(), days ? Number(days) : 30, leadDays ? Number(leadDays) : 7);
  }
}

/** Auditoria do tenant — só o gestor da empresa. */
@ApiTags('audit')
@Controller('audit')
@Roles(Role.STORE_MANAGER)
export class TenantAuditController {
  constructor(
    private readonly audit: TenantAuditService,
    private readonly ctx: TenantContext,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Registo de auditoria da empresa (vendas, stock, turnos…)' })
  list(@Query('action') action?: string, @Query('limit') limit?: string) {
    return this.audit.list(this.ctx.requireTenantSchema(), {
      action: action || undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('verify')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Verifica a integridade da cadeia de auditoria' })
  verify() {
    return this.audit.verify(this.ctx.requireTenantSchema());
  }

  @Post('verify/reseal')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Re-sela a cadeia de auditoria (corrige cadeias antigas)' })
  reseal() {
    return this.audit.reseal(this.ctx.requireTenantSchema());
  }
}
