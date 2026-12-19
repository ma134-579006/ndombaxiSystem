/**
 * Decide se uma nova posição do cliente substitui a guardada.
 * - Mais precisa ou igual → substitui sempre.
 * - Pior, mas a guardada já é antiga (o cliente pode ter-se deslocado) → substitui se for razoável.
 * - Muito imprecisa (> 2 km, típica de antenas/IP) → só se não houver nada melhor há 10 min.
 * - Deslocação real: uma leitura boa (≤ 150 m) longe do ponto guardado — mais longe do que as
 *   duas margens de erro somadas — substitui logo (o cliente está a andar).
 */
export type GeoPoint = { lat: number; lng: number };

/** Distância em metros entre dois pontos (haversine). */
export function metersBetween(a: GeoPoint, b: GeoPoint): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat); const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Precisão gravada para um ponto confirmado no mapa (fixada no servidor, não vem do cliente). */
export const MANUAL_ACCURACY = 15;
/**
 * Até onde o cliente pode levar o ponto no mapa a partir da última posição medida: 3 km ou 3× a
 * margem de erro dessa medição, com teto de 5 km.
 */
export const MANUAL_MAX_JUMP = 5000;
export function manualJumpLimit(oldAcc: number | null): number {
  return Math.min(MANUAL_MAX_JUMP, Math.max(3000, 3 * (oldAcc ?? 0)));
}

export function keepNewFix(
  newAcc: number | undefined | null, oldAcc: number | null, oldAt: Date | null, now = Date.now(),
  newPos?: GeoPoint | null, oldPos?: GeoPoint | null,
  newSource?: string | null, oldSource?: string | null,
): boolean {
  // Sem precisão indicada (clientes antigos): conta como uma leitura razoável, não como antena.
  const n = Number.isFinite(newAcc as number) ? (newAcc as number) : 150;
  // O cliente confirmou o ponto no mapa: é a melhor informação que há — substitui, desde que não
  // salte para longe da última posição medida (rota pública: não se aceita um ponto qualquer).
  if (newSource === 'MANUAL') {
    // Sem posição medida de referência não há como verificar: não entra como ponto confirmado.
    if (!newPos || !oldPos) return false;
    return metersBetween(newPos, oldPos) <= manualJumpLimit(oldAcc);
  }
  // Ponto confirmado pelo cliente: só um GPS bom (≤ 30 m) ou uma deslocação real com uma leitura
  // boa (≤ 50 m, mais longe do que ela + 30 m) o substituem — nunca uma posição de Wi-Fi/antenas.
  if (oldSource === 'MANUAL') {
    if (n <= 30) return true;
    return n <= 50 && !!newPos && !!oldPos && metersBetween(newPos, oldPos) > n + 30;
  }
  if (oldAcc == null || !oldAt) return true;
  if (n <= oldAcc) return true;
  if (n <= 150 && newPos && oldPos && metersBetween(newPos, oldPos) > n + oldAcc) return true;
  const age = now - oldAt.getTime();
  if (n > 2000) return age > 10 * 60_000;
  if (age > 2 * 60_000) return n <= Math.max(150, oldAcc * 4);
  return age > 10 * 60_000;
}
