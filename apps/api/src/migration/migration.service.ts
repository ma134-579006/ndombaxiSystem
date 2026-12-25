import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantAuditService } from '../cashbox/tenant-audit.service';
import { StockService } from '../erp/stock.service';
import { sharePolicy } from '../common/stock-policy';
import { setStoresSql } from '../pos/store-catalog';
import {
  CUSTOMER_ALIASES, CustomerField,
  PRODUCT_ALIASES, ProductField,
  SUPPLIER_ALIASES, SupplierField,
  STOCK_ALIASES, StockField,
  mapHeaders, parseFlexibleNumber,
} from './column-aliases';
import { cleanName, hasLetters, isValidGtin, readBarcode, readCode, readStock } from './cell-values';
import { detectProductColumns } from './product-columns';
import { parseUploadedFile } from './parse-file';
import type { MigrationKind, MigrationTaxOptions } from './dto/migration.dto';
import { findTaxExemption, IVA_RATE, type IvaCode } from '@nexus/agt-xml';

export interface PreviewRow { action: 'CREATE' | 'UPDATE'; data: Record<string, unknown> }
export interface MigrationPreview {
  kind: MigrationKind;
  detectedColumns: Record<string, string>;
  unmappedColumns: string[];
  totalRows: number;
  toCreate: number;
  toUpdate: number;
  toSkip: number;
  sample: PreviewRow[];
  skippedSamples: { row: number; reason: string }[];
  /** Todas as colunas do ficheiro (para o utilizador poder corrigir o mapeamento). */
  headers?: string[];
  /** Como as colunas foram decididas. */
  notes?: string[];
  /** Problemas que o utilizador deve ver ANTES de importar. */
  warnings?: string[];
  /** Resumo do que vai entrar (só produtos). */
  summary?: { withBarcode: number; withStock: number; stockTotal: number; invalidBarcodes: number; duplicatesInFile: number };
  /** Lojas com coluna de stock própria no ficheiro («Stock - <Loja>»). */
  storeStock?: string[];
}
export interface MigrationApplyResult { kind: MigrationKind; created: number; updated: number; skipped: number; errors: string[]; warnings?: string[] }

/** Valores de uma linha de produto, já lidos com rigor. */
interface ProductCells {
  name: string; code: string; barcode: string; barcodeWarning?: string;
  stock: number | null; stockWarning?: string; cost: number | null; sale: number | null;
  /** Stock por loja do ficheiro (já limitado a ≥ 0); vazio se o ficheiro não o tem. */
  perStore: { label: string; value: number | null }[];
  /** O ficheiro tinha um código de barras no lugar do NOME (passa a código de barras). */
  nameWasBarcode?: boolean;
  barcodeHasLetters?: boolean;
}

const normStore = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Associa um rótulo de loja do ficheiro a uma loja da empresa (nome igual ou contido). */
function matchStore<T extends { name: string }>(label: string, stores: T[]): T | undefined {
  const l = normStore(label);
  return stores.find((s) => normStore(s.name) === l)
    ?? stores.find((s) => { const n = normStore(s.name); return n.length >= 3 && (n.includes(l) || l.includes(n)); });
}

type Actor = { id?: string | null; name?: string | null };
type OnProgress = (done: number, total: number) => void;

/** Importação a correr em segundo plano (para a barra de progresso real no painel). */
export interface MigrationJob {
  id: string; kind: MigrationKind; total: number; processed: number;
  status: 'running' | 'done' | 'error'; result?: MigrationApplyResult; error?: string; startedAt: number;
}
const SAMPLE_SIZE = 20;

/**
 * Nº de linhas por LOTE (cada lote = uma transacção própria).
 * NUNCA importar o ficheiro inteiro numa só transacção: o runInTenant tem
 * timeout de 30 s e cada linha faz 3–10 idas à BD remota (~13 ms cada) — um
 * ficheiro de ~1900 produtos leva minutos e rebentava com "Transaction already
 * closed" em TODAS as linhas após os 30 s (visto em produção a 02/07).
 * 50 linhas ≈ ≤500 queries ≈ poucos segundos — margem confortável.
 */
const BATCH_SIZE = 50;

/** Primeira linha útil de um erro (os erros do Prisma começam com linhas vazias). */
function firstErrorLine(e: unknown): string {
  const msg = e instanceof Error ? e.message : 'erro desconhecido';
  return (msg.split('\n').map((s) => s.trim()).filter(Boolean)[0] ?? 'erro').slice(0, 160);
}

/** Código interno curto e (na prática) único — usado quando o ficheiro de
 *  origem não traz um código de produto/fornecedor identificável. */
function generateInternalCode(prefix: string): string {
  return `${prefix}${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 900 + 100)}`;
}

/**
 * Migração inteligente de dados de OUTROS sistemas (Vendus, Primavera, PHC/
 * "Negócio", exportações Excel genéricas) — produtos, clientes e fornecedores.
 * Mapeamento de colunas 100% determinístico (ver column-aliases.ts — nunca usa
 * IA/heurística "criativa", por isso NUNCA alucina). Escrita sempre em UPSERT
 * (por código/NIF/nome) — nunca apaga nada; cada linha é isolada (uma falha
 * não interrompe as restantes).
 */
@Injectable()
export class MigrationService {
  private readonly logger = new Logger(MigrationService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditService,
  ) {}

  // ── Pré-visualização (NUNCA escreve na BD) ──────────────────────────────
  preview(schema: string, kind: MigrationKind, buffer: Buffer, fileName?: string, mapping?: Record<string, string> | null): Promise<MigrationPreview> {
    const { headers, rows } = parseUploadedFile(buffer, fileName, kind);
    if (kind === 'products') return this.previewProducts(schema, headers, rows, mapping ?? null);
    if (kind === 'customers') return this.previewCustomers(schema, headers, rows);
    if (kind === 'stock') return this.previewStock(schema, headers, rows);
    return this.previewSuppliers(schema, headers, rows);
  }

  /**
   * Aplicação (upsert; nunca destrutivo). `storeId` só se aplica a PRODUTOS:
   * loja específica (o stock importado fica "por loja", igual à criação manual
   * de produtos) ou `null`/omisso = "Todas as lojas" (stock partilhado — pool
   * central, o comportamento anterior). Clientes/fornecedores ignoram-no.
   */
  apply(
    schema: string, kind: MigrationKind, buffer: Buffer, fileName: string | undefined, actor: Actor,
    storeId?: string | null, mapping?: Record<string, string> | null, onProgress?: OnProgress,
    tax: MigrationTaxOptions | null = null,
  ): Promise<MigrationApplyResult> {
    const { headers, rows } = parseUploadedFile(buffer, fileName, kind);
    onProgress?.(0, rows.length);
    if (kind === 'products') return this.applyProducts(schema, headers, rows, actor, fileName, storeId ?? null, mapping ?? null, onProgress, tax);
    if (kind === 'customers') return this.applyCustomers(schema, headers, rows, actor, fileName, onProgress);
    if (kind === 'stock') return this.applyStock(schema, headers, rows, actor, fileName, onProgress);
    return this.applySuppliers(schema, headers, rows, actor, fileName, onProgress);
  }

  // ── Importação em segundo plano com progresso ───────────────────────────
  private readonly jobs = new Map<string, MigrationJob & { schema: string }>();

  /** Inicia a importação em segundo plano e devolve o id para consultar o progresso. */
  startApply(
    schema: string, kind: MigrationKind, buffer: Buffer, fileName: string | undefined, actor: Actor,
    storeId?: string | null, mapping?: Record<string, string> | null, tax: MigrationTaxOptions | null = null,
  ): { jobId: string } {
    // Limpa trabalhos com mais de 1 h (memória).
    const cutoff = Date.now() - 3600_000;
    for (const [k, j] of this.jobs) if (j.startedAt < cutoff) this.jobs.delete(k);
    const job: MigrationJob & { schema: string } = { id: randomUUID(), schema, kind, total: 0, processed: 0, status: 'running', startedAt: Date.now() };
    this.jobs.set(job.id, job);
    void this.apply(schema, kind, buffer, fileName, actor, storeId, mapping, (done, total) => { job.processed = done; job.total = total; }, tax)
      .then((res) => { job.result = res; job.processed = job.total; job.status = 'done'; })
      .catch((e: unknown) => { job.status = 'error'; job.error = e instanceof Error ? e.message : 'Falha na importação.'; this.logger.warn(`Migração em segundo plano falhou: ${job.error}`); });
    return { jobId: job.id };
  }

  /** Estado de uma importação (só da própria empresa). */
  getJob(schema: string, id: string): MigrationJob {
    const j = this.jobs.get(id);
    if (!j || j.schema !== schema) throw new NotFoundException('Importação não encontrada.');
    const { schema: _s, ...pub } = j;
    return pub;
  }

  /**
   * Fixa o saldo ABSOLUTO de stock de um produto numa loja (delta = alvo −
   * actual), usando o método ESTÁTICO `StockService.applyMovement` DENTRO da
   * transacção já aberta — nunca abre uma transacção aninhada (evitar esgotar
   * ligações à Aiven num import com muitas linhas). Mesma lógica de
   * `StockService.adjust()`, sem a transacção própria dessa função.
   */
  private async setAbsoluteStock(
    tx: Prisma.TransactionClient, productId: string, warehouseId: string, targetQty: number, reference: string,
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO stock_items (product_id, warehouse_id, quantity) VALUES (${productId}::uuid, ${warehouseId}::uuid, 0)
      ON CONFLICT (product_id, warehouse_id) DO NOTHING`);
    const cur = await tx.$queryRaw<{ quantity: string }[]>(Prisma.sql`
      SELECT quantity FROM stock_items WHERE product_id = ${productId}::uuid AND warehouse_id = ${warehouseId}::uuid FOR UPDATE`);
    const current = Number(cur[0]?.quantity ?? 0);
    const delta = targetQty - current;
    if (delta === 0) return;
    await StockService.applyMovement(tx, { productId, warehouseId, type: 'ADJUST', quantity: delta, reference });
  }

  /**
   * Fixa o stock TOTAL de um produto PARTILHADO (pool central). O pool vive na loja
   * principal (é onde o "criar produto" manual o põe), por isso passa pelo mesmo
   * `StockService.applyMovement`: saldo da loja + movimento + total, tudo de uma vez.
   * Antes escrevia-se só `products.stock_qty`: o produto ficava com stock mas SEM saldo
   * em nenhuma loja, e a 1.ª venda criava um saldo negativo na loja (total 219, lojas -1).
   * `current` = total actual se já se conhece (produto novo = 0), para poupar uma consulta.
   */
  private async setSharedTotal(
    tx: Prisma.TransactionClient, productId: string, targetQty: number, reference: string,
    defaultStoreId: string | null, current: number | null = null,
  ): Promise<void> {
    if (!defaultStoreId) {
      // Sem nenhuma loja ativa não há onde registar o saldo: mantém o comportamento antigo.
      await tx.$executeRaw(Prisma.sql`UPDATE products SET stock_qty = ${targetQty}, updated_at = now() WHERE id = ${productId}::uuid`);
      return;
    }
    let cur = current;
    if (cur === null) {
      const r = await tx.$queryRaw<{ q: string }[]>(Prisma.sql`SELECT stock_qty AS q FROM products WHERE id = ${productId}::uuid FOR UPDATE`);
      cur = Number(r[0]?.q ?? 0);
    }
    const delta = targetQty - cur;
    if (delta === 0) return;
    await StockService.applyMovement(tx, { productId, warehouseId: defaultStoreId, type: 'ADJUST', quantity: delta, reference });
  }

  // ═══════════════════════════ PRODUTOS ═══════════════════════════════════
  /** Lê UMA linha de produto com rigor (código de barras, stock vazio ≠ 0, nome limpo). */
  private readProductRow(r: Record<string, unknown>, cols: ReturnType<typeof detectProductColumns>): ProductCells {
    const m = cols.mapping;
    const barcodeSrc = m.barcode ?? (cols.barcodeFromCode ? m.code : undefined);
    const bc = barcodeSrc ? readBarcode(r[barcodeSrc]) : { value: '' as string, warning: undefined as string | undefined };
    let st: { value: number | null; warning?: string } = m.stock ? readStock(r[m.stock]) : { value: null };
    // Stock por loja: cada coluna lida com rigor; o total é a soma (null se todas vazias).
    const perStore = cols.storeStock.map((s) => {
      const v = readStock(r[s.header]);
      if (v.warning && !st.warning) st = { ...st, warning: v.warning };
      return { label: s.label, value: v.value };
    });
    if (perStore.length) {
      const known = perStore.filter((p) => p.value !== null);
      st = { value: known.length ? known.reduce((t, p) => t + (p.value as number), 0) : null, warning: st.warning };
    }
    const name = cleanName(r[m.name!]);
    let barcode = bc.value;
    let nameWasBarcode = false;
    // O ficheiro de origem tem por vezes o código de barras na coluna do NOME:
    // sem código de barras na linha, esse número passa a ser o código de barras.
    if (/^\d{8,14}$/.test(name) && !barcode) { barcode = name; nameWasBarcode = true; }
    else if (/^\d{8,14}$/.test(name)) nameWasBarcode = true;
    return {
      name,
      code: m.code ? readCode(r[m.code]) : '',
      barcode,
      barcodeWarning: bc.warning && !/^código GS1/.test(bc.warning) ? bc.warning : undefined,
      barcodeHasLetters: hasLetters(barcode),
      nameWasBarcode,
      stock: st.value,
      stockWarning: st.warning,
      perStore,
      cost: m.costPrice ? parseFlexibleNumber(r[m.costPrice]) : null,
      sale: m.salePrice ? parseFlexibleNumber(r[m.salePrice]) : null,
    };
  }

  private async previewProducts(schema: string, headers: string[], rows: Record<string, unknown>[], override: Record<string, string> | null = null): Promise<MigrationPreview> {
    const cols = detectProductColumns(headers, rows, override);
    const { mapping, unmapped } = cols;
    if (!mapping.name) {
      throw new BadRequestException(`Não encontrei a coluna de NOME do produto. Colunas do ficheiro: ${headers.join(', ')}`);
    }
    const existing = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ code: string; barcode: string | null }[]>(Prisma.sql`SELECT code, barcode FROM products`));
    const byCode = new Set(existing.map((p) => p.code));
    const byBarcode = new Set(existing.filter((p) => p.barcode).map((p) => (p.barcode as string).trim()));

    let toCreate = 0, toUpdate = 0, toSkip = 0;
    let withBarcode = 0, withStock = 0, stockTotal = 0, invalidBarcodes = 0, duplicatesInFile = 0, sciNotation = 0, negativeStock = 0;
    let nameAsBarcode = 0, lettersBarcode = 0;
    const lettersExamples: string[] = [];
    const seen = new Set<string>();
    const invalidExamples: string[] = [];
    const sample: PreviewRow[] = [];
    const skippedSamples: { row: number; reason: string }[] = [];
    rows.forEach((r, i) => {
      const c = this.readProductRow(r, cols);
      if (!c.name) { toSkip++; if (skippedSamples.length < 10) skippedSamples.push({ row: i + 2, reason: 'sem nome' }); return; }
      const found = (!!c.code && byCode.has(c.code)) || (!!c.barcode && byBarcode.has(c.barcode));
      const action: PreviewRow['action'] = found ? 'UPDATE' : 'CREATE';
      if (action === 'CREATE') toCreate++; else toUpdate++;
      if (c.barcode) {
        withBarcode++;
        if (!isValidGtin(c.barcode)) { invalidBarcodes++; if (invalidExamples.length < 3) invalidExamples.push(c.barcode); }
      }
      if (c.barcodeWarning) sciNotation++;
      if (c.nameWasBarcode) nameAsBarcode++;
      if (c.barcodeHasLetters) { lettersBarcode++; if (lettersExamples.length < 3) lettersExamples.push(c.barcode); }
      if (c.stock !== null) { withStock++; stockTotal += c.stock; }
      if (c.stockWarning) negativeStock++;
      const key = c.code || c.barcode;
      if (key) { if (seen.has(key)) duplicatesInFile++; else seen.add(key); }
      if (sample.length < SAMPLE_SIZE) {
        sample.push({
          action,
          data: {
            nome: c.name,
            'código': c.code || (c.barcode ? '(= código de barras)' : '(gerado automaticamente)'),
            'código de barras': c.barcode || null,
            stock: c.stock,
            ...(c.perStore.length ? { lojas: c.perStore.map((p) => `${p.label}: ${p.value ?? '—'}`).join(' · ') } : {}),
            custo: c.cost,
            venda: c.sale,
          },
        });
      }
    });

    const warnings: string[] = [];
    if (!mapping.stock && !cols.storeStock.length) warnings.push('Não encontrei a coluna de STOCK — os produtos novos ficam com stock 0. Escolha a coluna em «Colunas reconhecidas».');
    else if (mapping.stock && withStock === 0) warnings.push(`A coluna de stock «${mapping.stock}» está vazia em todas as linhas — o stock não vai ser importado.`);
    if (!mapping.barcode && !cols.barcodeFromCode) warnings.push('Não encontrei a coluna de CÓDIGO DE BARRAS — o leitor não vai encontrar estes produtos. Escolha a coluna em «Colunas reconhecidas».');
    if (!mapping.salePrice) warnings.push('Não encontrei a coluna de PREÇO DE VENDA — os produtos ficam a 0 Kz.');
    if (sciNotation) warnings.push(`${sciNotation} código(s) de barras em notação científica (o Excel cortou os dígitos) — ficam SEM código de barras. Formate a coluna como Texto e exporte de novo.`);
    if (invalidBarcodes) warnings.push(`${invalidBarcodes} código(s) de barras com dígito de controlo inválido (ex.: ${invalidExamples.join(', ')}) — serão importados tal como estão; confirme no ficheiro.`);
    if (duplicatesInFile) warnings.push(`${duplicatesInFile} linha(s) repetem um código/código de barras já visto no ficheiro — a última vence.`);
    if (nameAsBarcode) warnings.push(`${nameAsBarcode} linha(s) têm um CÓDIGO DE BARRAS no lugar do nome (vem assim do ficheiro) — o número é usado como código de barras; corrija o nome depois em Produtos.`);
    if (lettersBarcode) warnings.push(`${lettersBarcode} código(s) de barras com letras (ex.: ${lettersExamples.join(', ')}) — não são EAN; mantidos tal como estão.`);
    if (cols.storeStock.length) {
      const stores = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT id, name FROM stores WHERE is_active = TRUE`));
      const miss = cols.storeStock.filter((c) => !matchStore(c.label, stores)).map((c) => `«${c.label}»`);
      if (miss.length) warnings.push(`Lojas do ficheiro sem correspondência na empresa: ${miss.join(', ')} — o stock dessas colunas soma-se ao total (crie a loja com o mesmo nome para separar).`);
    }
    if (negativeStock) warnings.push(`${negativeStock} linha(s) com stock negativo — tratadas como 0.`);

    return {
      kind: 'products', detectedColumns: mapping as Record<string, string>, unmappedColumns: unmapped, totalRows: rows.length,
      toCreate, toUpdate, toSkip, sample, skippedSamples,
      headers, notes: cols.notes, warnings,
      summary: { withBarcode, withStock, stockTotal: Math.round(stockTotal * 1000) / 1000, invalidBarcodes, duplicatesInFile },
      storeStock: cols.storeStock.map((s) => s.label),
    };
  }

  private async applyProducts(
    schema: string, headers: string[], rows: Record<string, unknown>[], actor: Actor, fileName?: string,
    storeId: string | null = null, override: Record<string, string> | null = null, onProgress?: OnProgress,
    tax: MigrationTaxOptions | null = null,
  ): Promise<MigrationApplyResult> {
    const cols = detectProductColumns(headers, rows, override);
    const { mapping } = cols;
    if (!mapping.name) throw new BadRequestException('Não encontrei a coluna de nome do produto.');
    // IVA escolhido no ecrã: taxa dos produtos e, se o ficheiro trouxer PVP (com
    // IVA), o preço guardado é o LÍQUIDO (o sistema soma o IVA na venda).
    const ivaCode = tax?.ivaCode ?? 'NOR';
    const ivaRate = IVA_RATE[ivaCode as IvaCode] ?? 0;
    let exemption: { code: string; reason: string } | null = null;
    if (ivaCode === 'ISE' || ivaCode === 'OUT') {
      const ex = findTaxExemption(tax?.exemptionCode) ?? (ivaCode === 'OUT' ? findTaxExemption('M02') : undefined);
      if (!ex) throw new BadRequestException('Produtos isentos de IVA: escolha o código de isenção da AGT (ex.: M10 bens alimentares, M11 medicamentos).');
      exemption = { code: ex.code, reason: ex.reason };
    }
    const toNet = (gross: number | null): number | null =>
      gross === null ? null : tax?.pricesIncludeIva && ivaRate > 0 ? Math.round((gross / (1 + ivaRate / 100)) * 100) / 100 : gross;
    let noBarcodeSci = 0, clampedStock = 0;
    let created = 0, updated = 0, skipped = 0;
    const errors: string[] = [];
    const stockRef = `Migração${fileName ? ` (${fileName})` : ''}`;

    // Loja escolhida: valida UMA vez (transacção curta) — nunca confia num id do
    // frontend. Se escolhida, lista TODAS as lojas ativas: um produto NOVO semeia
    // stock_items=0 nas outras lojas (preserva o invariante stock_qty = Σ stock_items).
    let targetStore: { id: string; name?: string } | null = null;
    let allActiveStores: { id: string; name: string }[] = [];
    const share = await this.prisma.runInTenant(schema, (tx) => sharePolicy(tx));
    if (!storeId && !share.stock) {
      // Uma só loja e o stock não é partilhado: o ficheiro é dessa loja. Marcado como partilhado,
      // a segunda loja que a empresa abrisse já nascia a vender o stock da primeira.
      const active = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM stores WHERE is_active = TRUE LIMIT 2`));
      if (active.length === 1) storeId = active[0].id;
    }
    if (storeId) {
      await this.prisma.runInTenant(schema, async (tx) => {
        const s = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT id, name FROM stores WHERE id = ${storeId}::uuid AND is_active = TRUE LIMIT 1`);
        if (!s[0]) throw new BadRequestException('A loja escolhida não existe ou está inactiva.');
        targetStore = s[0];
        allActiveStores = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT id, name FROM stores WHERE is_active = TRUE`);
      });
    }
    // Loja principal (onde vive o stock dos produtos PARTILHADOS), consultada UMA vez.
    const defaultStoreId = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM stores WHERE is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    )))[0]?.id ?? null;
    // Stock POR LOJA no ficheiro: sem loja escolhida e com TODAS as colunas a
    // corresponder a lojas da empresa, cada loja recebe o seu stock (por loja).
    let storeColMap: { label: string; storeId: string }[] = [];
    if (cols.storeStock.length) {
      if (!allActiveStores.length) {
        allActiveStores = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT id, name FROM stores WHERE is_active = TRUE`));
      }
      const matched = cols.storeStock.map((c) => ({ label: c.label, st: matchStore(c.label, allActiveStores) }));
      const chosen = targetStore as { id: string } | null;
      if (chosen) {
        // Loja escolhida: usa a coluna dessa loja (se existir); senão o total.
        const own = matched.find((x) => x.st?.id === chosen.id);
        storeColMap = own ? [{ label: own.label, storeId: chosen.id }] : [];
      } else if (matched.every((x) => x.st)) {
        storeColMap = matched.map((x) => ({ label: x.label, storeId: x.st!.id }));
      }
    }
    const perStoreMode = !targetStore && storeColMap.length > 0;
    const stockFor = (cells: ProductCells): number | null => {
      if (targetStore && storeColMap.length) return cells.perStore.find((p) => p.label === storeColMap[0].label)?.value ?? null;
      return cells.stock;
    };

    // Importa por LOTES — cada lote na sua transacção. Um lote que falhe por
    // inteiro (ex.: timeout) não perde os lotes anteriores nem trava os seguintes.
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const end = Math.min(start + BATCH_SIZE, rows.length);
      onProgress?.(start, rows.length);
      let bCreated = 0, bUpdated = 0, bSkipped = 0;
      const bErrors: string[] = [];
      try {
        await this.prisma.runInTenant(schema, async (tx) => {
          // Cache de categorias por lote: recarregada do estado COMMITADO — se um
          // lote anterior falhou, ids de categorias dele não sobrevivem aqui.
          const catRows = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT id, name FROM product_categories`);
          const catByName = new Map(catRows.map((c) => [c.name.trim().toLowerCase(), c.id]));

          for (let i = start; i < end; i++) {
            const r = rows[i];
            const cells = this.readProductRow(r, cols);
            const name = cells.name;
            if (!name) { bSkipped++; continue; }
            try {
          const code = cells.code;
          const barcode = cells.barcode;
          const stock = stockFor(cells);
          const costPrice = cells.cost;
          const salePrice = toNet(cells.sale);
          if (cells.barcodeWarning) noBarcodeSci++;
          if (cells.stockWarning) clampedStock++;

          let categoryId: string | null = null;
          if (mapping.category) {
            const catName = String(r[mapping.category] ?? '').trim();
            if (catName) {
              const key = catName.toLowerCase();
              categoryId = catByName.get(key) ?? null;
              if (!categoryId) {
                const ins = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`INSERT INTO product_categories (name) VALUES (${catName}) RETURNING id`);
                categoryId = ins[0].id;
                catByName.set(key, categoryId);
              }
            }
          }

          let existingRow: { id: string; shared_stock: boolean } | undefined;
          if (code) {
            const f = await tx.$queryRaw<{ id: string; shared_stock: boolean }[]>(Prisma.sql`SELECT id, shared_stock FROM products WHERE code = ${code} LIMIT 1`);
            existingRow = f[0];
          }
          if (!existingRow && barcode) {
            const f = await tx.$queryRaw<{ id: string; shared_stock: boolean }[]>(Prisma.sql`SELECT id, shared_stock FROM products WHERE barcode = ${barcode} LIMIT 1`);
            existingRow = f[0];
          }

          if (existingRow) {
            const sets: Prisma.Sql[] = [Prisma.sql`name = ${name}`, Prisma.sql`updated_at = now()`];
            if (categoryId) sets.push(Prisma.sql`category_id = ${categoryId}::uuid`);
            if (costPrice !== null) sets.push(Prisma.sql`cost_price = ${costPrice}`);
            if (salePrice !== null) sets.push(Prisma.sql`unit_price = ${salePrice}`);
            if (tax) {
              sets.push(Prisma.sql`iva_code = ${ivaCode}`);
              sets.push(Prisma.sql`exemption_code = ${exemption?.code ?? null}`);
              sets.push(Prisma.sql`exemption_reason = ${exemption?.reason ?? null}`);
            }
            if (perStoreMode && !existingRow.shared_stock) {
              for (const sc of storeColMap) {
                const v = cells.perStore.find((p) => p.label === sc.label)?.value;
                if (v !== null && v !== undefined) await this.setAbsoluteStock(tx, existingRow.id, sc.storeId, Math.max(0, v), stockRef);
              }
            } else if (stock !== null) {
              if (existingRow.shared_stock) {
                // Partilhado (pool central, na loja principal): ajusta o TOTAL pelo
                // mesmo caminho dos movimentos — nunca só o espelho stock_qty.
                await this.setSharedTotal(tx, existingRow.id, Math.max(0, stock), stockRef, defaultStoreId);
              } else if (targetStore) {
                // Por loja + o utilizador escolheu a loja: ajusta o saldo ABSOLUTO
                // dessa loja (fora do UPDATE — StockService também actualiza o
                // espelho stock_qty). Sem loja escolhida, nunca se mexe (evita
                // desfasar o livro por loja sem saber a qual loja pertence).
                await this.setAbsoluteStock(tx, existingRow.id, targetStore.id, Math.max(0, stock), stockRef);
              }
            }
            await tx.$executeRaw(Prisma.sql`UPDATE products SET ${Prisma.join(sets, ', ')} WHERE id = ${existingRow.id}::uuid`);
            bUpdated++;
          } else {
            const finalCode = code || barcode || generateInternalCode('MIG');
            const shared = !targetStore && !perStoreMode;
            const insertedRows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
              INSERT INTO products (code, barcode, name, category_id, iva_code, exemption_code, exemption_reason, unit_price, cost_price, stock_qty, shared_stock, show_online)
              VALUES (${finalCode}, ${barcode || null}, ${name}, ${categoryId}::uuid, ${ivaCode}, ${exemption?.code ?? null}, ${exemption?.reason ?? null}, ${salePrice ?? 0}, ${costPrice ?? 0}, 0, ${shared}, TRUE)
              RETURNING id`);
            // Lojas separadas: o produto novo é da loja escolhida, ou das que têm unidades no ficheiro.
            if (!share.products && !shared && allActiveStores.length > 1) {
              const own = targetStore ? [targetStore.id] : storeColMap.filter((sc) => Number(cells.perStore.find((x) => x.label === sc.label)?.value ?? 0) > 0).map((sc) => sc.storeId);
              if (own.length) await tx.$executeRaw(setStoresSql(own, Prisma.sql`id = ${insertedRows[0].id}::uuid`));
            }
            // Partilhado: o stock importado entra pela loja principal (saldo + movimento + total).
            if (shared && (stock ?? 0) > 0) {
              await this.setSharedTotal(tx, insertedRows[0].id, Math.max(0, stock ?? 0), stockRef, defaultStoreId, 0);
            }
            if (perStoreMode) {
              // Stock por loja do ficheiro: cada loja recebe o seu valor; as outras 0.
              for (const st of allActiveStores) {
                const sc = storeColMap.find((x) => x.storeId === st.id);
                const v = sc ? cells.perStore.find((p) => p.label === sc.label)?.value ?? 0 : 0;
                await this.setAbsoluteStock(tx, insertedRows[0].id, st.id, Math.max(0, v ?? 0), stockRef);
              }
            } else if (targetStore) {
              // Por loja: semeia stock_items=0 em TODAS as lojas ativas e a
              // quantidade importada só na loja escolhida — preserva o invariante
              // stock_qty = Σ stock_items (igual à criação manual de produtos).
              for (const st of allActiveStores) {
                const qty = st.id === targetStore.id ? Math.max(0, stock ?? 0) : 0;
                await this.setAbsoluteStock(tx, insertedRows[0].id, st.id, qty, stockRef);
              }
            }
            bCreated++;
          }
            } catch (e) {
              bSkipped++;
              const msg = firstErrorLine(e);
              if (bErrors.length < 15) bErrors.push(`Linha ${i + 2} (${name}): ${msg.slice(0, 90)}`);
              this.logger.warn(`Migração de produtos falhou na linha ${i + 2}: ${msg}`);
            }
          }
        });
        // Lote commitado → consolida os contadores.
        created += bCreated; updated += bUpdated; skipped += bSkipped;
        for (const e of bErrors) if (errors.length < 15) errors.push(e);
      } catch (e) {
        // O LOTE inteiro falhou (rollback) — nada deste lote persistiu; os lotes
        // anteriores estão salvos e os seguintes continuam.
        skipped += end - start;
        const msg = firstErrorLine(e);
        if (errors.length < 15) errors.push(`Linhas ${start + 2}–${end + 1}: lote falhou (${msg.slice(0, 90)})`);
        this.logger.warn(`Migração de produtos: lote ${start + 2}–${end + 1} falhou por inteiro: ${msg}`);
      }
    }

    await this.audit.record(schema, {
      actorId: actor.id, actorName: actor.name, action: 'MIGRATION_IMPORT',
      entity: 'products', details: { fileName, created, updated, skipped },
    });
    const warnings: string[] = [];
    if (noBarcodeSci) warnings.push(`${noBarcodeSci} produto(s) ficaram SEM código de barras (notação científica no ficheiro).`);
    if (clampedStock) warnings.push(`${clampedStock} produto(s) tinham stock negativo — importados com 0.`);
    return { kind: 'products', created, updated, skipped, errors, warnings };
  }

  // ═══════════════════════════ CLIENTES ═══════════════════════════════════
  private async previewCustomers(schema: string, headers: string[], rows: Record<string, unknown>[]): Promise<MigrationPreview> {
    const { mapping, unmapped } = mapHeaders<CustomerField>(headers, CUSTOMER_ALIASES);
    if (!mapping.name) throw new BadRequestException(`Não encontrei a coluna de NOME do cliente. Colunas do ficheiro: ${headers.join(', ')}`);
    const existing = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ tax_id: string | null; name: string }[]>(Prisma.sql`SELECT tax_id, name FROM customers`));
    const byTax = new Set(existing.filter((c) => c.tax_id).map((c) => (c.tax_id as string).trim().toLowerCase()));
    const byName = new Set(existing.map((c) => c.name.trim().toLowerCase()));

    let toCreate = 0, toUpdate = 0, toSkip = 0;
    const sample: PreviewRow[] = [];
    const skippedSamples: { row: number; reason: string }[] = [];
    rows.forEach((r, i) => {
      const name = String(r[mapping.name!] ?? '').trim();
      if (!name) { toSkip++; if (skippedSamples.length < 10) skippedSamples.push({ row: i + 2, reason: 'sem nome' }); return; }
      const taxId = mapping.taxId ? String(r[mapping.taxId] ?? '').trim() : '';
      const found = (!!taxId && byTax.has(taxId.toLowerCase())) || byName.has(name.toLowerCase());
      const action: PreviewRow['action'] = found ? 'UPDATE' : 'CREATE';
      if (action === 'CREATE') toCreate++; else toUpdate++;
      if (sample.length < SAMPLE_SIZE) {
        sample.push({ action, data: { name, taxId: taxId || null, dívida: mapping.debt ? parseFlexibleNumber(r[mapping.debt]) : null } });
      }
    });
    return { kind: 'customers', detectedColumns: mapping as Record<string, string>, unmappedColumns: unmapped, totalRows: rows.length, toCreate, toUpdate, toSkip, sample, skippedSamples };
  }

  private async applyCustomers(
    schema: string, headers: string[], rows: Record<string, unknown>[], actor: Actor, fileName?: string, onProgress?: OnProgress,
  ): Promise<MigrationApplyResult> {
    const { mapping } = mapHeaders<CustomerField>(headers, CUSTOMER_ALIASES);
    if (!mapping.name) throw new BadRequestException('Não encontrei a coluna de nome do cliente.');
    let created = 0, updated = 0, skipped = 0;
    const errors: string[] = [];
    const dateLabel = new Date().toLocaleDateString('pt-PT');
    const sourceLabel = `Importado de ${fileName || 'ficheiro'} em ${dateLabel}`;

    // Por LOTES — cada lote na sua transacção (ver nota em BATCH_SIZE).
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const end = Math.min(start + BATCH_SIZE, rows.length);
      onProgress?.(start, rows.length);
      let bCreated = 0, bUpdated = 0, bSkipped = 0;
      const bErrors: string[] = [];
      try {
        await this.prisma.runInTenant(schema, async (tx) => {
          for (let i = start; i < end; i++) {
            const r = rows[i];
            const name = String(r[mapping.name!] ?? '').trim();
            if (!name) { bSkipped++; continue; }
            try {
              const taxId = mapping.taxId ? String(r[mapping.taxId] ?? '').trim() : '';
              const phone = mapping.phone ? String(r[mapping.phone] ?? '').trim() : '';
              const email = mapping.email ? String(r[mapping.email] ?? '').trim() : '';
              const address = mapping.address ? String(r[mapping.address] ?? '').trim() : '';
              const historyTxt = mapping.history ? String(r[mapping.history] ?? '').trim() : '';
              const debt = mapping.debt ? parseFlexibleNumber(r[mapping.debt]) : 0;

              let existing: { id: string; notes: string | null } | undefined;
              if (taxId) {
                const f = await tx.$queryRaw<{ id: string; notes: string | null }[]>(
                  Prisma.sql`SELECT id, notes FROM customers WHERE lower(trim(tax_id)) = ${taxId.toLowerCase()} LIMIT 1`);
                existing = f[0];
              }
              if (!existing) {
                const f = await tx.$queryRaw<{ id: string; notes: string | null }[]>(
                  Prisma.sql`SELECT id, notes FROM customers WHERE lower(trim(name)) = ${name.toLowerCase()} LIMIT 1`);
                existing = f[0];
              }
              const newNote = historyTxt ? `[${sourceLabel}] ${historyTxt}` : null;

              let customerId: string;
              if (existing) {
                const sets: Prisma.Sql[] = [Prisma.sql`name = ${name}`, Prisma.sql`updated_at = now()`];
                if (taxId) sets.push(Prisma.sql`tax_id = ${taxId}`);
                if (phone) sets.push(Prisma.sql`phone = ${phone}`);
                if (email) sets.push(Prisma.sql`email = ${email}`);
                if (address) sets.push(Prisma.sql`address = ${address}`);
                if (newNote) {
                  const combined = existing.notes ? `${existing.notes}\n${newNote}` : newNote;
                  sets.push(Prisma.sql`notes = ${combined}`);
                }
                await tx.$executeRaw(Prisma.sql`UPDATE customers SET ${Prisma.join([...sets, Prisma.sql`updated_at = now()`], ', ')} WHERE id = ${existing.id}::uuid`);
                customerId = existing.id;
                bUpdated++;
              } else {
                const ins = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
                  INSERT INTO customers (tax_id, name, phone, email, address, notes)
                  VALUES (${taxId || null}, ${name}, ${phone || null}, ${email || null}, ${address || null}, ${newNote})
                  RETURNING id`);
                customerId = ins[0].id;
                bCreated++;
              }

              if (debt > 0) {
                // Evita duplicar o MESMO saldo inicial se o ficheiro for reimportado.
                const dup = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
                  SELECT COUNT(*)::int AS n FROM receivables
                  WHERE customer_id = ${customerId}::uuid AND notes ILIKE 'Importado%' AND original_amount = ${debt}`);
                if ((dup[0]?.n ?? 0) === 0) {
                  await tx.$executeRaw(Prisma.sql`
                    INSERT INTO receivables (customer_id, customer_name, invoice_number, original_amount, paid_amount, status, notes)
                    VALUES (${customerId}::uuid, ${name}, 'SALDO INICIAL', ${debt}, 0, 'OPEN', ${sourceLabel})`);
                }
              }
            } catch (e) {
              bSkipped++;
              const msg = firstErrorLine(e);
              if (bErrors.length < 15) bErrors.push(`Linha ${i + 2} (${name}): ${msg.slice(0, 90)}`);
              this.logger.warn(`Migração de clientes falhou na linha ${i + 2}: ${msg}`);
            }
          }
        });
        created += bCreated; updated += bUpdated; skipped += bSkipped;
        for (const e of bErrors) if (errors.length < 15) errors.push(e);
      } catch (e) {
        skipped += end - start;
        const msg = firstErrorLine(e);
        if (errors.length < 15) errors.push(`Linhas ${start + 2}–${end + 1}: lote falhou (${msg.slice(0, 90)})`);
        this.logger.warn(`Migração de clientes: lote ${start + 2}–${end + 1} falhou por inteiro: ${msg}`);
      }
    }

    await this.audit.record(schema, {
      actorId: actor.id, actorName: actor.name, action: 'MIGRATION_IMPORT',
      entity: 'customers', details: { fileName, created, updated, skipped },
    });
    return { kind: 'customers', created, updated, skipped, errors };
  }

  // ═══════════════════════════ FORNECEDORES ═══════════════════════════════
  private async previewSuppliers(schema: string, headers: string[], rows: Record<string, unknown>[]): Promise<MigrationPreview> {
    const { mapping, unmapped } = mapHeaders<SupplierField>(headers, SUPPLIER_ALIASES);
    if (!mapping.name) throw new BadRequestException(`Não encontrei a coluna de NOME do fornecedor. Colunas do ficheiro: ${headers.join(', ')}`);
    const existing = await this.prisma.runInTenant(schema, (tx) =>
      tx.$queryRaw<{ nif: string | null; name: string }[]>(Prisma.sql`SELECT nif, name FROM suppliers`));
    const byTax = new Set(existing.filter((s) => s.nif).map((s) => (s.nif as string).trim().toLowerCase()));
    const byName = new Set(existing.map((s) => s.name.trim().toLowerCase()));

    let toCreate = 0, toUpdate = 0, toSkip = 0;
    const sample: PreviewRow[] = [];
    const skippedSamples: { row: number; reason: string }[] = [];
    rows.forEach((r, i) => {
      const name = String(r[mapping.name!] ?? '').trim();
      if (!name) { toSkip++; if (skippedSamples.length < 10) skippedSamples.push({ row: i + 2, reason: 'sem nome' }); return; }
      const taxId = mapping.taxId ? String(r[mapping.taxId] ?? '').trim() : '';
      const found = (!!taxId && byTax.has(taxId.toLowerCase())) || byName.has(name.toLowerCase());
      const action: PreviewRow['action'] = found ? 'UPDATE' : 'CREATE';
      if (action === 'CREATE') toCreate++; else toUpdate++;
      if (sample.length < SAMPLE_SIZE) {
        sample.push({ action, data: { name, taxId: taxId || null, dívida: mapping.debt ? parseFlexibleNumber(r[mapping.debt]) : null } });
      }
    });
    return { kind: 'suppliers', detectedColumns: mapping as Record<string, string>, unmappedColumns: unmapped, totalRows: rows.length, toCreate, toUpdate, toSkip, sample, skippedSamples };
  }

  private async applySuppliers(
    schema: string, headers: string[], rows: Record<string, unknown>[], actor: Actor, fileName?: string, onProgress?: OnProgress,
  ): Promise<MigrationApplyResult> {
    const { mapping } = mapHeaders<SupplierField>(headers, SUPPLIER_ALIASES);
    if (!mapping.name) throw new BadRequestException('Não encontrei a coluna de nome do fornecedor.');
    let created = 0, updated = 0, skipped = 0;
    const errors: string[] = [];
    const dateLabel = new Date().toLocaleDateString('pt-PT');
    const sourceLabel = `Importado de ${fileName || 'ficheiro'} em ${dateLabel}`;

    // Por LOTES — cada lote na sua transacção (ver nota em BATCH_SIZE).
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const end = Math.min(start + BATCH_SIZE, rows.length);
      onProgress?.(start, rows.length);
      let bCreated = 0, bUpdated = 0, bSkipped = 0;
      const bErrors: string[] = [];
      try {
        await this.prisma.runInTenant(schema, async (tx) => {
          for (let i = start; i < end; i++) {
            const r = rows[i];
            const name = String(r[mapping.name!] ?? '').trim();
            if (!name) { bSkipped++; continue; }
            try {
              const taxId = mapping.taxId ? String(r[mapping.taxId] ?? '').trim() : '';
              const phone = mapping.phone ? String(r[mapping.phone] ?? '').trim() : '';
              const email = mapping.email ? String(r[mapping.email] ?? '').trim() : '';
              const address = mapping.address ? String(r[mapping.address] ?? '').trim() : '';
              const historyTxt = mapping.history ? String(r[mapping.history] ?? '').trim() : '';
              const debt = mapping.debt ? parseFlexibleNumber(r[mapping.debt]) : 0;

              let existing: { id: string; notes: string | null } | undefined;
              if (taxId) {
                const f = await tx.$queryRaw<{ id: string; notes: string | null }[]>(
                  Prisma.sql`SELECT id, notes FROM suppliers WHERE lower(trim(nif)) = ${taxId.toLowerCase()} LIMIT 1`);
                existing = f[0];
              }
              if (!existing) {
                const f = await tx.$queryRaw<{ id: string; notes: string | null }[]>(
                  Prisma.sql`SELECT id, notes FROM suppliers WHERE lower(trim(name)) = ${name.toLowerCase()} LIMIT 1`);
                existing = f[0];
              }
              const newNote = historyTxt ? `[${sourceLabel}] ${historyTxt}` : null;

              let supplierId: string;
              if (existing) {
                const sets: Prisma.Sql[] = [Prisma.sql`name = ${name}`, Prisma.sql`updated_at = now()`];
                if (taxId) sets.push(Prisma.sql`nif = ${taxId}`);
                if (phone) sets.push(Prisma.sql`phone = ${phone}`);
                if (email) sets.push(Prisma.sql`email = ${email}`);
                if (address) sets.push(Prisma.sql`address = ${address}`);
                if (newNote) {
                  const combined = existing.notes ? `${existing.notes}\n${newNote}` : newNote;
                  sets.push(Prisma.sql`notes = ${combined}`);
                }
                await tx.$executeRaw(Prisma.sql`UPDATE suppliers SET ${Prisma.join(sets, ', ')} WHERE id = ${existing.id}::uuid`);
                supplierId = existing.id;
                bUpdated++;
              } else {
                const code = generateInternalCode('FORN');
                const ins = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
                  INSERT INTO suppliers (code, name, nif, phone, email, address, notes)
                  VALUES (${code}, ${name}, ${taxId || null}, ${phone || null}, ${email || null}, ${address || null}, ${newNote})
                  RETURNING id`);
                supplierId = ins[0].id;
                bCreated++;
              }

              if (debt > 0) {
                const dup = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
                  SELECT COUNT(*)::int AS n FROM payables
                  WHERE supplier_id = ${supplierId}::uuid AND notes ILIKE 'Importado%' AND original_amount = ${debt}`);
                if ((dup[0]?.n ?? 0) === 0) {
                  await tx.$executeRaw(Prisma.sql`
                    INSERT INTO payables (supplier_id, supplier_name, reference, original_amount, paid_amount, status, notes)
                    VALUES (${supplierId}::uuid, ${name}, 'SALDO INICIAL', ${debt}, 0, 'OPEN', ${sourceLabel})`);
                }
              }
            } catch (e) {
              bSkipped++;
              const msg = firstErrorLine(e);
              if (bErrors.length < 15) bErrors.push(`Linha ${i + 2} (${name}): ${msg.slice(0, 90)}`);
              this.logger.warn(`Migração de fornecedores falhou na linha ${i + 2}: ${msg}`);
            }
          }
        });
        created += bCreated; updated += bUpdated; skipped += bSkipped;
        for (const e of bErrors) if (errors.length < 15) errors.push(e);
      } catch (e) {
        skipped += end - start;
        const msg = firstErrorLine(e);
        if (errors.length < 15) errors.push(`Linhas ${start + 2}–${end + 1}: lote falhou (${msg.slice(0, 90)})`);
        this.logger.warn(`Migração de fornecedores: lote ${start + 2}–${end + 1} falhou por inteiro: ${msg}`);
      }
    }

    await this.audit.record(schema, {
      actorId: actor.id, actorName: actor.name, action: 'MIGRATION_IMPORT',
      entity: 'suppliers', details: { fileName, created, updated, skipped },
    });
    return { kind: 'suppliers', created, updated, skipped, errors };
  }

  // ── STOCK por ficheiro: Referência; Quantidade; Loja; Operação ──────────
  // Operação: Entrada (soma), Saída (subtrai) ou Acerto (fica com a quantidade
  // indicada). Sem operação = Entrada. Loja vazia = loja principal. Nunca apaga.
  private static stockOp(v: unknown): 'IN' | 'OUT' | 'SET' {
    const t = String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (/^(s|saida|out|sai|-)/.test(t)) return 'OUT';
    if (/^(a|acerto|ajuste|set|inventario|contagem|=)/.test(t)) return 'SET';
    return 'IN';
  }

  private async previewStock(schema: string, headers: string[], rows: Record<string, unknown>[]): Promise<MigrationPreview> {
    const { mapping, unmapped } = mapHeaders<StockField>(headers, STOCK_ALIASES);
    if (!mapping.ref || !mapping.qty) throw new BadRequestException(`O ficheiro precisa das colunas Referência e Quantidade. Colunas do ficheiro: ${headers.join(', ')}`);
    const { products, stores } = await this.prisma.runInTenant(schema, async (tx) => ({
      products: await tx.$queryRaw<{ code: string; barcode: string | null }[]>(Prisma.sql`SELECT code, barcode FROM products WHERE is_active = TRUE`),
      stores: await tx.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT name FROM stores WHERE is_active = TRUE`),
    }));
    const refs = new Set<string>();
    for (const p of products) { refs.add(p.code.trim().toLowerCase()); if (p.barcode) refs.add(p.barcode.trim().toLowerCase()); }
    const storeNames = new Set(stores.map((x) => x.name.trim().toLowerCase()));
    let toUpdate = 0, toSkip = 0;
    const sample: PreviewRow[] = [];
    const skippedSamples: { row: number; reason: string }[] = [];
    rows.forEach((r, i) => {
      const ref = String(r[mapping.ref!] ?? '').trim();
      const qty = parseFlexibleNumber(r[mapping.qty!]);
      const store = mapping.store ? String(r[mapping.store] ?? '').trim() : '';
      let reason = '';
      if (!ref) reason = 'sem referência';
      else if (!refs.has(ref.toLowerCase())) reason = `referência ${ref} não existe`;
      else if (!Number.isFinite(qty) || qty < 0) reason = 'quantidade inválida';
      else if (store && !storeNames.has(store.toLowerCase())) reason = `loja «${store}» não existe`;
      if (reason) { toSkip++; if (skippedSamples.length < 10) skippedSamples.push({ row: i + 2, reason }); return; }
      toUpdate++;
      if (sample.length < SAMPLE_SIZE) {
        const op = MigrationService.stockOp(mapping.op ? r[mapping.op] : '');
        sample.push({ action: 'UPDATE', data: { referência: ref, quantidade: qty, loja: store || 'principal', operação: op === 'IN' ? 'Entrada' : op === 'OUT' ? 'Saída' : 'Acerto' } });
      }
    });
    return { kind: 'stock', detectedColumns: mapping as Record<string, string>, unmappedColumns: unmapped, totalRows: rows.length, toCreate: 0, toUpdate, toSkip, sample, skippedSamples, headers };
  }

  private async applyStock(
    schema: string, headers: string[], rows: Record<string, unknown>[], actor: Actor, fileName?: string, onProgress?: OnProgress,
  ): Promise<MigrationApplyResult> {
    const { mapping } = mapHeaders<StockField>(headers, STOCK_ALIASES);
    if (!mapping.ref || !mapping.qty) throw new BadRequestException('O ficheiro precisa das colunas Referência e Quantidade.');
    let updated = 0, skipped = 0;
    const errors: string[] = [];
    const reference = `Importação de stock (${fileName || 'ficheiro'})`;
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      const end = Math.min(start + BATCH_SIZE, rows.length);
      onProgress?.(start, rows.length);
      let bUpdated = 0, bSkipped = 0;
      const bErrors: string[] = [];
      try {
        await this.prisma.runInTenant(schema, async (tx) => {
          const defStore = await StockService.resolveDefaultWarehouse(tx);
          const actorId = (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM users WHERE id = ${actor.id ?? null}::uuid`))[0]?.id ?? null;
          for (let i = start; i < end; i++) {
            const r = rows[i];
            const ref = String(r[mapping.ref!] ?? '').trim();
            try {
              const qty = parseFlexibleNumber(r[mapping.qty!]);
              if (!ref || !Number.isFinite(qty) || qty < 0) { bSkipped++; continue; }
              const p = (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
                SELECT id FROM products WHERE is_active = TRUE AND (lower(code) = ${ref.toLowerCase()} OR lower(barcode) = ${ref.toLowerCase()}) LIMIT 1`))[0];
              if (!p) { bSkipped++; if (bErrors.length < 15) bErrors.push(`Linha ${i + 2}: referência ${ref} não existe`); continue; }
              const storeName = mapping.store ? String(r[mapping.store] ?? '').trim() : '';
              const st = storeName
                ? (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM stores WHERE is_active = TRUE AND lower(trim(name)) = ${storeName.toLowerCase()} LIMIT 1`))[0]?.id
                : defStore;
              if (!st) { bSkipped++; if (bErrors.length < 15) bErrors.push(`Linha ${i + 2}: loja «${storeName}» não existe`); continue; }
              const op = MigrationService.stockOp(mapping.op ? r[mapping.op] : '');
              let delta = qty;
              if (op === 'OUT') delta = -qty;
              if (op === 'SET') {
                const cur = (await tx.$queryRaw<{ q: string }[]>(Prisma.sql`SELECT COALESCE((SELECT quantity FROM stock_items WHERE product_id = ${p.id}::uuid AND warehouse_id = ${st}::uuid), 0) AS q`))[0];
                delta = qty - Number(cur?.q ?? 0);
                if (delta === 0) { bUpdated++; continue; }
              }
              await StockService.applyMovement(tx, {
                productId: p.id, warehouseId: st, type: op === 'SET' ? 'ADJUST' : op === 'OUT' ? 'OUT' : 'IN',
                quantity: delta, reference, createdBy: actorId, allowNegative: op !== 'OUT',
              });
              bUpdated++;
            } catch (e) {
              bSkipped++;
              const msg = firstErrorLine(e);
              if (bErrors.length < 15) bErrors.push(`Linha ${i + 2} (${ref}): ${msg.slice(0, 90)}`);
            }
          }
        });
        updated += bUpdated; skipped += bSkipped;
        for (const e of bErrors) if (errors.length < 15) errors.push(e);
      } catch (e) {
        skipped += end - start;
        const msg = firstErrorLine(e);
        if (errors.length < 15) errors.push(`Linhas ${start + 2}–${end + 1}: lote falhou (${msg.slice(0, 90)})`);
      }
    }
    await this.audit.record(schema, {
      actorId: actor.id, actorName: actor.name, action: 'MIGRATION_IMPORT',
      entity: 'stock', details: { fileName, updated, skipped },
    });
    return { kind: 'stock', created: 0, updated, skipped, errors };
  }
}
