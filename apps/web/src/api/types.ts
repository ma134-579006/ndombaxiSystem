/** Tipos dos contratos do painel Super Admin. */

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

// ── Dashboard global da plataforma (Super Admin) ───────────
export interface PlatformKpis {
  /** `active`: com acesso. `expired`: aprovadas com o plano acabado (sem acesso). */
  companies: { total: number; pending: number; active: number; expired?: number; suspended: number; newToday: number; new7d: number };
  subscriptions: { total: number; active: number; inReview: number; pendingPayment: number };
  revenue: { activeMonthlyKz: number; collectedKz: number; pendingKz: number };
  plans: { tier: string; name: string; companies: number; priceKz: number; periodMonths: number }[];
}
export interface PlatformSeriesPoint { day: string; companies: number; subscriptions: number }
export interface RecentCompany {
  id: string; name: string; code: string; status: string; createdAt: string; plan: { name: string } | null;
}
export interface PlatformLoginInput {
  email: string;
  password: string;
  twoFaToken?: string;
  twoFaResend?: boolean;
}
export type PlanTier = 'FREE' | 'STARTER' | 'BUSINESS' | 'ENTERPRISE' | 'WHITE_LABEL';

/** Registo público de empresa (espelha RegisterCompanyDto da API). */
export interface RegisterCompanyInput {
  companyCode: string;
  name: string;
  nif: string;
  responsibleName: string;
  responsibleEmail: string;
  responsiblePhone?: string;
  sector?: string;
  planTier: PlanTier;
}
export interface RegisterCompanyResult {
  companyId: string;
  companyCode: string;
  status: string;
  adminEmail: string;
  temporaryPassword: string;
  setupToken: string;
}

/** Plano público (landing) — preço em Kwanzas. */
export interface PublicPlan {
  id: string;
  tier: PlanTier;
  name: string;
  priceKz: number;
  durationMonths: number;
  durationDays: number;
  maxStores: number;
  maxUsers: number;
  maxProducts: number;
  maxTxPerMonth: number;
  modules: string[];
  tagline: string | null;
  highlight: boolean;
  sortOrder: number;
  isPublic: boolean;
}

// ── Subscrições & pagamento da plataforma ──────────────────
export interface BankAccount {
  id: string;
  bankName: string;
  accountHolder: string;
  iban: string;
  isActive: boolean;
  sortOrder: number;
}
export type SubStatus = 'PENDING_PAYMENT' | 'IN_REVIEW' | 'ACTIVE' | 'REJECTED' | 'EXPIRED';
export interface SubMessage {
  id: string;
  sender: 'COMPANY' | 'ADMIN';
  senderName: string | null;
  body: string;
  createdAt: string;
}
export interface Subscription {
  id: string;
  companyId: string;
  planId: string;
  method: 'IBAN' | 'REFERENCE';
  status: SubStatus;
  amountKz: number;
  durationMonths: number;
  durationDays?: number;
  isTrial?: boolean;
  bankAccountId: string | null;
  reference: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  plan?: { name: string; tier: string };
  company?: { name: string; code: string };
  payments?: { id: string; fileName: string; fileType?: string; fileData?: string; createdAt: string; amountKz: number | null; note?: string | null }[];
  messages?: SubMessage[];
}

export interface LandingFeature { icon?: string; title: string; text: string }
export interface LandingAd { title: string; text?: string; imageUrl?: string; ctaLabel?: string; ctaUrl?: string; active?: boolean }

/** Conteúdo da landing pública (editável pelo Super Admin). */
export interface LandingConfig {
  brandName: string;
  heroTitle: string;
  heroSubtitle: string;
  heroCtaPrimary: string;
  heroCtaSecondary: string;
  heroImageUrl: string | null;
  heroImages: string[];
  heroIntervalMs: number;
  primaryColor: string;
  accentColor: string;
  features: LandingFeature[];
  ads: LandingAd[];
  footerText: string;
  contactEmail: string | null;
  contactPhone: string | null;
  showPricing: boolean;
  showAds: boolean;
  trialDays: number;
  /** Login & Registo (estilo Vendus). */
  authConfig?: AuthLook;
}
export interface AuthSocialBtn { enabled?: boolean; label?: string; bg?: string; color?: string; border?: string }
export interface AuthTestimonial { text: string; name: string; company?: string; photoUrl?: string }
/** Aparência do login e do registo, gerida pelo Super Admin. */
export interface AuthLook {
  primary?: string; pageBg?: string; linkColor?: string; sideFrom?: string; sideTo?: string;
  registerTitle?: string; registerSubtitle?: string; optInLabel?: string; showNif?: boolean;
  google?: AuthSocialBtn; facebook?: AuthSocialBtn; testimonials?: AuthTestimonial[];
}
export interface PublicLanding { config: LandingConfig; plans: PublicPlan[]; /** Nº de validação AGT do software (null = sem número). */ agtCertificate?: string | null; /** App ID público do Facebook Login (null = desligado). */ facebookAppId?: string | null;
  /** Software fiscal externo em utilização (só quando activo e com validade confirmada). */
  fiscalEngine?: { name: string; producer: string; validationNo: string; feCertNo: string; version: string; validUntil: string; url: string } | null }

export interface MailConfigView {
  host: string | null; port: number; secure: boolean;
  username: string | null; fromAddr: string | null; enabled: boolean;
  hasPassword: boolean; passwordMask: string | null; source: 'db' | 'env' | 'none';
}
export interface MailConfigInput {
  host?: string; port?: number; secure?: boolean; username?: string;
  password?: string; fromAddr?: string; enabled?: boolean;
}

export interface TenantLoginInput {
  /** Opcional — a empresa é encontrada pelo e-mail; só é preciso para
   *  desempatar quando o mesmo e-mail existe em várias empresas. */
  companyCode?: string;
  email: string;
  password: string;
  twoFaToken?: string;
  twoFaResend?: boolean;
}

/** Resposta de login do tenant: tokens + empresa resolvida pelo e-mail. */
export interface TenantTokenPair extends TokenPair {
  companyCode: string;
  companyName: string;
}

// ════════════════════════════════════════════════════════════
// Back-office do GESTOR da empresa (login tenant)
// ════════════════════════════════════════════════════════════

/** Código de IVA de Angola (AGT §7.1). */
export type IvaCode = 'NOR' | 'INT' | 'RED' | 'ISE' | 'OUT';
export const IVA_RATE: Record<IvaCode, number> = { NOR: 14, INT: 7, RED: 5, ISE: 0, OUT: 0 };

/** Produto tal como devolvido por GET /pos/products (NUMERIC vem como string). */
export interface ManagerProduct {
  id: string;
  code: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: string | null;
  brand: string | null;
  iva_code: IvaCode;
  exemption_reason: string | null;
  exemption_code: string | null;
  unit_price: string;
  cost_price: string;
  stock_qty: string;
  image_url: string | null;
  gallery: unknown;
  show_online: boolean;
  shared_stock: boolean;
  /** FALSE = "Controlar stock: Não" (serviço). */
  track_stock?: boolean;
  is_ingredient?: boolean;
  requires_prescription?: boolean;
  is_production?: boolean;
  /** Unidade de medida (un, kg, g, L, ml, fatia, folha…). */
  unit?: string | null;
  /** TRUE = tem ficha técnica (pode ser produzido em fornada / vendido sob encomenda). */
  has_recipe?: boolean;
  /** Doses possíveis com o stock atual dos ingredientes. */
  portions_available?: string | number | null;
  is_active: boolean;
  /** Lojas onde se vende (vazio/null = todas). */
  store_ids?: string[] | null;
}
export interface CreateProductInput {
  /** Código de barras — opcional: vazio gera um EAN-13 automaticamente. */
  code?: string;
  barcode?: string;
  name: string;
  description?: string;
  categoryId?: string;
  brand?: string;
  ivaCode: IvaCode | 'AUTO';
  exemptionReason?: string;
  exemptionCode?: string;
  unitPrice: number;
  costPrice?: number;
  stockQty?: number;
  storeIds?: string[];
  sharedStock?: boolean;
  trackStock?: boolean;
  imageUrl?: string;
  showOnline?: boolean;
  isIngredient?: boolean;
  requiresPrescription?: boolean;
  isProduction?: boolean;
  unit?: string;
}
export interface UpdateProductInput {
  name?: string;
  description?: string;
  categoryId?: string;
  brand?: string;
  ivaCode?: IvaCode | 'AUTO';
  exemptionReason?: string;
  exemptionCode?: string;
  unitPrice?: number;
  costPrice?: number;
  stockQty?: number;
  imageUrl?: string;
  showOnline?: boolean;
  sharedStock?: boolean;
  trackStock?: boolean;
  isActive?: boolean;
  isIngredient?: boolean;
  requiresPrescription?: boolean;
  isProduction?: boolean;
  unit?: string;
  /** Lojas onde se vende: vazio = todas; omisso = não mexe. */
  storeIds?: string[];
}

/** Encomenda online (web_orders). Campos snake_case do raw SQL. */
export type OrderStatus = 'PENDING' | 'PAID' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';
export interface WebOrder {
  admin_seen_at?: string | null;
  admin_hidden_at?: string | null;
  id: string;
  order_number: string;
  status: OrderStatus;
  customer_name: string | null;
  customer_phone: string | null;
  customer_tax_id: string | null;
  province: string | null;
  municipality: string | null;
  neighborhood: string | null;
  shipping_address?: string | null;
  payment_method: string | null;
  payment_entity?: string | null;
  payment_reference?: string | null;
  net_total: string;
  iva_total: string;
  gross_total: string;
  invoice_id: string | null;
  /** Fatura ligada (só no detalhe): número, anulação e documento do Cegid Vendus. */
  invoice?: {
    number: string; docType: string; annulled: boolean; creditNotes: string | null;
    external: { id: string; engine: 'VENDUS'; number: string | null; agtNumber?: string | null; state: string; hasPdf: boolean } | null;
  } | null;
  /** Cozinha (restauração): tempo estimado dado pelo cozinheiro e estado de produção. */
  prep_eta_min?: number | null;
  kitchen_status?: string | null;
  created_at: string;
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
export interface WebOrderDetail extends WebOrder {
  items: WebOrderItem[];
}

/** Localização GPS do cliente de uma encomenda (entrega, tempo real). */
export interface OrderLocation {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  customerName: string;
  customerPhone: string | null;
  province: string | null;
  municipality: string | null;
  neighborhood: string | null;
  shippingAddress: string | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  consent: boolean;
  updatedAt: string | null;
  /** GPS, NETWORK (Wi-Fi/antenas) ou MANUAL (o cliente confirmou o ponto no mapa). */
  source?: 'GPS' | 'NETWORK' | 'MANUAL' | null;
}

/** Pedido de adiantamento salarial (vista do gestor — sino de notificações). */
export interface SalaryAdvanceReq {
  id: string;
  staff_name: string;
  amount: string;
  reason: string | null;
  status: string;
  requested_at: string;
  monthly_pay: string | null;
}

/** Branding da montra (site_settings). */
export interface CompanyProfile { tradeName?: string; shareCapital?: string; registry?: string; postalCode?: string; city?: string; region?: string; website?: string; cae?: string; iban?: string }
export interface SiteSettings {
  id: string;
  company_profile?: CompanyProfile | null;
  brand_name: string | null;
  tagline: string | null;
  logo_url: string | null;
  primary_color: string;
  secondary_color: string;
  contact_email: string | null;
  contact_phone: string | null;
  address: string | null;
  receipt_message: string | null;
  default_iva_code: string;
  clinical_iva_code?: string;
  is_published: boolean;
  online_store_enabled: boolean;
  /** "Permitir vender produtos sem stock" (Configurações → Stock). */
  allow_sell_without_stock?: boolean;
  /** Várias lojas (Configurações → Stock): partilhar produtos e partilhar stock. */
  share_products?: boolean | null;
  share_stock?: boolean;
}
export interface UpdateSiteSettingsInput { companyProfile?: CompanyProfile;
  allowSellWithoutStock?: boolean;
  shareProducts?: boolean;
  shareStock?: boolean;
  brandName?: string;
  tagline?: string;
  logoUrl?: string;
  onlineStoreEnabled?: boolean;
  defaultIvaCode?: string;
  clinicalIvaCode?: string;
  primaryColor?: string;
  secondaryColor?: string;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  receiptMessage?: string;
  isPublished?: boolean;
}

/** Métodos de pagamento da loja (configurados pelo gerente). */
export type PaymentMethodType = 'BANK_TRANSFER' | 'REFERENCE' | 'MULTICAIXA_EXPRESS' | 'CASH';
export interface StorePaymentMethod {
  id: string;
  type: PaymentMethodType;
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
export interface PaymentMethodInput {
  type: PaymentMethodType;
  label?: string;
  instructions?: string;
  bankName?: string;
  iban?: string;
  accountHolder?: string;
  referenceEntity?: string;
  referenceNumber?: string;
  expressPhone?: string;
  /** Segredo do callback EMIS do gestor (write-only). */
  callbackSecret?: string;
  isActive?: boolean;
  sortOrder?: number;
}
/** Comprovativo de pagamento enviado por um cliente da loja. */
export interface PaymentProof {
  id: string;
  order_id: string;
  method_type: string;
  amount: string | null;
  reference: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_url: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  note: string | null;
  uploaded_at: string;
}

// ── Integrações externas (Super Admin) ──────────────────────
export interface IntegrationField { name: string; label: string }
export interface Integration {
  key: string; label: string; description: string;
  hasBaseUrl: boolean; baseUrlLabel: string;
  settingsFields: IntegrationField[]; secretLabel: string;
  enabled: boolean; environment: 'TEST' | 'PRODUCTION';
  baseUrl: string | null; settings: Record<string, string>;
  hasSecret: boolean; lastStatus: string | null; lastTestAt: string | null;
}
export interface UpdateIntegrationInput {
  enabled?: boolean; environment?: 'TEST' | 'PRODUCTION';
  baseUrl?: string; settings?: Record<string, string>; secret?: string;
}

// ── Empresas (tenants) ───────────────────────────────────────
export type CompanyStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
export interface Plan {
  id: string;
  tier: string;
  name: string;
}

// ── Caixa / Auditoria / Inventário (gestor) ────────────────
export interface AuditEvent {
  seq: number;
  timestamp: string;
  actor_name: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  details: Record<string, unknown> | null;
}
export interface CashSessionRow {
  id: string;
  register_code: string | null;
  opened_by_name: string | null;
  opened_at: string;
  closed_by_name: string | null;
  closed_at: string | null;
  opening_float: string;
  counted_cash: string | null;
  expected_cash: string | null;
  difference: string | null;
  status: string;
  total_sales: string;
  sales_count: number;
}
export interface StockCountRow {
  id: string;
  reference: string;
  status: string;
  created_at: string;
  closed_at: string | null;
  warehouse_name: string;
  items: number;
}
export interface StockCountItem {
  id: string;
  product_id: string;
  product_code: string;
  description: string;
  system_qty: string;
  counted_qty: string | null;
  difference: string | null;
}
export interface StockCountDetail {
  id: string;
  reference: string;
  status: string;
  warehouse_id: string;
  items: StockCountItem[];
}
export interface WarehouseRow { id: string; code: string; name: string; is_default: boolean }

/** Movimento de stock (consulta). */
export interface StockMovementRow {
  created_at: string;
  type: string;
  quantity: string;
  balance_after: string;
  reference: string | null;
  product_name: string;
  product_code: string;
  warehouse_name: string | null;
  created_by: string | null;
}
export interface StockEntryInput {
  productId: string; warehouseId: string; quantity: number; unitCost: number; salePrice?: number;
  batchCode?: string; expiryDate?: string; minQty?: number;
}
export interface BatchInput {
  productId: string; warehouseId: string; batchCode?: string; quantity: number; expiryDate?: string;
}
export interface StockAnalysisRow {
  product_id: string; product_code: string; product_name: string;
  category_name: string | null; store_id: string; store_name: string;
  cost_price: string; unit_price: string; quantity: string; stock_value: string;
  units_sold: number; units_in: number; sales_per_day: number; days_left: number | null;
  brand?: string | null; min_qty?: string | number | null;
  last_in_at?: string | null; last_in_qty?: string | number | null;
  last_buy_price?: string | number | null; last_order_at?: string | null; last_order_qty?: string | number | null;
}
export interface StockAnalysis {
  rows: StockAnalysisRow[];
  summary: { stockValue: number; products: number; positive: number; unitsSold: number; forecastValue: number };
  period: { from: string; to: string; days: number };
}
// ── Inventário empresarial (ABC, reposição, valorização, antifraude…) ──
export interface AbcRow {
  productId: string; code: string; name: string; category: string | null;
  stockQty: number; costPrice: number; unitPrice: number;
  salesValue: number; unitsSold: number; rotation: number | null;
  sharePct: number; cumulativePct: number; abcClass: 'A' | 'B' | 'C';
}
export interface AbcReport {
  rows: AbcRow[];
  summary: {
    totalSales: number; products: number;
    aCount: number; bCount: number; cCount: number;
    aValue: number; bValue: number; cValue: number;
  };
  period: { from: string; to: string };
}
export interface ReplenishmentRow {
  productId: string; code: string; name: string; storeId: string; storeName: string;
  location: string | null; quantity: number; minQty: number; soldPeriod: number;
  perDay: number; daysLeft: number | null; suggestedQty: number; suggestedCost: number;
  reason: 'STOCK_MINIMO' | 'ACABA_ANTES_DO_LEAD' | null;
}
export interface ReplenishmentReport {
  rows: ReplenishmentRow[];
  params: { days: number; coverage: number; leadDays: number };
}
export interface ValuationRow {
  productId: string; code: string; name: string; quantity: number;
  value: number; unitValue: number; valueFIFO: number; valueLIFO: number; valueCMP: number;
}
export interface ValuationReport {
  rows: ValuationRow[];
  totals: { FIFO: number; LIFO: number; CMP: number };
  method: string;
}
export interface FraudSignal {
  type: string; severity: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string; detail: string; who?: string | null; count: number;
}
export interface FraudReport { signals: FraudSignal[]; periodDays: number }
export interface LocationRow {
  product_id: string; code: string; name: string;
  store_id: string; store_name: string; quantity: number; location: string | null;
}
export interface TransferRequestRow {
  id: string; status: string; quantity: number; note: string | null; reject_reason: string | null;
  requested_by_name: string | null; approved_by_name: string | null; received_by_name: string | null;
  created_at: string; approved_at: string | null; received_at: string | null;
  product_code: string; product_name: string; from_store: string; to_store: string;
}
export interface AuditTrailRow {
  seq: number; timestamp: string; actor_name: string | null;
  action: string; entity: string | null; entity_id: string | null; details: unknown;
}
export interface AuditFilters {
  actors: Array<{ id: string | null; name: string | null }>;
  actions: string[];
}

export interface DocumentIdentity {
  companyName: string; nif: string; brandName: string | null; logoUrl: string | null;
  address: string | null; phone: string | null; email: string | null;
  receiptMessage?: string | null; businessType?: string; onlineStoreEnabled?: boolean; copyright: string;
  slogan?: string | null; tradeName?: string | null; shareCapital?: string | null; registry?: string | null;
  postalCode?: string | null; city?: string | null; region?: string | null; website?: string | null; cae?: string | null; iban?: string | null;
}

/** Detalhe de um documento fiscal emitido (2ª via / reimpressão). */
export interface SaleDetailItem { productCode: string; description: string; quantity: number; unitPrice: number; total: number; returnedQuantity: number }
export interface SaleDetail {
  invoice: { id: string; number: string; hash: string; previousHash: string; netTotal: number; ivaTotal: number; grossTotal: number; feQr?: boolean };
  docType: string; date: string; operationDate: string | null; status: string;
  customerName: string | null; cashierName: string | null;
  items: SaleDetailItem[];
}

export interface ReportUserRow { name: string; sales: number; net: number; gross: number }
export interface ReportCategoryRow { name: string; qty: number; net: number; gross: number }
export interface ReportTaxRow { rate: number; net: number; iva: number; gross: number }
export interface ReportPaymentRow { method: string; count: number; total: number }
export interface ReportDocRow {
  id?: string; customer_name?: string | null;
  number: string; doc_type: string; system_entry_date: string;
  gross_total: string; net_total: string; iva_total: string; status: string;
  customer_tax_id: string | null; store_name: string | null; cashier_name: string | null;
  /** Caixa (aparelho/turno) onde a venda foi feita. */
  register_name?: string | null;
  /** Nota de crédito de uma venda anulada por inteiro: a venda já não conta, por isso esta também não. */
  of_annulled?: boolean;
}
export interface ReportCashSession {
  opened_at: string; closed_at: string; opened_by_name: string | null; closed_by_name: string | null;
  opening_float: string; total_sales: string; total_cash_in: string; total_cash_out: string;
  counted_cash: string; expected_cash: string; difference: string; sales_count: number; store_name: string | null;
}

export interface ExpiringBatch {
  id: string; batch_code: string | null; quantity: string;
  expiry_date: string; product_name: string; days_left: number;
}

// ── Conversa das encomendas (admin ↔ cliente) ───────────────
export interface OrderMessage {
  id: string; order_id: string;
  sender_type: 'CUSTOMER' | 'STAFF' | 'ASSISTANT' | string;
  sender_name: string; body: string; created_at: string;
}

// ── Compras (fornecedores + encomendas de compra) ───────────
export interface SupplierRow {
  id: string; code: string; name: string; nif: string | null;
  email: string | null; phone: string | null; address: string | null; is_active: boolean;
}
export interface CreateSupplierInput {
  code: string; name: string; nif?: string; email?: string; phone?: string; address?: string;
}
export interface PurchaseOrderRow {
  id: string; number: string; supplier_id: string; supplier_name: string;
  warehouse_id: string; status: string; order_date: string; expected_date: string | null;
  net_total: string; iva_total: string; gross_total: string; notes: string | null; created_at: string;
}
export interface PurchaseOrderLineInput { productCode: string; quantity: number; unitCost: number }
export interface CreatePurchaseOrderInput {
  supplierId: string; warehouseId: string; expectedDate?: string; notes?: string;
  lines: PurchaseOrderLineInput[];
}

// ── Promoções & Alertas ────────────────────────────────────
export type PromoType = 'PERCENT' | 'AMOUNT' | 'BUY_X_PAY_Y' | 'QTY_TIERED';
export interface Promotion {
  id: string;
  name: string;
  type: PromoType;
  scope: string;
  percent: string | null;
  amount: string | null;
  buy_qty: number | null;
  pay_qty: number | null;
  min_qty: number | null;
  tier_percent: string | null;
  priority: number;
  is_active: boolean;
}
export interface PromotionInput {
  name: string;
  type: PromoType;
  scope?: string;
  percent?: number;
  amount?: number;
  buyQty?: number;
  payQty?: number;
  minQty?: number;
  tierPercent?: number;
  priority?: number;
  isActive?: boolean;
  startTime?: string;
  endTime?: string;
  startsAt?: string | null;
  endsAt?: string | null;
}
export interface StoreCoupon {
  id: string; code: string; type: 'PERCENT' | 'AMOUNT'; value: string; min_order: string;
  max_uses: number | null; per_customer: number; starts_at: string | null; ends_at: string | null;
  is_public: boolean; is_active: boolean; created_at: string; uses?: number;
}
export interface StoreCouponInput {
  code?: string; type?: 'PERCENT' | 'AMOUNT'; value?: number; minOrder?: number; maxUses?: number | null;
  perCustomer?: number; startsAt?: string | null; endsAt?: string | null; isPublic?: boolean; isActive?: boolean;
}
export interface StoreReviewRow {
  id: string; rating: number; comment: string | null; customer_name: string | null; customer_email: string;
  is_hidden: boolean; created_at: string; product_code: string; product_name: string;
}
export interface OpsAlert {
  key?: string;
  level: 'info' | 'warning' | 'danger';
  category: 'STOCK' | 'CASH' | 'SALES';
  title: string;
  detail: string;
}

// ── Dashboard do gestor (visão geral em tempo real) ─────────
export type SalesRange = 'today' | 'yesterday' | '7d' | '1m' | '3m' | '6m' | '1y';
/** Previsão do mês: o que ainda se espera vender até ao fim do mês. */
export interface DashMonthForecast { ready: boolean; readyIn: number | null; daysLeft: number; restNet: number; restGross: number }
export interface DashSalesSummary {
  invoiceCount: number; netTotal: number; ivaTotal: number; grossTotal: number; averageTicket: number;
}
export interface DashSalesPoint { bucket: string; grossTotal: number; ivaTotal: number; invoiceCount: number; cancelledTotal: number; expenseTotal: number }
export interface DashSalesSeries {
  range: SalesRange; granularity: 'hour' | 'day' | 'week' | 'month';
  points: DashSalesPoint[]; summary: DashSalesSummary;
}
export interface DashTopProduct { productCode: string; description: string; quantity: number; grossTotal: number; netTotal?: number }
export interface DashLowStock {
  productCode: string; productName: string; warehouseCode: string; quantity: number; minQty: number;
}
export interface DashStoreSales {
  storeId: string; storeName: string; isDefault: boolean; invoiceCount: number; grossTotal: number;
}

// ── Lucros (gestor) ─────────────────────────────────────────
export interface ProfitSummary {
  from: string; to: string;
  salesGross: number; salesNet: number; ivaTotal: number;
  costTotal: number; grossProfit: number; marginPct: number;
  otherExpenses: number; netProfit: number;
  salesCount: number; ticketAvg: number;
  cancelledCount: number; cancelledAmount: number;
}
export interface ProfitPoint { bucket: string; salesNet: number; cost: number; profit: number }
export interface ProfitProduct {
  productCode: string; description: string; qty: number;
  salesNet: number; cost: number; profit: number; marginPct: number;
  /** Vendas c/IVA, nº de documentos e nº de notas de crédito (colunas do Vendus). */
  salesGross?: number; sales?: number; rectifications?: number;
}
export interface ProfitAbcRow {
  productCode: string; description: string; sales: number;
  sharePct: number; cumulativePct: number; abcClass: 'A' | 'B' | 'C';
}

// ── Despesas operacionais (gestor) ──────────────────────────
export type ExpenseCategory =
  | 'RENDA' | 'SALARIOS' | 'ENERGIA' | 'AGUA' | 'FORNECEDORES' | 'TRANSPORTE'
  | 'MARKETING' | 'MANUTENCAO' | 'IMPOSTOS' | 'COMUNICACOES' | 'SEGURANCA' | 'OUTROS';

/** Rótulos PT-PT das categorias (e ordem de apresentação). */
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  RENDA: 'Renda', SALARIOS: 'Salários', ENERGIA: 'Energia', AGUA: 'Água',
  FORNECEDORES: 'Fornecedores', TRANSPORTE: 'Transporte', MARKETING: 'Marketing',
  MANUTENCAO: 'Manutenção', IMPOSTOS: 'Impostos', COMUNICACOES: 'Comunicações',
  SEGURANCA: 'Segurança', OUTROS: 'Outros',
};
export const EXPENSE_CATEGORIES = Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[];

export type ExpensePayment = 'CASH' | 'TRANSFER' | 'REFERENCE' | 'CARD';

export interface Expense {
  id: string;
  category: ExpenseCategory;
  description: string | null;
  amount: string;
  supplier: string | null;
  payment_method: ExpensePayment | null;
  document_ref: string | null;
  expense_date: string;
  created_by_name: string | null;
  created_at: string;
}
export interface ExpenseCategoryTotal { category: ExpenseCategory; total: number; count: number }
export interface ExpenseSummary { from: string; to: string; total: number; byCategory: ExpenseCategoryTotal[] }
export interface CreateExpenseInput {
  category: ExpenseCategory;
  amount: number;
  description?: string;
  supplier?: string;
  paymentMethod?: ExpensePayment;
  documentRef?: string;
  expenseDate?: string;
}

// ── Contas a receber (venda a crédito) ──────────────────────
export type ReceivableStatus = 'OPEN' | 'PARTIAL' | 'PAID';
export interface Receivable {
  id: string;
  customer_name: string | null;
  invoice_number: string | null;
  original_amount: string;
  paid_amount: string;
  outstanding: string;
  due_date: string | null;
  status: ReceivableStatus;
  days_overdue: number;
  created_at: string;
}
export interface ReceivablePayment {
  id: string; amount: string; method: string | null; receipt_number: string | null;
  notes: string | null; paid_at: string; created_by_name: string | null;
}
export interface ReceivableDetail extends Receivable { payments: ReceivablePayment[] }
export interface ReceivableSummary { outstanding: number; overdue: number; openCount: number; overdueCount: number }
export interface CreateReceivableInput { customerId?: string; customerName: string; amount: number; dueDate?: string; notes?: string }

// ── Contas a pagar (fornecedores) ───────────────────────────
export type PayableStatus = 'OPEN' | 'PARTIAL' | 'PAID' | 'CANCELLED';
export interface Payable {
  id: string; supplier_name: string | null; reference: string | null;
  original_amount: string; paid_amount: string; outstanding: string;
  due_date: string | null; status: PayableStatus; days_overdue: number; created_at: string;
}
export interface PayablePayment {
  id: string; amount: string; method: string | null; reference_number: string | null;
  notes: string | null; paid_at: string; created_by_name: string | null;
}
export interface PayableDetail extends Payable { payments: PayablePayment[] }
export interface PayableSummary { outstanding: number; overdue: number; openCount: number; overdueCount: number }
export interface CreatePayableInput { supplierId?: string; supplierName: string; amount: number; reference?: string; dueDate?: string; notes?: string }
export interface RecordPayablePaymentInput { amount: number; method?: 'CASH' | 'TRANSFER' | 'REFERENCE' | 'CARD' | 'EXPRESS'; notes?: string }
export interface PayableVoucher { referenceNumber: string; amount: number; paidAmount: number; outstanding: number; status: PayableStatus }

// ── Comissões de vendedores (gestor) ────────────────────────
export interface CommissionRow {
  userId: string; name: string; rate: number; sales: number; salesCount: number; commission: number;
}
export interface CommissionReport {
  from: string; to: string; rows: CommissionRow[]; totalSales: number; totalCommission: number;
}

// ── Equipa (utilizadores/credenciais) + Lojas (RBAC) ────────
export type StaffRoleName =
  | 'COMPANY_ADMIN' | 'REGIONAL_MANAGER' | 'STORE_MANAGER'
  | 'SHIFT_SUPERVISOR' | 'CASHIER' | 'ATTENDANT';
export const STAFF_ROLE_LABELS: Record<StaffRoleName, string> = {
  COMPANY_ADMIN: 'Administrador', REGIONAL_MANAGER: 'Gerente regional',
  STORE_MANAGER: 'Gerente de loja', SHIFT_SUPERVISOR: 'Supervisor de turno',
  CASHIER: 'Operador de caixa', ATTENDANT: 'Atendente',
};
export const STAFF_ROLES = Object.keys(STAFF_ROLE_LABELS) as StaffRoleName[];
/** Papéis de uma loja: com várias lojas, têm de ter a sua (a direção pode ter todas). */
export const STORE_ROLES: readonly StaffRoleName[] = ['STORE_MANAGER', 'SHIFT_SUPERVISOR', 'CASHIER', 'ATTENDANT'];

export interface ManagerStore {
  id: string; code: string; name: string; address: string | null;
  is_default: boolean; is_active: boolean;
}
export interface ManagerStaff {
  id: string; email: string; name: string; role: StaffRoleName;
  store_id: string | null; two_fa_enabled: boolean; is_active: boolean;
  /** Todas as lojas onde pode trabalhar (null = só `store_id`). */
  store_ids?: string[] | null;
  must_reset_pw: boolean; has_pin: boolean; photo_url: string | null; last_login_at: string | null;
  locked_until: string | null;
  /** Telemóvel/WhatsApp (avisos e recuperação). */
  phone?: string | null;
}
/** Definições da caixa (Admin → Lojas → Caixas), aplicadas pelo POS do posto. */
export interface DeviceSettings { defaultDocType: 'FT' | 'FS'; pricesWithTax: boolean; showReference: boolean; paperWidth: '80' | '58' | null }
/** Uma mudança de loja de um funcionário (auditoria da empresa). */
export interface StaffStoreMove { at: string; by: string | null; details: { from?: string; to?: string; stores?: string[]; reason?: string } | null }
export interface DeviceRow {
  id: string; device_key: string; name: string; platform: string; store_id: string | null; store_name?: string | null;
  series: string; is_active: boolean; registered_at: string; last_seen_at: string | null; settings: DeviceSettings;
}
export interface CreateStoreInput { code: string; name: string; address?: string; isDefault?: boolean }
export interface UpdateStoreInput { name?: string; address?: string; isActive?: boolean; isDefault?: boolean }
export interface CreateStaffInput { name: string; email: string; role: StaffRoleName; storeId?: string; storeIds?: string[]; password?: string; pin?: string; phone?: string }
export interface UpdateStaffInput { name?: string; role?: StaffRoleName; storeId?: string | null; storeIds?: string[] | null; reason?: string; isActive?: boolean; photoUrl?: string; phone?: string }
export interface CreatedStaff { user: ManagerStaff; temporaryPassword?: string }
export interface ChatMessage { id: string; sender_id: string | null; recipient_id: string | null; sender_name: string; sender_role: string; body: string; created_at: string }
export interface ChatContact { id: string; name: string; role: string; online: boolean; last_seen_at: string | null; unread: number; last_at: string | null }
export interface CustomerChatMessage { id: string; customer_id: string; sender_type: 'CUSTOMER' | 'STAFF' | 'ASSISTANT'; sender_id: string | null; sender_name: string; body: string; created_at: string }
export interface CustomerContact { id: string; name: string; email: string | null; phone: string | null; online: boolean; last_seen_at: string | null; unread: number; last_at: string | null }
export interface RestaurantTableMapRow { id: string; code: string; name: string; area: string | null; seats: number; order_id: string | null; order_total: string | null; guests: number | null; opened_at_label: string | null }
export interface RestaurantOrderItem { id: string; product_code: string; description: string; unit_price: string; quantity: string; kitchen_status: string; notes: string | null; created_at: string }
export interface RestaurantOrderDetail { order: { id: string; table_id?: string | null; table_name: string | null; status: string; total: string; guests: number; customer_name: string | null }; items: RestaurantOrderItem[] }
export interface RestaurantKitchenItem { id: string; product_id?: string | null; description: string; quantity: string; kitchen_status: string; notes: string | null; created_at: string; table_name: string | null; order_id: string; prep_eta_min?: number | null; priority?: number; is_counter?: boolean; paid?: boolean }
export interface RestaurantOnlineTicket {
  id: string; orderNumber: string; customerName: string; paymentStatus: string;
  kitchenStatus: string; etaMin: number | null; waitMin: number;
  items: { product_id?: string | null; description: string; quantity: string }[];
}
export interface RestaurantDashboard {
  service: { tablesTotal: number; tablesOpen: number; occupancyPct: number; guestsSeated: number; openValue: number; avgTab: number };
  kitchen: { pending: number; preparing: number; queue: number; oldestWaitMin: number; online?: number };
  today: { closedCount: number; revenue: number; avgTicket: number };
  sales: { total: number; online: number; counter: number; invoices: number; dineIn: number };
  menu: { dishesWithRecipe: number; outOfStock: number; lowStock: number };
}
/** `late`: devia ter chegado (ou saído) antes de hoje. */
export interface HotelDashboardArrival { id: string; number: string; guest: string; room: string; nights: number; late?: boolean }
export interface HotelDashboardDeparture { id: string; number: string; guest: string; room: string; total: number; late?: boolean }
export interface HotelDashboard {
  rooms: { total: number; available: number; reserved?: number; occupied: number; cleaning: number; maintenance: number; blocked: number; occupancyPct: number };
  inHouse: { reservations: number; guests: number; openFolioValue: number };
  today: { arrivals: HotelDashboardArrival[]; departures: HotelDashboardDeparture[]; pendingOnline: number };
  ops: { housekeepingPending: number; maintenanceOpen: number };
  sales: { total: number; online: number; counter: number; invoices: number };
}
export interface ClinicAgendaItem { id: string; time: string; patient: string; professional: string; reason: string; overdue: boolean }
export interface ClinicHospitalKpis {
  admitted: number; bedsFree: number; bedsTotal: number; emergencyWaiting: number;
  emergencyRed: number; onCallDoctors: number; examsPending: number; rxToDispense: number;
}
export interface ClinicDashboard {
  today: { scheduled: number; done: number; noShow: number; cancelled: number; overdue: number; agenda: ClinicAgendaItem[] };
  patients: { active: number; newToday: number };
  hospital?: ClinicHospitalKpis;
  sales: { total: number; online: number; counter: number; invoices: number };
}
// ── HOSPITAL (HIS) ──
export interface ClinicProfessional { id: string; name: string; category: string; license_number: string | null; specialty: string | null; subspecialty: string | null; office: string | null; schedule: string | null; on_call: boolean; is_active: boolean; user_id?: string | null }
export interface ClinicMedication { id: string; code: string; name: string; active_ingredient: string | null; requires_prescription: boolean; stock_qty: string; unit: string | null; next_expiry: string | null }
/** Cobrança de um ato: fatura do paciente (se houver) e o que ficou na conta do convénio. */
export interface ClinicActBill { invoiceId: string | null; invoiceNumber: string | null; grossTotal?: number; covered?: number; copay?: number; insurer?: string | null }
export interface ClinicPrescriptionRow { id: string; number: string; patient_id?: string | null; patient_name: string | null; professional: string | null; status: string; issued_at: string; dispensed_at: string | null; item_count: number; invoice_id?: string | null; has_billable?: boolean }
export interface ClinicPrescriptionItem { id: string; product_id: string | null; medication: string; dosage: string | null; posology: string | null; route: string | null; duration: string | null; quantity: string; dispensed_qty: string; product_code?: string | null; product_stock?: string | null; unit_price?: string | null; iva_code?: string | null }
export interface ClinicPrescriptionDetail { prescription: ClinicPrescriptionRow & { notes: string | null; patient_id: string | null; allergies?: string | null; birth_date?: string | null; patient_phone?: string | null; license_number?: string | null; specialty?: string | null }; items: ClinicPrescriptionItem[]; /** O que se fatura (preço com IVA dos medicamentos da farmácia). */ total?: number }
export interface ClinicBed { id: string; code: string; ward: string; room: string | null; status: string; daily_rate: string; admission_id: string | null; admitted_patient: string | null; admitted_at: string | null; admission_number?: string | null; admitted_patient_id?: string | null; admitted_by?: string | null; admitted_rate?: string | null; accrued?: string | null; rate_since?: string | null }
export interface ClinicAdmission { id: string; number: string; patient_id?: string | null; patient_name: string | null; bed_label: string | null; professional: string | null; reason?: string | null; days?: number | null; billed?: boolean; status: string; daily_rate: string; total: string; admitted_at: string; discharged_at: string | null; invoice_id: string | null }
export interface ClinicTriageRow { id: string; patient_id?: string | null; patient_name: string; complaint: string | null; risk: string; room: string | null; professional: string | null; status: string; arrived_at: string; wait_min: number }
export interface ClinicExamRow { id: string; patient_id?: string | null; billed?: boolean; patient_name: string | null; exam_type: string; requested_by: string | null; status: string; result_text?: string | null; fee: string; requested_at: string; done_at: string | null; invoice_id: string | null }
export interface ClinicInsurer { id: string; name: string; nif?: string | null; plan: string | null; coverage_pct: string; is_active: boolean }
export interface ClinicClaim { id: string; insurer_id?: string | null; patient_id?: string | null; claim_invoice_id?: string | null; claim_invoice_number?: string | null; insurer_name: string | null; patient_name: string | null; source_type: string; gross_total: string; covered: string; copay: string; status: string; created_at: string }
export interface ClinicVitalsRow { id: string; recorded_at: string; temperature_c: string | null; systolic: number | null; diastolic: number | null; heart_rate: number | null; resp_rate: number | null; spo2: number | null; weight_kg: string | null; height_cm: string | null; notes: string | null }
export interface ClinicPatientRecord {
  patient: Record<string, unknown>;
  consultations: Array<Record<string, unknown>>;
  prescriptions: Array<Record<string, unknown>>;
  vitals: ClinicVitalsRow[];
  admissions: Array<Record<string, unknown>>;
  exams: Array<Record<string, unknown>>;
}
export interface ServiceOrderRow { id: string; number: string; customer_name: string | null; equipment_label: string | null; status: string; total: string; assigned_to: string | null; source?: string; created_at: string; invoiced?: boolean; waived_reason?: string | null; quote_refused_at?: string | null }
export interface ServiceOrderItem { id: string; kind: string; product_code: string | null; description: string; unit_price: string; quantity: string; iva_code?: string | null; in_stock?: string | null; created_at: string }
export interface ServiceChecklistItem { key: string; label: string; ok?: boolean; note?: string }
export interface ServiceReceptionPhoto { url: string; caption?: string }
export interface ServiceOrderDetail { order: { id: string; number: string; customer_name: string | null; customer_phone: string | null; equipment_id?: string | null; equipment_type: string | null; equipment_label: string | null; equipment_ref: string | null; problem: string | null; diagnosis: string | null; status: string; total: string; assigned_to: string | null; notes: string | null; warranty_days?: number; warranty_until?: string | null; invoice_id?: string | null;
  // Mecânica (oficina auto)
  km_in?: number | null; fuel_level?: string | null; vehicle_state?: string | null;
  checklist?: ServiceChecklistItem[] | null; photos?: ServiceReceptionPhoto[] | null; signature?: string | null;
  est_minutes?: number | null; actual_minutes?: number | null; work_started_at?: string | null;
  scheduled_at?: string | null; received_at?: string | null; quote_approved_at?: string | null; quote_approved_by?: string | null;
  imei?: string | null; unlock_code?: string | null; track_token?: string | null;
  /** Estados para onde a OS pode ir a partir deste. */
  next?: string[]; invoice_number?: string | null; source?: string; customer_id?: string | null; customer_email?: string | null; quote_total?: string | null; quoted_at?: string | null; quote_refused_at?: string | null; cancel_reason?: string | null; waived_reason?: string | null; delivered_at?: string | null;
}; items: ServiceOrderItem[] }
export interface ServiceAgendaRow { id: string; number: string; customer_name: string | null; equipment_label: string | null; equipment_ref: string | null; status: string; scheduled_at: string; assigned_to: string | null }
export interface ServiceEquipment { id: string; customer_id: string | null; customer_name: string | null; kind: string; label: string; brand: string | null; model: string | null; serial: string | null; plate: string | null; vin: string | null; color: string | null; year: number | null; km: number | null; next_service_km: number | null; notes: string | null }

// ── Hotelaria (HOSPITALITY) ─────────────────────────────────
export interface HotelRoomMapRow {
  id: string; code: string; name: string; room_type: string | null; category?: string | null; floor?: string | null; capacity: number; rate: string; iva_code?: string; photo_url?: string | null; status: string;
  reservation_id: string | null; guest_name: string | null; check_out: string | null; res_total: string | null; overdue?: boolean | null;
  next_id?: string | null; next_guest?: string | null; next_check_in?: string | null;
}
export interface HotelHousekeepingRow {
  id: string; room_id: string | null; room_name: string | null; task: string; status: string; assigned_to: string | null; notes: string | null; created_at: string; done_at: string | null;
}
export interface HotelMaintenanceRow {
  id: string; room_id: string | null; room_name: string | null; problem: string; status: string; assigned_to: string | null; created_at: string; done_at: string | null;
}
export interface HotelReservationRow {
  id: string; number: string; room_name: string | null; guest_name: string | null; guest_phone?: string | null;
  check_in: string; check_out: string; nights: number; status: string; total: string; source?: string; to_confirm?: boolean;
}
export interface RecipeIngredient { id: string; ingredient_id: string; ingredient_name: string; ingredient_code: string; quantity: string; ingredient_unit?: string | null; waste_pct?: string | number | null }

// ── Farmácia ───────────────────────────────────────────────
export interface PharmacyBatch { id: string; batch_code: string | null; quantity: string; expiry_date: string; days_left: number; product_id: string; product_name: string; product_code: string; active_ingredient: string | null; warehouse_id: string | null; store_name: string | null }

// ── Clínica / Saúde ────────────────────────────────────────
export interface ClinicPatient { id: string; name: string; phone: string | null; nif: string | null; birth_date: string | null; sex: string | null; blood_type: string | null; allergies: string | null; notes: string | null; customer_id: string | null; insurer?: string | null; insurer_id?: string | null }
export interface ClinicConsultationRow { id: string; patient_id?: string | null; patient_name?: string | null; professional: string | null; symptoms?: string | null; diagnosis?: string | null; prescription?: string | null; notes?: string | null; billed?: boolean; fee: string; invoice_id: string | null; created_at: string }
export interface ClinicPatientDetail { patient: ClinicPatient; consultations: ClinicConsultationRow[] }
export interface ClinicAppointment { id: string; patient_id: string | null; patient_name: string | null; patient_phone?: string | null; professional: string | null; scheduled_at: string; reason: string | null; status: string; source?: string; to_confirm?: boolean; consultation_id?: string | null; fee?: string | null; billed?: boolean | null }

export interface VerticalKpi { label: string; value: string; hint?: string; tone?: 'ok' | 'warn' | 'info' }
export interface VerticalMetrics { businessType: string; title: string; kpis: VerticalKpi[] }

export interface HotelFolioItem { id: string; product_code: string | null; description: string; unit_price: string; quantity: string; created_at: string }
export interface HotelReservationDetail {
  /** `stayed`: noites que o hóspede já ficou (as que se cobram se passar do combinado). */
  reservation: { id: string; number: string; room_id: string | null; room_name: string | null; guest_name: string | null; guest_phone: string | null; guest_email?: string | null; customer_id?: string | null; customer_name?: string | null;
    check_in: string; check_out: string; nights: number; stayed?: number; rate: string; guests: number; status: string; total: string; notes: string | null; source?: string; to_confirm?: boolean; cancel_reason?: string | null };
  folio: HotelFolioItem[];
}

// ── Funcionários (RH) ───────────────────────────────────────
export interface ManagerEmployee {
  id: string; employee_number: string; full_name: string;
  tax_id: string | null; inss_number: string | null; position: string | null;
  department: string | null; base_salary: string; iban: string | null;
  photo_url: string | null; status: string;
  bonus?: string; absence_discount_pct?: string;
  hire_date?: string | null;
  /** Conta de acesso ligada (login): email, papel e se tem PIN da caixa. */
  user_id?: string | null; user_email?: string | null; user_role?: string | null; user_has_pin?: boolean | null;
}
export interface CreateEmployeeInput {
  employeeNumber?: string; fullName: string; position?: string; department?: string;
  baseSalary: number; iban?: string; taxId?: string; inssNumber?: string; photoUrl?: string;
  /** Acesso ao sistema — obrigatório ao criar. */
  email: string; password: string; role?: string; storeId?: string; storeIds?: string[]; pin?: string;
}
export interface UpdateEmployeeInput {
  employeeNumber?: string; fullName?: string; position?: string; department?: string;
  taxId?: string; inssNumber?: string;
  baseSalary?: number; iban?: string; photoUrl?: string;
  /** Bónus/faltas movidos para a folha salarial (no pagamento). Mantidos por compat. */
  bonus?: number;
  absenceDays?: number;
}

// ── Férias / ausências (RH) ─────────────────────────────────
export type LeaveType = 'FERIAS' | 'FALTA' | 'LICENCA' | 'OUTRO';
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export interface LeaveRow {
  id: string; employee_name: string | null; type: LeaveType;
  start_date: string; end_date: string; days: number; reason: string | null;
  status: LeaveStatus; reviewed_by_name: string | null; created_at: string;
}
export interface LeaveEmployee { id: string; full_name: string }
export interface LeaveSummary { pending: number; ferasDaysYear: number }
export interface CreateLeaveInput { employeeId: string; type: LeaveType; startDate: string; endDate: string; reason?: string }

// ── Folha salarial (RH · INSS + IRT) ────────────────────────
export interface PayrollRun {
  id: string; period_year: number; period_month: number; status: string;
  employee_count: number; gross_total: string; inss_employee_total: string;
  inss_employer_total: string; irt_total: string; net_total: string;
  employer_cost_total: string; processed_at: string; paid_at: string | null;
}
export interface PayrollItem {
  id: string; employee_number: string; employee_name: string; base_salary: string;
  taxable_allowances: string; exempt_allowances: string; gross_salary: string;
  inss_base: string; inss_employee: string; inss_employer: string; irt_base: string;
  irt: string; other_deductions: string; total_deductions: string;
  /** Descontos DISCRIMINADOS (podem faltar em folhas antigas → tratar como 0). */
  self_consumption?: string; advance_deduction?: string; absence_deduction?: string;
  net_salary: string; employer_cost: string;
}
export interface PayrollRunDetail { run: PayrollRun; items: PayrollItem[] }
/** Consumo próprio de um funcionário (descontado no salário). */
export interface EmployeeConsumption {
  id: string; staff_name: string; product_code: string; description: string;
  quantity: string; unit_price: string; total: string; reason: string;
  status: string; created_at: string;
}

// ── Assistente OpenManus (lado da empresa) ──────────────────
export type AssistantRole = 'user' | 'assistant' | 'system';
export interface AssistantMessage { role: AssistantRole; content: string }
export interface AssistantGreeting { greeting: string; displayName: string }
export interface AssistantChartSpec {
  type: string; title?: string; labels?: (string | number)[];
  series?: { name: string; data: number[] }[];
}
export interface AssistantChatReply {
  reply: string; charts: AssistantChartSpec[]; imagePrompts: string[];
  provider: string; model: string | null;
}
export interface AssistantTts { audioBase64: string; mimeType: string }
/** `spoken`: o texto já limpo para falar (sem Markdown, links nem emojis) — também para a voz do navegador. */
export interface AssistantVoiceTurn { userText: string; reply: string; spoken?: string; audioBase64: string; mimeType: string }
export interface AssistantCallSession {
  displayName: string; greeting: string;
  mode: 'realtime' | 'half-duplex' | 'unavailable';
  capabilities: { realtime: boolean; tts: boolean; stt: boolean };
  realtimeBaseUrl: string | null;
}

// ── Conciliação bancária (gestor) ───────────────────────────
export interface BankTx {
  id: string; statement_date: string; description: string | null; amount: string;
  matched: boolean; matched_type: string | null; matched_ref: string | null;
}
export interface ReconSummary { credits: number; debits: number; matchedCount: number; unmatchedCount: number }
export interface ImportStatementRow { date: string; description?: string; amount: number }

// ── Fluxo de caixa (gestor) ─────────────────────────────────
export interface CashflowSummary {
  from: string; to: string;
  salesTotal: number; creditCreated: number; immediateSales: number;
  debtCollected: number; inflows: number; outflows: number; net: number;
}
export interface CashflowPoint { day: string; inflow: number; outflow: number; net: number }
export interface CashflowForecast {
  basisDays: number; avgDailyInflow: number; avgDailyOutflow: number;
  projectedInflow30: number; projectedOutflow30: number;
  receivablesDueSoon: number; projectedNet30: number;
}
export interface RecordPaymentInput { amount: number; method?: 'CASH' | 'TRANSFER' | 'REFERENCE' | 'CARD' | 'EXPRESS'; notes?: string }
export interface PaymentReceipt { receiptNumber: string; amount: number; paidAmount: number; outstanding: number; status: ReceivableStatus }
export interface Company {
  id: string;
  code: string;
  name: string;
  nif: string;
  iban: string | null;
  responsibleName: string;
  responsibleEmail: string;
  responsiblePhone: string | null;
  sector: string | null;
  status: CompanyStatus;
  schemaName: string;
  customDomain: string | null;
  planId: string;
  plan?: Plan;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Estado REAL do plano (derivado das subscrições; trial é dinâmico):
  planState?: 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED';
  planExpired?: boolean;
  planExpiresAt?: string | null;
  planDaysLeft?: number | null;
}

// ── IA ───────────────────────────────────────────────────────
export const AI_ADAPTERS = ['openmanus', 'openai', 'openclaw', 'anthropic', 'elevenlabs', 'generic'] as const;
export const AI_CAPABILITIES = ['CHAT', 'TTS', 'STT', 'IMAGE', 'VOICE_CALL'] as const;

export interface AiProvider {
  id: string;
  name: string;
  adapter: string;
  capabilities: string[];
  baseUrl: string;
  model: string | null;
  voice: string | null;
  hasApiKey: boolean;
  apiKeyMask: string | null;
  keyUnreadable?: boolean;
  isActive: boolean;
  isDefault: boolean;
  priority: number;
  createdAt: string;
}
export interface CreateProviderInput {
  name: string;
  adapter: string;
  capabilities: string[];
  baseUrl: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  isActive?: boolean;
  isDefault?: boolean;
  priority?: number;
}

export interface AssistantConfig {
  displayName: string;
  persona: string;
  systemPrompt: string | null;
  greeting: string | null;
  locale: string;
  voiceEnabled: boolean;
  callEnabled: boolean;
  imageEnabled: boolean;
  chartsEnabled: boolean;
  emojiLevel: string;
}

// ── Gateways de pagamento ────────────────────────────────────
export const GATEWAY_PROVIDERS = ['EXPRESS', 'EMIS', 'PROXYPAY', 'REFERENCE', 'GENERIC'] as const;
export interface Gateway {
  id: string;
  provider: string;
  label: string;
  contractRef: string | null;
  merchantId: string | null;
  posId: string | null;
  iban: string | null;
  baseUrl: string | null;
  // Pagamento por referência (contrato EMIS):
  referenceEntity?: string | null;
  environment?: string | null;
  validityDays?: number | null;
  callbackUrl?: string | null;
  isActive: boolean;
  hasApiKey?: boolean;
  apiKeyMask?: string | null;
  createdAt: string;
}
export interface CreateGatewayInput {
  provider: string;
  label: string;
  contractRef?: string;
  merchantId?: string;
  posId?: string;
  iban?: string;
  baseUrl?: string;
  apiKey?: string;
  referenceEntity?: string;
  environment?: 'TEST' | 'PRODUCTION';
  validityDays?: number;
  callbackUrl?: string;
  isActive?: boolean;
}

// ── Fiscal AGT ───────────────────────────────────────────────
export interface AgtExtraField {
  key: string;
  label: string;
  value: string;
  showOnReceipt?: boolean;
  showOnReport?: boolean;
}
export interface AgtConfig {
  subscribed: boolean;
  subscribedAt: string | null;
  environment: string;
  softwareCertificateNumber: string;
  producerTaxId: string;
  producerName: string;
  productId: string;
  productVersion: string;
  sourceId: string;
  taxAccountingBasis: string;
  taxEntity: string;
  saftVersion: string;
  receiptLegend: string | null;
  reportFooter: string | null;
  extraFields: AgtExtraField[];
  // Contrato de comunicação eletrónica com a AGT (DP 71/25) — só o Super Admin configura.
  communicationEnabled: boolean;
  endpointUrl: string | null;
  hasApiKey: boolean;
  apiKeyMask: string | null;
}
/** Chave de assinatura fiscal da plataforma (certificação AGT). */
export interface PlatformSigningStatus {
  hasKey: boolean;
  /** "Versão da Chave Pública" a indicar no portal da AGT (1, 2, … por rotação). */
  keyVersion: number;
  algorithm: string;
  modulusBits: number;
  createdAt: string | null;
  publicKeyFingerprint: string | null;
  previousVersions: number[];
}
export interface UpdateAgtInput {
  environment?: string;
  softwareCertificateNumber?: string;
  producerTaxId?: string;
  producerName?: string;
  productId?: string;
  productVersion?: string;
  sourceId?: string;
  taxAccountingBasis?: string;
  taxEntity?: string;
  saftVersion?: string;
  receiptLegend?: string;
  reportFooter?: string;
  extraFields?: AgtExtraField[];
  communicationEnabled?: boolean;
  endpointUrl?: string;
  /** Texto simples; "" limpa a credencial; omitir mantém a actual. */
  apiKey?: string;
}

/** Estado da comunicação AGT do tenant (painel do gestor). */
export interface AgtCommStatus {
  enabled: boolean;
  configured: boolean;
  pending: number;
  communicated: number;
}
export interface AgtCommResult {
  sent: number;
  failed: number;
  errors: string[];
}

// ── Backup & Restauro ────────────────────────────────────────
export interface BackupMeta {
  id: string;
  kind: 'MANUAL' | 'AUTO';
  created_at: string;
  created_by_name: string | null;
  size_bytes: number;
  tables_meta: Record<string, number>;
}
export interface BackupSettings {
  autoEnabled: boolean;
  frequency: 'DAILY' | 'WEEKLY';
  lastAt: string | null;
}
export interface RestorePreview {
  valid: boolean;
  generatedAt?: string;
  tables: { table: string; rows: number; toInsert: number; toUpdate: number }[];
}
export interface RestoreTableResult { table: string; inserted: number; updated: number; failed: number; errors: string[] }
export interface RestoreResult { applied: boolean; tables: RestoreTableResult[] }

// ── Migração (Vendus/Primavera/Negócio/etc.) ──────────────────
export type MigrationKind = 'products' | 'customers' | 'suppliers' | 'stock';
export interface MigrationPreviewRow { action: 'CREATE' | 'UPDATE'; data: Record<string, unknown> }
export interface MigrationPreview {
  kind: MigrationKind;
  detectedColumns: Record<string, string>;
  unmappedColumns: string[];
  totalRows: number;
  toCreate: number;
  toUpdate: number;
  toSkip: number;
  sample: MigrationPreviewRow[];
  skippedSamples: { row: number; reason: string }[];
  /** Todas as colunas do ficheiro (para corrigir o mapeamento à mão). */
  headers?: string[];
  notes?: string[];
  /** Problemas a ver ANTES de importar. */
  warnings?: string[];
  summary?: { withBarcode: number; withStock: number; stockTotal: number; invalidBarcodes: number; duplicatesInFile: number };
  /** Lojas com coluna de stock própria no ficheiro («Stock - <Loja>»). */
  storeStock?: string[];
}
export interface MigrationApplyResult { kind: MigrationKind; created: number; updated: number; skipped: number; errors: string[]; warnings?: string[] }

// ── Suporte (chat do site) + comentários públicos ───────────
/** Cartões e botões das respostas do assistente. */
export interface AgentCard { title: string; subtitle?: string; price?: string; oldPrice?: string; image?: string | null; url: string; badge?: string }
export interface AgentLink { label: string; url: string }
export interface SupportMsg { id: string; sender: 'VISITOR' | 'BOT' | 'ADMIN'; body: string; created_at: string; cards?: AgentCard[]; links?: AgentLink[] }
export interface SiteFeedback { id: string; author_name: string; body: string; likes: number; dislikes: number; created_at: string }
export interface SiteFeedbackAdmin extends SiteFeedback { seen_by_admin: boolean }
export interface AdminChat {
  id: string; visitor_name: string | null; status: 'BOT' | 'HUMAN' | 'CLOSED' | string;
  unread_admin: number; last_msg_at: string; created_at: string; last_body: string | null;
}
export interface FeedbackStats {
  total: number; positive: number; negative: number; neutral: number;
  perDay: { day: string; count: number }[];
}

/** Evento em tempo real do AGENTE IA (painel de atividade estilo Claude). */
export interface AgentEvent {
  type: 'step_start' | 'step_done' | 'text' | 'attachment' | 'done' | 'error';
  tool?: string;
  args?: Record<string, unknown>;
  summary?: string;
  text?: string;
  file?: { kind: string; name: string; base64: string; mime: string };
  imageBase64?: string;
  guideUrl?: string;
  waLink?: string;
  /** secção do painel a abrir */
  navTo?: string;
  navLabel?: string;
  videoUrl?: string;
}

/** Cliente do tenant (tabela customers — partilhada com o caixa). */
export interface CustomerRow {
  id: string;
  name: string;
  /** Grupo de preço (Vendus). */
  price_group_id?: string | null;
  tax_id?: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  province?: string | null;
  municipality?: string | null;
  is_active: boolean;
  created_at?: string;
  /** Estatísticas de compra (sincronizadas com a caixa/loja). */
  purchases?: number;
  total_spent?: number;
  last_purchase?: string | null;
}

/** Câmara de vigilância configurada. */
/** Cliente com posição GPS (encomenda recente) — Olho de Deus. */
export interface LocatedClient {
  orderId: string; orderNumber: string; status: string; customerName: string;
  lat: number; lng: number; updatedAt: string | null; address: string;
}

/** Câmara pública (Windy Webcams) perto de um ponto do mapa. */
export interface PublicWebcam {
  id: string;
  title: string;
  lat: number;
  lng: number;
  city: string | null;
  image: string | null;
  player: string | null;
  pageUrl: string;
  updatedAt: string | null;
  /** Windy Webcams (com chave) ou OpenStreetMap (sem chave, automático). */
  source?: 'windy' | 'osm';
}
export interface PublicWebcamsResult {
  configured: boolean;
  radiusKm: number;
  /** O raio foi alargado sozinho até encontrar câmaras. */
  expanded?: boolean;
  items: PublicWebcam[];
  error?: string;
  sources?: ('windy' | 'osm')[];
}

export interface CameraRow {
  id: string;
  name: string;
  stream_url: string | null;
  snapshot_url: string | null;
  kind: string;
  conn_type: string;
  device_sn: string | null;
  app_ios: string | null;
  app_android: string | null;
  notes: string | null;
  record: boolean;
  is_active: boolean;
  created_at: string;
  /** Posição no mapa (NUMERIC → string). */
  geo_lat?: string | number | null;
  geo_lng?: string | number | null;
}
export interface CameraInput {
  name: string;
  streamUrl?: string;
  snapshotUrl?: string;
  kind?: string;
  connType?: string;
  deviceSn?: string;
  appIos?: string;
  appAndroid?: string;
  notes?: string;
  record?: boolean;
  isActive?: boolean;
  geoLat?: number | null;
  geoLng?: number | null;
}
// Relatório de vendas do restaurante: comercial vs produção (fatia 7)
export interface RestaurantReportGroup {
  revenue: number; qty: number; lines: number; cost: number;
  margin: number; marginPct: number;
  top: { description: string; qty: number; revenue: number }[];
}
export interface RestaurantSalesReport {
  days: number;
  commercial: RestaurantReportGroup;
  production: RestaurantReportGroup;
}
// Centro de Comando dos SERVIÇOS (oficina/assistência técnica)
export interface ServicesPipelineStage { count: number; value: number }
export interface ServicesDashboard {
  pipeline: {
    open: ServicesPipelineStage; quoted: ServicesPipelineStage; approved: ServicesPipelineStage;
    inProgress: ServicesPipelineStage; ready: ServicesPipelineStage;
  };
  onlinePending: number;
  /** Entregues sem fatura: dinheiro por receber. */
  deliveredUnpaid?: { count: number; value: number };
  oldestInProgress: { days: number; number: string } | null;
  readyToDeliver: { id: string; number: string; customerName: string | null; equipment: string | null; total: number }[];
  equipments: number;
  sales: { total: number; online: number; counter: number; invoices: number };
  mechanic?: { scheduledToday: number; awaitingApproval: number; avgWorkMinutes: number };
}

// ── Publicidade do LPS Kwanza (Super Admin) ──────────────────
export type KwanzaAdSlot = 'HERO' | 'MAIN' | 'MID' | 'VIDEO';
export interface KwanzaAdInput { slot: KwanzaAdSlot; title: string; subtitle: string; buttonLabel: string; link: string; tone: string; sortOrder: number; active: boolean; image?: string; video?: string; companyId?: string | null }
export interface KwanzaAdCompany { id: string; code: string; name: string; nif?: string; status?: string }
export interface KwanzaAdRow extends Omit<KwanzaAdInput, 'image' | 'video' | 'companyId'> { id: string; image: string | null; video: string | null; companyId: string | null; company: KwanzaAdCompany | null }

export interface MediaStorageView {
  enabled: boolean; accountId: string; bucket: string; publicBase: string; accessKeyId: string; hasSecret: boolean; objects: number; bytes: number; pending: number;
  freeBytes?: number;
  byKind?: Record<'imagens' | 'videos' | 'documentos', { count: number; bytes: number }>;
  recent?: { name: string; url: string; mime: string; kind: 'imagens' | 'videos' | 'documentos'; bytes: number; createdAt: string }[];
}
export interface MediaStorageInput { enabled: boolean; accountId: string; bucket: string; publicBase: string; accessKeyId: string; secret?: string }

// ── Backup completo da base de dados (Super Admin) ───────────
export interface PlatformBackupRunRow {
  id: string; kind: 'MANUAL' | 'AUTO'; status: 'RUNNING' | 'OK' | 'FAILED'; startedAt: string; finishedAt: string | null;
  sizeBytes: number; sha256: string; tables: number; rows: number; location: string; error: string; by: string;
}
export interface PlatformBackupOverview {
  autoEnabled: boolean; hasPassphrase: boolean; updatedAt: string; updatedBy: string;
  lastAutoOkAt: string | null; overdue: boolean; runs: PlatformBackupRunRow[];
}

// ── Gestão de Downloads das aplicações (Super Admin) ─────────
export type AppPlatform = 'windows' | 'windows7' | 'windows7-32' | 'android' | 'android-loja' | 'android-kwanza' | 'windows-kwanza' | 'ios';
export interface AppReleaseRow {
  id: string;
  platform: AppPlatform;
  version: string;
  minSupported: string | null;
  fileUrl: string;
  downloadPageUrl: string | null;
  fileSize: number | null;
  sha256: string | null;
  notes: string[];
  fixes: string[];
  requirements: string | null;
  mandatory: boolean;
  published: boolean;
  releasedAt: string;
  createdAt: string;
  updatedAt: string;
}
export interface AppReleaseInput {
  platform: AppPlatform;
  version: string;
  minSupported?: string;
  fileUrl: string;
  downloadPageUrl?: string;
  fileSize?: number;
  sha256?: string;
  notes?: string[];
  fixes?: string[];
  requirements?: string;
  mandatory?: boolean;
  published?: boolean;
}

/** Forma pública de uma versão de app (sem o link direto do ficheiro). */
export interface PublicRelease {
  platform: AppPlatform;
  version: string;
  minSupported: string | null;
  downloadPageUrl: string | null;
  /** Link direto do ficheiro, só para releases do GitHub do próprio sistema (CI). */
  downloadUrl?: string | null;
  fileSize: number | null;
  sha256: string | null;
  notes: string[];
  fixes: string[];
  requirements: string | null;
  mandatory: boolean;
  releasedAt: string;
}

export interface StoreMember {
  id: string; name: string; email: string; phone: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED'; note: string | null; requestedAt: string | null; decidedAt: string | null;
}

export interface AdminNote {
  id: string; kind: string; title: string; body: string | null; section: string | null; ref: string | null; read: boolean; createdAt: string;
}

export interface StoreBanner {
  id: string; title: string; subtitle: string | null; imageUrl: string | null; linkUrl: string | null;
  buttonLabel: string | null; sortOrder: number; isActive: boolean;
}
export type StoreBannerInput = Partial<Omit<StoreBanner, 'id'>>;

export interface AffiliateProductRow { code: string; name: string; percent: number | null }
export interface AffiliateAssociateRow { id: string; name: string; code: string | null; sales: number; pending: number; available: number; paid: number; requested: number }
export interface AffiliateWithdrawalRow { id: string; name: string; amount: number; method: string; details: string | null; status: string; date: string; note: string | null }

/** Verificação em 2 passos (estado da própria conta). */
export interface TwoFaStatus { enabled: boolean; method: 'EMAIL' | 'WHATSAPP' | null; to: string | null; channels: { email: boolean; whatsapp: boolean } }
export interface SecurityView {
  config: { allowEmail: boolean; allowWhatsapp: boolean; waTemplate: string | null; waLang: string; waAuthButton: boolean; codeMinutes: number };
  channels: { email: boolean; whatsapp: boolean };
  stats: { total: number; platform: number; tenant: number; kwanza: number; email: number; whatsapp: number };
}
/** Ataque contado pelo agente de segurança. */
export interface AttackView {
  id: string; at: string; lastAt: string; what: string; where: string; port: string; from: string; ip: string | null; count: number; severity: number; action: string; done: string;
  until: string | null; seen: boolean; door: { id: string; label: string; closable: boolean }; text: string;
}
export interface SecurityExamView { at: string; by: string; ok: number; warn: number; fail: number; items: { id: string; area: string; title: string; state: 'ok' | 'aviso' | 'falha'; detail: string; fix?: string }[] }
export interface DefenseView {
  on: boolean; today: { attacks: number; requests: number; kinds: { kind: string; n: number }[] }; attacks: AttackView[];
  blocks: { ip: string; level: number; watch: boolean; by: string; until: string }[]; doors: { id: string; label: string; closedUntil: string | null }[]; exam: SecurityExamView | null;
}
export interface PayoutRow {
  id: string; amount: number; method: string; details: string | null; status: string; escalation: string | null; note?: string | null;
  createdAt: string; dueAt: string; postponedAt?: string | null; complainedAt: string | null; complaint: string | null; notifiedAt: string | null; extendedUntil: string | null;
  refundedAt: string | null; refundRef: string | null; adminNote: string | null; decidedAt: string | null;
  associate: { name: string; code: string; phone: string; email: string | null };
  company: { id: string; name: string; code: string; email: string; phone: string | null; banned: boolean };
}
export interface PayoutsView {
  counts: { open: number; notified: number; overdue: number; refunded: number; resolved: number; debt: number; banned: number };
  bans: Array<{ companyId: string; name: string; code: string; reason: string; date: string; debt: number; liftAt: string; canLift: boolean }>;
  rows: PayoutRow[];
}

/** Regras dos saques do LPS Kwanza (Super Admin). */
export interface KwanzaRules { dueHours: number; weekendMode: 'MONDAY_END' | 'SAME'; extendHours: number; postponeMaxDays: number; postponeReasonMin: number; banDays: number }

// ── Motor fiscal (LPS / Cegid Vendus / suspenso) ─────────────────────────────
export type FiscalEngineCode = 'LPS' | 'VENDUS' | 'SUSPENSO';
export interface FiscalEngineEffective { engine: FiscalEngineCode; reason: string; legacy: boolean }
export interface FiscalEngineValidity { status: 'CONFIRMADO' | 'PENDENTE' | 'EXPIRADO'; daysLeft: number | null; missing: string[] }
export interface FiscalEngineSettingsView {
  vendusEnabled: boolean; vendusBaseUrl: string; vendusApiVersion: string;
  providerProducer: string; providerSoftware: string; providerValidationNo: string; providerFeCertNo: string; providerFeCertified?: boolean; providerVersion: string;
  providerValidFrom: string | null; providerValidUntil: string | null; providerEvidenceUrl: string; providerEvidenceId: string | null;
  providerVerifiedAt: string | null; providerVerifiedBy: string; alertDays: number[];
  lpsValidationNo: string; lpsValidationVersion: string; lpsEvidenceId: string | null; lpsTestsApprovedAt: string | null; lpsConfirmedAt: string | null; lpsConfirmedBy: string;
}
export interface FiscalEngineOverview {
  settings: FiscalEngineSettingsView;
  validity: FiscalEngineValidity;
  lpsValidation: { ok: boolean; missing: string[] };
  alerts: { level: 'info' | 'warn' | 'bad'; text: string }[];
  companies: { id: string; name: string; nif: string; engine: FiscalEngineCode; effective: FiscalEngineEffective; indicator: string; canActivate: boolean }[];
}
export interface FiscalEngineLink {
  engine: FiscalEngineCode; taxpayerNif: string; suspendedReason: string; apiKeyMask: string; apiKeySetAt: string | null;
  accountId: string; accountCompany: string; accountFiscalId: string; accountCountry: string; accountAddress: string;
  storeId: string; registerId: string; registerTitle: string; registerType: string; registerSubscription: string; registerExpires: string;
  paymentMap: Record<string, string>; taxMap: Record<string, string>;
  feConfirmedAt: string | null; feConfirmedBy: string; lastTestAt: string | null; lastTestOk: boolean; lastTestCode: string; lastTestMessage: string;
  testsPassedAt: string | null; activatedAt: string | null; activatedBy: string; health: { code?: string; at?: string; message?: string };
}
export interface FiscalEngineCompanyDetail {
  company: { id: string; name: string; nif: string; companyNif: string };
  engine: FiscalEngineCode; effective: FiscalEngineEffective; indicator: string;
  checks: { key: string; ok: boolean }[]; canActivate: boolean; validity: FiscalEngineValidity; link: FiscalEngineLink | null;
}
export interface FiscalEngineCatalog {
  registers: { id: string; title: string; store_id: number; type: string; status: string; subscription_active: string }[];
  stores: { id: string; title: string; status: string }[];
  taxes: { id: string; rate: number; country: string; title: string }[];
  exemptions: { id: string; text: string }[];
  paymentMethods: { id: string; title: string; type: string }[];
}
export interface FiscalEngineDocSummary { id: string; state: string; number: string | null; pdf: boolean; error: string | null }
export interface FiscalEngineDocRow {
  id: string; kind: string; mode: string; state: string; attempts: number; vendus_id: string | null; doc_type: string | null; number: string | null;
  doc_date: string | null; amount_gross: string | null; amount_net: string | null; hash: string | null; divergence: string | null;
  last_error: string | null; last_error_code: string | null; created_at: string; updated_at: string; has_pdf: boolean; internal_number: string | null; invoice_id: string | null;
  /** Número AGT do documento (bloco `agt` do Vendus). Não prova que a AGT já o aceitou. */
  agt_number?: string | null;
  /** Onde e quem vendeu (só no sistema; não vai no documento fiscal). */
  store_name?: string | null; register_name?: string | null; cashier_name?: string | null;
}
export interface FiscalEngineDocDetail extends FiscalEngineDocRow {
  events: { state: string; detail: string; at: string }[]; tx_id: string; external_reference: string; qrcode_data: string | null; pdf_sha256: string | null;
}
export interface FiscalEngineBadge { vendus: boolean; provider?: string; software?: string; validationNo?: string; feCertNo?: string; validUntil?: string | null }
export interface FiscalEngineTenantStatus {
  engine: FiscalEngineCode; effective: FiscalEngineEffective; indicator: string; checks: { key: string; ok: boolean }[];
  validity: { status: string; daysLeft: number | null };
  account: { company: string; fiscalId: string; country: string; register: string } | null;
  counts: Record<string, number>;
}
export interface FiscalEngineSyncResult { created: number; linked: number; updated: number; skipped: number; errors: string[] }
export interface FiscalEngineSaft { id: string; year: number; month: number; sha256: string; valid: boolean; issues: string[]; header: Record<string, string>; fetched_at?: string; fetchedAt?: string; size?: number }

/** Contabilidade (como o Vendus): Listagem de Documentos, Mapa de Impostos, etc. */
export interface AccDocRow { id: string; number: string; doc_type: string; date: string; status: string; customer_name: string | null; customer_tax_id: string | null; method: string; net: number; iva: number; gross: number; taxes: { code: string; rate: number; iva: number }[] }
export interface AccDocuments { from: string; to: string; types: string[]; rows: AccDocRow[]; total: number; limit: number; ivaByType: { doc_type: string; rate: number; iva: number }[]; totalsByType: { doc_type: string; docs: number; net: number; iva: number; gross: number }[] }
export interface AccTaxRow { doc_type?: string; code: string; rate: number; docs: number; iva: number; base: number; total: number }
export interface AccTaxMap { from: string; to: string; rows: AccTaxRow[]; byType: AccTaxRow[] }
export interface AccProductLine { id: string; line: number; number: string; doc_type: string; at: string; customer_name: string | null; customer_tax_id: string | null; code: string; description: string; qty: number; iva_code: string; rate: number; iva: number; base: number; unit: number; total: number }
export interface AccProductLines { from: string; to: string; rows: AccProductLine[]; total: number; limit: number; totals: { qty: number; iva: number; base: number; total: number } }
export interface AccDailySales { from: string; to: string; rows: { store_name: string; code: string; description: string; qty: number; net: number; gross: number }[] }
export interface AccPaymentTypes { from: string; to: string; rows: { store_name: string; register: string; method: string; count: number; total: number }[] }
export interface AccSupplierTaxMap { from: string; to: string; rows: { rate: number; label: string; products: number; iva: number; base: number; total: number }[] }

export interface KwanzaIdentityRow { id: string; name: string; phone: string; code: string; taxId: string | null; taxIdVerified: boolean; idCheckStatus: string; idCheckNote: string | null; status: string; province: string | null; createdAt: string; hasDocument: boolean }

export interface KwanzaAssociateAdmin { id: string; name: string; phone: string; email: string | null; code: string; taxId: string | null; taxIdVerified: boolean; idCheckStatus: string; status: string; province: string | null; municipality: string | null; address: string | null; bio: string | null; createdAt: string; updatedAt: string; stats: { affiliations: number; published: number; sales: number; commissions: number; openWithdrawals: number } }
export type KwanzaAssociateEdit = Partial<{ name: string; phone: string; email: string; taxId: string; taxIdVerified: boolean; province: string; municipality: string; address: string; bio: string }>;

export interface KwanzaPlatformChat { associateId: string; name: string; phone: string; code: string; photoUrl: string | null; last: string; at: string; unread: number }
export interface KwanzaPlatformMsg { id: string; sender: 'ASSOCIATE' | 'PLATFORM' | 'COMPANY'; senderName: string; body: string; createdAt: string }
