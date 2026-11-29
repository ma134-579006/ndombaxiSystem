/**
 * Anúncios de origem do LPS Kwanza (carrossel h1–h4, laterais s1–s2), em SVG.
 *
 * Estilo profissional (pedido do utilizador: os anteriores eram «infantis»): fundo
 * azul-noite com brilho suave, tipografia limpa e, à direita, um pedaço REAL da
 * interface (encomenda, entrega, comissões, reembolso, avaliação, pagamento) em vez
 * de desenhos. O texto importante fica na zona segura (o carrossel corta em cima e
 * em baixo no computador). Sem números inventados: os valores são exemplos de interface.
 *
 *   node apps/store/scripts/gen-kwanza-ads.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'kwanza-ads');
const FONT = `'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

// Ícones (24×24, traço) usados nos cartões.
const ICON = {
  check: 'M5 12.5l4.2 4.2L19 7',
  truck: 'M2 6h11v9H2zM13 9h4l3 3v3h-7M6 18.5a1.5 1.5 0 1 0 0-.01M17 18.5a1.5 1.5 0 1 0 0-.01',
  shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-3v3M16 13.5h2',
  bank: 'M3 9l9-5 9 5M5 10v7M10 10v7M14 10v7M19 10v7M3 20h18',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
  cash: 'M2 7h20v10H2zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM5 10v4M19 10v4',
  bag: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2',
  up: 'M4 17l6-6 4 4 6-7M15 8h5v5',
};
const icon = (k, x, y, s, color, w = 2) =>
  `<g transform="translate(${x},${y}) scale(${s / 24})"><path d="${ICON[k]}" fill="none" stroke="${color}" stroke-width="${(w * 24) / s}" stroke-linecap="round" stroke-linejoin="round"/></g>`;

/** Fundo comum: gradiente azul-noite, brilho e grelha de pontos discreta. */
function bg(w, h, hue) {
  const [a, b, glow] = hue;
  return `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
  <radialGradient id="gl" cx="${w * 0.74}" cy="${h * 0.45}" r="${w * 0.42}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${glow}" stop-opacity=".55"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="#fff" opacity=".07"/></pattern>
  <filter id="sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#020617" flood-opacity=".45"/></filter>
  <linearGradient id="kb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b5bff"/><stop offset="1" stop-color="#1424b8"/></linearGradient>
</defs>
<rect width="${w}" height="${h}" fill="url(#bg)"/>
<rect width="${w}" height="${h}" fill="url(#dots)"/>
<rect width="${w}" height="${h}" fill="url(#gl)"/>`;
}

/** Marca: o mesmo «K» do ícone da app. */
const mark = (x, y, s) => `<g transform="translate(${x},${y}) scale(${s / 40})"><rect width="40" height="40" rx="9" fill="url(#kb)"/><path d="M9.5 8.5h5.6v9.2l8-9.2h6.9l-8.9 9.8 9.5 13.2h-6.9l-6.5-9.4-2.1 2.3v7.1H9.5z" fill="#fff"/></g>`;

/** Coluna de texto do anúncio grande (zona segura: y 150–540 em 683). */
function copy({ tag, title, sub, cta }) {
  const [l1, l2] = title;
  return `${mark(96, 150, 44)}
<text x="156" y="181" font-family="${FONT}" font-size="20" font-weight="600" letter-spacing="3" fill="#c7d2fe">LPS KWANZA · ${esc(tag)}</text>
<text x="96" y="288" font-family="${FONT}" font-size="76" font-weight="800" letter-spacing="-1.5" fill="#fff">${esc(l1)}</text>
<text x="96" y="372" font-family="${FONT}" font-size="76" font-weight="800" letter-spacing="-1.5" fill="#fff">${esc(l2)}</text>
<text x="96" y="430" font-family="${FONT}" font-size="26" fill="#c7d2fe">${esc(sub)}</text>
<rect x="96" y="470" width="${cta.length * 15 + 92}" height="64" rx="32" fill="#fff"/>
<text x="128" y="511" font-family="${FONT}" font-size="23" font-weight="700" fill="#1a24c4">${esc(cta)}</text>
<path d="M${cta.length * 15 + 146} 494l8 8-8 8" fill="none" stroke="#1a24c4" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** Cartão branco da interface (à direita). */
const card = (x, y, w, h, inner) => `<g filter="url(#sh)"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="#fff"/></g>${inner}`;
const t = (x, y, s, txt, o = {}) => `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${s}" font-weight="${o.w ?? 400}" fill="${o.c ?? '#0f172a'}"${o.a ? ` text-anchor="${o.a}"` : ''}${o.ls ? ` letter-spacing="${o.ls}"` : ''}>${esc(txt)}</text>`;
const pill = (x, y, w, label, bgc, fg) => `<rect x="${x}" y="${y}" width="${w}" height="30" rx="15" fill="${bgc}"/>${t(x + w / 2, y + 20, 14, label, { w: 700, c: fg, a: 'middle' })}`;
const thumb = (x, y, s, c1, c2) => `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="12" fill="${c1}"/><rect x="${x + s * 0.22}" y="${y + s * 0.22}" width="${s * 0.56}" height="${s * 0.56}" rx="${s * 0.14}" fill="${c2}"/>`;

const W = 1366, H = 683;
const big = (hue, copyArgs, ui) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${bg(W, H, hue)}${copy(copyArgs)}${ui}</svg>\n`;

// h1 — Compre sem criar conta: encomenda confirmada.
const h1 = big(['#0b1240', '#1a24c4', '#4f6bff'], { tag: 'COMPRAS', title: ['Compre sem', 'criar conta'], sub: 'Escolha, pague como preferir e acompanhe a entrega.', cta: 'Comprar agora' },
  card(830, 150, 420, 390,
    `<circle cx="874" cy="196" r="20" fill="#dcfce7"/>${icon('check', 862, 184, 24, '#16a34a', 2.6)}
    ${t(906, 192, 21, 'Encomenda confirmada', { w: 700 })}${t(906, 216, 15, 'Pagamento na entrega', { c: '#64748b' })}
    <line x1="854" y1="244" x2="1226" y2="244" stroke="#e2e8f0"/>
    ${thumb(854, 262, 56, '#eef2ff', '#c7d2fe')}${t(924, 284, 17, 'Auscultadores sem fio', { w: 600 })}${t(924, 306, 15, '1 × 18 900 Kz', { c: '#64748b' })}
    ${thumb(854, 334, 56, '#fef3c7', '#fde68a')}${t(924, 356, 17, 'Garrafa térmica 1 L', { w: 600 })}${t(924, 378, 15, '2 × 6 500 Kz', { c: '#64748b' })}
    <line x1="854" y1="410" x2="1226" y2="410" stroke="#e2e8f0"/>
    ${t(854, 446, 17, 'Total', { c: '#64748b' })}${t(1226, 448, 26, '31 900 Kz', { w: 800, a: 'end' })}
    <rect x="854" y="470" width="372" height="48" rx="12" fill="#1a24c4"/>${t(1040, 500, 17, 'Acompanhar encomenda', { w: 700, c: '#fff', a: 'middle' })}`));

// h2 — Entrega pela própria loja: acompanhamento em tempo real.
const steps = [['Confirmada', '09:12', 1], ['Em preparação', '09:40', 1], ['A caminho', '10:05', 2], ['Entregue', '', 0]];
const h2 = big(['#071a33', '#0f3d91', '#2f80ff'], { tag: 'ENTREGA', title: ['Entrega pela', 'própria loja'], sub: 'Acompanhe a encomenda em tempo real.', cta: 'Ver produtos' },
  card(830, 150, 420, 390,
    `<circle cx="874" cy="196" r="20" fill="#dbeafe"/>${icon('truck', 862, 184, 24, '#1d4ed8')}
    ${t(906, 192, 21, 'A caminho', { w: 700 })}${t(906, 216, 15, 'Entrega estimada: hoje, 10:40', { c: '#64748b' })}
    ${steps.map(([n, h, s], i) => {
      const y = 270 + i * 62;
      const dot = s === 1 ? `<circle cx="874" cy="${y}" r="11" fill="#1d4ed8"/>${icon('check', 867, y - 7, 14, '#fff', 2.4)}`
        : s === 2 ? `<circle cx="874" cy="${y}" r="11" fill="#fff" stroke="#1d4ed8" stroke-width="4"/>` : `<circle cx="874" cy="${y}" r="11" fill="#fff" stroke="#cbd5e1" stroke-width="3"/>`;
      const line = i < steps.length - 1 ? `<line x1="874" y1="${y + 13}" x2="874" y2="${y + 49}" stroke="${s ? '#1d4ed8' : '#cbd5e1'}" stroke-width="3"/>` : '';
      return `${line}${dot}${t(902, y + 6, 18, n, { w: s === 2 ? 700 : 500, c: s ? '#0f172a' : '#94a3b8' })}${h ? t(1226, y + 6, 15, h, { c: '#64748b', a: 'end' }) : ''}`;
    }).join('')}
    <rect x="854" y="490" width="372" height="30" rx="8" fill="#eff6ff"/>${t(1040, 510, 14, 'Entregue pela loja que vendeu', { w: 600, c: '#1d4ed8', a: 'middle' })}`));

// h3 — Associados: comissões.
const bars = [38, 52, 44, 66, 58, 80, 96];
const h3 = big(['#1a0b3d', '#4c1d95', '#8b5cf6'], { tag: 'ASSOCIADOS', title: ['Ganhe a vender', 'com o Kwanza'], sub: 'Comissão em cada venda feita pela sua ligação.', cta: 'Ser associado' },
  card(830, 150, 420, 390,
    `<circle cx="874" cy="196" r="20" fill="#ede9fe"/>${icon('wallet', 862, 184, 24, '#6d28d9')}
    ${t(906, 192, 21, 'As minhas comissões', { w: 700 })}${t(906, 216, 15, 'Este mês', { c: '#64748b' })}
    ${t(854, 290, 44, '84 300 Kz', { w: 800, ls: -1 })}
    ${pill(854, 306, 132, 'Pronto a sacar', '#dcfce7', '#15803d')}
    ${bars.map((v, i) => `<rect x="${862 + i * 52}" y="${490 - v * 1.2}" width="30" height="${v * 1.2}" rx="6" fill="${i === bars.length - 1 ? '#6d28d9' : '#ddd6fe'}"/>`).join('')}
    <line x1="854" y1="492" x2="1226" y2="492" stroke="#e2e8f0"/>
    ${t(854, 518, 14, 'Seg', { c: '#94a3b8' })}${t(1226, 518, 14, 'Hoje', { c: '#94a3b8', a: 'end' })}`));

// h4 — Confiança: reclamação e reembolso dentro da plataforma.
const h4 = big(['#04241f', '#0f5c4d', '#14b8a6'], { tag: 'CONFIANÇA', title: ['Devolução', 'segura'], sub: 'Reclamações e reembolsos dentro da plataforma.', cta: 'Saber mais' },
  card(830, 150, 420, 390,
    `<circle cx="874" cy="196" r="20" fill="#ccfbf1"/>${icon('shield', 862, 184, 24, '#0f766e')}
    ${t(906, 192, 21, 'Reclamação #2041', { w: 700 })}${t(906, 216, 15, 'Produto diferente do anunciado', { c: '#64748b' })}
    <line x1="854" y1="244" x2="1226" y2="244" stroke="#e2e8f0"/>
    ${[['Reclamação aberta', '#0f766e', 1], ['Loja respondeu', '#0f766e', 1], ['Reembolso aprovado', '#16a34a', 2]].map(([n, c, s], i) => {
      const y = 268 + i * 58;
      return `<rect x="854" y="${y}" width="372" height="44" rx="12" fill="${s === 2 ? '#f0fdf4' : '#f8fafc'}"/>
      <circle cx="878" cy="${y + 22}" r="10" fill="${c}"/>${icon('check', 872, y + 16, 12, '#fff', 2.4)}${t(898, y + 28, 17, n, { w: s === 2 ? 700 : 500, c: s === 2 ? '#15803d' : '#0f172a' })}`;
    }).join('')}
    ${t(854, 474, 15, 'Valor devolvido', { c: '#64748b' })}${t(1226, 476, 24, '18 900 Kz', { w: 800, a: 'end' })}
    <rect x="854" y="490" width="372" height="30" rx="8" fill="#f0fdfa"/>${t(1040, 510, 14, 'O dinheiro só sai quando o cliente confirma', { w: 600, c: '#0f766e', a: 'middle' })}`));

// Laterais 683×340 (texto à esquerda, cartão pequeno à direita).
const SW = 683, SH = 340;
const side = (hue, [l1, l2], sub, ui) => `<svg xmlns="http://www.w3.org/2000/svg" width="${SW}" height="${SH}" viewBox="0 0 ${SW} ${SH}">${bg(SW, SH, hue)}
${mark(44, 54, 30)}${t(84, 76, 13, 'LPS KWANZA', { w: 600, c: '#c7d2fe', ls: 2.5 })}
${t(44, 160, 44, l1, { w: 800, c: '#fff', ls: -1 })}${t(44, 210, 44, l2, { w: 800, c: '#fff', ls: -1 })}
${t(44, 252, 17, sub, { c: '#c7d2fe' })}${ui}</svg>\n`;

const star = (x, y, s, fill) => `<path transform="translate(${x},${y}) scale(${s / 24})" d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z" fill="${fill}"/>`;
const s1 = side(['#3b0a22', '#9d174d', '#f472b6'], ['Avaliações', 'reais'], 'Só de quem comprou.',
  card(388, 64, 252, 212,
    `${[0, 1, 2, 3, 4].map((i) => star(408 + i * 26, 84, 22, '#f59e0b')).join('')}
    <rect x="408" y="126" width="212" height="10" rx="5" fill="#e2e8f0"/><rect x="408" y="146" width="180" height="10" rx="5" fill="#e2e8f0"/><rect x="408" y="166" width="120" height="10" rx="5" fill="#e2e8f0"/>
    <line x1="408" y1="192" x2="620" y2="192" stroke="#e2e8f0"/>
    <rect x="408" y="210" width="150" height="30" rx="15" fill="#dcfce7"/>${icon('check', 418, 217, 16, '#15803d', 2.4)}${t(440, 230, 14, 'Compra verificada', { w: 700, c: '#15803d' })}`));

const s2 = side(['#062a1f', '#065f46', '#34d399'], ['Pague como', 'preferir'], 'Numerário, transferência ou Express.',
  card(388, 56, 252, 228,
    `${[['cash', 'Numerário na entrega', '#16a34a', '#dcfce7'], ['bank', 'Transferência', '#1d4ed8', '#dbeafe'], ['phone', 'Multicaixa Express', '#ea580c', '#ffedd5']].map(([k, n, c, b], i) => {
      const y = 74 + i * 66;
      return `<rect x="404" y="${y}" width="220" height="54" rx="12" fill="${i === 0 ? '#f0fdf4' : '#f8fafc'}" ${i === 0 ? 'stroke="#16a34a" stroke-width="2"' : ''}/>
      <circle cx="430" cy="${y + 27}" r="16" fill="${b}"/>${icon(k, 419, y + 16, 22, c)}${t(456, y + 32, 14, n, { w: 600 })}`;
    }).join('')}`));

const files = { 'h1.svg': h1, 'h2.svg': h2, 'h3.svg': h3, 'h4.svg': h4, 's1.svg': s1, 's2.svg': s2 };
for (const [n, s] of Object.entries(files)) { fs.writeFileSync(path.join(OUT, n), s); console.log('ok', n, s.length, 'bytes'); }
