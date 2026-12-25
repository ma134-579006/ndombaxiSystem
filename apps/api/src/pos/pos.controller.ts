import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  Optional,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { DocumentType, findTaxExemption } from '@nexus/agt-xml';
import type { JwtPayload } from '@nexus/types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { effectiveStoreId, storeScopeOf } from '../auth/store-scope';
import { hideCostFor } from './product-visibility';
import { localSeries } from '../common/device-series';
import { TenantContext } from '../tenancy/tenant-context';
import { FiscalEngineService } from '../fiscal-engine/fiscal-engine.service';
import { CreateCustomerDto, UpdateCustomerDto } from './dto/customer.dto';
import { SaveCartDraftDto } from './dto/cart-draft.dto';
import { CancelInvoiceDto, EmitInvoiceDto, ReturnItemsDto } from './dto/emit-invoice.dto';
import { CreateProductDto, DeleteProductsDto, ProductStoresDto, UpdateProductDto } from './dto/product.dto';
import { FiscalSigningService } from './fiscal-signing.service';
import { InvoiceService } from './invoice.service';
import { PosRepository } from './pos.repository';
import { SaftService } from './saft.service';
import { buildInventoryFile } from './inventory-file';
import { luandaDate } from '../common/luanda-date';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { DiscountGuardService } from './discount-guard.service';
import { ApproveDiscountDto } from './dto/emit-invoice.dto';
import { PlanLimitsService } from '../plans/plan-limits.service';
import { DevicesService } from '../devices/devices.service';
import { CashboxService } from '../cashbox/cashbox.service';

/** Gera um código de barras EAN-13 interno (prefixo 200 = uso interno GS1)
 *  com dígito de controlo válido — usado quando o produto é criado sem código. */
function generateEan13(): string {
  const base = `200${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
  return base + String((10 - (sum % 10)) % 10);
}

/**
 * A segunda gravação da MESMA venda bateu no índice único `client_op_id`.
 * Reconhecido pelo código 23505 do Postgres (violação de restrição única) e pelo
 * nome do índice — para não confundir com outra restrição qualquer da tabela.
 */
function isDuplicateOpViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return (msg.includes('23505') || /duplicate key value/i.test(msg))
    // O Postgres pode citar o índice OU só a coluna ("Key (client_op_id)=… already exists").
    && (msg.includes('invoices_client_op_uidx') || msg.includes('(client_op_id)'));
}


/**
 * IVA isento (ISE) exige um código de isenção OFICIAL (M10 bens alimentares, M11
 * medicamentos…): sem ele a Facturação Electrónica rejeita a linha (E18) e o SAF-T
 * fica sem TaxExemptionCode. "Não sujeito" (OUT) sem código → M02. O motivo é sempre
 * o texto oficial do código.
 */
function exemptionFields(ivaCode: string | undefined, code: string | null | undefined): { exemptionCode?: string | null; exemptionReason?: string | null } {
  if (ivaCode === undefined) {
    if (code === undefined || code === null || code === '') return {};
    const ex = findTaxExemption(code);
    if (!ex) throw new BadRequestException(`Código de isenção desconhecido: ${code}.`);
    return { exemptionCode: ex.code, exemptionReason: ex.reason };
  }
  if (ivaCode !== 'ISE' && ivaCode !== 'OUT') return { exemptionCode: null, exemptionReason: null };
  const ex = findTaxExemption(code) ?? (ivaCode === 'OUT' ? findTaxExemption('M02') : undefined);
  if (!ex) {
    throw new BadRequestException('Produto isento de IVA: escolha o código de isenção da AGT (ex.: M10 bens alimentares, M11 medicamentos, M13 livros).');
  }
  return { exemptionCode: ex.code, exemptionReason: ex.reason };
}

@ApiTags('pos')
@Controller('pos')
export class PosController {
  constructor(
    private readonly repo: PosRepository,
    private readonly invoices: InvoiceService,
    private readonly saft: SaftService,
    private readonly signing: FiscalSigningService,
    private readonly ctx: TenantContext,
    private readonly planLimits: PlanLimitsService,
    private readonly devices: DevicesService,
    private readonly discounts: DiscountGuardService,
    private readonly cashbox: CashboxService,
    @Optional() private readonly fiscalEngine?: FiscalEngineService,
    @Optional() private readonly tenantAudit?: TenantAuditService,
  ) {}

  // ── Catálogo de produtos ───────────────────────────────────
  @Get('products')
  @ApiOperation({ summary: 'Lista produtos activos com o stock efectivo da loja do operador' })
  @ApiQuery({ name: 'q', required: false, description: 'Pesquisa: código/barras exatos, nome ou marca' })
  @ApiQuery({ name: 'limit', required: false, description: 'Página (máx. 5000). Sem limit devolve tudo (apps antigas).' })
  @ApiQuery({ name: 'offset', required: false })
  @ApiQuery({ name: 'caixa', required: false, description: '1 = só o que se vende na loja do operador (empresas com várias lojas)' })
  async listProducts(
    @CurrentUser() user: JwtPayload,
    @Query('q') q?: string, @Query('limit') limit?: string, @Query('offset') offset?: string, @Query('caixa') caixa?: string,
  ) {
    // O caixa vê o stock da SUA loja (stock por loja); gestor/admin sem loja vê o global.
    return hideCostFor(user.role, await this.repo.listProducts(this.ctx.requireTenantSchema(), user.storeId ?? null, false,
      caixa === '1' ? { ...pageOpts(q, limit, offset), forSale: true } : pageOpts(q, limit, offset)));
  }

  @Get('products/by-ids')
  @ApiOperation({ summary: 'Produtos por identificador que se vendem na loja do operador (carrinho com artigos fora da grelha)' })
  @ApiQuery({ name: 'ids', description: 'Até 200, separados por vírgula' })
  async productsByIds(@CurrentUser() user: JwtPayload, @Query('ids') ids?: string) {
    const list = [...new Set(String(ids ?? '').split(','))].filter((x) => UUID_RE.test(x)).slice(0, 200);
    if (!list.length) return [];
    return hideCostFor(user.role, await this.repo.listProducts(this.ctx.requireTenantSchema(), user.storeId ?? null, false, { ids: list, forSale: true }));
  }

  @Get('products/changes')
  @ApiOperation({ summary: 'Alterações do catálogo desde um momento (memória interna das apps, aos poucos)' })
  @ApiQuery({ name: 'since', required: false }) @ApiQuery({ name: 'after', required: false }) @ApiQuery({ name: 'limit', required: false })
  async productChanges(
    @CurrentUser() user: JwtPayload,
    @Query('since') since?: string, @Query('after') after?: string, @Query('limit') limit?: string,
  ) {
    const lim = Math.min(Math.max(1, Number(limit) || 2000), 5000);
    const items = hideCostFor(user.role, await this.repo.listProducts(this.ctx.requireTenantSchema(), user.storeId ?? null, true, {
      changesSince: since ?? '', afterId: after || undefined, limit: lim,
    }));
    // Cursor com a precisão TOTAL do Postgres (microssegundos, em texto): em ms,
    // linhas gravadas no mesmo instante faziam o cursor voltar sempre ao início.
    const last = items[items.length - 1] as (typeof items)[number] & { updated_cursor?: string };
    const next = items.length === lim && last ? { since: last.updated_cursor ?? '', after: last.id } : null;
    return { items, next };
  }

  @Get('products/all')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Catálogo completo para o gestor: inclui produtos inativos' })
  @ApiQuery({ name: 'q', required: false }) @ApiQuery({ name: 'limit', required: false }) @ApiQuery({ name: 'offset', required: false })
  @ApiQuery({ name: 'loja', required: false, description: 'Só os produtos escolhidos para esta loja; NONE = ainda sem loja escolhida' })
  listAllProducts(
    @CurrentUser() user: JwtPayload,
    @Query('q') q?: string, @Query('limit') limit?: string, @Query('offset') offset?: string, @Query('loja') loja?: string,
  ) {
    const soldIn = loja === 'NONE' || UUID_RE.test(loja ?? '') ? loja : undefined;
    return this.repo.listProducts(this.ctx.requireTenantSchema(), user.storeId ?? null, true, soldIn ? { ...pageOpts(q, limit, offset), soldIn } : pageOpts(q, limit, offset));
  }

  @Get('products/stats')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Totais do catálogo (produtos, sem stock, online, valor em stock)' })
  productStats(@CurrentUser() user: JwtPayload) {
    return this.repo.productStats(this.ctx.requireTenantSchema(), user.storeId ?? null);
  }

  @Get('products/ingredients')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Lista ingredientes/matéria-prima (para a ficha técnica dos pratos)' })
  listIngredients() {
    return this.repo.listIngredients(this.ctx.requireTenantSchema());
  }

  @Post('products')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Cria um produto (com imagens p/ a loja online)' })
  async createProduct(@Body() dto: CreateProductDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    await this.planLimits.assertCanCreate(schema, 'products'); // limite do plano
    // Código de barras OPCIONAL: vazio → o sistema gera um EAN-13 interno.
    const code = dto.code?.trim() || generateEan13();
    // IVA "Automático" → usa o IVA padrão configurado pelo gestor.
    const ivaCode = dto.ivaCode === 'AUTO' ? await this.repo.defaultIvaCode(schema) : dto.ivaCode;
    // O stock inicial por loja entra na loja de quem cria (se tiver loja atribuída).
    return this.repo.createProduct(schema, {
      ...dto,
      ...exemptionFields(ivaCode, dto.exemptionCode),
      code,
      ivaCode,
      // Gerente de uma loja: o produto novo é da loja dele (o stock partilhado é de todas).
      storeIds: storeScopeOf(user) && !dto.sharedStock ? [storeScopeOf(user) as string] : dto.storeIds,
      initialStoreId: user.storeId ?? null,
      createdBy: user.sub ?? null,
      createdByName: user.name ?? user.email ?? null,
    });
  }

  @Get('products/:id/origin')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'De onde veio o produto: quem o criou, quando e em que loja' })
  productOrigin(@Param('id', ParseUUIDPipe) id: string) {
    return this.repo.productOrigin(this.ctx.requireTenantSchema(), id);
  }

  @Patch('products/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Actualiza um produto (imagens, preço, visibilidade online)' })
  async updateProduct(@Param('id') id: string, @Body() dto: UpdateProductDto, @CurrentUser() user?: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    if (dto.storeIds !== undefined) assertChoosesStores(user);
    const ivaCode = dto.ivaCode === 'AUTO' ? await this.repo.defaultIvaCode(schema) : dto.ivaCode;
    return this.repo.updateProduct(schema, id, { ...dto, ivaCode, ...exemptionFields(ivaCode, dto.exemptionCode) });
  }

  @Post('products/stores')
  @HttpCode(200)
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Escolhe em que lojas se vendem vários produtos (vazio = todas)' })
  setProductStores(@Body() dto: ProductStoresDto, @CurrentUser() user: JwtPayload) {
    assertChoosesStores(user);
    if (!dto.unassigned && !dto.ids?.length) throw new BadRequestException('Escolha os produtos.');
    return this.repo.setProductStores(this.ctx.requireTenantSchema(), dto);
  }

  @Post('products/bulk-delete')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Elimina vários produtos de uma vez (os com vendas são só desativados)' })
  deleteProducts(@Body() dto: DeleteProductsDto) {
    return this.repo.deleteProducts(this.ctx.requireTenantSchema(), dto.ids);
  }

  @Delete('products/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Elimina um produto (se sem vendas; senão desativa)' })
  deleteProduct(@Param('id') id: string) {
    return this.repo.deleteProduct(this.ctx.requireTenantSchema(), id);
  }

  // ── Clientes ───────────────────────────────────────────────
  @Get('customers/changes')
  @ApiOperation({ summary: 'Alterações de clientes desde um momento (memória interna das apps)' })
  async customerChanges(@Query('since') since?: string, @Query('after') after?: string, @Query('limit') limit?: string) {
    const lim = Math.min(Math.max(1, Number(limit) || 2000), 5000);
    const items = await this.repo.listCustomerChanges(this.ctx.requireTenantSchema(), since ?? '', after || undefined, lim);
    const last = items[items.length - 1];
    return { items, next: items.length === lim && last ? { since: last.updated_cursor, after: last.id } : null };
  }

  @Get('customers/stats')
  @ApiOperation({ summary: 'Totais dos clientes (quantos, quantos compraram, faturado, compra média)' })
  customerStats() {
    return this.repo.customerStats(this.ctx.requireTenantSchema());
  }

  @Get('customers')
  @ApiOperation({ summary: 'Lista clientes do tenant' })
  @ApiQuery({ name: 'q', required: false }) @ApiQuery({ name: 'limit', required: false }) @ApiQuery({ name: 'offset', required: false })
  listCustomers(@Query('q') q?: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    return this.repo.listCustomers(this.ctx.requireTenantSchema(), pageOpts(q, limit, offset));
  }

  @Post('customers')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Cria um cliente' })
  createCustomer(@Body() dto: CreateCustomerDto) {
    return this.repo.createCustomer(this.ctx.requireTenantSchema(), dto);
  }

  @Patch('customers/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Actualiza um cliente' })
  updateCustomer(@Param('id') id: string, @Body() dto: UpdateCustomerDto) {
    return this.repo.updateCustomer(this.ctx.requireTenantSchema(), id, dto);
  }

  @Delete('customers/:id')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Elimina (ou desativa, se tiver faturas) um cliente' })
  removeCustomer(@Param('id') id: string) {
    return this.repo.removeCustomer(this.ctx.requireTenantSchema(), id);
  }

  // ── Rascunho do carrinho (cross-device, por operador) ──────
  @Get('cart-draft')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Lê o rascunho do carrinho do operador (segue-o em qualquer dispositivo)' })
  getCartDraft(@CurrentUser() user: JwtPayload) {
    return this.repo.getCartDraft(this.ctx.requireTenantSchema(), user.sub);
  }

  @Post('cart-draft')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Guarda o rascunho do carrinho do operador' })
  saveCartDraft(@Body() dto: SaveCartDraftDto, @CurrentUser() user: JwtPayload) {
    return this.repo.saveCartDraft(this.ctx.requireTenantSchema(), user.sub, dto);
  }

  @Delete('cart-draft')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Limpa o rascunho do carrinho do operador' })
  clearCartDraft(@CurrentUser() user: JwtPayload) {
    return this.repo.clearCartDraft(this.ctx.requireTenantSchema(), user.sub);
  }

  // ── Emissão fiscal ─────────────────────────────────────────
  // PIN de supervisor: sem limite próprio dava para o adivinhar por tentativas.
  @Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN) || 20, ttl: 60_000 } })
  @Post('discount/approve')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Confirma o PIN do supervisor/gerente que aprova um desconto manual' })
  approveDiscount(@Body() dto: ApproveDiscountDto, @CurrentUser() user: JwtPayload) {
    return this.discounts.approve(this.ctx.requireTenantSchema(), user, dto.pin, dto.maxRate);
  }

  @Post('invoices')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Emite um documento fiscal (FT/FS/...) com hash AGT' })
  async emitInvoice(@Body() dto: EmitInvoiceDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    // `offline: true` desliga controlos (turno, stock, aprovação de desconto,
    // série AGT estrita) e vem do cliente. Só a fila offline da Caixa o envia, e
    // sempre com `clientOpId` (idempotência): sem chave, trata-se como venda normal.
    if (dto.offline === true && !dto.clientOpId) dto.offline = false;
    // Série pedida pelo cliente: nunca a de um posto local (L…) nem a da loja
    // online (WEB) — dois escritores na mesma série partem a cadeia de hash.
    if (dto.series && (/^L[A-Z0-9]{3}$/.test(dto.series) || dto.series === 'WEB')) dto.series = undefined;
    // Data da operação: aceitava-se "2099-01-01" ou "1900-01-01". Tem de ser uma data
    // real, não futura e do último ano (uma venda sem rede sincroniza por outro caminho).
    if (dto.operationDate != null) {
      const d = new Date(`${dto.operationDate}T00:00:00Z`);
      const today = Date.now();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.operationDate) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dto.operationDate
        || d.getTime() > today + 86_400_000 || d.getTime() < today - 366 * 86_400_000) {
        throw new BadRequestException('Data da operação inválida: tem de ser uma data do último ano, não futura.');
      }
    }
    // SÉRIE DO POSTO — e não a que o cliente pedir.
    //
    // Cada documento leva o hash do anterior da mesma série: se dois postos
    // emitirem na mesma série sem rede, ficam duas cadeias divergentes com a
    // mesma numeração, e isso não se corrige depois (os documentos já foram
    // entregues a clientes). Por isso a série vem do REGISTO do posto e o
    // pedido não a pode escolher.
    //
    // Posto não registado → 'A', como sempre. É deliberado: as aplicações já
    // instaladas ainda não se registam, e recusar a venda deixaria lojas
    // paradas por causa de uma funcionalidade nova.
    // Desconto acima da promoção = manual: só com supervisor/gerente (ou o PIN dele).
    // Sem rede: a venda fica em nome de quem a fez, mesmo que suba com a sessão de outra pessoa.
    const seller = dto.offline === true ? await this.invoices.offlineSeller(schema, user, dto) : { cashierId: user.sub, cashierName: user.name ?? user.email, storeId: user.storeId ?? null };
    await this.discounts.check(schema, user, dto.lines, { approvalPin: dto.approvalPin, approvalToken: dto.approvalToken, offline: dto.offline === true, clientOpId: dto.clientOpId ?? null, seller: { id: seller.cashierId, name: seller.cashierName } });
    // Venda com rede só com o turno aberto (como no botão "Abrir Caixa" do POS): sem turno o
    // dinheiro não entrava em nenhuma caixa e o fecho não batia. As vendas da fila offline
    // (offline=true) e o servidor local do posto seguem como antes; o reenvio de uma venda
    // já emitida devolve o documento original.
    if (dto.offline !== true && !localSeries() && !(await this.cashbox.currentSession(schema, user.sub))) {
      const existing = dto.clientOpId ? await this.invoices.findByClientOpId(schema, dto.clientOpId) : null;
      if (existing) return existing;
      throw new ConflictException('Caixa fechada: abra o turno antes de vender.');
    }
    const deviceSeries = await this.devices.seriesFor(schema, dto.deviceKey);
    // MOTOR FISCAL da empresa. Suspenso → nenhuma emissão (sem números fictícios nem
    // passagem automática para o motor próprio); o carrinho fica no POS.
    const engine = this.fiscalEngine && !localSeries() ? await this.fiscalEngine.assertCanEmit(schema) : 'LPS';
    const external = engine === 'VENDUS';
    try {
      const emitted = await this.invoices.emit(schema, {
        fiscalEngine: external ? 'VENDUS' : 'LPS',
        // Pelo caixa só se VENDE (FT/FS). Notas de crédito nascem da anulação/devolução;
        // um "NC" pedido aqui baixava stock e contava como venda no turno.
        docType: dto.docType === DocumentType.FS ? DocumentType.FS : DocumentType.FT,
        // Servidor LOCAL de um posto: a série própria do posto (DEVICE_SERIES, `L…`)
        // manda SEMPRE. Antes perdia para a série do registo local (`A1`, `A2`… de
        // um contador LOCAL), que colidia com as séries atribuídas pela nuvem: o
        // número já existia lá, a replicação recusava e a fatura ficava só no posto.
        series: external ? 'VND' : localSeries() ?? deviceSeries ?? dto.series ?? 'A',
        customerId: dto.customerId ?? null,
        ...seller,
        paymentType: dto.paymentType ?? 'CASH',
        tendered: dto.tendered ?? null,
        changeGiven: dto.changeGiven ?? null,
        dueDate: dto.dueDate ?? null,
        operationDate: dto.operationDate ?? null,
        clientOpId: dto.clientOpId ?? null,
        offline: dto.offline === true,
        requireOpenSession: dto.offline !== true && !localSeries(),
        onlyOwnStore: true,
        prescriptionRef: dto.prescriptionRef ?? null,
        payments: dto.payments ?? null,
        // O pedido já foi feito na cozinha: não se recusa agora por falta de ingredientes.
        restaurantOrderId: dto.restaurantOrderId ?? null, delivered: !!dto.restaurantOrderId,
        lines: dto.lines,
      });
      if (!external || !this.fiscalEngine) return emitted;
      // Documento fiscal no Cegid Vendus (fila com tx_id; nunca bloqueia a venda já registada).
      const fiscal = await this.fiscalEngine
        .enqueueSale(schema, emitted.id, { paymentType: dto.paymentType ?? 'CASH', payments: dto.payments?.map((p) => ({ method: p.type, amount: p.amount })) ?? null })
        .catch((err: unknown) => ({ id: null, state: 'ERRO_DE_COMUNICACAO', number: null, pdf: false, error: err instanceof Error ? err.message : String(err) }));
      return { ...emitted, internalNumber: emitted.number, fiscal: { engine: 'VENDUS', ...fiscal } };
    } catch (e) {
      // A venda JÁ tinha sido emitida com esta chave: a resposta anterior
      // perdeu-se no caminho e o posto reenviou. Não é erro — é a idempotência
      // a funcionar. Devolvemos o documento ORIGINAL para o posto ficar com o
      // número fiscal verdadeiro e imprimir o recibo certo, em vez de criar uma
      // segunda fatura (com stock e dinheiro em dobro).
      if (dto.clientOpId && isDuplicateOpViolation(e)) {
        const existing = await this.invoices.findByClientOpId(schema, dto.clientOpId);
        if (existing) return existing;
      }
      throw e;
    }
  }

  @Get('invoices')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Histórico de vendas (FT/FS) com filtro por datas' })
  listSales(@Query('from') from?: string, @Query('to') to?: string, @CurrentUser() user?: JwtPayload) {
    return this.invoices.listSales(this.ctx.requireTenantSchema(), { from, to, storeId: effectiveStoreId(user) });
  }

  @Get('invoices/:id')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Detalhe de um documento para REIMPRESSÃO (2ª via)' })
  getSale(@Param('id') id: string, @CurrentUser() user?: JwtPayload) {
    return this.invoices.getSaleDetail(this.ctx.requireTenantSchema(), id, effectiveStoreId(user));
  }

  @Post('invoices/:id/cancel')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Anula uma venda (só gerente/gestor; NC, devolve stock, audita)' })
  async cancelInvoice(@Param('id') id: string, @Body() dto: CancelInvoiceDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    const external = (await this.invoices.invoiceEngine(schema, id)) === 'VENDUS';
    if (external && this.fiscalEngine) await this.fiscalEngine.assertCanCredit(schema, id);
    const r = await this.invoices.cancelInvoice(schema, id, dto.reason, {
      id: user.sub,
      name: user.name ?? user.email,
      storeId: user.storeId ?? null,
      role: user.role,
    });
    if (!external || !this.fiscalEngine || !r.creditNoteId) return r;
    const fiscal = await this.fiscalEngine.enqueueCreditNote(schema, id, r.creditNoteId, dto.reason, 'ALL')
      .catch((err: unknown) => ({ id: null, state: 'ERRO_DE_COMUNICACAO', number: null, pdf: false, error: err instanceof Error ? err.message : String(err) }));
    return { ...r, fiscal: { engine: 'VENDUS', ...fiscal } };
  }

  @Post('invoices/:id/return')
  @Roles(Role.SHIFT_SUPERVISOR)
  @ApiOperation({ summary: 'Devolução parcial (NC só dos artigos devolvidos, repõe stock)' })
  async returnItems(@Param('id') id: string, @Body() dto: ReturnItemsDto, @CurrentUser() user: JwtPayload) {
    const schema = this.ctx.requireTenantSchema();
    const external = (await this.invoices.invoiceEngine(schema, id)) === 'VENDUS';
    if (external && this.fiscalEngine) await this.fiscalEngine.assertCanCredit(schema, id);
    try {
      const r = await this.invoices.returnItems(
        schema, id, dto.items, dto.reason,
        { id: user.sub, name: user.name ?? user.email, storeId: user.storeId ?? null, role: user.role },
        dto.clientOpId ?? null,
      );
      if (!external || !this.fiscalEngine || !r.creditNoteId) return r;
      const fiscal = await this.fiscalEngine.enqueueCreditNote(schema, id, r.creditNoteId, dto.reason, dto.items.map((i) => ({ productCode: i.productCode, quantity: i.quantity })))
        .catch((err: unknown) => ({ id: null, state: 'ERRO_DE_COMUNICACAO', number: null, pdf: false, error: err instanceof Error ? err.message : String(err) }));
      return { ...r, fiscal: { engine: 'VENDUS', ...fiscal } };
    } catch (e) {
      // Esta devolução JÁ foi feita e só a resposta se perdeu. Devolvemos a nota
      // de crédito ORIGINAL em vez de criar uma segunda (que reporia stock e
      // estornaria dinheiro pela segunda vez).
      if (dto.clientOpId && isDuplicateOpViolation(e)) {
        const nc = await this.invoices.findByClientOpId(schema, dto.clientOpId);
        if (nc) return { creditNoteNumber: nc.number, refundTotal: nc.grossTotal };
      }
      throw e;
    }
  }

  // ── Validação do SAF-T antes da entrega (XSD + conteúdo) ────
  @Get('saft/validate')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Relatório de validação do SAF-T (AO) mensal: XSD oficial, regras de conteúdo e configuração' })
  async saftValidate(@Query('year') year: string, @Query('month') month: string, @CurrentUser() user: JwtPayload) {
    const y = Number(year);
    const m = Number(month);
    if (!Number.isInteger(y) || !Number.isInteger(m)) throw new BadRequestException('year e month são obrigatórios (inteiros)');
    if (!user.tenantId) throw new BadRequestException('Contexto sem tenant');
    return this.saft.validateMonth(user.tenantId, this.ctx.requireTenantSchema(), y, m);
  }

  // ── Exportação SAF-T (AGT) ─────────────────────────────────
  @Get('saft')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Exporta o SAF-T (Angola) mensal em XML (enviado por partes)' })
  @ApiQuery({ name: 'year', example: 2025 })
  @ApiQuery({ name: 'month', example: 1 })
  async saftExport(
    @Query('year') year: string,
    @Query('month') month: string,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    const y = Number(year);
    const m = Number(month);
    if (!Number.isInteger(y) || !Number.isInteger(m)) {
      throw new BadRequestException('year e month são obrigatórios (inteiros)');
    }
    if (!user.tenantId) {
      throw new BadRequestException('Contexto sem tenant');
    }
    // POR PARTES: o ficheiro de um mês grande (milhões de documentos) não cabe numa
    // string em memória. Escreve-se à medida que se lê, esperando que a ligação
    // escoe (backpressure) antes de continuar.
    const schema = this.ctx.requireTenantSchema();
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="SAFT-AO-${y}-${String(m).padStart(2, '0')}.xml"`);
    try {
      await this.saft.writeMonth(user.tenantId, schema, y, m, (chunk) =>
        res.write(chunk) ? undefined : new Promise<void>((resolve) => res.once('drain', () => resolve())));
      res.end();
      // Histórico da página AG Tributária (como o do Vendus): quem exportou e quando.
      void this.tenantAudit?.record(schema, { actorId: user.sub, actorName: user.name ?? user.email ?? null, action: 'SAFT_EXPORT', entity: 'saft', entityId: `${y}-${String(m).padStart(2, '0')}`, details: { year: y, month: m } });
    } catch (e) {
      // Erro antes do 1.º byte: resposta de erro normal. Depois: corta a ligação
      // (um XML truncado nunca pode parecer um ficheiro válido).
      if (!res.headersSent) throw e;
      res.destroy(e instanceof Error ? e : new Error(String(e)));
    }
  }

  // ── Inventário de existências (AG Tributária › Inventário) ─
  @Get('inventory-export')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Exporta o inventário de existências (CSV ou XML) para a administração fiscal' })
  @ApiQuery({ name: 'format', required: false, enum: ['csv', 'xml'] })
  async inventoryExport(@Query('format') format: string | undefined, @CurrentUser() user: JwtPayload, @Res() res: Response) {
    const fmt = format === 'xml' ? 'xml' : 'csv';
    const schema = this.ctx.requireTenantSchema();
    const rows = await this.saft.inventoryRows(schema);
    const day = luandaDate();
    res.setHeader('Content-Type', fmt === 'xml' ? 'application/xml; charset=utf-8' : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Inventario-${day}.${fmt}"`);
    res.send(buildInventoryFile(rows, fmt));
    void this.tenantAudit?.record(schema, { actorId: user.sub, actorName: user.name ?? user.email ?? null, action: 'INVENTORY_EXPORT', entity: 'inventory', entityId: day, details: { format: fmt.toUpperCase(), products: rows.length } });
  }

  // ── Chave de assinatura digital RSA-2048 (AGT) ─────────────
  @Post('fiscal/signing-key')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({
    summary: 'Gera/roda a chave de assinatura digital RSA-2048 da empresa',
  })
  provisionSigningKey() {
    return this.signing.provision(this.ctx.requireTenantSchema());
  }

  @Get('fiscal/signing-key')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Chave pública de assinatura activa (para verificação)' })
  activeSigningKey() {
    return this.signing.getActivePublicKey(this.ctx.requireTenantSchema());
  }

  @Get('fiscal/signing-keys')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Histórico de chaves de assinatura (rotação)' })
  listSigningKeys() {
    return this.signing.list(this.ctx.requireTenantSchema());
  }
}

/** Opções de página/pesquisa do catálogo (só com `limit` — sem ele, lista completa). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quem gere UMA loja não decide o que as outras vendem: isso é da direção. */
function assertChoosesStores(user: JwtPayload | undefined): void {
  if (user && storeScopeOf(user)) throw new ForbiddenException('Só a direção da empresa escolhe em que lojas se vende um produto.');
}

function pageOpts(q?: string, limit?: string, offset?: string) {
  if (limit === undefined && !q) return undefined;
  return { q: q ?? '', limit: Number(limit) || 200, offset: Number(offset) || 0 };
}
