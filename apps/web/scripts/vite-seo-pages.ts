/**
 * SEO do site público (lpsvendas.com.de) — gerado no build, sem servidor.
 *
 * O site é uma SPA: sem isto, o HTML servido só tinha «A carregar…». Este plugin:
 *  1. Mete no index.html um RESUMO ESTÁTICO da landing (H1, secções, FAQ),
 *     tirado dos MESMOS textos da landing (landingI18n.ts, português). Fica
 *     por baixo do ecrã de arranque (que é opaco e fixo) e o React substitui-o
 *     ao arrancar — é o mesmo conteúdo que o visitante vê, não «cloaking».
 *     Junta também os dados estruturados FAQPage.
 *  2. Gera `baixar.html` (servido em /baixar pelo Cloudflare Pages) com título,
 *     descrição, canonical e H1 próprios.
 *  3. Gera `404.html`: com ele, o Cloudflare Pages deixa de responder 200 com a
 *     landing a qualquer caminho inventado (soft 404) e responde 404 a sério.
 *     O sistema só usa «/» (com ?parâmetros) e «/baixar», por isso é seguro.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { dict } from '../src/pages/landingI18n';

const ORIGIN = 'https://lpsvendas.com.de';
const SHELL_START = '<!--seo-shell-->';
const SHELL_END = '<!--/seo-shell-->';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const li = (xs: string[]) => `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
const BOX = 'max-width:960px;margin:0 auto;padding:24px 16px;font:16px/1.6 system-ui,sans-serif;color:#16202c;background:#fff';
const NAV = `<nav><a href="/">LPS Vendas</a> · <a href="/baixar">Baixar aplicativos</a> · <a href="https://caixa.lpsvendas.com.de">Caixa (POS)</a> · <a href="https://loja.lpsvendas.com.de">Loja online</a></nav>`;

function landingShell(): string {
  const t = dict('pt');
  return `${SHELL_START}<main style="${BOX}">${NAV}
<h1>${esc(t.heroA)} ${esc(t.heroB)}</h1><p>${esc(t.heroSub)}</p>
<h2>${esc(t.tabsTitle)}</h2>
<h3>${esc(t.tabFatT)}</h3>${li(t.tabFat)}
<h3>${esc(t.tabRetT)}</h3>${li(t.tabRet)}
<h3>${esc(t.tabRestT)}</h3>${li(t.tabRest)}
<h2>${esc(t.statsTitle)}</h2><p>${esc(t.statsText)}</p>
<h2>${esc(t.whyEyebrow)}</h2>
${[[t.why1T, t.why1], [t.why2T, t.why2], [t.why3T, t.why3], [t.why4T, t.why4]].map(([h, p]) => `<h3>${esc(h)}</h3><p>${esc(p)}</p>`).join('')}
<h2>${esc(t.faqTitle)}</h2>
${t.faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<h2>${esc(t.aboutTitle)}</h2><p>${esc(t.about)}</p>
</main>${SHELL_END}`;
}

function faqJsonLd(): string {
  const t = dict('pt');
  const data = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: t.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  };
  // `<` escapado: nenhum texto consegue fechar o <script>.
  return `<script type="application/ld+json" id="seo-faq">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

const BAIXAR_TITLE = 'Baixar — LPS Vendas';
const BAIXAR_DESC = 'Descarregue o LPS Vendas para Windows (10/11, 7 e 8, 32 e 64 bits) e Android, e as apps LPS Loja e LPS Kwanza. Página oficial, com atualizações automáticas.';
const baixarShell = `${SHELL_START}<main style="${BOX}">${NAV}
<h1>Baixar aplicativos LPS Vendas</h1><p>${esc(BAIXAR_DESC)}</p>
<h2>LPS Vendas para Windows</h2><p>Instalador para Windows 10 e 11 (64 bits) e edição para Windows 7 e 8 (32 e 64 bits). A caixa funciona mesmo sem internet.</p>
<h2>LPS Vendas para Android</h2><p>Gestão e caixa no telemóvel ou tablet Android.</p>
<h2>LPS Loja e LPS Kwanza</h2><p>A loja online do seu negócio e o marketplace LPS Kwanza, para Android e Windows.</p>
</main>${SHELL_END}`;

const PAGE_404 = `<!doctype html>
<html lang="pt">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>Página não encontrada — LPS Vendas</title>
<link rel="icon" href="/favicon.ico?v=3" />
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #fff; font: 16px/1.6 system-ui, sans-serif; padding: 16px; box-sizing: border-box; }
  main { max-width: 420px; text-align: center; }
  img { width: 96px; height: auto; }
  h1 { font-size: 26px; margin: 16px 0 8px; }
  p { color: #c7cde0; margin: 0 0 24px; }
  a { display: inline-block; background: #2430e8; color: #fff; text-decoration: none; padding: 12px 22px; border-radius: 10px; font-weight: 700; margin: 4px; }
  a.sec { background: transparent; border: 1px solid #3b4566; }
</style>
</head>
<body>
<main>
  <img src="/logo.png" alt="LPS Vendas" />
  <h1>Página não encontrada</h1>
  <p>O endereço que abriu não existe ou foi mudado.</p>
  <a href="/">Ir para o início</a>
  <a class="sec" href="/baixar">Baixar aplicativos</a>
</main>
</body>
</html>
`;

export function seoPages(): Plugin {
  let outDir = '';
  return {
    name: 'lps-seo-pages',
    apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!/[\\/]index\.html$/.test(ctx.filename)) return html; // design.html / ds.html ficam como estão
        return html
          .replace('</head>', `    ${faqJsonLd()}\n  </head>`)
          .replace(/(<div id="root">[\s\S]*?<\/style>)(<\/div>)/, `$1${landingShell()}$2`);
      },
    },
    closeBundle() {
      // Se a compilação falhou antes, o index.html não existe: não esconder o erro verdadeiro.
      if (!existsSync(resolve(outDir, 'index.html'))) return;
      const index = readFileSync(resolve(outDir, 'index.html'), 'utf8');
      if (!index.includes(SHELL_START)) throw new Error('[seo] resumo estático em falta no index.html');
      const baixar = index
        .replace(/<title>[^<]*<\/title>/, `<title>${BAIXAR_TITLE}</title>`)
        .replace(/(<meta name="description" content=")[^"]*/, `$1${esc(BAIXAR_DESC)}`)
        .replace(/(<meta property="og:title" content=")[^"]*/, `$1${BAIXAR_TITLE}`)
        .replace(/(<meta property="og:description" content=")[^"]*/, `$1${esc(BAIXAR_DESC)}`)
        .replace(/(<meta property="og:url" content=")[^"]*/, `$1${ORIGIN}/baixar`)
        .replace(/(<meta name="twitter:title" content=")[^"]*/, `$1${BAIXAR_TITLE}`)
        .replace(/(<link rel="canonical" href=")[^"]*/, `$1${ORIGIN}/baixar`)
        .replace(/<script type="application\/ld\+json" id="seo-faq">[\s\S]*?<\/script>\s*/, '')
        .replace(new RegExp(`${SHELL_START}[\\s\\S]*?${SHELL_END}`), baixarShell);
      writeFileSync(resolve(outDir, 'baixar.html'), baixar);
      writeFileSync(resolve(outDir, '404.html'), PAGE_404);
    },
  };
}
