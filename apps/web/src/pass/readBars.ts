import { CODE128_WIDTHS } from './code128';

/**
 * LEITOR DO CÓDIGO DE BARRAS DO PASS, feito à medida dele. O código tem sempre a mesma forma
 * (Code 128 C: início, 14 pares de algarismos a começar por 77, controlo e fim = 189 módulos),
 * por isso, em vez de medir barra a barra, compara-se cada símbolo inteiro com os 103 possíveis.
 * Assim lê-se com barras de 1 a 2 pontos, desfocado, com pouco contraste, com sombra ou torto,
 * onde um leitor genérico desiste. O algarismo de controlo confirma sempre a leitura.
 */
export interface Luma { data: Uint8Array | Uint8ClampedArray; w: number; h: number }

const SYMBOLS = 17;                    // início C + 14 pares + controlo + fim (este com 13 módulos)
const MODULES = 16 * 11 + 13;
const START_C = 105, STOP = 106, SUB = 4; // amostras por módulo
const BLURS = [0.35, 0.75, 1.1];       // desfoque, em módulos

/** Cada símbolo como a câmara o vê (com desfoque), de média 0 e norma 1. */
let models: Float32Array[][] | null = null;
function getModels(): Float32Array[][] {
  if (models) return models;
  models = BLURS.map((blur) => CODE128_WIDTHS.map((w) => {
    const mods: number[] = [];
    for (let i = 0; i < w.length; i++) for (let k = 0; k < Number(w[i]); k++) mods.push(i % 2 ? 1 : 0);
    // Antes de um símbolo há sempre espaço claro e a seguir uma barra escura (exceto no fim).
    const at = (m: number) => (m < 0 ? 1 : m >= mods.length ? (mods.length > 11 ? 1 : 0) : mods[m]);
    const n = mods.length * SUB, out = new Float32Array(n), r = Math.ceil(blur * 2.5 * SUB);
    for (let i = 0; i < n; i++) {
      let a = 0, t = 0;
      for (let d = -r; d <= r; d++) { const g = Math.exp(-(d * d) / (2 * (blur * SUB) ** 2)); a += g * at(Math.floor((i + d + 0.5) / SUB)); t += g; }
      out[i] = a / t;
    }
    return norm(out);
  }));
  return models;
}

function norm(v: Float32Array): Float32Array {
  let m = 0; for (let i = 0; i < v.length; i++) m += v[i]; m /= v.length;
  let e = 0; for (let i = 0; i < v.length; i++) { v[i] -= m; e += v[i] * v[i]; }
  e = Math.sqrt(e) || 1; for (let i = 0; i < v.length; i++) v[i] /= e;
  return v;
}

/** Amostra `n` pontos da linha entre as posições a e b (interpolados). */
function sample(line: Float32Array, a: number, b: number, n: number): Float32Array {
  const out = new Float32Array(n), step = (b - a) / n;
  for (let i = 0; i < n; i++) {
    const x = Math.max(0, Math.min(line.length - 1.001, a + (i + 0.5) * step - 0.5)), k = Math.floor(x), f = x - k;
    out[i] = line[k] * (1 - f) + line[k + 1] * f;
  }
  return out;
}
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** Zonas da linha com muitas mudanças claro/escuro seguidas: onde pode estar o código. */
function busyZones(line: Float32Array, level: number): [number, number][] {
  const n = line.length, g = new Float32Array(n);
  let max = 0;
  for (let i = 1; i < n - 1; i++) { g[i] = Math.abs(line[i + 1] - line[i - 1]); if (g[i] > max) max = g[i]; }
  if (max < 5) return [];
  const sorted = Float32Array.from(g).sort(), noise = sorted[n >> 2] * 2.5;
  const cut = Math.max(max * level, noise, 3);
  const zones: [number, number][] = [];
  const gap = Math.max(10, n * 0.022);
  let a = -1, last = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && g[i] >= cut) { if (a < 0) a = i; last = i; }
    else if (a >= 0 && (i === n || i - last > gap)) { if (last - a >= MODULES * 1.1) zones.push([a, last + 1]); a = -1; }
  }
  return zones;
}

/** Lê uma linha de luminância; devolve os 28 algarismos ou null. */
export function readLine(line: Float32Array): { digits: string; score: number } | null {
  // Primeiro as mudanças todas; se o ruído da imagem escura as alargar, só as fortes.
  const zones = [...busyZones(line, 0.16), ...busyZones(line, 0.32)];
  for (const [za, zb] of zones) {
    for (const rev of [false, true]) {
      const len = zb - za;
      const seg = rev ? Float32Array.from(line).reverse() : line;
      const a0 = rev ? line.length - zb : za, b0 = a0 + len;
      const r = readZone(seg, a0, b0);
      if (r) return r;
    }
  }
  return null;
}

function readZone(line: Float32Array, a0: number, b0: number): { digits: string; score: number } | null {
  const all = getModels(), mod = (b0 - a0) / MODULES;
  let best: { a: number; b: number; m: number; s: number } | null = null;
  // Extremos exatos: o início (C), o primeiro par (77) e o fim são conhecidos.
  for (let m = 0; m < all.length; m++) {
    const M = all[m];
    for (let da = -2; da <= 2; da += 0.5) for (let db = -2; db <= 2; db += 0.5) {
      const a = a0 + da * mod, b = b0 + db * mod, u = (b - a) / MODULES;
      const s1 = dot(norm(sample(line, a, a + 11 * u, 11 * SUB)), M[START_C]);
      if (s1 < 0.6) continue;
      const s2 = dot(norm(sample(line, b - 13 * u, b, 13 * SUB)), M[STOP]);
      if (s2 < 0.6) continue;
      const s = s1 + s2 + dot(norm(sample(line, a + 11 * u, a + 22 * u, 11 * SUB)), M[77]);
      if (!best || s > best.s) best = { a, b, m, s };
    }
  }
  if (!best || best.s < 2.3) return null;
  const M = all[best.m];
  let pos = best.a, u = (best.b - best.a) / MODULES;
  const codes: number[] = [];
  let sum = 0, worst = 1;
  for (let k = 0; k < SYMBOLS - 1; k++) {
    let hit = -1, hs = -1, hp = pos;
    // O cartão pode estar inclinado: cada símbolo acerta a sua posição e a seguinte parte daí.
    for (let d = -0.5; d <= 0.5; d += 0.25) {
      const v = norm(sample(line, pos + d * u, pos + (11 + d) * u, 11 * SUB));
      for (let c = k ? 0 : START_C; c <= (k ? 99 : START_C); c++) { const s = dot(v, M[c]); if (s > hs) { hs = s; hit = c; hp = pos + d * u; } }
      if (k === SYMBOLS - 2) for (let c = 100; c < 103; c++) { const s = dot(v, M[c]); if (s > hs) { hs = s; hit = c; hp = pos + d * u; } }
    }
    codes.push(hit); sum += hs; worst = Math.min(worst, hs);
    pos = pos + (hp - pos) * 0.5 + 11 * u;
    u = (best.b - pos) / (MODULES - 11 * (k + 1));
  }
  if (codes[1] !== 77 || worst < 0.45) return null;
  let check = START_C;
  for (let k = 1; k <= 14; k++) check += codes[k] * k;
  if (check % 103 !== codes[15]) return null;
  return { digits: codes.slice(1, 15).map((c) => String(c).padStart(2, '0')).join(''), score: sum / codes.length };
}

/** Linha que atravessa a imagem com o ângulo dado, já com a média das vizinhas (tira o ruído). */
function cross(img: Luma, angle: number, offset: number, thick: number): Float32Array {
  const { data, w, h } = img, c = Math.cos(angle), s = Math.sin(angle);
  const half = Math.min(Math.abs(c) > 1e-6 ? w / 2 / Math.abs(c) : Infinity, Math.abs(s) > 1e-6 ? h / 2 / Math.abs(s) : Infinity);
  const n = Math.floor(half * 2), out = new Float32Array(Math.max(0, n)), cnt = thick * 2 + 1;
  for (let i = 0; i < n; i++) {
    const t = i - half; let a = 0;
    for (let k = -thick; k <= thick; k++) {
      const o = offset + k * 1.5;
      const x = w / 2 + t * c - o * s, y = h / 2 + t * s + o * c;
      const xi = x < 0 ? 0 : x >= w - 1 ? w - 2 : x, yi = y < 0 ? 0 : y >= h - 1 ? h - 2 : y;
      const x0 = Math.floor(xi), y0 = Math.floor(yi), fx = xi - x0, fy = yi - y0, p = y0 * w + x0;
      a += (data[p] * (1 - fx) + data[p + 1] * fx) * (1 - fy) + (data[p + w] * (1 - fx) + data[p + w + 1] * fx) * fy;
    }
    out[i] = a / cnt;
  }
  return out;
}

/** Procura o código de barras do pass na imagem, nos ângulos dados (em graus). */
export function readBars(img: Luma, angles: number[], until = Infinity): string | null {
  const steps = 13;
  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    const span = Math.abs(Math.cos(rad)) * img.h + Math.abs(Math.sin(rad)) * img.w;
    for (let i = 0; i < steps; i++) {
      // Do meio para fora: é onde a pessoa aponta.
      const k = (i % 2 ? 1 : -1) * Math.ceil(i / 2);
      const line = cross(img, rad, (k / steps) * span * 0.86, 2);
      for (const l of [line, line.map((v) => 255 - v)]) {
        const r = readLine(l);
        if (r) return r.digits;
      }
      if (Date.now() > until) return null;
    }
  }
  return null;
}
