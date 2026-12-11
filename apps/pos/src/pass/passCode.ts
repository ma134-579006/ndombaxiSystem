/**
 * O pass tem dois formatos do MESMO código:
 *   • QR code → `LPS` + 17 caracteres (base 32);
 *   • código de barras → `77` + 26 algarismos (Code 128 C: barras mais largas, lê-se
 *     melhor num cartão pequeno com qualquer leitor USB).
 * `passFromScan` aceita qualquer um dos dois e devolve sempre o formato `LPS…`.
 */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function passBarcodeValue(code: string): string {
  let n = 0n;
  for (const ch of code.slice(3)) n = n * 32n + BigInt(ALPHA.indexOf(ch));
  return `77${n.toString().padStart(26, '0')}`;
}

export function passFromScan(raw: string): string | null {
  const v = String(raw ?? '').toUpperCase().replace(/\s/g, '');
  const a = v.match(/LPS[A-Z0-9]{17}/);
  if (a) return a[0];
  const d = v.match(/77(\d{26})/);
  if (!d) return null;
  let n = BigInt(d[1]);
  if (n >= 32n ** 17n) return null;
  let out = '';
  for (let i = 0; i < 17; i++) { out = ALPHA[Number(n % 32n)] + out; n /= 32n; }
  return `LPS${out}`;
}
