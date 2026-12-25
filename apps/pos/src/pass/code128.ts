/**
 * Code 128 (conjunto B) — código de barras do PASS, lido por qualquer leitor USB
 * e pelas câmaras (BarcodeDetector / ZXing). Sem dependências.
 *
 * Devolve a sequência de módulos (true = barra) já com as zonas de silêncio.
 */
export const CODE128_WIDTHS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104;
const STOP = 106;

const START_C = 105;

/** Conjunto C (pares de algarismos — barras mais largas) quando o texto é só algarismos em número par; senão B. */
export function code128Modules(text: string, quiet = 10): boolean[] {
  const numeric = /^(\d\d)+$/.test(text);
  const codes: number[] = [numeric ? START_C : START_B];
  if (numeric) for (let i = 0; i < text.length; i += 2) codes.push(Number(text.slice(i, i + 2)));
  else for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 127) throw new Error('Code 128 B: carácter inválido');
    codes.push(c - 32);
  }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103, STOP);
  const out: boolean[] = Array(quiet).fill(false);
  for (const code of codes) {
    const w = CODE128_WIDTHS[code];
    for (let i = 0; i < w.length; i++) for (let k = 0; k < Number(w[i]); k++) out.push(i % 2 === 0);
  }
  for (let i = 0; i < quiet; i++) out.push(false);
  return out;
}

/** SVG do código de barras (escala vetorial: imprime nítido em qualquer tamanho). */
export function code128Svg(text: string, height = 60): string {
  const m = code128Modules(text);
  let rects = '';
  for (let i = 0; i < m.length;) {
    if (!m[i]) { i++; continue; }
    let j = i; while (j < m.length && m[j]) j++;
    rects += `<rect x="${i}" y="0" width="${j - i}" height="${height}"/>`;
    i = j;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.length} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
