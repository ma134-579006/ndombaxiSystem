/**
 * PASS: a mesma imagem que a câmara daria em más condições (longe, desfocada, torta, tremida, com
 * reflexo, com pouca luz…) e o que os leitores USB/Bluetooth escrevem (sem Enter, com prefixo,
 * noutro idioma de teclado, muito devagar). Aqui prova-se que se lê, e que nada é lido onde não há pass.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code128Modules } from '../../pass/code128';
import { passBarcodeValue, passFromScan } from '../../pass/passCode';
import { readBars, type Luma } from '../../pass/readBars';
import { loadQr, readWhole } from '../../pass/readPass';
import { createWedge } from '../../pass/wedge';

const CODE = 'LPSK7RM2QXWZ4HNPB9TC';
const DIGITS = passBarcodeValue(CODE);
interface Sym { w: number; h: number; dark(x: number, y: number): boolean }
interface Shot { px?: number; rot?: number; blur?: number; noise?: number; lo?: number; hi?: number; shade?: number; glare?: number; invert?: boolean; motion?: number; dx?: number; dy?: number; w?: number; h?: number }

let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return (s - 3) * 1.41; };

/** Fotografa um símbolo: `px` pontos por módulo, rotação em graus, desfoque, ruído, luz. */
function shoot(sym: Sym, o: Shot = {}): Luma {
  const { px = 4, rot = 0, blur = 0, noise = 4, lo = 40, hi = 215, shade = 0, glare = 0, invert = false, motion = 0, dx = 0, dy = 0, w = 960, h = 540 } = o;
  const c = Math.cos((rot * Math.PI) / 180), s = Math.sin((rot * Math.PI) / 180), cx = w / 2 + dx, cy = h / 2 + dy;
  const reach = Math.hypot(sym.w, sym.h) * px * 0.5 + 4;
  let a = new Float32Array(w * h).fill(0.6);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (Math.abs(x - cx) > reach || Math.abs(y - cy) > reach) continue;
    let v = 0;
    for (let i = 0; i < 9; i++) {
      const X = x + ((i % 3) + 0.5) / 3 - cx, Y = y + (Math.floor(i / 3) + 0.5) / 3 - cy;
      const u = Math.floor((X * c + Y * s) / px + sym.w / 2), q = Math.floor((-X * s + Y * c) / px + sym.h / 2);
      v += u >= 0 && q >= 0 && u < sym.w && q < sym.h ? (sym.dark(u, q) ? 0 : 1) : 0.8;
    }
    a[y * w + x] = v / 9;
  }
  const conv = (k: number[], ix: number, iy: number) => {
    const out = new Float32Array(w * h), r = (k.length - 1) / 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += a[Math.min(h - 1, Math.max(0, y + i * iy)) * w + Math.min(w - 1, Math.max(0, x + i * ix))] * k[i + r];
      out[y * w + x] = v;
    }
    a = out;
  };
  if (blur) {
    const r = Math.ceil(blur * 2.5), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * blur * blur))), t = k.reduce((x, y) => x + y, 0);
    conv(k.map((v) => v / t), 1, 0); conv(k.map((v) => v / t), 0, 1);
  }
  if (motion) conv(Array(motion).fill(1 / motion), 1, 0);
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let g = lo + (hi - lo) * (invert ? 1 - a[y * w + x] : a[y * w + x]);
    g *= 1 - shade * (x / w);
    if (glare) g += glare * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * (sym.w * px * 0.22) ** 2));
    data[y * w + x] = g + gauss() * noise;
  }
  return { data, w, h };
}
const bars = (digits = DIGITS): Sym => { const m = code128Modules(digits); return { w: m.length, h: 28, dark: (x) => m[x] }; };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QR = require('qrcode') as { create(t: string, o: object): { modules: { size: number; get(y: number, x: number): number } } };
const qr = (text = CODE): Sym => { const m = QR.create(text, { errorCorrectionLevel: 'M' }).modules, n = m.size + 4; return { w: n, h: n, dark: (x, y) => x > 1 && y > 1 && x < n - 2 && y < n - 2 && !!m.get(y - 2, x - 2) }; };

const BARS: Record<string, Shot> = {
  'direito': { px: 4 }, 'pequeno (2 pontos por barra)': { px: 2, blur: 0.5 }, 'muito pequeno (1,5 pontos)': { px: 1.5, blur: 0.45 },
  'desfocado': { px: 4, blur: 2 }, 'muito desfocado': { px: 4, blur: 2.6 }, 'torto 12°': { px: 3, rot: 12, blur: 0.6 }, 'torto 25°': { px: 3, rot: 25, blur: 0.6 },
  'deitado': { px: 2.4, rot: 90, blur: 0.6 }, 'ao contrário': { px: 3, rot: 180 }, 'pouco contraste': { px: 3, lo: 120, hi: 165, noise: 5 }, 'metade à sombra': { px: 4, shade: 0.8 },
  'com ruído': { px: 3.5, noise: 25 }, 'quase às escuras': { px: 3, lo: 8, hi: 38, noise: 5 }, 'cores invertidas': { px: 4, invert: true }, 'tremido': { px: 4, motion: 5 }, 'com reflexo': { px: 4, glare: 90 }, 'fora do meio': { px: 2.5, dx: 90, dy: -110 },
};
test('código de barras do pass: lê-se em más condições', () => {
  const failed: string[] = [];
  for (const [name, o] of Object.entries(BARS)) {
    seed = 7;
    if (readBars(shoot(bars(), o), [0, 90, 12, -12, 25, -25]) !== DIGITS) failed.push(name);
  }
  assert.deepEqual(failed, []);
});

const QRS: Record<string, Shot> = {
  'direito': { px: 5 }, 'longe': { px: 2, blur: 0.5 }, 'desfocado': { px: 5, blur: 2.1 }, 'torto 30°': { px: 4, rot: 30, blur: 0.7 }, 'pouco contraste': { px: 4, lo: 120, hi: 165, noise: 4 },
  'metade à sombra': { px: 5, shade: 0.8, blur: 0.8 }, 'com reflexo': { px: 6, glare: 100, blur: 0.8 }, 'cores invertidas': { px: 5, invert: true }, 'tremido': { px: 6, motion: 5 }, 'com ruído': { px: 4, noise: 22 }, 'quase às escuras': { px: 4, lo: 8, hi: 42, noise: 4 }, 'fora do meio': { px: 4, dy: -100 },
};
test('QR code do pass: lê-se em más condições', async () => {
  const decode = await loadQr(), failed: string[] = [];
  for (const [name, o] of Object.entries(QRS)) { seed = 7; if (readWhole(shoot(qr(), o), decode, 20_000) !== CODE) failed.push(name); }
  assert.deepEqual(failed, []);
});

test('não inventa: sem pass na imagem, não há leitura', async () => {
  const decode = await loadQr();
  const text: Sym = { w: 300, h: 40, dark: (x, y) => ((x * 7919 + y * 104729) % 13) < 5 };
  for (const [name, s, o] of [['ruído', text, { px: 2 }], ['código de outro artigo', bars('7612345678901234567890123455'.replace(/^77/, '76')), { px: 3 }], ['outro QR', qr('https://lpsvendas.com.de/loja'), { px: 4 }], ['parede', { w: 1, h: 1, dark: () => false }, { noise: 20 }]] as [string, Sym, Shot][]) {
    assert.equal(readWhole(shoot(s, { w: 640, h: 360, ...o }), decode, 9000), null, name);
  }
});

test('o que os leitores escrevem: prefixos, espaços e minúsculas', () => {
  for (const raw of [DIGITS, `]C1${DIGITS}`, `*${DIGITS}*`, ` ${DIGITS.slice(0, 14)} ${DIGITS.slice(14)}\r\n`, `0${DIGITS}`, CODE, CODE.toLowerCase(), CODE.replace(/(.{5})/g, '$1 '), `]Q1${CODE}`]) assert.equal(passFromScan(raw), CODE, raw);
  for (const raw of ['', '6971021480024', '7'.repeat(12), 'LPSVENDAS', 'LPSK7RM2QXWZ4HNPB9T', '77' + '9'.repeat(26)]) assert.equal(passFromScan(raw), null, raw);
});

const stroke = (key: string, code: string) => ({ key, code });
const us = (ch: string) => stroke(ch, /\d/.test(ch) ? `Digit${ch}` : `Key${ch}`);
function type(strokes: { key: string; code: string }[], gap: number) { const w = createWedge(); let at = 1000, out: string | null = null; for (const s of strokes) { at += gap; out = w.push({ ...s, at }) ?? out; } return out; }
test('leitor USB e Bluetooth: rápido, devagar, noutro idioma e com o teclado numérico', () => {
  assert.equal(type([...DIGITS].map(us), 3), CODE, 'rápido');
  assert.equal(type([...DIGITS].map(us), 400), CODE, 'muito devagar');
  assert.equal(type([...CODE].map((c) => stroke(c.toLowerCase(), us(c).code)), 10), CODE, 'Caps Lock trocado');
  const fr = 'à&é"\'(-è_ç';
  assert.equal(type([...DIGITS].map((c) => stroke(fr[Number(c)], `Digit${c}`)), 5), CODE, 'teclado francês');
  assert.equal(type([...DIGITS].map((c) => stroke(c, `Numpad${c}`)), 5), CODE, 'teclado numérico');
  assert.equal(type([...'operador@loja.ao', ...DIGITS].map((c) => stroke(c, /\d/.test(c) ? `Digit${c}` : '')), 5), CODE, 'a seguir a texto escrito');
  assert.equal(type([...'482915'].map(us), 120), null, 'um PIN não é um pass');
  assert.equal(type([...'6971021480024'].map(us), 3), null, 'um produto não é um pass');
});
