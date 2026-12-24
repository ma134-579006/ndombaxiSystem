import { sellWithoutStock } from '../common/stock-policy';
import { excludesStore } from './store-catalog';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AgtDocumentSigner,
  buildSignableString,
  computeDocumentHash,
  computeInvoice,
  DocumentType,
  FiscalDocument,
  formatDocumentNumber,
  formatFeDocumentNo,
  GENESIS_HASH,
  InvoiceLineInput,
  isAgtSignature,
  IvaCode,
  requiresExemptionReason,
  findTaxExemption,
  type TaxExemption,
  RSA_DOC_MODULUS_LENGTH,
  round2,
  mulRound2,
  complement,
  RsaDocumentSigner,
} from '@nexus/agt-xml';
import { PrismaService } from '../prisma/prisma.service';
import { localSeries } from '../common/device-series';
import { RealtimeService } from '../realtime/realtime.service';
import { FiscalSigningService } from './fiscal-signing.service';
import { PlatformSigningService } from '../fiscal/platform-signing.service';
import { EinvoiceService } from '../einvoice/einvoice.service';
import type { JwtPayload } from '@nexus/types';
import { StockService } from '../erp/stock.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { sameTill, sentBy } from '../cashbox/cashbox.service';
import { storeScopeOf } from '../auth/store-scope';
import { Role, roleHasAtLeast } from '../rbac/roles.enum';
import { luandaDate, luandaDateTime, luandaYear } from '../common/luanda-date';
import { returnLots } from '../common/stock-lots';
import { splitRefund, type MethodAmount } from './refund-split';

/** Quantidades: três casas (artigos a peso). */
const round3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;

/** Quem fez uma venda ou um movimento sem rede, visto pelo servidor (ver `offlineSeller`). */
export interface OfflineSeller {
  cashierId: string; cashierName: string; storeId: string | null;
  /** Turnos onde o dinheiro pode entrar, por ordem: quem vendeu, o dono do turno, quem enviou. */
  shiftUserIds: string[];
  /** Quem enviou, quando não foi quem fez. */
  syncedBy: { id: string; name: string } | null;
  /** Nome indicado pela caixa e recusado. */
  said: string | null;
  deviceKey: string | null;
}

export interface EmitInvoiceInput {
  docType: DocumentType;
  series: string;
  /**
   * Motor fiscal da venda. 'VENDUS' = o documento fiscal é emitido pelo Cegid Vendus:
   * aqui fica só o REGISTO COMERCIAL (série interna VND, sem série AGT nem assinatura
   * do LPS), fora do SAF-T e da FE do LPS.
   */
  fiscalEngine?: 'LPS' | 'VENDUS';
  customerId?: string | null;
  /** NIF explícito (override); usado quando não há registo de cliente, ex. loja online. */
  customerTaxId?: string | null;
  cashierId?: string | null;
  cashierName?: string | null;
  /** Loja do operador — onde o stock é baixado e a que a factura pertence. */
  storeId?: string | null;
  /** Pagamento na caixa (para o turno): tipo + dinheiro entregue + troco. */
  paymentType?: 'CASH' | 'CARD' | 'TRANSFER' | 'REFERENCE' | 'EXPRESS' | 'CREDIT';
  tendered?: number | null;
  changeGiven?: number | null;
  /** Vencimento da conta a receber (venda a crédito); default +30 dias. */
  dueDate?: string | null;
  /** Documento retroativo: data da compra ORIGINAL (a data fiscal continua a ser hoje). */
  operationDate?: string | null;
  /**
   * Faturação FORA do POS (ex.: Ordem de Serviço, consulta, reserva faturadas no
   * painel pelo GESTOR, que não abre turno de caixa). Quando `true` e o operador
   * não tem turno próprio aberto, o movimento é registado na caixa ABERTA da loja
   * (a mais recente) — assim o dinheiro entra no Caixa e no fecho do turno. No POS
   * fica `false` (o caixa tem sempre o seu turno), pelo que nada muda lá.
   */
  allowAnyOpenSession?: boolean;
  /**
   * Venda do POS com rede: o turno TEM de estar aberto quando a venda grava o seu
   * movimento. Se o turno fechou entretanto (fecho no mesmo instante), a venda é
   * recusada por inteiro em vez de ficar fora de qualquer fecho.
   */
  requireOpenSession?: boolean;
  /**
   * Venda ao balcão: recusa um produto que a direção pôs só noutras lojas (a caixa já
   * não o mostra; isto trava um carrinho antigo ou um aparelho por atualizar).
   */
  onlyOwnStore?: boolean;
  /** PAGAMENTO MISTO: parcelas por meio (ex.: parte numerário + parte TPA). Soma = total; sem crédito. */
  payments?: { type: 'CASH' | 'CARD' | 'TRANSFER' | 'REFERENCE' | 'EXPRESS'; amount: number }[] | null;
  /** Farmácia: nº da receita médica apresentada (obrigatório para medicamentos sujeitos a receita). */
  prescriptionRef?: string | null;
  /** Interno: venda que vem da DISPENSA de uma receita do sistema (já validada). */
  prescriptionDispensed?: boolean;
  /**
   * OFFLINE-FIRST: UUID da operação gerado no posto que originou esta venda.
   * Fica gravado com índice ÚNICO — se a mesma venda for reenviada (o ACK
   * perdeu-se na rede, a app fechou a meio do envio), o Postgres recusa a
   * segunda gravação e o módulo /sync devolve a fatura original em vez de
   * emitir um documento novo. NULL em tudo o que é emitido online, onde o
   * comportamento se mantém exatamente como antes.
   */
  clientOpId?: string | null;
  /** Venda feita sem rede (fila do aparelho): não é recusada por stock — ver EmitInvoiceDto.offline. */
  offline?: boolean;
  /** Venda sem rede: os turnos onde o dinheiro pode entrar, por ordem (quem vendeu, o dono do turno, quem a enviou). */
  shiftUserIds?: string[] | null;
  /** Venda sem rede enviada por outra pessoa: fica na auditoria quem a enviou. */
  syncedBy?: { id: string; name: string } | null;
  /** O nome que a caixa indicou e foi recusado (ver `offlineSeller`): também fica na auditoria. */
  said?: string | null;
  /** Aparelho de onde a venda sem rede vem: o turno de outra pessoa só recebe dinheiro da própria caixa. */
  deviceKey?: string | null;
  /**
   * Já foi entregue ou consumido antes da fatura (prato servido, minibar, peça montada): não se recusa a conta por falta de
   * stock nem porque o artigo saiu entretanto do catálogo. O saldo pode ficar negativo, à vista, para ser acertado.
   */
  delivered?: boolean;
  /** Conta de mesa ou pedido de balcão que esta venda paga: fecha-se na mesma transação e não se cobra duas vezes. */
  restaurantOrderId?: string | null;
  /**
   * Marca o ato (reserva, ordem de serviço, consulta, convénio) como faturado na MESMA transação da fatura. Se recusar, a fatura
   * não sai; se o servidor cair a meio, não fica nem uma nem outra. Pode correr outra vez se a base mandar repetir.
   */
  onIssued?: (tx: Prisma.TransactionClient, invoice: { id: string; number: string }) => Promise<void>;
  /**
   * Linhas do documento. Dois tipos:
   *  • PRODUTO — `{ productCode, quantity }`: preço/IVA do produto, baixa stock.
   *  • LIVRE — `{ description, unitPrice (LÍQUIDO), ivaCode, quantity }`: para
   *    serviços/mão-de-obra/estadia que não são produtos de stock (verticais).
   */
  lines: EmitLineInput[];
}

export type EmitLineInput =
  // `unitPrice` só o usam serviços internos (ex.: loja online congela o preço do checkout); o POS não o expõe.
  // `stockDone`: o stock já baixou quando foi consumido (ex.: jantar lançado na conta do quarto) — aqui não baixa outra vez.
  | { productCode: string; quantity: number; discountRate?: number; unitPrice?: number; stockDone?: boolean }
  | { productCode?: undefined; description: string; unitPrice: number; ivaCode: IvaCode; quantity: number; discountRate?: number; exemptionReason?: string; exemptionCode?: string };

export interface EmittedInvoice {
  id: string;
  number: string;
  hash: string;
  previousHash: string;
  netTotal: number;
  ivaTotal: number;
  grossTotal: number;
  /** true quando o documento está numa série AGT da Facturação Electrónica (QR da AGT no recibo). */
  feQr?: boolean;
}

interface ProductForEmission {
  id: string;
  description: string;
  iva_code: IvaCode;
  unit_price: string;
  cost_price?: string | null;
  exemption_reason?: string | null;
  exemption_code?: string | null;
  shared_stock?: boolean;
  /** FALSE = "Controlar stock: Não" (serviço) — sem validação nem baixa de stock. */
  track_stock?: boolean;
  /** Stock global do produto — decide a REGRA DA PRATELEIRA nos pratos com
   *  receita (fornada produzida → vende do stock; 0 → sob encomenda). */
  stock_qty?: string | null;
  /** Lojas escolhidas (JSON); ver `store-catalog.ts`. */
  store_ids?: unknown;
}

/**
 * Motivo de isenção por omissão para IVA que o exige (OUT/ISE) quando o
 * produto não tem um motivo definido. Garante que a venda NUNCA falha — o
 * motor fiscal exige um motivo nestes códigos. O gestor pode definir o motivo
 * correto por produto; isto é só a rede de segurança.
 */
const DEFAULT_EXEMPTION_REASON: Partial<Record<IvaCode, string>> = {
  [IvaCode.ISE]: 'Isento de IVA',
  [IvaCode.OUT]: 'Não sujeito a IVA',
};

/**
 * Código de isenção oficial (SAF-T AO / FE) da linha: o do produto, se válido;
 * "não sujeito" (OUT) sem código → M02. O motivo impresso/exportado passa a ser
 * o texto oficial desse código (TaxExemptionReason tem de corresponder ao código).
 */
function exemptionFor(ivaCode: string, code: string | null | undefined): TaxExemption | undefined {
  if (!requiresExemptionReason(ivaCode as IvaCode)) return undefined;
  return findTaxExemption(code) ?? (ivaCode === IvaCode.OUT ? findTaxExemption('M02') : undefined);
}

/**
 * Gerente/supervisor/caixa de UMA loja não anula nem devolve vendas de OUTRA loja.
 * Gerente regional e acima (e tokens sem loja, p.ex. servidor local) não têm esta restrição.
 */
const PAPEIS_DE_LOJA = new Set(['STORE_MANAGER', 'SHIFT_SUPERVISOR', 'CASHIER', 'ATTENDANT']);
function assertOwnStore(actor: { storeId?: string | null; role?: string | null }, invoiceStoreId: string | null): void {
  if (actor.storeId && actor.role && PAPEIS_DE_LOJA.has(actor.role) && invoiceStoreId && invoiceStoreId !== actor.storeId) {
    throw new ForbiddenException('Esta venda pertence a outra loja — só a pode anular/devolver a própria loja ou a direção.');
  }
}

/** Vendas de UMA loja (as antigas sem loja contam como da loja principal). Alias da tabela: `i`. */
function sqlDaLoja(storeId: string): Prisma.Sql {
  return Prisma.sql`COALESCE(i.store_id, (SELECT s.id FROM stores s WHERE s.is_default ORDER BY s.created_at LIMIT 1)) = ${storeId}::uuid`;
}

type PlatformKey = Awaited<ReturnType<PlatformSigningService['getPrivateKeyForSigning']>>;

@Injectable()
export class InvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly signing: FiscalSigningService,
    private readonly audit: TenantAuditService,
    private readonly platformSigning: PlatformSigningService,
    private readonly einvoice: EinvoiceService,
  ) {}

  private readonly log = new Logger(InvoiceService.name);
  private warnedNoPlatformKey = false;

  /**
   * Chave Modelo 8 para assinar. Em produção subscrita à AGT, sem chave RSA-1024
   * válida a emissão é RECUSADA (antes saía em modo legado sem assinatura e a
   * cadeia recomeçava em silêncio no documento seguinte).
   */
  private async requireSigningKey(): Promise<PlatformKey> {
    const key = await this.platformSigning.getPrivateKeyForSigning();
    if ((!key || key.modulusBits !== RSA_DOC_MODULUS_LENGTH) && await this.platformSigning.signingRequired()) {
      throw new ServiceUnavailableException('Assinatura AGT indisponível: a emissão de documentos está suspensa até a chave da plataforma ser reposta.');
    }
    return key;
  }

  /**
   * Assina e encadeia um documento conforme o MODELO 8 da AGT: assinatura RSA
   * (1024 bits, SHA-1, Base64 de 172 caracteres) com a chave do PRODUTOR do
   * software — a que a AGT recebeu na Declaração Modelo 8. O campo Hash do
   * documento É essa assinatura e o documento seguinte da série encadeia com
   * ela (vazio no primeiro; cadeias antigas em SHA-256 recomeçam aqui).
   * Sem chave da plataforma válida (RSA-1024) cai no modo legado e avisa.
   */
  private async signAndChain(
    schema: string,
    tx: Prisma.TransactionClient,
    header: Pick<FiscalDocument, 'invoiceDate' | 'systemEntryDate' | 'number' | 'totals'>,
    lastHash: string,
    // Chave da plataforma lida ANTES da transacção (ver `emit`): lê-se por outra ligação do pool.
    key: PlatformKey,
    platformSigner: RsaDocumentSigner | null,
  ): Promise<{ previousHash: string; hash: string; signature: string | null; signatureKeyVersion: number | null; signable: string }> {
    if (key && key.modulusBits === RSA_DOC_MODULUS_LENGTH) {
      const previousSignature = isAgtSignature(lastHash) ? lastHash : '';
      const signed = new AgtDocumentSigner({ privateKeyPem: key.privateKeyPem, keyVersion: key.keyVersion })
        .signDocument(header, previousSignature);
      return {
        previousHash: previousSignature,
        hash: signed.signature,
        signature: signed.signature,
        signatureKeyVersion: signed.keyVersion,
        signable: signed.signableString,
      };
    }
    if (!this.warnedNoPlatformKey) {
      this.warnedNoPlatformKey = true;
      this.log.warn('Chave de assinatura da plataforma ausente ou não RSA-1024: documentos emitidos SEM assinatura AGT (Modelo 8). Gere a chave em Fiscal → Chave da plataforma e comunique a pública à AGT.');
    }
    const signable = buildSignableString(header, lastHash);
    const hash = computeDocumentHash(header, lastHash);
    const signer = await this.signing.getActiveSigner(schema, tx, platformSigner);
    let signature: string | null = null;
    let signatureKeyVersion: number | null = null;
    if (signer) {
      const signed = signer.signDocument(header, lastHash);
      signature = signed.signature;
      signatureKeyVersion = signed.keyVersion;
    }
    return { previousHash: lastHash, hash, signature, signatureKeyVersion, signable };
  }

  /**
   * Emite um documento fiscal de forma atómica (§7): resolve produtos, calcula
   * IVA, aloca a numeração sequencial sem saltos e encadeia o hash SHA-256 — tudo
   * numa só transacção com o search_path fixado ao schema do tenant.
   */
  async emit(schema: string, input: EmitInvoiceInput): Promise<EmittedInvoice> {
    // Venda a crédito exige um cliente identificado (a dívida fica em nome dele).
    if (input.paymentType === 'CREDIT' && !input.customerId) {
      throw new BadRequestException('Venda a crédito exige selecionar um cliente.');
    }
    // A série AGT lê-se ANTES da transacção: `seriesFor` usa outra ligação ao
    // pool e, lá dentro, N vendas em simultâneo seguravam todas as ligações à espera
    // de uma (N+1.ª) — bloqueio até ao timeout (HTTP 500) com 5 ligações no pool.
    // Emitente com NIF PROVISÓRIO (registo sem NIF, "TMP…"): nenhum documento
    // fiscal pode sair com um NIF que não existe na AGT.
    const issuer = await this.prisma.company.findUnique({ where: { schemaName: schema }, select: { nif: true } }).catch(() => null);
    if (issuer && /^TMP/i.test(issuer.nif ?? '')) {
      throw new BadRequestException('Indique o NIF da empresa (Configurações) antes de emitir documentos fiscais.');
    }
    const year = luandaYear();
    const external = input.fiscalEngine === 'VENDUS';
    const agtSeries = external ? null : await this.einvoice.seriesFor(schema, input.docType, year, { strict: !input.offline });
    const platformKey = external ? null : await this.requireSigningKey();
    const platformSigner = external ? null : await this.signing.getPlatformSigner();
    // O que já saiu da loja não se recusa: venda da fila sem rede ou artigo já consumido.
    const jaSaiu = input.offline === true || input.delivered === true;
    const result = await this.prisma.runInTenant(schema, async (tx) => {
      // Códigos só das linhas de PRODUTO (as linhas livres não têm produto).
      const codes = input.lines
        .map((l) => ('productCode' in l ? l.productCode : undefined))
        .filter((c): c is string => !!c);

      // 1. Carrega e bloqueia os produtos pedidos (se houver).
      const productRows = codes.length
        ? await tx.$queryRaw<(ProductForEmission & { code: string; name: string; is_active: boolean })[]>(
            // Produto desativado depois de vendido sem rede ou servido à mesa: a venda ficava presa para sempre.
            Prisma.sql`SELECT id, code, name, description, iva_code, unit_price, cost_price,
                              exemption_reason, exemption_code, shared_stock, stock_qty, is_active,
                              COALESCE((to_jsonb(products) ->> 'track_stock')::boolean, TRUE) AS track_stock,
                              to_jsonb(products) -> 'store_ids' AS store_ids
                       FROM products
                       WHERE code IN (${Prisma.join(codes)}) AND (is_active = TRUE OR ${jaSaiu})
                       ORDER BY id
                       FOR UPDATE`,
          )
        : [];
      const byCode = new Map<string, ProductForEmission & { code: string; name: string }>();
      // O mesmo código pode existir num produto antigo desativado: manda o ativo.
      for (const p of productRows) if (p.is_active || !byCode.has(p.code)) byCode.set(p.code, p);

      if (input.onlyOwnStore && !jaSaiu && productRows.some((p) => Array.isArray(p.store_ids) && p.store_ids.length)) {
        const here = input.storeId || (await StockService.resolveDefaultWarehouse(tx));
        const active = new Set((await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id::text AS id FROM stores WHERE is_active = TRUE`)).map((s) => s.id));
        const deOutra = here ? [...byCode.values()].filter((p) => excludesStore(p.store_ids, here, active)) : [];
        if (deOutra.length) throw new BadRequestException(`Não se vende nesta loja: ${deOutra.map((p) => p.name).join(', ')}. Retire do carrinho.`);
      }

      // GRUPO DE PREÇO do cliente (Vendus): preço próprio por produto. Decide o
      // SERVIDOR (o caixa não envia preços). Tenant sem as tabelas → preço normal.
      const groupPrice = new Map<string, number>();
      if (input.customerId && productRows.length) {
        const gp = await tx.$queryRaw<{ product_id: string; unit_price: string }[]>(
          Prisma.sql`SELECT g.product_id, g.unit_price FROM customers c
                     JOIN price_group_prices g ON g.price_group_id = c.price_group_id
                     WHERE c.id = ${input.customerId}::uuid AND g.product_id IN (${Prisma.join(productRows.map((r) => Prisma.sql`${r.id}::uuid`))})`,
        ).catch(() => [] as { product_id: string; unit_price: string }[]);
        for (const r of gp) groupPrice.set(r.product_id, Number(r.unit_price));
      }

      // MEDICAMENTOS SUJEITOS A RECEITA: ao balcão só com o nº da receita (fica na
      // auditoria) ou pela dispensa de uma receita do sistema. Venda offline já aconteceu.
      let rxNames: string[] = [];
      if (productRows.length && !input.offline && !input.prescriptionDispensed) {
        const rx = await tx.$queryRaw<{ name: string }[]>(Prisma.sql`
          SELECT name FROM products p WHERE p.id = ANY(ARRAY[${Prisma.join(productRows.map((r) => r.id))}]::uuid[])
            AND COALESCE((to_jsonb(p) ->> 'requires_prescription')::boolean, FALSE)`);
        rxNames = rx.map((r) => r.name);
        if (rxNames.length && !input.prescriptionRef?.trim()) {
          throw new BadRequestException(`Medicamento sujeito a receita médica: ${rxNames.join(', ')}. Indique o nº da receita.`);
        }
      }

      // FICHA TÉCNICA (BOM): produtos compostos (ex.: hambúrguer) não têm stock
      // próprio — consomem INGREDIENTES. Carrega as receitas dos produtos vendidos;
      // na venda baixa-se o stock dos ingredientes (não do prato).
      const prodIds = productRows.map((p) => p.id);
      // Tabelas auxiliares (ficha técnica / lotes) podem não existir em tenants
      // antigos com deriva de schema. Verifica a existência (to_regclass) ANTES
      // de consultar — sem isto, a venda inteira rebentava com "relation does not
      // exist". Mesmo padrão defensivo já usado para `receivables`.
      const reg = await tx.$queryRaw<{ recipes: string | null; batches: string | null }[]>(
        Prisma.sql`SELECT to_regclass('product_recipes')::text AS recipes,
                          to_regclass('product_batches')::text AS batches`,
      );
      const hasRecipes = !!reg[0]?.recipes;
      const hasBatches = !!reg[0]?.batches;
      // QUEBRA/DESPERDÍCIO: waste_pct pode ainda não existir em tenants antigos
      // (a auto-migração corre em fundo) — verificar a COLUNA antes de a ler,
      // senão a venda inteira rebentava com 42703. qtd efetiva = qtd×(1+q/100).
      const wasteCol = hasRecipes
        ? await tx.$queryRaw<{ n: number }[]>(
            Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_recipes') AND attname = 'waste_pct' AND NOT attisdropped`)
        : [{ n: 0 }];
      const wasteExpr = (wasteCol[0]?.n ?? 0) > 0 ? Prisma.sql`r.waste_pct` : Prisma.sql`0`;
      const effQty = (q: string | number, w: string | number | null | undefined) =>
        Number(q) * (1 + (Number(w) || 0) / 100);
      const recipeRows = (prodIds.length && hasRecipes)
        ? await tx.$queryRaw<{ product_id: string; ingredient_id: string; quantity: string; waste_pct: string | null; shared_stock: boolean | null; name: string }[]>(
            // `product_id` é UUID: os ids vêm como TEXT (parâmetros) → é OBRIGATÓRIO
            // o cast `::uuid`, senão o Postgres não tem operador `uuid = text` (42883)
            // e a venda inteira rebenta. (= ANY(...::uuid[]) faz o cast do array.)
            Prisma.sql`SELECT r.product_id, r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct, p.shared_stock, p.name
                       FROM product_recipes r JOIN products p ON p.id = r.ingredient_id
                       WHERE r.product_id = ANY(ARRAY[${Prisma.join(prodIds)}]::uuid[])`)
        : [];
      const recipeByProduct = new Map<string, { ingredientId: string; quantity: number; sharedStock: boolean; name: string }[]>();
      for (const r of recipeRows) {
        const list = recipeByProduct.get(r.product_id) ?? [];
        list.push({ ingredientId: r.ingredient_id, quantity: effQty(r.quantity, r.waste_pct), sharedStock: !!r.shared_stock, name: r.name });
        recipeByProduct.set(r.product_id, list);
      }

      // COMBOS/MENUS: um componente da receita pode ser ELE PRÓPRIO um prato com
      // ficha técnica (ex.: Menu = Hambúrguer + Batatas + Refrigerante). O prato
      // componente é produzido sob encomenda (stock 0) — vender o menu tem de
      // consumir os INGREDIENTES do componente, não o "stock" do componente
      // (senão a venda bloqueia com "ingrediente insuficiente: Hambúrguer").
      // Expande UM nível de sub-receitas: componentes com receita própria são
      // substituídos pelos seus ingredientes (qtd multiplicada); componentes sem
      // receita (ex.: refrigerante de revenda) continuam a baixar como produto.
      if (recipeRows.length && hasRecipes) {
        const compIds = [...new Set(recipeRows.map((r) => r.ingredient_id))];
        const subRows = await tx.$queryRaw<{ product_id: string; ingredient_id: string; quantity: string; waste_pct: string | null; shared_stock: boolean | null; name: string }[]>(
          Prisma.sql`SELECT r.product_id, r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct, p.shared_stock, p.name
                     FROM product_recipes r JOIN products p ON p.id = r.ingredient_id
                     WHERE r.product_id = ANY(ARRAY[${Prisma.join(compIds)}]::uuid[])`,
        );
        if (subRows.length) {
          const subByProduct = new Map<string, typeof subRows>();
          for (const s of subRows) {
            const l = subByProduct.get(s.product_id) ?? [];
            l.push(s); subByProduct.set(s.product_id, l);
          }
          for (const [pid, list] of recipeByProduct) {
            const expanded: typeof list = [];
            for (const comp of list) {
              const sub = subByProduct.get(comp.ingredientId);
              if (sub?.length) {
                for (const s of sub) {
                  expanded.push({
                    ingredientId: s.ingredient_id,
                    // qtd do combo × qtd efetiva do sub-ingrediente (inclui quebra)
                    quantity: effQty(s.quantity, s.waste_pct) * comp.quantity,
                    sharedStock: !!s.shared_stock,
                    name: s.name,
                  });
                }
              } else {
                expanded.push(comp);
              }
            }
            recipeByProduct.set(pid, expanded);
          }
        }
      }

      const lineInputs: InvoiceLineInput[] = input.lines.map((l) => {
        // Linha LIVRE (serviço/mão-de-obra/estadia): preço já LÍQUIDO + IVA indicado.
        if (!('productCode' in l) || !l.productCode) {
          const free = l as Extract<EmitLineInput, { description: string }>;
          const ex = exemptionFor(free.ivaCode, free.exemptionCode);
          const exemptionReason = requiresExemptionReason(free.ivaCode)
            ? (ex?.reason || free.exemptionReason?.trim() || DEFAULT_EXEMPTION_REASON[free.ivaCode] || 'Isento')
            : undefined;
          return {
            productCode: '', // marca de linha livre (sem produto/stock)
            description: free.description,
            quantity: free.quantity,
            unitPrice: free.unitPrice,
            ivaCode: free.ivaCode,
            discountRate: free.discountRate,
            exemptionReason,
            exemptionCode: ex?.code ?? free.exemptionCode,
          };
        }
        const p = byCode.get(l.productCode);
        if (!p) {
          throw new BadRequestException(`Produto não encontrado: ${l.productCode}`);
        }
        // IVA isento/não-sujeito (ISE/OUT) exige motivo: usa o do produto ou
        // um motivo por omissão (a venda nunca pode falhar por falta dele).
        const ex = exemptionFor(p.iva_code, p.exemption_code);
        const exemptionReason = requiresExemptionReason(p.iva_code)
          ? (ex?.reason || p.exemption_reason?.trim() || DEFAULT_EXEMPTION_REASON[p.iva_code] || 'Isento')
          : undefined;
        return {
          productCode: l.productCode,
          description: p.name ?? p.description ?? l.productCode,
          quantity: l.quantity,
          unitPrice: l.unitPrice ?? groupPrice.get(p.id) ?? Number(p.unit_price),
          ivaCode: p.iva_code,
          discountRate: l.discountRate,
          exemptionReason,
          exemptionCode: ex?.code ?? p.exemption_code ?? undefined,
        };
      });

      // 2. Calcula linhas + totais (motor fiscal puro).
      const { lines, totals } = computeInvoice(lineInputs);

      // Dinheiro entregue/troco: o servidor é a fonte da verdade. Aceitava-se
      // `tendered: 10` numa venda de 300, ou um troco inventado — a gaveta não batia.
      // Venda offline já aconteceu: grava-se como veio. Outros meios: sem troco.
      // PAGAMENTO MISTO: as parcelas têm de somar o total; o troco só sai da parte em numerário.
      let parcelas: { type: string; amount: number }[] | null = null;
      // Uma só parcela também é validada (pentest 2026-11: era ignorada em silêncio).
      if (input.payments && input.payments.length >= 1) {
        const soma = round2(input.payments.reduce((a, p) => a + Number(p.amount), 0));
        if (input.payments.some((p) => !(Number(p.amount) > 0) || !['CASH', 'CARD', 'TRANSFER', 'REFERENCE', 'EXPRESS'].includes(p.type))) {
          throw new BadRequestException('Pagamento misto inválido (valores positivos; crédito não se divide).');
        }
        // Nos módulos o cliente paga a soma dos preços com IVA que viu; a fatura arredonda por linha e pode diferir em cêntimos. Essa
        // diferença entra na maior parcela em vez de recusar o pagamento.
        const acerto = round2(totals.grossTotal - soma);
        if (Math.abs(acerto) > (input.allowAnyOpenSession ? 1 : 0.01)) {
          throw new BadRequestException(`As parcelas (${soma}) não somam o total da venda (${totals.grossTotal}).`);
        }
        parcelas = input.payments.map((p) => ({ type: p.type, amount: round2(Number(p.amount)) }));
        if (acerto && input.allowAnyOpenSession) { const m = parcelas.reduce((a, p) => (p.amount > a.amount ? p : a)); m.amount = round2(m.amount + acerto); }
        const cashPart = parcelas.filter((p) => p.type === 'CASH').reduce((a, p) => a + p.amount, 0);
        if (input.tendered != null && cashPart > 0 && !input.offline && input.tendered < cashPart - 1) {
          throw new BadRequestException(`Valor entregue (${input.tendered}) inferior à parte em numerário (${cashPart}).`);
        }
        input = { ...input,
          paymentType: (cashPart > 0 ? 'CASH' : parcelas[0].type) as EmitInvoiceInput['paymentType'],
          changeGiven: cashPart > 0 && input.tendered != null ? Math.max(0, round2(input.tendered - cashPart)) : null,
          tendered: cashPart > 0 ? input.tendered ?? null : null };
      } else if (input.offline) {
        // AUD-013: venda offline — não se recusa por valor entregue (já aconteceu), mas o
        // troco é sempre o do servidor, nunca o que o posto mandou.
        if ((input.paymentType ?? 'CASH') === 'CASH') {
          input = { ...input, changeGiven: input.tendered != null ? Math.max(0, round2(input.tendered - totals.grossTotal)) : null };
        } else {
          input = { ...input, tendered: null, changeGiven: null };
        }
      } else {
        if ((input.paymentType ?? 'CASH') === 'CASH') {
          if (input.tendered != null) {
            if (input.tendered < totals.grossTotal - 1) {
              throw new BadRequestException(`Valor entregue (${input.tendered}) inferior ao total (${totals.grossTotal}).`);
            }
            input = { ...input, changeGiven: Math.max(0, round2(input.tendered - totals.grossTotal)) };
          }
        } else {
          input = { ...input, tendered: null, changeGiven: null };
        }
      }

      // 3. Aloca numeração + hash anterior, bloqueando a série fiscal.
      // Facturação Electrónica: com série AGT autorizada, o documento numera-se nessa série.
      const series = agtSeries ?? input.series;
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO fiscal_series (doc_type, series, year, last_sequence, last_hash)
                   VALUES (${input.docType}, ${series}, ${year}, 0, ${GENESIS_HASH})
                   ON CONFLICT (doc_type, series, year) DO NOTHING`,
      );
      const serieRows = await tx.$queryRaw<
        { last_sequence: number; last_hash: string }[]
      >(
        Prisma.sql`SELECT last_sequence, last_hash FROM fiscal_series
                   WHERE doc_type = ${input.docType} AND series = ${series} AND year = ${year}
                   FOR UPDATE`,
      );
      let sequence = serieRows[0].last_sequence + 1;
      const fmt = (n: number) => (agtSeries
        ? formatFeDocumentNo(input.docType, agtSeries, n)
        : formatDocumentNumber({ type: input.docType, series: input.series, year, sequence: n }));
      // Número já ocupado por uma fatura que SUBIU de um posto local antigo (que
      // numerava na mesma série): salta-o em vez de recusar a venda com
      // "duplicado". Postos atuais têm série própria e isto nunca acontece.
      for (let i = 0; i < 1000; i++) {
        const ocupado = await tx.$queryRaw<{ x: number }[]>(
          Prisma.sql`SELECT 1 AS x FROM invoices WHERE number = ${fmt(sequence)} LIMIT 1`,
        );
        if (ocupado.length === 0) break;
        sequence += 1;
      }
      const number = fmt(sequence);

      // 4. Datas (ao segundo, formato AGT) e assinatura/cadeia (Modelo 8).
      const now = new Date(Math.floor(Date.now() / 1000) * 1000);
      // Viragem do ano entre a escolha da série (ano N) e este instante (ano N+1):
      // sairia "FT A2026/…" com data de 2027. Recusa-se (o posto repete a venda).
      if (luandaYear(now) !== year) throw new ServiceUnavailableException('Mudança de ano fiscal: repita a operação.');
      const invoiceDate = luandaDate(now);
      const systemEntryDate = luandaDateTime(now);
      const docHeader = { invoiceDate, systemEntryDate, number, totals };
      const chain = await this.signAndChain(schema, tx, docHeader, serieRows[0].last_hash, platformKey, platformSigner);
      const { hash, signable, signature, signatureKeyVersion } = chain;
      const previousHash = chain.previousHash;

      // 5. Cliente (NIF + nome) opcional — override explícito tem prioridade.
      let customerTaxId: string | null = input.customerTaxId ?? null;
      let customerName: string | null = null;
      if (input.customerId) {
        const cust = await tx.$queryRaw<{ tax_id: string | null; name: string | null }[]>(
          Prisma.sql`SELECT tax_id, name FROM customers WHERE id = ${input.customerId}::uuid LIMIT 1`,
        );
        if (!customerTaxId) customerTaxId = cust[0]?.tax_id ?? null;
        customerName = cust[0]?.name ?? null;
      }
      // NIF do adquirente: só letras e algarismos (5–20). Aceitava espaços, símbolos
      // ou "12" — a AGT recusa o documento e o SAF-T fica com um NIF inválido.
      if (customerTaxId != null) {
        customerTaxId = customerTaxId.trim().toUpperCase() || null;
        if (customerTaxId && !/^[A-Z0-9]{5,20}$/.test(customerTaxId)) {
          throw new BadRequestException(`NIF do cliente inválido: "${customerTaxId}".`);
        }
      }

      // 6. Persiste documento + linhas, avança a série e baixa stock.
      await tx.$executeRaw(
        Prisma.sql`UPDATE fiscal_series
                   SET last_sequence = ${sequence}, last_hash = ${hash}
                   WHERE doc_type = ${input.docType} AND series = ${series} AND year = ${year}`,
      );

      // Loja onde a venda ocorre (a do operador; senão a loja principal). A
      // factura fica associada a esta loja.
      const warehouseId = input.storeId || (await StockService.resolveDefaultWarehouse(tx));
      const defStoreId = await StockService.resolveDefaultWarehouse(tx);

      /**
       * Resolve, por produto, DE ONDE sai o stock:
       *  - shared_stock = TRUE  → pool central (loja principal); valida pelo global.
       *  - shared_stock = FALSE → loja do operador (a do JWT); valida por essa loja.
       */
      const resolveLine = (p: ProductForEmission) => {
        const shared = !!p.shared_stock;
        const store = shared ? defStoreId : (input.storeId || defStoreId);
        return { shared, store };
      };

      // ── Validação de stock e validade ANTES de emitir ─────────────
      // A venda é bloqueada se não houver stock suficiente ou se o produto só
      // tiver lotes expirados. Toda a transacção é revertida (nada é gravado).
      const today = luandaDate();
      // "Permitir vender produtos sem stock" (Configurações → Stock): a falta de
      // stock deixa de bloquear e o saldo pode ficar negativo. A validade continua.
      const noStockOk = await sellWithoutStock(tx);
      // Venda feita SEM REDE: já aconteceu — não se valida stock nem validade aqui.
      for (const line of jaSaiu ? [] : lines) {
        const product = byCode.get(line.productCode);
        if (!product) continue; // linha livre (serviço/estadia) — sem stock
        if (product.track_stock === false) continue; // "Controlar stock: Não" — vende sempre
        // Prato com ficha técnica — REGRA DA PRATELEIRA ("vende-se primeiro o
        // que está feito"): se há stock PRODUZIDO suficiente (fornada da
        // padaria/pastelaria), vende do stock do produto e cai na validação
        // normal abaixo. Sem stock produzido → SOB ENCOMENDA: valida os
        // INGREDIENTES (qtd da receita × qtd vendida), como sempre.
        const recipe = recipeByProduct.get(product.id);
        const shelfSale = !!(recipe && recipe.length) && Number(product.stock_qty) >= line.quantity;
        if (recipe && recipe.length && !shelfSale) {
          for (const ing of recipe) {
            const need = ing.quantity * line.quantity;
            const ir = await tx.$queryRaw<{ stock_qty: string }[]>(Prisma.sql`SELECT stock_qty FROM products WHERE id = ${ing.ingredientId}::uuid`);
            const have = ir[0] ? Number(ir[0].stock_qty) : 0;
            if (have < need && !noStockOk) {
              throw new BadRequestException(`Ingrediente insuficiente para "${line.description}": ${ing.name} (disponível ${have}, necessário ${need}).`);
            }
          }
          continue;
        }
        const { shared, store: lineStore } = resolveLine(product);
        // Stock disponível: partilhado → global; por loja → saldo da loja (0 se sem linha).
        let available: number;
        if (shared || !lineStore) {
          const pr = await tx.$queryRaw<{ stock_qty: string }[]>(
            Prisma.sql`SELECT stock_qty FROM products WHERE id = ${product.id}::uuid`,
          );
          available = pr[0] ? Number(pr[0].stock_qty) : 0;
        } else {
          const si = await tx.$queryRaw<{ quantity: string }[]>(
            Prisma.sql`SELECT quantity FROM stock_items
                       WHERE product_id = ${product.id}::uuid AND warehouse_id = ${lineStore}::uuid`,
          );
          available = si[0] ? Number(si[0].quantity) : 0;
        }
        if (available < line.quantity && !noStockOk) {
          throw new BadRequestException(
            `Stock insuficiente para "${line.description}": disponível ${available}, pedido ${line.quantity}.`,
          );
        }
        // Validade: se o produto é gerido por lotes e só tem lotes expirados, bloqueia.
        // (Só consulta se a tabela de lotes existir — tenants antigos podem não a ter.)
        const batch = hasBatches ? await tx.$queryRaw<{ total: string; valid: string; expired: string }[]>(
          Prisma.sql`SELECT COALESCE(SUM(quantity),0) AS total,
                            COALESCE(SUM(quantity) FILTER (WHERE expiry_date IS NULL OR expiry_date >= ${today}::date),0) AS valid,
                            COALESCE(SUM(quantity) FILTER (WHERE expiry_date < ${today}::date),0) AS expired
                     FROM product_batches WHERE product_id = ${product.id}::uuid
                       AND (${lineStore}::uuid IS NULL OR warehouse_id = ${lineStore}::uuid)`,
        ) : [];
        if (batch[0] && Number(batch[0].total) > 0 && Number(batch[0].valid) <= 0) {
          throw new BadRequestException(
            `"${line.description}" está expirado (sem lotes válidos). Venda bloqueada.`,
          );
        }
        // As unidades de lotes CADUCADOS continuam no saldo até serem abatidas (baixa):
        // não podem ser vendidas. Antes só se bloqueava quando NÃO havia nenhuma válida
        // (10 válidas + 100 caducadas → vendia 50).
        if (batch[0] && !noStockOk && available - Number(batch[0].expired) < line.quantity) {
          throw new BadRequestException(
            `"${line.description}": só ${Math.max(0, available - Number(batch[0].expired))} unidade(s) dentro da validade (pedido ${line.quantity}). Abata os lotes caducados.`,
          );
        }
      }

      // Estado do documento (DP 71/25): pagamento imediato (numerário/cartão/etc.) →
      // PAID (fatura-recibo); venda a CRÉDITO fica ISSUED (passa a PAID ao liquidar).
      const docState = input.paymentType === 'CREDIT' ? 'ISSUED' : 'PAID';
      const invRows = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`INSERT INTO invoices
            (number, doc_type, series, year, sequence, invoice_date, operation_date, system_entry_date, store_id,
             cashier_id, customer_id, customer_tax_id, customer_name,
             net_total, iva_total, gross_total, signable_string, previous_hash, hash,
            signature, signature_key_version, doc_state, client_op_id, fiscal_engine)
          VALUES (${number}, ${input.docType}, ${series}, ${year}, ${sequence},
                  ${invoiceDate}::date, ${input.operationDate ?? null}::date, ${systemEntryDate}::timestamptz, ${warehouseId ?? null}::uuid,
                  ${input.cashierId ?? null}::uuid, ${input.customerId ?? null}::uuid, ${customerTaxId}, ${customerName},
                  ${totals.netTotal}, ${totals.ivaTotal}, ${totals.grossTotal},
                  ${signable}, ${previousHash}, ${hash}, ${signature}, ${signatureKeyVersion}, ${docState},
                  ${input.clientOpId ?? null}::uuid, ${external ? 'VENDUS' : 'LPS'})
          RETURNING id`,
      );
      const invoiceId = invRows[0].id;

      // Mesa ou pedido de balcão pago por esta venda: fecha aqui, ligado à fatura. Cobrar duas vezes o mesmo pedido é recusado;
      // a venda feita sem rede já aconteceu e fica registada na mesma.
      if (input.restaurantOrderId) {
        const vendido = new Map<string, number>(); for (const l of lines) if (l.productCode) vendido.set(l.productCode, (vendido.get(l.productCode) ?? 0) + l.quantity);
        const pedido = await tx.$queryRaw<{ code: string; nome: string; q: number }[]>(
          Prisma.sql`SELECT product_code AS code, MIN(description) AS nome, SUM(quantity)::float8 AS q FROM restaurant_order_items WHERE order_id = ${input.restaurantOrderId}::uuid GROUP BY 1`);
        const falta = pedido.filter((p) => (vendido.get(p.code) ?? 0) < p.q - 0.0005);
        if (falta.length && !input.offline) {
          throw new BadRequestException(`Esta venda não leva tudo o que foi pedido: falta ${falta.map((f) => f.nome).join(', ')}. Cobre o pedido completo ou retire o artigo no painel, em Restauração.`);
        }
        const fechou = await tx.$executeRaw(
          Prisma.sql`UPDATE restaurant_orders SET status = 'CLOSED', invoice_id = ${invoiceId}::uuid, closed_at = now(), billing_at = NULL
                     WHERE id = ${input.restaurantOrderId}::uuid AND status = 'OPEN' AND invoice_id IS NULL`,
        );
        if (!fechou && !input.offline) throw new ConflictException('Este pedido já foi cobrado ou cancelado.');
      }

      // Stock partilhado: se a loja do operador não tiver o produto, a saída
      // sai do stock da loja principal (entrada feita com "Todas as lojas").
      // defStoreId já resolvido acima (na validação de stock).

      let lineNumber = 0;
      const offlineNegative: { productId: string; name: string; storeId: string; quantity: number; balanceAfter: number }[] = [];
      for (const line of lines) {
        lineNumber += 1;
        const product = byCode.get(line.productCode);
        // Linha LIVRE (serviço/estadia): sem produto, sem stock, custo 0.
        if (!product) {
          await tx.$executeRaw(
            Prisma.sql`INSERT INTO invoice_items
                (invoice_id, line_number, product_id, product_code, description, quantity,
                 unit_price, iva_code, iva_rate, discount_rate, net_amount, iva_amount, gross_amount,
                 unit_cost, exemption_reason, exemption_code)
              VALUES (${invoiceId}::uuid, ${lineNumber}, ${null}::uuid, ${'NS'},
                      ${line.description}, ${line.quantity}, ${line.unitPrice}, ${line.ivaCode},
                      ${line.ivaRate}, ${line.discountRate ?? 0}, ${line.netAmount},
                      ${line.ivaAmount}, ${line.grossAmount}, ${0},
                      ${line.exemptionReason ?? null}, ${line.exemptionCode ?? null})`,
          );
          continue;
        }
        const recipe = recipeByProduct.get(product.id);
        const { shared, store: lineStore } = resolveLine(product);
        await tx.$executeRaw(
          Prisma.sql`INSERT INTO invoice_items
              (invoice_id, line_number, product_id, product_code, description, quantity,
               unit_price, iva_code, iva_rate, discount_rate, net_amount, iva_amount, gross_amount,
               unit_cost, exemption_reason, exemption_code)
            VALUES (${invoiceId}::uuid, ${lineNumber}, ${product.id}::uuid, ${line.productCode},
                    ${line.description}, ${line.quantity}, ${line.unitPrice}, ${line.ivaCode},
                    ${line.ivaRate}, ${line.discountRate ?? 0}, ${line.netAmount},
                    ${line.ivaAmount}, ${line.grossAmount}, ${Number(product.cost_price ?? 0)},
                    ${line.exemptionReason ?? null}, ${line.exemptionCode ?? null})`,
        );
        // Prato com ficha técnica — REGRA DA PRATELEIRA (espelho da validação):
        // com stock PRODUZIDO suficiente (fornada), baixa o PRODUTO no fluxo
        // normal abaixo (a fornada já consumiu os ingredientes — baixá-los aqui
        // outra vez seria dupla contagem). Sem stock produzido → SOB ENCOMENDA:
        // baixa os INGREDIENTES (não o prato), como sempre. O custo (unit_cost
        // acima) já é o custo da receita (cost_price do prato).
        // "Controlar stock: Não" (serviço): sem movimento de stock.
        if (product.track_stock === false) continue;
        const entrada = input.lines[lineNumber - 1];
        if ('productCode' in entrada && entrada.productCode && entrada.stockDone) continue;
        const shelfSale = !!(recipe && recipe.length) && Number(product.stock_qty) >= line.quantity;
        if (recipe && recipe.length && !shelfSale) {
          for (const ing of recipe) {
            const store = ing.sharedStock ? defStoreId : (input.storeId || defStoreId);
            if (store) {
              await StockService.applyMovement(tx, {
                productId: ing.ingredientId, warehouseId: store, type: 'OUT',
                quantity: -(ing.quantity * line.quantity), reference: number, referenceId: invoiceId,
                createdBy: input.cashierId ?? null, allowNegative: true,
              });
              if (hasBatches) await this.consumeBatchesFefo(tx, ing.ingredientId, store, ing.quantity * line.quantity, luandaDate());
            } else {
              await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = stock_qty - ${ing.quantity * line.quantity}, updated_at = now() WHERE id = ${ing.ingredientId}::uuid`);
            }
          }
          continue;
        }
        if (lineStore) {
          // Saída de stock pela venda. applyMovement também actualiza o espelho
          // global products.stock_qty. Stock partilhado: o pool central pode ficar
          // negativo (allowNegative) — representa stock localizado noutra loja; o
          // global já foi validado. Stock por loja: bloqueia (já validado acima).
          const balanceAfter = await StockService.applyMovement(tx, {
            productId: product.id,
            warehouseId: lineStore,
            type: 'OUT',
            quantity: -line.quantity,
            reference: number,
            referenceId: invoiceId,
            createdBy: input.cashierId ?? null,
            allowNegative: shared || jaSaiu || noStockOk,
          });
          // AUD-002: a venda offline não pode ser recusada (já foi feita ao cliente),
          // mas uma venda sem stock que a cobrisse (saldo negativo depois dela) vai
          // para o gerente rever. De propósito também quando o saldo JÁ era negativo:
          // essa venda também não tinha stock. O alerta agrupa por operador (sem ruído).
          if (input.offline === true && !shared && !noStockOk && balanceAfter < 0) {
            offlineNegative.push({ productId: product.id, name: product.name, storeId: lineStore,
              quantity: line.quantity, balanceAfter });
          }
          // FEFO: a venda consome os lotes VÁLIDOS da loja por validade mais próxima,
          // para os lotes refletirem o que está na prateleira (antes nunca baixavam).
          if (hasBatches) await this.consumeBatchesFefo(tx, product.id, lineStore, line.quantity, luandaDate());
        } else {
          await tx.$executeRaw(
            Prisma.sql`UPDATE products SET stock_qty = stock_qty - ${line.quantity}, updated_at = now()
                       WHERE id = ${product.id}::uuid`,
          );
        }
      }

      let shiftFound = false;
      // Movimento de caixa: se o caixa tiver um turno aberto, regista a venda
      // no turno (com tipo de pagamento, dinheiro entregue e troco). Best-effort
      // dentro da tx — não bloqueia a emissão se não houver turno.
      if (input.cashierId) {
        // FOR SHARE: o fecho do turno (FOR UPDATE) espera que esta venda termine, ou
        // esta venda espera pelo fecho e já não vê o turno. Sem o bloqueio, o fecho
        // somava os movimentos e esta venda entrava depois num turno já fechado.
        const turnos = input.shiftUserIds?.length ? input.shiftUserIds : [input.cashierId];
        let open: { id: string }[] = [];
        for (const de of turnos) {
          open = await tx.$queryRaw<{ id: string }[]>(
            Prisma.sql`SELECT id FROM cash_sessions
                     WHERE status = 'OPEN' AND opened_by = ${de}::uuid ${de === (input.syncedBy?.id ?? input.cashierId) ? Prisma.empty : Prisma.sql`AND ${sameTill(input.deviceKey)}`}
                     ORDER BY opened_at DESC LIMIT 1 FOR SHARE`,
          );
          if (open[0]) break;
        }
        shiftFound = !!open[0];
        // Faturação fora do POS (OS/consulta/reserva no painel): o gestor não tem
        // turno próprio → regista na caixa ABERTA da loja para o dinheiro entrar
        // no Caixa. Só quando explicitamente permitido (nunca afeta o POS).
        if (!open[0] && input.allowAnyOpenSession) {
          // Só a caixa da MESMA loja: antes o dinheiro de uma loja podia entrar no turno de outra.
          open = await tx.$queryRaw<{ id: string }[]>(
            Prisma.sql`SELECT id FROM cash_sessions
                       WHERE status = 'OPEN' AND (${input.storeId ?? null}::uuid IS NULL OR store_id IS NULL OR store_id = ${input.storeId ?? null}::uuid)
                       ORDER BY (store_id IS NOT NULL) DESC, opened_at DESC LIMIT 1 FOR SHARE`,
          );
        }
        if (!open[0] && input.requireOpenSession && input.offline !== true) {
          throw new ConflictException(input.allowAnyOpenSession ? 'Nenhuma caixa aberta nesta loja: abra a caixa antes de receber em dinheiro.' : 'Caixa fechada: abra o turno antes de vender.');
        }
        if (open[0] && parcelas) {
          // Uma linha por meio de pagamento (o fecho conta numerário e TPA à parte).
          for (const p of parcelas) {
            await tx.$executeRaw(
              Prisma.sql`INSERT INTO cash_movements
                  (session_id, type, amount, payment_type, tendered, change_given, reference, reference_id, created_by)
                VALUES (${open[0].id}::uuid, 'SALE', ${p.amount}, ${p.type},
                        ${p.type === 'CASH' ? input.tendered ?? null : null}, ${p.type === 'CASH' ? input.changeGiven ?? null : null},
                        ${number}, ${invoiceId}::uuid, ${input.cashierId}::uuid)`,
            );
          }
        } else if (open[0]) {
          await tx.$executeRaw(
            Prisma.sql`INSERT INTO cash_movements
                (session_id, type, amount, payment_type, tendered, change_given, reference, reference_id, created_by)
              VALUES (${open[0].id}::uuid, 'SALE', ${totals.grossTotal},
                      ${input.paymentType ?? 'CASH'}, ${input.tendered ?? null}, ${input.changeGiven ?? null},
                      ${number}, ${invoiceId}::uuid, ${input.cashierId}::uuid)`,
          );
        }
      }

      // AUD-002: venda marcada offline. Não se recusa (o cliente já levou a mercadoria
      // e a fila da Caixa tem de esvaziar), mas o que o servidor não pôde validar fica
      // registado na auditoria e aparece como alerta ao gerente (/alerts):
      //  - venda sem turno aberto do operador → o dinheiro não entrou em nenhum fecho;
      //  - stock que ficou negativo por causa da venda.
      if (input.offline === true) {
        // Sem operador identificado também conta como «sem turno» (é o caso mais suspeito).
        if (!shiftFound && !input.allowAnyOpenSession) {
          await this.audit.recordInTx(tx, {
            actorId: input.cashierId ?? null, actorName: input.cashierName ?? null,
            action: 'OFFLINE_SALE_NO_SHIFT', entity: 'invoice', entityId: invoiceId,
            details: { number, grossTotal: totals.grossTotal, paymentType: input.paymentType ?? 'CASH' },
          });
        }
        if (offlineNegative.length) {
          await this.audit.recordInTx(tx, {
            actorId: input.cashierId ?? null, actorName: input.cashierName ?? null,
            action: 'OFFLINE_NEGATIVE_STOCK', entity: 'invoice', entityId: invoiceId,
            details: { number, lines: offlineNegative },
          });
        }
      }

      // Venda a crédito (fiado): cria a conta a receber em nome do cliente.
      // O movimento de caixa acima fica com payment_type='CREDIT', por isso NÃO
      // conta como numerário no fecho do turno (o dinheiro entra ao liquidar).
      if (input.paymentType === 'CREDIT' && input.customerId) {
        const due = (input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate))
          ? input.dueDate
          : luandaDate(now.getTime() + 30 * 86400000);
        const recRows = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`INSERT INTO receivables
              (customer_id, customer_name, invoice_id, invoice_number,
               original_amount, paid_amount, due_date, status, created_by, created_by_name)
            VALUES (${input.customerId}::uuid, ${customerName}, ${invoiceId}::uuid, ${number},
                    ${totals.grossTotal}, 0, ${due}::date, 'OPEN',
                    ${input.cashierId ?? null}::uuid, ${input.cashierName ?? null})
            RETURNING id`,
        );
        await this.audit.recordInTx(tx, {
          actorId: input.cashierId ?? null, actorName: input.cashierName ?? null,
          action: 'RECEIVABLE_CREATED', entity: 'receivable', entityId: recRows[0].id,
          details: { invoiceNumber: number, customer: customerName, amount: totals.grossTotal, dueDate: due },
        });
      }

      await input.onIssued?.(tx, { id: invoiceId, number });

      // Auditoria do tenant (venda emitida) — na MESMA transacção.
      await this.audit.recordInTx(tx, {
        actorId: input.cashierId ?? null,
        actorName: input.cashierName ?? null,
        action: 'SALE_EMITTED',
        entity: 'invoice',
        entityId: invoiceId,
        details: {
          number,
          grossTotal: totals.grossTotal,
          ivaTotal: totals.ivaTotal,
          paymentType: input.paymentType ?? 'CASH',
          items: lines.length,
          ...sentBy(input),
          ...(rxNames.length ? { prescriptionRef: input.prescriptionRef?.trim(), prescriptionItems: rxNames } : {}),
        },
      });

      return {
        id: invoiceId,
        number,
        hash,
        previousHash,
        netTotal: totals.netTotal,
        ivaTotal: totals.ivaTotal,
        grossTotal: totals.grossTotal,
        feQr: !!agtSeries,
      };
    });

    // Notifica os dashboards em tempo real (best-effort, fora da transacção).
    this.realtime.publish(schema, 'sale.emitted', {
      number: result.number,
      grossTotal: result.grossTotal,
      ivaTotal: result.ivaTotal,
      at: new Date().toISOString(),
    });

    return result;
  }

  /**
   * Quem vendeu, numa venda sem rede que sobe com a sessão de outra pessoa. O nome vem da caixa, por isso:
   *  • só vale quem é desta empresa, pode usar a caixa e é da mesma loja de quem envia; senão a venda fica em nome de
   *    quem a enviou e a auditoria guarda o nome recusado;
   *  • não dá permissões: tudo o que precisa de autorização continua a ser visto pela sessão que envia;
   *  • o dinheiro só entra no turno de outra pessoa se foi aberto nesta mesma caixa (`sameTill`);
   *  • a auditoria guarda sempre quem enviou.
   * Sem indicação (ou versão antiga da caixa) é quem a enviou, como sempre foi.
   */
  async offlineSeller(schema: string, user: JwtPayload, from: { operatorId?: unknown; shiftOperatorId?: unknown; deviceKey?: unknown }): Promise<OfflineSeller> {
    const id = (v: unknown) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
    const deviceKey = typeof from.deviceKey === 'string' ? from.deviceKey.trim() || null : null, name = user.name ?? user.email;
    const seller = id(from.operatorId), owner = id(from.shiftOperatorId), others = [...new Set([seller, owner])].filter((x): x is string => !!x && x !== user.sub);
    const mine: OfflineSeller = { cashierId: user.sub, cashierName: name, storeId: user.storeId ?? null, shiftUserIds: [user.sub], syncedBy: null, said: null, deviceKey };
    if (!others.length) return mine;
    const people = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string | null; email: string; role: string; store_id: string | null }[]>(Prisma.sql`
      SELECT id::text AS id, name, email, role, store_id::text AS store_id FROM users WHERE id IN (${Prisma.join(others.map((x) => Prisma.sql`${x}::uuid`))})`));
    const here = storeScopeOf(user), colleague = (x: string | null) => {
      const u = people.find((p) => p.id === x), there = u && storeScopeOf({ role: u.role, storeId: u.store_id ?? undefined } as unknown as JwtPayload);
      return u && roleHasAtLeast(u.role as Role, Role.CASHIER) && !(here && there && here !== there) ? u : null;
    };
    const shift = colleague(owner)?.id, order = (first: string) => [...new Set([first, ...(shift ? [shift] : []), user.sub])];
    if (!seller || seller === user.sub) return { ...mine, shiftUserIds: order(user.sub) };
    // Nome recusado: nem a venda nem o dinheiro vão para mais ninguém.
    const u = colleague(seller), no = people.find((p) => p.id === seller);
    if (!u) return { ...mine, said: no ? no.name || no.email : seller };
    return { cashierId: u.id, cashierName: u.name || u.email, storeId: u.store_id ?? mine.storeId, shiftUserIds: order(u.id), syncedBy: { id: user.sub, name }, said: null, deviceKey };
  }

  /**
   * Recupera o documento que uma operação do posto já emitiu.
   *
   * Existe para o caso em que a resposta se perdeu no caminho: o posto reenvia a
   * mesma venda, o índice único recusa a segunda gravação e devolvemos ESTA —
   * a original — para o recibo sair com o número fiscal verdadeiro. Devolve a
   * mesma forma que `emit`, senão quem imprime o recibo partia.
   */
  async findByClientOpId(schema: string, clientOpId: string): Promise<EmittedInvoice | null> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{
        id: string; number: string; hash: string; previous_hash: string | null; series: string;
        net_total: string; iva_total: string; gross_total: string;
      }[]>(
        Prisma.sql`SELECT id, number, hash, previous_hash, series, net_total, iva_total, gross_total
                     FROM invoices WHERE client_op_id = ${clientOpId}::uuid`,
      ),
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      number: r.number,
      hash: r.hash,
      previousHash: r.previous_hash ?? '',
      netTotal: Number(r.net_total),
      ivaTotal: Number(r.iva_total),
      grossTotal: Number(r.gross_total),
      feQr: await this.einvoice.isFeSeries(schema, r.series),
    } as EmittedInvoice;
  }

  /**
   * Lista as vendas (facturas FT/FS) num período, com os produtos vendidos,
   * operador, total e estado. Usado pelo histórico de vendas da caixa, com
   * possibilidade de filtrar por datas e cancelar.
   */
  async listSales(
    schema: string,
    filters: { from?: string; to?: string; storeId?: string } = {},
  ): Promise<Array<Record<string, unknown>>> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const conds: Prisma.Sql[] = [Prisma.sql`i.doc_type IN ('FT','FS')`];
      // MULTI-LOJA: um funcionário de UMA loja só vê as vendas da SUA loja (as
      // antigas sem loja contam como da loja principal). Direção: todas.
      if (filters.storeId) conds.push(sqlDaLoja(filters.storeId));
      if (filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)) conds.push(Prisma.sql`i.system_entry_date >= ${filters.from}::date`);
      if (filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to)) conds.push(Prisma.sql`i.system_entry_date < (${filters.to}::date + 1)`);
      const where = Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}`;
      return tx.$queryRaw<Array<Record<string, unknown>>>(
        Prisma.sql`
          SELECT i.id, i.number, i.doc_type, i.system_entry_date, i.gross_total, i.status, i.doc_state,
                 u.name AS cashier_name, COALESCE(i.customer_name, c.name) AS customer_name,
                 COALESCE((SELECT string_agg(ii.description || ' x' || rtrim(rtrim(ii.quantity::text, '0'), '.'), ', ')
                           FROM invoice_items ii WHERE ii.invoice_id = i.id), '') AS items
          FROM invoices i
          LEFT JOIN users u ON u.id = i.cashier_id
          LEFT JOIN customers c ON c.id = i.customer_id
          ${where}
          ORDER BY i.system_entry_date DESC
          LIMIT 500`,
      );
    });
  }

  /**
   * Detalhe completo de um documento já emitido — para REIMPRESSÃO (2ª via) de
   * vendas/documentos de hoje ou de dias anteriores que não foram impressos.
   * Nada se altera; é uma cópia fiel do documento fiscal original.
   */
  async getSaleDetail(schema: string, id: string, storeId?: string): Promise<{
    invoice: { id: string; number: string; hash: string; previousHash: string; netTotal: number; ivaTotal: number; grossTotal: number; feQr?: boolean };
    docType: string; date: string; operationDate: string | null; status: string;
    customerName: string | null; cashierName: string | null;
    items: { productCode: string; description: string; quantity: number; unitPrice: number; total: number; returnedQuantity: number }[];
  }> {
    // `isFeSeries` usa outra ligação ao pool: corre depois da transacção, não lá dentro.
    let serie: string | null = null;
    const detalhe = await this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; number: string; doc_type: string; series: string; status: string; hash: string; previous_hash: string;
        net_total: string; iva_total: string; gross_total: string; system_entry_date: Date; operation_date: Date | null;
        customer_name: string | null; cashier_name: string | null;
      }[]>(
        Prisma.sql`SELECT i.id, i.number, i.doc_type, i.series, i.status, i.hash, i.previous_hash,
                          i.net_total, i.iva_total, i.gross_total, i.system_entry_date, i.operation_date,
                          -- 2.ª via = dados DA EMISSÃO (nome e NIF gravados na factura), não da ficha atual.
                          CASE WHEN NULLIF(trim(i.customer_tax_id), '') IS NOT NULL AND i.customer_tax_id <> '999999999'
                               THEN COALESCE(i.customer_name, c.name) || ' · NIF ' || trim(i.customer_tax_id)
                               ELSE COALESCE(i.customer_name, c.name) END AS customer_name,
                          u.name AS cashier_name
                   FROM invoices i
                   LEFT JOIN customers c ON c.id = i.customer_id
                   LEFT JOIN users u ON u.id = i.cashier_id
                   WHERE i.id = ${id}::uuid ${storeId ? Prisma.sql`AND ${sqlDaLoja(storeId)}` : Prisma.empty} LIMIT 1`,
      );
      const inv = rows[0];
      // Venda de outra loja: para um funcionário de loja é como se não existisse.
      if (!inv) throw new NotFoundException('Documento não encontrado.');
      const items = await tx.$queryRaw<{ product_code: string; description: string; quantity: string; gross_amount: string }[]>(
        Prisma.sql`SELECT product_code, description, quantity, gross_amount FROM invoice_items
                   WHERE invoice_id = ${id}::uuid ORDER BY line_number`,
      );
      // Quantidades já devolvidas por NC (por código), distribuídas pelas linhas
      // por ordem — o modal de cancelamento mostra/limita o REMANESCENTE.
      const returned = await this.returnedQtyByCode(tx, id);
      serie = inv.series;
      return {
        invoice: {
          id: inv.id, number: inv.number, hash: inv.hash, previousHash: inv.previous_hash,
          netTotal: Number(inv.net_total), ivaTotal: Number(inv.iva_total), grossTotal: Number(inv.gross_total),
          feQr: false,
        },
        docType: inv.doc_type, status: inv.status,
        date: inv.system_entry_date.toISOString(),
        operationDate: inv.operation_date ? inv.operation_date.toISOString().slice(0, 10) : null,
        customerName: inv.customer_name, cashierName: inv.cashier_name,
        items: items.map((it) => {
          const total = Number(it.gross_amount);
          const qty = Number(it.quantity);
          const done = returned.get(it.product_code) ?? 0;
          const take = Math.min(qty, Math.max(0, done));
          returned.set(it.product_code, done - take);
          return { productCode: it.product_code, description: it.description, quantity: qty, unitPrice: qty ? Math.round((total / qty) * 100) / 100 : total, total, returnedQuantity: take };
        }),
      };
    });
    detalhe.invoice.feQr = await this.einvoice.isFeSeries(schema, serie);
    return detalhe;
  }

  /** Abate `qty` dos lotes válidos (não caducados) do armazém, por validade mais próxima. */
  async consumeBatchesFefo(tx: Prisma.TransactionClient, productId: string, warehouseId: string, qty: number, today: string): Promise<void> {
    let remaining = qty;
    const lots = await tx.$queryRaw<{ id: string; quantity: string }[]>(Prisma.sql`
      SELECT id, quantity FROM product_batches
      WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date >= ${today}::date)
      ORDER BY expiry_date ASC NULLS LAST, created_at
      FOR UPDATE`);
    for (const lot of lots) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(lot.quantity));
      await tx.$executeRaw(Prisma.sql`UPDATE product_batches SET quantity = quantity - ${take} WHERE id = ${lot.id}::uuid`);
      remaining -= take;
    }
  }

  /**
   * Cancela uma venda emitindo uma NOTA DE CRÉDITO (NC) que a estorna: devolve
   * o stock, regista o estorno no caixa e na auditoria. A factura original NÃO
   * é apagada (princípio fiscal AGT — nada se apaga, tudo se estorna).
   */
  /**
   * Persiste a NOTA DE CRÉDITO como DOCUMENTO real (invoices + invoice_items),
   * ligada à fatura de origem. Sem isto a NC não entrava no SAF-T nem nos
   * relatórios. A cadeia de hash da série NC é mantida pelo chamador.
   */
  private async persistCreditNoteDoc(
    tx: Prisma.TransactionClient,
    nc: {
      number: string; series: string; year: number; sequence: number;
      invoiceDate: string; systemEntryDate: string; signable: string; previousHash: string; hash: string;
      signature?: string | null; signatureKeyVersion?: number | null;
      storeId: string | null; customerId: string | null; customerTaxId: string | null;
      sourceInvoiceId: string; net: number; iva: number; gross: number;
      /** Chave de idempotência do posto (ver `invoices_client_op_uidx`). */
      clientOpId?: string | null;
      fiscalEngine?: 'LPS' | 'VENDUS';
      lines: {
        product_id: string | null; product_code: string; description: string; quantity: number;
        unit_price: number; iva_code: string; iva_rate: number; discount_rate: number;
        net_amount: number; iva_amount: number; gross_amount: number; unit_cost: number;
        exemption_reason: string | null; exemption_code: string | null;
      }[];
    },
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`INSERT INTO invoices
          (number, doc_type, series, year, sequence, invoice_date, system_entry_date,
           store_id, customer_id, customer_tax_id, customer_name, net_total, iva_total, gross_total,
           signable_string, previous_hash, hash, signature, signature_key_version, status, source_invoice_id, client_op_id, fiscal_engine)
        VALUES (${nc.number}, ${DocumentType.NC}, ${nc.series}, ${nc.year}, ${nc.sequence},
                ${nc.invoiceDate}::date, ${nc.systemEntryDate}::timestamptz,
                ${nc.storeId}::uuid, ${nc.customerId}::uuid, ${nc.customerTaxId},
                (SELECT customer_name FROM invoices WHERE id = ${nc.sourceInvoiceId}::uuid),
                ${nc.net}, ${nc.iva}, ${nc.gross}, ${nc.signable}, ${nc.previousHash}, ${nc.hash}, ${nc.signature ?? null}, ${nc.signatureKeyVersion ?? null},
                'N', ${nc.sourceInvoiceId}::uuid, ${nc.clientOpId ?? null}::uuid, ${nc.fiscalEngine ?? 'LPS'})
        RETURNING id`,
    );
    const ncId = rows[0].id;
    let ln = 0;
    for (const l of nc.lines) {
      ln += 1;
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO invoice_items
            (invoice_id, line_number, product_id, product_code, description, quantity,
             unit_price, iva_code, iva_rate, discount_rate, net_amount, iva_amount, gross_amount,
             unit_cost, exemption_reason, exemption_code)
          VALUES (${ncId}::uuid, ${ln}, ${l.product_id}::uuid, ${l.product_code}, ${l.description}, ${l.quantity},
                  ${l.unit_price}, ${l.iva_code}, ${l.iva_rate}, ${l.discount_rate}, ${l.net_amount},
                  ${l.iva_amount}, ${l.gross_amount}, ${l.unit_cost}, ${l.exemption_reason}, ${l.exemption_code})`,
      );
    }
    return ncId;
  }

  /**
   * Quantidades JÁ devolvidas por notas de crédito anteriores desta fatura,
   * agregadas por código de produto. Impede devolver/creditar duas vezes o
   * mesmo artigo (integridade fiscal: NC nunca excede o vendido).
   */
  private async returnedQtyByCode(
    tx: Prisma.TransactionClient,
    invoiceId: string,
  ): Promise<Map<string, number>> {
    const rows = await tx.$queryRaw<{ product_code: string; qty: string }[]>(
      Prisma.sql`SELECT ii.product_code, COALESCE(SUM(ii.quantity),0) AS qty
                 FROM invoices nc JOIN invoice_items ii ON ii.invoice_id = nc.id
                 WHERE nc.doc_type = 'NC' AND nc.source_invoice_id = ${invoiceId}::uuid
                 GROUP BY ii.product_code`,
    );
    return new Map(rows.map((r) => [r.product_code, Number(r.qty)]));
  }

  /**
   * Receitas (ficha técnica) dos produtos indicados — o estorno de stock de um
   * PRATO devolve os INGREDIENTES (a venda baixou-os a eles, não ao prato).
   * Guarda to_regclass para tenants antigos sem a tabela (mesmo padrão do emit).
   */
  private async loadRecipes(
    tx: Prisma.TransactionClient,
    productIds: string[],
  ): Promise<Map<string, { ingredientId: string; quantity: number; sharedStock: boolean }[]>> {
    const map = new Map<string, { ingredientId: string; quantity: number; sharedStock: boolean }[]>();
    if (!productIds.length) return map;
    const reg = await tx.$queryRaw<{ r: string | null }[]>(
      Prisma.sql`SELECT to_regclass('product_recipes')::text AS r`,
    );
    if (!reg[0]?.r) return map;
    // Quebra/desperdício (espelho EXATO da emissão): coluna pode não existir
    // em tenants antigos — verificar antes de ler (senão o estorno rebentava).
    const wasteCol = await tx.$queryRaw<{ n: number }[]>(
      Prisma.sql`SELECT COUNT(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_recipes') AND attname = 'waste_pct' AND NOT attisdropped`,
    );
    const wasteExpr = (wasteCol[0]?.n ?? 0) > 0 ? Prisma.sql`r.waste_pct` : Prisma.sql`0`;
    const effQty = (q: string | number, w: string | number | null | undefined) =>
      Number(q) * (1 + (Number(w) || 0) / 100);
    const rows = await tx.$queryRaw<{ product_id: string; ingredient_id: string; quantity: string; waste_pct: string | null; shared_stock: boolean | null }[]>(
      Prisma.sql`SELECT r.product_id, r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct, p.shared_stock
                 FROM product_recipes r JOIN products p ON p.id = r.ingredient_id
                 WHERE r.product_id = ANY(ARRAY[${Prisma.join(productIds)}]::uuid[])`,
    );
    for (const r of rows) {
      const list = map.get(r.product_id) ?? [];
      list.push({ ingredientId: r.ingredient_id, quantity: effQty(r.quantity, r.waste_pct), sharedStock: !!r.shared_stock });
      map.set(r.product_id, list);
    }
    // COMBOS/MENUS (1 nível): espelho EXATO da emissão — componentes que são
    // pratos com receita própria são substituídos pelos seus ingredientes, para
    // o estorno devolver o que a venda realmente baixou (ver expansão no emit).
    if (rows.length) {
      const compIds = [...new Set(rows.map((r) => r.ingredient_id))];
      const subRows = await tx.$queryRaw<{ product_id: string; ingredient_id: string; quantity: string; waste_pct: string | null; shared_stock: boolean | null }[]>(
        Prisma.sql`SELECT r.product_id, r.ingredient_id, r.quantity, ${wasteExpr} AS waste_pct, p.shared_stock
                   FROM product_recipes r JOIN products p ON p.id = r.ingredient_id
                   WHERE r.product_id = ANY(ARRAY[${Prisma.join(compIds)}]::uuid[])`,
      );
      if (subRows.length) {
        const subByProduct = new Map<string, typeof subRows>();
        for (const s of subRows) {
          const l = subByProduct.get(s.product_id) ?? [];
          l.push(s); subByProduct.set(s.product_id, l);
        }
        for (const [pid, list] of map) {
          const expanded: typeof list = [];
          for (const comp of list) {
            const sub = subByProduct.get(comp.ingredientId);
            if (sub?.length) {
              for (const s of sub) {
                expanded.push({ ingredientId: s.ingredient_id, quantity: effQty(s.quantity, s.waste_pct) * comp.quantity, sharedStock: !!s.shared_stock });
              }
            } else {
              expanded.push(comp);
            }
          }
          map.set(pid, expanded);
        }
      }
    }
    return map;
  }

  /**
   * Devolve o stock de UMA linha estornada: produto normal → o próprio produto;
   * prato com ficha técnica → os INGREDIENTES (espelho exato do que a venda
   * baixou). Loja certa: partilhado → pool central; por loja → loja da venda.
   */
  private async restoreStock(
    tx: Prisma.TransactionClient,
    args: {
      productId: string; quantity: number; sharedStock: boolean;
      storeId: string | null; defWh: string | null;
      recipeMap: Map<string, { ingredientId: string; quantity: number; sharedStock: boolean }[]>;
      reference: string; referenceId: string; actorId: string | null;
    },
  ): Promise<void> {
    // "Controlar stock: Não": a venda não abateu stock, logo o estorno não o repõe.
    const tr = await tx.$queryRaw<{ t: boolean }[]>(
      Prisma.sql`SELECT COALESCE((to_jsonb(p) ->> 'track_stock')::boolean, TRUE) AS t FROM products p WHERE p.id = ${args.productId}::uuid`,
    );
    if (tr[0]?.t === false) return;
    const recipe = args.recipeMap.get(args.productId);
    // REGRA DA PRATELEIRA (espelho fiel): se a venda ORIGINAL baixou o PRÓPRIO
    // produto (fornada da padaria — há movimento OUT do produto nesta fatura),
    // o estorno repõe o PRODUTO, não os ingredientes. Sem esse movimento e com
    // receita → foi sob encomenda → repõe os INGREDIENTES (comportamento atual).
    let soldFromShelf = false;
    if (recipe && recipe.length) {
      const mv = await tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS n FROM stock_movements
                   WHERE reference_id = ${args.referenceId}::uuid
                     AND product_id = ${args.productId}::uuid AND type = 'OUT'`,
      );
      soldFromShelf = (mv[0]?.n ?? 0) > 0;
    }
    if (recipe && recipe.length && !soldFromShelf) {
      for (const ing of recipe) {
        const wh = ing.sharedStock ? args.defWh : (args.storeId || args.defWh);
        const qty = ing.quantity * args.quantity;
        if (wh) {
          await StockService.applyMovement(tx, {
            productId: ing.ingredientId, warehouseId: wh, type: 'IN', quantity: qty,
            reference: args.reference, referenceId: args.referenceId, createdBy: args.actorId,
            allowNegative: true,
          });
          await returnLots(tx, ing.ingredientId, wh, qty);
        } else {
          await tx.$executeRaw(
            Prisma.sql`UPDATE products SET stock_qty = stock_qty + ${qty}, updated_at = now() WHERE id = ${ing.ingredientId}::uuid`,
          );
        }
      }
      return;
    }
    const wh = args.sharedStock ? args.defWh : (args.storeId || args.defWh);
    if (wh) {
      await StockService.applyMovement(tx, {
        productId: args.productId, warehouseId: wh, type: 'IN', quantity: args.quantity,
        reference: args.reference, referenceId: args.referenceId, createdBy: args.actorId,
        allowNegative: true,
      });
      await returnLots(tx, args.productId, wh, args.quantity);
    } else {
      await tx.$executeRaw(
        Prisma.sql`UPDATE products SET stock_qty = stock_qty + ${args.quantity}, updated_at = now() WHERE id = ${args.productId}::uuid`,
      );
    }
  }

  /**
   * Estorno no CAIXA: prefere o turno (ainda ABERTO) onde a venda ORIGINAL foi
   * registada — é dessa gaveta que o dinheiro sai — e usa os MESMOS meios de
   * pagamento da venda (um estorno de CARTÃO não abate o numerário esperado;
   * uma venda mista devolve-se por parcelas: ver `splitRefund`).
   * Se esse turno já fechou, cai no turno aberto de quem cancela (comportamento
   * anterior). Sem turno aberto nenhum: fica só na NC + auditoria (como antes).
   */
  private async recordCashRefund(
    tx: Prisma.TransactionClient,
    invoiceId: string,
    actorId: string | null,
    amount: number,
    ncNumber: string,
    /** Valor adicional devolvido em NUMERÁRIO (crédito já pago pelo cliente). */
    opts?: { cashExtra?: number },
  ): Promise<MethodAmount[]> {
    const orig = await tx.$queryRaw<{ session_id: string; payment_type: string; status: string; amount: string }[]>(
      Prisma.sql`SELECT cm.session_id, COALESCE(cm.payment_type, 'CASH') AS payment_type, s.status, cm.amount
                 FROM cash_movements cm JOIN cash_sessions s ON s.id = cm.session_id
                 WHERE cm.reference_id = ${invoiceId}::uuid AND cm.type = 'SALE'
                 ORDER BY cm.created_at DESC, cm.amount DESC`,
    );
    const before = await tx.$queryRaw<{ payment_type: string; amount: string }[]>(
      Prisma.sql`SELECT COALESCE(payment_type, 'CASH') AS payment_type, SUM(amount) AS amount FROM cash_movements
                 WHERE reference_id = ${invoiceId}::uuid AND type = 'REFUND' GROUP BY 1`,
    );
    const parts = splitRefund(
      orig.map((o) => ({ type: o.payment_type, amount: Number(o.amount) })),
      before.map((b) => ({ type: b.payment_type, amount: Number(b.amount) })), amount);
    if (opts?.cashExtra && opts.cashExtra > 0) parts.push({ type: 'CASH', amount: opts.cashExtra });
    // Bloqueia o turno de origem enquanto o reembolso entra (ver venda: FOR SHARE);
    // se fechou entretanto, o reembolso vai para o turno aberto de quem o faz.
    if (orig[0]?.status === 'OPEN') {
      const still = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM cash_sessions WHERE id = ${orig[0].session_id}::uuid AND status = 'OPEN' FOR SHARE`,
      );
      if (!still[0]) orig[0].status = 'CLOSED';
    }
    let sessionId = orig[0]?.status === 'OPEN' ? orig[0].session_id : null;
    if (!sessionId && actorId) {
      const open = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM cash_sessions WHERE status = 'OPEN' AND opened_by = ${actorId}::uuid ORDER BY opened_at DESC LIMIT 1 FOR SHARE`,
      );
      sessionId = open[0]?.id ?? null;
    }
    if (!sessionId) return parts;
    for (const p of parts) {
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO cash_movements (session_id, type, amount, payment_type, reference, reference_id, created_by)
          VALUES (${sessionId}::uuid, 'REFUND', ${p.amount}, ${p.type}, ${ncNumber}, ${invoiceId}::uuid, ${actorId}::uuid)`,
      );
    }
    return parts;
  }

  /** Software que emitiu o documento (LPS ou VENDUS). */
  async invoiceEngine(schema: string, invoiceId: string): Promise<'LPS' | 'VENDUS'> {
    const r = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ e: string | null }[]>(
      Prisma.sql`SELECT COALESCE(to_jsonb(i) ->> 'fiscal_engine', 'LPS') AS e FROM invoices i WHERE id = ${invoiceId}::uuid`)).catch(() => []);
    return r[0]?.e === 'VENDUS' ? 'VENDUS' : 'LPS';
  }

  async cancelInvoice(
    schema: string,
    invoiceId: string,
    reason: string,
    actor: { id?: string | null; name?: string | null; storeId?: string | null; role?: string | null },
  ): Promise<{ creditNoteNumber: string; grossTotal: number; creditNoteId?: string; refunds?: MethodAmount[] }> {
    // Série AGT lida ANTES da transacção (usa outra ligação ao pool; dentro dela bloqueia sob carga).
    const year = luandaYear();
    // Venda emitida pelo Cegid Vendus: a NC fiscal também é do Vendus (aqui só o registo).
    const external = (await this.invoiceEngine(schema, invoiceId)) === 'VENDUS';
    const ncAgt = external ? null : await this.einvoice.seriesFor(schema, DocumentType.NC, year);
    const platformKey = external ? null : await this.requireSigningKey();
    const platformSigner = external ? null : await this.signing.getPlatformSigner();
    let creditNoteId: string | undefined;
    const result = await this.prisma.runInTenant(schema, async (tx) => {
      // 1. Carrega a factura + linhas (bloqueia).
      const invRows = await tx.$queryRaw<
        { id: string; number: string; status: string; gross_total: string; net_total: string; iva_total: string; customer_id: string | null; customer_tax_id: string | null; store_id: string | null; doc_type: string }[]
      >(
        Prisma.sql`SELECT id, number, status, gross_total, net_total, iva_total, customer_id, customer_tax_id, store_id, doc_type
                   FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`,
      );
      if (!invRows[0]) throw new BadRequestException('Factura não encontrada');
      const inv = invRows[0];
      assertOwnStore(actor, inv.store_id);
      if (inv.status === 'A') throw new BadRequestException('Esta venda já foi anulada.');
      // Venda a CRÉDITO com dinheiro já recebido: anular cancelava a dívida e o valor
      // pago ficava sem estorno nem saldo a favor do cliente (dinheiro "perdido").
      const regRec = await tx.$queryRaw<{ reg: string | null }[]>(Prisma.sql`SELECT to_regclass('receivables')::text AS reg`);
      if (regRec[0]?.reg) {
        const pago = await tx.$queryRaw<{ paid: string }[]>(Prisma.sql`
          SELECT COALESCE(SUM(paid_amount),0) AS paid FROM receivables WHERE invoice_id = ${invoiceId}::uuid AND status <> 'CANCELLED'`);
        if (Number(pago[0]?.paid ?? 0) > 0) {
          throw new BadRequestException(`Esta venda a crédito já tem ${Number(pago[0].paid).toFixed(2)} Kz recebidos. Estorne primeiro os recebimentos (ou faça uma devolução) antes de anular.`);
        }
      }
      // Só faturas se anulam. Anular uma NC repunha o stock e tirava o dinheiro da
      // gaveta OUTRA vez (e gerava uma NC sobre a NC).
      if (inv.doc_type !== 'FT' && inv.doc_type !== 'FS') {
        throw new BadRequestException('Só se anulam faturas — este documento não é uma venda.');
      }

      const items = await tx.$queryRaw<
        { product_id: string | null; product_code: string; description: string; quantity: string; shared_stock: boolean | null;
          unit_price: string; iva_code: string; iva_rate: string; discount_rate: string;
          net_amount: string; iva_amount: string; gross_amount: string; unit_cost: string;
          exemption_reason: string | null; exemption_code: string | null }[]
      >(
        Prisma.sql`SELECT ii.product_id, ii.product_code, ii.description, ii.quantity, p.shared_stock,
                          ii.unit_price, ii.iva_code, ii.iva_rate, ii.discount_rate,
                          ii.net_amount, ii.iva_amount, ii.gross_amount, ii.unit_cost,
                          ii.exemption_reason, ii.exemption_code
                   FROM invoice_items ii
                   LEFT JOIN products p ON p.id = ii.product_id
                   WHERE ii.invoice_id = ${invoiceId}::uuid ORDER BY ii.line_number`,
      );

      // 1b. Devoluções parciais anteriores: a anulação total só estorna o
      //     REMANESCENTE de cada linha — os artigos já devolvidos por NC parcial
      //     nunca são creditados/repostos DUAS vezes ("nem mais, nem menos").
      //     Sem NCs anteriores, o comportamento é EXATAMENTE o original.
      const returnedByCode = await this.returnedQtyByCode(tx, invoiceId);
      const hasPriorReturns = returnedByCode.size > 0;
      const lineRemaining = items.map((it) => {
        const qty = Number(it.quantity);
        if (!hasPriorReturns) return qty;
        const done = returnedByCode.get(it.product_code) ?? 0;
        const take = Math.min(qty, Math.max(0, done));
        returnedByCode.set(it.product_code, done - take);
        return round3(qty - take); // a peso há três casas: 0,625 kg não é 0,63
      });
      if (hasPriorReturns && lineRemaining.every((q) => q <= 0)) {
        throw new BadRequestException(
          'Todos os artigos desta venda já foram devolvidos por nota(s) de crédito — não há nada a anular.',
        );
      }
      const ncLines = items
        .map((it, idx) => {
          const qty = Number(it.quantity);
          const rem = lineRemaining[idx];
          const ratio = qty > 0 ? rem / qty : 0;
          const scale = (v: string) => (hasPriorReturns ? round2(Number(v) * ratio) : Number(v));
          const net = scale(it.net_amount), iva = scale(it.iva_amount);
          return {
            product_id: it.product_id, product_code: it.product_code, description: it.description,
            quantity: hasPriorReturns ? rem : qty,
            unit_price: Number(it.unit_price), iva_code: it.iva_code,
            iva_rate: Number(it.iva_rate), discount_rate: Number(it.discount_rate),
            net_amount: net, iva_amount: iva, gross_amount: hasPriorReturns ? round2(net + iva) : Number(it.gross_amount),
            unit_cost: Number(it.unit_cost), exemption_reason: it.exemption_reason, exemption_code: it.exemption_code,
          };
        })
        .filter((l) => (hasPriorReturns ? l.quantity > 0 : true));
      const ncNet = hasPriorReturns ? round2(ncLines.reduce((s, l) => s + l.net_amount, 0)) : Number(inv.net_total);
      const ncIva = hasPriorReturns ? round2(ncLines.reduce((s, l) => s + l.iva_amount, 0)) : Number(inv.iva_total);
      const ncGross = hasPriorReturns ? round2(ncLines.reduce((s, l) => s + l.gross_amount, 0)) : Number(inv.gross_total);

      // 2. Aloca número de NC na série própria (NC, mesma série/ano).
      const ncSeries = external ? 'VND' : ncAgt ?? localSeries() ?? 'A';
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO fiscal_series (doc_type, series, year, last_sequence, last_hash)
                   VALUES (${DocumentType.NC}, ${ncSeries}, ${year}, 0, ${GENESIS_HASH})
                   ON CONFLICT (doc_type, series, year) DO NOTHING`,
      );
      const serie = await tx.$queryRaw<{ last_sequence: number; last_hash: string }[]>(
        Prisma.sql`SELECT last_sequence, last_hash FROM fiscal_series
                   WHERE doc_type = ${DocumentType.NC} AND series = ${ncSeries} AND year = ${year} FOR UPDATE`,
      );
      const sequence = serie[0].last_sequence + 1;
      const ncNumber = ncAgt ? formatFeDocumentNo(DocumentType.NC, ncAgt, sequence) : formatDocumentNumber({ type: DocumentType.NC, series: ncSeries, year, sequence });
      const now = new Date(Math.floor(Date.now() / 1000) * 1000);
      if (luandaYear(now) !== year) throw new ServiceUnavailableException('Mudança de ano fiscal: repita a operação.');
      const docHeader = {
        invoiceDate: luandaDate(now),
        systemEntryDate: luandaDateTime(now),
        number: ncNumber,
        totals: { netTotal: ncNet, ivaTotal: ncIva, grossTotal: ncGross, byTaxCode: [] as never[] },
      };
      const ncChain = await this.signAndChain(schema, tx, docHeader, serie[0].last_hash, platformKey, platformSigner);
      const { hash, signable } = ncChain;
      const previousHash = ncChain.previousHash;
      await tx.$executeRaw(
        Prisma.sql`UPDATE fiscal_series SET last_sequence = ${sequence}, last_hash = ${hash}
                   WHERE doc_type = ${DocumentType.NC} AND series = ${ncSeries} AND year = ${year}`,
      );

      // 2b. Persiste a NC como DOCUMENTO (entra no SAF-T e nos relatórios), com
      //     todas as linhas da fatura original (anulação total).
      creditNoteId = await this.persistCreditNoteDoc(tx, {
        fiscalEngine: external ? 'VENDUS' : 'LPS',
        number: ncNumber, series: ncSeries, year, sequence,
        invoiceDate: docHeader.invoiceDate, systemEntryDate: docHeader.systemEntryDate,
        signable, previousHash, hash, signature: ncChain.signature, signatureKeyVersion: ncChain.signatureKeyVersion,
        storeId: inv.store_id, customerId: inv.customer_id, customerTaxId: inv.customer_tax_id,
        sourceInvoiceId: invoiceId,
        net: ncNet, iva: ncIva, gross: ncGross,
        lines: ncLines,
      });

      // 3. Marca a factura original como Anulada (status fiscal 'A' + estado ANNULLED).
      await tx.$executeRaw(
        Prisma.sql`UPDATE invoices SET status = 'A', doc_state = 'ANNULLED' WHERE id = ${invoiceId}::uuid`,
      );

      // 3b. Se era venda a CRÉDITO, anula a conta a receber (a dívida deixa de
      // existir). Guarda to_regclass p/ tenants antigos sem a tabela.
      const hasRec = await tx.$queryRaw<{ reg: string | null }[]>(
        Prisma.sql`SELECT to_regclass('receivables')::text AS reg`,
      );
      if (hasRec[0]?.reg) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE receivables SET status = 'CANCELLED'
                     WHERE invoice_id = ${invoiceId}::uuid AND status NOT IN ('PAID','CANCELLED')`,
        );
      }

      // 4. Devolve o stock do REMANESCENTE (movimento IN) à loja certa:
      //    partilhado → pool central; por loja → a loja da venda (store_id).
      //    Pratos com ficha técnica devolvem os INGREDIENTES (espelho do emit).
      const defWh = await StockService.resolveDefaultWarehouse(tx);
      const recipeMap = await this.loadRecipes(
        tx,
        items.map((i) => i.product_id).filter((p): p is string => !!p),
      );
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const qty = hasPriorReturns ? lineRemaining[i] : Number(it.quantity);
        if (!it.product_id || qty <= 0) continue;
        await this.restoreStock(tx, {
          productId: it.product_id, quantity: qty, sharedStock: !!it.shared_stock,
          storeId: inv.store_id, defWh, recipeMap,
          reference: `Anulação ${inv.number} (${ncNumber})`, referenceId: invoiceId,
          actorId: actor.id ?? null,
        });
      }

      // 5. Estorno no caixa: turno ABERTO da venda original (tipo de pagamento
      //    original); senão o turno aberto de quem cancela (como antes).
      const refunds = await this.recordCashRefund(tx, invoiceId, actor.id ?? null, ncGross, ncNumber);

      // 6. Auditoria.
      await this.audit.recordInTx(tx, {
        actorId: actor.id, actorName: actor.name, action: 'SALE_CANCELLED',
        entity: 'invoice', entityId: invoiceId,
        details: { originalNumber: inv.number, creditNote: ncNumber, grossTotal: ncGross, reason, ...(refunds.length > 1 ? { refunds } : {}) },
      });

      return { creditNoteNumber: ncNumber, grossTotal: ncGross, creditNoteId, refunds };
    });

    this.realtime.publish(schema, 'sale.cancelled', {
      creditNote: result.creditNoteNumber, grossTotal: result.grossTotal, at: new Date().toISOString(),
    });
    return result;
  }

  /**
   * Devolução PARCIAL: emite uma NC só pelas linhas/quantidades devolvidas,
   * repõe esse stock e estorna o valor proporcional. A factura mantém-se válida
   * (não é anulada); valida que não se devolve mais do que o vendido.
   */
  async returnItems(
    schema: string,
    invoiceId: string,
    returns: { productCode: string; quantity: number }[],
    reason: string,
    actor: { id?: string | null; name?: string | null; storeId?: string | null; role?: string | null },
    /**
     * Chave de idempotência do posto. A ANULAÇÃO é idempotente sozinha (o estado
     * passa a 'A' e a segunda tentativa é recusada), mas a DEVOLUÇÃO PARCIAL não
     * é: devolver 2 de 5 e repetir por a resposta se ter perdido passa na
     * validação do remanescente (restam 3) e criava uma SEGUNDA nota de crédito,
     * com stock reposto e dinheiro estornado em dobro. Com a chave, o índice
     * único da tabela recusa a segunda gravação.
     */
    clientOpId: string | null = null,
  ): Promise<{ creditNoteNumber: string; refundTotal: number; creditNoteId?: string; refunds?: MethodAmount[] }> {
    if (!returns?.length) throw new BadRequestException('Indique os artigos a devolver.');

    // Série AGT lida ANTES da transacção (usa outra ligação ao pool; dentro dela bloqueia sob carga).
    const year = luandaYear();
    // Venda emitida pelo Cegid Vendus: a NC fiscal também é do Vendus (aqui só o registo).
    const external = (await this.invoiceEngine(schema, invoiceId)) === 'VENDUS';
    const ncAgt = external ? null : await this.einvoice.seriesFor(schema, DocumentType.NC, year);
    const platformKey = external ? null : await this.requireSigningKey();
    const platformSigner = external ? null : await this.signing.getPlatformSigner();
    let creditNoteId: string | undefined;

    const result = await this.prisma.runInTenant(schema, async (tx) => {
      const invRows = await tx.$queryRaw<{ id: string; number: string; status: string; store_id: string | null; customer_id: string | null; customer_tax_id: string | null; doc_type: string }[]>(
        Prisma.sql`SELECT id, number, status, store_id, customer_id, customer_tax_id, doc_type FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`,
      );
      if (!invRows[0]) throw new BadRequestException('Factura não encontrada');
      if (invRows[0].status === 'A') throw new BadRequestException('Factura já anulada — use a anulação total.');
      if (invRows[0].doc_type !== 'FT' && invRows[0].doc_type !== 'FS') {
        throw new BadRequestException('Só se devolvem artigos de faturas — este documento não é uma venda.');
      }
      const inv = invRows[0];
      assertOwnStore(actor, inv.store_id);

      const items = await tx.$queryRaw<
        { product_id: string | null; product_code: string; description: string; quantity: string;
          iva_code: string; iva_rate: string; unit_price: string; discount_rate: string; shared_stock: boolean | null;
          unit_cost: string; exemption_reason: string | null; exemption_code: string | null }[]
      >(
        Prisma.sql`SELECT ii.product_id, ii.product_code, ii.description, ii.quantity, ii.iva_code,
                          ii.iva_rate, ii.unit_price, ii.discount_rate, p.shared_stock,
                          ii.unit_cost, ii.exemption_reason, ii.exemption_code
                   FROM invoice_items ii
                   LEFT JOIN products p ON p.id = ii.product_id
                   WHERE ii.invoice_id = ${invoiceId}::uuid`,
      );
      const byCode = new Map(items.map((i) => [i.product_code, i]));
      // Vendido por código AGREGADO (o mesmo produto pode ocupar várias linhas)
      // e quantidades JÁ devolvidas em NCs anteriores — nunca se devolve mais
      // do que o remanescente (vendido − devolvido).
      const soldByCode = new Map<string, number>();
      for (const i of items) soldByCode.set(i.product_code, (soldByCode.get(i.product_code) ?? 0) + Number(i.quantity));
      const alreadyByCode = await this.returnedQtyByCode(tx, invoiceId);

      // Valida e calcula o valor a estornar (líquido+IVA, respeitando desconto).
      let refundNet = 0, refundIva = 0;
      const toRevert: { productId: string | null; qty: number; code: string; sharedStock: boolean }[] = [];
      const ncLines: Parameters<InvoiceService['persistCreditNoteDoc']>[1]['lines'] = [];
      for (const r of returns) {
        const it = byCode.get(r.productCode);
        if (!it) throw new BadRequestException(`Artigo não está na factura: ${r.productCode}`);
        const sold = soldByCode.get(r.productCode) ?? 0;
        const already = alreadyByCode.get(r.productCode) ?? 0;
        // A peso, 1,329 − 1,322 dava 0,00699… e recusava-se devolver os 0,007 kg que faltavam.
        if (r.quantity <= 0 || r.quantity > round3(sold - already)) {
          throw new BadRequestException(
            `Quantidade a devolver inválida para ${r.productCode} (vendidas ${round3(sold)}${already > 0 ? `, já devolvidas ${round3(already)}` : ''}).`,
          );
        }
        // Consome o remanescente também DENTRO do mesmo pedido (código repetido).
        alreadyByCode.set(r.productCode, already + r.quantity);
        // Mesma aritmética exata da emissão (uma devolução total tem de dar a linha original ao cêntimo).
        const lineNet = mulRound2(r.quantity, Number(it.unit_price), complement(Number(it.discount_rate || 0)));
        const lineIva = mulRound2(lineNet, Number(it.iva_rate), 0.01);
        refundNet += lineNet; refundIva += lineIva;
        toRevert.push({ productId: it.product_id, qty: r.quantity, code: r.productCode, sharedStock: !!it.shared_stock });
        ncLines.push({
          product_id: it.product_id, product_code: it.product_code, description: it.description, quantity: r.quantity,
          unit_price: Number(it.unit_price), iva_code: it.iva_code, iva_rate: Number(it.iva_rate),
          discount_rate: Number(it.discount_rate || 0), net_amount: lineNet, iva_amount: lineIva,
          gross_amount: round2(lineNet + lineIva), unit_cost: Number(it.unit_cost), exemption_reason: it.exemption_reason, exemption_code: it.exemption_code,
        });
      }
      refundNet = round2(refundNet);
      refundIva = round2(refundIva);
      const refundGross = round2(refundNet + refundIva);

      // Aloca NC.
      const ncSeries = external ? 'VND' : ncAgt ?? localSeries() ?? 'A';
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO fiscal_series (doc_type, series, year, last_sequence, last_hash)
                   VALUES (${DocumentType.NC}, ${ncSeries}, ${year}, 0, ${GENESIS_HASH})
                   ON CONFLICT (doc_type, series, year) DO NOTHING`,
      );
      const serie = await tx.$queryRaw<{ last_sequence: number; last_hash: string }[]>(
        Prisma.sql`SELECT last_sequence, last_hash FROM fiscal_series
                   WHERE doc_type = ${DocumentType.NC} AND series = ${ncSeries} AND year = ${year} FOR UPDATE`,
      );
      const sequence = serie[0].last_sequence + 1;
      const ncNumber = ncAgt ? formatFeDocumentNo(DocumentType.NC, ncAgt, sequence) : formatDocumentNumber({ type: DocumentType.NC, series: ncSeries, year, sequence });
      const now = new Date(Math.floor(Date.now() / 1000) * 1000);
      if (luandaYear(now) !== year) throw new ServiceUnavailableException('Mudança de ano fiscal: repita a operação.');
      const ncHeader = { invoiceDate: luandaDate(now), systemEntryDate: luandaDateTime(now), number: ncNumber,
        totals: { netTotal: refundNet, ivaTotal: refundIva, grossTotal: refundGross, byTaxCode: [] as never[] } };
      const ncChain = await this.signAndChain(schema, tx, ncHeader, serie[0].last_hash, platformKey, platformSigner);
      const { hash, signable } = ncChain;
      await tx.$executeRaw(
        Prisma.sql`UPDATE fiscal_series SET last_sequence = ${sequence}, last_hash = ${hash}
                   WHERE doc_type = ${DocumentType.NC} AND series = ${ncSeries} AND year = ${year}`,
      );

      // Persiste a NC PARCIAL como documento (só as linhas devolvidas) — entra no
      // SAF-T e permite descontar a devolução nos lucros.
      creditNoteId = await this.persistCreditNoteDoc(tx, {
        fiscalEngine: external ? 'VENDUS' : 'LPS',
        number: ncNumber, series: ncSeries, year, sequence,
        invoiceDate: ncHeader.invoiceDate, systemEntryDate: ncHeader.systemEntryDate,
        signable, previousHash: ncChain.previousHash, hash, signature: ncChain.signature, signatureKeyVersion: ncChain.signatureKeyVersion,
        storeId: inv.store_id, customerId: inv.customer_id, customerTaxId: inv.customer_tax_id,
        sourceInvoiceId: invoiceId, net: refundNet, iva: refundIva, gross: refundGross, lines: ncLines,
        clientOpId, // ← unicidade imposta pelo Postgres (ver o parâmetro)
      });

      // Repõe o stock dos artigos devolvidos na loja certa (partilhado → central;
      // por loja → a loja onde a venda foi feita). Pratos com ficha técnica
      // devolvem os INGREDIENTES (espelho exato do que a venda baixou).
      const defWh = await StockService.resolveDefaultWarehouse(tx);
      const recipeMap = await this.loadRecipes(
        tx,
        toRevert.map((r) => r.productId).filter((p): p is string => !!p),
      );
      for (const r of toRevert) {
        if (!r.productId) continue;
        await this.restoreStock(tx, {
          productId: r.productId, quantity: r.qty, sharedStock: r.sharedStock,
          storeId: inv.store_id, defWh, recipeMap,
          reference: `Devolução ${inv.number} (${ncNumber})`, referenceId: invoiceId,
          actorId: actor.id ?? null,
        });
      }

      // Venda a CRÉDITO já parcialmente paga: a dívida só pode descer até ao que
      // o cliente já pagou. O resto do valor devolvido (o que ele pagou A MAIS
      // pelos artigos que ficou) tem de lhe ser DEVOLVIDO — antes perdia-se: a NC
      // dizia 616 Kz, a dívida descia 462 e os 154 pagos ficavam sem rasto.
      const hasRec = await tx.$queryRaw<{ reg: string | null }[]>(
        Prisma.sql`SELECT to_regclass('receivables')::text AS reg`,
      );
      let paidExcess = 0;
      if (hasRec[0]?.reg) {
        const rec = await tx.$queryRaw<{ original_amount: string; paid_amount: string }[]>(
          Prisma.sql`SELECT original_amount, paid_amount FROM receivables
                     WHERE invoice_id = ${invoiceId}::uuid AND status NOT IN ('CANCELLED') FOR UPDATE`,
        );
        if (rec[0]) {
          const outstanding = round2(Number(rec[0].original_amount) - Number(rec[0].paid_amount));
          paidExcess = Math.max(0, round2(refundGross - Math.max(0, outstanding)));
        }
      }

      // Estorno no caixa: turno ABERTO da venda original (tipo de pagamento
      // original); senão o turno aberto de quem devolve (como antes). A parte já
      // paga pelo cliente sai em NUMERÁRIO (é dinheiro que lhe é devolvido).
      const refunds = await this.recordCashRefund(tx, invoiceId, actor.id ?? null, round2(refundGross - paidExcess), ncNumber,
        paidExcess > 0 ? { cashExtra: paidExcess } : undefined);

      // Se era venda a crédito, reduz a dívida pelo valor devolvido (nunca abaixo
      // do que já foi pago; liquida se o saldo ficar a zero).
      if (hasRec[0]?.reg) {
        await tx.$executeRaw(
          Prisma.sql`UPDATE receivables
                     SET original_amount = GREATEST(paid_amount, ROUND(original_amount - ${refundGross}, 2)),
                         status = CASE WHEN paid_amount >= GREATEST(paid_amount, ROUND(original_amount - ${refundGross}, 2))
                                       THEN 'PAID' ELSE status END
                     WHERE invoice_id = ${invoiceId}::uuid AND status NOT IN ('CANCELLED')`,
        );
      }

      await this.audit.recordInTx(tx, {
        actorId: actor.id, actorName: actor.name, action: 'SALE_RETURNED',
        entity: 'invoice', entityId: invoiceId,
        details: { originalNumber: inv.number, creditNote: ncNumber, refundTotal: refundGross,
                   items: toRevert.map((r) => ({ code: r.code, qty: r.qty })), reason, ...(refunds.length > 1 ? { refunds } : {}) },
      });

      return { creditNoteNumber: ncNumber, refundTotal: refundGross, creditNoteId, refunds };
    });

    this.realtime.publish(schema, 'sale.cancelled', {
      creditNote: result.creditNoteNumber, grossTotal: result.refundTotal, at: new Date().toISOString(),
    });
    return result;
  }
}
