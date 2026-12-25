import QRCode from 'qrcode';
import { code128Modules } from './code128';
import { passBarcodeValue } from './passCode';
import { colorOf, initialsOf } from '../components/UserAvatar';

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
  /** Foto de perfil; sem ela o cartão leva as iniciais na cor do perfil. */
  photoUrl?: string | null;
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

/** Foto de perfil recortada em círculo (PNG), centrada e a preencher (como object-fit: cover). */
export async function photoCircleDataUrl(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const n = 480, c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d')!;
    g.beginPath(); g.arc(n / 2, n / 2, n / 2, 0, Math.PI * 2); g.closePath(); g.clip();
    const k = Math.max(n / img.naturalWidth, n / img.naturalHeight);
    const w = img.naturalWidth * k, h = img.naturalHeight * k;
    g.drawImage(img, (n - w) / 2, (n - h) / 2, w, h);
    return c.toDataURL('image/png');
  } catch { return null; }
}

const rgbOf = (hex: string): [number, number, number] => {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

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
  // O jsPDF não conta o charSpace ao centrar: centra-se à mão para o texto espaçado ficar a meio.
  const centerSpaced = (t: string, y: number, cs: number) => {
    const w = doc.getTextWidth(t) + cs * Math.max(0, t.length - 1);
    doc.text(t, (W - w) / 2, y, { charSpace: cs });
  };

  // Cabeçalho em degradê (faixas finas) — azul-marinho → azul do sistema.
  const top = 27;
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
  doc.circle(W / 2, 8.2, 5.4, 'F');
  if (logo) {
    const p = doc.getImageProperties(logo);
    const s = 7.8, k = Math.min(s / p.width, s / p.height);
    doc.addImage(logo, 'PNG', W / 2 - (p.width * k) / 2, 8.2 - (p.height * k) / 2, p.width * k, p.height * k, undefined, 'FAST');
  } else {
    doc.setTextColor(26, 36, 196); doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
    doc.text(initials(card.companyName), W / 2, 9.2, { align: 'center' });
  }
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.4);
  // Nome da empresa em até 2 linhas (nunca cortado a meio).
  const coLines = (doc.splitTextToSize(card.companyName.toUpperCase(), W - 7) as string[]).slice(0, 2);
  if (coLines.length === 2) { doc.setFontSize(6.4); }
  doc.text(coLines, W / 2, coLines.length === 2 ? 15.8 : 17, { align: 'center', lineHeightFactor: 1.1 });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(5.2);
  centerSpaced('PASS DE FUNCIONÁRIO', 20.8, 0.6);

  // Foto de perfil num círculo com aro branco, sobre a curva do cabeçalho; sem foto, as iniciais na cor do perfil.
  const pr = 8, py = 31.4;
  doc.setFillColor(255, 255, 255);
  doc.circle(W / 2, py, pr + 0.9, 'F');
  const photo = await photoCircleDataUrl(card.photoUrl);
  if (photo) {
    doc.addImage(photo, 'PNG', W / 2 - pr, py - pr, pr * 2, pr * 2, undefined, 'FAST');
  } else {
    const [r, g, b2] = rgbOf(colorOf(card.name || card.email || ''));
    doc.setFillColor(r, g, b2);
    doc.circle(W / 2, py, pr, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text(initialsOf(card.name, card.email), W / 2, py + 2.1, { align: 'center' });
  }
  doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.2);
  doc.circle(W / 2, py, pr + 0.9, 'S');

  // Nome e cargo.
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  let fs = 11;
  doc.setFontSize(fs);
  while (doc.getTextWidth(card.name) > W - 8 && fs > 7) { fs -= 0.5; doc.setFontSize(fs); }
  doc.text(card.name, W / 2, 44.6, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(26, 36, 196);
  centerSpaced(card.role.toUpperCase(), 48.4, 0.3);
  if (card.storeName) { doc.setFontSize(6); doc.setTextColor(100, 116, 139); doc.text(card.storeName, W / 2, 51.3, { align: 'center' }); }

  // QR code (margem própria branca).
  const qr = await QRCode.toDataURL(card.code, { errorCorrectionLevel: 'M', margin: 2, scale: 10, color: { dark: '#0f172aff', light: '#ffffffff' } });
  const q = 18.6;
  doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.25);
  doc.roundedRect(W / 2 - q / 2 - 0.2, 52.8, q + 0.4, q + 0.4, 1.6, 1.6, 'S');
  doc.addImage(qr, 'PNG', W / 2 - q / 2, 53, q, q, undefined, 'FAST');

  // Código de barras Code 128 (vetorial).
  const m = code128Modules(passBarcodeValue(card.code), 0);
  // Alto (7 mm): basta passar o leitor mais ou menos direito.
  const bw = W - 8, mod = bw / m.length, by = 73.4, bh = 7;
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
