import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface SupplierRow {
  id: string;
  code: string;
  name: string;
  nif: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  is_active: boolean;
}

export interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  store_id: string | null;
  is_default: boolean;
  is_active: boolean;
}

export interface StockLevelRow {
  product_id: string;
  product_code: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  quantity: string;
  min_qty: string;
}

@Injectable()
export class ErpRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Fornecedores ───────────────────────────────────────────
  createSupplier(
    schema: string,
    input: {
      code: string;
      name: string;
      nif?: string | null;
      email?: string | null;
      phone?: string | null;
      address?: string | null;
    },
  ): Promise<SupplierRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<SupplierRow[]>(
        Prisma.sql`INSERT INTO suppliers (code, name, nif, email, phone, address)
          VALUES (${input.code}, ${input.name}, ${input.nif ?? null},
                  ${input.email ?? null}, ${input.phone ?? null}, ${input.address ?? null})
          RETURNING *`,
      );
      return rows[0];
    });
  }

  listSuppliers(schema: string): Promise<SupplierRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<SupplierRow[]>(
        Prisma.sql`SELECT * FROM suppliers WHERE is_active = TRUE ORDER BY name`,
      ),
    );
  }

  // ── Armazéns ───────────────────────────────────────────────
  createWarehouse(
    schema: string,
    input: { code: string; name: string; storeId?: string | null; isDefault?: boolean },
  ): Promise<WarehouseRow> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<WarehouseRow[]>(
        Prisma.sql`INSERT INTO warehouses (code, name, store_id, is_default)
          VALUES (${input.code}, ${input.name}, ${input.storeId ?? null}::uuid, ${input.isDefault ?? false})
          RETURNING *`,
      );
      return rows[0];
    });
  }

  /** Locais de stock = LOJAS (o conceito de armazém foi eliminado; o stock é
   *  por loja). Devolve as lojas no formato esperado pelos seletores. */
  listWarehouses(schema: string): Promise<WarehouseRow[]> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<WarehouseRow[]>(
        Prisma.sql`SELECT id, code, name, is_default FROM stores
                   WHERE is_active = TRUE ORDER BY is_default DESC, name`,
      ),
    );
  }

  // ── Stock ──────────────────────────────────────────────────
  listStock(schema: string, storeId?: string): Promise<StockLevelRow[]> {
    const daLoja = storeId ? Prisma.sql`WHERE si.warehouse_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StockLevelRow[]>(
        Prisma.sql`SELECT si.product_id, p.code AS product_code, p.name AS product_name,
                          si.warehouse_id, w.code AS warehouse_code,
                          si.quantity, si.min_qty
                   FROM stock_items si
                   JOIN products p ON p.id = si.product_id
                   JOIN stores w ON w.id = si.warehouse_id
                   ${daLoja}
                   ORDER BY p.name, w.code`,
      ),
    );
  }

  /** Categorias de produto (para filtros de relatórios). */
  listCategories(schema: string): Promise<Array<{ id: string; name: string }>> {
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<Array<{ id: string; name: string }>>(
        Prisma.sql`SELECT id, name FROM product_categories ORDER BY name`,
      ),
    );
  }

  /** Marcas usadas nos produtos ativos (filtro «Marcas» da Análise de Stock). */
  listBrands(schema: string): Promise<string[]> {
    return this.prisma.runInTenant(schema, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ brand: string }>>(
        Prisma.sql`SELECT DISTINCT brand FROM products WHERE is_active = TRUE AND COALESCE(brand, '') <> '' ORDER BY brand LIMIT 1000`,
      );
      return rows.map((x) => x.brand);
    });
  }

  /** Cria (ou reutiliza, sem duplicar) uma categoria de produto pelo nome. */
  createCategory(schema: string, name: string): Promise<{ id: string; name: string }> {
    const clean = name.trim();
    return this.prisma.runInTenant(schema, async (tx) => {
      const found = await tx.$queryRaw<{ id: string; name: string }[]>(
        Prisma.sql`SELECT id, name FROM product_categories WHERE lower(name) = lower(${clean}) LIMIT 1`,
      );
      if (found[0]) return found[0];
      const rows = await tx.$queryRaw<{ id: string; name: string }[]>(
        Prisma.sql`INSERT INTO product_categories (name) VALUES (${clean}) RETURNING id, name`,
      );
      return rows[0];
    });
  }

  /** Produtos abaixo do mínimo (alerta de reposição). */
  listLowStock(schema: string, storeId?: string): Promise<StockLevelRow[]> {
    const daLoja = storeId ? Prisma.sql`AND si.warehouse_id = ${storeId}::uuid` : Prisma.empty;
    return this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<StockLevelRow[]>(
        Prisma.sql`SELECT si.product_id, p.code AS product_code, p.name AS product_name,
                          si.warehouse_id, w.code AS warehouse_code,
                          si.quantity, si.min_qty
                   FROM stock_items si
                   JOIN products p ON p.id = si.product_id
                   JOIN stores w ON w.id = si.warehouse_id
                   WHERE p.is_active = TRUE AND si.min_qty > 0 AND si.quantity <= si.min_qty ${daLoja}
                   ORDER BY p.name`,
      ),
    );
  }
}
