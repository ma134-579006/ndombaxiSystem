-- NEXUS ERP — Template de schema por tenant (Fase 1: Fundação)
-- O provisioning service substitui {{SCHEMA}} pelo nome do schema do tenant
-- (ex: tenant_a1b2c3d4) e executa este DDL ao criar a empresa.
-- Fases seguintes adicionam: products, sales, invoices, inventory,
-- customers, employees, reports, etc.

CREATE SCHEMA IF NOT EXISTS "{{SCHEMA}}";

-- ── Lojas da empresa ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."stores" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  address     TEXT,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT stores_code_unique UNIQUE (code)
);

-- ── Utilizadores da empresa (níveis 1..6 do RBAC) ────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."users" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email          TEXT NOT NULL,
  password_hash  TEXT NOT NULL,            -- Argon2id
  name           TEXT NOT NULL,
  role           TEXT NOT NULL,            -- COMPANY_ADMIN..ATTENDANT
  pin_hash       TEXT,                     -- PIN 6 dígitos p/ POS (Argon2id)
  store_id       UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  two_fa_secret  TEXT,
  two_fa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins  INT NOT NULL DEFAULT 0,
  locked_until   TIMESTAMPTZ,
  last_login_at  TIMESTAMPTZ,
  must_reset_pw  BOOLEAN NOT NULL DEFAULT TRUE,  -- credenciais temporárias
  commission_rate NUMERIC(5,2) NOT NULL DEFAULT 0, -- % de comissão sobre vendas
  theme          TEXT NOT NULL DEFAULT '',  -- preferência de tema (por utilizador)
  photo_url      TEXT,                      -- foto/avatar do utilizador (data-URI ou URL)
  cart_draft     JSONB,                     -- rascunho do carrinho do operador (persiste em qualquer dispositivo)
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_email_unique UNIQUE (email)
);

CREATE INDEX IF NOT EXISTS users_role_idx ON "{{SCHEMA}}"."users"(role);
CREATE INDEX IF NOT EXISTS users_store_idx ON "{{SCHEMA}}"."users"(store_id);

-- ════════════════════════════════════════════════════════════
-- Fase 2 — POS + facturação fiscal AGT (§4, §7)
-- ════════════════════════════════════════════════════════════

-- ── Categorias de produto ────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."product_categories" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  parent_id   UUID REFERENCES "{{SCHEMA}}"."product_categories"(id) ON DELETE SET NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Produtos ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."products" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code         TEXT NOT NULL,
  barcode      TEXT,
  name         TEXT NOT NULL,
  description  TEXT,
  category_id  UUID REFERENCES "{{SCHEMA}}"."product_categories"(id) ON DELETE SET NULL,
  brand        TEXT,                          -- marca do produto (para relatórios "por marca")
  iva_code     TEXT NOT NULL DEFAULT 'NOR',  -- NOR/RED/ISE/OUT (§7.1)
  exemption_reason TEXT,                       -- motivo de isenção (obrigatório p/ ISE/OUT)
  exemption_code   TEXT,                       -- código AGT do motivo (opcional)
  unit_price   NUMERIC(14,2) NOT NULL,        -- preço NET de venda (sem IVA), AOA
  cost_price   NUMERIC(14,2) NOT NULL DEFAULT 0, -- custo unitário (p/ lucro), AOA
  stock_qty    NUMERIC(14,3) NOT NULL DEFAULT 0,
  -- TRUE = stock central partilhado (1 pool = stock_qty, vendível por qualquer loja);
  -- FALSE = stock por loja (cada loja vê/baixa o seu próprio saldo em stock_items).
  shared_stock BOOLEAN NOT NULL DEFAULT FALSE,
  image_url    TEXT,                          -- imagem principal (loja online)
  gallery      JSONB NOT NULL DEFAULT '[]',   -- imagens adicionais [url, ...]
  show_online  BOOLEAN NOT NULL DEFAULT TRUE, -- aparece na montra/loja online
  is_ingredient BOOLEAN NOT NULL DEFAULT FALSE, -- matéria-prima: NÃO se vende (só ficha técnica)
  unit         TEXT,                           -- unidade de medida (un, kg, g, L, ml, fatia, folha…)
  active_ingredient     TEXT,                  -- princípio ativo (farmácia)
  requires_prescription BOOLEAN NOT NULL DEFAULT FALSE, -- exige receita médica (farmácia)
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT products_code_unique UNIQUE (code)
);

-- ── Clientes ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."customers" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_id      TEXT,                          -- NIF (NULL = consumidor final)
  name        TEXT NOT NULL,
  email       TEXT,
  phone       TEXT,
  address     TEXT,
  province     TEXT,                          -- perfil do cliente da loja online
  municipality TEXT,
  neighborhood TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Séries fiscais (numeração sequencial + cadeia de hash) ───
-- Garante numeração "FT A/2025/0001" sem saltos e o encadeamento
-- de hash por série (§7). Allocação atómica via UPDATE ... RETURNING.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."fiscal_series" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type       TEXT NOT NULL,              -- FT/FS/NC/ND/RC/GR/ORC
  series         TEXT NOT NULL,              -- ex: "A"
  year           INT  NOT NULL,
  last_sequence  INT  NOT NULL DEFAULT 0,
  last_hash      TEXT NOT NULL DEFAULT '0000000000000000000000000000000000000000000000000000000000000000',
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_series_unique UNIQUE (doc_type, series, year)
);

-- ── Contadores de documentos NÃO fiscais (PO, encomendas web) ─
-- Numeração sequencial atómica por (kind, year) sem race conditions:
-- INSERT ... ON CONFLICT DO UPDATE ... RETURNING incrementa e devolve numa
-- única operação atómica (substitui o frágil COUNT(*)+1).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."document_counters" (
  kind           TEXT NOT NULL,              -- ex: 'PO', 'WEB'
  year           INT  NOT NULL,
  last_sequence  INT  NOT NULL DEFAULT 0,
  CONSTRAINT document_counters_pk PRIMARY KEY (kind, year)
);

-- ── Documentos fiscais (facturas) ────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."invoices" (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number            TEXT NOT NULL,           -- "FT A/2025/0001"
  doc_type          TEXT NOT NULL,
  series            TEXT NOT NULL,
  year              INT  NOT NULL,
  sequence          INT  NOT NULL,
  invoice_date      DATE NOT NULL,
  operation_date    DATE,                  -- data da compra original (documento retroativo)
  system_entry_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  store_id          UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  cashier_id        UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  customer_id       UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  customer_tax_id   TEXT,
  net_total         NUMERIC(14,2) NOT NULL,
  iva_total         NUMERIC(14,2) NOT NULL,
  gross_total       NUMERIC(14,2) NOT NULL,
  signable_string   TEXT NOT NULL,           -- string assinada (§7)
  previous_hash     TEXT NOT NULL,
  hash              TEXT NOT NULL,
  signature         TEXT,                    -- assinatura RSA-2048 base64 (Fase 9)
  signature_key_version INT,                  -- versão da chave de assinatura usada
  status            TEXT NOT NULL DEFAULT 'N', -- N=normal, A=anulado (validade fiscal)
  doc_state         TEXT NOT NULL DEFAULT 'ISSUED', -- ciclo de vida (DP 71/25): ISSUED|PAID|PARTIALLY_PAID|ANNULLED
  communicated_at   TIMESTAMPTZ,              -- quando comunicado à AGT (preparação p/ faturação eletrónica)
  source_invoice_id UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL, -- NC → fatura de origem
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invoices_number_unique UNIQUE (number)
);

CREATE INDEX IF NOT EXISTS invoices_date_idx ON "{{SCHEMA}}"."invoices"(invoice_date);
CREATE INDEX IF NOT EXISTS invoices_series_idx ON "{{SCHEMA}}"."invoices"(doc_type, series, year, sequence);

-- ── Chaves de assinatura digital RSA-2048 (§7, requisito AGT) ─
-- Cada empresa assina os documentos com a sua chave privada. A chave privada
-- é guardada cifrada (AES-256-GCM via CONFIG_ENCRYPTION_KEY); a pública pode
-- ser exportada para verificação. Versão incremental permite rotação de chaves
-- mantendo a verificação dos documentos antigos.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."fiscal_signing_keys" (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key_version       INT  NOT NULL,
  algorithm         TEXT NOT NULL DEFAULT 'RSA-SHA256',
  public_key        TEXT NOT NULL,            -- PEM SPKI
  private_key_enc   TEXT NOT NULL,            -- PEM PKCS8 cifrado (v1:…)
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_signing_keys_version_unique UNIQUE (key_version)
);
-- Apenas uma chave activa de cada vez.
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_signing_keys_active_idx
  ON "{{SCHEMA}}"."fiscal_signing_keys"(is_active) WHERE is_active = TRUE;

-- ── Linhas dos documentos ────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."invoice_items" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       UUID NOT NULL REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE CASCADE,
  line_number      INT  NOT NULL,
  product_id       UUID REFERENCES "{{SCHEMA}}"."products"(id),   -- NO ACTION de proposito: as regras fiscais (DO INSTEAD NOTHING em UPDATE) partem o SET NULL
  product_code     TEXT NOT NULL,
  description      TEXT NOT NULL,
  quantity         NUMERIC(14,3) NOT NULL,
  unit_price       NUMERIC(14,2) NOT NULL,
  iva_code         TEXT NOT NULL,
  iva_rate         NUMERIC(5,2) NOT NULL,
  discount_rate    NUMERIC(5,4) NOT NULL DEFAULT 0,
  net_amount       NUMERIC(14,2) NOT NULL,
  iva_amount       NUMERIC(14,2) NOT NULL,
  gross_amount     NUMERIC(14,2) NOT NULL,
  unit_cost        NUMERIC(14,2) NOT NULL DEFAULT 0, -- custo no momento da venda (lucro)
  exemption_reason TEXT,
  exemption_code   TEXT
);

CREATE INDEX IF NOT EXISTS invoice_items_invoice_idx ON "{{SCHEMA}}"."invoice_items"(invoice_id);

-- IMUTABILIDADE LEGAL (Decreto Presidencial 71/25): um documento fiscal emitido
-- NUNCA pode ser eliminado. A anulação faz-se por estado 'A' + nota de crédito.
-- A regra DO INSTEAD NOTHING torna o DELETE tecnicamente SEM EFEITO (a linha
-- sobrevive sempre), garantindo a imutabilidade exigida ao nível da base de dados.
CREATE OR REPLACE RULE fiscal_no_delete_invoices AS ON DELETE TO "{{SCHEMA}}"."invoices" DO INSTEAD NOTHING;
CREATE OR REPLACE RULE fiscal_no_delete_invoice_items AS ON DELETE TO "{{SCHEMA}}"."invoice_items" DO INSTEAD NOTHING;

-- Defesa em profundidade (DP 71/25): os CAMPOS FISCAIS de um documento emitido
-- também não podem ser reescritos por UPDATE (números, datas, totais, hash,
-- assinatura). Só o ciclo de vida muda: status, doc_state e communicated_at.
-- Um UPDATE que tente alterar campos core fica SEM EFEITO (a cadeia de hash
-- continua a detetar; esta regra passa a IMPEDIR).
CREATE OR REPLACE RULE fiscal_no_update_invoices AS ON UPDATE TO "{{SCHEMA}}"."invoices"
  WHERE NEW.number            IS DISTINCT FROM OLD.number
     OR NEW.doc_type          IS DISTINCT FROM OLD.doc_type
     OR NEW.series            IS DISTINCT FROM OLD.series
     OR NEW.year              IS DISTINCT FROM OLD.year
     OR NEW.sequence          IS DISTINCT FROM OLD.sequence
     OR NEW.invoice_date      IS DISTINCT FROM OLD.invoice_date
     OR NEW.operation_date    IS DISTINCT FROM OLD.operation_date
     OR NEW.system_entry_date IS DISTINCT FROM OLD.system_entry_date
     OR NEW.customer_tax_id   IS DISTINCT FROM OLD.customer_tax_id
     OR NEW.net_total         IS DISTINCT FROM OLD.net_total
     OR NEW.iva_total         IS DISTINCT FROM OLD.iva_total
     OR NEW.gross_total       IS DISTINCT FROM OLD.gross_total
     OR NEW.signable_string   IS DISTINCT FROM OLD.signable_string
     OR NEW.previous_hash     IS DISTINCT FROM OLD.previous_hash
     OR NEW.hash              IS DISTINCT FROM OLD.hash
     OR NEW.signature         IS DISTINCT FROM OLD.signature
     OR NEW.source_invoice_id IS DISTINCT FROM OLD.source_invoice_id
  DO INSTEAD NOTHING;
-- As linhas de um documento emitido nunca são alteradas (nenhum fluxo o faz).
CREATE OR REPLACE RULE fiscal_no_update_invoice_items AS ON UPDATE TO "{{SCHEMA}}"."invoice_items" DO INSTEAD NOTHING;

-- ════════════════════════════════════════════════════════════
-- Fase 3 — ERP base: fornecedores, armazéns, stock, compras (§5)
-- ════════════════════════════════════════════════════════════

-- ── Fornecedores ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."suppliers" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  nif         TEXT,
  email       TEXT,
  phone       TEXT,
  address     TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT suppliers_code_unique UNIQUE (code)
);

-- ── Armazéns ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."warehouses" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  store_id    UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT warehouses_code_unique UNIQUE (code)
);

-- ── Saldos de stock por (produto, armazém) ───────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."stock_items" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE CASCADE,
  quantity     NUMERIC(14,3) NOT NULL DEFAULT 0,
  min_qty      NUMERIC(14,3) NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT stock_items_unique UNIQUE (product_id, warehouse_id)
);

-- ── Livro de movimentos de stock (append-only) ───────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."stock_movements" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,
  warehouse_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,            -- IN/OUT/ADJUST/TRANSFER
  quantity      NUMERIC(14,3) NOT NULL,   -- sinal: +entrada / -saída
  unit_cost     NUMERIC(14,2),
  balance_after NUMERIC(14,3) NOT NULL,
  reference     TEXT,                     -- ex: "PO FT.../venda"
  reference_id  UUID,
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON "{{SCHEMA}}"."stock_movements"(product_id, warehouse_id);

-- ── Encomendas de compra ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."purchase_orders" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number        TEXT NOT NULL,
  supplier_id   UUID NOT NULL REFERENCES "{{SCHEMA}}"."suppliers"(id) ON DELETE RESTRICT,
  warehouse_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE RESTRICT,
  status        TEXT NOT NULL DEFAULT 'DRAFT', -- DRAFT/CONFIRMED/RECEIVED/CANCELLED
  order_date    DATE NOT NULL DEFAULT CURRENT_DATE,
  expected_date DATE,
  net_total     NUMERIC(14,2) NOT NULL DEFAULT 0,
  iva_total     NUMERIC(14,2) NOT NULL DEFAULT 0,
  gross_total   NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes         TEXT,
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_number_unique UNIQUE (number)
);

CREATE INDEX IF NOT EXISTS purchase_orders_supplier_idx ON "{{SCHEMA}}"."purchase_orders"(supplier_id);
CREATE INDEX IF NOT EXISTS purchase_orders_status_idx ON "{{SCHEMA}}"."purchase_orders"(status);

-- ── Linhas das encomendas de compra ──────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."purchase_order_items" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id         UUID NOT NULL REFERENCES "{{SCHEMA}}"."purchase_orders"(id) ON DELETE CASCADE,
  line_number   INT  NOT NULL,
  product_id    UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code  TEXT NOT NULL,
  description   TEXT NOT NULL,
  quantity      NUMERIC(14,3) NOT NULL,
  unit_cost     NUMERIC(14,2) NOT NULL,
  iva_code      TEXT NOT NULL,
  iva_rate      NUMERIC(5,2) NOT NULL,
  net_amount    NUMERIC(14,2) NOT NULL,
  iva_amount    NUMERIC(14,2) NOT NULL,
  gross_amount  NUMERIC(14,2) NOT NULL,
  received_qty  NUMERIC(14,3) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS purchase_order_items_po_idx ON "{{SCHEMA}}"."purchase_order_items"(po_id);

-- ════════════════════════════════════════════════════════════
-- Fase 4 — E-Commerce: encomendas online (§6)
-- ════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."web_orders" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     TEXT NOT NULL,
  customer_id      UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT,
  customer_phone   TEXT,
  customer_tax_id  TEXT,
  shipping_address TEXT,
  -- Localização do cliente (Angola): província / município / bairro
  province         TEXT,
  municipality     TEXT,
  neighborhood     TEXT,
  payment_method   TEXT,                            -- BANK_TRANSFER/REFERENCE/MULTICAIXA_EXPRESS/CASH
  payment_entity    TEXT,                           -- Entidade EMIS (5 díg.) da referência gerada
  payment_reference TEXT,                           -- Referência Multicaixa gerada para esta encomenda
  status           TEXT NOT NULL DEFAULT 'PENDING', -- PENDING/PAID/SHIPPED/DELIVERED/CANCELLED
  -- COZINHA (restauração): a encomenda online entra no KDS; o cozinheiro dá um
  -- tempo estimado e avança a produção (NEW→PREPARING→READY).
  prep_eta_min     INT,
  kitchen_status   TEXT NOT NULL DEFAULT 'NEW',
  kitchen_at       TIMESTAMPTZ,
  net_total        NUMERIC(14,2) NOT NULL,
  iva_total        NUMERIC(14,2) NOT NULL,
  gross_total      NUMERIC(14,2) NOT NULL,
  invoice_id       UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  -- Localização GPS do cliente (entrega) — capturada no checkout e em tempo real
  geo_lat          NUMERIC(10,7),
  geo_lng          NUMERIC(10,7),
  geo_accuracy     NUMERIC(8,2),
  geo_source       TEXT,
  geo_ref_lat      NUMERIC(10,7),
  geo_ref_lng      NUMERIC(10,7),
  geo_ref_acc      NUMERIC(8,2),
  geo_updated_at   TIMESTAMPTZ,
  geo_consent      BOOLEAN NOT NULL DEFAULT FALSE,
  delivery_method  TEXT NOT NULL DEFAULT 'DELIVERY', -- PICKUP (levantar na loja) / DELIVERY
  notes            TEXT,                             -- observações do cliente
  -- RESERVA de pagamento (anti-corrida): carimbada atomicamente quando um
  -- processo começa a emitir a fatura; impede que dois callbacks/aprovações
  -- simultâneos emitam DUAS faturas fiscais para a mesma encomenda.
  payment_claimed_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT web_orders_number_unique UNIQUE (order_number)
);

CREATE INDEX IF NOT EXISTS web_orders_status_idx ON "{{SCHEMA}}"."web_orders"(status);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."web_order_items" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      UUID NOT NULL REFERENCES "{{SCHEMA}}"."web_orders"(id) ON DELETE CASCADE,
  line_number   INT  NOT NULL,
  product_id    UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code  TEXT NOT NULL,
  description   TEXT NOT NULL,
  quantity      NUMERIC(14,3) NOT NULL,
  unit_price    NUMERIC(14,2) NOT NULL,
  iva_code      TEXT NOT NULL,
  iva_rate      NUMERIC(5,2) NOT NULL,
  net_amount    NUMERIC(14,2) NOT NULL,
  iva_amount    NUMERIC(14,2) NOT NULL,
  gross_amount  NUMERIC(14,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS web_order_items_order_idx ON "{{SCHEMA}}"."web_order_items"(order_id);

-- ════════════════════════════════════════════════════════════
-- Fase 6 — Recursos Humanos & Processamento Salarial (§ RH)
-- ════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."employees" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_number  TEXT NOT NULL,
  full_name        TEXT NOT NULL,
  tax_id           TEXT,                       -- NIF
  inss_number      TEXT,                       -- nº de Segurança Social
  position         TEXT,                       -- função/cargo
  department       TEXT,
  store_id         UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  hire_date        DATE NOT NULL DEFAULT CURRENT_DATE,
  termination_date DATE,
  base_salary      NUMERIC(14,2) NOT NULL DEFAULT 0,
  taxable_allowances NUMERIC(14,2) NOT NULL DEFAULT 0,  -- subsídios sujeitos
  exempt_allowances  NUMERIC(14,2) NOT NULL DEFAULT 0,  -- subsídios isentos
  bonus            NUMERIC(14,2) NOT NULL DEFAULT 0,    -- bónus (sujeito a INSS/IRT)
  absence_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0, -- % de desconto por faltas
  iban             TEXT,
  photo_url        TEXT,                                -- foto do funcionário (data-URI/URL)
  user_id          UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL, -- login associado (p/ consumo próprio)
  status           TEXT NOT NULL DEFAULT 'ACTIVE',      -- ACTIVE/SUSPENDED/TERMINATED
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT employees_number_unique UNIQUE (employee_number)
);

CREATE INDEX IF NOT EXISTS employees_status_idx ON "{{SCHEMA}}"."employees"(status);

-- Consumo próprio dos funcionários (descontado no salário em RH).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."employee_consumptions" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  employee_id     UUID REFERENCES "{{SCHEMA}}"."employees"(id) ON DELETE SET NULL,
  staff_name      TEXT NOT NULL,
  product_id      UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code    TEXT NOT NULL,
  description     TEXT NOT NULL,
  quantity        NUMERIC(14,3) NOT NULL,
  unit_price      NUMERIC(14,2) NOT NULL,
  total           NUMERIC(14,2) NOT NULL,
  reason          TEXT NOT NULL DEFAULT 'SELF_CONSUMPTION',
  status          TEXT NOT NULL DEFAULT 'PENDING',
  payroll_item_id UUID,
  store_id        UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS emp_consumption_user_idx   ON "{{SCHEMA}}"."employee_consumptions"(user_id);
CREATE INDEX IF NOT EXISTS emp_consumption_status_idx ON "{{SCHEMA}}"."employee_consumptions"(status);

-- Adiantamento salarial (pedido do funcionário → aprovação do gestor → desconto na folha).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."salary_advances" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  employee_id     UUID REFERENCES "{{SCHEMA}}"."employees"(id) ON DELETE SET NULL,
  staff_name      TEXT NOT NULL,
  amount          NUMERIC(14,2) NOT NULL,
  reason          TEXT,
  status          TEXT NOT NULL DEFAULT 'PENDING', -- PENDING/APPROVED/REJECTED/DEDUCTED
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by     UUID,
  reviewer_name   TEXT,
  reviewed_at     TIMESTAMPTZ,
  review_note     TEXT,
  payroll_item_id UUID,
  period_year     INT,
  period_month    INT,
  store_id        UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  disbursed_at    TIMESTAMPTZ,
  disbursed_session_id UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS salary_advance_user_idx   ON "{{SCHEMA}}"."salary_advances"(user_id);
CREATE INDEX IF NOT EXISTS salary_advance_status_idx ON "{{SCHEMA}}"."salary_advances"(status);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payroll_runs" (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period_year          INT  NOT NULL,
  period_month         INT  NOT NULL,          -- 1..12
  status               TEXT NOT NULL DEFAULT 'PROCESSED', -- PROCESSED/PAID/CANCELLED
  employee_count       INT  NOT NULL DEFAULT 0,
  gross_total          NUMERIC(16,2) NOT NULL DEFAULT 0,
  inss_employee_total  NUMERIC(16,2) NOT NULL DEFAULT 0,
  inss_employer_total  NUMERIC(16,2) NOT NULL DEFAULT 0,
  irt_total            NUMERIC(16,2) NOT NULL DEFAULT 0,
  net_total            NUMERIC(16,2) NOT NULL DEFAULT 0,
  employer_cost_total  NUMERIC(16,2) NOT NULL DEFAULT 0,
  processed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at              TIMESTAMPTZ,
  CONSTRAINT payroll_runs_period_unique UNIQUE (period_year, period_month)
);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payroll_items" (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id             UUID NOT NULL REFERENCES "{{SCHEMA}}"."payroll_runs"(id) ON DELETE CASCADE,
  employee_id        UUID NOT NULL REFERENCES "{{SCHEMA}}"."employees"(id) ON DELETE CASCADE,
  employee_number    TEXT NOT NULL,
  employee_name      TEXT NOT NULL,
  base_salary        NUMERIC(14,2) NOT NULL,
  taxable_allowances NUMERIC(14,2) NOT NULL DEFAULT 0,
  exempt_allowances  NUMERIC(14,2) NOT NULL DEFAULT 0,
  gross_salary       NUMERIC(14,2) NOT NULL,
  inss_base          NUMERIC(14,2) NOT NULL,
  inss_employee      NUMERIC(14,2) NOT NULL,
  inss_employer      NUMERIC(14,2) NOT NULL,
  irt_base           NUMERIC(14,2) NOT NULL,
  irt                NUMERIC(14,2) NOT NULL,
  other_deductions   NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_deductions   NUMERIC(14,2) NOT NULL,
  net_salary         NUMERIC(14,2) NOT NULL,
  employer_cost      NUMERIC(14,2) NOT NULL,
  CONSTRAINT payroll_items_run_employee_unique UNIQUE (run_id, employee_id)
);

CREATE INDEX IF NOT EXISTS payroll_items_run_idx ON "{{SCHEMA}}"."payroll_items"(run_id);

-- ════════════════════════════════════════════════════════════
-- Fase 8 — White-label / Page Builder (§8) + Pagamentos da loja
-- ════════════════════════════════════════════════════════════

-- Definições visuais/branding da montra (linha única por tenant).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."site_settings" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_name      TEXT,
  tagline         TEXT,
  logo_url        TEXT,
  favicon_url     TEXT,
  primary_color   TEXT NOT NULL DEFAULT '#0F62FE',
  secondary_color TEXT NOT NULL DEFAULT '#1E1E1E',
  contact_email   TEXT,
  contact_phone   TEXT,
  address         TEXT,
  social          JSONB,                        -- { facebook, instagram, whatsapp, ... }
  custom_css      TEXT,
  receipt_message TEXT,                        -- dizeres livres no rodapé do recibo/relatório
  default_iva_code TEXT NOT NULL DEFAULT 'NOR', -- IVA aplicado quando o produto escolhe 'Automático'
  clinical_iva_code TEXT NOT NULL DEFAULT 'NOR', -- IVA dos atos de saúde (consultas/exames/internamento): NOR ou ISE
  setup_completed BOOLEAN NOT NULL DEFAULT TRUE, -- false até a empresa concluir o setup obrigatório (logo/nome/código/NIF)
  -- Várias lojas: uma empresa NOVA nasce com cada loja separada (ver a migração para as que já existiam).
  share_products  BOOLEAN NOT NULL DEFAULT FALSE,
  share_stock     BOOLEAN NOT NULL DEFAULT FALSE,
  is_published    BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Páginas construídas no editor (blocos JSON renderizados pelo frontend).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."site_pages" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          TEXT NOT NULL,
  title         TEXT NOT NULL,
  blocks        JSONB NOT NULL DEFAULT '[]',    -- [{ type, props }]
  is_published  BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order    INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT site_pages_slug_unique UNIQUE (slug)
);

-- Métodos de pagamento configurados pelo gestor/admin da loja.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payment_methods" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type             TEXT NOT NULL,               -- BANK_TRANSFER/REFERENCE/MULTICAIXA_EXPRESS/CASH
  label            TEXT NOT NULL,
  instructions     TEXT,
  bank_name        TEXT,
  iban             TEXT,
  account_holder   TEXT,
  reference_entity TEXT,
  reference_number TEXT,
  express_phone    TEXT,
  callback_secret  TEXT,                        -- segredo do callback EMIS do GESTOR (encomendas)
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order       INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_methods_active_idx ON "{{SCHEMA}}"."payment_methods"(is_active);

-- Comprovativos de pagamento enviados pelo cliente; o gestor revê e aprova.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payment_proofs" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      UUID NOT NULL REFERENCES "{{SCHEMA}}"."web_orders"(id) ON DELETE CASCADE,
  method_type   TEXT NOT NULL,
  amount        NUMERIC(14,2),
  reference     TEXT,                           -- nº de operação/referência indicado pelo cliente
  file_name     TEXT,
  file_mime     TEXT,
  file_url      TEXT,                           -- URL externa OU
  file_data     TEXT,                           -- conteúdo base64 (comprovativo)
  status        TEXT NOT NULL DEFAULT 'PENDING',-- PENDING/APPROVED/REJECTED
  note          TEXT,                           -- nota do gestor na revisão
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by   UUID,
  reviewed_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS payment_proofs_order_idx ON "{{SCHEMA}}"."payment_proofs"(order_id);
CREATE INDEX IF NOT EXISTS payment_proofs_status_idx ON "{{SCHEMA}}"."payment_proofs"(status);

-- Conversa em tempo real entre o cliente e o gestor da loja, por encomenda.
-- Quando nenhum membro da equipa está online, o OpenManus responde (sender_type=ASSISTANT).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."order_messages" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     UUID NOT NULL REFERENCES "{{SCHEMA}}"."web_orders"(id) ON DELETE CASCADE,
  sender_type  TEXT NOT NULL,                 -- CUSTOMER / STAFF / ASSISTANT
  sender_id    UUID,                          -- users.id quando STAFF
  sender_name  TEXT NOT NULL,
  body         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_messages_order_idx ON "{{SCHEMA}}"."order_messages"(order_id, created_at);

-- ════════════════════════════════════════════════════════════
-- CAIXA (turnos), AUDITORIA do tenant e INVENTÁRIO (enterprise)
-- ════════════════════════════════════════════════════════════

-- ── Turnos de caixa (abertura/fecho por funcionário) ─────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."cash_sessions" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  register_code   TEXT,                       -- identificação do posto/caixa
  opened_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  opened_by_name  TEXT,
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  opening_float   NUMERIC(14,2) NOT NULL DEFAULT 0,  -- fundo de troco inicial
  -- fecho:
  closed_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  closed_by_name  TEXT,
  closed_at       TIMESTAMPTZ,
  counted_cash    NUMERIC(14,2),              -- dinheiro físico contado
  expected_cash   NUMERIC(14,2),              -- esperado = fundo + entradas - saídas
  difference      NUMERIC(14,2),              -- counted - expected (>0 sobra, <0 quebra)
  status          TEXT NOT NULL DEFAULT 'OPEN', -- OPEN/CLOSED
  notes           TEXT,
  -- totais agregados ao fechar (cache p/ o recibo de fecho):
  total_sales     NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_cash_in   NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_cash_out  NUMERIC(14,2) NOT NULL DEFAULT 0,
  sales_count     INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_sessions_status_idx ON "{{SCHEMA}}"."cash_sessions"(status);
CREATE INDEX IF NOT EXISTS cash_sessions_opened_by_idx ON "{{SCHEMA}}"."cash_sessions"(opened_by);

-- ── Movimentos de dinheiro do turno (livro append-only) ──────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."cash_movements" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    UUID NOT NULL REFERENCES "{{SCHEMA}}"."cash_sessions"(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,             -- SALE/CASH_IN(reforço)/CASH_OUT(sangria)/REFUND/CHANGE
  amount        NUMERIC(14,2) NOT NULL,    -- sempre positivo; o type define o sinal
  payment_type  TEXT,                      -- CASH/CARD/TRANSFER/REFERENCE/EXPRESS
  tendered      NUMERIC(14,2),             -- dinheiro entregue pelo cliente (venda)
  change_given  NUMERIC(14,2),             -- troco devolvido
  reference     TEXT,                      -- ex.: nº da factura
  reference_id  UUID,                      -- invoice id
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_movements_session_idx ON "{{SCHEMA}}"."cash_movements"(session_id, created_at);

-- ── Despesas operacionais (renda, salários, energia…) ────────
-- Base do LUCRO LÍQUIDO real: lucro bruto − despesas operacionais.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."expenses" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category        TEXT NOT NULL,             -- RENDA/SALARIOS/ENERGIA/AGUA/FORNECEDORES/TRANSPORTE/MARKETING/MANUTENCAO/IMPOSTOS/COMUNICACOES/SEGURANCA/OUTROS
  description     TEXT,
  amount          NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  supplier        TEXT,                      -- fornecedor / beneficiário
  payment_method  TEXT,                      -- CASH/TRANSFER/REFERENCE/CARD
  document_ref    TEXT,                      -- nº de factura/recibo do fornecedor
  expense_date    DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expenses_date_idx ON "{{SCHEMA}}"."expenses"(expense_date);
CREATE INDEX IF NOT EXISTS expenses_cat_idx  ON "{{SCHEMA}}"."expenses"(category);

-- ── Contas a receber (venda a crédito / fiado) ───────────────
-- Quando uma venda no POS é paga "a crédito", cria-se uma conta a receber
-- ligada à factura e ao cliente. Os pagamentos parciais geram recibos (RC).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."receivables" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  customer_name   TEXT,
  invoice_id      UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  invoice_number  TEXT,
  original_amount NUMERIC(14,2) NOT NULL CHECK (original_amount >= 0),
  paid_amount     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  due_date        DATE,
  status          TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN | PARTIAL | PAID
  notes           TEXT,
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS receivables_status_idx ON "{{SCHEMA}}"."receivables"(status);
CREATE INDEX IF NOT EXISTS receivables_cust_idx   ON "{{SCHEMA}}"."receivables"(customer_id);
CREATE INDEX IF NOT EXISTS receivables_due_idx    ON "{{SCHEMA}}"."receivables"(due_date);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."receivable_payments" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receivable_id   UUID NOT NULL REFERENCES "{{SCHEMA}}"."receivables"(id) ON DELETE CASCADE,
  amount          NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method          TEXT,                          -- CASH/TRANSFER/REFERENCE/CARD/EXPRESS
  receipt_number  TEXT,                          -- nº de recibo RC/ANO/0001
  notes           TEXT,
  paid_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT
);
CREATE INDEX IF NOT EXISTS receivable_payments_idx ON "{{SCHEMA}}"."receivable_payments"(receivable_id, paid_at);

-- ── Contas a pagar (fornecedores) ────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payables" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id     UUID REFERENCES "{{SCHEMA}}"."suppliers"(id) ON DELETE SET NULL,
  supplier_name   TEXT,
  reference       TEXT,                          -- nº da ordem de compra / factura do fornecedor
  original_amount NUMERIC(14,2) NOT NULL CHECK (original_amount >= 0),
  paid_amount     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  due_date        DATE,
  status          TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN | PARTIAL | PAID | CANCELLED
  notes           TEXT,
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payables_status_idx ON "{{SCHEMA}}"."payables"(status);
CREATE INDEX IF NOT EXISTS payables_sup_idx    ON "{{SCHEMA}}"."payables"(supplier_id);
CREATE INDEX IF NOT EXISTS payables_due_idx     ON "{{SCHEMA}}"."payables"(due_date);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."payable_payments" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payable_id       UUID NOT NULL REFERENCES "{{SCHEMA}}"."payables"(id) ON DELETE CASCADE,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method           TEXT,                          -- CASH/TRANSFER/REFERENCE/CARD/EXPRESS
  reference_number TEXT,                          -- nosso comprovativo PG/ANO/0001
  notes            TEXT,
  paid_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name  TEXT
);
CREATE INDEX IF NOT EXISTS payable_payments_idx ON "{{SCHEMA}}"."payable_payments"(payable_id, paid_at);

-- ── Conciliação bancária (extrato importado) ─────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."bank_transactions" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_date  DATE NOT NULL,
  description     TEXT,
  amount          NUMERIC(14,2) NOT NULL,        -- positivo=crédito, negativo=débito
  matched         BOOLEAN NOT NULL DEFAULT FALSE,
  matched_type    TEXT,                          -- SALE/RECEIVABLE/EXPENSE/PAYABLE/MANUAL
  matched_ref     TEXT,
  imported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT
);
CREATE INDEX IF NOT EXISTS bank_tx_date_idx ON "{{SCHEMA}}"."bank_transactions"(statement_date);
CREATE INDEX IF NOT EXISTS bank_tx_matched_idx ON "{{SCHEMA}}"."bank_transactions"(matched);

-- ── Férias / ausências (RH) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."leave_requests" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      UUID REFERENCES "{{SCHEMA}}"."employees"(id) ON DELETE CASCADE,
  employee_name    TEXT,
  type             TEXT NOT NULL,                 -- FERIAS/FALTA/LICENCA/OUTRO
  start_date       DATE NOT NULL,
  end_date         DATE NOT NULL,
  days             INT NOT NULL DEFAULT 0,
  reason           TEXT,
  status           TEXT NOT NULL DEFAULT 'PENDING', -- PENDING/APPROVED/REJECTED
  reviewed_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  reviewed_by_name TEXT,
  reviewed_at      TIMESTAMPTZ,
  created_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leave_status_idx ON "{{SCHEMA}}"."leave_requests"(status);
CREATE INDEX IF NOT EXISTS leave_emp_idx ON "{{SCHEMA}}"."leave_requests"(employee_id);

-- ── Auditoria do tenant (append-only + hash encadeado) ───────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."cameras" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  stream_url TEXT,                     -- HLS (.m3u8), MJPEG ou MP4 por HTTP(S); NULL p/ nuvem/P2P
  snapshot_url TEXT,                   -- URL de fotograma JPEG (para gravacao por instantaneos)
  kind TEXT NOT NULL DEFAULT 'AUTO',   -- AUTO | HLS | MJPEG | MP4
  conn_type TEXT NOT NULL DEFAULT 'STREAM', -- STREAM (HTTP) | P2P (nuvem, app + QR)
  device_sn TEXT,                      -- SN do DVR/NVR para apps de nuvem (XMEye/Danale...)
  app_ios TEXT,                        -- link da app iOS (QR de instalacao)
  app_android TEXT,                    -- link da app Android (QR de instalacao)
  notes TEXT,
  record BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  geo_lat NUMERIC(10,7),               -- posição da câmara no mapa (opcional)
  geo_lng NUMERIC(10,7),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."tenant_audit_log" (
  seq         BIGSERIAL PRIMARY KEY,
  timestamp   TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id    UUID,
  actor_name  TEXT,
  action      TEXT NOT NULL,             -- ex.: SALE_EMITTED, SALE_CANCELLED, STOCK_IN, STOCK_ADJUST, SHIFT_OPEN, SHIFT_CLOSE
  entity      TEXT,
  entity_id   TEXT,
  details     JSONB,
  ip          TEXT,
  prev_hash   TEXT NOT NULL,
  hash        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tenant_audit_action_idx ON "{{SCHEMA}}"."tenant_audit_log"(action);
CREATE INDEX IF NOT EXISTS tenant_audit_ts_idx ON "{{SCHEMA}}"."tenant_audit_log"(timestamp DESC);

-- ── Contagens de inventário (inventário profissional) ────────
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."stock_counts" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE CASCADE,
  reference     TEXT,                      -- ex.: "INV/2026/0001"
  status        TEXT NOT NULL DEFAULT 'DRAFT', -- DRAFT/COUNTING/CLOSED
  notes         TEXT,
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."stock_count_items" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id      UUID NOT NULL REFERENCES "{{SCHEMA}}"."stock_counts"(id) ON DELETE CASCADE,
  product_id    UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,
  product_code  TEXT NOT NULL,
  description   TEXT NOT NULL,
  system_qty    NUMERIC(14,3) NOT NULL,    -- saldo do sistema no momento
  counted_qty   NUMERIC(14,3),             -- contagem física
  difference    NUMERIC(14,3),             -- counted - system
  CONSTRAINT stock_count_items_unique UNIQUE (count_id, product_id)
);
CREATE INDEX IF NOT EXISTS stock_count_items_count_idx ON "{{SCHEMA}}"."stock_count_items"(count_id);

-- ════════════════════════════════════════════════════════════
-- PROMOÇÕES & FIDELIZAÇÃO (retalho enterprise)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."promotions" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,             -- PERCENT/AMOUNT/BUY_X_PAY_Y/QTY_TIERED
  scope        TEXT NOT NULL DEFAULT 'ALL', -- PRODUCT/CATEGORY/ALL
  target_id    UUID,
  percent      NUMERIC(5,2),
  amount       NUMERIC(14,2),
  buy_qty      INT,
  pay_qty      INT,
  min_qty      INT,
  tier_percent NUMERIC(5,2),
  priority     INT NOT NULL DEFAULT 0,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  starts_at    TIMESTAMPTZ,
  ends_at      TIMESTAMPTZ,
  weekdays     INT[],                     -- 0=Dom..6=Sáb
  start_time   TEXT,                      -- "HH:MM"
  end_time     TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS promotions_active_idx ON "{{SCHEMA}}"."promotions"(is_active);

-- Cartões de fidelização (ligados opcionalmente a um cliente).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."loyalty_cards" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  card_code    TEXT NOT NULL,
  customer_id  UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  holder_name  TEXT,
  phone        TEXT,
  points       INT NOT NULL DEFAULT 0,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT loyalty_cards_code_unique UNIQUE (card_code)
);
CREATE INDEX IF NOT EXISTS loyalty_cards_customer_idx ON "{{SCHEMA}}"."loyalty_cards"(customer_id);

-- Livro de pontos (append-only).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."loyalty_movements" (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id    UUID NOT NULL REFERENCES "{{SCHEMA}}"."loyalty_cards"(id) ON DELETE CASCADE,
  points     INT NOT NULL,                -- +ganho / -resgate
  reason     TEXT,                        -- "EARN"/"REDEEM"
  reference  TEXT,                        -- nº da factura
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loyalty_movements_card_idx ON "{{SCHEMA}}"."loyalty_movements"(card_id);

-- ════════════════════════════════════════════════════════════
-- LOTES & VALIDADE (FEFO — First Expired First Out, p/ alimentos)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."product_batches" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,
  warehouse_id UUID REFERENCES "{{SCHEMA}}"."stores"(id) ON DELETE SET NULL,
  batch_code   TEXT,
  quantity     NUMERIC(14,3) NOT NULL DEFAULT 0,
  expiry_date  DATE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_batches_expiry_idx ON "{{SCHEMA}}"."product_batches"(expiry_date);
CREATE INDEX IF NOT EXISTS product_batches_product_idx ON "{{SCHEMA}}"."product_batches"(product_id);

-- ════════════════════════════════════════════════════════════
-- CHAT DE EQUIPA (gerente ↔ caixa) — canal interno por empresa
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."staff_messages" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  recipient_id UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,  -- destinatário (DM); NULL = canal de equipa (legado)
  sender_name  TEXT NOT NULL,
  sender_role  TEXT NOT NULL,
  body         TEXT NOT NULL,
  deleted_at   TIMESTAMPTZ,                                                   -- apagada (soft-delete)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_messages_created_idx ON "{{SCHEMA}}"."staff_messages"(created_at);
CREATE INDEX IF NOT EXISTS staff_messages_pair_idx ON "{{SCHEMA}}"."staff_messages"(sender_id, recipient_id, created_at);

-- Leitura por conversa (1:1): última vez que cada utilizador leu o par.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."staff_chat_reads" (
  user_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE CASCADE,
  peer_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE CASCADE,
  read_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, peer_id)
);

-- ════════════════════════════════════════════════════════════
-- MEMÓRIA do ASSISTENTE IA (histórico por utilizador, p/ contexto e token mgmt)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."ai_messages" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,            -- user | assistant
  content     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_messages_user_idx ON "{{SCHEMA}}"."ai_messages"(user_id, created_at);

-- ════════════════════════════════════════════════════════════
-- CHAT com CLIENTES da loja online (livre, sem precisar de encomenda)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."customer_messages" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE CASCADE,
  sender_type  TEXT NOT NULL,            -- CUSTOMER | STAFF
  sender_id    UUID,                     -- users.id quando STAFF
  sender_name  TEXT NOT NULL,
  body         TEXT NOT NULL,
  deleted_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_messages_idx ON "{{SCHEMA}}"."customer_messages"(customer_id, created_at);

-- ════════════════════════════════════════════════════════════
-- RESTAURAÇÃO — Mesas, Comandas e Cozinha (vertical RESTAURANT)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."restaurant_tables" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,              -- ex.: "M1"
  name        TEXT NOT NULL,             -- ex.: "Mesa 1"
  area        TEXT,                      -- ex.: "Esplanada", "Salão"
  seats       INT NOT NULL DEFAULT 4,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS restaurant_tables_idx ON "{{SCHEMA}}"."restaurant_tables"(is_active, sort_order);

-- Comanda (conta da mesa). Uma mesa só pode ter 1 comanda OPEN de cada vez.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."restaurant_orders" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id       UUID REFERENCES "{{SCHEMA}}"."restaurant_tables"(id) ON DELETE SET NULL,
  table_name     TEXT,
  status         TEXT NOT NULL DEFAULT 'OPEN',   -- OPEN | CLOSED | CANCELLED
  guests         INT NOT NULL DEFAULT 1,
  customer_name  TEXT,
  total          NUMERIC(14,2) NOT NULL DEFAULT 0,
  opened_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  opened_by_name TEXT,
  invoice_id     UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  -- BALCÃO/TAKEAWAY: table_id NULL = pedido de balcão; prep_eta_min = tempo da cozinha.
  prep_eta_min   INT,
  kitchen_at     TIMESTAMPTZ,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS restaurant_orders_status_idx ON "{{SCHEMA}}"."restaurant_orders"(status, created_at);
CREATE INDEX IF NOT EXISTS restaurant_orders_table_idx ON "{{SCHEMA}}"."restaurant_orders"(table_id);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."restaurant_order_items" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       UUID NOT NULL REFERENCES "{{SCHEMA}}"."restaurant_orders"(id) ON DELETE CASCADE,
  product_id     UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code   TEXT NOT NULL,
  description    TEXT NOT NULL,
  unit_price     NUMERIC(14,2) NOT NULL DEFAULT 0,   -- preço c/ IVA, congelado no lançamento
  quantity       NUMERIC(14,3) NOT NULL DEFAULT 1,
  kitchen_status TEXT NOT NULL DEFAULT 'PENDING',    -- PENDING | PREPARING | READY | SERVED
  notes          TEXT,
  created_by     UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS restaurant_order_items_order_idx ON "{{SCHEMA}}"."restaurant_order_items"(order_id);
CREATE INDEX IF NOT EXISTS restaurant_order_items_kitchen_idx ON "{{SCHEMA}}"."restaurant_order_items"(kitchen_status, created_at);

-- Ficha técnica / receita: um prato (produto) consome N ingredientes (produtos)
-- por unidade vendida. Ao fechar a comanda, baixa o stock dos ingredientes.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."product_recipes" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,   -- prato
  ingredient_id UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,   -- ingrediente
  quantity      NUMERIC(14,3) NOT NULL DEFAULT 1,                                          -- por unidade do prato
  waste_pct     NUMERIC(5,2)  NOT NULL DEFAULT 0,                                           -- quebra/desperdício % (consumo/custo = qtd × (1+q/100))
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT product_recipes_unique UNIQUE (product_id, ingredient_id)
);
CREATE INDEX IF NOT EXISTS product_recipes_product_idx ON "{{SCHEMA}}"."product_recipes"(product_id);

-- ════════════════════════════════════════════════════════════
-- SERVIÇOS — Ordens de Serviço (vertical SERVICES: mecânica, assistência…)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."service_orders" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number          TEXT NOT NULL,                  -- OS/2026/0001
  customer_id     UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  customer_name   TEXT,
  customer_phone  TEXT,
  equipment_id    UUID,                           -- ligação ao equipamento registado (opcional)
  equipment_type  TEXT,                           -- VEHICLE | DEVICE | OTHER
  equipment_label TEXT,                           -- ex.: "Toyota Corolla", "Portátil HP"
  equipment_ref   TEXT,                           -- matrícula / nº de série
  problem         TEXT,                           -- avaria relatada
  diagnosis       TEXT,                           -- diagnóstico técnico
  status          TEXT NOT NULL DEFAULT 'OPEN',   -- OPEN|QUOTED|APPROVED|IN_PROGRESS|READY|DELIVERED|CANCELLED
  total           NUMERIC(14,2) NOT NULL DEFAULT 0,
  opened_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  opened_by_name  TEXT,
  source          TEXT NOT NULL DEFAULT 'MANUAL', -- MANUAL | ONLINE (pedido da loja)
  assigned_to     TEXT,                           -- técnico responsável
  warranty_days   INT NOT NULL DEFAULT 0,         -- garantia (0/90/180/365)
  warranty_until  DATE,                           -- fim da garantia (calculado na entrega)
  invoice_id      UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS service_orders_status_idx ON "{{SCHEMA}}"."service_orders"(status, created_at DESC);

-- Equipamentos / viaturas registados por cliente (reutilizáveis entre OS).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."service_equipments" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  customer_name TEXT,
  kind          TEXT NOT NULL DEFAULT 'DEVICE',    -- VEHICLE | DEVICE | OTHER
  label         TEXT NOT NULL,                     -- ex.: "Toyota Corolla", "Portátil HP"
  brand         TEXT,
  model         TEXT,
  serial        TEXT,                              -- nº de série / IMEI
  plate         TEXT,                              -- matrícula (viatura)
  vin           TEXT,                              -- chassi/VIN
  color         TEXT,
  year          INT,
  km            INT,                               -- quilometragem atual (viatura)
  next_service_km INT,                             -- próxima revisão (alerta)
  notes         TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_equip_customer_idx ON "{{SCHEMA}}"."service_equipments"(customer_id, is_active);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."service_order_items" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     UUID NOT NULL REFERENCES "{{SCHEMA}}"."service_orders"(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL DEFAULT 'SERVICE',   -- PART | LABOR | SERVICE
  product_id   UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code TEXT,
  description  TEXT NOT NULL,
  unit_price   NUMERIC(14,2) NOT NULL DEFAULT 0,
  quantity     NUMERIC(14,3) NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_order_items_order_idx ON "{{SCHEMA}}"."service_order_items"(order_id);

-- ════════════════════════════════════════════════════════════
-- HOTELARIA — Quartos, Reservas e Conta do hóspede (vertical HOSPITALITY)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."hotel_rooms" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,                 -- ex.: "101"
  name        TEXT NOT NULL,                 -- ex.: "Quarto 101"
  room_type   TEXT,                          -- Individual | Duplo | Suite…
  category    TEXT,                          -- Standard | Executivo | Luxo | Suite | VIP
  floor       TEXT,                          -- andar (ex.: "1", "R/C")
  capacity    INT NOT NULL DEFAULT 2,
  rate        NUMERIC(14,2) NOT NULL DEFAULT 0,   -- preço/noite (c/ IVA)
  photo_url   TEXT,                                -- foto do quarto (loja/booking)
  status      TEXT NOT NULL DEFAULT 'AVAILABLE',  -- AVAILABLE | RESERVED | OCCUPIED | CLEANING | MAINTENANCE | BLOCKED
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Housekeeping (limpeza): tarefas por quarto, geradas no check-out ou à mão.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."hotel_housekeeping" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     UUID REFERENCES "{{SCHEMA}}"."hotel_rooms"(id) ON DELETE CASCADE,
  room_name   TEXT,
  task        TEXT NOT NULL DEFAULT 'CLEAN',      -- CLEAN | CHANGE_LINEN | INSPECT
  status      TEXT NOT NULL DEFAULT 'PENDING',    -- PENDING | DONE
  assigned_to TEXT,
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hotel_hk_status_idx ON "{{SCHEMA}}"."hotel_housekeeping"(status, created_at DESC);

-- Manutenção: problemas por quarto (AC, TV, chuveiro, lâmpada, porta…).
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."hotel_maintenance" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     UUID REFERENCES "{{SCHEMA}}"."hotel_rooms"(id) ON DELETE CASCADE,
  room_name   TEXT,
  problem     TEXT NOT NULL,                       -- descrição da avaria
  status      TEXT NOT NULL DEFAULT 'OPEN',        -- OPEN | IN_REPAIR | DONE
  assigned_to TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hotel_mt_status_idx ON "{{SCHEMA}}"."hotel_maintenance"(status, created_at DESC);
CREATE INDEX IF NOT EXISTS hotel_rooms_idx ON "{{SCHEMA}}"."hotel_rooms"(is_active, sort_order);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."hotel_reservations" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number        TEXT NOT NULL,               -- RES/2026/0001
  room_id       UUID REFERENCES "{{SCHEMA}}"."hotel_rooms"(id) ON DELETE SET NULL,
  room_name     TEXT,
  guest_name    TEXT,
  guest_phone   TEXT,
  customer_id   UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,
  check_in      DATE NOT NULL,
  check_out     DATE NOT NULL,
  nights        INT NOT NULL DEFAULT 1,
  rate          NUMERIC(14,2) NOT NULL DEFAULT 0,   -- preço/noite congelado
  guests        INT NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'BOOKED',     -- BOOKED | CHECKED_IN | CHECKED_OUT | CANCELLED
  total         NUMERIC(14,2) NOT NULL DEFAULT 0,   -- estadia + extras (folio)
  invoice_id    UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  notes         TEXT,
  source        TEXT NOT NULL DEFAULT 'MANUAL',     -- MANUAL | ONLINE (reserva da loja)
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hotel_res_status_idx ON "{{SCHEMA}}"."hotel_reservations"(status, check_in);
CREATE INDEX IF NOT EXISTS hotel_res_room_idx ON "{{SCHEMA}}"."hotel_reservations"(room_id, check_in);

-- Conta do hóspede (folio): consumos/extras durante a estadia.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."hotel_folio_items" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES "{{SCHEMA}}"."hotel_reservations"(id) ON DELETE CASCADE,
  product_id     UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,
  product_code   TEXT,
  description    TEXT NOT NULL,
  unit_price     NUMERIC(14,2) NOT NULL DEFAULT 0,
  quantity       NUMERIC(14,3) NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hotel_folio_res_idx ON "{{SCHEMA}}"."hotel_folio_items"(reservation_id);

-- ════════════════════════════════════════════════════════════
-- CLÍNICA / SAÚDE — Pacientes, Marcações (agenda) e Consultas (vertical CLINIC)
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_patients" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  UUID REFERENCES "{{SCHEMA}}"."customers"(id) ON DELETE SET NULL,  -- liga ao cliente p/ faturar
  name         TEXT NOT NULL,
  phone        TEXT,
  nif          TEXT,
  birth_date   DATE,
  sex          TEXT,                                  -- M | F | O
  blood_type   TEXT,
  allergies    TEXT,
  notes        TEXT,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_patients_idx ON "{{SCHEMA}}"."clinic_patients"(is_active, name);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_appointments" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id    UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name  TEXT,
  professional  TEXT,                                 -- médico/profissional
  scheduled_at  TIMESTAMPTZ NOT NULL,
  reason        TEXT,
  status        TEXT NOT NULL DEFAULT 'SCHEDULED',    -- SCHEDULED | DONE | CANCELLED | NO_SHOW
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_appt_idx ON "{{SCHEMA}}"."clinic_appointments"(scheduled_at);
CREATE INDEX IF NOT EXISTS clinic_appt_status_idx ON "{{SCHEMA}}"."clinic_appointments"(status, scheduled_at);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_consultations" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id UUID REFERENCES "{{SCHEMA}}"."clinic_appointments"(id) ON DELETE SET NULL,
  patient_id     UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name   TEXT,
  professional   TEXT,
  symptoms       TEXT,                                 -- queixa/sintomas
  diagnosis      TEXT,
  prescription   TEXT,                                 -- receita médica
  notes          TEXT,
  fee            NUMERIC(14,2) NOT NULL DEFAULT 0,      -- valor da consulta (c/ IVA)
  invoice_id     UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  created_by     UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_consult_patient_idx ON "{{SCHEMA}}"."clinic_consultations"(patient_id, created_at DESC);

-- ════════════════════════════════════════════════════════════
-- Backup & Restauro + Migração (dados de gestão nunca se perdem) ─
-- ════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."backups" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            TEXT NOT NULL DEFAULT 'MANUAL', -- MANUAL | AUTO
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by_name TEXT,
  size_bytes      INT NOT NULL DEFAULT 0,
  tables_meta     JSONB NOT NULL DEFAULT '{}', -- {tabela: nº de linhas}
  content_b64     TEXT NOT NULL                -- dump JSON comprimido (gzip) em base64
);
CREATE INDEX IF NOT EXISTS backups_created_idx ON "{{SCHEMA}}"."backups"(created_at DESC);

-- Ficha de contacto/observações — usado pela migração de outros sistemas para
-- guardar o "histórico" que o ficheiro de origem trouxer.
ALTER TABLE IF EXISTS "{{SCHEMA}}"."customers" ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."suppliers" ADD COLUMN IF NOT EXISTS notes TEXT;

-- Backup automático (agendado): configuração por empresa.
ALTER TABLE IF EXISTS "{{SCHEMA}}"."site_settings" ADD COLUMN IF NOT EXISTS backup_auto_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."site_settings" ADD COLUMN IF NOT EXISTS backup_frequency    TEXT NOT NULL DEFAULT 'DAILY'; -- DAILY | WEEKLY
ALTER TABLE IF EXISTS "{{SCHEMA}}"."site_settings" ADD COLUMN IF NOT EXISTS backup_last_at      TIMESTAMPTZ;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2026-07-12 · HOSPITAL (HIS) — núcleo clínico enterprise
-- Pacientes (ficha médica completa), Profissionais de saúde, Receitas médicas
-- (com dispensa que baixa o stock da farmácia por lote — mesma engenharia das
-- fichas técnicas do restaurante), Sinais vitais, Leitos/Internação, Triagem
-- de emergência (Manchester) e Exames. Tudo ADITIVO; nada do núcleo comercial
-- é alterado. O prontuário (EHR) deriva destas tabelas — nunca se apaga.
-- ═══════════════════════════════════════════════════════════════════════════

-- Ficha médica do paciente (extensão da tabela existente)
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS process_number TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS marital_status TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS responsible_name TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS responsible_phone TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS insurer TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS insurance_number TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS insurance_plan TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS chronic_conditions TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS continuous_meds TEXT;
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS family_history TEXT;

-- Profissionais de saúde (médicos, enfermeiros, técnicos, receção, laboratório…)
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_professionals" (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT 'MEDICO',      -- MEDICO|ENFERMEIRO|TECNICO|RECECAO|LABORATORIO|FARMACIA|ADMIN|OUTRO
  license_number TEXT,                                -- carteira profissional / nº da ordem
  specialty      TEXT,
  subspecialty   TEXT,
  office         TEXT,                                -- consultório/sala
  schedule       TEXT,                                -- horário/dias (texto livre)
  on_call        BOOLEAN NOT NULL DEFAULT FALSE,      -- de plantão agora
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_prof_idx ON "{{SCHEMA}}"."clinic_professionals"(is_active, category, name);

-- Receitas médicas + itens (a dispensa baixa o stock da farmácia por lote FEFO)
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_prescriptions" (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number           TEXT NOT NULL,                     -- RX/2026/0001
  consultation_id  UUID REFERENCES "{{SCHEMA}}"."clinic_consultations"(id) ON DELETE SET NULL,
  patient_id       UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name     TEXT,
  professional_id  UUID REFERENCES "{{SCHEMA}}"."clinic_professionals"(id) ON DELETE SET NULL,
  professional     TEXT,
  notes            TEXT,
  status           TEXT NOT NULL DEFAULT 'ISSUED',    -- ISSUED|DISPENSED|CANCELLED
  issued_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  dispensed_at     TIMESTAMPTZ,
  dispensed_by     UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL,
  created_by       UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_rx_idx ON "{{SCHEMA}}"."clinic_prescriptions"(status, issued_at DESC);
CREATE INDEX IF NOT EXISTS clinic_rx_patient_idx ON "{{SCHEMA}}"."clinic_prescriptions"(patient_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_prescription_items" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id UUID NOT NULL REFERENCES "{{SCHEMA}}"."clinic_prescriptions"(id) ON DELETE CASCADE,
  product_id      UUID REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE SET NULL,  -- medicamento da farmácia
  medication      TEXT NOT NULL,
  dosage          TEXT,                               -- ex.: 500 mg
  posology        TEXT,                               -- ex.: 1 comp. de 8/8h
  route           TEXT,                               -- oral | IV | IM | tópica…
  duration        TEXT,                               -- ex.: 7 dias
  quantity        NUMERIC(14,3) NOT NULL DEFAULT 1,   -- a dispensar
  dispensed_qty   NUMERIC(14,3) NOT NULL DEFAULT 0,
  notes           TEXT
);
CREATE INDEX IF NOT EXISTS clinic_rx_items_idx ON "{{SCHEMA}}"."clinic_prescription_items"(prescription_id);

-- Sinais vitais (prontuário — nunca se apagam)
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_vitals" (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id      UUID NOT NULL REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE CASCADE,
  consultation_id UUID REFERENCES "{{SCHEMA}}"."clinic_consultations"(id) ON DELETE SET NULL,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  temperature_c   NUMERIC(4,1),
  systolic        INT,
  diastolic       INT,
  heart_rate      INT,
  resp_rate       INT,
  spo2            INT,
  weight_kg       NUMERIC(6,2),
  height_cm       NUMERIC(5,1),
  notes           TEXT,
  recorded_by     UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_vitals_idx ON "{{SCHEMA}}"."clinic_vitals"(patient_id, recorded_at DESC);

-- Leitos e internações
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_beds" (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code       TEXT NOT NULL,                            -- ex.: ENF-01, UTI-02
  ward       TEXT NOT NULL DEFAULT 'ENFERMARIA',       -- ENFERMARIA|UTI|ISOLAMENTO|QUARTO
  room       TEXT,
  status     TEXT NOT NULL DEFAULT 'FREE',             -- FREE|OCCUPIED|CLEANING|MAINTENANCE|BLOCKED
  daily_rate NUMERIC(14,2) NOT NULL DEFAULT 0,         -- diária (c/ IVA)
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_beds_idx ON "{{SCHEMA}}"."clinic_beds"(is_active, ward, code);

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_admissions" (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number        TEXT NOT NULL,                         -- INT/2026/0001
  patient_id    UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name  TEXT,
  bed_id        UUID REFERENCES "{{SCHEMA}}"."clinic_beds"(id) ON DELETE SET NULL,
  bed_label     TEXT,
  professional  TEXT,                                  -- médico responsável
  reason        TEXT,                                  -- motivo/diagnóstico
  status        TEXT NOT NULL DEFAULT 'ADMITTED',      -- ADMITTED|DISCHARGED|TRANSFERRED|DECEASED
  daily_rate    NUMERIC(14,2) NOT NULL DEFAULT 0,      -- diária congelada na admissão
  total         NUMERIC(14,2) NOT NULL DEFAULT 0,      -- diárias + consumos
  invoice_id    UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,
  admitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  discharged_at TIMESTAMPTZ,
  notes         TEXT,
  created_by    UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_adm_idx ON "{{SCHEMA}}"."clinic_admissions"(status, admitted_at DESC);
CREATE INDEX IF NOT EXISTS clinic_adm_patient_idx ON "{{SCHEMA}}"."clinic_admissions"(patient_id, admitted_at DESC);

-- Emergência / triagem (classificação de risco de Manchester)
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_triage" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name TEXT NOT NULL,
  complaint    TEXT,                                   -- queixa principal
  risk         TEXT NOT NULL DEFAULT 'GREEN',          -- RED|ORANGE|YELLOW|GREEN|BLUE
  room         TEXT,
  professional TEXT,
  status       TEXT NOT NULL DEFAULT 'WAITING',        -- WAITING|IN_CARE|OBSERVATION|DISCHARGED|ADMITTED|DECEASED
  arrived_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  attended_at  TIMESTAMPTZ,
  closed_at    TIMESTAMPTZ,
  notes        TEXT,
  created_by   UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_triage_idx ON "{{SCHEMA}}"."clinic_triage"(status, risk, arrived_at);

-- Exames (pedido → colheita → laboratório → resultado; integra no prontuário)
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_exams" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name TEXT,
  exam_type    TEXT NOT NULL,                          -- ex.: Hemograma, Raio-X tórax
  requested_by TEXT,
  status       TEXT NOT NULL DEFAULT 'REQUESTED',      -- REQUESTED|COLLECTED|IN_LAB|DONE|DELIVERED
  result_text  TEXT,
  fee          NUMERIC(14,2) NOT NULL DEFAULT 0,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at      TIMESTAMPTZ,
  created_by   UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_exams_idx ON "{{SCHEMA}}"."clinic_exams"(status, requested_at DESC);
CREATE INDEX IF NOT EXISTS clinic_exams_patient_idx ON "{{SCHEMA}}"."clinic_exams"(patient_id, requested_at DESC);

-- 2026-07-12 · faturação de exames (liga ao motor fiscal AGT)
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_exams" ADD COLUMN IF NOT EXISTS invoice_id UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL;

-- 2026-07-12 · faturação da receita dispensada (venda de farmácia no motor AGT)
ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_prescriptions" ADD COLUMN IF NOT EXISTS invoice_id UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL;

-- 2026-07-12 · HOSPITAL (HIS) Fase 4 — Convénios / Seguros de saúde
-- Registo de convénios com % de cobertura; ligação ao paciente; e "sinistros"
-- (claims) que registam a parte coberta pelo convénio quando se fatura ao
-- paciente apenas a coparticipação. Tudo ADITIVO; o motor fiscal só recebe o
-- valor final da linha (a coparticipação) — nada muda na emissão/hash/SAF-T.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_insurers" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  plan         TEXT,                                   -- plano/apólice (texto livre)
  coverage_pct NUMERIC(5,2) NOT NULL DEFAULT 80,       -- % que o convénio cobre
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_insurers_idx ON "{{SCHEMA}}"."clinic_insurers"(is_active, name);

ALTER TABLE IF EXISTS "{{SCHEMA}}"."clinic_patients" ADD COLUMN IF NOT EXISTS insurer_id UUID REFERENCES "{{SCHEMA}}"."clinic_insurers"(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."clinic_insurer_claims" (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  insurer_id   UUID REFERENCES "{{SCHEMA}}"."clinic_insurers"(id) ON DELETE SET NULL,
  insurer_name TEXT,
  patient_id   UUID REFERENCES "{{SCHEMA}}"."clinic_patients"(id) ON DELETE SET NULL,
  patient_name TEXT,
  source_type  TEXT NOT NULL,                          -- EXAM | CONSULTATION | ADMISSION | PRESCRIPTION
  source_id    UUID,
  invoice_id   UUID REFERENCES "{{SCHEMA}}"."invoices"(id) ON DELETE SET NULL,  -- fatura da coparticipação do paciente
  gross_total  NUMERIC(14,2) NOT NULL DEFAULT 0,       -- valor total do ato (c/ IVA)
  covered      NUMERIC(14,2) NOT NULL DEFAULT 0,       -- parte do convénio (a receber)
  copay        NUMERIC(14,2) NOT NULL DEFAULT 0,       -- parte do paciente (faturada)
  status       TEXT NOT NULL DEFAULT 'PENDING',        -- PENDING | SUBMITTED | PAID | REJECTED
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   UUID REFERENCES "{{SCHEMA}}"."users"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clinic_claims_idx ON "{{SCHEMA}}"."clinic_insurer_claims"(status, created_at DESC);
CREATE INDEX IF NOT EXISTS clinic_claims_insurer_idx ON "{{SCHEMA}}"."clinic_insurer_claims"(insurer_id, status);

-- 2026-07-13 · RESTAURANTE/PRODUCAO — tipo de produto PRODUCAO explicito
-- is_production: TRUE => o produto e FABRICADO (custo vem da ficha tecnica; sem
-- estoque/compra/fornecedor tradicionais). Aditivo; is_ingredient continua a ser
-- materia-prima. Um produto normal (comercial) tem ambos FALSE.
ALTER TABLE IF EXISTS "{{SCHEMA}}"."products" ADD COLUMN IF NOT EXISTS is_production BOOLEAN NOT NULL DEFAULT FALSE;

-- 2026-07-13 · RESTAURANTE/PRODUCAO — prioridade dos pedidos (Central de Producao)
ALTER TABLE IF EXISTS "{{SCHEMA}}"."restaurant_orders" ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0;

-- Controlar stock (como no Vendus): FALSE = serviço/artigo sem controlo — a venda
-- não valida nem abate stock, e a anulação não o repõe.
ALTER TABLE IF EXISTS "{{SCHEMA}}"."products" ADD COLUMN IF NOT EXISTS track_stock BOOLEAN NOT NULL DEFAULT TRUE;

-- GRUPOS DE PREÇO (paridade Vendus): preço próprio por produto para os clientes do grupo.
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."price_groups" (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "{{SCHEMA}}"."price_group_prices" (
  price_group_id  UUID NOT NULL REFERENCES "{{SCHEMA}}"."price_groups"(id) ON DELETE CASCADE,
  product_id      UUID NOT NULL REFERENCES "{{SCHEMA}}"."products"(id) ON DELETE CASCADE,
  unit_price      NUMERIC(14,2) NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (price_group_id, product_id)
);
ALTER TABLE IF EXISTS "{{SCHEMA}}"."customers" ADD COLUMN IF NOT EXISTS price_group_id UUID REFERENCES "{{SCHEMA}}"."price_groups"(id) ON DELETE SET NULL;

-- Lojas onde o produto se vende (empresas com varias lojas). NULL/vazio = todas.
ALTER TABLE IF EXISTS "{{SCHEMA}}"."products" ADD COLUMN IF NOT EXISTS store_ids UUID[];
