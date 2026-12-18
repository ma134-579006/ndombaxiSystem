/**
 * ECRÃ DO CLIENTE (PC tátil de 2 ecrãs: lado da caixa + lado da publicidade).
 *
 * Regras:
 *  • A publicidade abre SEMPRE num ecrã diferente do da caixa — nunca por cima da caixa.
 *  • Windows em modo «Duplicar» (o caso habitual quando se liga o 2.º monitor): o Electron só vê
 *    UM ecrã e os dois monitores mostram o mesmo. Confirmamos pelo WMI que há mais de um monitor
 *    ativo e passamos o Windows para «Expandir» (DisplaySwitch /extend), à espera do 2.º ecrã.
 *  • O 2.º ecrã desligado: a janela da publicidade esconde-se (não cai em cima da caixa) e volta
 *    sozinha quando o ecrã for ligado de novo.
 */
import { BrowserWindow, screen, type Display } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';

type Bounds = { x: number; y: number; width: number; height: number };

interface Deps {
  /** Janela da caixa (para saber em que ecrã está). */
  host: () => BrowserWindow | null;
  /** Endereço do ecrã do cliente. */
  url: () => string;
  /** Prefixo permitido para navegação (esquema local). */
  scheme: string;
}

let win: BrowserWindow | null = null;
/** O operador ligou a publicidade (mesmo que o 2.º ecrã esteja desligado neste momento). */
let wanted = false;
let deps: Deps | null = null;
let listening = false;

const sameBounds = (a: Bounds, b: Bounds) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function hostDisplay(): Display {
  const h = deps?.host();
  return h && !h.isDestroyed() ? screen.getDisplayMatching(h.getBounds()) : screen.getPrimaryDisplay();
}

/** O ecrã para a publicidade: o maior ecrã que não seja o da caixa. */
export function pickCustomerDisplay(all: Display[], hostId: number): Display | null {
  const others = all.filter((d) => d.id !== hostId);
  if (!others.length) return null;
  return others.sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0];
}

function run(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

const sys32 = () => {
  const root = process.env.SystemRoot || 'C:\\Windows';
  // Processo de 32 bits num Windows de 64 bits: System32 é redirecionado; Sysnative é o verdadeiro.
  const dir = process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32';
  return path.join(root, dir);
};

/** Monitores ativos segundo o Windows (conta também os que estão em modo «Duplicar»). */
async function activeMonitors(): Promise<number> {
  if (process.platform !== 'win32') return 0;
  const ps = path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
    '@(Get-WmiObject -Namespace root\\wmi -Class WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue | Where-Object { $_.Active }).Count'], 8000);
  const n = parseInt(out.trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

/** Espera que o Electron veja um 2.º ecrã (depois de passar para «Expandir»). */
function waitForSecond(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (screen.getAllDisplays().length > 1) { resolve(true); return; }
    const done = (ok: boolean) => { clearTimeout(t); screen.off('display-added', added); screen.off('display-metrics-changed', added); resolve(ok); };
    const added = () => { if (screen.getAllDisplays().length > 1) done(true); };
    const t = setTimeout(() => done(screen.getAllDisplays().length > 1), ms);
    screen.on('display-added', added);
    screen.on('display-metrics-changed', added);
  });
}

/** Windows em «Duplicar» com 2 monitores ligados → «Expandir». Devolve true se ficou com 2 ecrãs. */
async function extendIfMirrored(): Promise<boolean> {
  if (process.platform !== 'win32' || screen.getAllDisplays().length > 1) return screen.getAllDisplays().length > 1;
  if ((await activeMonitors()) < 2) return false;
  await run(path.join(sys32(), 'DisplaySwitch.exe'), ['/extend'], 8000);
  return waitForSecond(8000);
}

/** Põe a janela no ecrã do cliente, em ecrã inteiro; sem 2.º ecrã, esconde-a. */
function place(): void {
  if (!win || win.isDestroyed()) return;
  const target = pickCustomerDisplay(screen.getAllDisplays(), hostDisplay().id);
  if (!target) { if (win.isVisible()) { win.setFullScreen(false); win.hide(); } return; }
  const b = target.bounds;
  if (!sameBounds(win.getBounds(), b)) {
    // Sair do ecrã inteiro antes de mudar de monitor (senão o Windows mantém-no no anterior).
    if (win.isFullScreen()) win.setFullScreen(false);
    win.setBounds(b);
  }
  win.setFullScreen(true);
  win.showInactive();
}

function listen(): void {
  if (listening) return;
  listening = true;
  const again = () => { if (wanted) setTimeout(place, 400); };
  screen.on('display-added', again);
  screen.on('display-removed', again);
  screen.on('display-metrics-changed', again);
}

function create(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1280, height: 800,
    frame: false,
    show: false,
    backgroundColor: '#05070f',
    title: 'LPS Vendas — Ecrã do cliente',
    autoHideMenuBar: true,
    skipTaskbar: true,
    // Sem foco: a caixa continua a receber o toque e o teclado.
    focusable: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (ev, url) => { if (!deps || !url.startsWith(`${deps.scheme}://`)) ev.preventDefault(); });
  w.once('ready-to-show', place);
  w.on('closed', () => { if (win === w) win = null; });
  void w.loadURL(deps!.url());
  return w;
}

export function initCustomerDisplay(d: Deps): void { deps = d; }

export async function openCustomerDisplay(): Promise<{ ok: boolean; error?: string }> {
  if (!deps) return { ok: false, error: 'Indisponível.' };
  wanted = true;
  listen();
  const two = await extendIfMirrored();
  if (!two && !pickCustomerDisplay(screen.getAllDisplays(), hostDisplay().id)) {
    wanted = false;
    if (win && !win.isDestroyed()) win.close();
    win = null;
    return { ok: false, error: 'Ecrã do cliente não detetado. Ligue o 2.º monitor.' };
  }
  if (!win || win.isDestroyed()) win = create();
  else place();
  return { ok: true };
}

export function closeCustomerDisplay(): void {
  wanted = false;
  if (win && !win.isDestroyed()) win.close();
  win = null;
}
