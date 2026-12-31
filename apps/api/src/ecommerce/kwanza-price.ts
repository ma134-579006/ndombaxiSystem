/**
 * LPS KWANZA — UMA regra de preço para mostrar, cobrar e creditar.
 *
 *   preço ao cliente = preço da empresa + comissão do associado + margem própria do associado
 *
 * A empresa recebe o seu preço por inteiro; a comissão e a margem são do associado.
 * Ex.: 2 000 Kz com 5% → o cliente paga 2 100, a empresa fica com 2 000 e o associado com 100.
 */
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Margem própria permitida (0 quando a empresa não deixa; nunca acima do limite dela). */
export function ownMarkup(allow: boolean, markupPct: number | null, maxPct: number | null): number {
  if (!allow || markupPct == null || !(markupPct > 0)) return 0;
  return Math.min(markupPct, maxPct ?? 100);
}
/** Acréscimo total sobre o preço da empresa, em %. */
export const totalMarkup = (commissionPct: number, own: number): number => r2(Math.max(0, commissionPct) + Math.max(0, own));
/** Preço que o cliente vê e paga. */
export const salePrice = (base: number, markupPct: number): number => r2(base * (1 + markupPct / 100));

/**
 * Reparte o valor pago numa linha. `markupPct` é o acréscimo com que a linha foi cobrada;
 * sem acréscimo (compra ao preço da empresa) a comissão sai do valor da empresa.
 */
export function splitLine(gross: number, commissionPct: number, markupPct: number): { base: number; amount: number; markupAmount: number } {
  if (!(markupPct > 0)) return { base: gross, amount: r2((gross * commissionPct) / 100), markupAmount: 0 };
  const base = r2(gross / (1 + markupPct / 100));
  const amount = r2(gross - base);
  return { base, amount, markupAmount: Math.max(0, r2(amount - r2((base * commissionPct) / 100))) };
}
