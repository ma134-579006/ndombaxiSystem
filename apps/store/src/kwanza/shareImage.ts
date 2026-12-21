/*
 * Imagem da partilha (1200 × 630, o tamanho que WhatsApp, Facebook, X e Telegram mostram por inteiro).
 *  - 1 produto: fotografia grande à esquerda e, à direita, nome, preço, loja e «Comprar no LPS Kwanza».
 *  - 2, 3 ou 4+ produtos: montagem dos 4 primeiros com o preço de cada um e a faixa do LPS Kwanza.
 * Feita no aparelho (canvas) e enviada com a partilha; a pré-visualização nas redes usa-a.
 */

import { API_URL } from '../config';

export interface ShareProduct { name: string; price: number; imageUrl: string | null; companyName: string }

const W = 1200, H = 630;
const NAVY = '#0b1846', BLUE = '#1a24c4', GOLD = '#f2a900', INK = '#0f172a', MUTED = '#64748b';
/** 1500 → «1.500 Kz» (o pt-PT não separa os milhares em números de 4 dígitos). */
const kz = (v: number) => `${String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} Kz`;

/** Carrega uma imagem para o canvas sem o «sujar» (CORS); sem CORS devolve null e usa-se o fundo. */
async function load(src: string | null): Promise<CanvasImageSource | null> {
  if (!src) return null;
  // As fotos do R2 não trazem CORS: passam pela API, que as devolve com CORS (só ficheiros do R2).
  const r2 = /^https:\/\/ficheiros\.lpsvendas\.com\.de\/ficheiros\/([a-f0-9]{16,64}\.(?:jpe?g|png|webp|gif))$/i.exec(src);
  if (r2) src = `${API_URL}/kwanza/media/f/${r2[1]}`;
  try {
    if (src.startsWith('data:')) {
      const img = new Image(); img.src = src; await img.decode(); return img;
    }
    const r = await fetch(src, { mode: 'cors', credentials: 'omit' });
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch {
    try { const img = new Image(); img.crossOrigin = 'anonymous'; img.src = src; await img.decode(); return img; } catch { return null; }
  }
}

/** Desenha a imagem a preencher o retângulo (como object-fit: cover). */
function cover(g: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, w: number, h: number) {
  const iw = (img as { width: number }).width, ih = (img as { height: number }).height;
  if (!iw || !ih) return;
  const k = Math.max(w / iw, h / ih), sw = w / k, sh = h / k;
  g.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

/** Fundo com a própria foto desfocada e clara (preenche o espaço que sobra sem cortar o produto). */
function backdrop(g: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, w: number, h: number) {
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.filter = 'blur(22px) saturate(1.1)'; g.globalAlpha = 0.55;
  cover(g, img, x - 30, y - 30, w + 60, h + 60);
  g.filter = 'none'; g.globalAlpha = 1;
  g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(x, y, w, h);
  g.restore();
}

/** Desenha a imagem inteira dentro do retângulo (como object-fit: contain), sobre fundo claro. */
function contain(g: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, w: number, h: number, pad = 0) {
  const iw = (img as { width: number }).width, ih = (img as { height: number }).height;
  if (!iw || !ih) return;
  const k = Math.min((w - pad * 2) / iw, (h - pad * 2) / ih), dw = iw * k, dh = ih * k;
  g.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function round(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/** Texto em várias linhas, cortado com «…» na última. */
function lines(g: CanvasRenderingContext2D, text: string, maxW: number, max: number): string[] {
  const words = text.split(/\s+/).filter(Boolean); const out: string[] = []; let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (g.measureText(t).width <= maxW) { cur = t; continue; }
    if (cur) out.push(cur); cur = w;
    if (out.length === max) break;
  }
  if (out.length < max && cur) out.push(cur);
  if (out.length === max && words.join(' ') !== out.join(' ')) {
    let last = out[max - 1];
    while (last && g.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    out[max - 1] = `${last.trimEnd()}…`;
  }
  return out;
}

/** Selo do preço (pílula escura com texto branco). */
function priceTag(g: CanvasRenderingContext2D, text: string, x: number, y: number, size = 30) {
  g.font = `800 ${size}px system-ui, "Segoe UI", Roboto, sans-serif`;
  const w = g.measureText(text).width + size * 1.1, h = size * 1.7;
  g.fillStyle = 'rgba(11,24,70,.92)'; round(g, x, y - h, w, h, h / 2); g.fill();
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(text, x + size * 0.55, y - h / 2 + 1);
}

/** Faixa do LPS Kwanza (marca) no canto. */
function brand(g: CanvasRenderingContext2D, x: number, y: number, extra?: string) {
  g.font = '800 30px system-ui, "Segoe UI", Roboto, sans-serif'; g.textBaseline = 'middle';
  const a = 'LPS', b = 'Kwanza';
  const wa = g.measureText(a).width, wb = g.measureText(b).width;
  g.font = '600 24px system-ui, "Segoe UI", Roboto, sans-serif';
  const we = extra ? g.measureText(extra).width + 26 : 0;
  const w = wa + wb + 40 + we, h = 56;
  g.fillStyle = 'rgba(255,255,255,.96)'; round(g, x, y, w, h, 14); g.fill();
  g.font = '800 30px system-ui, "Segoe UI", Roboto, sans-serif';
  g.fillStyle = GOLD; g.fillText(a, x + 20, y + h / 2 + 1);
  g.fillStyle = NAVY; g.fillText(b, x + 20 + wa, y + h / 2 + 1);
  if (extra) { g.font = '600 24px system-ui, "Segoe UI", Roboto, sans-serif'; g.fillStyle = BLUE; g.fillText(extra, x + 20 + wa + wb + 26, y + h / 2 + 1); }
}

/** Gera a imagem (JPEG ≤ ~550 KB). Devolve o Blob e o data URL. */
export async function shareImage(items: ShareProduct[]): Promise<{ blob: Blob; dataUrl: string } | null> {
  if (!items.length) return null;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); if (!g) return null;
  g.fillStyle = '#f1f5f9'; g.fillRect(0, 0, W, H);
  const pics = await Promise.all(items.slice(0, 4).map((p) => load(p.imageUrl)));
  // Nenhuma foto carregou: sem montagem (o servidor usa então a foto do produto, nunca um quadro vazio).
  if (!pics.some(Boolean)) return null;

  if (items.length === 1) {
    const p = items[0];
    // Fotografia: área quadrada à esquerda, inteira (sem cortar o produto) sobre branco.
    g.fillStyle = '#fff'; g.fillRect(0, 0, H, H);
    if (pics[0]) { backdrop(g, pics[0], 0, 0, H, H); contain(g, pics[0], 0, 0, H, H, 26); }
    // Painel à direita.
    const grad = g.createLinearGradient(H, 0, W, H); grad.addColorStop(0, NAVY); grad.addColorStop(1, BLUE);
    g.fillStyle = grad; g.fillRect(H, 0, W - H, H);
    const x = H + 44, maxW = W - H - 88;
    brand(g, x, 40);
    g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    g.font = '800 46px system-ui, "Segoe UI", Roboto, sans-serif';
    const ls = lines(g, p.name, maxW, 3); ls.forEach((t, i) => g.fillText(t, x, 180 + i * 56));
    const py = 180 + ls.length * 56 + 34;
    g.fillStyle = GOLD; g.font = '900 64px system-ui, "Segoe UI", Roboto, sans-serif'; g.fillText(kz(p.price), x, py + 30);
    g.fillStyle = 'rgba(255,255,255,.82)'; g.font = '600 26px system-ui, "Segoe UI", Roboto, sans-serif';
    g.fillText(lines(g, p.companyName, maxW, 1)[0] ?? '', x, py + 82);
    // Botão.
    g.fillStyle = GOLD; round(g, x, H - 112, 360, 68, 34); g.fill();
    g.fillStyle = NAVY; g.font = '800 28px system-ui, "Segoe UI", Roboto, sans-serif'; g.textBaseline = 'middle'; g.fillText('Comprar agora', x + 32, H - 112 + 35);
  } else {
    // Montagem dos 4 primeiros: 2 → lado a lado; 3 → um grande e dois à direita; 4+ → grelha 2×2.
    const n = Math.min(4, items.length), gap = 8;
    const cells: Array<[number, number, number, number]> =
      n === 2 ? [[0, 0, W / 2 - gap / 2, H], [W / 2 + gap / 2, 0, W / 2 - gap / 2, H]]
        : n === 3 ? [[0, 0, W * 0.56 - gap / 2, H], [W * 0.56 + gap / 2, 0, W * 0.44 - gap / 2, H / 2 - gap / 2], [W * 0.56 + gap / 2, H / 2 + gap / 2, W * 0.44 - gap / 2, H / 2 - gap / 2]]
          : [[0, 0, W / 2 - gap / 2, H / 2 - gap / 2], [W / 2 + gap / 2, 0, W / 2 - gap / 2, H / 2 - gap / 2], [0, H / 2 + gap / 2, W / 2 - gap / 2, H / 2 - gap / 2], [W / 2 + gap / 2, H / 2 + gap / 2, W / 2 - gap / 2, H / 2 - gap / 2]];
    g.fillStyle = NAVY; g.fillRect(0, 0, W, H);
    cells.forEach(([x, y, w, h], i) => {
      g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
      g.fillStyle = '#fff'; g.fillRect(x, y, w, h);
      const img = pics[i];
      if (img) { backdrop(g, img, x, y, w, h); contain(g, img, x, y, w, h, 14); }
      else { g.fillStyle = '#e2e8f0'; g.fillRect(x, y, w, h); g.fillStyle = MUTED; g.font = '700 26px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText(lines(g, items[i].name, w - 40, 1)[0] ?? '', x + 20, y + h / 2); }
      // Sombreado em baixo para o preço ler bem sobre qualquer foto.
      const sh = g.createLinearGradient(0, y + h - 120, 0, y + h); sh.addColorStop(0, 'rgba(15,23,42,0)'); sh.addColorStop(1, 'rgba(15,23,42,.35)');
      g.fillStyle = sh; g.fillRect(x, y + h - 120, w, 120);
      priceTag(g, kz(items[i].price), x + 16, y + h - 16, n === 2 || (n === 3 && i === 0) ? 34 : 26);
      g.restore();
    });
    const more = `${items.length} produtos`;
    brand(g, 20, 20, more);
  }
  // Moldura fina.
  g.strokeStyle = 'rgba(15,23,42,.08)'; g.lineWidth = 2; g.strokeRect(1, 1, W - 2, H - 2);
  g.fillStyle = INK; // (repõe a cor)

  let q = 0.88;
  let dataUrl = c.toDataURL('image/jpeg', q);
  while (dataUrl.length > 760_000 && q > 0.5) { q -= 0.1; dataUrl = c.toDataURL('image/jpeg', q); }
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', q));
  if (!blob) return null;
  return { blob, dataUrl };
}
