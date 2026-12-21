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
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const ORIGIN = 'https://loja.lpsvendas.com.de';
const START = `${ORIGIN}/kwanza?app=kwanza&appOs=windows&appVersion=${app.getVersion()}`;

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

const offlinePage = () => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html lang="pt"><head><meta charset="utf-8"><title>LPS Kwanza</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;font-family:Segoe UI,system-ui,sans-serif;background:#f4f6fb;color:#0f1729}
main{text-align:center;padding:24px}h1{font-size:22px;margin:16px 0 6px}p{color:#5a6679;margin:0 0 20px}
button{border:0;border-radius:10px;padding:12px 22px;font-size:15px;font-weight:700;color:#fff;background:linear-gradient(135deg,#2f3dff,#121a8f);cursor:pointer;transition:transform .2s}
button:hover{transform:translateY(-2px)}</style></head><body><main>
<svg width="72" height="72" viewBox="0 0 40 40"><rect width="40" height="40" rx="9" fill="#1f29d6"/><path d="M6.5 11.5h4l3.2 12.6a2 2 0 0 0 2 1.5h10.4a2 2 0 0 0 2-1.5l2.3-8.6H11.6" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16.4" cy="30.6" r="2.3" fill="#fff"/><circle cx="26" cy="30.6" r="2.3" fill="#fff"/></svg>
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

function download(url, dest, expected, onProgress) {
  return new Promise((resolve, reject) => {
    let settled = false; let idle = null;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(dest);
    // Redirecionamentos só para https do GitHub (releases → servidor de ficheiros).
    const req = net.request({ url, method: 'GET', redirect: 'manual' });
    req.on('redirect', (_status, _method, to) => {
      let ok = false;
      try { const u = new URL(to); ok = u.protocol === 'https:' && /(^|\.)(github\.com|githubusercontent\.com)$/i.test(u.hostname); } catch { ok = false; }
      if (ok) req.followRedirect(); else fail(new Error('Redirecionamento não oficial'));
    });
    const fail = (e) => {
      if (settled) return; settled = true;
      if (idle) clearTimeout(idle);
      try { req.abort(); } catch { /* já terminou */ }
      out.destroy(); reject(e);
    };
    const bump = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => fail(new Error('Ligação parada (60 s sem dados)')), 60000); };
    out.on('error', fail);
    bump();
    req.on('response', (res) => {
      if (res.statusCode !== 200) { fail(new Error(`HTTP ${res.statusCode}`)); return; }
      const h = Number([].concat(res.headers['content-length'] || [])[0]);
      const total = h > 0 ? h : expected;
      let received = 0; let last = 0;
      res.on('data', (c) => {
        bump(); received += c.length; hash.update(c);
        if (!out.write(c)) { res.pause(); out.once('drain', () => res.resume()); }
        const now = Date.now();
        if (now - last > 120) { last = now; onProgress({ received, total }); }
      });
      res.on('aborted', () => fail(new Error('Ligação interrompida')));
      res.on('error', fail);
      res.on('end', () => {
        if (settled) return;
        if (idle) clearTimeout(idle);
        out.end(() => {
          if (settled) return; settled = true;
          onProgress({ received, total: total || received });
          if (total > 0 && received !== total) reject(new Error('Download incompleto')); else resolve(hash.digest('hex'));
        });
      });
    });
    req.on('error', fail);
    req.end();
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// Mesma cadeia do LPS Vendas (src/main/updater.ts), já medida no Windows.
// Em silêncio (/S) só se via o cursor a processar; e o instalador, filho desta
// app, podia ser fechado com ela. Agora: espera que a app feche → instala no
// perfil do utilizador COM A BARRA À VISTA (--updated salta as páginas) → reabre.
const q = (s) => '"' + s + '"';
const sys = (exe) => '"%SystemRoot%\\System32\\' + exe + '"';

/** O executável que a atualização deixa instalado (no perfil do utilizador). */
function exeDepoisDeAtualizar() {
  const exe = app.getPath('exe');
  const la = process.env.LOCALAPPDATA;
  if (!la || exe.toLowerCase().startsWith(path.resolve(la).toLowerCase() + path.sep)) return exe;
  return path.join(la, 'Programs', path.basename(path.dirname(exe)), path.basename(exe));
}

function launchInstaller(file) {
  const novo = exeDepoisDeAtualizar();
  const atual = app.getPath('exe');
  const espera = '(for /l %i in (1,1,30) do (' + sys('tasklist.exe') + ' /fi "PID eq ' + process.pid + '" | '
    + sys('find.exe') + ' "' + process.pid + '" >nul && ' + sys('PING.EXE') + ' -n 2 127.0.0.1 >nul))';
  const linha = espera + ' & start "" /wait ' + q(file) + ' /currentuser --updated'
    + ' & if exist ' + q(novo) + ' (start "" ' + q(novo) + ') else (start "" ' + q(atual) + ')';
  return new Promise((resolve, reject) => {
    try {
      // Dois cmd: o segundo fica fora do «job» que o Windows fecha com a app (ver updater.ts).
      const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/v:on', '/c', 'cmd /d /s /c "!LPS_LINHA!"'], {
        stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
        env: { ...process.env, LPS_LINHA: linha },
      });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    } catch (e) { reject(e); }
  });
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
  const onProgress = (p) => { if (!e.sender.isDestroyed()) e.sender.send('kwanza:update-progress', p); };
  try {
    const rel = await latestRelease();
    const url = rel && rel.downloadUrl;
    if (!rel || rel.platform !== 'windows-kwanza' || cmpVer(app.getVersion(), rel.version) >= 0) return { ok: false, error: 'Já está na versão mais recente' };
    if (rel.mandatory === false || (rel.channel && rel.channel !== 'production')) return { ok: false, error: 'Versão não destinada a esta instalação' };
    if (typeof url !== 'string' || !url.startsWith(OFFICIAL) || !/\.exe$/i.test(url) || url.includes('..')) return { ok: false, error: 'Sem instalador oficial publicado' };
    // Sem hash publicado não se instala sozinho (falha FECHADA).
    if (typeof rel.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(rel.sha256)) return { ok: false, error: 'A versão publicada ainda não tem verificação (SHA-256)' };
    const dir = path.join(app.getPath('userData'), 'atualizacao');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* em uso */ } }
    const dest = path.join(dir, 'Atualizacao.exe');
    const sha = await download(url, dest, Number(rel.fileSize) || 0, onProgress);
    if (sha !== rel.sha256.toLowerCase()) {
      try { fs.unlinkSync(dest); } catch { /* ignora */ }
      return { ok: false, error: 'O ficheiro descarregado não é o oficial (verificação falhou)' };
    }
    if (await sha256File(dest) !== rel.sha256.toLowerCase()) {
      try { fs.unlinkSync(dest); } catch { /* ignora */ }
      return { ok: false, error: 'O ficheiro foi alterado depois de descarregado' };
    }
    onProgress({ received: rel.fileSize || 1, total: rel.fileSize || 1 });
    await launchInstaller(dest);
    setTimeout(() => app.quit(), 800);
    // O instalador só arranca quando esta app fecha: nada a pode segurar aberta.
    setTimeout(() => app.exit(0), 10000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Falha ao atualizar' };
  } finally {
    installing = false;
  }
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
