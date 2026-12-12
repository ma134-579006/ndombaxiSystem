/**
 * Modelo único dos e-mails do LPS Vendas (notificações, códigos, recuperação, alertas).
 *
 * Feito para clientes de e-mail (tabelas + estilos inline, 600 px, imagens com alt), por isso
 * aparece igual no Gmail, Outlook, Apple Mail e telemóveis:
 *   cabeçalho com o logótipo e a empresa → faixa de destaque (tipo, título, data/hora de Luanda)
 *   → saudação e texto → tabela de detalhes → código ou botão de ação → caixa de dica → rodapé.
 *
 * Os serviços continuam a escrever texto simples (`mail.send`) e `textToEmailHtml` transforma-o:
 *  - «Olá Nome,»                      → saudação;
 *  - «Rótulo: valor» (curto)          → linha da tabela de detalhes;
 *  - «Rótulo: https://…» / URL sozinho → botão (o 1.º) ou link;
 *  - «… código … é: 123456»           → código em destaque;
 *  - «— Assinatura» no fim            → assinatura do cartão.
 */

const BRAND = '#1a24c4';
const BRAND_2 = '#3d4af5';
const INK = '#0f172a';
const TEXT = '#1e293b';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const BG = '#eef2f7';
const FONT = "Arial,'Helvetica Neue',Helvetica,sans-serif";
const SITE = (process.env.PUBLIC_WEB_URL || 'https://lpsvendas.com.de').replace(/\/+$/, '');
const PANEL = (process.env.PUBLIC_PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/+$/, '');
const LOGO = `${SITE}/email/logo.png`;

type Kind = 'notice' | 'code' | 'alert' | 'info';
const KIND: Record<Kind, { label: string; from: string; to: string; tip: string }> = {
  notice: { label: 'Notificação', from: BRAND, to: BRAND_2, tip: 'Responda o quanto antes: o botão leva-o diretamente à página certa no painel.' },
  code: { label: 'Código de verificação', from: '#0f766e', to: '#14b8a6', tip: 'Nunca partilhe este código. A equipa do LPS Vendas nunca o pede por telefone, WhatsApp ou e-mail.' },
  alert: { label: 'Alerta', from: '#b45309', to: '#f59e0b', tip: 'Este alerta pede ação. Se já tratou do assunto, pode ignorar esta mensagem.' },
  info: { label: 'LPS Vendas', from: BRAND, to: BRAND_2, tip: 'Se não reconhece este pedido, ignore este e-mail — nada muda na sua conta.' },
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** URLs no meio do texto → links (o texto já vem escapado). */
function linkify(escaped: string): string {
  return escaped.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:${BRAND};text-decoration:underline;word-break:break-all">${u}</a>`);
}

function nowLuanda(): string {
  try {
    return new Intl.DateTimeFormat('pt-PT', { timeZone: 'Africa/Luanda', day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  } catch { return new Date().toISOString().slice(0, 16).replace('T', ' '); }
}

function button(href: string, label: string): string {
  const h = escapeHtml(href);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px auto 10px"><tr>
<td align="center" bgcolor="${BRAND}" style="border-radius:12px;background:${BRAND};background-image:linear-gradient(135deg,${BRAND},${BRAND_2});box-shadow:0 6px 16px rgba(26,36,196,.28)">
<a href="${h}" target="_blank" style="display:inline-block;padding:15px 34px;font:700 15px/1.2 ${FONT};color:#ffffff;text-decoration:none;border-radius:12px;letter-spacing:.2px">${escapeHtml(label)} &rarr;</a>
</td></tr></table>
<p style="margin:8px 0 0;font:12px/1.55 ${FONT};color:${MUTED};text-align:center">O botão não abre? Copie este endereço para o navegador:<br><a href="${h}" style="color:${BRAND};word-break:break-all">${escapeHtml(href)}</a></p>`;
}

function codeBox(code: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 8px"><tr>
<td align="center" style="padding:22px 10px;background:#f0fdfa;border:1px dashed #5eead4;border-radius:14px">
<div style="font:700 11px/1 ${FONT};letter-spacing:1.6px;text-transform:uppercase;color:#0f766e;margin-bottom:12px">O seu código</div>
<div style="font:800 36px/1 'Courier New',Courier,monospace;letter-spacing:10px;color:${INK}">${escapeHtml(code)}</div>
</td></tr></table>`;
}

function detailsTable(rows: Array<[string, string]>): string {
  const tr = rows.map(([k, v], i) => `<tr>
<td style="padding:11px 14px;${i ? `border-top:1px solid ${LINE};` : ''}font:600 13px/1.4 ${FONT};color:${MUTED};white-space:nowrap;vertical-align:top;width:34%">${escapeHtml(k)}</td>
<td style="padding:11px 14px;${i ? `border-top:1px solid ${LINE};` : ''}font:600 14px/1.45 ${FONT};color:${INK};vertical-align:top">${linkify(escapeHtml(v))}</td></tr>`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;background:#f8fafc;border:1px solid ${LINE};border-radius:12px;border-collapse:separate">${tr}</table>`;
}

function tipBox(kind: Kind): string {
  const k = KIND[kind];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 0"><tr>
<td style="padding:14px 16px;background:#f8fafc;border-left:4px solid ${k.from};border-radius:8px;font:13px/1.55 ${FONT};color:#334155">
<strong style="color:${INK}">${kind === 'code' ? 'Segurança' : 'Dica'}:</strong> ${escapeHtml(k.tip)}</td></tr></table>`;
}

/** Documento completo com o modelo da marca. */
export function renderEmail(p: {
  title: string; contentHtml: string; preheader?: string; signature?: string; eyebrow?: string; kind?: Kind;
}): string {
  const kind = p.kind ?? 'info';
  const k = KIND[kind];
  const year = new Date().getFullYear();
  const pre = escapeHtml((p.preheader ?? p.title).slice(0, 140));
  const company = p.eyebrow && p.eyebrow !== 'LPS Vendas' ? p.eyebrow : '';
  return `<!DOCTYPE html>
<html lang="pt" xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(p.title)}</title></head>
<body style="margin:0;padding:0;background:${BG};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${pre}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BG}"><tr><td align="center" style="padding:26px 12px 34px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">

<tr><td style="padding:0 6px 12px;font:12px/1.4 ${FONT};color:${MUTED}" align="right">${escapeHtml(nowLuanda())} · hora de Luanda</td></tr>

<tr><td style="background:#ffffff;border:1px solid ${LINE};border-radius:18px;overflow:hidden;box-shadow:0 10px 30px rgba(15,23,42,.06)">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="padding:16px 24px" valign="middle"><a href="${SITE}" style="text-decoration:none"><img src="${LOGO}" width="56" height="56" alt="LPS Vendas" style="display:inline-block;vertical-align:middle;border:0;outline:none"><span style="display:inline-block;vertical-align:middle;margin-left:10px;font:800 18px/1.15 ${FONT};color:${BRAND}">LPS Vendas<br><span style="font:500 11px/1.6 ${FONT};color:${MUTED};letter-spacing:.3px">Gestão · Caixa · Faturação AGT</span></span></a></td>
    ${company ? `<td align="right" style="padding:16px 24px" valign="middle"><span style="display:inline-block;padding:7px 12px;border:1px solid ${LINE};border-radius:999px;background:#f8fafc;font:700 12px/1 ${FONT};color:${INK}">${escapeHtml(company)}</span></td>` : ''}
  </tr></table>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td bgcolor="${k.from}" style="padding:26px 30px 28px;background:${k.from};background-image:linear-gradient(135deg,${k.from} 0%,${k.to} 100%)">
      <span style="display:inline-block;padding:5px 11px;border-radius:999px;background:rgba(255,255,255,.18);font:700 11px/1 ${FONT};letter-spacing:1.2px;text-transform:uppercase;color:#ffffff">${escapeHtml(k.label)}</span>
      <h1 style="margin:14px 0 0;font:800 24px/1.3 ${FONT};color:#ffffff">${escapeHtml(p.title)}</h1>
    </td>
  </tr></table>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:28px 30px 30px;font:15px/1.7 ${FONT};color:${TEXT}">
    ${p.contentHtml}
    ${tipBox(kind)}
    ${p.signature ? `<p style="margin:26px 0 0;padding-top:18px;border-top:1px solid ${LINE};font:13px/1.55 ${FONT};color:${MUTED}">Com os melhores cumprimentos,<br><strong style="color:${INK}">${escapeHtml(p.signature)}</strong></p>` : ''}
  </td></tr></table>
</td></tr>

<tr><td align="center" style="padding:22px 10px 0">
  <p style="margin:0 0 12px;font:600 13px/1.6 ${FONT}">
    <a href="${PANEL}" style="color:${BRAND};text-decoration:none">Abrir o painel</a>
    <span style="color:#cbd5e1">&nbsp;&nbsp;|&nbsp;&nbsp;</span>
    <a href="${SITE}" style="color:${BRAND};text-decoration:none">lpsvendas.com.de</a>
    <span style="color:#cbd5e1">&nbsp;&nbsp;|&nbsp;&nbsp;</span>
    <a href="${PANEL}/?s=profile" style="color:${BRAND};text-decoration:none">O meu perfil</a>
  </p>
  <p style="margin:0;font:12px/1.65 ${FONT};color:${MUTED}">
    Recebeu esta mensagem porque tem conta no LPS Vendas — os avisos chegam por e-mail e WhatsApp.<br>
    Mensagem automática: para responder, use o botão acima ou o chat do painel.<br>
    © ${year} LPS Vendas · Luanda, Angola
  </p>
</td></tr>

</table></td></tr></table></body></html>`;
}

/** Assunto «Empresa: Título» → etiqueta (empresa) + título; tira emojis de alerta do início. */
function splitSubject(subject: string): { eyebrow?: string; title: string; alert: boolean } {
  const alert = /^\s*(⚠|🚨|❗)/u.test(subject);
  const s = subject.replace(/^[^\p{L}\p{N}]+/u, '').trim() || 'LPS Vendas';
  const m = /^([^:]{2,60}):\s+(.+)$/.exec(s);
  return m ? { eyebrow: m[1].trim(), title: m[2].trim(), alert } : { title: s, alert };
}

/** Texto simples (como os serviços o escrevem) → e-mail HTML com o modelo da marca. */
export function textToEmailHtml(subject: string, text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  // Assinatura «— Empresa · LPS Vendas» no fim → assinatura do cartão.
  let signature: string | undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l) continue;
    if (/^[—–-]\s+\S/.test(l)) { signature = l.replace(/^[—–-]\s+/, ''); lines.splice(i, 1); }
    break;
  }
  const blocks: string[] = [];
  let firstButton = true;
  let hasCode = false;
  let details: Array<[string, string]> = [];
  const flushDetails = () => { if (details.length) { blocks.push(detailsTable(details)); details = []; } };
  for (const para of lines.join('\n').split(/\n{2,}/)) {
    const ls = para.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!ls.length) continue;
    const out: string[] = [];
    const flushText = () => {
      if (!out.length) return;
      const greet = blocks.length === 0 && /^ol[áa]\b/i.test(out[0]);
      blocks.push(`<p style="margin:0 0 16px${greet ? `;font-weight:700;color:${INK};font-size:16px` : ''}">${out.join('<br>')}</p>`);
      out.length = 0;
    };
    for (const l of ls) {
      // «Rótulo: https://…» ou só o URL → botão (o primeiro; os seguintes ficam como links).
      const m = /^(?:([^:]{2,60}):\s*)?(https?:\/\/\S+)$/.exec(l);
      if (m && firstButton) {
        firstButton = false;
        flushText(); flushDetails();
        const label = (m[1] ?? 'Abrir').replace(/\s*\(.*\)$/, '').trim();
        blocks.push(button(m[2], label && label.length <= 40 ? label : 'Abrir'));
        continue;
      }
      // «… código … é: 123456» → código em destaque.
      const c = /^(.*?c[óo]digo[^:]*?(?:é|:))\s*:?\s*([A-Z0-9]{4,10})\.?$/i.exec(l);
      if (c) {
        hasCode = true;
        flushText(); flushDetails();
        blocks.push(`<p style="margin:0">${linkify(escapeHtml(c[1].replace(/\s*(é|:)$/i, '')))}:</p>${codeBox(c[2])}`);
        continue;
      }
      // «Rótulo: valor» curto → tabela de detalhes.
      const d = /^([\p{L}][\p{L}\p{N} .º°/()-]{1,28}):\s+(.{1,200})$/u.exec(l);
      if (d && !/^https?:/i.test(d[2])) {
        flushText();
        details.push([d[1].trim(), d[2].trim()]);
        continue;
      }
      flushDetails();
      out.push(linkify(escapeHtml(l)));
    }
    flushText(); flushDetails();
  }
  const sub = splitSubject(subject);
  const kind: Kind = hasCode ? 'code' : sub.alert ? 'alert' : !firstButton ? 'notice' : 'info';
  const plain = text.replace(/\s+/g, ' ').trim();
  return renderEmail({ title: sub.title, eyebrow: sub.eyebrow, kind, contentHtml: blocks.join('\n'), preheader: plain.slice(0, 140), signature });
}

/** HTML já pronto (fragmento) → dentro do modelo; um documento completo passa como está. */
export function wrapHtmlFragment(subject: string, html: string): string {
  if (/<html[\s>]/i.test(html)) return html;
  // Os fragmentos antigos traziam o seu próprio <h2> de título — o modelo já mostra o título.
  const inner = html.replace(/^\s*(<div[^>]*>)?\s*<h2[^>]*>[\s\S]*?<\/h2>/i, '$1');
  const sub = splitSubject(subject);
  const kind: Kind = /c[óo]digo/i.test(subject) ? 'code' : sub.alert || /aviso|alerta/i.test(subject) ? 'alert' : /<a\s[^>]*href=/i.test(inner) ? 'notice' : 'info';
  return renderEmail({ title: sub.title, eyebrow: sub.eyebrow, kind, contentHtml: inner });
}

/** Versão texto de um HTML (para a parte text/plain do e-mail). */
export function htmlToText(html: string): string {
  return html
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
    .replace(/<(br|\/p|\/div|\/h\d|\/tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── Mensagens ricas (ex.: encomenda com os produtos) ─────────────────────────
export interface RichItem { name: string; code?: string | null; qty: number; unit: number; total: number; image?: string | null }
export interface RichDetails {
  /** Linhas «rótulo → valor» (cliente, telefone, entrega, pagamento…). */
  details?: Array<[string, string]>;
  /** Produtos, um por linha, com imagem, quantidade, preço unitário e total. */
  items?: RichItem[];
  /** Totais por baixo dos produtos (o último fica em destaque). */
  totals?: Array<[string, string]>;
}

/** 25000 → «25 000 Kz»; 1234.5 → «1 234,50 Kz» (espaço nos milhares também com 4 dígitos). */
export const kz = (v: number): string => {
  const x = Math.round(Number(v || 0) * 100) / 100;
  const [i, d] = Math.abs(x).toFixed(2).split('.');
  return `${x < 0 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}${d !== '00' ? `,${d}` : ''} Kz`;
};

function itemsTable(items: RichItem[], totals: Array<[string, string]>): string {
  const rows = items.map((it, i) => {
    const img = it.image && /^https:\/\//.test(it.image)
      ? `<img src="${escapeHtml(it.image)}" width="56" height="56" alt="" style="display:block;width:56px;height:56px;object-fit:cover;border-radius:10px;border:1px solid ${LINE}">`
      : `<div style="width:56px;height:56px;border-radius:10px;background:#eef2ff;border:1px solid #c7d2fe;text-align:center;font:800 20px/56px ${FONT};color:${BRAND}">${escapeHtml((it.name || '?').trim().charAt(0).toUpperCase())}</div>`;
    return `<tr>
<td width="68" style="padding:12px 0 12px 12px;${i ? `border-top:1px solid ${LINE};` : ''}vertical-align:top">${img}</td>
<td style="padding:12px 10px;${i ? `border-top:1px solid ${LINE};` : ''}vertical-align:top;font:14px/1.4 ${FONT};color:${INK}">
  <strong>${escapeHtml(it.name)}</strong>
  ${it.code ? `<br><span style="font:12px/1.5 ${FONT};color:${MUTED}">Ref. ${escapeHtml(it.code)}</span>` : ''}
  <br><span style="font:13px/1.5 ${FONT};color:${MUTED}">${it.qty} × ${escapeHtml(kz(it.unit))}</span>
</td>
<td align="right" style="padding:12px 14px 12px 0;${i ? `border-top:1px solid ${LINE};` : ''}vertical-align:top;white-space:nowrap;font:700 14px/1.4 ${FONT};color:${INK}">${escapeHtml(kz(it.total))}</td>
</tr>`;
  }).join('');
  const tot = totals.map(([k, v], i) => {
    const last = i === totals.length - 1;
    return `<tr><td colspan="2" align="right" style="padding:${i ? 4 : 12}px 10px ${last ? 14 : 4}px;${i ? '' : `border-top:2px solid ${LINE};`}font:${last ? `800 15px` : `13px`}/1.4 ${FONT};color:${last ? INK : MUTED}">${escapeHtml(k)}</td>
<td align="right" style="padding:${i ? 4 : 12}px 14px ${last ? 14 : 4}px 0;${i ? '' : `border-top:2px solid ${LINE};`}white-space:nowrap;font:${last ? `800 17px` : `600 13px`}/1.4 ${FONT};color:${last ? BRAND : INK}">${escapeHtml(v)}</td></tr>`;
  }).join('');
  return `<p style="margin:8px 0 8px;font:700 12px/1.4 ${FONT};letter-spacing:1px;text-transform:uppercase;color:${MUTED}">Produtos (${items.length})</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate">${rows}${tot}</table>`;
}

/** E-mail completo de uma notificação rica: saudação, texto, detalhes, produtos, totais e botão. */
export function richEmailHtml(p: {
  subject: string; greeting?: string; intro?: string; rich: RichDetails; link?: string; cta?: string; signature?: string;
}): string {
  const sub = splitSubject(p.subject);
  const parts: string[] = [];
  if (p.greeting) parts.push(`<p style="margin:0 0 14px;font-weight:700;color:${INK};font-size:16px">${escapeHtml(p.greeting)}</p>`);
  if (p.intro) parts.push(`<p style="margin:0 0 16px">${linkify(escapeHtml(p.intro)).replace(/\n/g, '<br>')}</p>`);
  if (p.rich.details?.length) parts.push(`<p style="margin:8px 0 8px;font:700 12px/1.4 ${FONT};letter-spacing:1px;text-transform:uppercase;color:${MUTED}">Detalhes</p>${detailsTable(p.rich.details)}`);
  if (p.rich.items?.length) parts.push(itemsTable(p.rich.items, p.rich.totals ?? []));
  else if (p.rich.totals?.length) parts.push(detailsTable(p.rich.totals));
  if (p.link) parts.push(button(p.link, p.cta || 'Ver no painel'));
  const pre = [p.intro, ...(p.rich.items ?? []).slice(0, 3).map((i) => `${i.qty}× ${i.name}`)].filter(Boolean).join(' · ');
  return renderEmail({ title: sub.title, eyebrow: sub.eyebrow, kind: sub.alert ? 'alert' : p.link ? 'notice' : 'info', contentHtml: parts.join('\n'), preheader: pre.slice(0, 140), signature: p.signature });
}

/** Resumo em texto (parte text/plain e WhatsApp): detalhes, até 8 produtos e o total. */
export function richText(rich: RichDetails, maxItems = 8): string {
  const out: string[] = [];
  for (const [k, v] of rich.details ?? []) out.push(`${k}: ${v}`);
  const items = rich.items ?? [];
  if (items.length) {
    out.push('', `Produtos (${items.length}):`);
    for (const it of items.slice(0, maxItems)) out.push(`• ${it.qty}× ${it.name} — ${kz(it.total)}`);
    if (items.length > maxItems) out.push(`• … e mais ${items.length - maxItems}`);
  }
  const t = rich.totals ?? [];
  if (t.length) out.push('', ...t.map(([k, v]) => `${k}: ${v}`));
  return out.join('\n').trim();
}
