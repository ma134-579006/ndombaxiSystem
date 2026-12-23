/**
 * INSTALAR O LPS KWANZA E A LOJA — em motores de navegador VERDADEIROS, novos e antigos (não a imitar o
 * nome): a página abre sem rebentar, o botão «Instalar» responde ao primeiro toque, a janela ou a seta
 * cabem no ecrã, fecham, e a página continua viva. Um iPhone com iOS 14 usa o WebKit 14.
 *
 * Uso: node qa/instalar-antigos.mjs <site> <pasta do playwright-core> <webkit|chromium|firefox> [executável] [rótulo]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [SITE = 'http://localhost:5175', PW, MOTOR = 'webkit', EXE = '', ROTULO = MOTOR] = process.argv.slice(2);
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(SITE)) throw new Error('Só local.');
const pw = createRequire(path.join(PW, 'package.json'))('playwright-core');
const OUT = path.resolve('qa/out/instalar'); fs.mkdirSync(OUT, { recursive: true });
const IPH = (os, v) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Mobile/15E148 Safari/604.1`;
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 14_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.0 Mobile/15E148 Safari/604.1';
const MAC = (v) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Safari/605.1.15`;
const AND = (v, c) => `Mozilla/5.0 (Linux; Android ${v}; SM-A105F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${c}.0.0.0 Mobile Safari/537.36`;
const antigo = !!EXE;
const APARELHOS = {
  webkit: antigo ? [['iPhone SE iOS 14', 320, 568, IPH('14_2', '14.0'), 1], ['iPhone 11 iOS 14', 414, 896, IPH('14_2', '14.0'), 1], ['iPad iOS 14', 768, 1024, IPAD, 1], ['Mac Safari 14', 1366, 768, MAC('14.0'), 0]]
    : [['iPhone 15 iOS 17', 393, 852, IPH('17_5', '17.5'), 1], ['iPhone 17 iOS 26', 402, 874, IPH('18_6', '26.0'), 1], ['Mac Safari 18', 1440, 900, MAC('18.0'), 0]],
  chromium: antigo ? [['Android antigo', 360, 640, AND('7.0', 93), 1], ['Windows Chrome antigo', 1024, 768, 'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/93.0.4530.0 Safari/537.36', 0]] : [['Android novo', 412, 915, AND('15', 140), 1]],
  firefox: antigo ? [['Windows Firefox antigo', 1024, 768, undefined, 0]] : [['Windows Firefox', 1366, 768, undefined, 0]],
}[MOTOR];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let maus = 0; const linhas = [];
const prova = (ok, t, ev = '') => { if (!ok) maus++; const l = `${ok ? 'OK  ' : 'ERRO'} ${ROTULO} · ${t}${ev ? ` — ${ev}` : ''}`; linhas.push(l); console.log(l); };

const b = await pw[MOTOR].launch(EXE ? { executablePath: EXE } : {});
async function aparelho([nome, w, h, ua, toque]) {
  for (const [app, url] of [['Kwanza', '/kwanza'], ['Loja', '/']]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: !!toque && MOTOR !== 'firefox', ...(ua ? { userAgent: ua } : {}) });
    // Nada sai para a produção; o WebKit conta um pedido recusado como erro da página, e isso não é uma falha.
    await ctx.route(/onrender\.com|railway\.app|lpsvendas\.com|googleapis|gstatic/, (r) => r.abort());
    const pg = await ctx.newPage(); const erros = []; pg.on('pageerror', (e) => { if (!/access control checks|Load failed|Failed to fetch|NetworkError|^\/[\w-]+(\.[\w-]+)+\//i.test(e.message)) erros.push(String(e.message).split('\n')[0]); });
    const id = `${nome} · ${app}`;
    try {
      await pg.goto(SITE + url, { waitUntil: 'load' });
      const botao = `[...document.querySelectorAll('button')].find((b)=>/instalar|baixar/i.test((b.getAttribute('aria-label')||'')+b.textContent)&&b.offsetParent&&!b.closest('dialog'))`;
      const tem = await pg.waitForFunction(`!!(${botao})`, null, { timeout: 25_000 }).then(() => true, () => false);
      prova(tem && !erros.length, `${id}: abre e tem o botão Instalar`, tem ? erros[0] : `${erros[0] ?? ''} «${(await pg.evaluate('document.body.innerText')).slice(0, 90).replace(/\s+/g, ' ')}»`);
      if (!tem) continue;
      prova(await pg.evaluate(`[...document.querySelectorAll('dialog')].every((d)=>d.hasAttribute('open')||getComputedStyle(d).display==='none')`), `${id}: janelas fechadas não aparecem no meio da página`);
      await pg.evaluate(`(${botao}).click()`);
      const VISTO = `(()=>{const e=document.querySelector('.kap-point-card')||document.querySelector('dialog.kap[open]');if(!e)return null;const r=e.getBoundingClientRect();return {t:e.innerText,cabe:r.width>150&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,r:[r.left,r.top,r.right,r.bottom].map(Math.round)}})()`;
      // 1.º: responde logo ao toque. 2.º: se o navegador não abrir a janela dele em ~20 s (aqui, sem ecrã, nunca abre), há sempre saída.
      let v = null; for (let i = 0; i < 10 && !v; i++) { await wait(150); v = await pg.evaluate(VISTO); }
      prova(!!v, `${id}: responde logo ao 1.º toque`, v ? v.t.replace(/\s+/g, ' ').slice(0, 130) : 'nada'); prova(!!v?.cabe, `${id}: a espera cabe no ecrã`, JSON.stringify(v?.r));
      const livre = async () => { for (let i = 0; i < 60 && !(v && !/A abrir|A preparar/.test(v.t)); i++) { await wait(500); v = await pg.evaluate(VISTO); } };
      await livre();
      // Chrome antigos: ao fim de 10 s pedem mais um toque («Continuar»); se nem assim autorizarem, aparecem os passos.
      if (/Falta só mais um toque/.test(v?.t ?? '')) { prova(!!v.cabe, `${id}: «Continuar» cabe no ecrã`, JSON.stringify(v.r)); await pg.evaluate(`[...document.querySelectorAll('dialog.kap[open] button')].find((b)=>/^Continuar/.test(b.textContent)).click()`); await wait(300); v = await pg.evaluate(VISTO); await livre(); }
      prova(!!v && /adicionar|instalar|chrome|edge/i.test(v.t), `${id}: nunca fica preso à espera: acaba por mostrar como instalar`, v ? v.t.replace(/\s+/g, ' ').slice(0, 130) : 'nada');
      prova(!!v?.cabe, `${id}: cabe no ecrã`, JSON.stringify(v?.r));
      await pg.screenshot({ path: path.join(OUT, `${ROTULO}-${nome}-${app}.png`.replace(/\s+/g, '_')) }).catch(() => undefined);
      await pg.evaluate(`(document.querySelector('.kap-point')||document.querySelector('dialog.kap[open] .kap-x')).click()`); await wait(500);
      prova(!(await pg.evaluate(VISTO)) && new URL(pg.url()).search === '' && (await pg.evaluate('document.body.innerText.length')) > 60 && !erros.length, `${id}: fecha e a página continua`, erros[0] ?? '');
      // Janela grande (?instalar=1, como vem da página de transferências): abre, e o Esc fecha-a.
      await pg.goto(`${SITE}${url}?instalar=1`, { waitUntil: 'load' }); v = null; for (let i = 0; i < 40 && !v; i++) { await wait(250); v = await pg.evaluate(VISTO); }
      prova(!!v?.cabe && !erros.length, `${id}: a ligação «Instalar» abre sozinha`, erros[0] ?? '');
    } catch (e) { prova(false, `${id}`, String(e.message).split('\n')[0]); }
    await ctx.close();
  }
}
await Promise.all(APARELHOS.map(aparelho));
await b.close().catch(() => undefined);
fs.writeFileSync(path.join(OUT, `${ROTULO.replace(/\s+/g, '_')}.txt`), linhas.join('\n'));
console.log(maus ? `${maus} falha(s) de ${linhas.length}` : `TUDO CERTO (${linhas.length})`); process.exit(maus ? 1 : 0);
