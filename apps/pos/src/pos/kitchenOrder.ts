/** Pedido da cozinha ou conta de mesa que a venda atual paga. Vai com a venda: o servidor fecha os dois juntos. */
export interface RecalledOrder { id: string; label: string }

/**
 * Passa um pedido para linhas de venda. O mesmo prato lançado duas vezes é UMA linha (a venda identifica as linhas pelo produto) e as
 * quantidades com decimais (1,5 kg) mantêm-se. `missing`: artigos que já não estão no catálogo; a conta não pode sair sem eles.
 */
export function linesFromOrder<P extends { code: string }>(
  items: { productCode: string; description?: string; quantity: string | number }[], products: P[],
): { lines: { product: P; quantity: number }[]; missing: string[] } {
  const byCode = new Map<string, { product: P; quantity: number }>(); const missing: string[] = [];
  for (const it of items) {
    const q = Math.round((Number(it.quantity) || 0) * 1000) / 1000; if (!(q > 0)) continue;
    const have = byCode.get(it.productCode);
    if (have) { have.quantity = Math.round((have.quantity + q) * 1000) / 1000; continue; }
    const product = products.find((p) => p.code === it.productCode);
    if (product) byCode.set(it.productCode, { product, quantity: q }); else missing.push(it.description || it.productCode);
  }
  return { lines: [...byCode.values()], missing };
}

export function parseRecalled(raw: string | null): RecalledOrder | null {
  try { const v = JSON.parse(raw ?? 'null') as RecalledOrder | null; return v && typeof v.id === 'string' ? { id: v.id, label: String(v.label ?? '') } : null; } catch { return null; }
}
