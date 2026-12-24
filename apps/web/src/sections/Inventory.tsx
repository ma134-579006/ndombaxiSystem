import { confirmDialog, toast } from '../components/feedback';
import { printReportPdf } from "../pdf/printDoc";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { DashLowStock, ExpiringBatch, ManagerProduct, StockCountDetail, StockCountRow, WarehouseRow } from '../api/types';
import { Modal } from '../components/ui';
import { StockCheckModal } from '../components/StockCheckModal';
import { ProductPicker } from '../components/ProductPicker';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { IconAudit, IconBell, IconCalendar, IconCheck, IconCube, IconPlus, IconReceipt, IconTrash, IconTruck } from '../components/Icons';
import { formatKz, formatDate, localIso } from '../format';

/** Inventário profissional: entrada de stock (custo/lucro), contagens e baixas. */
export function Inventory() {
  const [counts, setCounts] = useState<StockCountRow[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [products, setProducts] = useState<ManagerProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openCount, setOpenCount] = useState<StockCountDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [entering, setEntering] = useState(false);
  const [writingOff, setWritingOff] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [checkingStock, setCheckingStock] = useState(false);
  const [batches, setBatches] = useState<ExpiringBatch[]>([]);
  const [lowStock, setLowStock] = useState<DashLowStock[]>([]);
  const [woInit, setWoInit] = useState<{ productId: string; quantity?: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, w, p, b, ls] = await Promise.all([
        api.inventory.listCounts(),
        api.inventory.warehouses(),
        api.products.list(),
        api.inventory.expiringBatches(60).catch(() => [] as ExpiringBatch[]),
        api.dashboard.lowStock().catch(() => [] as DashLowStock[]),
      ]);
      setCounts(c); setWarehouses(w); setProducts(p); setBatches(b); setLowStock(ls); setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Falha ao carregar.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Guarda anti-duplo-clique: evita criar 2 contagens (0001+0002) se o
  // utilizador clicar de novo enquanto a API (lenta no arranque) responde.
  const creatingRef = useRef(false);
  const create = async (warehouseId: string) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(false); // fecha o modal já, para o botão não ser clicável outra vez
    try {
      const r = await api.inventory.createCount(warehouseId);
      const detail = await api.inventory.getCount(r.id);
      setOpenCount(detail);
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Falha ao criar contagem.');
    } finally {
      creatingRef.current = false;
    }
  };

  const expiring = batches.filter((b) => b.days_left <= 60);
  const openCounts = counts.filter((c) => c.status !== 'CLOSED').length;

  return (
    <div className="fx-wide">
      <div className="content-head">
        <h2>Inventário</h2>
        <span className="spacer" />
        <button className="btn ghost" onClick={() => setCheckingStock(true)}>
          <IconCheck size={16} /> Verificar stock
        </button>
        <button className="btn ghost" onClick={() => setWritingOff(true)} disabled={warehouses.length === 0 || products.length === 0}>
          <IconTrash size={16} /> Baixa de stock
        </button>
        {warehouses.length > 1 ? (
          <button className="btn ghost" onClick={() => setTransferring(true)} disabled={products.length === 0}>
            <IconTruck size={16} /> Transferir entre lojas
          </button>
        ) : null}
        <button className="btn" onClick={() => setCreating(true)} disabled={warehouses.length === 0}>
          <IconPlus size={16} /> Nova contagem
        </button>
      </div>

      <div className="fx-stats">
        <div className="fx-stat"><span className="ic"><IconAudit size={20} /></span><div><div className="lb">Contagens em curso</div><div className="vl">{openCounts}</div><div className="sb">{counts.length} no total</div></div></div>
        <div className="fx-stat"><span className="ic"><IconBell size={20} /></span><div><div className="lb">Abaixo do mínimo</div><div className="vl"><span className={`fx-dot${lowStock.length ? ' bad' : ' ok'}`} />{lowStock.length}</div><div className="sb">produtos a repor</div></div></div>
        <div className="fx-stat"><span className="ic"><IconCalendar size={20} /></span><div><div className="lb">Lotes a expirar</div><div className="vl"><span className={`fx-dot${expiring.length ? ' bad' : ' ok'}`} />{expiring.length}</div><div className="sb">nos próximos 60 dias</div></div></div>
        <div className="fx-stat"><span className="ic"><IconCube size={20} /></span><div><div className="lb">Produtos</div><div className="vl">{products.length}</div><div className="sb">{warehouses.length} loja(s)</div></div></div>
      </div>

      {error ? <div className="banner danger">{error}</div> : null}
      <div className="fx-note" style={{ marginBottom: 16 }}>
        <span>Para repor mercadoria, usa <strong>Adicionar stock</strong> em <strong>Produtos</strong>. Aqui fazes contagens, baixas e transferências.</span>
      </div>
      {(warehouses.length === 0 || products.length === 0) && !loading ? (
        <div className="fx-note bad" style={{ marginBottom: 16 }}>
          <span>Para dar entrada de stock precisa de uma <strong>loja</strong> e pelo menos um <strong>produto</strong>.</span>
        </div>
      ) : null}
      {lowStock.length > 0 ? (
        <div className="fx-note bad" style={{ marginBottom: 16, flexDirection: 'column' }}>
          <strong>{lowStock.length} produto(s) abaixo do stock mínimo</strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {lowStock.slice(0, 10).map((l, i) => (
              <span key={`${l.productCode}-${i}`} className="alert-chip" title={`${l.productName} — ${l.quantity}/${l.minQty}`}>
                {l.productName} · {l.quantity}/{l.minQty}
              </span>
            ))}
            {lowStock.length > 10 ? <span className="alert-chip">+{lowStock.length - 10}</span> : null}
          </div>
        </div>
      ) : null}

      <div className="fx-card" style={{ padding: 8 }}>
        <div className="fx-card-h" style={{ padding: '12px 14px 0', marginBottom: 8 }}>
          <div><h3>Contagens de inventário</h3><p>Conferência física do stock por loja.</p></div>
        </div>
        {loading ? <div className="loading">A carregar…</div> : counts.length === 0 ? (
          <div className="empty"><IconCube size={40} /><p>Sem contagens. Crie uma para conferir o stock.</p></div>
        ) : counts.map((c) => (
          <div className="co-row" key={c.id} style={{ cursor: 'pointer' }} onClick={async () => setOpenCount(await api.inventory.getCount(c.id))}>
            <span className="co-av" aria-hidden="true"><IconCube size={18} /></span>
            <div className="co-main">
              <div className="co-name">{c.reference} <span className="co-code">{c.warehouse_name}</span></div>
              <div className="co-meta"><span>{c.items} artigos</span><span>{new Date(c.created_at).toLocaleDateString('pt-PT')}</span></div>
            </div>
            <span className={`fx-badge ${c.status === 'CLOSED' ? 'ok' : 'off'}`}>{c.status === 'CLOSED' ? 'Fechada' : 'A contar'}</span>
          </div>
        ))}
      </div>

      {/* Lotes & validade (FEFO) */}
      <div className="fx-card" style={{ padding: 8 }}>
        <div className="fx-card-h" style={{ padding: '12px 14px 0', marginBottom: 8 }}>
          <div><h3>Lotes e validade</h3><p>Lotes a expirar em 60 dias ou já expirados (FEFO: o que expira primeiro sai primeiro).</p></div>
        </div>
        {loading ? <div className="loading">A carregar…</div> : batches.length === 0 ? (
          <div className="empty"><IconReceipt size={36} /><p>Sem lotes a expirar. Indique o lote e a validade em <strong>Adicionar stock</strong> para controlar validades.</p></div>
        ) : batches.map((b) => {
          const expired = b.days_left <= 0;
          const prod = products.find((x) => x.name === b.product_name);
          return (
            <div className="co-row" key={b.id}>
              <div className="co-main">
                <div className="co-name">{b.product_name}{b.batch_code ? <span className="co-code">lote {b.batch_code}</span> : null}</div>
                <div className="co-meta"><span>{Number(b.quantity)} un.</span><span>validade {formatDate(b.expiry_date)}</span></div>
              </div>
              <span className={`fx-badge ${expired ? 'bad' : 'off'}`}>{expired ? `Expirado há ${-b.days_left}d` : `faltam ${b.days_left}d`}</span>
              {prod && expired ? (
                <button className="btn sm ghost" onClick={() => setWoInit({ productId: prod.id, quantity: Number(b.quantity) })} title="Dar baixa por caducidade (produto caducado)">
                  Baixa por caducidade
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {creating ? (
        <Modal title="Nova contagem de inventário" onClose={() => setCreating(false)}>
          <p className="muted" style={{ marginTop: 0 }}>Escolha a loja a inventariar:</p>
          {/* Num bloco: soltos, o Modal levava o último botão para o rodapé e a última loja parecia outra coisa. */}
          <div className="pick-list">
            {warehouses.map((w) => (
              <button key={w.id} type="button" onClick={() => create(w.id)}>
                {w.name}{w.is_default ? <small>Principal</small> : null}
              </button>
            ))}
          </div>
        </Modal>
      ) : null}

      {entering ? (
        <StockEntryModal
          products={products}
          warehouses={warehouses}
          onClose={() => setEntering(false)}
          onSaved={() => { setEntering(false); void load(); }}
        />
      ) : null}
      {writingOff || woInit ? (
        <WriteOffModal
          products={products}
          warehouses={warehouses}
          initial={woInit ?? undefined}
          onClose={() => { setWritingOff(false); setWoInit(null); }}
          onSaved={() => { setWritingOff(false); setWoInit(null); void load(); }}
        />
      ) : null}
      {checkingStock ? <StockCheckModal onClose={() => { setCheckingStock(false); void load(); }} /> : null}
      {transferring ? (
        <TransferModal
          products={products}
          warehouses={warehouses}
          onClose={() => setTransferring(false)}
          onSaved={() => { setTransferring(false); void load(); }}
        />
      ) : null}
      {openCount ? <CountSheet detail={openCount} products={products} onClose={() => { setOpenCount(null); void load(); }} /> : null}
    </div>
  );
}

/** Transferência de stock entre duas lojas. */
function TransferModal({
  products, warehouses, onClose, onSaved,
}: {
  products: ManagerProduct[];
  warehouses: WarehouseRow[];
  onClose(): void;
  onSaved(): void;
}) {
  const [productId, setProductId] = useState('');
  const [fromStoreId, setFromStoreId] = useState(warehouses.find((w) => w.is_default)?.id ?? warehouses[0]?.id ?? '');
  const [toStoreId, setToStoreId] = useState(warehouses.find((w) => !w.is_default)?.id ?? '');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const q = Number(qty) || 0;
  const submit = async () => {
    setErr(null); setOk(null);
    if (!productId) { setErr('Escolha o produto.'); return; }
    if (!fromStoreId || !toStoreId) { setErr('Escolha as lojas de origem e destino.'); return; }
    if (fromStoreId === toStoreId) { setErr('A origem e o destino têm de ser lojas diferentes.'); return; }
    if (!(q > 0)) { setErr('Indique a quantidade a transferir.'); return; }
    setBusy(true);
    try {
      const r = await api.inventory.transfer({ productId, fromStoreId, toStoreId, quantity: q, note: note.trim() || undefined });
      setOk(`Transferido. Saldo origem: ${r.fromBalance} · destino: ${r.toBalance}.`);
      setTimeout(onSaved, 900);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao transferir.'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="Transferir stock entre lojas" onClose={onClose}
      toolbar={<div className="field" style={{ margin: 0 }}><label>Produto (pesquise por nome ou código de barras)</label>
        <ProductPicker products={products} value={productId} onChange={setProductId} /></div>}
      footer={<>
        {err ? <div className="banner danger" style={{ margin: 0 }}>{err}</div> : null}
        {ok ? <div className="banner success" style={{ margin: 0 }}>{ok}</div> : null}
        <button className="btn lg block" onClick={submit} disabled={busy}>
          {busy ? 'A transferir…' : 'Confirmar transferência'}
        </button>
      </>}>
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        Move unidades de uma loja para outra. O total da empresa não muda — só a distribuição por loja. Fica registado na auditoria.
      </p>
      <div className="grid-2">
        <div className="field"><label>De (origem)</label>
          <select value={fromStoreId} onChange={(e) => setFromStoreId(e.target.value)}>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_default ? ' (principal)' : ''}</option>)}
          </select></div>
        <div className="field"><label>Para (destino)</label>
          <select value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
            <option value="">Escolher…</option>
            {warehouses.filter((w) => w.id !== fromStoreId).map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_default ? ' (principal)' : ''}</option>)}
          </select></div>
      </div>
      <div className="grid-2">
        <div className="field"><label>Quantidade</label>
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="ex.: 5" /></div>
        <div className="field"><label>Nota (opcional)</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex.: reposição loja talatona" /></div>
      </div>
    </Modal>
  );
}

const WRITEOFF_REASONS = ['Caducidade / validade', 'Dano / quebra', 'Roubo / perda', 'Amostra / oferta', 'Outro'];

/** Baixa de stock: retira unidades por caducidade, dano, perda, etc. (auditado). */
function WriteOffModal({
  products, warehouses, initial, onClose, onSaved,
}: {
  products: ManagerProduct[];
  warehouses: WarehouseRow[];
  initial?: { productId?: string; quantity?: number };
  onClose(): void;
  onSaved(): void;
}) {
  const [productId, setProductId] = useState(initial?.productId || '');
  const [warehouseId, setWarehouseId] = useState(warehouses.find((w) => w.is_default)?.id ?? warehouses[0]?.id ?? '');
  const [qty, setQty] = useState(initial?.quantity != null ? String(initial.quantity) : '');
  const [reason, setReason] = useState(WRITEOFF_REASONS[0]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [levels, setLevels] = useState<Array<{ product_id: string; warehouse_id: string; quantity: string }> | null>(null);
  useEffect(() => { api.inventory.stockLevels().then(setLevels).catch(() => setLevels([])); }, []);

  const product = products.find((p) => p.id === productId) || null;
  const fmt = (n: number) => new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 3 }).format(n);
  const unit = product?.unit || 'un.';
  const perWh = levels && product ? levels.filter((l) => l.product_id === product.id) : [];
  const whQty = (id: string) => Number(perWh.find((l) => l.warehouse_id === id)?.quantity ?? 0);
  const total = product ? Number(product.stock_qty) || 0 : 0;
  // Stock desta loja: o saldo exato por loja; se ainda não carregou, o total do produto.
  const here = product ? (levels ? whQty(warehouseId) : total) : 0;
  const q = Number(qty.replace(',', '.')) || 0;
  const after = here - q;
  const lossValue = product ? q * (Number(product.cost_price) || 0) : 0;

  const submit = async () => {
    setErr(null);
    if (!productId || !warehouseId) { setErr('Escolha o produto e a loja.'); return; }
    if (!(q > 0)) { setErr('Indique a quantidade a dar baixa.'); return; }
    if (levels && q > here) { setErr(`Só existem ${fmt(here)} ${unit} nesta loja — não pode dar baixa de ${fmt(q)}.`); return; }
    setBusy(true);
    try {
      await api.inventory.writeOff(productId, warehouseId, q, note.trim() ? `${reason} — ${note.trim()}` : reason);
      onSaved();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao dar baixa.'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="Baixa de stock" onClose={onClose}
      toolbar={<div className="field" style={{ margin: 0 }}><label>Produto (pesquise por nome ou código de barras)</label>
        <ProductPicker products={products} value={productId} onChange={(id) => { setProductId(id); setQty(''); }} /></div>}
      footer={<>
        {err ? <div className="banner danger" style={{ margin: 0 }}>{err}</div> : null}
        <button className="btn lg block danger" onClick={submit} disabled={busy || !product}>
          {busy ? 'A dar baixa…' : 'Confirmar baixa'}
        </button>
      </>}>
      <div className="wo">
        <p className="muted wo-intro">Retira unidades do stock por caducidade, dano, perda, etc. Fica registado na auditoria.</p>

        {product ? (
          <div className="wo-stock">
            <div className="wo-stock-main">
              <span>Stock nesta loja</span>
              <b className={here > 0 ? '' : 'zero'}>{levels || here ? fmt(here) : '…'} <small>{unit}</small></b>
            </div>
            <div className="wo-stock-side">
              <span>Total (todas as lojas)</span>
              <b>{fmt(total)} <small>{unit}</small></b>
            </div>
            {levels && warehouses.length > 1 ? (
              <div className="wo-wh">
                {warehouses.map((w) => (
                  <button key={w.id} type="button" className={w.id === warehouseId ? 'on' : ''} onClick={() => setWarehouseId(w.id)}>
                    {w.name}<i>{fmt(whQty(w.id))}</i>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : <div className="wo-hint">Escolha um produto para ver o stock existente.</div>}

        {levels && product && here < total ? (
          <div className="wo-note">
            {here <= 0
              ? `O total é ${fmt(total)} ${unit}, mas nenhuma unidade está registada nesta loja (o saldo vem de uma importação ou de outra loja). A baixa só retira do stock registado na loja — regularize primeiro com Adicionar stock ou uma Contagem.`
              : `Só ${fmt(here)} de ${fmt(total)} ${unit} estão registadas nesta loja; a baixa só pode retirar essas.`}
          </div>
        ) : null}

        {warehouses.length === 1 || !product ? (
          <div className="field" style={{ marginTop: 12 }}><label>Loja</label>
            <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_default ? ' (principal)' : ''}</option>)}
            </select></div>
        ) : null}

        <div className="wo-sec">2 · Quantidade e motivo</div>
        <div className="field"><label>Quantidade a retirar</label>
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="ex.: 3" disabled={!product} />
          {product && here > 0 ? (
            <div className="wo-quick">
              <button type="button" onClick={() => setQty('1')}>1</button>
              {here > 2 ? <button type="button" onClick={() => setQty(String(Math.floor(here / 2)))}>Metade</button> : null}
              <button type="button" onClick={() => setQty(String(here))}>Tudo ({fmt(here)})</button>
            </div>
          ) : null}
        </div>
        {product && q > 0 ? (
          <div className={`wo-after${levels && after < 0 ? ' bad' : ''}`}>
            <span>Ficará com <b>{fmt(Math.max(after, levels ? after : 0))} {unit}</b> nesta loja</span>
            {lossValue > 0 ? <span>Custo da baixa: <b>{formatKz(lossValue)}</b></span> : null}
          </div>
        ) : null}

        <div className="field"><label>Motivo</label>
          <div className="wo-reasons">
            {WRITEOFF_REASONS.map((r) => <button key={r} type="button" className={r === reason ? 'on' : ''} onClick={() => setReason(r)}>{r}</button>)}
          </div></div>
        <div className="field"><label>Nota (opcional)</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex.: lote vencido a 30/06" /></div>

      </div>
    </Modal>
  );
}

const todayISO = () => localIso();

/** Entrada de stock em lote com cálculo automático de custo unitário e lucro. */
export function StockEntryModal({
  products, warehouses, onClose, onSaved, initialProductId,
}: {
  products: ManagerProduct[];
  warehouses: WarehouseRow[];
  onClose(): void;
  onSaved(): void;
  /** Aberto a partir da linha de um produto: já vem escolhido. */
  initialProductId?: string;
}) {
  const [productId, setProductId] = useState(initialProductId ?? '');
  const [warehouseId, setWarehouseId] = useState(warehouses.find((w) => w.is_default)?.id ?? warehouses[0]?.id ?? '');
  const [qty, setQty] = useState('');
  const [totalCost, setTotalCost] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [batchCode, setBatchCode] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [minQty, setMinQty] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Não se dá entrada de stock a produtos de PRODUÇÃO (stock vem das fornadas)
  // nem a INGREDIENTES/matéria-prima (entram por Compras). Só produtos vendáveis.
  const stockables = useMemo(
    () => products.filter((p) => !p.is_production && !p.is_ingredient),
    [products],
  );
  const product = useMemo(() => stockables.find((p) => p.id === productId), [stockables, productId]);
  // Produto que só se vende em certas lojas: a entrada vai para uma delas, não para a principal.
  useEffect(() => {
    const only = (product?.store_ids ?? []).filter((id) => warehouses.some((w) => w.id === id));
    if (only.length) setWarehouseId((w) => (w === 'ALL' || only.includes(w) ? w : only[0]));
  }, [product, warehouses]);
  // Preenche o preço de venda com o atual do produto, se ainda vazio.
  useEffect(() => {
    if (product && salePrice === '') setSalePrice(product.unit_price || '');
  }, [product]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = Number(qty) || 0;
  const tc = Number(totalCost) || 0;
  const sp = Number(salePrice) || 0;
  const unitCost = q > 0 ? tc / q : 0;
  const unitProfit = sp - unitCost;
  const totalProfit = unitProfit * q;
  const margin = sp > 0 ? (unitProfit / sp) * 100 : 0;

  const submit = async () => {
    setErr(null);
    if (!productId || !warehouseId) { setErr('Escolha o produto e a loja.'); return; }
    if (!(q > 0)) { setErr('Indique a quantidade.'); return; }
    if (!(tc >= 0) || totalCost === '') { setErr('Indique o custo total.'); return; }
    setBusy(true);
    try {
      await api.inventory.stockEntry({
        productId, warehouseId, quantity: q,
        unitCost: Math.round(unitCost * 100) / 100,
        salePrice: salePrice !== '' ? sp : undefined,
        batchCode: batchCode.trim() || undefined,
        expiryDate: expiryDate || undefined,
        minQty: minQty !== '' ? Number(minQty) : undefined,
      });
      onSaved();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao dar entrada.'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="Adicionar stock" onClose={onClose}
      toolbar={<div className="field" style={{ margin: 0 }}><label>Produto (pesquise por nome ou código de barras)</label>
        <ProductPicker products={stockables} value={productId} onChange={(id) => { setProductId(id); setSalePrice(''); }} /></div>}
      footer={<>
        {err ? <div className="banner danger" style={{ margin: 0 }}>{err}</div> : null}
        <button className="btn lg block" onClick={submit} disabled={busy}>
          {busy ? 'A dar entrada…' : 'Dar entrada e atualizar preços'}
        </button>
      </>}>
      <div className="grid-2">
        <div className="field"><label>Loja</label>
          <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="ALL">Todas as lojas (stock partilhado)</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_default ? ' (principal)' : ''}</option>)}
          </select></div>
      </div>
      <div className="grid-2">
        <div className="field"><label>Quantidade que entrou</label>
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="ex.: 10" /></div>
        <div className="field"><label>Custo total pago (Kz)</label>
          <input inputMode="decimal" value={totalCost} onChange={(e) => setTotalCost(e.target.value)} placeholder="ex.: 40000" /></div>
      </div>
      <div className="field"><label>Preço de venda por unidade (Kz, sem IVA)</label>
        <input inputMode="decimal" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} placeholder="ex.: 5000" /></div>
      <div className="grid-2">
        <div className="field"><label>Código do lote (opcional)</label>
          <input value={batchCode} onChange={(e) => setBatchCode(e.target.value)} placeholder="ex.: L-2026-07" /></div>
        <div className="field"><label>Validade (opcional)</label>
          <input type="date" value={expiryDate} min={todayISO()} onChange={(e) => setExpiryDate(e.target.value)} /></div>
      </div>
      <div className="field"><label>Stock mínimo (alerta de reposição)</label>
        <input inputMode="decimal" value={minQty} onChange={(e) => setMinQty(e.target.value)} placeholder="ex.: 5 — avisa quando o stock descer a este nível" /></div>

      {/* Cálculo automático */}
      <div className="kpi-grid" style={{ margin: '6px 0 8px', gridTemplateColumns: '1fr 1fr' }}>
        <div className="kpi-card">
          <div className="kpi-label">Custo unitário</div>
          <div className="kpi-value" style={{ fontSize: 19 }}>{q > 0 ? formatKz(unitCost) : '—'}</div>
          <div className="kpi-sub">{q > 0 ? `${tc ? formatKz(tc) : '0'} ÷ ${q}` : 'custo total ÷ quantidade'}</div>
        </div>
        <div className={`kpi-card ${totalProfit < 0 ? 'danger' : 'success'}`}>
          <div className="kpi-label">Lucro por unidade</div>
          <div className="kpi-value" style={{ fontSize: 19, color: q > 0 && sp > 0 ? (unitProfit < 0 ? 'var(--danger)' : 'var(--success)') : undefined }}>
            {q > 0 && sp > 0 ? formatKz(unitProfit) : '—'}
          </div>
          <div className="kpi-sub">{q > 0 && sp > 0 ? `margem ${margin.toFixed(0)}%` : 'preço − custo unitário'}</div>
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'space-between', padding: '4px 2px 10px', fontSize: 14 }}>
        <span className="muted">Lucro total estimado ({q || 0} un.)</span>
        <strong style={{ fontSize: 17, color: totalProfit < 0 ? 'var(--danger)' : 'var(--success)' }}>
          {q > 0 && sp > 0 ? formatKz(totalProfit) : '—'}
        </strong>
      </div>

    </Modal>
  );
}

function CountSheet({ detail, products, onClose }: { detail: StockCountDetail; products: ManagerProduct[]; onClose(): void }) {
  const [items, setItems] = useState(detail.items);
  const [status, setStatus] = useState(detail.status);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [flashId, setFlashId] = useState<string | null>(null);

  // Pesquisa por nome OU código de barras (à medida que escreve).
  const norm = (s: string) => s.toLowerCase().trim();
  const filtered = q.trim()
    ? items.filter((it) => norm(it.description).includes(norm(q)) || norm(it.product_code).includes(norm(q)))
    : items;

  // Scanner pela câmara (igual ao caixa): encontra o produto e realça-o.
  const onScan = (code: string) => {
    const hit = items.find((it) => it.product_code === code)
      ?? items.find((it) => norm(it.product_code) === norm(code));
    if (hit) {
      setQ(code);
      setFlashId(hit.id);
      window.setTimeout(() => setFlashId(null), 2400);
    } else {
      setQ(code); // mostra "sem resultados" — produto não está nesta contagem
    }
  };

  const costOf = (productId: string) => Number(products.find((p) => p.id === productId)?.cost_price ?? 0);

  const printInventory = () => {
    const rows = items.map((it) => {
      const sys = Number(it.system_qty);
      const cnt = it.counted_qty != null && it.counted_qty !== '' ? Number(it.counted_qty) : null;
      const diff = cnt != null ? cnt - sys : null;
      const lossVal = diff != null && diff < 0 ? Math.abs(diff) * costOf(it.product_id) : 0;
      return { code: it.product_code, name: it.description, sys, cnt, diff, lossVal };
    });
    const totalLoss = rows.reduce((s, r) => s + r.lossVal, 0);
    const divergent = rows.filter((r) => r.diff != null && r.diff !== 0).length;
    const fmt = (n: number) => new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 2 }).format(n) + " Kz";
    void printReportPdf({
      title: `Inventário · ${detail.reference}`,
      subtitle: `Estado: ${status === "CLOSED" ? "Fechada" : "Em curso"}`,
      summary: [
        ["Itens", String(rows.length)],
        ["Divergências", String(divergent)],
        ["Perda total (a custo)", fmt(totalLoss)],
      ],
      tables: [{
        columns: ["Código", "Produto", "Sistema", "Contado", "Diferença", "Perda (Kz)"],
        rows: rows.map((r) => [
          r.code, r.name, String(r.sys),
          r.cnt != null ? String(r.cnt) : "—",
          r.diff != null ? (r.diff > 0 ? "+" : "") + r.diff : "—",
          r.lossVal > 0 ? fmt(r.lossVal) : "—",
        ]),
      }],
    });
  };

  const setCounted = async (productId: string, value: string) => {
    const counted = Number(value);
    setItems((prev) => prev.map((it) => it.product_id === productId
      ? { ...it, counted_qty: value, difference: String(counted - Number(it.system_qty)) } : it));
    if (value !== '') {
      try { await api.inventory.countItem(detail.id, productId, counted); } catch { /* best-effort */ }
    }
  };

  const close = async () => {
    if (!(await confirmDialog({ message: 'Fechar a contagem e aplicar os ajustes ao stock?' }))) return;
    setBusy(true);
    try {
      const r = await api.inventory.closeCount(detail.id);
      toast.error(`Contagem fechada. ${r.adjusted} produto(s) ajustado(s).`);
      setStatus('CLOSED');
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Falha ao fechar.');
    } finally { setBusy(false); }
  };

  const counted = items.filter((i) => i.counted_qty != null && i.counted_qty !== '').length;
  const divergent = items.filter((i) => i.difference != null && Number(i.difference) !== 0).length;

  return (
    <Modal title={`Contagem ${detail.reference}`} onClose={onClose}>
      {/* Estado + imprimir (linha 1, embrulha em ecrãs estreitos) */}
      <div className="row" style={{ gap: 12, marginBottom: 10, fontSize: 13, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="pill">{counted}/{items.length} contados</span>
        <span className={`pill ${divergent ? '' : 'on'}`} style={divergent ? { color: 'var(--warning)', borderColor: 'currentColor' } : undefined}>
          {divergent} divergências
        </span>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={printInventory}><IconReceipt size={15} /> Imprimir (perdas)</button>
      </div>

      {/* Pesquisa por nome/código + leitor pela câmara (linha 2) */}
      <div className="row" style={{ gap: 8, marginBottom: 10, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Procurar produto por nome ou código de barras…"
          style={{ flex: '1 1 200px', minWidth: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', color: 'var(--text)', fontSize: 14 }}
        />
        {q ? <button className="btn sm ghost" onClick={() => setQ('')}>Limpar</button> : null}
        <BarcodeScanner onDetected={onScan} />
      </div>

      <div style={{ maxHeight: 'calc(46vh / var(--uz, 1))', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {filtered.length === 0 ? (
          <div className="empty" style={{ padding: '22px 0' }}>
            <p className="muted" style={{ margin: 0 }}>Nenhum produto corresponde a «{q}».</p>
          </div>
        ) : filtered.map((it) => {
          const diff = it.difference != null && it.counted_qty != null && it.counted_qty !== '' ? Number(it.difference) : null;
          return (
            <div key={it.id} className="list-row" style={{
              padding: '8px 10px', flexWrap: 'wrap', borderRadius: 10,
              background: flashId === it.id ? 'var(--primary-soft)' : undefined,
              border: flashId === it.id ? '1px solid var(--primary)' : '1px solid transparent',
              transition: 'background .4s, border-color .4s',
            }}>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.description}</div>
                <div className="muted" style={{ fontSize: 12 }}>{it.product_code} · sistema {Number(it.system_qty)}</div>
              </div>
              {diff != null && diff !== 0 ? (
                <span style={{ fontSize: 12, fontWeight: 700, color: diff < 0 ? 'var(--danger)' : 'var(--warning)', flex: 'none' }}>{diff > 0 ? '+' : ''}{diff}</span>
              ) : null}
              <input
                disabled={status === 'CLOSED'}
                style={{ width: 86, flex: 'none', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 10px', color: 'var(--text)', textAlign: 'right' }}
                inputMode="decimal" placeholder="—"
                defaultValue={it.counted_qty ?? ''}
                onBlur={(e) => setCounted(it.product_id, e.target.value)}
              />
            </div>
          );
        })}
      </div>
      {status !== 'CLOSED' ? (
        <button className="btn lg block" style={{ marginTop: 14 }} onClick={close} disabled={busy}>
          <IconCheck size={18} /> {busy ? 'A fechar…' : 'Fechar contagem e ajustar stock'}
        </button>
      ) : <div className="banner success" style={{ marginTop: 14 }}>Contagem fechada.</div>}
    </Modal>
  );
}
