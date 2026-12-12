/**
 * Telemóvel angolano: 9 dígitos a começar por 9 (ex.: 923 456 789).
 * Aceita espaços, traços, «+244», «00244» ou «244» à frente. Devolve só os 9 dígitos, ou null.
 */
export function aoPhone(raw: string | null | undefined): string | null {
  let d = String(raw ?? '').replace(/\D+/g, '');
  if (d.startsWith('00244')) d = d.slice(5);
  else if (d.startsWith('244') && d.length === 12) d = d.slice(3);
  return /^9\d{8}$/.test(d) ? d : null;
}

/** «923456789» → «923 456 789» (para mostrar). */
export function formatAoPhone(p: string): string {
  return p.length === 9 ? `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}` : p;
}

/** SQL: os últimos 9 dígitos do telemóvel guardado (aceita formatos antigos com +244/espaços). */
export const PHONE9_SQL = `right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9)`;

export const PHONE_HELP = 'Indique um número de telemóvel de 9 dígitos (ex.: 923 456 789).';
