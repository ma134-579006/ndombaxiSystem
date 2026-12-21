/**
 * Imagens dos INSTALADORES Windows (NSIS): painel lateral das páginas de boas-vindas e
 * de fim (164×314) e cabeçalho das restantes páginas (150×57), para o LPS Vendas e o
 * LPS Kwanza. O NSIS só aceita BMP de 24 bits nestes tamanhos exatos.
 *
 * Desenha cada imagem em HTML, fotografa-a com o Chrome sem janela (tamanho exato) e
 * converte para BMP. Os BMP ficam em installer/art/ e entram no Git (a build na nuvem
 * não precisa do Chrome).
 *
 *   node apps/desktop/scripts/gen-installer-art.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '..', '..');
const OUT = path.join(desktop, 'installer', 'art');
fs.mkdirSync(OUT, { recursive: true });

function loadJimp() {
  try { return require('jimp-compact'); } catch { /* layout do pnpm */ }
  const store = path.join(repo, 'node_modules', '.pnpm');
  const dir = fs.readdirSync(store).find((d) => d.startsWith('jimp-compact@'));
  return require(path.join(store, dir, 'node_modules', 'jimp-compact'));
}
const Jimp = loadJimp();

const CHROME = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p));
if (!CHROME) throw new Error('Chrome não encontrado (defina CHROME=caminho).');

const dataUrl = (f) => `data:image/${f.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${fs.readFileSync(f).toString('base64')}`;
const FONT = `'Segoe UI', 'Segoe UI Variable', Roboto, Arial, sans-serif`;

const PRODUCTS = {
  vendas: {
    name: 'LPS Vendas',
    tag: 'Gestão · Caixa · Faturação',
    points: ['Faturação certificada AGT', 'Vende sem internet', 'Cópias de segurança'],
    logo: dataUrl(path.join(repo, 'brand', 'lps-vendas-mark.png')),
    logoCss: 'width:132px;height:132px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,0,0,.45))',
    headLogo: dataUrl(path.join(repo, 'apps', 'web', 'public', 'app-icon.png')),
    grad: 'linear-gradient(168deg,#070b22 0%,#101a6b 52%,#2430e8 100%)',
    glow: '#4f6bff',
  },
  kwanza: {
    name: 'LPS Kwanza',
    tag: 'Marketplace de associados',
    points: ['Compre sem criar conta', 'Ganhe a vender', 'Pagamento seguro'],
    logo: dataUrl(path.join(repo, 'apps', 'web', 'public', 'logo-kwanza.svg')),
    logoCss: 'width:84px;height:84px;border-radius:20px;box-shadow:0 10px 24px rgba(2,6,23,.5);margin:24px 0 18px',
    headLogo: dataUrl(path.join(repo, 'apps', 'web', 'public', 'logo-kwanza.svg')),
    grad: 'linear-gradient(168deg,#06102e 0%,#14208f 55%,#3b5bff 100%)',
    glow: '#6f86ff',
  },
};

const CHECK = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#86efac" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.2 4.2L19 7"/></svg>`;

const sidebar = (p) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:164px;height:314px;overflow:hidden}
body{font-family:${FONT};background:${p.grad};color:#fff;position:relative;-webkit-font-smoothing:antialiased}
.dots{position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.09) 1px,transparent 1.2px);background-size:12px 12px}
.glow{position:absolute;left:-40px;top:-30px;width:240px;height:240px;border-radius:50%;background:radial-gradient(circle,${p.glow}66 0%,transparent 65%)}
.wrap{position:relative;display:flex;flex-direction:column;align-items:center;text-align:center;height:100%;padding:0 12px;box-sizing:border-box}
img{display:block}
h1{margin:0;font-size:21px;font-weight:800;letter-spacing:-.4px;line-height:1.1}
.tag{margin-top:5px;font-size:10.5px;color:#c7d2fe;letter-spacing:.2px}
hr{width:34px;border:0;height:2px;border-radius:2px;background:rgba(255,255,255,.35);margin:14px auto 12px}
ul{list-style:none;margin:0;padding:0;text-align:left;font-size:10.5px;line-height:1.25;color:#e0e7ff}
li{display:flex;gap:6px;align-items:center;margin:0 0 7px}
.foot{margin-top:auto;margin-bottom:12px;font-size:9.5px;color:#a5b4fc;letter-spacing:.3px}
</style></head><body><div class="dots"></div><div class="glow"></div><div class="wrap">
<img src="${p.logo}" style="${p.logoCss}" alt="">
<h1>${p.name}</h1><div class="tag">${p.tag}</div><hr>
<ul>${p.points.map((x) => `<li>${CHECK}<span>${x}</span></li>`).join('')}</ul>
<div class="foot">lpsvendas.com.de</div>
</div></body></html>`;

const header = (p) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:150px;height:57px;overflow:hidden;background:#fff}
body{font-family:${FONT};display:flex;align-items:center;gap:8px;padding-left:10px;box-sizing:border-box;-webkit-font-smoothing:antialiased}
img{width:34px;height:34px;border-radius:8px;object-fit:cover}
b{font-size:14.5px;font-weight:800;color:#0f172a;letter-spacing:-.2px;line-height:1.05}
small{display:block;font-size:9.5px;font-weight:600;color:#4353ff;letter-spacing:.3px}
</style></head><body><img src="${p.headLogo}" alt=""><div><b>${p.name}</b><small>INSTALAÇÃO</small></div></body></html>`;

/** BMP clássico de 24 bits, linhas de baixo para cima (o formato que o NSIS lê sempre bem). */
function bmp24({ width: w, height: h, data }) {
  const row = Math.ceil((w * 3) / 4) * 4;
  const buf = Buffer.alloc(54 + row * h);
  buf.write('BM', 0); buf.writeUInt32LE(buf.length, 2); buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14); buf.writeInt32LE(w, 18); buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26); buf.writeUInt16LE(24, 28); buf.writeUInt32LE(row * h, 34);
  buf.writeInt32LE(2835, 38); buf.writeInt32LE(2835, 42);
  for (let y = 0; y < h; y++) {
    const o = 54 + (h - 1 - y) * row;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4; const a = data[i + 3] / 255;
      const mix = (c) => Math.round(c * a + 255 * (1 - a));
      buf[o + x * 3] = mix(data[i + 2]); buf[o + x * 3 + 1] = mix(data[i + 1]); buf[o + x * 3 + 2] = mix(data[i]);
    }
  }
  return buf;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lps-art-'));
async function shoot(html, w, h, out) {
  const f = path.join(tmp, `${path.basename(out, '.bmp')}.html`);
  const png = path.join(tmp, `${path.basename(out, '.bmp')}.png`);
  fs.writeFileSync(f, html);
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    `--user-data-dir=${path.join(tmp, 'prof')}`, `--screenshot=${png}`, `--window-size=${w},${h}`, pathToFileURL(f).href], { stdio: 'ignore', timeout: 90_000 });
  const img = await Jimp.read(png);
  if (img.bitmap.width !== w || img.bitmap.height !== h) img.resize(w, h);
  fs.writeFileSync(out, bmp24(img.bitmap));
  fs.copyFileSync(png, out.replace(/\.bmp$/, '.png')); // pré-visualização
  console.log('ok', path.relative(repo, out));
}

// `node … kwanza` refaz só as desse produto.
for (const [id, p] of Object.entries(PRODUCTS).filter(([k]) => !process.argv[2] || k === process.argv[2])) {
  await shoot(sidebar(p), 164, 314, path.join(OUT, `${id}-sidebar.bmp`));
  await shoot(header(p), 150, 57, path.join(OUT, `${id}-header.bmp`));
}
fs.rmSync(tmp, { recursive: true, force: true });
