/** Tipos que espelham os contratos públicos do storefront (store/:code/...). */

export interface SiteSettings {
  brand_name: string | null;
  tagline: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  secondary_color: string;
  contact_email: string | null;
  contact_phone: string | null;
  address: string | null;
  social: unknown;
  is_published: boolean;
}

export interface SitePage {
  id: string;
  slug: string;
  title: string;
  blocks: unknown;
  is_published: boolean;
  sort_order: number;
}

export interface SiteResponse {
  store: string;
  businessType?: string;
  settings: SiteSettings;
  pages: SitePage[];
}

export interface StoreRoom {
  id: string; code: string; name: string; room_type: string | null; category?: string | null; floor?: string | null; capacity: number; rate: string; photo_url?: string | null;
}

export type IvaCode = 'NOR' | 'RED' | 'ISE' | 'OUT';

export interface CatalogProduct {
  code: string;
  name: string;
  description: string | null;
  ivaCode: IvaCode;
  netPrice: number;
  grossPrice: number;
  inStock: boolean;
  stockQty?: number;
  /** Prato com ficha técnica: produzido sob encomenda (sem stock próprio). */
  madeToOrder?: boolean;
  /** Produto de PRODUÇÃO explícito: disponibilidade real (como no caixa). */
  isProduction?: boolean;
  /** 🟢 FREE (fornada pronta) / 🟡 BUSY (em produção) / 🔴 OUT (esgotado). */
  availability?: 'FREE' | 'BUSY' | 'OUT';
  /** Pode ser solicitado à produção mesmo esgotado (encomenda p/ aprovação). */
  canProduce?: boolean;
  /** Medicamento sujeito a receita: vê-se na montra, mas só se vende na farmácia. */
  needsPrescription?: boolean;
  imageUrl: string | null;
  gallery: string[];
  category?: string | null;
  /** Preço com IVA antes da promoção (só quando há promoção activa). */
  listPrice?: number;
  /** Promoção activa (das Promoções da gestão): nome, desconto e fim. */
  promo?: { name: string; percent: number; endsAt: string | null };
  /** Unidades vendidas. */
  sold?: number;
  /** Visualizações da página do produto. */
  views?: number;
  /** Média e nº de avaliações. */
  rating?: number;
  reviews?: number;
}

export interface PublicCoupon { code: string; type: 'PERCENT' | 'AMOUNT'; value: number; minOrder: number; endsAt: string | null }
export interface CouponPreview { code: string; type: 'PERCENT' | 'AMOUNT'; value: number; minOrder: number; discount: number }
export interface ProductReviews {
  average: number; count: number; distribution: number[];
  items: { id: string; name: string; rating: number; comment: string | null; date: string }[];
  mine: { rating: number; comment: string | null } | null;
  canReview: boolean;
}

export interface CatalogResponse {
  store: string;
  products: CatalogProduct[];
}

export interface PaymentMethod {
  id: string;
  type: string; // BANK_TRANSFER | REFERENCE | MULTICAIXA_EXPRESS | CASH
  label: string;
  instructions: string | null;
  bank_name: string | null;
  iban: string | null;
  account_holder: string | null;
  reference_entity: string | null;
  reference_number: string | null;
  express_phone: string | null;
  is_active: boolean;
  sort_order: number;
}

export interface CheckoutLine {
  productCode: string;
  quantity: number;
}

export interface CheckoutInput {
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  customerTaxId?: string;
  shippingAddress?: string;
  province?: string;
  municipality?: string;
  neighborhood?: string;
  paymentMethod?: string;
  /** Localização GPS do cliente (entrega) — obrigatória na loja. */
  geoLat?: number;
  geoLng?: number;
  geoAccuracy?: number;
  geoConsent?: boolean;
  /** Cupão (exige sessão do cliente). */
  couponCode?: string;
  /** Levantar na loja ou entrega numa morada. */
  deliveryMethod?: 'PICKUP' | 'DELIVERY';
  /** Observações para a loja. */
  notes?: string;
  lines: CheckoutLine[];
}

export interface CheckoutResult {
  id: string;
  orderNumber: string;
  grossTotal: number;
}

export interface WebOrderItem {
  id: string;
  line_number: number;
  product_code: string;
  description: string;
  quantity: string;
  unit_price: string;
  gross_amount: string;
}

export interface WebOrder {
  id: string;
  order_number: string;
  customer_name: string;
  status: string;
  payment_method: string | null;
  net_total: string;
  iva_total: string;
  gross_total: string;
  province: string | null;
  municipality: string | null;
  neighborhood: string | null;
  shipping_address: string | null;
  /** Cozinha (restauração): tempo estimado dado pela loja e estado de produção. */
  prep_eta_min?: number | null;
  kitchen_status?: string | null;
  created_at: string;
  items: WebOrderItem[];
}

export interface OrderMessage {
  id: string;
  order_id: string;
  sender_type: 'CUSTOMER' | 'STAFF' | 'ASSISTANT' | string;
  sender_name: string;
  body: string;
  created_at: string;
}

export interface UploadProofInput {
  methodType?: string;
  amount?: number;
  reference?: string;
  fileName?: string;
  fileMime?: string;
  fileData?: string;
}

export interface ExpressPayInput {
  expressPhone: string;
  reference?: string;
}

// ── Conta do cliente (login simples / Google) ───────────────
export interface CustomerInfo { email: string; name: string }
export interface StoreChatMessage {
  id: string; customer_id: string; sender_type: 'CUSTOMER' | 'STAFF' | 'ASSISTANT'; sender_id: string | null; sender_name: string; body: string; created_at: string;
  /** Produtos de que o assistente fala na resposta. */
  product_codes?: string[] | null;
}
export interface CustomerSession { token: string; customer: CustomerInfo }
export interface CustomerProfile {
  name: string; email: string;
  phone: string | null; address: string | null;
  province: string | null; municipality: string | null; neighborhood: string | null;
  taxId: string | null;
}
export interface MyOrderRow {
  id: string;
  order_number: string;
  status: string;
  payment_method: string | null;
  gross_total: string;
  created_at: string;
  /** Fatura emitida (número do Cegid Vendus quando é o Vendus que emite). */
  invoice_number?: string | null;
  invoice_annulled?: boolean | null;
}
// Portal do Paciente — "A minha saúde"
export interface MyClinicalAppt { id: string; when_label: string; professional: string | null; reason: string | null; status: string }
export interface MyClinicalRx { id: string; number: string; professional: string | null; status: string; issued: string; item_count: number }
export interface MyClinicalExam { id: string; exam_type: string; status: string; result_text: string | null; requested: string }
export interface MyClinical {
  patient: { id: string; name: string } | null;
  appointments: MyClinicalAppt[];
  prescriptions: MyClinicalRx[];
  exams: MyClinicalExam[];
}
export interface MyPrescriptionItem { medication: string; dosage: string | null; posology: string | null; route: string | null; duration: string | null; quantity: string }
export interface MyPrescriptionDetail {
  prescription: { id: string; number: string; patient_name: string | null; professional: string | null; notes: string | null; status: string; issued: string };
  items: MyPrescriptionItem[];
}
// Fatura fiscal da encomenda online (para o cliente descarregar em PDF A4)
export interface StoreInvoiceItem {
  description: string;
  quantity: number;
  unitPrice: number;
  ivaRate: number;
  netAmount: number;
  ivaAmount: number;
  grossAmount: number;
}
export interface StoreInvoice {
  /** Fatura emitida pelo Cegid Vendus: o cliente descarrega o PDF ORIGINAL do Vendus. */
  external?: { engine: 'VENDUS'; number: string | null; agtNumber?: string | null; state: string; pdf: boolean } | null;
  orderNumber: string;
  customerName: string | null;
  customerTaxId: string | null;
  number: string;
  docType: string;
  invoiceDate: string;
  systemEntryDate: string;
  netTotal: number;
  ivaTotal: number;
  grossTotal: number;
  hash: string;
  /** Anulada no caixa (nota de crédito total). */
  annulled?: boolean;
  /** Números das notas de crédito ligadas (anulação/devoluções). */
  creditNotes?: string | null;
  company: {
    name: string;
    nif: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    logoUrl: string | null;
    receiptMessage: string | null;
  };
  items: StoreInvoiceItem[];
}

/** Portal do cliente: estado público do reparo (OS) — sem dados sensíveis. */
export interface RepairStatus {
  number: string;
  status: string;
  /** Peças e mão-de-obra do orçamento (só depois de apresentado), com IVA. */
  items?: { description: string; quantity: number; total: number }[];
  diagnosis?: string | null;
  quoteRefusedAt?: string | null;
  readyAt?: string | null;
  scheduledAt?: string | null;
  equipmentType: string | null;
  equipment: string | null;
  problem: string | null;
  technician: string | null;
  total: number;
  createdAt: string;
  receivedAt: string | null;
  quoteApprovedAt: string | null;
  workStartedAt: string | null;
  deliveredAt: string | null;
  estMinutes: number | null;
  actualMinutes: number | null;
  warrantyDays: number | null;
  warrantyUntil: string | null;
}
