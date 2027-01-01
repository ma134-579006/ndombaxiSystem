/**
 * Cenas do iPhone com iOS 12, 13 e 14, desenhadas (antigo.html) por cima da página verdadeira. A última cena fica vazia de propósito:
 * gerar.mjs põe lá a app publicada. Uso: node qa/videoaula/antigo.mjs <vendas|caixa> <iphone-12-safari> <pasta>
 */
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { abrirChrome } from '../visual/chrome.mjs'; import { APPS } from './roteiro.mjs';
const AQUI = path.dirname(fileURLToPath(import.meta.url)); const [, , app, id, OUT] = process.argv; const A = APPS[app], v = Number(id.split('-')[1]); const [W, H] = v < 13 ? [375, 667] : [414, 896];
fs.mkdirSync(OUT, { recursive: true }); const c = await abrirChrome(); const foto = async (p, f) => { let r; for (let i = 0; i < 5 && !(r = await p.s('Page.captureScreenshot', { format: 'png' }))?.result?.data; i++) await new Promise((x) => setTimeout(x, 800)); if (!r?.result?.data) throw new Error(`sem fotografia ${f}: ${JSON.stringify(r).slice(0, 200)}`); fs.writeFileSync(path.join(OUT, f), Buffer.from(r.result.data, 'base64')); };
const UA = `Mozilla/5.0 (iPhone; CPU iPhone OS ${v}_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v}.1 Mobile/15E148 Safari/604.1`; const alto = H - (H > 800 ? 44 + 50 + 83 : 20 + 50 + 44);
const s = await c.pagina({ w: W, h: alto, movel: true, inicio: `Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(UA)}});Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});` }); await s.s('Network.setUserAgentOverride', { userAgent: UA, platform: 'iPhone', acceptLanguage: 'pt-PT' }); await s.s('Emulation.setDeviceMetricsOverride', { width: W, height: alto, deviceScaleFactor: 3, mobile: true });
await s.ir(process.env.SITE_LOCAL ?? A.site); if (await s.esperar(A.pronto, 60000) === null) throw new Error('o site não abriu'); await new Promise((r) => setTimeout(r, 4000)); await foto(s, 'site.png'); await s.fechar();
const srv = http.createServer((q, r) => { const u = q.url.split('?')[0]; const f = u === '/site.png' ? path.join(OUT, 'site.png') : u === '/icone.png' ? path.join(AQUI, '../../apps', A.publico, 'public', A.icone) : path.join(AQUI, u); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'image/png' }); r.end(fs.readFileSync(f)); }); await new Promise((r) => srv.listen(0, r));
const cenas = [];
for (const cena of ['1-site', '3-folha', '4-lista', '5-nome', '6-ecra']) {
  const p = await c.pagina({ w: W, h: H }); await p.s('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 3, mobile: false });
  await p.ir(`http://localhost:${srv.address().port}/antigo.html?${new URLSearchParams({ w: W, h: H, v, cena, nome: A.nome, site: new URL(A.site).host, foto: '/site.png', icone: '/icone.png' })}`); if (await p.esperar('window.pronto', 15000) === null) throw new Error(`${cena} não desenhou`); await new Promise((r) => setTimeout(r, 300)); await foto(p, `${cena}.png`);
  const alvo = await p.ev('window.alvo'); cenas.push({ nome: cena, ecra: [W, H], ...(alvo ? { alvo } : {}) }); await p.fechar();
}
{ const p = await c.pagina({ w: W, h: H }); await p.ir('data:text/html,<body style="background:white">.</body>'); await new Promise((r) => setTimeout(r, 500)); await foto(p, '7-app.png'); /* about:blank não se deixa fotografar */ await p.fechar(); cenas.push({ nome: '7-app', ecra: [W, H], vazia: true }); }
fs.rmSync(path.join(OUT, 'site.png')); fs.writeFileSync(path.join(OUT, 'cenas.json'), JSON.stringify(cenas, null, 1)); console.log(app, id, cenas.map((x) => x.nome).join(' ')); await c.fechar(); srv.close(); process.exit(0);
