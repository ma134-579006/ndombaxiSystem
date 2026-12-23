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
 *  • O ecrã onde está a CAIXA é sempre o tátil. Nada se adivinha: só o botão «Trocar ecrãs» muda a
 *    caixa de ecrã, e a escolha fica memorizada.
 *  • O TOQUE vai sempre para a caixa. O Windows pode ter o painel tátil ligado ao outro monitor: o
 *    dedo está na caixa, mas o Windows entrega o toque à janela da publicidade. Esse toque passa
 *    para a caixa, no mesmo ponto do ecrã (ver TOUCH e forward).
 *  • O ecrã da caixa passa a ser o PRINCIPAL do Windows: o teclado no ecrã, a barra de tarefas, os
 *    avisos e o toque sem monitor definido seguem o principal. Mudar só a janela deixava-os do lado
 *    da publicidade.
 *  • Os ecrãs só ficam separados ENQUANTO há publicidade. Num PC que trabalhava em «Duplicar», desligar
 *    a publicidade, minimizar ou fechar a app volta a «Duplicar»: fora da app tudo fica como antes
 *    (o mesmo nos dois ecrãs, e o toque a responder onde se toca).
 *  • SAIR DA CAIXA por qualquer caminho também duplica: a janela de imprimir ou de escolher um ficheiro,
 *    outro programa à frente, o navegador, a Gestão. Ao voltar à caixa estende outra vez, a publicidade
 *    reaparece e escreve-se logo onde se estava (ver watchHost).
 *  • O 2.º ecrã desligado: a janela da publicidade esconde-se (não cai em cima da caixa) e volta
 *    sozinha quando o ecrã for ligado de novo.
 */
import { app, BrowserWindow, dialog, screen, shell, type Display, type WebContents } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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

/** O ecrã da CAIXA: o escolhido com «Trocar ecrãs»; sem escolha, aquele onde a caixa já está. */
export function pickCashierDisplay(all: Display[], hostId: number, remembered?: string | null): Display | null {
  if (!all.length) return null;
  // O mesmo ecrã (id igual); senão, o único do mesmo modelo (o id muda ao reiniciar).
  const mem = remembered ? all.find((d) => displayKey(d) === remembered) : undefined;
  if (mem) return mem;
  const same = remembered ? all.filter((d) => modelOf(displayKey(d)) === modelOf(remembered)) : [];
  if (same.length === 1) return same[0];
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

/**
 * Do Windows 11 24H2 em diante o DisplaySwitch ignora «/clone» e «/extend»: abre o menu «Projetar» por
 * cima da caixa e fica com o teclado. Aí não se usa.
 */
const oldDisplaySwitch = () => Number(os.release().split('.')[2] ?? 0) < 26100;

/** Windows em «Duplicar» com 2 monitores ligados → «Expandir». Devolve true se ficou com 2 ecrãs. */
async function extendIfMirrored(mirrored?: boolean): Promise<boolean> {
  if (process.platform !== 'win32' || screen.getAllDisplays().length > 1) return screen.getAllDisplays().length > 1;
  // Sem 2.º ecrã à vista também se tenta (pode estar ligado e apagado em «Só o ecrã do PC»): não faz mal nenhum.
  const two = mirrored ?? (await activeMonitors()) >= 2;
  // 0x84 = aplicar a disposição «Expandir» guardada pelo Windows.
  if (fs.existsSync(helperFile())) await helper('[LpsEcras]::Topology(0x84)');
  else await powershell(`${DC} [Lps.Dc]::SetDisplayConfig(0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0x84)`, 15_000);
  if (await waitForSecond(two ? 4000 : 2500)) return true;
  if (oldDisplaySwitch()) await run(path.join(sys32(), 'DisplaySwitch.exe'), ['/extend'], 8000);
  return waitForSecond(two ? 8000 : 2500);
}

/** Funções do Windows (user32) que o Electron não tem: monitor do painel tátil e ecrã principal. */
const HELPER = `using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class LpsEcras {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Dev { public uint o; public IntPtr h; public int type; public IntPtr mon; public uint c; public ushort max; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 520)] public string name; }
  [StructLayout(LayoutKind.Sequential)] struct Mi { public int size, l, t, r, b, wl, wt, wr, wb, f; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Dd { public int cb; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string str; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string id; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string key; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Dm { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dev; public ushort spec, drv, size, extra; public uint fields; public int x, y; public uint orient, fixedOut; public short color, duplex, yres, tt, collate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string form; public ushort logpix; public uint bpp, w, h, dflags, freq, icm, icmi, media, dither, r1, r2, pw, ph; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetPointerDevices(ref uint n, [In, Out] Dev[] d);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Mi i);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevicesW(string d, uint i, ref Dd x, uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsExW(string d, int m, ref Dm x, uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsExW(string d, ref Dm x, IntPtr h, uint f, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int Apply(string d, IntPtr x, IntPtr h, uint f, IntPtr p);
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint p, IntPtr pa, ref uint m, IntPtr ma, IntPtr t);
  [DllImport("user32.dll")] static extern int SetDisplayConfig(uint p, IntPtr pa, uint m, IntPtr ma, uint f);
  static void Aware() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } }
  public static string Touch() {
    Aware(); uint n = 0; var r = new List<string>();
    if (!GetPointerDevices(ref n, null) || n == 0) return "";
    var d = new Dev[n]; if (!GetPointerDevices(ref n, d)) return "";
    foreach (var x in d) { if (x.type != 3) continue; var i = new Mi(); i.size = Marshal.SizeOf(typeof(Mi)); if (GetMonitorInfo(x.mon, ref i)) { var s = i.l + "," + i.t; if (!r.Contains(s)) r.Add(s); } }
    return string.Join(";", r.ToArray());
  }
  static List<Dm> Modes(List<string> names) {
    var o = new List<Dm>(); var d = new Dd(); d.cb = Marshal.SizeOf(typeof(Dd));
    for (uint i = 0; EnumDisplayDevicesW(null, i, ref d, 0); i++) {
      if ((d.flags & 1) != 0) { var m = new Dm(); m.size = (ushort)Marshal.SizeOf(typeof(Dm)); if (EnumDisplaySettingsExW(d.name, -1, ref m, 0)) { names.Add(d.name); o.Add(m); } }
      d.cb = Marshal.SizeOf(typeof(Dd));
    }
    return o;
  }
  // Disposicao guardada pelo Windows: 0x82 = Duplicar, 0x84 = Expandir (como Windows + P).
  public static int Topology(uint f) { return SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, f); }
  public static string List() { Aware(); var n = new List<string>(); var m = Modes(n); var r = new List<string>(); for (int i = 0; i < m.Count; i++) r.Add(n[i] + " " + m[i].x + "," + m[i].y + " " + m[i].w + "x" + m[i].h); return string.Join(";", r.ToArray()); }
  public static string Primary(int x, int y) {
    Aware(); if (x == 0 && y == 0) return "ja";
    var n = new List<string>(); var m = Modes(n); int k = -1;
    for (int i = 0; i < m.Count; i++) if (Math.Abs(m[i].x - x) <= 4 && Math.Abs(m[i].y - y) <= 4) k = i;
    if (k < 0) return "nao encontrado";
    string a = Classic(n, m, k); if (a == "ok" && AtZero(n[k])) return "ok";
    string b = Modern(m[k].x, m[k].y); if (b == "ok" && AtZero(n[k])) return "ok";
    return AtZero(n[k]) ? "ok" : a + "; " + b;
  }
  static bool AtZero(string dev) { var m = new Dm(); m.size = (ushort)Marshal.SizeOf(typeof(Dm)); return EnumDisplaySettingsExW(dev, -1, ref m, 0) && m.x == 0 && m.y == 0; }
  // Segundo caminho (o do painel de definicoes do Windows): muda so as posicoes da disposicao atual.
  public static string Modern(int x, int y) {
    Aware(); uint np, nm; int e = GetDisplayConfigBufferSizes(2, out np, out nm); if (e != 0) return "erro c" + e;
    IntPtr p = Marshal.AllocHGlobal((int)np * 72), m = Marshal.AllocHGlobal((int)nm * 64);
    try {
      e = QueryDisplayConfig(2, ref np, p, ref nm, m, IntPtr.Zero); if (e != 0) return "erro q" + e;
      for (int i = 0; i < nm; i++) { IntPtr o = new IntPtr(m.ToInt64() + i * 64); if (Marshal.ReadInt32(o) != 1) continue; Marshal.WriteInt32(o, 28, Marshal.ReadInt32(o, 28) - x); Marshal.WriteInt32(o, 32, Marshal.ReadInt32(o, 32) - y); }
      e = SetDisplayConfig(np, p, nm, m, 0x6A0); return e == 0 ? "ok" : "erro s" + e;
    } finally { Marshal.FreeHGlobal(p); Marshal.FreeHGlobal(m); }
  }
  static string Classic(List<string> n, List<Dm> m, int k) {
    int dx = m[k].x, dy = m[k].y;
    for (int j = 0; j < m.Count; j++) { int i = j == 0 ? k : (j <= k ? j - 1 : j); var d = m[i]; d.x -= dx; d.y -= dy; d.fields = 0x20; int e = ChangeDisplaySettingsExW(n[i], ref d, IntPtr.Zero, 0x10000001u | (i == k ? 0x10u : 0u), IntPtr.Zero); if (e != 0) return "erro " + e; }
    int z = Apply(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero); return z == 0 ? "ok" : "erro " + z;
  }
}`;

/**
 * PowerShell com o ajudante já carregado, enquanto há publicidade: cada ordem aos ecrãs responde em milésimos.
 * Abrir um PowerShell de cada vez demora 1 a 3 s num PC de loja — ao imprimir, os ecrãs só mudavam quando a
 * pessoa já estava a tentar carregar em «Imprimir». Se não responder, volta-se ao modo de sempre.
 */
let live: { proc: ChildProcess; wait: ((out: string | null) => void)[] } | null = null;
function startLive(): void {
  if (process.platform !== 'win32' || live) return;
  const boot = helperCommand('"=pronto"');
  if (!boot) return;
  try {
    const proc = spawn(path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const me = { proc, wait: [(out: string | null) => { if (out === null) return; note('ajudante dos ecrãs pronto'); }] as ((out: string | null) => void)[] };
    let text = '';
    proc.stdout?.on('data', (b: Buffer) => {
      text += b.toString('utf8');
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n')) { const line = text.slice(0, i).trim(); text = text.slice(i + 1); if (line.startsWith('=')) me.wait.shift()?.(line.slice(1).trim()); }
    });
    const gone = () => { if (live === me) live = null; for (const w of me.wait.splice(0)) w(null); };
    proc.on('exit', gone); proc.on('error', gone); proc.stdin?.on('error', gone);
    live = me;
    proc.stdin?.write(boot + '\n');
  } catch { live = null; }
}
function stopLive(): void { const l = live; live = null; if (!l) return; for (const w of l.wait.splice(0)) w(null); try { l.proc.kill(); } catch { /* já saiu */ } }
function askLive(call: string, ms: number): Promise<string | null> {
  const l = live;
  if (!l?.proc.stdin?.writable) return Promise.resolve(null);
  return new Promise((resolve) => {
    // Sem resposta a tempo: não se confia mais nele (as respostas deixariam de bater com as perguntas).
    const timer = setTimeout(() => { if (live === l) stopLive(); resolve(null); }, ms);
    l.wait.push((out) => { clearTimeout(timer); resolve(out); });
    l.proc.stdin!.write(`try { $lps = @($(${call})) -join ' ' } catch { $lps = 'erro ' + $_.Exception.Message }; "=" + $lps\n`);
  });
}

/**
 * Corre uma função do ajudante. Compilar o C# leva ~10 s num PC lento: fica guardado no perfil da
 * app e as vezes seguintes são rápidas.
 */
async function helper(call: string): Promise<string> {
  const t0 = Date.now();
  let out = await askLive(call, 15_000);
  if (out === null) { const cmd = helperCommand(call); out = cmd ? (await powershell(cmd, 45_000)).trim() : ''; }
  note(`${call.slice(0, 60)} → ${out || '(sem resposta)'} em ${Date.now() - t0} ms [ecrãs=${screen.getAllDisplays().length}]`);
  return out;
}
const helperFile = () => path.join(app.getPath('userData'), 'ecras', 'ecras-3.dll');
function helperCommand(call: string): string {
  if (process.platform !== 'win32') return '';
  const dir = path.join(app.getPath('userData'), 'ecras');
  const src = path.join(dir, 'ecras-3.cs'), dll = path.join(dir, 'ecras-3.dll');
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(src, HELPER); } catch { return ''; }
  const e = (p: string) => `'${p.replace(/'/g, "''")}'`;
  return `if (-not (Test-Path ${e(dll)})) { Add-Type -Path ${e(src)} -OutputAssembly ${e(dll)} -ErrorAction SilentlyContinue }; `
    + `try { Add-Type -Path ${e(dll)} -ErrorAction Stop } catch { Remove-Item ${e(dll)} -ErrorAction SilentlyContinue; Add-Type -Path ${e(src)} }; ${call}`;
}

/**
 * Registo do que a app pediu ao Windows e do que ele respondeu (userData/ecras.log). Num PC real é
 * a única forma de saber porque os ecrãs não voltaram ao normal.
 */
export function note(t: string): void {
  try {
    const f = path.join(app.getPath('userData'), 'ecras.log');
    if ((fs.statSync(f, { throwIfNoEntry: false })?.size ?? 0) > 300_000) fs.renameSync(f, f + '.1');
    fs.appendFileSync(f, `${new Date().toISOString()} ${t}\n`);
  } catch { /* sem disco: segue */ }
}

/** Este PC trabalhava com os dois ecrãs iguais? (Quem já usou «Trocar ecrãs» antes desta regra também.) */
const isMirrorPc = () => { const s = readSettings(); return s.mirrorScreens ?? !!s.cashierDisplay; };
/** Duplicar; se o Windows recusar, pela mesma ferramenta do Windows + P. */
const MIRROR = `$r=[LpsEcras]::Topology(0x82); if ($r -ne 0) { Start-Sleep 1; $r=[LpsEcras]::Topology(0x82) }; if ($r -ne 0 -and [Environment]::OSVersion.Version.Build -lt 26100) { Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\DisplaySwitch.exe') -ArgumentList '/clone' }; $r`;

/** Separar e juntar os ecrãs, sempre um de cada vez (ligar e desligar depressa não se atropela). */
let layout: Promise<unknown> = Promise.resolve();
/** A publicidade acabou: os dois ecrãs voltam a mostrar o mesmo, como antes de a app os separar. */
function mirrorAgain(): Promise<void> {
  const job = layout.then(async () => {
    if (process.platform !== 'win32' || wanted || !isMirrorPc() || screen.getAllDisplays().length < 2) return;
    await helper(MIRROR);
  }).catch(() => undefined);
  layout = job;
  return job;
}
/** Igual, mas a app está a fechar: corre num processo à parte, que não morre com ela. */
function mirrorAfterQuit(): void {
  if (process.platform !== 'win32' || !isMirrorPc() || screen.getAllDisplays().length < 2) return;
  try {
    spawn(path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', helperCommand(MIRROR)],
      { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* sem PowerShell: fica como está */ }
}

/** Tentativas de tornar principal o ecrã da caixa (nunca em ciclo, se o Windows recusar). */
let primaryTries = 0;
let settingPrimary = false;
/** Última resposta do Windows, para o operador saber porque não mudou. */
let primaryAnswer = '';
/** O ecrã da caixa passa a principal do Windows: teclado, barra de tarefas e toque vão com ele. */
async function makePrimary(d: Display): Promise<void> {
  if (process.platform !== 'win32' || settingPrimary || primaryTries >= 2 || (d.bounds.x === 0 && d.bounds.y === 0)) return;
  settingPrimary = true; primaryTries++;
  try {
    const p = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
    primaryAnswer = await helper(`[LpsEcras]::Primary(${Math.round(p.x)}, ${Math.round(p.y)})`);
  } finally {
    settingPrimary = false;
    // Os ecrãs mudaram de coordenadas: volta a arrumar as duas janelas e devolve o teclado à caixa.
    setTimeout(() => { if (wanted) place(); focusHost(); }, 700);
    setTimeout(focusHost, 2000);
  }
}

/** O teclado (físico e leitor de códigos) volta para a caixa: ao mudar de monitor a janela perdia o foco. */
function focusHost(): void {
  const h = deps?.host();
  // Entretanto a pessoa foi para outro sítio: não se lhe tira a janela da frente.
  if (!h || h.isDestroyed() || h.isMinimized() || paused.size) return;
  h.focus(); h.webContents.focus();
}

/** Dois painéis táteis em monitores diferentes: cada um é de quem lhe toca, e não se passa nada. */
let twoPanels = false;
async function findPanels(): Promise<void> {
  if (process.platform !== 'win32') return;
  twoPanels = panelCount(await helper('[LpsEcras]::Touch()')) > 1;
}
/** «x,y;x,y» (cantos dos monitores com painel tátil) → quantos monitores táteis há. */
export const panelCount = (out: string) => out.split(';').filter((s) => /^-?\d+,-?\d+$/.test(s.trim())).length;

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

/** Primeiro a caixa no seu ecrã, depois a publicidade no outro. */
function arrange(): Display | null {
  const all = screen.getAllDisplays();
  const cashier = pickCashierDisplay(all, hostDisplay().id, readSettings().cashierDisplay);
  if (cashier && all.length > 1) { moveHost(cashier); if (wanted) void makePrimary(cashier); }
  return pickCustomerDisplay(all, cashier?.id ?? hostDisplay().id);
}

/** Troca os dois ecrãs (botão da Caixa) e memoriza. */
export async function swapDisplays(): Promise<{ ok: boolean; error?: string }> {
  const next = pickCustomerDisplay(screen.getAllDisplays(), hostDisplay().id);
  if (!next) return { ok: false, error: 'Só há um ecrã ligado. Ligue o 2.º ecrã e tente de novo.' };
  writeSettings({ cashierDisplay: displayKey(next) });
  // Esconde a publicidade enquanto a caixa muda de ecrã (nunca por cima da caixa).
  if (win && !win.isDestroyed()) { win.setFullScreen(false); win.hide(); }
  primaryTries = 0; primaryAnswer = '';
  moveHost(next);
  setTimeout(() => { place(); focusHost(); }, 300);
  if (process.platform !== 'win32') return { ok: true };
  // O Windows também tem de trocar (barra de tarefas, ambiente de trabalho, teclado): confirma-se.
  const turn = ++swapTurn;
  const done = () => screen.getPrimaryDisplay().id === next.id;
  for (let i = 0; i < 100 && !done() && turn === swapTurn && (primaryTries < 2 || settingPrimary); i++) await new Promise((r) => setTimeout(r, 500));
  if (turn !== swapTurn) return { ok: true }; // houve outra troca entretanto: é essa que conta
  if (!done()) {
    await new Promise((r) => setTimeout(r, 1500));
    if (!done()) { void primaryRefused(); return { ok: false, error: `A caixa trocou, mas o Windows não aceitou mudar o ecrã principal (${primaryAnswer || 'sem resposta'}).` }; }
  }
  void offerTouchSetup();
  return { ok: true };
}
let swapTurn = 0;

/** Aviso da própria app: a caixa perde o teclado enquanto está aberto, mas ninguém saiu dela. */
let ownDialogs = 0;
async function ask(h: BrowserWindow, o: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  ownDialogs++;
  try { return await dialog.showMessageBox(h, o); } finally { ownDialogs--; }
}
/** Até esta hora os ecrãs ficam separados mesmo sem a caixa à frente (acerto do toque, definições dos ecrãs). */
let holdUntil = 0;

/** O Windows recusou: abre o sítio certo das definições, com os passos à vista. */
async function primaryRefused(): Promise<void> {
  const h = deps?.host();
  if (!h || h.isDestroyed()) return;
  const r = await ask(h, {
    type: 'warning', noLink: true, buttons: ['Abrir definições', 'Fechar'], defaultId: 0, cancelId: 1,
    title: 'Ecrã principal', message: 'Falta mudar o ecrã principal do Windows',
    detail: `O Windows não deixou a app fazê-lo (${primaryAnswer || 'sem resposta'}).\n\n1. Clique em «Identificar» e veja o número do ecrã da caixa.\n2. Clique nesse número no desenho.\n3. Mais abaixo, marque «Tornar este o meu ecrã principal».`,
  });
  // As definições dos ecrãs precisam deles separados: não se duplica enquanto lá estiver.
  if (r.response === 0) { holdUntil = Date.now() + 10 * 60_000; void shell.openExternal('ms-settings:display').catch(() => undefined); }
}

/**
 * Ao abrir a app, ainda sem publicidade. PC que trabalha em «Duplicar»: volta a duplicar. PC com os
 * ecrãs sempre separados: o ecrã escolhido para a caixa continua a ser o principal do
 * Windows. Sem isto, os programas abriam no outro ecrã e o toque fora da app ia para lá.
 */
export async function keepCashierPrimary(): Promise<void> {
  const saved = readSettings().cashierDisplay;
  const all = screen.getAllDisplays();
  if (process.platform !== 'win32' || wanted || all.length < 2) return;
  // A app fechou à força ou faltou a luz com a publicidade ligada: volta ao normal.
  if (isMirrorPc()) { await mirrorAgain(); return; }
  if (!saved) return;
  const d = all.find((x) => displayKey(x) === saved) ?? null;
  if (d) await makePrimary(d);
}

/**
 * Na caixa, o toque já vai para o sítio certo (forward). Fora dela é o Windows que decide: se o único
 * painel tátil continuar ligado ao outro monitor, propõe o assistente do próprio Windows.
 */
async function offerTouchSetup(): Promise<void> {
  const out = (await helper('[LpsEcras]::Touch()')).trim();
  const h = deps?.host();
  // O ecrã da caixa é agora o principal, por isso o seu canto é 0,0.
  if (!wanted || !h || h.isDestroyed() || panelCount(out) !== 1 || out === '0,0') return;
  const r = await ask(h, {
    type: 'question', noLink: true, buttons: ['Acertar agora', 'Agora não'], defaultId: 0, cancelId: 1,
    title: 'Toque no Windows',
    message: 'O Windows ainda tem o toque no outro ecrã',
    detail: 'Na caixa o toque já funciona. Para funcionar também fora dela (ambiente de trabalho e outros programas), falta dizer ao Windows qual é o ecrã tátil.\n\n'
      + '1. Carregue em «Sim» quando o Windows pedir autorização.\n'
      + '2. Aparece uma frase num ecrã: se for o ecrã tátil, toque nele com o dedo; se não for, carregue na tecla Enter.',
  });
  if (r.response === 0) openTouchSetup();
}

/** Assistente do próprio Windows que liga o painel tátil ao monitor certo (pede para tocar no ecrã). */
export function openTouchSetup(): { ok: boolean; error?: string } {
  if (process.platform !== 'win32') return { ok: false, error: 'Só no Windows.' };
  // O assistente mostra uma frase em cada ecrã: precisa deles separados até acabar.
  holdUntil = Date.now() + 5 * 60_000;
  void powershell(`Start-Process -FilePath '${path.join(sys32(), 'MultiDigiMon.exe')}' -ArgumentList '-touch' -Verb RunAs`, 60_000);
  return { ok: true };
}

/**
 * Na página da publicidade: apanha o toque que o Windows entregou ao ecrã errado e manda-o, em
 * fração do ecrã, ao processo principal por mensagens da consola (a página não tem ponte própria).
 * Painéis que se apresentam como rato também contam: o ponteiro salta para o sítio do toque, ao
 * contrário de um rato verdadeiro, que lá chega aos poucos (esse não carrega em nada na caixa).
 */
const TOUCH = `(() => {
  if (window.__lpsToque) return; window.__lpsToque = 1;
  // Todos os dedos que estão no ecrã, em cada mensagem: quem escreve depressa usa dois ao mesmo tempo.
  const on = new Map(); let ids = 0, dirty = false;
  const say = (t) => console.log('__lps_toque__:' + t + ',' + [...on.values()].map((p) => (p.x / innerWidth).toFixed(5) + ':' + (p.y / innerHeight).toFixed(5) + ':' + p.id).join(';'));
  const flush = () => { if (dirty) { dirty = false; if (on.size) say('m'); } };
  const stop = (e) => { if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation(); };
  const o = { capture: true, passive: false };
  const add = (k, x, y) => { flush(); on.set(k, { x, y, id: (ids = ids % 9 + 1) }); say('s'); };
  const move = (k, x, y) => { const p = on.get(k); if (!p) return; p.x = x; p.y = y; if (!dirty) { dirty = true; requestAnimationFrame(flush); } };
  // Largar um dedo com outro ainda no ecrã: a lista já sem ele; o último acaba o toque.
  const drop = (k, how) => { if (!on.has(k)) return; flush(); on.delete(k); say(on.size ? 'm' : how); };
  addEventListener('touchstart', (e) => { stop(e); for (const t of e.changedTouches) add(t.identifier, t.clientX, t.clientY); }, o);
  addEventListener('touchmove', (e) => { stop(e); for (const t of e.changedTouches) move(t.identifier, t.clientX, t.clientY); }, o);
  const end = (how) => (e) => { stop(e); for (const t of e.changedTouches) drop(t.identifier, how); };
  addEventListener('touchend', end('e'), o); addEventListener('touchcancel', end('c'), o);
  let n = 0, last = [-999, -999], jump = false, down = false;
  addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse') return; n++; if (down) move('rato', e.clientX, e.clientY); }, true);
  addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const far = Math.hypot(e.clientX - last[0], e.clientY - last[1]) > 40;
    jump = n <= 3 && (far || jump); n = 0; last = [e.clientX, e.clientY];
    if (jump) { down = true; add('rato', e.clientX, e.clientY); }
  }, true);
  addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') return; n = 0; last = [e.clientX, e.clientY]; if (down) { down = false; drop('rato', 'e'); } }, true);
  document.documentElement.addEventListener('pointerleave', () => { if (!down) { n = 0; jump = false; last = [-999, -999]; } });
  addEventListener('contextmenu', stop, o);
})();`;

/** Passa à caixa um toque recebido na janela da publicidade, no mesmo ponto do ecrã. */
const TYPES = { s: 'touchStart', m: 'touchMove', e: 'touchEnd', c: 'touchCancel' } as const;
function forward(message: string): void {
  const m = /^__lps_toque__:([smec]),([\d.:;-]*)$/.exec(message);
  const h = deps?.host();
  if (!m || twoPanels || !h || h.isDestroyed()) return;
  const wc = h.webContents;
  const clamp = (v: string) => Math.min(0.9999, Math.max(0, Number(v) || 0));
  const kind = m[1] as keyof typeof TYPES;
  // O protocolo conta em píxeis da página: com a caixa ampliada (Ctrl +) são menos do que os da janela.
  const zoom = wc.getZoomFactor() || 1;
  const { width, height } = h.getContentBounds();
  const touchPoints = m[2].split(';').filter(Boolean).slice(0, 10).map((p) => {
    const [x, y, id] = p.split(':');
    return { x: Math.round(clamp(x) * width / zoom), y: Math.round(clamp(y) * height / zoom), id: Number(id) || 1 };
  });
  if ((kind === 's' || kind === 'm') && !touchPoints.length) return;
  if (kind === 's' && !h.isFocused()) { h.focus(); wc.focus(); }
  // Seguem por ordem, sem esperar resposta: a caixa ocupada pode não responder, e um toque preso prendia os seguintes.
  try { if (attach(wc)) wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: TYPES[kind], touchPoints }).catch(() => undefined); } catch { /* o próximo toque volta a ligar */ }
}
/** O Electron só entrega toques completos (premir, arrastar, largar) pelo protocolo de depuração. */
function attach(wc: WebContents): boolean {
  if (wc.isDestroyed()) return false;
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  return true;
}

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

/** Última vez que os ecrãs mudaram: nesse instante as janelas perdem e ganham o foco sozinhas, e isso não é sair da caixa. */
let changedAt = 0;
function listen(): void {
  if (listening) return;
  listening = true;
  const again = () => { changedAt = Date.now(); if (wanted) setTimeout(place, 400); };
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
  w.webContents.on('did-finish-load', () => { void w.webContents.executeJavaScript(TOUCH, true).catch(() => undefined); });
  w.webContents.on('console-message', (_e, _level, message) => { forward(message); });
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
  // A caixa está bloqueada, minimizada ou atrás de outra janela: a publicidade espera (antes separava os ecrãs na mesma).
  if (!wanted && paused.size && isMirrorPc() && !(auto && !suspended)) { suspended = true; note(`publicidade à espera (${[...paused].join(', ')})`); return { ok: true }; }
  if (auto) {
    if (screen.getAllDisplays().length > 1) return { ok: false };
    mirrored = (await activeMonitors()) >= 2;
    if (!mirrored) return { ok: false };
  }
  wanted = true;
  suspended = false;
  primaryTries = 0; // voltar a separar os ecrãs pode ter mudado o principal
  listen();
  await layout;
  if (screen.getAllDisplays().length < 2) mirrored ??= (await activeMonitors()) >= 2;
  // Fica anotado como este PC trabalhava, para o deixar assim quando a publicidade acabar.
  const s = readSettings();
  if (mirrored) { if (!s.mirrorScreens) writeSettings({ mirrorScreens: true }); }
  else if (s.mirrorScreens === undefined && screen.getAllDisplays().length > 1) writeSettings({ mirrorScreens: !!s.cashierDisplay });
  // Na mesma fila do «Duplicar»: imprimir e fechar logo a janela nunca deixa as duas ordens trocadas.
  const job = layout.then(() => (wanted ? extendIfMirrored(mirrored) : false)).catch(() => false);
  layout = job;
  const two = await job;
  if (!wanted) return { ok: true }; // saiu-se da caixa entretanto
  if (!two && screen.getAllDisplays().length < 2) {
    wanted = false;
    if (win && !win.isDestroyed()) win.close();
    win = null;
    return { ok: false, error: 'Ecrã do cliente não detetado. Confirme o cabo do 2.º ecrã; se os dois mostram a mesma imagem, carregue em Windows + P e escolha «Expandir».' };
  }
  // Pode levar 10 s num PC lento, só na primeira vez: a publicidade abre já.
  void findPanels().catch(() => undefined);
  if (!win || win.isDestroyed()) win = create();
  else place();
  if (isMirrorPc() && fs.existsSync(helperFile())) startLive();
  return { ok: true };
}

/**
 * Pausa da publicidade: a caixa saiu da frente (minimizada, a imprimir, outro programa), bloqueada por
 * inatividade, o Windows bloqueado ou a adormecer. Num PC que trabalhava em «Duplicar» os ecrãs voltam ao
 * normal (o toque funciona em todo o lado, também na janela de imprimir e no ecrã de entrada do Windows) e a
 * publicidade volta quando TODOS os motivos acabarem.
 */
export type PauseReason = 'minimize' | 'away' | 'print' | 'lock' | 'windows-lock' | 'sleep';
const paused = new Set<PauseReason>();
let suspended = false;
export function suspendCustomerDisplay(reason: PauseReason = 'minimize'): void {
  // O motivo fica sempre anotado: se a publicidade só for ligada depois, já sabe que tem de esperar.
  paused.add(reason);
  if (suspended || !wanted || !isMirrorPc()) return;
  suspended = true; wanted = false;
  note(`pausa (${reason}): ecrãs a voltar a «Duplicar»`);
  if (win && !win.isDestroyed()) { win.setFullScreen(false); win.hide(); }
  void mirrorAgain();
}
export function resumeCustomerDisplay(...reasons: PauseReason[]): void {
  for (const r of reasons.length ? reasons : ['minimize'] as PauseReason[]) paused.delete(r);
  if (!suspended || paused.size) return;
  suspended = false; resumedAt = Date.now();
  note('fim da pausa: publicidade de volta');
  // No fim, o teclado e o leitor de códigos ficam na caixa, no campo onde se estava.
  void openCustomerDisplay().finally(() => { for (const ms of [500, 1500, 3000]) setTimeout(() => { if (wanted) focusHost(); }, ms); });
}

/** A caixa ficou sem o foco. Confirma-se daí a pouco: um aviso do Windows que aparece e some não mexe nos ecrãs. */
let leaving: NodeJS.Timeout | null = null, resumedAt = 0;
function hostLeft(ms = Date.now() - resumedAt < 6000 ? 2500 : 600): void {
  if (leaving) clearTimeout(leaving);
  leaving = setTimeout(() => {
    leaving = null; const h = deps?.host();
    if (!h || h.isDestroyed() || h.isFocused() || !(wanted || suspended)) return;
    // Os ecrãs ainda a mudar, um aviso da própria app ou o acerto do toque: vê-se outra vez daí a pouco.
    if (ownDialogs || Date.now() < holdUntil || Date.now() - changedAt < 1500 || settingPrimary) { hostLeft(800); return; }
    suspendCustomerDisplay('away');
  }, ms);
}
/** A caixa voltou a ter o foco: quem está nela já não está a imprimir, nem com o Windows bloqueado. */
let returning: NodeJS.Timeout | null = null;
function hostBack(): void {
  if (leaving) { clearTimeout(leaving); leaving = null; }
  if (returning) clearTimeout(returning);
  returning = setTimeout(() => {
    returning = null; const h = deps?.host();
    if (h && !h.isDestroyed() && h.isFocused()) { holdUntil = 0; resumeCustomerDisplay('away', 'print', 'minimize', 'windows-lock', 'sleep'); }
  }, 350);
}
/** A caixa mandou imprimir (`true`) ou acabou. Sem janela de impressão (impressora direta), a pausa acaba sozinha. */
export function hostPrinting(on: boolean): void {
  if (!on) { setTimeout(() => resumeCustomerDisplay('print'), 300); return; }
  if (!wanted) return;
  suspendCustomerDisplay('print');
  const still = () => { const h = deps?.host(); if (!paused.has('print')) return; if (!h || h.isDestroyed() || h.isFocused()) resumeCustomerDisplay('print'); else setTimeout(still, 2000); };
  setTimeout(still, 4000);
}
/**
 * Segue a janela da caixa. Tudo o que a tira da frente devolve os ecrãs a «Duplicar» (janela de imprimir, de
 * guardar ou escolher ficheiros, navegador, outro programa, minimizar); voltar a ela separa-os outra vez.
 * Mudar para a Gestão ou para o início fecha a publicidade: ao entrar de novo na caixa ela reabre sozinha.
 */
export function watchHost(h: BrowserWindow, isCashier: (url: string) => boolean): void {
  h.on('minimize', () => suspendCustomerDisplay('minimize'));
  h.on('restore', () => resumeCustomerDisplay('minimize'));
  h.on('blur', () => hostLeft());
  h.on('focus', hostBack);
  h.webContents.on('did-navigate', (_e, url) => { paused.delete('lock'); if (!isCashier(url) && (wanted || suspended)) { note('saiu da caixa para outro módulo'); closeCustomerDisplay(); } });
}
/** A publicidade está ligada (ou em pausa)? */
export const customerDisplayActive = () => wanted || suspended;

/**
 * A app vai fechar: fecha a publicidade e ESPERA que os ecrãs voltem a «Duplicar» (no máximo `ms`).
 * Antes a ordem seguia num processo à parte, que nem sempre chegava a correr: os ecrãs ficavam separados.
 */
export async function closeForQuit(ms = 6000): Promise<void> {
  const had = wanted || suspended;
  note(`a fechar a app (publicidade ${had ? 'ligada' : 'desligada'})`);
  wanted = false; suspended = false;
  if (win && !win.isDestroyed()) win.close();
  win = null;
  const h = deps?.host();
  try { if (h && !h.isDestroyed() && h.webContents.debugger.isAttached()) h.webContents.debugger.detach(); } catch { /* já solto */ }
  if (!had || process.platform !== 'win32' || !isMirrorPc() || screen.getAllDisplays().length < 2) return;
  await Promise.race([mirrorAgain(), new Promise((r) => setTimeout(r, ms))]);
  // Ainda separados (o Windows demorou ou recusou)? Fica a ordem num processo que sobrevive à app.
  if (screen.getAllDisplays().length > 1) mirrorAfterQuit();
}

export function closeCustomerDisplay(quitting = false): void {
  const had = wanted || (quitting && suspended);
  wanted = false; suspended = false;
  if (win && !win.isDestroyed()) win.close();
  win = null;
  const h = deps?.host();
  try { if (h && !h.isDestroyed() && h.webContents.debugger.isAttached()) h.webContents.debugger.detach(); } catch { /* já solto */ }
  if (quitting) { if (had) mirrorAfterQuit(); } else if (had) void mirrorAgain().finally(() => { if (!wanted && !suspended) stopLive(); });
  else stopLive();
}
