/** Telemóvel angolano: 9 dígitos a começar por 9 (aceita espaços e +244). Devolve os 9 dígitos ou null. */
export function aoPhone(raw: string): string | null {
  let d = raw.replace(/\D+/g, '');
  if (d.startsWith('00244')) d = d.slice(5); else if (d.startsWith('244') && d.length === 12) d = d.slice(3);
  return /^9\d{8}$/.test(d) ? d : null;
}
/** «923456789» → «923 456 789» (outros formatos ficam como estão). */
export const fmtPhone = (p: string | null | undefined): string => { const d = aoPhone(p ?? ''); return d ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : (p ?? ''); };
