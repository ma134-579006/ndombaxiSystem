/**
 * LPS Kwanza para Windows — janela própria do marketplace de associados.
 *
 * Abre https://loja.lpsvendas.com.de/kwanza com o contrato das apps instaladas
 * (?app=kwanza&appOs=windows&appVersion=x.y.z): a página verifica a versão oficial
 * publicada e, se esta app for mais antiga, bloqueia com "Atualização obrigatória"
 * (a mesma regra do LPS Vendas). Sem rede mostra um ecrã para tentar de novo.
 * Ligações de fora (WhatsApp, lojas, comprovativos) abrem no navegador do sistema.
 */
const { app, BrowserWindow, Menu, shell, nativeTheme, ipcMain, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
// Descarga que retoma onde parou e instalação acompanhada até a app reabrir: as mesmas do LPS Vendas (src/main/instalador.ts).
const { apaga, descarrega, launchInstaller, nota, pastaAtualizacao, sha256File } = require('../dist/main/instalador.js');

const ORIGIN = 'https://loja.lpsvendas.com.de';
const START = `${ORIGIN}/kwanza?app=kwanza&appOs=windows&appVersion=${app.getVersion()}`;

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

const offlinePage = () => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>LPS Kwanza</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;font-family:Segoe UI,system-ui,sans-serif;background:#f4f6fb;color:#0f1729}
main{text-align:center;padding:24px}h1{font-size:22px;margin:16px 0 6px}p{color:#5a6679;margin:0 0 20px}
button{border:0;border-radius:10px;padding:12px 22px;font-size:15px;font-weight:700;color:#fff;background:linear-gradient(135deg,#2f3dff,#121a8f);cursor:pointer;transition:transform .2s}
button:hover{transform:translateY(-2px)}</style></head><body><main>
<svg width="72" height="72" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#fff"/><path d="M12 9.5h6.4v29H12z" fill="#0b2a6f"/><path d="M19.4 24.6C24 23.4 28.6 18 29.6 9.5h7.1c-.8 9.6-5.6 16.2-12.1 18.6z" fill="#0b2a6f"/><path d="M22.2 27.2c5.2-.5 10 2.6 14.8 11.3h-7.6c-2.8-5.2-5.5-7.7-9.2-8.4z" fill="#f0a500"/></svg>
<h1>Sem ligação à internet</h1><p>Verifique a ligação e tente de novo.</p>
<button onclick="location.href='${START}'">Tentar de novo</button></main></body></html>`)}`;

function createWindow() {
  nativeTheme.themeSource = 'light';
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 560,
    title: 'LPS Kwanza', backgroundColor: '#ffffff', show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Navegação dentro da janela só no marketplace; o resto vai para o navegador.
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('data:') || url.startsWith(`${ORIGIN}/kwanza`)) return;
    e.preventDefault();
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
  });
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3 && !String(url).startsWith('data:')) void win.loadURL(offlinePage());
  });
  void win.loadURL(START);
}

// ── ATUALIZAÇÃO AUTOMÁTICA (regra permanente) ────────────────────────────────
// A página pede; AQUI é que se confirma a versão publicada e o instalador
// oficial (releases do GitHub do projeto), se descarrega com progresso, se corre
// o instalador em silêncio e a app reabre na versão nova.
const APIS = ['https://api-production-eb240263.up.railway.app', 'https://ndombaxi-api-bwwr.onrender.com'];
const OFFICIAL = 'https://github.com/ma134-579006/ndombaxiSystem/releases/download/';
let installing = false;

function cmpVer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

async function latestRelease() {
  for (const base of APIS) {
    try {
      const r = await net.fetch(`${base}/downloads/latest?platform=windows-kwanza`, { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch { /* tenta o seguinte */ }
  }
  return null;
}

ipcMain.handle('kwanza:update-install', async (e) => {
  // Origem EXATA: só o marketplace oficial (/kwanza ou /kwanza/...).
  let from = null;
  try { from = new URL(String(e.senderFrame?.url || '')); } catch { from = null; }
  if (!from || from.origin !== ORIGIN || !(from.pathname === '/kwanza' || from.pathname.startsWith('/kwanza/'))) {
    return { ok: false, error: 'Origem não autorizada' };
  }
  if (installing) return { ok: false, error: 'A atualização já está em curso' };
  installing = true;
  let closing = false;
  const onProgress = (p) => { if (!e.sender.isDestroyed()) e.sender.send('kwanza:update-progress', p); };
  try {
    const rel = await latestRelease();
    const url = rel && rel.downloadUrl;
    if (!rel || rel.platform !== 'windows-kwanza' || cmpVer(app.getVersion(), rel.version) >= 0) return { ok: false, error: 'Já está na versão mais recente' };
    if (rel.mandatory === false || (rel.channel && rel.channel !== 'production')) return { ok: false, error: 'Versão não destinada a esta instalação' };
    if (typeof url !== 'string' || !url.startsWith(OFFICIAL) || !/\.exe$/i.test(url) || url.includes('..')) return { ok: false, error: 'Sem instalador oficial publicado' };
    // Sem hash publicado não se instala sozinho (falha FECHADA).
    if (typeof rel.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(rel.sha256)) return { ok: false, error: 'A versão publicada ainda não tem verificação (SHA-256)' };
    const sha = rel.sha256.toLowerCase(); const versao = String(rel.version).replace(/[^\d.]/g, '');
    const dir = pastaAtualizacao();
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `Atualizacao-${versao}-${sha.slice(0, 8)}.exe`);
    for (const f of fs.readdirSync(dir)) if (!path.join(dir, f).startsWith(dest)) apaga(path.join(dir, f));
    nota(`versão ${versao} publicada`);
    await descarrega(url, dest, sha, Number(rel.fileSize) || 0, onProgress);
    if (await sha256File(dest) !== sha) { apaga(dest); return { ok: false, error: 'O ficheiro foi alterado depois de descarregado' }; }
    onProgress({ received: rel.fileSize || 1, total: rel.fileSize || 1 });
    // Só fecha depois de o acompanhante dar sinal: antes, num PC lento, a app fechava e não abria mais nada.
    await launchInstaller(dest, versao);
    closing = true;
    setTimeout(() => app.quit(), 400);
    // O instalador só arranca quando esta app fecha: nada a pode segurar aberta.
    setTimeout(() => app.exit(0), 10000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Falha ao atualizar' };
  } finally {
    // Com o instalador entregue, um segundo pedido apagava o ficheiro que ia ser instalado.
    if (!closing) installing = false;
  }
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
