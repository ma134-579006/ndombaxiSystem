/** Tipos que espelham os contratos reais do backend POS (apps/api/src/pos). */

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface TenantLoginInput {
  companyCode?: string;
  email: string;
  password: string;
  twoFaToken?: string;
}

/** Códigos de IVA de Angola (AGT §7.1) — fixos pela autoridade tributária. */
export type IvaCode = 'NOR' | 'INT' | 'RED' | 'ISE' | 'OUT';

/** Percentagem legal por código (14 = 14%). */
export const IVA_RATE: Record<IvaCode, number> = {
  NOR: 14,
  INT: 7,
  RED: 5,
  ISE: 0,
  OUT: 0,
};

export interface Product {
  id: string;
  code: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: string | null;
  iva_code: IvaCode;
  /** Código de isenção AGT (M00–M99) quando o IVA é ISE/OUT. */
  exemption_code?: string | null;
  unit_price: string; // NUMERIC → string (preço líquido, antes de IVA)
  stock_qty: string;
  /** FALSE = "Controlar stock: Não" (serviço): vende sempre, sem stock. */
  track_stock?: boolean;
  /** Preço normal guardado quando o carrinho aplica o preço de um grupo. */
  base_unit_price?: string;
  image_url: string | null;
  gallery: unknown;
  show_online: boolean;
  is_active: boolean;
  /** TRUE = prato com ficha técnica: produzido sob encomenda — o stock que
   *  conta é o dos INGREDIENTES (a emissão valida e baixa esses). */
  has_recipe?: boolean;
  /** Doses possíveis com o stock atual dos ingredientes (informativo). */
  portions_available?: string | number | null;
  /** TRUE = produto de PRODUÇÃO (fabricado): a venda passa pela disponibilidade
   *  (Livre/Ocupado/Esgotado) — se não estiver Livre, solicita produção. */
  is_production?: boolean;
  /** Farmácia: medicamento sujeito a receita médica (o pagamento pede o nº da receita). */
  requires_prescription?: boolean;
  /** Quantidade já RESERVADA a encomendas online por confirmar (PENDING).
   *  O caixa é AVISADO (não bloqueado) antes de vender esse stock prometido. */
  reserved?: string | number | null;
}

export interface Customer {
  id: string;
  tax_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  is_active: boolean;
  /** Grupo de preço (Vendus): o carrinho mostra os preços do grupo. */
  price_group_id?: string | null;
}

export interface EmitInvoiceLine {
  productCode: string;
  quantity: number;
  discountRate?: number;
}

export interface SaleRow {
  id: string;
  number: string;
  doc_type: string;
  system_entry_date: string;
  gross_total: string;
  status: string; // N=normal, A=anulada (validade fiscal)
  doc_state?: string; // ciclo de vida: ISSUED|PAID|PARTIALLY_PAID|ANNULLED
  cashier_name: string | null;
  customer_name: string | null;
  items: string;
}

export type PaymentType = 'CASH' | 'CARD' | 'TRANSFER' | 'REFERENCE' | 'EXPRESS' | 'CREDIT';

/** Detalhe de um documento já emitido (para reimpressão / 2ª via). */
export interface SaleDetail {
  invoice: { id: string; number: string; hash: string; previousHash: string; netTotal: number; ivaTotal: number; grossTotal: number; feQr?: boolean };
  docType: string;
  date: string;
  operationDate: string | null;
  status: string;
  customerName: string | null;
  cashierName: string | null;
  items: { productCode: string; description: string; quantity: number; unitPrice: number; total: number; returnedQuantity?: number }[];
}

export interface EmitInvoiceInput {
  /** Venda feita sem rede, a subir da fila: a nuvem não a recusa por stock. */
  offline?: boolean;
  docType?: string; // default FT
  series?: string; // default A
  customerId?: string;
  paymentType?: PaymentType;
  tendered?: number;
  changeGiven?: number;
  /** Pagamento misto: parcelas por meio (soma = total). */
  payments?: { type: Exclude<PaymentType, 'CREDIT'>; amount: number }[];
  /** Farmácia: nº da receita médica apresentada pelo cliente. */
  prescriptionRef?: string;
  /** Restaurante: pedido da cozinha ou mesa que esta venda paga (o servidor fecha-o com a fatura). */
  restaurantOrderId?: string;
  /** Só nas vendas sem rede: quem vendeu e de quem era o turno. */
  operatorId?: string;
  shiftOperatorId?: string;
  /** Desconto manual: PIN do supervisor/gerente que o aprovou. */
  approvalPin?: string;
  /** Prova assinada da aprovação (servidor); a fila offline envia-a no lugar do PIN. */
  approvalToken?: string;
  /** Vencimento da dívida (venda a crédito); default +30 dias no servidor. */
  dueDate?: string;
  /** Documento retroativo: data da compra ORIGINAL (YYYY-MM-DD). A data fiscal continua a ser hoje. */
  operationDate?: string;
  /** Chave de idempotência (UUID estável entre tentativas) — impede que uma
   *  resposta perdida faça nascer uma SEGUNDA fatura da mesma venda. */
  clientOpId?: string;
  /** Identidade deste posto — é por ela que o servidor sabe em que SÉRIE
   *  fiscal a venda entra, impedindo duas caixas de partilharem cadeia de
   *  hash (ver `offline/device.ts`). */
  deviceKey?: string;
  lines: EmitInvoiceLine[];
}

export interface EmittedInvoice {
  id: string;
  number: string;
  hash: string;
  previousHash: string;
  netTotal: number;
  ivaTotal: number;
  grossTotal: number;
  /** Documento numa série AGT da Facturação Electrónica → QR oficial da AGT. */
  feQr?: boolean;
  /** Referência interna do LPS quando o documento fiscal é de um motor externo. */
  internalNumber?: string;
  /** Documento fiscal emitido pelo motor externo (Cegid Vendus). */
  fiscal?: ExternalFiscalDoc;
}

export interface ExternalFiscalDoc {
  engine: 'VENDUS';
  id: string | null;
  state: string;
  number: string | null;
  pdf: boolean;
  error: string | null;
}

/** Turno de caixa aberto. */
/** Operador da caixa (funcionário com acesso por PIN). */
export interface Operator { id: string; name: string; role: string; store_id?: string | null; store_name?: string | null; photo_url?: string | null }

/** Resposta do /auth/operators: empresa resolvida (por e-mail ou código) +
 *  operadores; `choices` quando o e-mail existe em várias empresas. */
export interface OperatorsResponse {
  companyCode: string | null;
  companyName: string | null;
  operators: Operator[];
  choices?: { code: string; name: string }[];
}

export interface CashSession {
  id: string;
  register_code: string | null;
  opened_by_name: string | null;
  opened_at: string;
  opening_float: string;
  status: string;
}
/** Mensagem do chat de equipa 1:1 (caixa ↔ gerente). */
export interface ChatMessage {
  id: string; sender_id: string | null; recipient_id: string | null; sender_name: string; sender_role: string; body: string; created_at: string;
}
/** Contacto da equipa (com presença online + não-lidas). */
export interface ChatContact {
  id: string; name: string; role: string; online: boolean; last_seen_at: string | null; unread: number; last_at: string | null;
}
/** Mensagem do chat com clientes da loja. */
export interface CustomerChatMessage {
  id: string; customer_id: string; sender_type: 'CUSTOMER' | 'STAFF'; sender_id: string | null; sender_name: string; body: string; created_at: string;
}
/** Cliente da loja (contacto) com presença + não-lidas. */
export interface CustomerContact {
  id: string; name: string; email: string | null; phone: string | null; online: boolean; last_seen_at: string | null; unread: number; last_at: string | null;
}
/** Consumo próprio do funcionário (descontado no salário em RH). */
export interface SelfConsumption {
  id: string; product_code: string; description: string; quantity: string; unit_price: string;
  total: string; reason: string; status: string; created_at: string;
}
/** Adiantamento salarial do funcionário. */
export interface SalaryAdvance {
  id: string; staff_name: string; amount: string; reason: string | null;
  status: string; requested_at: string; reviewer_name: string | null;
  reviewed_at: string | null; review_note: string | null;
  period_year: number | null; period_month: number | null;
}
/** Limite disponível para adiantamento (salário − por descontar). */
export interface AdvanceLimit {
  monthlyPay: number; outstanding: number; consumed?: number; available: number; employeeLinked: boolean;
}
/** Limite de consumo do mês (salário − consumido este mês). */
export interface ConsumptionLimit {
  monthlyPay: number; consumed: number; advances?: number; available: number; employeeLinked: boolean;
}
/** Resumo do fecho de turno (para o recibo de fecho). */
export interface ShiftClose {
  sessionId: string;
  openedByName: string | null;
  openedAt: string;
  closedAt: string;
  openingFloat: number;
  salesTotal: number;
  cashSales: number;
  cardSales: number;
  /** Vendas a crédito (fiado) — NÃO são dinheiro recebido. */
  creditSales?: number;
  /** Vendas por método (CASH/CARD/TRANSFER/REFERENCE/EXPRESS/CREDIT). */
  byPayment?: Record<string, number>;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  advancesPaid: number;
  pendingAdvances: { staffName: string; amount: number }[];
  breakReason: string | null;
  expected: number;
  counted: number;
  difference: number;
  verdict: 'OK' | 'QUEBRA' | 'SOBRA';
  salesCount: number;
  products: { productCode: string; description: string; quantity: number; grossTotal: number }[];
}

/** Relatório X — leitura do turno aberto (sem fechar). */
export interface ReportX {
  type: 'X';
  sessionId: string;
  openedByName: string | null;
  openedAt: string;
  now: string;
  openingFloat: number;
  salesTotal: number;
  salesCount: number;
  cashSales: number;
  cardSales: number;
  /** Vendas a crédito (fiado) — NÃO são dinheiro recebido. */
  creditSales?: number;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  advancesApproved: number;
  expectedCash: number;
  byPayment: Record<string, number>;
}

/** Identidade da empresa (logo + dados) para os documentos. */
export interface DocumentIdentity {
  /** "Permitir vender produtos sem stock" (Configurações → Stock). */
  sellWithoutStock?: boolean;
  companyName: string;
  nif: string;
  brandName: string | null;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  receiptMessage?: string | null;
  /** Definições da Conta (cabeçalho/rodapé da fatura A4). */
  slogan?: string | null; tradeName?: string | null; shareCapital?: string | null; registry?: string | null;
  postalCode?: string | null; city?: string | null; region?: string | null; website?: string | null; cae?: string | null; iban?: string | null;
  /** Vertical de negócio (RETAIL | RESTAURANT | SERVICES | HOSPITALITY | CLINIC | PHARMACY).
   *  Usado para mostrar funcionalidades próprias do setor (ex.: "Enviar para cozinha"
   *  só na restauração). */
  businessType?: string;
  copyright: string;
}

/** Informação fiscal imprimível no recibo (config do Super Admin). */
export interface ReceiptFiscalInfo {
  subscribed: boolean;
  environment: string;
  softwareCertificateNumber: string;
  productId: string;
  productVersion: string;
  receiptLegend: string | null;
  fields: { label: string; value: string }[];
}

export interface MyLeave { id: string; type: 'FERIAS' | 'FALTA' | 'LICENCA' | 'OUTRO'; start_date: string; end_date: string; days: number; reason: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED'; reviewed_by_name: string | null; created_at: string }
