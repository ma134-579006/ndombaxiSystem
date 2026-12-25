/**
 * O pass tem dois formatos do MESMO código:
 *   • QR code → `LPS` + 17 caracteres (base 32);
 *   • código de barras → `77` + 26 algarismos (Code 128 C: barras mais largas, lê-se
 *     melhor num cartão pequeno com qualquer leitor USB).
 * `passFromScan` aceita qualquer um dos dois e devolve sempre o formato `LPS…`.
 * Sem BigInt: a mudança de base faz-se com divisões sucessivas (funciona nos
 * navegadores e telemóveis antigos que as apps suportam).
 */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Converte dígitos (mais significativo primeiro) de uma base para outra. */
function convert(digits: number[], from: number, to: number): number[] {
  let num = digits.slice();
  const out: number[] = [];
  while (num.length && !(num.length === 1 && num[0] === 0)) {
    const q: number[] = [];
    let rem = 0;
    for (const d of num) {
      const cur = rem * from + d;
      const qd = Math.floor(cur / to);
      rem = cur % to;
      if (q.length || qd) q.push(qd);
    }
    out.unshift(rem);
    num = q;
  }
  return out.length ? out : [0];
}

export function passBarcodeValue(code: string): string {
  const d = convert(code.slice(3).split('').map((c) => ALPHA.indexOf(c)), 32, 10);
  return `77${d.join('').padStart(26, '0')}`;
}

/** `77` + 26 algarismos → `LPS…` (null se o número não couber num pass). */
function fromDigits(digits: string): string | null {
  const d = convert(digits.split('').map(Number), 10, 32);
  if (d.length > 17) return null;
  while (d.length < 17) d.unshift(0);
  return `LPS${d.map((x) => ALPHA[x]).join('')}`;
}

/**
 * Aceita o que os leitores acrescentam: prefixos (]C1), espaços, hífenes, minúsculas (Caps Lock
 * trocado), asteriscos. Só devolve códigos com a forma certa.
 */
export function passFromScan(raw: string): string | null {
  const v = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const a = v.match(/LPS[A-HJ-NP-Z2-9]{17}/);
  if (a) return a[0];
  // Com algarismos a mais (prefixo do leitor), o pass é o que está no fim.
  const runs = v.match(/\d{28,}/g) ?? [];
  for (const run of runs) {
    for (let i = run.length - 28; i >= 0; i--) {
      if (!run.startsWith('77', i)) continue;
      const code = fromDigits(run.slice(i + 2, i + 28));
      if (code) return code;
    }
  }
  return null;
}
