import { Injectable, Optional } from '@nestjs/common';
import { DocumentType, IvaCode } from '@nexus/agt-xml';
import type { JwtPayload } from '@nexus/types';
import { billingOpId, netForGross, rethrowIfAlreadyBilled } from '../common/billing-guard';
import { localSeries } from '../common/device-series';
import { FiscalEngineService } from '../fiscal-engine/fiscal-engine.service';
import { InvoiceService, type EmitLineInput } from './invoice.service';
import type { VerticalPayDto } from './dto/vertical-pay.dto';

export const IVA_RATE: Record<string, number> = { NOR: 14, INT: 7, RED: 5, ISE: 0, NS: 0, OUT: 0 };
/** Quem fatura: a loja dele é a loja da fatura. */
export interface Biller { id: string | null; name: string; storeId?: string | null }
export const billerOf = (u: JwtPayload): Biller => ({ id: u.sub, name: u.name ?? u.email ?? 'Operador', storeId: u.storeId ?? null });
/** Linha de produto ao preço COM IVA que o cliente viu (mesa, quarto, ordem): se o preço mudar entretanto, a fatura não muda. */
export const productLine = (productCode: string, gross: number, ivaCode: string, quantity: number): EmitLineInput => ({ productCode, quantity, unitPrice: netForGross(gross, IVA_RATE[ivaCode] ?? 14) });
/** Linha livre (serviço, estadia, taxa) a partir do preço COM IVA. */
export function serviceLine(description: string, gross: number, quantity: number, ivaCode = 'NOR'): EmitLineInput {
  const code = (ivaCode in IVA_RATE ? ivaCode : 'NOR') as IvaCode; return { description, unitPrice: netForGross(gross, IVA_RATE[code]), ivaCode: code, quantity };
}

/**
 * BALCÃO DE FATURAÇÃO DOS MÓDULOS (restaurante, hotel, serviços, clínica, farmácia). As mesmas regras da caixa:
 *  • o documento sai pelo motor fiscal da empresa (próprio ou Cegid Vendus); suspenso → não emite;
 *  • o pagamento é o que o cliente usou (dinheiro, TPA, transferência, misto, crédito), não sempre «dinheiro»;
 *  • o dinheiro entra na caixa aberta da MESMA loja; sem caixa aberta, não se recebe em numerário;
 *  • um ato só se fatura uma vez, mesmo com dois cliques ao mesmo tempo.
 */
@Injectable()
export class VerticalBillingService {
  constructor(private readonly invoices: InvoiceService, @Optional() private readonly fiscal?: FiscalEngineService) {}

  async bill(schema: string, by: Biller, act: { source: string; id: string; already: string }, lines: EmitLineInput[], pay: VerticalPayDto = {}): Promise<{ id: string; number: string; grossTotal: number; fiscal?: unknown }> {
    const external = !!this.fiscal && !localSeries() && (await this.fiscal.assertCanEmit(schema)) === 'VENDUS';
    const paymentType = pay.paymentType ?? pay.payments?.[0]?.type ?? 'CASH', cash = pay.payments?.length ? pay.payments.some((p) => p.type === 'CASH') : paymentType === 'CASH';
    const inv = await this.invoices.emit(schema, {
      fiscalEngine: external ? 'VENDUS' : 'LPS', docType: DocumentType.FT, series: external ? 'VND' : localSeries() ?? 'A',
      customerId: pay.customerId ?? null, customerTaxId: pay.customerTaxId?.trim() || null, cashierId: by.id, cashierName: by.name, storeId: by.storeId ?? null,
      paymentType, tendered: pay.tendered ?? null, payments: pay.payments ?? null, dueDate: pay.dueDate ?? null,
      allowAnyOpenSession: true, requireOpenSession: cash, clientOpId: billingOpId(act.source, act.id), lines,
    }).catch((e) => rethrowIfAlreadyBilled(e, act.already));
    if (!external || !this.fiscal) return { id: inv.id, number: inv.number, grossTotal: inv.grossTotal };
    // O documento fiscal segue para o Vendus em fila: uma falha de rede não desfaz a venda já registada.
    const fiscal = await this.fiscal.enqueueSale(schema, inv.id, { paymentType, payments: pay.payments?.map((p) => ({ method: p.type, amount: p.amount })) ?? null })
      .catch((e: unknown) => ({ id: null, state: 'ERRO_DE_COMUNICACAO', number: null as string | null, pdf: false, error: (e as Error).message }));
    return { id: inv.id, number: fiscal.number ?? inv.number, grossTotal: inv.grossTotal, fiscal: { engine: 'VENDUS', ...fiscal } };
  }
}
