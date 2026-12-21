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
 *  • A CAIXA fica no ecrã TÁTIL e a publicidade no outro (o Windows pode pôr o ecrã sem toque como
 *    principal e a caixa ficava nele). Ordem: o ecrã escolhido pelo operador (memorizado); o
 *    monitor a que o Windows ligou o painel tátil; o único tátil; o único embutido no PC; o ecrã
 *    onde a caixa já está. O operador troca os dois com «Trocar ecrãs» na Caixa, ou tocando no
 *    ecrã da publicidade («Este é o ecrã da caixa?»). A escolha fica memorizada.
 *  • O 2.º ecrã desligado: a janela da publicidade esconde-se (não cai em cima da caixa) e volta
 *    sozinha quando o ecrã for ligado de novo.
 */
import { BrowserWindow, screen, type Display } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { readSettings, writeSettings } from './settings';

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

/** Assinatura estável de um ecrã (o id do Windows pode mudar ao reiniciar ou religar o cabo). */
export const displayKey = (d: Display) => `${d.label || '?'}|${d.size.width}x${d.size.height}|${d.internal ? 'i' : 'e'}#${d.id}`;
const modelOf = (k: string) => k.replace(/#[^#]*$/, '');

/** O ecrã da CAIXA (o tátil). */
export function pickCashierDisplay(all: Display[], hostId: number, remembered?: string | null, touchId?: number | null): Display | null {
  if (!all.length) return null;
  if (all.length === 1) return all[0];
  // O mesmo ecrã (id igual); senão, o único do mesmo modelo (o id muda ao reiniciar).
  const mem = remembered ? all.find((d) => displayKey(d) === remembered) : undefined;
  if (mem) return mem;
  const same = remembered ? all.filter((d) => modelOf(displayKey(d)) === modelOf(remembered)) : [];
  if (same.length === 1) return same[0];
  // O Electron no Windows dá a mesma resposta (tátil ou não) para TODOS os ecrãs: só o monitor do
  // painel tátil, perguntado ao Windows, os distingue.
  const panel = touchId == null ? undefined : all.find((d) => d.id === touchId);
  if (panel) return panel;
  const touch = all.filter((d) => d.touchSupport === 'available');
  if (touch.length === 1) return touch[0];
  const internal = all.filter((d) => d.internal);
  if (internal.length === 1) return internal[0];
  return all.find((d) => d.id === hostId) ?? all[0];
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

/** Monitor do painel tátil segundo o Windows (id do Electron); null = não se sabe. */
let touchId: number | null = null;

/** Pergunta ao Windows (GetPointerDevices, Windows 8+) em que monitor responde o painel tátil. */
async function findTouchDisplay(): Promise<void> {
  if (process.platform !== 'win32') return;
  const code = `using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class LpsTouch {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Dev { public uint o; public IntPtr h; public int type; public IntPtr mon; public uint c; public ushort max; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 520)] public string name; }
  [StructLayout(LayoutKind.Sequential)] public struct Mi { public int size, l, t, r, b, wl, wt, wr, wb, f; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetPointerDevices(ref uint n, [In, Out] Dev[] d);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Mi i);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  public static string Get() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    uint n = 0; var r = new List<string>();
    if (!GetPointerDevices(ref n, null) || n == 0) return "";
    var d = new Dev[n]; if (!GetPointerDevices(ref n, d)) return "";
    foreach (var x in d) { if (x.type != 3) continue; var i = new Mi(); i.size = Marshal.SizeOf(typeof(Mi)); if (GetMonitorInfo(x.mon, ref i)) { var s = i.l + "," + i.t; if (!r.Contains(s)) r.Add(s); } }
    return string.Join(";", r.ToArray());
  }
}`;
  const out = (await powershell(`Add-Type -TypeDefinition '${code}'; [LpsTouch]::Get()`, 40_000)).trim();
  touchId = touchDisplayId(out, screen.getAllDisplays(), (p) => screen.dipToScreenPoint(p));
}

/** «x,y;x,y» (cantos físicos dos monitores táteis) → id do ecrã; só quando há exatamente um. */
export function touchDisplayId(out: string, all: Display[], toPhysical: (p: { x: number; y: number }) => { x: number; y: number }): number | null {
  const pts = out.split(';').map((s) => /^(-?\d+),(-?\d+)$/.exec(s.trim())).filter((m): m is RegExpExecArray => !!m);
  if (pts.length !== 1) return null;
  const [x, y] = [Number(pts[0][1]), Number(pts[0][2])];
  const hit = all.filter((d) => { const p = toPhysical({ x: d.bounds.x, y: d.bounds.y }); return Math.abs(p.x - x) <= 4 && Math.abs(p.y - y) <= 4; });
  return hit.length === 1 ? hit[0].id : null;
}

/** Leva a janela da caixa (em ecrã inteiro) para o ecrã indicado. */
let moving = 0;
function moveHost(d: Display, again = 3, turn = ++moving): void {
  // Uma troca mais recente anula as repetições da anterior.
  if (turn !== moving) return;
  const h = deps?.host();
  if (!h || h.isDestroyed() || screen.getDisplayMatching(h.getBounds()).id === d.id) return;
  // O Windows às vezes repõe a janela no monitor anterior ao sair do ecrã inteiro: confirma e repete.
  if (again > 0) setTimeout(() => moveHost(d, again - 1, turn), 350);
  const full = h.isFullScreen();
  if (full) h.setFullScreen(false);
  if (h.isMaximized()) h.unmaximize();
  h.setBounds(d.workArea);
  if (full) h.setFullScreen(true); else h.maximize();
}

/** Primeiro a caixa no ecrã tátil, depois a publicidade no outro. */
function arrange(): Display | null {
  const all = screen.getAllDisplays();
  const cashier = pickCashierDisplay(all, hostDisplay().id, readSettings().cashierDisplay, touchId);
  if (cashier && all.length > 1) moveHost(cashier);
  return pickCustomerDisplay(all, cashier?.id ?? hostDisplay().id);
}

/** Troca os dois ecrãs (botão da Caixa ou «Sim» no ecrã da publicidade) e memoriza. */
export function swapDisplays(): { ok: boolean; error?: string } {
  const next = pickCustomerDisplay(screen.getAllDisplays(), hostDisplay().id);
  if (!next) return { ok: false, error: 'Só há um ecrã ligado. Ligue o 2.º ecrã e tente de novo.' };
  writeSettings({ cashierDisplay: displayKey(next) });
  // Esconde a publicidade enquanto a caixa muda de ecrã (nunca por cima da caixa).
  if (win && !win.isDestroyed()) { win.setFullScreen(false); win.hide(); }
  moveHost(next);
  setTimeout(place, 300);
  return { ok: true };
}

/** Assistente do próprio Windows que liga o painel tátil ao monitor certo (pede para tocar no ecrã). */
export function openTouchSetup(): { ok: boolean; error?: string } {
  if (process.platform !== 'win32') return { ok: false, error: 'Só no Windows.' };
  void powershell(`Start-Process -FilePath '${path.join(sys32(), 'MultiDigiMon.exe')}' -ArgumentList '-touch' -Verb RunAs`, 60_000);
  return { ok: true };
}

/**
 * Pergunta no ecrã da publicidade quando alguém lhe toca. Só se mostra a quem toca nesse ecrã; a
 * resposta chega ao processo principal por uma mensagem da consola (a página não tem ponte própria).
 */
const ASK = `(() => {
  if (window.__lpsAsk) return; window.__lpsAsk = 1;
  let box = null, t = 0;
  const hide = () => { if (box) { box.remove(); box = null; } };
  const show = () => {
    clearTimeout(t); t = setTimeout(hide, 9000);
    if (box) return;
    box = document.createElement('div');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Ecrã da caixa');
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(5,7,15,.72);font-family:system-ui,"Segoe UI",sans-serif';
    const card = document.createElement('div');
    card.style.cssText = 'max-width:min(92vw,480px);background:#fff;color:#0f172a;border-radius:16px;padding:28px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.35)';
    const h = document.createElement('h2'); h.textContent = 'Este é o ecrã da caixa?';
    h.style.cssText = 'margin:0 0 8px;font-size:24px;line-height:1.25';
    const p = document.createElement('p'); p.textContent = 'A caixa passa para este ecrã tátil e a publicidade para o outro. Fica memorizado.';
    p.style.cssText = 'margin:0 0 22px;font-size:16px;line-height:1.45;color:#475569';
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:12px;justify-content:center;flex-wrap:wrap';
    const btn = (txt, main, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
      b.style.cssText = 'min-height:52px;min-width:150px;padding:0 22px;border-radius:12px;font:600 17px system-ui,sans-serif;cursor:pointer;border:' + (main ? '0;background:#1a24c4;color:#fff' : '1px solid #cbd5e1;background:#fff;color:#0f172a');
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); row.appendChild(b); };
    btn('Sim, é a caixa', true, () => { hide(); console.log('__lps_ecra__:caixa'); });
    btn('Não', false, hide);
    card.append(h, p, row); box.appendChild(card); document.body.appendChild(box);
  };
  addEventListener('pointerdown', (e) => { if (!box) show(); }, true);
})();`;

/** Põe a janela no ecrã do cliente, em ecrã inteiro; sem 2.º ecrã, esconde-a. */
function place(): void {
  if (!win || win.isDestroyed()) return;
  const target = arrange();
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
  w.webContents.on('did-finish-load', () => { void w.webContents.executeJavaScript(ASK, true).catch(() => undefined); });
  w.webContents.on('console-message', (_e, _level, message) => { if (message === '__lps_ecra__:caixa') swapDisplays(); });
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
  if (!two && screen.getAllDisplays().length < 2) {
    wanted = false;
    if (win && !win.isDestroyed()) win.close();
    win = null;
    return { ok: false, error: 'Ecrã do cliente não detetado. Confirme o cabo do 2.º ecrã; se os dois mostram a mesma imagem, carregue em Windows + P e escolha «Expandir».' };
  }
  // Sem escolha memorizada, pergunta ao Windows qual é o ecrã tátil (pode levar 10 s num PC lento):
  // a publicidade abre já e as janelas acertam-se quando a resposta chegar.
  if (!readSettings().cashierDisplay) {
    void findTouchDisplay().then(() => { if (wanted && touchId != null && !readSettings().cashierDisplay) place(); }).catch(() => undefined);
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
