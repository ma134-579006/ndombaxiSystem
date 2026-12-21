import { keepNewFix, MANUAL_ACCURACY } from './geo-fix';
import { ensureGeoSource } from './geo-source';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DocumentType } from '@nexus/agt-xml';
import { PaymentGatewayService } from '../payments/payment-gateway.service';
import { PaymentsService } from '../payments/payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { InvoiceService } from '../pos/invoice.service';
import { CompanyIdentityService } from '../fiscal/company-identity.service';
import { FiscalEngineService } from '../fiscal-engine/fiscal-engine.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';

interface OrderRow {
  id: string;
  order_number: string;
  status: string;
  customer_tax_id: string | null;
  invoice_id: string | null;
  payment_method?: string | null;
}

/**
 * Meio de pagamento da encomenda online → chave do mapa de pagamentos do motor
 * Vendus (CASH/CARD/TRANSFER/REFERENCE/EXPRESS, configurado no Super Admin).
 * Sem meio conhecido → transferência (pagamento à loja, confirmado pelo gestor).
 */
export function webPaymentType(method: string | null | undefined): string {
  switch (String(method ?? '').toUpperCase()) {
    case 'CASH': return 'CASH';
    case 'MULTICAIXA_EXPRESS':
    case 'EXPRESS': return 'EXPRESS';
    case 'REFERENCE': return 'REFERENCE';
    case 'CARD':
    case 'TPA': return 'CARD';
    default: return 'TRANSFER';
  }
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoiceService,
    private readonly payments: PaymentsService,
    private readonly gateways: PaymentGatewayService,
    private readonly identity: CompanyIdentityService,
    @Optional() private readonly fiscalEngine?: FiscalEngineService,
    @Optional() private readonly fanout?: NotifyFanoutService,
  ) {}

  /** SMS ao cliente quando a encomenda avança (melhor esforço: nunca atrasa nem desfaz a operação). */
  async smsBuyer(schema: string, orderId: string, next: 'NEW' | 'PAID' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED'): Promise<void> {
    if (!(await this.fanout?.smsReady())) return;
    const o = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ n: string; phone: string | null; pickup: boolean }[]>(Prisma.sql`
      SELECT order_number AS n, customer_phone AS phone, delivery_method = 'PICKUP' AS pickup FROM web_orders WHERE id = ${orderId}::uuid`)))[0];
    if (!o?.phone) return;
    const shop = (await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } }))?.name ?? 'Loja';
    const what = { NEW: 'foi recebida. Avisamos por SMS quando avançar', PAID: 'está paga e confirmada', SHIPPED: o.pickup ? 'está pronta para levantar' : 'já vai a caminho', DELIVERED: 'foi entregue. Obrigado pela compra', CANCELLED: 'foi cancelada' }[next];
    await this.fanout?.smsTo(o.phone, `${shop}: a sua encomenda ${o.n} ${what}.`, 'order');
  }

  /**
   * FATURA do cliente (loja online): dados fiscais do documento já emitido,
   * para o cliente descarregar/imprimir em A4. Só depois de o gestor confirmar
   * a encomenda (status PAID + invoice_id ligado). Público — não expõe nada
   * além do que consta na fatura do próprio pedido.
   */
  async invoiceForCustomer(schema: string, companyId: string, orderId: string) {
    const orders = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{
        order_number: string; status: string; invoice_id: string | null;
        customer_name: string | null; customer_tax_id: string | null;
      }[]>(
        Prisma.sql`SELECT order_number, status, invoice_id, customer_name, customer_tax_id
                   FROM web_orders WHERE id = ${orderId}::uuid LIMIT 1`,
      ),
    );
    const order = orders[0];
    if (!order) throw new NotFoundException('Encomenda não encontrada');
    if (!order.invoice_id) {
      throw new BadRequestException('A fatura ainda não está disponível. A loja precisa de confirmar a encomenda.');
    }

    const invId = order.invoice_id;
    const [inv, items, company] = await Promise.all([
      this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<{
          number: string; doc_type: string; invoice_date: Date; system_entry_date: Date;
          net_total: string; iva_total: string; gross_total: string; hash: string;
          status: string; credit_notes: string | null;
        }[]>(
          Prisma.sql`SELECT number, doc_type, invoice_date, system_entry_date,
                            net_total, iva_total, gross_total, hash, status,
                            (SELECT string_agg(nc.number, ', ' ORDER BY nc.created_at) FROM invoices nc
                              WHERE nc.source_invoice_id = invoices.id AND nc.doc_type = 'NC') AS credit_notes
                     FROM invoices WHERE id = ${invId}::uuid LIMIT 1`,
        ),
      ),
      this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<{
          description: string; quantity: string; unit_price: string; iva_rate: string;
          net_amount: string; iva_amount: string; gross_amount: string;
        }[]>(
          Prisma.sql`SELECT description, quantity, unit_price, iva_rate,
                            net_amount, iva_amount, gross_amount
                     FROM invoice_items WHERE invoice_id = ${invId}::uuid ORDER BY line_number`,
        ),
      ),
      this.identity.getDocumentIdentity(companyId, schema),
    ]);
    if (!inv[0]) throw new NotFoundException('Fatura não encontrada');
    const h = inv[0];
    // Fatura emitida pelo Cegid Vendus: o cliente recebe o documento ORIGINAL do
    // Vendus (número, hash e QR certificados), nunca uma reconstrução do LPS.
    const engine = await this.invoices.invoiceEngine(schema, invId);
    const ext = engine === 'VENDUS' && this.fiscalEngine ? await this.fiscalEngine.documentForInvoice(schema, invId) : null;
    return {
      external: engine === 'VENDUS'
        ? { engine: 'VENDUS' as const, number: ext?.number ?? null, agtNumber: (ext?.agt_number as string | null) ?? null, state: ext?.state ?? 'A_PREPARAR', pdf: !!ext?.has_pdf }
        : null,
      orderNumber: order.order_number,
      customerName: order.customer_name,
      customerTaxId: order.customer_tax_id,
      number: h.number,
      docType: h.doc_type,
      invoiceDate: h.invoice_date,
      systemEntryDate: h.system_entry_date,
      netTotal: Number(h.net_total),
      ivaTotal: Number(h.iva_total),
      grossTotal: Number(h.gross_total),
      hash: h.hash,
      // A fatura pode ter sido anulada/devolvida no caixa (NC): o cliente tem de o saber.
      annulled: h.status === 'A',
      creditNotes: h.credit_notes,
      company: {
        name: company.companyName || company.brandName || '',
        nif: company.nif || '',
        address: company.address,
        phone: company.phone,
        email: company.email,
        logoUrl: company.logoUrl,
        receiptMessage: company.receiptMessage,
      },
      items: items.map((it) => ({
        description: it.description,
        quantity: Number(it.quantity),
        unitPrice: Number(it.unit_price),
        ivaRate: Number(it.iva_rate),
        netAmount: Number(it.net_amount),
        ivaAmount: Number(it.iva_amount),
        grossAmount: Number(it.gross_amount),
      })),
    };
  }

  /**
   * PDF ORIGINAL do Cegid Vendus da fatura de uma encomenda (loja online / associados).
   * Mesmas regras de acesso do `invoiceForCustomer`: só com a encomenda faturada.
   */
  async invoicePdfForCustomer(schema: string, orderId: string): Promise<{ pdf: Buffer; number: string | null }> {
    const orders = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ invoice_id: string | null }[]>(
        Prisma.sql`SELECT invoice_id FROM web_orders WHERE id = ${orderId}::uuid LIMIT 1`,
      ),
    );
    const invId = orders[0]?.invoice_id;
    if (!invId) throw new BadRequestException('A fatura ainda não está disponível. A loja precisa de confirmar a encomenda.');
    const doc = this.fiscalEngine ? await this.fiscalEngine.documentForInvoice(schema, invId) : null;
    if (!doc?.has_pdf || !this.fiscalEngine) throw new NotFoundException('O PDF da fatura ainda está a ser emitido. Tente dentro de momentos.');
    return this.fiscalEngine.documentPdf(schema, doc.id);
  }

  /** Lista do painel: por omissão sem as eliminadas; `hidden` mostra só as eliminadas. */
  list(schema: string, hidden = false) {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw(
        hidden
          ? Prisma.sql`SELECT * FROM web_orders WHERE admin_hidden_at IS NOT NULL ORDER BY created_at DESC`
          : Prisma.sql`SELECT * FROM web_orders WHERE admin_hidden_at IS NULL ORDER BY created_at DESC`,
      ),
    );
  }

  /**
   * Ações em massa do painel. "Eliminar" só esconde da lista (a encomenda e a fatura ficam) e
   * só se aplica a encomendas terminadas (entregues ou canceladas), para nada por tratar se perder.
   */
  async bulk(schema: string, ids: string[], action: 'seen' | 'unseen' | 'hide' | 'restore') {
    if (!ids.length) return { updated: 0, skipped: 0 };
    return this.prisma.runInTenant(schema, async (tx) => {
      let n = 0;
      if (action === 'seen') n = await tx.$executeRaw(Prisma.sql`UPDATE web_orders SET admin_seen_at = now() WHERE id = ANY(${ids}::uuid[]) AND admin_seen_at IS NULL`);
      else if (action === 'unseen') n = await tx.$executeRaw(Prisma.sql`UPDATE web_orders SET admin_seen_at = NULL WHERE id = ANY(${ids}::uuid[])`);
      else if (action === 'restore') n = await tx.$executeRaw(Prisma.sql`UPDATE web_orders SET admin_hidden_at = NULL WHERE id = ANY(${ids}::uuid[])`);
      else n = await tx.$executeRaw(Prisma.sql`UPDATE web_orders SET admin_hidden_at = now() WHERE id = ANY(${ids}::uuid[]) AND status IN ('DELIVERED','CANCELLED') AND admin_hidden_at IS NULL`);
      return { updated: n, skipped: action === 'hide' ? ids.length - n : 0 };
    });
  }

  /** Abrir o detalhe marca a encomenda como vista. */
  async markSeen(schema: string, id: string) {
    await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE web_orders SET admin_seen_at = now() WHERE id = ${id}::uuid AND admin_seen_at IS NULL`)).catch(() => undefined);
  }

  /** Encomendas NOVAS por tratar (PENDING) — para o sino de notificações. */
  async pendingCount(schema: string): Promise<{ count: number }> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS n FROM web_orders WHERE status = 'PENDING'`,
      ),
    );
    return { count: rows[0]?.n ?? 0 };
  }

  async get(schema: string, orderId: string) {
    return this.prisma.runInTenant(schema, async (tx) => {
      const order = await tx.$queryRaw<OrderRow[]>(
        Prisma.sql`SELECT * FROM web_orders WHERE id = ${orderId}::uuid LIMIT 1`,
      );
      if (order.length === 0) throw new NotFoundException('Encomenda não encontrada');
      const items = await tx.$queryRaw(
        Prisma.sql`SELECT * FROM web_order_items WHERE order_id = ${orderId}::uuid ORDER BY line_number`,
      );
      // Fatura ligada: número interno, se foi anulada (NC no caixa) e o número
      // certificado pelo Cegid Vendus quando é o Vendus que emite.
      const invId = (order[0] as { invoice_id?: string | null }).invoice_id;
      const inv = invId
        ? (await tx.$queryRaw<{ number: string; doc_type: string; status: string; credit_notes: string | null }[]>(
            Prisma.sql`SELECT number, doc_type, status,
                              (SELECT string_agg(nc.number, ', ') FROM invoices nc
                                WHERE nc.source_invoice_id = invoices.id AND nc.doc_type = 'NC') AS credit_notes
                       FROM invoices WHERE id = ${invId}::uuid LIMIT 1`,
          ))[0] ?? null
        : null;
      return { ...order[0], items, invId, inv };
    }).then(async ({ invId, inv, ...rest }) => {
      if (!invId || !inv) return { ...rest, invoice: null };
      const ext = this.fiscalEngine ? await this.fiscalEngine.documentForInvoice(schema, invId).catch(() => null) : null;
      return {
        ...rest,
        invoice: {
          number: inv.number, docType: inv.doc_type, annulled: inv.status === 'A', creditNotes: inv.credit_notes,
          external: ext ? { id: String(ext.id), engine: 'VENDUS' as const, number: (ext.number as string | null) ?? null, agtNumber: (ext.agt_number as string | null) ?? null, state: String(ext.state), hasPdf: !!ext.has_pdf } : null,
        },
      };
    });
  }

  /**
   * Confirma o pagamento de uma encomenda PENDING: emite o documento fiscal
   * (factura) reutilizando o motor do POS e liga-o à encomenda.
   */
  async pay(schema: string, orderId: string): Promise<{ orderId: string; invoiceNumber: string }> {
    // 1. RESERVA atómica da encomenda (anti-corrida). O antigo SELECT ... FOR
    // UPDATE só protegia DENTRO da 1.ª transacção: dois callbacks/aprovações
    // quase simultâneos passavam ambos a validação e emitiam DUAS faturas
    // fiscais (a 2.ª ficava órfã — SAF-T errado até anular). O UPDATE
    // condicional garante que só UM processo entra; uma reserva pendurada
    // (crash a meio) expira ao fim de 2 minutos.
    let order: OrderRow | undefined;
    try {
      const claimed = await this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<OrderRow[]>(
          Prisma.sql`UPDATE web_orders SET payment_claimed_at = now()
                     WHERE id = ${orderId}::uuid AND status = 'PENDING'
                       AND (payment_claimed_at IS NULL OR payment_claimed_at < now() - interval '2 minutes')
                     RETURNING id, order_number, status, customer_tax_id, invoice_id, payment_method`,
        ),
      );
      if (claimed.length === 0) {
        const cur = await this.prisma.runInTenant(schema, (tx) =>
          tx.$queryRaw<{ status: string }[]>(
            Prisma.sql`SELECT status FROM web_orders WHERE id = ${orderId}::uuid LIMIT 1`,
          ),
        );
        if (!cur[0]) throw new NotFoundException('Encomenda não encontrada');
        throw new BadRequestException(
          cur[0].status === 'PENDING'
            ? 'O pagamento desta encomenda já está a ser processado. Aguarde uns segundos.'
            : `Encomenda não está PENDING (estado: ${cur[0].status})`,
        );
      }
      order = claimed[0];
    } catch (e) {
      // Tenant ainda sem a coluna payment_claimed_at (a auto-migração corre
      // minutos após o deploy): usa o caminho antigo — funcional, apenas sem
      // a proteção extra contra a corrida.
      if (!(e instanceof Error) || !/payment_claimed_at/.test(e.message)) throw e;
      const rows = await this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<OrderRow[]>(
          Prisma.sql`SELECT id, order_number, status, customer_tax_id, invoice_id, payment_method
                     FROM web_orders WHERE id = ${orderId}::uuid FOR UPDATE`,
        ),
      );
      if (rows.length === 0) throw new NotFoundException('Encomenda não encontrada');
      if (rows[0].status !== 'PENDING') {
        throw new BadRequestException(`Encomenda não está PENDING (estado: ${rows[0].status})`);
      }
      order = rows[0];
    }

    try {
      const lines = await this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<{ product_code: string; quantity: string; unit_price: string; net_amount: string }[]>(
          Prisma.sql`SELECT product_code, quantity, unit_price, net_amount FROM web_order_items
                     WHERE order_id = ${orderId}::uuid ORDER BY line_number`,
        ),
      );

      // 2. Emite a factura (transacção própria do motor fiscal).
      // MOTOR FISCAL da empresa (o mesmo do caixa): com o Cegid Vendus activo, a
      // loja online e a loja dos associados também faturam pelo Vendus — antes
      // saía sempre uma FT da série WEB do motor próprio, que nunca chegava à AGT.
      // Suspenso → recusa (a reserva é libertada e o gestor tenta depois).
      const engine = this.fiscalEngine ? await this.fiscalEngine.assertCanEmit(schema) : 'LPS';
      const external = engine === 'VENDUS';
      const invoice = await this.invoices.emit(schema, {
        fiscalEngine: external ? 'VENDUS' : 'LPS',
        docType: DocumentType.FT,
        series: external ? 'VND' : 'WEB',
        customerTaxId: order.customer_tax_id,
        // Preço CONGELADO do checkout: se o gestor mudar o preço entre o pedido e o pagamento,
        // a fatura continua igual ao que o cliente viu e pagou.
        // Desconto de promoção congelado no checkout: líquido da linha < preço × quantidade.
        lines: lines.map((l) => {
          const base = Number(l.unit_price) * Number(l.quantity);
          const rate = base > 0 ? Math.round((1 - Number(l.net_amount) / base) * 1e6) / 1e6 : 0;
          return { productCode: l.product_code, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), ...(rate > 0.000001 ? { discountRate: Math.min(1, rate) } : {}) };
        }),
      });

      // 3. Liga a factura e marca PAID (liberta a reserva).
      const updated = await this.prisma.runInTenant(schema, (tx) =>
        tx.$executeRaw(
          Prisma.sql`UPDATE web_orders
                     SET status = 'PAID', invoice_id = ${invoice.id}::uuid, updated_at = now()
                     WHERE id = ${orderId}::uuid AND status = 'PENDING'`,
        ),
      );
      if (updated === 0) {
        throw new BadRequestException('Encomenda já não estava PENDING ao confirmar');
      }
      // A taxa do associado (LPS Kwanza) fica DISPONÍVEL no momento em que a encomenda é paga
      // (o saldo deriva do estado da encomenda); aqui avisa-se cada associado — sem esperar.
      // O UPDATE acima corre no seu próprio runInTenant, já confirmado (commit) neste ponto.
      void this.notifyCommissionReleased(orderId, order.order_number);
      void this.smsBuyer(schema, orderId, 'PAID').catch(() => undefined);

      if (external && this.fiscalEngine) {
        // Documento fiscal no Cegid Vendus (fila com tx_id; idempotente por venda).
        // Uma falha de rede não desfaz o pagamento: o documento fica na fila e a
        // próxima passagem reenvia-o (com reconciliação por external_reference).
        const fiscal = await this.fiscalEngine
          .enqueueSale(schema, invoice.id, { paymentType: webPaymentType(order.payment_method) })
          .catch((err: unknown) => {
            this.logger.warn(`Encomenda ${order!.order_number}: documento Vendus em fila (${err instanceof Error ? err.message : String(err)})`);
            return null;
          });
        return { orderId, invoiceNumber: fiscal?.number ?? invoice.number };
      }
      return { orderId, invoiceNumber: invoice.number };
    } catch (e) {
      // Liberta a reserva para permitir nova tentativa (best-effort; se o
      // tenant não tiver a coluna, o UPDATE falha e ignora-se).
      await this.prisma.runInTenant(schema, (tx) =>
        tx.$executeRaw(
          Prisma.sql`UPDATE web_orders SET payment_claimed_at = NULL
                     WHERE id = ${orderId}::uuid AND status = 'PENDING'`,
        ),
      ).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Pagamento por TRANSFERÊNCIA/REFERÊNCIA: o gestor revê o comprovativo
   * enviado pelo cliente; ao aprovar, emite-se a factura e a encomenda fica PAID.
   */
  async approveProofAndPay(
    schema: string,
    proofId: string,
    reviewerId?: string,
    note?: string,
  ): Promise<{ orderId: string; invoiceNumber: string | null; status: string }> {
    const proof = await this.payments.reviewProof(
      schema,
      proofId,
      { status: 'APPROVED', note },
      reviewerId,
    );
    // Se a encomenda ainda estiver PENDING, emite a factura e marca PAID.
    const order = await this.get(schema, proof.order_id);
    if ((order as OrderRow).status === 'PENDING') {
      const paid = await this.pay(schema, proof.order_id);
      return { orderId: proof.order_id, invoiceNumber: paid.invoiceNumber, status: 'PAID' };
    }
    return { orderId: proof.order_id, invoiceNumber: null, status: (order as OrderRow).status };
  }

  /**
   * Pagamento por MULTICAIXA EXPRESS: aprovação AUTOMÁTICA. A verificação é
   * feita pelo contrato Express da plataforma (configurado pelo Super Admin);
   * uma vez confirmada, regista-se o comprovativo aprovado, emite-se a factura
   * e a encomenda fica PAID — tudo sem intervenção do gestor.
   *
   * NOTA: a confirmação em tempo real contra a API do Express depende do
   * baseUrl/credenciais do contrato; a integração HTTP real fica para quando
   * houver ambiente de produção. Aqui exige-se que o contrato esteja ACTIVO.
   */
  async payByExpress(
    schema: string,
    orderId: string,
    input: { expressPhone: string; reference?: string },
  ): Promise<{ orderId: string; pending: true; verified: false; message: string }> {
    const express = await this.gateways.getActiveExpress();
    if (!express) {
      throw new BadRequestException(
        'O Multicaixa Express não está disponível: o Super Admin ainda não configurou um contrato Express activo.',
      );
    }

    // Confirma que a encomenda existe e está por pagar.
    const order = (await this.get(schema, orderId)) as unknown as OrderRow & {
      gross_total: string;
    };
    if (order.status !== 'PENDING') {
      throw new BadRequestException(`Encomenda não está PENDING (estado: ${order.status})`);
    }

    // SEGURANÇA: ainda NÃO há confirmação real junto do Express (integração HTTP
    // por fazer). Antes, este pedido PÚBLICO marcava a encomenda como paga e emitia
    // a fatura só com um número de telefone — qualquer pessoa levava a mercadoria
    // sem pagar. Agora fica um comprovativo PENDENTE e o gestor confirma o
    // recebimento (como na transferência). `pay()` só deve ser chamado por um
    // callback ASSINADO do gateway quando a integração existir.
    await this.payments.recordExpressProof(schema, orderId, {
      amount: Number(order.gross_total),
      reference: input.reference,
      note: `Pagamento Multicaixa Express indicado pelo cliente (contrato "${express.gateway.label}"; tel: ${input.expressPhone}) — por confirmar.`,
      approved: false,
    });
    return {
      orderId, pending: true, verified: false,
      message: 'Pagamento registado. A loja confirma a receção e a encomenda segue logo a seguir.',
    };
  }

  /**
   * Reconhecimento AUTOMÁTICO de um pagamento por REFERÊNCIA Multicaixa (EMIS).
   * Chamado pelo callback da EMIS (ou por confirmação do gestor): localiza a
   * encomenda PENDING com aquela entidade+referência, valida o valor, regista o
   * comprovativo já APROVADO e emite a factura — a encomenda fica PAID SEM
   * aprovação manual ("done" → aprovação automática).
   *
   * Idempotente: se a encomenda já estiver paga, devolve o estado sem duplicar.
   */
  async confirmReferencePayment(
    schema: string,
    input: { entity?: string; reference: string; amount?: number },
  ): Promise<{ orderId: string; invoiceNumber: string | null; status: string; alreadyPaid: boolean }> {
    const reference = String(input.reference ?? '').replace(/\D/g, '');
    if (!reference) throw new BadRequestException('Referência em falta.');

    // Localiza a encomenda por referência (e entidade, se fornecida).
    const orders = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<(OrderRow & { gross_total: string })[]>(
        input.entity
          ? Prisma.sql`SELECT id, order_number, status, customer_tax_id, invoice_id, gross_total
                       FROM web_orders
                       WHERE payment_reference = ${reference} AND payment_entity = ${String(input.entity)}
                       ORDER BY created_at DESC LIMIT 1`
          : Prisma.sql`SELECT id, order_number, status, customer_tax_id, invoice_id, gross_total
                       FROM web_orders
                       WHERE payment_reference = ${reference}
                       ORDER BY created_at DESC LIMIT 1`,
      ),
    );
    const order = orders[0];
    if (!order) throw new NotFoundException('Nenhuma encomenda corresponde a esta referência.');

    // Pagamento recebido para uma encomenda CANCELADA: não é "já paga" — o dinheiro entrou
    // e tem de ser reembolsado. Sinaliza com 409 (e fica no log) em vez de o esconder.
    if (order.status === 'CANCELLED') {
      this.logger.warn(`Pagamento por referência recebido para a encomenda cancelada ${order.order_number} — reembolso necessário.`);
      throw new ConflictException('Esta encomenda foi cancelada: o pagamento recebido precisa de ser reembolsado ao cliente.');
    }
    // Já paga (callback repetido) → idempotente.
    if (order.status !== 'PENDING') {
      return { orderId: order.id, invoiceNumber: null, status: order.status, alreadyPaid: true };
    }

    // Valida o valor pago (tolerância de 1 Kwanza para arredondamentos).
    if (input.amount !== undefined && input.amount !== null && !(typeof input.amount === 'number' && Number.isFinite(input.amount) && input.amount > 0)) {
      throw new BadRequestException('Valor pago inválido.');
    }
    if (typeof input.amount === 'number') {
      const expected = Number(order.gross_total);
      if (Math.abs(expected - input.amount) > 1) {
        throw new BadRequestException(
          `Valor pago (${input.amount}) não corresponde ao total da encomenda (${expected}).`,
        );
      }
    }

    // Regista o comprovativo já aprovado (trilho de auditoria) e emite a factura.
    await this.payments.recordReferenceProof(schema, order.id, {
      amount: Number(order.gross_total),
      reference,
      note: `Pagamento por referência reconhecido automaticamente (entidade ${input.entity ?? '—'}; ref ${reference}).`,
    });
    const paid = await this.pay(schema, order.id);
    return { orderId: order.id, invoiceNumber: paid.invoiceNumber, status: 'PAID', alreadyPaid: false };
  }

  /**
   * Atualiza a localização GPS do cliente de uma encomenda (tempo real). Só
   * permite enquanto a encomenda está ativa (PENDING/PAID/SHIPPED). Se `email`
   * for fornecido, confirma que a encomenda pertence a esse cliente.
   */
  async updateLocation(
    schema: string,
    orderId: string,
    input: { lat: number; lng: number; accuracy?: number; source?: 'GPS' | 'NETWORK' | 'MANUAL' },
    email?: string,
  ): Promise<{ ok: true }> {
    if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) {
      throw new BadRequestException('Coordenadas inválidas.');
    }
    const srcCol = await ensureGeoSource(this.prisma, schema);
    await this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; customer_email: string | null; geo_accuracy: string | null; geo_updated_at: Date | null; geo_lat: string | null; geo_lng: string | null; geo_source: string | null; geo_ref_lat: string | null; geo_ref_lng: string | null; geo_ref_acc: string | null }[]>(
        Prisma.sql`SELECT status, customer_email, geo_accuracy, geo_updated_at, geo_lat, geo_lng,
                          ${srcCol ? Prisma.sql`geo_source, geo_ref_lat, geo_ref_lng, geo_ref_acc` : Prisma.sql`NULL::text AS geo_source, NULL AS geo_ref_lat, NULL AS geo_ref_lng, NULL AS geo_ref_acc`}
                   FROM web_orders WHERE id = ${orderId}::uuid FOR UPDATE`,
      );
      if (rows.length === 0) throw new NotFoundException('Encomenda não encontrada');
      if (email && rows[0].customer_email && rows[0].customer_email.toLowerCase() !== email.toLowerCase()) {
        throw new NotFoundException('Encomenda não encontrada');
      }
      // Só rastreia enquanto faz sentido para a entrega.
      if (!['PENDING', 'PAID', 'SHIPPED'].includes(rows[0].status)) return;
      // Nunca troca um ponto bom por um pior (ex.: GPS preciso → posição aproximada por antena).
      const o = rows[0];
      const oldPos = o.geo_lat != null && o.geo_lng != null ? { lat: Number(o.geo_lat), lng: Number(o.geo_lng) } : null;
      // Precisão vinda do cliente: nunca abaixo de 3 m (um «0» não pode prender o ponto).
      let src = input.source && ['GPS', 'NETWORK', 'MANUAL'].includes(input.source) ? input.source : null;
      const hasRef = o.geo_ref_lat != null && o.geo_ref_lng != null;
      // Ponto do mapa sem nenhuma posição medida para o verificar: entra como ponto não verificado.
      // Idem sem as colunas novas (migração ainda por correr): sem referência fixa não se aceita como confirmado.
      if (src === 'MANUAL' && ((!hasRef && !oldPos) || !srcCol)) { src = null; input = { ...input, accuracy: 500 }; }
      // Ponto confirmado no mapa: a precisão é fixada AQUI (não se confia na que o cliente envia).
      const acc = src === 'MANUAL' ? MANUAL_ACCURACY : Number.isFinite(input.accuracy) ? Math.max(3, input.accuracy as number) : 150;
      const newPos = { lat: input.lat, lng: input.lng };
      const oldAcc = o.geo_accuracy == null ? null : Number(o.geo_accuracy);
      // Ponto do mapa: o salto mede-se contra a última posição MEDIDA (referência fixa — encadear
      // confirmações não arrasta o ponto para longe). Sem referência guardada, usa o ponto atual.
      const ok = src === 'MANUAL'
        ? keepNewFix(acc, hasRef ? Number(o.geo_ref_acc ?? 150) : oldAcc, o.geo_updated_at, Date.now(), newPos,
            hasRef ? { lat: Number(o.geo_ref_lat), lng: Number(o.geo_ref_lng) } : oldPos, src, o.geo_source)
        : keepNewFix(acc, oldAcc, o.geo_updated_at, Date.now(), newPos, oldPos, src, o.geo_source);
      if (!ok) return;
      // Uma leitura medida aceite passa a ser a nova referência; o ponto do mapa não mexe nela
      // (a não ser que ainda não haja nenhuma: aí fica ancorado nele).
      // Referência = última posição MEDIDA. Uma leitura medida aceite passa a sê-la; o ponto do mapa
      // nunca a substitui. Encomenda antiga sem referência: ancora na posição que lá estava (medida).
      const refVal = !srcCol ? null
        : src !== 'MANUAL' ? { lat: input.lat, lng: input.lng, acc }
        : !hasRef && oldPos && o.geo_source !== 'MANUAL' ? { lat: oldPos.lat, lng: oldPos.lng, acc: oldAcc ?? 150 }
        : null;
      await tx.$executeRaw(
        Prisma.sql`UPDATE web_orders
                   SET geo_lat = ${input.lat}, geo_lng = ${input.lng},
                       geo_accuracy = ${acc}${srcCol ? Prisma.sql`, geo_source = ${src}` : Prisma.empty}${refVal ? Prisma.sql`, geo_ref_lat = ${refVal.lat}, geo_ref_lng = ${refVal.lng}, geo_ref_acc = ${refVal.acc}` : Prisma.empty},
                       geo_consent = TRUE, geo_updated_at = now(), updated_at = now()
                   WHERE id = ${orderId}::uuid`,
      );
    });
    return { ok: true };
  }

  /** Lê a localização GPS atual do cliente (back-office da entrega). */
  async getLocation(schema: string, orderId: string): Promise<{
    orderId: string; orderNumber: string; status: string;
    customerName: string; customerPhone: string | null;
    province: string | null; municipality: string | null; neighborhood: string | null; shippingAddress: string | null;
    lat: number | null; lng: number | null; accuracy: number | null; consent: boolean; updatedAt: string | null;
    source: 'GPS' | 'NETWORK' | 'MANUAL' | null;
  }> {
    const srcCol = await ensureGeoSource(this.prisma, schema);
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{
        id: string; order_number: string; status: string; customer_name: string; customer_phone: string | null;
        province: string | null; municipality: string | null; neighborhood: string | null; shipping_address: string | null;
        geo_lat: string | null; geo_lng: string | null; geo_accuracy: string | null; geo_consent: boolean; geo_updated_at: Date | null; geo_source: string | null;
      }[]>(
        Prisma.sql`SELECT id, order_number, status, customer_name, customer_phone,
                          province, municipality, neighborhood, shipping_address,
                          geo_lat, geo_lng, geo_accuracy, geo_consent, geo_updated_at, ${srcCol ? Prisma.sql`geo_source` : Prisma.sql`NULL::text AS geo_source`}
                   FROM web_orders WHERE id = ${orderId}::uuid LIMIT 1`,
      ),
    );
    const r = rows[0];
    if (!r) throw new NotFoundException('Encomenda não encontrada');
    return {
      orderId: r.id, orderNumber: r.order_number, status: r.status,
      customerName: r.customer_name, customerPhone: r.customer_phone,
      province: r.province, municipality: r.municipality, neighborhood: r.neighborhood, shippingAddress: r.shipping_address,
      lat: r.geo_lat != null ? Number(r.geo_lat) : null,
      lng: r.geo_lng != null ? Number(r.geo_lng) : null,
      accuracy: r.geo_accuracy != null ? Number(r.geo_accuracy) : null,
      consent: !!r.geo_consent,
      updatedAt: r.geo_updated_at ? r.geo_updated_at.toISOString() : null,
      source: r.geo_source === 'GPS' || r.geo_source === 'NETWORK' || r.geo_source === 'MANUAL' ? r.geo_source : null,
    };
  }

  /**
   * Clientes com posição GPS (encomendas recentes com localização partilhada) —
   * alimenta o "Olho de Deus": câmaras públicas mais próximas de cada cliente.
   */
  async located(schema: string): Promise<{
    orderId: string; orderNumber: string; status: string; customerName: string;
    lat: number; lng: number; updatedAt: string | null; address: string;
  }[]> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{
        id: string; order_number: string; status: string; customer_name: string;
        geo_lat: string; geo_lng: string; geo_updated_at: Date | null;
        province: string | null; municipality: string | null; neighborhood: string | null; shipping_address: string | null;
      }[]>(
        Prisma.sql`SELECT id, order_number, status, customer_name, geo_lat, geo_lng, geo_updated_at,
                          province, municipality, neighborhood, shipping_address
                   FROM web_orders
                   WHERE geo_lat IS NOT NULL AND geo_lng IS NOT NULL AND status <> 'CANCELLED'
                   ORDER BY COALESCE(geo_updated_at, created_at) DESC LIMIT 50`,
      ),
    );
    return rows.map((r) => ({
      orderId: r.id, orderNumber: r.order_number, status: r.status, customerName: r.customer_name,
      lat: Number(r.geo_lat), lng: Number(r.geo_lng), updatedAt: r.geo_updated_at ? r.geo_updated_at.toISOString() : null,
      address: [r.shipping_address, r.neighborhood, r.municipality, r.province].filter(Boolean).join(', '),
    }));
  }

  /** Avisa os associados (LPS Kwanza) com taxa nesta encomenda de que a taxa foi liberada. */
  private async notifyCommissionReleased(orderId: string, orderNumber: string): Promise<void> {
    try {
      const rows = await this.prisma.$queryRaw<{ a: string; amt: string; c: string }[]>(Prisma.sql`
        SELECT k."associateId"::text AS a, SUM(k.amount)::text AS amt, MAX(co.name) AS c
        FROM nexus_public."kwanza_commissions" k JOIN nexus_public.companies co ON co.id = k."companyId"
        WHERE k."orderId" = ${orderId}::uuid GROUP BY k."associateId"`);
      for (const r of rows) {
        const v = Number(r.amt).toLocaleString('pt-PT', { maximumFractionDigits: 2 });
        await this.prisma.$executeRaw(Prisma.sql`
          INSERT INTO nexus_public."kwanza_notifications" (id, "associateId", kind, title, body, link, "createdAt")
          VALUES (gen_random_uuid(), ${r.a}::uuid, 'COMMISSION_AVAILABLE', ${`Taxa liberada: ${v} Kz`},
                  ${`${r.c} marcou a encomenda ${orderNumber} como paga — a tua taxa já está disponível para saque.`}, '#/saques', now())`);
      }
    } catch (e) {
      this.logger.warn(`Aviso de taxa liberada (${orderNumber}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Transições logísticas PAID → (SHIPPED →) DELIVERED e cancelamento. */
  async setStatus(schema: string, orderId: string, next: 'SHIPPED' | 'DELIVERED' | 'CANCELLED'): Promise<void> {
    const allowed: Record<string, string[]> = {
      SHIPPED: ['PAID'],
      DELIVERED: ['PAID', 'SHIPPED'], // «Marcar como entregue» logo a seguir a «Marcar como paga»
      CANCELLED: ['PENDING'],
    };
    await this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; claimed: boolean }[]>(
        Prisma.sql`SELECT status, (payment_claimed_at IS NOT NULL AND payment_claimed_at > now() - interval '2 minutes') AS claimed
                   FROM web_orders WHERE id = ${orderId}::uuid FOR UPDATE`,
      );
      if (rows.length === 0) throw new NotFoundException('Encomenda não encontrada');
      // Pagamento em curso (fatura a ser emitida): cancelar agora deixava uma fatura órfã.
      if (next === 'CANCELLED' && rows[0].claimed) {
        throw new BadRequestException('O pagamento desta encomenda está a ser processado — aguarde uns segundos antes de cancelar.');
      }
      if (!allowed[next].includes(rows[0].status)) {
        throw new BadRequestException(`Transição inválida de ${rows[0].status} para ${next}`);
      }
      await tx.$executeRaw(
        Prisma.sql`UPDATE web_orders SET status = ${next}, updated_at = now()
                   WHERE id = ${orderId}::uuid`,
      );
    });
    void this.smsBuyer(schema, orderId, next).catch(() => undefined);
  }
}
