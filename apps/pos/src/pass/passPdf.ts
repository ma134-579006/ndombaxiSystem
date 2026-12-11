import QRCode from 'qrcode';
import { code128Modules } from './code128';
import { passBarcodeValue } from './passCode';

/** Dados do cartão (vêm do servidor: GET /passes/me ou /passes/staff/:id). */
export interface PassCard {
  code: string;
  name: string;
  role: string;
  email: string | null;
  storeName: string | null;
  companyName: string;
  companyCode: string | null;
  logoUrl: string | null;
}

/** Logótipo → PNG em data URL (falha em silêncio: o cartão sai com as iniciais). */
export async function logoDataUrl(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const max = 512;
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } catch { return null; }
}

export const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || 'LPS';

/**
 * PDF do pass em tamanho de cartão (CR80: 54 × 85,6 mm, como um cartão bancário),
 * vetorial: o código de barras e o texto saem nítidos em qualquer impressora.
 */
export async function passPdf(card: PassCard): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const W = 54, H = 85.6;
  const doc = new jsPDF({ unit: 'mm', format: [W, H], orientation: 'portrait' });
  doc.setProperties({ title: `Pass — ${card.name}`, subject: card.companyName, creator: 'LPS Vendas' });

  // Cabeçalho em degradê (faixas finas) — azul-marinho → azul do sistema.
  const top = 33;
  const a = [11, 24, 70], b = [26, 36, 196];
  for (let i = 0; i < 60; i++) {
    const t = i / 59;
    doc.setFillColor(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
    doc.rect((W / 60) * i, 0, W / 60 + 0.05, top, 'F');
  }
  // Curva suave entre o cabeçalho e o corpo.
  doc.setFillColor(255, 255, 255);
  doc.ellipse(W / 2, top + 2.6, W * 0.75, 3.6, 'F');

  // Logótipo num círculo branco.
  const logo = await logoDataUrl(card.logoUrl);
  doc.setFillColor(255, 255, 255);
  doc.circle(W / 2, 12, 7.2, 'F');
  if (logo) {
    const p = doc.getImageProperties(logo);
    const s = 10.4, k = Math.min(s / p.width, s / p.height);
    doc.addImage(logo, 'PNG', W / 2 - (p.width * k) / 2, 12 - (p.height * k) / 2, p.width * k, p.height * k, undefined, 'FAST');
  } else {
    doc.setTextColor(26, 36, 196); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text(initials(card.companyName), W / 2, 13.4, { align: 'center' });
  }
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.4);
  // Nome da empresa em até 2 linhas (nunca cortado a meio).
  const coLines = (doc.splitTextToSize(card.companyName.toUpperCase(), W - 7) as string[]).slice(0, 2);
  if (coLines.length === 2) { doc.setFontSize(6.4); }
  doc.text(coLines, W / 2, coLines.length === 2 ? 22.6 : 24, { align: 'center', lineHeightFactor: 1.1 });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(5.2);
  doc.text('PASS DE FUNCIONÁRIO', W / 2, 29.4, { align: 'center', charSpace: 0.6 });

  // Nome e cargo.
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  let fs = 11;
  doc.setFontSize(fs);
  while (doc.getTextWidth(card.name) > W - 8 && fs > 7) { fs -= 0.5; doc.setFontSize(fs); }
  doc.text(card.name, W / 2, 41.4, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(26, 36, 196);
  doc.text(card.role.toUpperCase(), W / 2, 45.4, { align: 'center', charSpace: 0.3 });
  if (card.storeName) { doc.setFontSize(6); doc.setTextColor(100, 116, 139); doc.text(card.storeName, W / 2, 48.6, { align: 'center' }); }

  // QR code (margem própria branca).
  const qr = await QRCode.toDataURL(card.code, { errorCorrectionLevel: 'M', margin: 1, scale: 10, color: { dark: '#0f172aff', light: '#ffffffff' } });
  const q = 20;
  doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.25);
  doc.roundedRect(W / 2 - q / 2 - 1.2, 50.6, q + 2.4, q + 2.4, 2, 2, 'S');
  doc.addImage(qr, 'PNG', W / 2 - q / 2, 51.8, q, q, undefined, 'FAST');

  // Código de barras Code 128 (vetorial).
  const m = code128Modules(passBarcodeValue(card.code), 0);
  const bw = W - 8, mod = bw / m.length, by = 75.4, bh = 5.6;
  doc.setFillColor(0, 0, 0);
  for (let i = 0; i < m.length;) {
    if (!m[i]) { i++; continue; }
    let j = i; while (j < m.length && m[j]) j++;
    doc.rect(4 + i * mod, by, (j - i) * mod, bh, 'F');
    i = j;
  }
  doc.setFont('courier', 'bold'); doc.setFontSize(5.6); doc.setTextColor(51, 65, 85);
  doc.text(card.code.replace(/(.{5})/g, '$1 ').trim(), W / 2, by + bh + 2.3, { align: 'center' });

  // Faixa inferior.
  doc.setFillColor(26, 36, 196);
  doc.rect(0, H - 1.2, W, 1.2, 'F');
  return doc.output('blob');
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const passFileName = (c: PassCard) => `Pass-${c.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'funcionario'}.pdf`;
