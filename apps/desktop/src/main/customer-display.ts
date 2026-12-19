/**
 * ECRÃ DO CLIENTE (PC tátil de 2 ecrãs: lado da caixa + lado da publicidade).
 *
 * Regras:
 *  • A publicidade abre SEMPRE num ecrã diferente do da caixa — nunca por cima da caixa.
 *  • Windows em modo «Duplicar» (o caso habitual quando se liga o 2.º monitor): o Electron só vê
 *    UM ecrã e os dois monitores mostram o mesmo. O Windows diz quantas saídas estão ativas
 *    (QueryDisplayConfig: funciona com ecrãs de caixa que não se identificam, ao contrário do WMI)
 *    e passamos para «Expandir», à espera do 2.º ecrã.
 *  • Com os dois ecrãs iguais, a publicidade abre sozinha ao entrar na caixa ('auto').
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

const powershell = (command: string, timeout: number) =>
  run(path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], timeout);

/** API de ecrãs do Windows (user32), a mesma do painel «Ecrã» e do Win+P. */
const DC = `Add-Type -Namespace Lps -Name Dc -MemberDefinition '[DllImport("user32.dll")] public static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m); [DllImport("user32.dll")] public static extern int SetDisplayConfig(uint np, IntPtr p, uint nm, IntPtr m, uint f);';`;

/** Ecrãs ativos segundo o Windows (conta também os que estão em modo «Duplicar»). */
async function activeMonitors(): Promise<number> {
  if (process.platform !== 'win32') return 0;
  // 2 = só ligações ativas: cada ecrã ligado conta uma, mesmo a mostrar a mesma imagem.
  const out = await powershell(`${DC} [uint32]$p=0; [uint32]$m=0; [void][Lps.Dc]::GetDisplayConfigBufferSizes(2, [ref]$p, [ref]$m); `
    + `$w=@(Get-WmiObject -Namespace root\\wmi -Class WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue | Where-Object { $_.Active }).Count; [Math]::Max([int]$p, [int]$w)`, 15_000);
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
async function extendIfMirrored(mirrored?: boolean): Promise<boolean> {
  if (process.platform !== 'win32' || screen.getAllDisplays().length > 1) return screen.getAllDisplays().length > 1;
  // Sem 2.º ecrã à vista também se tenta (pode estar ligado e apagado em «Só o ecrã do PC»): não faz mal nenhum.
  const two = mirrored ?? (await activeMonitors()) >= 2;
  // 0x84 = aplicar a disposição «Expandir» guardada pelo Windows.
  await powershell(`${DC} [Lps.Dc]::SetDisplayConfig(0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0x84)`, 15_000);
  if (await waitForSecond(two ? 4000 : 2500)) return true;
  await run(path.join(sys32(), 'DisplaySwitch.exe'), ['/extend'], 8000);
  return waitForSecond(two ? 8000 : 2500);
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

let opening: Promise<{ ok: boolean; error?: string }> | null = null;
/**
 * Abre o ecrã do cliente. `auto`: o operador nunca escolheu — só abre quando os dois ecrãs estão a
 * mostrar a mesma imagem (um 2.º ecrã já expandido pode estar a ser usado para outra coisa).
 */
export function openCustomerDisplay(auto = false): Promise<{ ok: boolean; error?: string }> {
  opening ??= doOpen(auto).finally(() => { opening = null; });
  return opening;
}

async function doOpen(auto: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!deps) return { ok: false, error: 'Indisponível.' };
  let mirrored: boolean | undefined;
  if (auto) {
    if (screen.getAllDisplays().length > 1) return { ok: false };
    mirrored = (await activeMonitors()) >= 2;
    if (!mirrored) return { ok: false };
  }
  wanted = true;
  listen();
  const two = await extendIfMirrored(mirrored);
  if (!two && !pickCustomerDisplay(screen.getAllDisplays(), hostDisplay().id)) {
    wanted = false;
    if (win && !win.isDestroyed()) win.close();
    win = null;
    return { ok: false, error: 'Ecrã do cliente não detetado. Confirme o cabo do 2.º ecrã; se os dois mostram a mesma imagem, carregue em Windows + P e escolha «Expandir».' };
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
