import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NET_SALES } from '../common/net-sales';
import { onStockPolicyChange, sharePolicy } from '../common/stock-policy';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { IvaCode } from '@nexus/agt-xml';
import { posStore, setStoresSql, soldInStoreSql, validStores } from './store-catalog';

export interface ProductRow {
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
  unit_price: string; // NUMERIC comes back as string
  cost_price: string;
  stock_qty: string;
  image_url: string | null;
  gallery: unknown;
  show_online: boolean;
  shared_stock: boolean;
  /** FALSE = sem controlo de stock (serviço): vende sem validar nem abater. */
  track_stock?: boolean;
  is_ingredient: boolean;
  is_production?: boolean;
  unit: string | null;
  is_active: boolean;
  /** TRUE = tem ficha técnica (prato produzido sob encomenda; stock nos ingredientes). */
  has_recipe?: boolean;
  /** Doses possíveis com o stock atual dos ingredientes (só pratos; NULL sem receita). */
  portions_available?: string | number | null;
  /** Quantidade já RESERVADA a encomendas online por confirmar (PENDING). */
  reserved?: string | number | null;
  /** Lojas onde se vende (vazio/null = todas). Ver `store-catalog.ts`. */
  store_ids?: string[] | null;
  /** Vende-se na loja de quem pede? (só nas alterações do catálogo, para a memória da caixa). */
  in_store?: boolean;
}

export interface CustomerRow {
  id: string;
  tax_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  is_active: boolean;
}


/** O carrinho de cada operador fica guardado até 10 dias sem alterações. */
const CART_DRAFT_TTL_MS = 10 * 24 * 60 * 60 * 1000;

@Injectable()
export class PosRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditService,
  ) {
    // Ligar/desligar «partilhar produtos» muda o que cada caixa mostra (ver `store-catalog.ts`):
    // os produtos sem loja escolhida contam como alterados, para a memória das apps o saber.
    onStockPolicyChange((schema) => {
      void this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`
        UPDATE products SET updated_at = now()
         WHERE COALESCE(cardinality(store_ids), 0) = 0 AND shared_stock = FALSE
           AND (SELECT COUNT(*) FROM stores WHERE is_active = TRUE) > 1`)).catch(() => undefined);
    });
  }

  // ── Produtos ───────────────────────────────────────────────
  /** IVA padrão da empresa (Configurações) — usado pelo IVA "Automático". */
  async defaultIvaCode(schema: string): Promise<IvaCode> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ default_iva_code: string }[]>(
        Prisma.sql`SELECT default_iva_code FROM site_settings LIMIT 1`,
      ),
    ).catch(() => [] as { default_iva_code: string }[]);
    const v = rows[0]?.default_iva_code;
    return (['NOR', 'INT', 'RED', 'ISE', 'OUT'].includes(v ?? '') ? v : 'NOR') as IvaCode;
  }

  createProduct(
    schema: string,
    input: {
      code: string;
      barcode?: string | null;
      name: string;
      description?: string | null;
      categoryId?: string | null;
      brand?: string | null;
      ivaCode: IvaCode;
      exemptionReason?: string | null;
      exemptionCode?: string | null;
      unitPrice?: number;
      costPrice?: number;
      stockQty?: number;
      /** Lojas onde o produto existe. Vazio/omisso = TODAS as lojas. */
      storeIds?: string[];
      /** TRUE = stock central partilhado; FALSE = stock por loja. */
      sharedStock?: boolean;
      /** FALSE = não controla stock (serviço). */
      trackStock?: boolean;
      /** Loja onde entra o stock inicial (stock por loja). Default = loja principal. */
      initialStoreId?: string | null;
      /** Quem criou (fica no produto, na auditoria e no movimento de saldo inicial). */
      createdBy?: string | null;
      createdByName?: string | null;
      imageUrl?: string | null;
      gallery?: string[];
      showOnline?: boolean;
      /** TRUE = ingrediente/matéria-prima (não se vende; só ficha técnica). */
      isIngredient?: boolean;
      /** TRUE = produto de PRODUÇÃO (custo da ficha técnica; estoque das fornadas). */
      isProduction?: boolean;
      /** Unidade de medida (un, kg, g, L, ml, fatia, folha…). */
      unit?: string | null;
      requiresPrescription?: boolean;
      activeIngredient?: string | null;
    },
  ): Promise<ProductRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const share = await sharePolicy(tx);
      let onlyIn = await validStores(tx, input.storeIds, share.products);
      const shared = input.sharedStock ?? share.stock;
      const isIngredient = input.isIngredient ?? false;
      const isProduction = input.isProduction ?? false;
      // Ingrediente nunca aparece na loja online.
      const showOnline = isIngredient ? false : (input.showOnline ?? true);
      // PRODUÇÃO: o custo vem da ficha técnica (nunca manual) e o estoque das
      // fornadas — logo, ignoram-se custo/estoque iniciais no cadastro.
      const costPrice = isProduction ? 0 : (input.costPrice ?? 0);
      const stockQty = isProduction ? 0 : (input.stockQty ?? 0);
      const rows = await tx.$queryRaw<ProductRow[]>(
        Prisma.sql`INSERT INTO products
            (code, barcode, name, description, category_id, brand, iva_code, exemption_reason, exemption_code,
             unit_price, cost_price, stock_qty, shared_stock, image_url, gallery, show_online, is_ingredient, is_production, unit)
          VALUES (${input.code}, ${input.barcode ?? null}, ${input.name},
                  ${input.description ?? null}, ${input.categoryId ?? null}::uuid, ${input.brand ?? null},
                  ${input.ivaCode}, ${input.exemptionReason ?? null}, ${input.exemptionCode ?? null},
                  ${input.unitPrice ?? 0}, ${costPrice}, ${stockQty}, ${shared},
                  ${input.imageUrl ?? null}, ${JSON.stringify(input.gallery ?? [])}::jsonb,
                  ${showOnline}, ${isIngredient}, ${isProduction}, ${input.unit?.trim() || null})
          RETURNING *`,
      );
      const product = rows[0];
      if (input.trackStock === false) {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET track_stock = FALSE WHERE id = ${product.id}::uuid`);
        Object.assign(product, { track_stock: false });
      }
      if (input.requiresPrescription !== undefined || input.activeIngredient !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET requires_prescription = ${!!input.requiresPrescription},
            active_ingredient = ${input.activeIngredient?.trim() || null} WHERE id = ${product.id}::uuid`);
        Object.assign(product, { requires_prescription: !!input.requiresPrescription, active_ingredient: input.activeIngredient?.trim() || null });
      }

      // Cria a linha de saldo (0) em TODAS as lojas activas, para o produto poder
      // ser gerido em qualquer loja. O stock_items usa o id da LOJA.
      const stores = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM stores WHERE is_active = TRUE`,
      );
      const defStoreRows = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM stores WHERE is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`,
      );
      const defStore = defStoreRows[0]?.id;
      // Stock inicial: partilhado → pool central (loja principal); por loja → a loja
      // de quem criou (initialStoreId) ou, em falta, a loja principal.
      // (se ela não é uma das lojas escolhidas para o produto, a primeira das escolhidas).
      const own = input.initialStoreId && stores.some((st) => st.id === input.initialStoreId) ? input.initialStoreId : defStore;
      // Lojas separadas e ninguém escolheu: o produto fica na loja de quem o criou.
      if (!share.products && !shared && !isIngredient && !onlyIn.length && stores.length > 1 && own) onlyIn = [own];
      if (onlyIn.length) {
        await tx.$executeRaw(setStoresSql(onlyIn, Prisma.sql`id = ${product.id}::uuid`));
        Object.assign(product, { store_ids: onlyIn });
      }
      // Quem criou, em que loja e quando: sem isto não se sabia de quem é cada produto.
      if ((await this.catalogFeatures(tx, schema)).origin) {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET created_by = ${input.createdBy ?? null}::uuid, created_by_name = ${input.createdByName ?? null},
            shared_by_company = ${shared && share.stock} WHERE id = ${product.id}::uuid`);
      }
      await this.audit.recordInTx(tx, {
        actorId: input.createdBy ?? null, actorName: input.createdByName ?? null,
        action: 'PRODUCT_CREATED', entity: 'product', entityId: product.id,
        details: { code: product.code, name: product.name, storeId: own ?? null, storeIds: onlyIn, sharedStock: shared },
      });
      const wanted = onlyIn.length && !onlyIn.includes(own) ? onlyIn[0] : own;
      const initStore = shared ? defStore : wanted;
      // PRODUÇÃO: sem stock inicial por loja — o estoque vem só das fornadas.
      const initial = Number(stockQty);
      for (const st of stores) {
        const q = initial > 0 && st.id === initStore ? initial : 0;
        await tx.$executeRaw(
          Prisma.sql`INSERT INTO stock_items (product_id, warehouse_id, quantity)
                     VALUES (${product.id}::uuid, ${st.id}::uuid, ${q})
                     ON CONFLICT (product_id, warehouse_id) DO NOTHING`,
        );
        if (q > 0) {
          await tx.$executeRaw(
            Prisma.sql`INSERT INTO stock_movements (product_id, warehouse_id, type, quantity, balance_after, reference, created_by)
                       VALUES (${product.id}::uuid, ${st.id}::uuid, 'IN', ${q}, ${q}, 'Saldo inicial',
                               (SELECT id FROM users WHERE id = ${input.createdBy ?? null}::uuid))`,
          );
          // Auditoria: o stock inicial fica registado como "Entrada de stock".
          await this.audit.recordInTx(tx, {
            actorId: input.createdBy ?? null, actorName: input.createdByName ?? null,
            action: 'STOCK_IN', entity: 'product', entityId: product.id,
            details: { quantity: q, reference: 'Saldo inicial', storeId: st.id, balanceAfter: q },
          });
        }
      }
      return product;
    });
  }

  /** Tabelas/colunas opcionais do catálogo por empresa (tenants antigos podem não as ter). */
  private readonly catalogFeat = new Map<string, { at: number; recipes: boolean; waste: boolean; web: boolean; stores: boolean; origin: boolean }>();
  private async catalogFeatures(tx: Prisma.TransactionClient, schema: string): Promise<{ recipes: boolean; waste: boolean; web: boolean; stores: boolean; origin: boolean }> {
    const hit = this.catalogFeat.get(schema);
    // Tudo presente: guarda 10 min. Falta alguma: só 1 min, para apanhar a migração seguinte.
    if (hit && Date.now() - hit.at < (hit.recipes && hit.waste && hit.web && hit.stores && hit.origin ? 600_000 : 60_000)) return hit;
    const rows = await tx.$queryRaw<{ recipes: boolean; waste: boolean; web: boolean; stores: boolean; origin: boolean }[]>(
      Prisma.sql`SELECT to_regclass('product_recipes') IS NOT NULL AS recipes,
                        to_regclass('web_order_items') IS NOT NULL AS web,
                        EXISTS (SELECT 1 FROM pg_attribute
                                 WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.product_recipes')
                                   AND attname = 'waste_pct' AND NOT attisdropped) AS waste,
                        EXISTS (SELECT 1 FROM pg_attribute
                                 WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.products')
                                   AND attname = 'store_ids' AND NOT attisdropped) AS stores,
                        EXISTS (SELECT 1 FROM pg_attribute
                                 WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.products')
                                   AND attname = 'created_by_name' AND NOT attisdropped) AS origin`,
    );
    const v = { at: Date.now(), recipes: !!rows[0]?.recipes, waste: !!rows[0]?.waste, web: !!rows[0]?.web, stores: !!rows[0]?.stores, origin: !!rows[0]?.origin };
    this.catalogFeat.set(schema, v);
    return v;
  }

  /**
   * Lista produtos activos com o stock EFECTIVO da loja indicada (caixa):
   *  - shared_stock = TRUE  → stock central partilhado (products.stock_qty global);
   *  - shared_stock = FALSE → saldo da loja do operador (stock_items dessa loja).
   * storeId omisso (gestor/admin) → mostra o stock_qty global.
   */
  /**
   * Catálogo. Sem `opts` devolve tudo (compatibilidade com apps antigas). Com
   * `limit`, devolve UMA página e pesquisa no servidor (`q`: código/barras exatos,
   * nome/marca) — obrigatório para catálogos grandes (centenas de milhares a
   * milhões de produtos: a lista inteira passava das centenas de MB).
   * `changesSince` (+ `afterId`) devolve as alterações por ordem (updated_at, id)
   * — é o que a memória interna das apps usa para se manter atualizada aos poucos.
   * `forSale` (Caixa): só o que se vende NA LOJA de quem pede (ver `store-catalog.ts`).
   * `soldIn` (painel): só os produtos de uma loja, ou `NONE` = ainda sem loja escolhida.
   */
  listProducts(
    schema: string, storeId?: string | null, includeInactive = false,
    opts?: { q?: string; limit?: number; offset?: number; changesSince?: string; afterId?: string; forSale?: boolean; ids?: string[]; soldIn?: string },
  ): Promise<ProductRow[]> {
    return this.prisma.runInTenant(schema, async (tx) => {
      // PRATOS/PRODUÇÃO: um produto com ficha técnica é produzido sob encomenda —
      // não tem stock próprio (a emissão valida/baixa os INGREDIENTES). O POS
      // precisa de saber isto para não o rotular "Esgotado" nem bloquear a venda.
      // Guarda to_regclass: tenants antigos podem não ter product_recipes.
      // Verificação das tabelas/colunas opcionais numa SÓ ida à base de dados e guardada
      // em memória por empresa (antes eram 3 idas por pedido — com o servidor longe da
      // base de dados cada uma custava centenas de ms, e a Caixa pede isto a toda a hora).
      const feat = await this.catalogFeatures(tx, schema);
      const reg = [{ r: feat.recipes ? 'product_recipes' : null }];
      const hasRecipeExpr = reg[0]?.r
        ? Prisma.sql`EXISTS (SELECT 1 FROM product_recipes r WHERE r.product_id = p.id)`
        : Prisma.sql`FALSE`;
      // DOSES DISPONÍVEIS de um prato = MIN(stock_ingrediente ÷ qtd_receita).
      // Combos (1 nível): componente que é ELE PRÓPRIO um prato expande-se nos
      // seus ingredientes (LEFT JOIN da sub-receita multiplica as quantidades)
      // — espelho exato da validação/consumo da emissão. Informativo para o
      // operador ("Sob encomenda · N disp."); a emissão continua a validar.
      // Quebra/desperdício: cada dose gasta qtd×(1+quebra/100) — a coluna pode
      // ainda não existir em tenants antigos (guarda de coluna).
      const wc = [{ n: feat.waste ? 1 : 0 }];
      const w1 = (wc[0]?.n ?? 0) > 0 ? Prisma.sql`(1 + COALESCE(r.waste_pct, 0) / 100)` : Prisma.sql`1`;
      const w2 = (wc[0]?.n ?? 0) > 0 ? Prisma.sql`(1 + COALESCE(r2.waste_pct, 0) / 100)` : Prisma.sql`1`;
      const portionsExpr = reg[0]?.r
        ? Prisma.sql`(SELECT MIN(FLOOR(ing.stock_qty / NULLIF(
                        CASE WHEN r2.ingredient_id IS NULL THEN r.quantity * ${w1}
                             ELSE r.quantity * ${w1} * r2.quantity * ${w2} END, 0)))
                      FROM product_recipes r
                      LEFT JOIN product_recipes r2 ON r2.product_id = r.ingredient_id
                      JOIN products ing ON ing.id = COALESCE(r2.ingredient_id, r.ingredient_id)
                      WHERE r.product_id = p.id)`
        : Prisma.sql`NULL`;
      // RESERVA de encomendas online por confirmar (PENDING). O caixa é AVISADO
      // — não bloqueia a venda física — de que aquele stock está prometido a uma
      // encomenda da loja. Guarda to_regclass: tenants sem loja online → 0.
      const regWeb = [{ r: feat.web ? 'web_order_items' : null }];
      const reservedExpr = regWeb[0]?.r
        ? Prisma.sql`COALESCE((SELECT SUM(wi.quantity)::float8 FROM web_order_items wi
                       JOIN web_orders wo ON wo.id = wi.order_id
                       WHERE wi.product_id = p.id AND wo.status = 'PENDING' AND wo.created_at > now() - interval '48 hours'), 0)`
        : Prisma.sql`0`;
      const q = (opts?.q ?? '').trim();
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      let where = Prisma.empty;
      // Ordem NATURAL («Artigo 2» antes de «Artigo 10»): texto antes do 1.º número, depois esse
      // número como número. A ordem só por nome punha 0, 1, 10, 100, 101… e o 2 lá para o fim.
      let order = Prisma.sql`ORDER BY (regexp_match(p.name, '^\\D*'))[1], (regexp_match(p.name, '\\d+'))[1]::numeric NULLS FIRST, p.name, p.id`;
      if (opts?.changesSince !== undefined) {
        const since = opts.changesSince || '1970-01-01T00:00:00Z';
        where = opts.afterId
          ? Prisma.sql`AND (p.updated_at, p.id) > (${since}::timestamptz, ${opts.afterId}::uuid)`
          : Prisma.sql`AND p.updated_at >= ${since}::timestamptz`;
        order = Prisma.sql`ORDER BY p.updated_at, p.id`;
      } else if (q) {
        where = Prisma.sql`AND (p.code = ${q} OR p.barcode = ${q} OR p.name ILIKE ${like} OR p.brand ILIKE ${like})`;
        // Correspondência exata de código/barras primeiro, depois nome a começar pelo termo.
        order = Prisma.sql`ORDER BY (p.code = ${q} OR p.barcode = ${q}) DESC, (p.name ILIKE ${q.replace(/[\\%_]/g, (c) => `\\${c}`) + '%'}) DESC, p.name`;
      }
      if (opts?.ids) where = Prisma.sql`AND p.id = ANY(${opts.ids}::uuid[])`;
      // LOJA: a caixa só recebe o que se vende na sua. Nas alterações vai tudo, com a
      // marca `in_store`: a memória do aparelho precisa de saber o que DEIXOU de ser dela.
      const here = opts?.forSale || opts?.changesSince !== undefined ? await posStore(tx, storeId ?? null) : null;
      const soldHere = soldInStoreSql(here, feat);
      if (opts?.forSale) { where = Prisma.sql`${where} AND ${soldHere}`; storeId = storeId ?? here; }
      if (opts?.soldIn && feat.stores) {
        where = opts.soldIn === 'NONE'
          ? Prisma.sql`${where} AND COALESCE(cardinality(p.store_ids), 0) = 0`
          : Prisma.sql`${where} AND ${opts.soldIn}::uuid = ANY(p.store_ids)`;
      }
      const lim = opts?.limit !== undefined ? Math.min(Math.max(1, Math.floor(opts.limit)), 5000) : null;
      const off = Math.max(0, Math.floor(opts?.offset ?? 0));
      const page = lim !== null ? Prisma.sql`LIMIT ${lim} OFFSET ${off}` : Prisma.empty;
      return tx.$queryRaw<ProductRow[]>(
        Prisma.sql`
          SELECT p.id, p.code, p.barcode, p.name, p.updated_at, p.updated_at::text AS updated_cursor, p.description, p.category_id, p.brand,
                 p.iva_code, p.exemption_reason, p.exemption_code, p.unit_price, p.cost_price,
                 CASE WHEN p.shared_stock OR ${storeId ?? null}::uuid IS NULL
                      THEN p.stock_qty ELSE COALESCE(si.quantity, 0) END AS stock_qty,
                 p.image_url, p.gallery, p.show_online, p.shared_stock, p.is_ingredient, p.is_production, p.unit, p.is_active,
                 COALESCE((to_jsonb(p) ->> 'requires_prescription')::boolean, FALSE) AS requires_prescription,
                 COALESCE((to_jsonb(p) ->> 'track_stock')::boolean, TRUE) AS track_stock,
                 ${feat.stores ? Prisma.sql`p.store_ids::text[]` : Prisma.sql`NULL::text[]`} AS store_ids,
                 ${opts?.changesSince !== undefined ? soldHere : Prisma.sql`TRUE`} AS in_store,
                 ${hasRecipeExpr} AS has_recipe,
                 ${reservedExpr} AS reserved,
                 ${portionsExpr} AS portions_available
          FROM products p
          LEFT JOIN stock_items si
                 ON si.product_id = p.id AND si.warehouse_id = ${storeId ?? null}::uuid
          -- Ingredientes (matéria-prima) NÃO entram no catálogo do caixa: só se vendem pratos.
          WHERE ${opts?.changesSince !== undefined ? Prisma.sql`TRUE` : Prisma.sql`(p.is_active = TRUE OR ${includeInactive}::boolean)`}
            AND p.is_ingredient = FALSE
            ${where}
          ${order}
          ${page}`,
      );
    });
  }

  /** Ingredientes/matéria-prima (para a ficha técnica dos pratos) — com custo e stock. */
  listIngredients(schema: string): Promise<ProductRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<ProductRow[]>(
        Prisma.sql`SELECT id, code, barcode, name, description, category_id, brand, iva_code,
                          exemption_reason, exemption_code, unit_price, cost_price, stock_qty,
                          image_url, gallery, show_online, shared_stock, is_ingredient, unit, is_active
                   FROM products WHERE is_active = TRUE AND is_ingredient = TRUE ORDER BY name`,
      ),
    );
  }

  async getProduct(schema: string, id: string): Promise<ProductRow> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<ProductRow[]>(
        Prisma.sql`SELECT * FROM products WHERE id = ${id}::uuid LIMIT 1`,
      ),
    );
    if (!rows[0]) throw new NotFoundException(`Produto não encontrado: ${id}`);
    return rows[0];
  }

  async updateProduct(
    schema: string,
    id: string,
    input: {
      name?: string;
      description?: string | null;
      categoryId?: string | null;
      brand?: string | null;
      ivaCode?: IvaCode;
      exemptionReason?: string | null;
      exemptionCode?: string | null;
      unitPrice?: number;
      costPrice?: number;
      stockQty?: number;
      imageUrl?: string | null;
      gallery?: string[];
      showOnline?: boolean;
      sharedStock?: boolean;
      trackStock?: boolean;
      isActive?: boolean;
      isIngredient?: boolean;
      isProduction?: boolean;
      unit?: string | null;
      requiresPrescription?: boolean;
      activeIngredient?: string | null;
      /** Lojas onde se vende. Vazio = todas; omisso = não mexe. */
      storeIds?: string[];
    },
  ): Promise<ProductRow> {
    if (input.storeIds !== undefined) await this.setProductStores(schema, { ids: [id], storeIds: input.storeIds });
    const sets: Prisma.Sql[] = [];
    if (input.requiresPrescription !== undefined) sets.push(Prisma.sql`requires_prescription = ${input.requiresPrescription}`);
    if (input.activeIngredient !== undefined) sets.push(Prisma.sql`active_ingredient = ${input.activeIngredient?.trim() || null}`);
    if (input.name !== undefined) sets.push(Prisma.sql`name = ${input.name}`);
    if (input.description !== undefined) sets.push(Prisma.sql`description = ${input.description}`);
    if (input.categoryId !== undefined) sets.push(Prisma.sql`category_id = ${input.categoryId || null}::uuid`);
    if (input.brand !== undefined) sets.push(Prisma.sql`brand = ${input.brand || null}`);
    if (input.ivaCode !== undefined) sets.push(Prisma.sql`iva_code = ${input.ivaCode}`);
    if (input.exemptionReason !== undefined) sets.push(Prisma.sql`exemption_reason = ${input.exemptionReason || null}`);
    if (input.exemptionCode !== undefined) sets.push(Prisma.sql`exemption_code = ${input.exemptionCode || null}`);
    if (input.unitPrice !== undefined) sets.push(Prisma.sql`unit_price = ${input.unitPrice}`);
    if (input.costPrice !== undefined) sets.push(Prisma.sql`cost_price = ${input.costPrice}`);
    // stock_qty NÃO se escreve aqui: é o espelho de stock_items (por loja) e só
    // muda por movimentos (entrada, baixa, contagem). Sobrescrevê-lo dessincronizava.
    if (input.imageUrl !== undefined) sets.push(Prisma.sql`image_url = ${input.imageUrl}`);
    if (input.gallery !== undefined)
      sets.push(Prisma.sql`gallery = ${JSON.stringify(input.gallery)}::jsonb`);
    if (input.showOnline !== undefined) sets.push(Prisma.sql`show_online = ${input.showOnline}`);
    if (input.sharedStock !== undefined) sets.push(Prisma.sql`shared_stock = ${input.sharedStock}`);
    if (input.trackStock !== undefined) sets.push(Prisma.sql`track_stock = ${input.trackStock}`);
    if (input.isActive !== undefined) sets.push(Prisma.sql`is_active = ${input.isActive}`);
    if (input.unit !== undefined) sets.push(Prisma.sql`unit = ${input.unit?.trim() || null}`);
    if (input.isIngredient !== undefined) {
      sets.push(Prisma.sql`is_ingredient = ${input.isIngredient}`);
      // Ao marcar como ingrediente, sai da loja online.
      if (input.isIngredient) sets.push(Prisma.sql`show_online = FALSE`);
    }
    if (input.isProduction !== undefined) {
      sets.push(Prisma.sql`is_production = ${input.isProduction}`);
      // PRODUÇÃO: custo vem da ficha técnica; zera o custo manual guardado.
      if (input.isProduction) sets.push(Prisma.sql`cost_price = 0`);
    }

    if (sets.length === 0) return this.getProduct(schema, id);
    sets.push(Prisma.sql`updated_at = now()`);

    const rows = await this.prisma.runInTenant(schema, async (tx) => {
      const all = [...sets];
      // Mudado à mão neste produto: deixa de seguir a opção «Partilhar stock» da empresa.
      if (input.sharedStock !== undefined && (await this.catalogFeatures(tx, schema)).origin) {
        all.push(Prisma.sql`shared_by_company = (shared_by_company AND shared_stock = ${input.sharedStock})`);
      }
      return tx.$queryRaw<ProductRow[]>(
        Prisma.sql`UPDATE products SET ${Prisma.join(all, ', ')}
                   WHERE id = ${id}::uuid RETURNING *`,
      );
    });
    if (!rows[0]) throw new NotFoundException(`Produto não encontrado: ${id}`);
    return rows[0];
  }

  /**
   * Escolhe em que lojas se vendem estes produtos (vazio = todas), ou todos os que ainda
   * não têm loja escolhida (`unassigned`) — para arrumar de uma vez um catálogo antigo.
   */
  async setProductStores(schema: string, input: { ids?: string[]; unassigned?: boolean; storeIds: string[] }): Promise<{ updated: number }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const stores = await validStores(tx, input.storeIds, (await sharePolicy(tx)).products);
      const where = input.unassigned
        ? Prisma.sql`COALESCE(cardinality(store_ids), 0) = 0 AND is_ingredient = FALSE`
        : Prisma.sql`id = ANY(${input.ids ?? []}::uuid[])`;
      const updated = Number(await tx.$executeRaw(setStoresSql(stores, where)));
      await this.audit.recordInTx(tx, {
        action: 'PRODUCT_STORES', entity: 'product', entityId: input.ids?.length === 1 ? input.ids[0] : null,
        details: { products: updated, unassigned: !!input.unassigned, storeIds: stores },
      });
      return { updated };
    });
  }

  /**
   * De onde veio o produto: quem o criou, quando e em que loja. Os antigos não guardavam
   * a pessoa: lê-se do primeiro movimento de stock («Saldo inicial») ou do ficheiro importado.
   */
  async productOrigin(schema: string, id: string): Promise<{ at: string | null; by: string | null; store: string | null; imported: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const r = await tx.$queryRaw<{ at: Date | null; by: string | null; store: string | null; imported: boolean }[]>(Prisma.sql`
        SELECT p.created_at AS at,
               COALESCE(to_jsonb(p) ->> 'created_by_name', cu.name, CASE WHEN m.reference = 'Saldo inicial' THEN mu.name END) AS by,
               CASE WHEN a.store IS NOT NULL THEN a.store WHEN m.reference = 'Saldo inicial' THEN ms.name END AS store,
               COALESCE(m.reference LIKE 'Migração%', FALSE) AS imported
          FROM products p
          LEFT JOIN users cu ON cu.id = (to_jsonb(p) ->> 'created_by')::uuid
          LEFT JOIN LATERAL (SELECT reference, created_by, warehouse_id FROM stock_movements WHERE product_id = p.id ORDER BY created_at LIMIT 1) m ON TRUE
          LEFT JOIN users mu ON mu.id = m.created_by
          LEFT JOIN stores ms ON ms.id = m.warehouse_id
          LEFT JOIN LATERAL (SELECT s.name AS store FROM tenant_audit_log l JOIN stores s ON s.id::text = l.details ->> 'storeId'
                              WHERE l.action = 'PRODUCT_CREATED' AND l.entity_id = p.id::text LIMIT 1) a ON TRUE
         WHERE p.id = ${id}::uuid`);
      if (!r[0]) throw new NotFoundException(`Produto não encontrado: ${id}`);
      return { at: r[0].at ? r[0].at.toISOString() : null, by: r[0].by, store: r[0].store, imported: r[0].imported };
    });
  }

  /**
   * Elimina um produto. Se já tiver VENDAS associadas (invoice_items), não pode
   * ser apagado (integridade fiscal) → é apenas DESATIVADO. Caso contrário,
   * remove o produto e os seus saldos/movimentos/lotes de stock.
   */
  async deleteProduct(schema: string, id: string): Promise<{ deleted: boolean; deactivated: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const refs = await tx.$queryRaw<{ n: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS n FROM invoice_items WHERE product_id = ${id}::uuid`,
      );
      if ((refs[0]?.n ?? 0) > 0) {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET is_active = FALSE, updated_at = now() WHERE id = ${id}::uuid`);
        return { deleted: false, deactivated: true };
      }
      await tx.$executeRaw(Prisma.sql`DELETE FROM stock_movements WHERE product_id = ${id}::uuid`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM stock_items WHERE product_id = ${id}::uuid`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM product_batches WHERE product_id = ${id}::uuid`);
      const n = await tx.$executeRaw(Prisma.sql`DELETE FROM products WHERE id = ${id}::uuid`);
      // Um id que não existe NESTA empresa respondia "deleted: true".
      if (!n) throw new NotFoundException('Produto não encontrado.');
      return { deleted: true, deactivated: false };
    });
  }

  /** Elimina VÁRIOS produtos numa só transacção (mesma regra de deleteProduct, em lote). */
  async deleteProducts(schema: string, ids: string[]): Promise<{ deleted: number; deactivated: number }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const sold = await tx.$queryRaw<{ product_id: string }[]>(
        Prisma.sql`SELECT DISTINCT product_id FROM invoice_items WHERE product_id = ANY(${ids}::uuid[])`,
      );
      const soldIds = sold.map((r) => r.product_id);
      if (soldIds.length > 0) {
        await tx.$executeRaw(Prisma.sql`UPDATE products SET is_active = FALSE, updated_at = now() WHERE id = ANY(${soldIds}::uuid[])`);
      }
      const delIds = ids.filter((i) => !soldIds.includes(i));
      if (delIds.length === 0) return { deleted: 0, deactivated: soldIds.length };
      await tx.$executeRaw(Prisma.sql`DELETE FROM stock_movements WHERE product_id = ANY(${delIds}::uuid[])`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM stock_items WHERE product_id = ANY(${delIds}::uuid[])`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM product_batches WHERE product_id = ANY(${delIds}::uuid[])`);
      const n = await tx.$executeRaw(Prisma.sql`DELETE FROM products WHERE id = ANY(${delIds}::uuid[])`);
      return { deleted: Number(n), deactivated: soldIds.length };
    });
  }

  // ── Clientes ───────────────────────────────────────────────
  /**
   * Um NIF pertence a um só cliente ativo (compara só letras e dígitos, sem maiúsculas).
   * O NIF genérico do consumidor final (999999999) pode repetir-se. Verificação na
   * aplicação e não por índice único: bases antigas podem já ter repetidos.
   */
  private async assertTaxIdFree(tx: Prisma.TransactionClient, taxId: string | null, exceptId: string | null): Promise<void> {
    const key = (taxId ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!key || key === '999999999') return;
    const dup = await tx.$queryRaw<{ name: string }[]>(
      Prisma.sql`SELECT name FROM customers
                 WHERE is_active AND upper(regexp_replace(COALESCE(tax_id, ''), '[^A-Za-z0-9]', '', 'g')) = ${key}
                   AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)
                 LIMIT 1`,
    );
    if (dup[0]) throw new ConflictException(`Já existe um cliente com este NIF: ${dup[0].name}.`);
  }

  createCustomer(
    schema: string,
    input: {
      taxId?: string | null;
      name: string;
      email?: string | null;
      phone?: string | null;
      address?: string | null;
      priceGroupId?: string | null;
    },
  ): Promise<CustomerRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      await this.assertTaxIdFree(tx, input.taxId ?? null, null);
      const rows = await tx.$queryRaw<CustomerRow[]>(
        Prisma.sql`INSERT INTO customers (tax_id, name, email, phone, address)
          VALUES (${input.taxId ?? null}, ${input.name}, ${input.email ?? null},
                  ${input.phone ?? null}, ${input.address ?? null})
          RETURNING *`,
      );
      if (input.priceGroupId) {
        const g = await tx.$queryRaw<CustomerRow[]>(
          Prisma.sql`UPDATE customers SET price_group_id = ${input.priceGroupId}::uuid WHERE id = ${rows[0].id}::uuid RETURNING *`,
        );
        return g[0];
      }
      return rows[0];
    });
  }

  /** Lista clientes com ESTATÍSTICAS de compra (nº compras, total gasto, última
   *  compra) — só faturas válidas (status 'N'). Partilhado com caixa/loja online. */
  /** Alterações de clientes por (updated_at, id) — memória interna das apps, aos poucos.
   *  Inclui os desativados (a app retira-os da memória). Cursor com precisão total. */
  listCustomerChanges(schema: string, since: string, afterId: string | undefined, limit: number): Promise<(CustomerRow & { updated_cursor: string })[]> {
    const lim = Math.min(Math.max(1, Math.floor(limit)), 5000);
    const s = since || '1970-01-01T00:00:00Z';
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<(CustomerRow & { updated_cursor: string })[]>(
        Prisma.sql`SELECT c.id, c.tax_id, c.name, c.email, c.phone, c.address, c.province, c.municipality,
                          c.is_active, c.updated_at::text AS updated_cursor
                   FROM customers c
                   WHERE ${afterId
                     ? Prisma.sql`(c.updated_at, c.id) > (${s}::timestamptz, ${afterId}::uuid)`
                     : Prisma.sql`c.updated_at >= ${s}::timestamptz`}
                   ORDER BY c.updated_at, c.id LIMIT ${lim}`,
      ),
    );
  }

  listCustomers(schema: string, opts?: { q?: string; limit?: number; offset?: number }): Promise<CustomerRow[]> {
    if (opts?.limit !== undefined) {
      // PÁGINA + PESQUISA no servidor (empresas com muitos clientes): os totais de
      // compras calculam-se só para os clientes da página (LATERAL), não para todos.
      const q = (opts.q ?? '').trim();
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const where = q
        ? Prisma.sql`AND (c.name ILIKE ${like} OR c.tax_id = ${q} OR c.phone ILIKE ${like} OR c.email ILIKE ${like})`
        : Prisma.empty;
      const lim = Math.min(Math.max(1, Math.floor(opts.limit)), 2000);
      const off = Math.max(0, Math.floor(opts.offset ?? 0));
      return this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<CustomerRow[]>(
          Prisma.sql`SELECT c.*, COALESCE(s.purchases, 0)::int AS purchases,
                            COALESCE(s.total_spent, 0)::float AS total_spent, s.last_purchase
                     FROM customers c
                     LEFT JOIN LATERAL (
                       SELECT SUM(i.sale)::int AS purchases, SUM(i.gross)::float AS total_spent,
                              MAX(i.system_entry_date) FILTER (WHERE i.sale = 1) AS last_purchase
                       FROM ${NET_SALES} i WHERE i.customer_id = c.id
                     ) s ON TRUE
                     WHERE c.is_active = TRUE ${where}
                     ORDER BY c.name LIMIT ${lim} OFFSET ${off}`,
        ),
      );
    }
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<CustomerRow[]>(
        Prisma.sql`SELECT c.*,
                          COALESCE(s.purchases, 0)::int AS purchases,
                          COALESCE(s.total_spent, 0)::float AS total_spent,
                          s.last_purchase
                   FROM customers c
                   LEFT JOIN (
                     SELECT customer_id, SUM(sale)::int AS purchases,
                            SUM(gross)::float AS total_spent,
                            MAX(system_entry_date) FILTER (WHERE sale = 1) AS last_purchase
                     FROM ${NET_SALES} v WHERE customer_id IS NOT NULL
                     GROUP BY customer_id
                   ) s ON s.customer_id = c.id
                   WHERE c.is_active = TRUE ORDER BY c.name`,
      ),
    );
  }

  /** Totais dos clientes (cartões da Gestão) — sobre TODOS, não só a página carregada. */
  async customerStats(schema: string): Promise<{ total: number; withPurchases: number; totalSpent: number; purchases: number }> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ total: number; with_purchases: number; total_spent: number; purchases: number }[]>(
        Prisma.sql`SELECT (SELECT COUNT(*)::int FROM customers WHERE is_active = TRUE) AS total,
                          COUNT(DISTINCT i.customer_id)::int AS with_purchases,
                          COALESCE(SUM(i.gross), 0)::float AS total_spent,
                          COALESCE(SUM(i.sale), 0)::int AS purchases
                   FROM ${NET_SALES} i JOIN customers c ON c.id = i.customer_id AND c.is_active = TRUE`,
      ),
    );
    const r = rows[0];
    return { total: r?.total ?? 0, withPurchases: r?.with_purchases ?? 0, totalSpent: r?.total_spent ?? 0, purchases: r?.purchases ?? 0 };
  }

  /** Totais do catálogo (cartões da Gestão) — calculados no servidor sobre todo o catálogo. */
  async productStats(schema: string, storeId: string | null): Promise<{
    sellable: number; ingredients: number; inactive: number; outOfStock: number; online: number; stockValue: number;
  }> {
    const rows = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ sellable: number; ingredients: number; inactive: number; out_of_stock: number; online: number; stock_value: number }[]>(
        Prisma.sql`WITH p AS (
                     SELECT p.is_active, p.is_ingredient, p.is_production, p.show_online, p.unit_price, p.iva_code,
                            CASE WHEN p.shared_stock OR ${storeId ?? null}::uuid IS NULL
                                 THEN p.stock_qty ELSE COALESCE(si.quantity, 0) END AS qty
                     FROM products p
                     LEFT JOIN stock_items si ON si.product_id = p.id AND si.warehouse_id = ${storeId ?? null}::uuid
                   )
                   SELECT COUNT(*) FILTER (WHERE is_active AND NOT is_ingredient)::int AS sellable,
                          COUNT(*) FILTER (WHERE is_ingredient)::int AS ingredients,
                          COUNT(*) FILTER (WHERE NOT is_active)::int AS inactive,
                          COUNT(*) FILTER (WHERE is_active AND NOT is_ingredient AND NOT is_production AND qty <= 0)::int AS out_of_stock,
                          COUNT(*) FILTER (WHERE is_active AND NOT is_ingredient AND show_online)::int AS online,
                          COALESCE(SUM(CASE WHEN is_active AND NOT is_ingredient AND NOT is_production AND qty > 0
                                            THEN qty * unit_price * (1 + CASE iva_code WHEN 'NOR' THEN 0.14 WHEN 'INT' THEN 0.07 WHEN 'RED' THEN 0.05 ELSE 0 END)
                                       END), 0)::float AS stock_value
                   FROM p`,
      ),
    );
    const r = rows[0];
    return {
      sellable: r?.sellable ?? 0, ingredients: r?.ingredients ?? 0, inactive: r?.inactive ?? 0,
      outOfStock: r?.out_of_stock ?? 0, online: r?.online ?? 0, stockValue: Math.round((r?.stock_value ?? 0) * 100) / 100,
    };
  }

  async updateCustomer(
    schema: string,
    id: string,
    input: { name?: string; taxId?: string | null; email?: string | null; phone?: string | null;
             address?: string | null; province?: string | null; municipality?: string | null; priceGroupId?: string | null },
  ): Promise<CustomerRow> {
    const sets: Prisma.Sql[] = [];
    if (input.name !== undefined) sets.push(Prisma.sql`name = ${input.name}`);
    if (input.taxId !== undefined) sets.push(Prisma.sql`tax_id = ${input.taxId || null}`);
    if (input.email !== undefined) sets.push(Prisma.sql`email = ${input.email || null}`);
    if (input.phone !== undefined) sets.push(Prisma.sql`phone = ${input.phone || null}`);
    if (input.address !== undefined) sets.push(Prisma.sql`address = ${input.address || null}`);
    if (input.province !== undefined) sets.push(Prisma.sql`province = ${input.province || null}`);
    if (input.municipality !== undefined) sets.push(Prisma.sql`municipality = ${input.municipality || null}`);
    if (input.priceGroupId !== undefined) sets.push(Prisma.sql`price_group_id = ${input.priceGroupId || null}::uuid`);
    if (sets.length === 0) {
      const cur = await this.prisma.runInTenant(schema, (tx) =>
        tx.$queryRaw<CustomerRow[]>(Prisma.sql`SELECT * FROM customers WHERE id = ${id}::uuid`));
      if (!cur[0]) throw new NotFoundException('Cliente não encontrado.');
      return cur[0];
    }
    const rows = await this.prisma.runInTenant(schema, async (tx) => {
      if (input.taxId) await this.assertTaxIdFree(tx, input.taxId, id);
      return tx.$queryRaw<CustomerRow[]>(
        Prisma.sql`UPDATE customers SET ${Prisma.join([...sets, Prisma.sql`updated_at = now()`], ', ')} WHERE id = ${id}::uuid RETURNING *`,
      );
    });
    if (!rows[0]) throw new NotFoundException('Cliente não encontrado.');
    return rows[0];
  }

  /** Elimina o cliente; se tiver faturas associadas, apenas desativa (integridade). */
  async removeCustomer(schema: string, id: string): Promise<{ deleted: boolean; deactivated: boolean }> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const used = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM invoices WHERE customer_id = ${id}::uuid LIMIT 1`,
      );
      if (used[0]) {
        await tx.$executeRaw(Prisma.sql`UPDATE customers SET is_active = FALSE, updated_at = now() WHERE id = ${id}::uuid`);
        return { deleted: false, deactivated: true };
      }
      const n = await tx.$executeRaw(Prisma.sql`DELETE FROM customers WHERE id = ${id}::uuid`);
      if (!n) throw new NotFoundException('Cliente não encontrado.');
      return { deleted: true, deactivated: false };
    });
  }

  // ── Rascunho do carrinho por operador (cross-device) ───────
  /** Lê o rascunho do carrinho guardado para um operador (ou null). */
  async getCartDraft(schema: string, userId: string): Promise<unknown | null> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<{ cart_draft: unknown | null; updated_at: Date | null }[]>(
        Prisma.sql`SELECT cart_draft, updated_at FROM users WHERE id = ${userId}::uuid LIMIT 1`,
      );
      const draft = rows[0]?.cart_draft ?? null;
      // Carrinho com mais de 10 dias sem alterações: limpa-se sozinho. Rascunhos
      // antigos (sem `savedAt`) contam a partir da última gravação do utilizador.
      const declared = draft && typeof draft === 'object' ? Date.parse(String((draft as { savedAt?: unknown }).savedAt ?? '')) : NaN;
      const savedAt = Number.isFinite(declared) ? declared : rows[0]?.updated_at ? new Date(rows[0].updated_at).getTime() : NaN;
      if (Number.isFinite(savedAt) && Date.now() - savedAt > CART_DRAFT_TTL_MS) {
        // Só limpa se ninguém gravou entretanto (outro aparelho): condicional ao valor lido.
        await tx.$executeRaw(Prisma.sql`UPDATE users SET cart_draft = NULL WHERE id = ${userId}::uuid AND cart_draft = ${JSON.stringify(draft)}::jsonb`);
        return null;
      }
      return draft;
    });
  }

  /** Guarda (substitui) o rascunho do carrinho do operador. */
  async saveCartDraft(schema: string, userId: string, draft: unknown): Promise<void> {
    await this.prisma.runInTenant(schema, async (tx) => {
      await tx.$executeRaw(
        // `savedAt` só muda quando o carrinho MUDA (artigos/cliente): reenviar o mesmo
        // conteúdo (abrir a app, refresh do catálogo) não reinicia o prazo de 10 dias.
        Prisma.sql`UPDATE users SET cart_draft = CASE
            WHEN cart_draft IS NOT NULL AND (cart_draft - 'savedAt') = ${JSON.stringify(draft ?? {})}::jsonb THEN cart_draft
            ELSE ${JSON.stringify({ ...((draft ?? {}) as object), savedAt: new Date().toISOString() })}::jsonb END,
          updated_at = now() WHERE id = ${userId}::uuid`,
      );
    });
  }

  /** Limpa o rascunho do carrinho do operador (após finalizar/limpar). */
  async clearCartDraft(schema: string, userId: string): Promise<void> {
    await this.prisma.runInTenant(schema, async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`UPDATE users SET cart_draft = NULL, updated_at = now() WHERE id = ${userId}::uuid`,
      );
    });
  }
}
