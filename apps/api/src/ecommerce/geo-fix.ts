/**
 * Decide se uma nova posição do cliente substitui a guardada.
 * - Mais precisa ou igual → substitui sempre.
 * - Pior, mas a guardada já é antiga (o cliente pode ter-se deslocado) → substitui se for razoável.
 * - Muito imprecisa (> 2 km, típica de antenas/IP) → só se não houver nada melhor há 10 min.
 */
export function keepNewFix(newAcc: number | undefined | null, oldAcc: number | null, oldAt: Date | null, now = Date.now()): boolean {
  // Sem precisão indicada (clientes antigos): conta como uma leitura razoável, não como antena.
  const n = Number.isFinite(newAcc as number) ? (newAcc as number) : 150;
  if (oldAcc == null || !oldAt) return true;
  if (n <= oldAcc) return true;
  const age = now - oldAt.getTime();
  if (n > 2000) return age > 10 * 60_000;
  if (age > 2 * 60_000) return n <= Math.max(150, oldAcc * 4);
  return age > 10 * 60_000;
}
