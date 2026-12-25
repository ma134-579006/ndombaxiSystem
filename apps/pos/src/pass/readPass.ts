import { passFromScan } from './passCode';
import { readBars, type Luma } from './readBars';

/**
 * LEITURA DO PASS na câmara ou numa fotografia. Em cada imagem tenta-se uma maneira diferente
 * (perto, longe, com mais nitidez, invertida, deitada, torta), porque o que falha num cartão
 * brilhante não falha num telemóvel com o brilho no mínimo. Ordem: o leitor do próprio
 * aparelho, quando existe mesmo; o código de barras (leitor feito à medida); o QR (ZXing).
 */
interface NativeDetector { detect(src: unknown): Promise<{ rawValue: string }[]> }
interface NativeCtor { new (o?: unknown): NativeDetector; getSupportedFormats?(): Promise<string[]> }
type QrDecode = (img: Luma) => string | null;

/** Recorte quadrado do meio (`frac` do lado menor) redimensionado para `out` pontos. */
export function cropSquare(f: Luma, frac: number, out: number, dy = 0): Luma {
  const side = Math.min(f.w, f.h) * frac, k = side / out, n = Math.max(1, Math.min(3, Math.round(k)));
  const x0 = (f.w - side) / 2, y0 = Math.max(0, Math.min(f.h - side, (f.h - side) / 2 + dy * f.h));
  const data = new Uint8ClampedArray(out * out);
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    let a = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const u = Math.min(f.w - 1.01, Math.max(0, x0 + (x + (i + 0.5) / n) * k - 0.5)), v = Math.min(f.h - 1.01, Math.max(0, y0 + (y + (j + 0.5) / n) * k - 0.5));
      const xi = Math.floor(u), yi = Math.floor(v), fx = u - xi, fy = v - yi, p = yi * f.w + xi;
      a += (f.data[p] * (1 - fx) + f.data[p + 1] * fx) * (1 - fy) + (f.data[p + f.w] * (1 - fx) + f.data[p + f.w + 1] * fx) * fy;
    }
    data[y * out + x] = a / (n * n);
  }
  return { data, w: out, h: out };
}

/** Média numa caixa de raio r (rápida: não depende do raio). */
export function boxBlur({ data, w, h }: { data: ArrayLike<number>; w: number; h: number }, r: number): Float32Array {
  const t = new Float32Array(w * h), o = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0; const q = y * w;
    for (let i = -r; i <= r; i++) s += data[q + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) { t[q + x] = s / n; s += data[q + Math.min(w - 1, x + r + 1)] - data[q + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += t[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) { o[y * w + x] = s / n; s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x]; }
  }
  return o;
}

/** Realça as margens de uma imagem desfocada. */
function sharpen(f: Luma, r: number, k: number): Luma {
  const b = boxBlur({ data: boxBlur(f, r), w: f.w, h: f.h }, r), data = new Uint8ClampedArray(f.data.length);
  for (let i = 0; i < data.length; i++) data[i] = f.data[i] + k * (f.data[i] - b[i]);
  return { data, w: f.w, h: f.h };
}
const soften = (f: Luma): Luma => ({ data: Uint8ClampedArray.from(boxBlur(f, 1)), w: f.w, h: f.h });
const invert = (f: Luma): Luma => ({ data: f.data.map((v) => 255 - v) as Uint8ClampedArray, w: f.w, h: f.h });

/** Maneiras de olhar para o QR, da mais provável para a mais rara. */
const QR_WAYS: ((f: Luma) => Luma)[] = [
  (f) => cropSquare(f, 0.45, 512),
  (f) => sharpen(cropSquare(f, 0.33, 480), 7, 3),
  (f) => cropSquare(f, 0.85, 600),
  (f) => soften(cropSquare(f, 0.45, 400)),
  (f) => sharpen(cropSquare(f, 0.25, 400), 6, 2),
  (f) => cropSquare(f, 0.5, 512, -0.2),
  (f) => cropSquare(f, 0.5, 512, 0.2),
  (f) => invert(cropSquare(f, 0.6, 512)),
  (f) => sharpen(cropSquare(f, 0.6, 512), 4, 2),
];
/** Ângulos do código de barras: direito e deitado sempre, os tortos à vez. */
const TILTS = [[0, 90], [12, -12], [0, 90], [25, -25], [0, 90], [45, -45], [0, 90], [6, -6], [0, 90], [78, 102], [0, 90], [65, 115]];

export async function loadQr(): Promise<QrDecode> {
  const zx = await import('@zxing/library');
  const reader = new zx.QRCodeReader();
  const hints = new Map([[zx.DecodeHintType.TRY_HARDER, true]]);
  return (img) => {
    const src = new zx.RGBLuminanceSource(img.data as Uint8ClampedArray, img.w, img.h);
    for (const bin of [new zx.HybridBinarizer(src), new zx.GlobalHistogramBinarizer(src)]) {
      try { return String(reader.decode(new zx.BinaryBitmap(bin), hints).getText()); } catch { /* tenta a outra maneira */ }
    }
    return null;
  };
}

/** Uma tentativa numa imagem; `turn` escolhe a maneira. `budget` em milésimos de segundo. */
export function tryRead(img: Luma, turn: number, qr: QrDecode | null, budget = 90): string | null {
  const bars = readBars(img, TILTS[turn % TILTS.length], Date.now() + budget);
  const pass = bars ? passFromScan(bars) : null;
  if (pass) return pass;
  const text = qr?.(QR_WAYS[turn % QR_WAYS.length](img));
  return text ? passFromScan(text) : null;
}

/** Imagem inteira (uma fotografia): todas as maneiras, até `ms`. */
export function readWhole(img: Luma, qr: QrDecode | null, ms = 6000): string | null {
  const end = Date.now() + ms;
  for (let t = 0; t < TILTS.length && Date.now() < end; t++) { const r = tryRead(img, t, qr, 700); if (r) return r; }
  return null;
}

function toLuma(ctx: CanvasRenderingContext2D, w: number, h: number): Luma {
  const px = ctx.getImageData(0, 0, w, h).data, data = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) data[i] = (px[p] * 77 + px[p + 1] * 150 + px[p + 2] * 29) >> 8;
  return { data, w, h };
}

export interface FrameResult {
  /** Código LPS… já confirmado, ou null. */
  code: string | null;
  /** Um código que não é um pass (produto, ligação…), quando o aparelho o lê. */
  other: boolean;
  /** Luz média da imagem, 0 a 255 (null se não se mediu). */
  light: number | null;
}

/** Leitor contínuo da câmara. */
export async function makePassReader(): Promise<(v: HTMLVideoElement) => Promise<FrameResult>> {
  let native: NativeDetector | null = null;
  try {
    // Há aparelhos onde o leitor nativo existe mas não lê nada (sem os serviços Google): só conta se souber QR.
    const BD = (window as unknown as { BarcodeDetector?: NativeCtor }).BarcodeDetector;
    const known = BD ? (await BD.getSupportedFormats?.()) ?? [] : [];
    const formats = ['qr_code', 'code_128'].filter((f) => known.includes(f));
    if (BD && formats.includes('qr_code')) native = new BD({ formats });
  } catch { native = null; }
  let qr: QrDecode | null = null;
  // Não espera por ele: o código de barras lê-se logo. Sem rede para o ir buscar, fica só o código de barras.
  void loadQr().then((d) => { qr = d; }).catch(() => undefined);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let turn = 0;
  return async (v) => {
    const none: FrameResult = { code: null, other: false, light: null };
    const W = v.videoWidth, H = v.videoHeight;
    if (!W || !ctx) return none;
    let other = false;
    if (native) {
      try {
        for (const c of await native.detect(v)) {
          const code = passFromScan(String(c.rawValue));
          if (code) return { code, other: false, light: null };
          other = true;
        }
      } catch { native = null; } // deixou de responder: fica o nosso
    }
    // Ora a imagem toda, ora o meio com todos os pontos da câmara (cartão pequeno ou longe).
    const near = turn % 2 === 1 && W > 1280;
    const sw = near ? 1280 : W, sh = near ? Math.min(H, Math.round((1280 * H) / W)) : H;
    const k = Math.min(1, 1280 / sw);
    const w = Math.round(sw * k), h = Math.round(sh * k);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(v, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, w, h);
    const img = toLuma(ctx, w, h);
    let sum = 0, n = 0;
    for (let i = 0; i < img.data.length; i += 997) { sum += img.data[i]; n++; }
    return { code: tryRead(img, turn++, qr), other, light: sum / n };
  };
}

/** Lê o pass de uma fotografia ou captura de ecrã. */
export async function readPassFile(file: Blob): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await new Promise<void>((ok, no) => { img.onload = () => ok(); img.onerror = () => no(new Error('imagem')); });
    const qr = await loadQr().catch(() => null);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // Primeiro reduzida (rápida); se não der, com mais pontos e só o meio.
    for (const [frac, max] of [[1, 1400], [0.6, 1600], [1, 2200]] as const) {
      const sw = img.naturalWidth * frac, sh = img.naturalHeight * frac, k = Math.min(1, max / Math.max(sw, sh));
      canvas.width = Math.round(sw * k); canvas.height = Math.round(sh * k);
      ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
      const r = readWhole(toLuma(ctx, canvas.width, canvas.height), qr, 5000);
      if (r) return r;
      await new Promise((f) => window.setTimeout(f, 0)); // deixa o ecrã respirar entre tentativas
    }
    return null;
  } finally { URL.revokeObjectURL(url); }
}
