/**
 * Rodízio da publicidade: em cada período mostra os `size` seguintes e, no fim, volta ao início.
 * Assim todos aparecem o mesmo número de vezes, sem depender da sorte.
 */
export function turn<T>(items: T[], size: number, period: number): T[] {
  const n = items.length;
  if (n <= size) return items;
  const from = (period * size) % n;
  return Array.from({ length: size }, (_, i) => items[(from + i) % n]);
}
