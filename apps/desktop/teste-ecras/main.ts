/**
 * Ecrã duplo num Windows REAL com dois monitores (virtuais): corre o customer-display.ts da app,
 * sem simular nada, e confirma onde ficam as janelas, o ecrã principal, a barra de tarefas e o que
 * se digita. Corre no CI (.github/workflows/windows-ecras.yml).
 */
import { app, BrowserWindow, screen } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as cd from '../src/main/customer-display';
import { store } from './settings';

const OUT = process.env.OUT || '.';
app.setPath('userData', path.join(OUT, 'ud'));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ps = (c: string) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { encoding: 'utf8', timeout: 60_000, windowsHide: true }).trim(); } catch (e) { return 'ERRO ' + String(e).slice(0, 200); } };
const WIN = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;`;
const primary = () => ps(`${WIN} $s=[Windows.Forms.Screen]::PrimaryScreen; $s.DeviceName`);
const taskbar = () => ps(`${WIN} Add-Type -Namespace L -Name T -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);'; $h=[L.T]::FindWindow('Shell_TrayWnd',[NullString]::Value); if($h -eq 0){'sem barra'}else{[Windows.Forms.Screen]::FromHandle($h).DeviceName}`);
const foto = (n: string) => ps(`${WIN} $v=[Windows.Forms.SystemInformation]::VirtualScreen; $b=New-Object Drawing.Bitmap $v.Width,$v.Height; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($v.Left,$v.Top,0,0,$b.Size); $b.Save('${path.join(OUT, n + '.png')}')`);

/** Toques e rato VERDADEIROS do Windows (InjectTouchInput / mouse_event), em pontos do ambiente de trabalho. */
const DEDO = `using System; using System.Runtime.InteropServices; using System.Threading;
public static class Dedo {
  [StructLayout(LayoutKind.Sequential)] struct P { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct R { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct Pi { public int type; public uint id, frame, flags; public IntPtr dev, win; public P px, hm, pxr, hmr; public uint time, hist; public int data; public uint keys; public ulong perf; public int change; }
  [StructLayout(LayoutKind.Sequential)] struct Ti { public Pi p; public uint flags, mask; public R c, cr; public uint orient, press; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool InitializeTouchInjection(uint n, uint m);
  [DllImport("user32.dll", SetLastError = true)] static extern bool InjectTouchInput(uint n, [In] Ti[] t);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  static string F(uint f, int x, int y) { var t = new Ti(); t.p.type = 2; t.p.id = 0; t.p.flags = f; t.p.px.x = x; t.p.px.y = y; t.mask = 7; t.orient = 90; t.press = 32000; t.c.l = x - 2; t.c.r = x + 2; t.c.t = y - 2; t.c.b = y + 2; return InjectTouchInput(1, new[] { t }) ? "" : "erro " + Marshal.GetLastWin32Error() + " "; }
  public static string Touch(int x, int y, int x2, int y2) {
    SetProcessDPIAware(); if (!InitializeTouchInjection(4, 3)) return "sem injecao " + Marshal.GetLastWin32Error();
    var e = F(0x10006, x, y); Thread.Sleep(40);
    int n = x == x2 && y == y2 ? 2 : 14;
    for (int i = 1; i <= n; i++) { e += F(0x20006, x + (x2 - x) * i / n, y + (y2 - y) * i / n); Thread.Sleep(16); }
    return e + F(0x40000, x2, y2);
  }
  static Ti T(uint id, uint f, int x, int y) { var t = new Ti(); t.p.type = 2; t.p.id = id; t.p.flags = f; t.p.px.x = x; t.p.px.y = y; t.mask = 7; t.orient = 90; t.press = 32000; t.c.l = x - 2; t.c.r = x + 2; t.c.t = y - 2; t.c.b = y + 2; return t; }
  // Dois dedos sobrepostos, como quem escreve depressa: o 2.º toca antes de o 1.º levantar.
  public static string Dois(int x, int y, int x2, int y2) {
    SetProcessDPIAware(); if (!InitializeTouchInjection(4, 3)) return "sem injecao"; bool b = true;
    b &= InjectTouchInput(1, new[] { T(0, 0x10006, x, y) }); Thread.Sleep(30);
    b &= InjectTouchInput(2, new[] { T(0, 0x20006, x, y), T(1, 0x10006, x2, y2) }); Thread.Sleep(30);
    b &= InjectTouchInput(2, new[] { T(0, 0x40000, x, y), T(1, 0x20006, x2, y2) }); Thread.Sleep(30);
    b &= InjectTouchInput(1, new[] { T(1, 0x40000, x2, y2) }); return b ? "" : "erro " + Marshal.GetLastWin32Error();
  }
  // Que janela está à frente e quem, dentro dela, recebe as teclas.
  [StructLayout(LayoutKind.Sequential)] struct Gui { public int cb; public uint f; public IntPtr active, focus, capture, menu, move, caret; public R rc; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref Gui g);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  static string N(IntPtr h) { var c = new System.Text.StringBuilder(200); GetClassName(h, c, 200); var t = new System.Text.StringBuilder(200); GetWindowText(h, t, 200); return h == IntPtr.Zero ? "nada" : c + " '" + t + "'"; }
  public static string Frente() { var g = new Gui(); g.cb = Marshal.SizeOf(g); GetGUIThreadInfo(0, ref g); return "ativa " + N(g.active) + ", teclas em " + N(g.focus); }
  public static string Rato(int x, int y, bool aosPoucos) {
    SetProcessDPIAware(); if (aosPoucos) for (int i = 20; i > 0; i--) { SetCursorPos(x + i * 6, y + i * 3); Thread.Sleep(20); }
    SetCursorPos(x, y); Thread.Sleep(60); mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero); return "";
  }
}`;
fs.writeFileSync(path.join(OUT, 'dedo.cs'), DEDO);
const dedo = (c: string) => ps(`Add-Type -Path '${path.join(OUT, 'dedo.cs')}'; [Dedo]::${c}`);

const linhas: string[] = [];
let erros = 0;
const log = (t: string) => { linhas.push(t); console.log(t); fs.writeFileSync(path.join(OUT, 'resultado.txt'), linhas.join('\n')); }; // já fica escrito, se a app prender
const fim = () => { log(erros ? `${erros} ERRO(S)` : 'TUDO CERTO'); fs.writeFileSync(path.join(OUT, 'resultado.txt'), linhas.join('\n')); app.exit(erros ? 1 : 0); };
setTimeout(() => { erros++; log('TEMPO ESGOTADO'); fim(); }, 1_100_000);

app.whenReady().then(async () => {
  const all = screen.getAllDisplays();
  log('ecrãs: ' + all.map((d) => `${d.id} ${d.bounds.x},${d.bounds.y} ${d.bounds.width}x${d.bounds.height} esc=${d.scaleFactor}`).join(' | '));
  if (all.length < 2) { erros++; log('ERRO: o Windows de teste só tem um ecrã'); fim(); return; }

  const P = screen.getPrimaryDisplay();
  const S = all.find((d) => d.id !== P.id)!;
  const host = new BrowserWindow({ ...P.workArea, frame: false, title: 'CAIXA', webPreferences: { sandbox: true } });
  await host.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<title>CAIXA</title><body style="background:#0a5;font:60px sans-serif;color:#fff">CAIXA<br><input id=i autofocus style="font-size:50px;width:80%"><button id=b style="position:fixed;left:55%;top:60%;width:30%;height:20%;font-size:40px">PAGAR</button><div id=r style="position:fixed;left:5%;top:35%;width:40%;height:60%;overflow:auto;background:#fff;color:#000"><div style="height:4000px">lista</div></div>'
    + '<script>window.n=0;b.addEventListener("click",()=>{n++;b.textContent="PAGAR "+n})</script>'));
  host.setFullScreen(true); host.focus();
  await wait(1500);
  cd.initCustomerDisplay({ host: () => host, url: () => 'data:text/html,<title>PUB</title><body style="background:navy;color:white;font:60px sans-serif">PUBLICIDADE', scheme: 'data' });

  cd.watchHost(host, (u) => !u.includes('GESTAO'));
  const pub = () => BrowserWindow.getAllWindows().find((w) => w !== host && !w.isDestroyed() && w.getTitle() !== 'AVISO');
  const onde = (w?: BrowserWindow) => (w ? screen.getDisplayMatching(w.getBounds()).id : 0);
  const cobre = (w: BrowserWindow) => { const b = w.getBounds(), d = screen.getDisplayMatching(b).bounds; return Math.abs(b.x - d.x) < 3 && Math.abs(b.y - d.y) < 3 && Math.abs(b.width - d.width) < 3 && Math.abs(b.height - d.height) < 3; };
  const ok = (c: boolean, t: string) => { if (!c) erros++; log(`${c ? 'OK  ' : 'ERRO'} ${t}  [caixa=${onde(host)} publicidade=${onde(pub())} principal=${screen.getPrimaryDisplay().id}]`); };
  /** Teclas REAIS do Windows: vão para onde está o teclado, não para onde o teste quer. */
  const digitar = async (txt: string) => {
    await host.webContents.executeJavaScript(`document.getElementById('i').value='';document.getElementById('i').focus()`);
    ps(`${WIN} [Windows.Forms.SendKeys]::SendWait('${txt}')`); await wait(500);
    return host.webContents.executeJavaScript(`document.getElementById('i').value`) as Promise<string>;
  };
  const conferir = async (t: string, ecra: number, n: string) => {
    ok(onde(host) === ecra && host.isFullScreen() && cobre(host), `${t}: a caixa enche o ecrã certo`);
    ok(!!pub() && pub()!.isVisible() && onde(pub()) !== ecra && cobre(pub()!), `${t}: a publicidade enche o outro ecrã`);
    ok(screen.getPrimaryDisplay().id === ecra, `${t}: o ecrã da caixa é o principal do Windows`);
    const [pr, tb] = [primary(), taskbar()];
    ok(tb === 'sem barra' || tb === pr, `${t}: a barra de tarefas está no ecrã da caixa (${tb}; principal ${pr})`);
    const v = await digitar('abc123');
    ok(v === 'abc123', `${t}: o que se digita entra na caixa («${v}»)`);
    foto(n);
  };

  /** Um ponto (fração do ecrã) num ecrã qualquer, em píxeis do ambiente de trabalho. */
  const ponto = (d: Electron.Display, x: number, y: number) => { const p = screen.dipToScreenPoint({ x: Math.round(d.bounds.x + d.bounds.width * x), y: Math.round(d.bounds.y + d.bounds.height * y) }); return `${p.x}, ${p.y}`; };
  const ler = (js: string) => host.webContents.executeJavaScript(js) as Promise<number>;
  const onScreen = (w: BrowserWindow) => screen.getDisplayMatching(w.getBounds());
  /** O painel tátil está na caixa, mas o Windows entrega o toque ao ecrã da publicidade. */
  const toques = async (t: string) => {
    const P2 = () => onScreen(pub()!), H = () => onScreen(host);
    await ler('n=0;r.scrollTop=0;0');
    const e1 = dedo(`Touch(${ponto(P2(), 0.7, 0.7)}, ${ponto(P2(), 0.7, 0.7)})`); await wait(600);
    ok(await ler('n') === 1, `${t}: toque entregue à publicidade carrega no botão da caixa (${await ler('n')}x) ${e1}`);
    dedo(`Touch(${ponto(P2(), 0.7, 0.7)}, ${ponto(P2(), 0.7, 0.7)})`); await wait(600);
    ok(await ler('n') === 2, `${t}: segundo toque no mesmo sítio também conta`);
    dedo(`Touch(${ponto(P2(), 0.2, 0.85)}, ${ponto(P2(), 0.2, 0.45)})`); await wait(2500); // a lista para de deslizar (o toque que a faz parar não carrega em nada)
    const y = await ler('r.scrollTop'); ok(y > 100, `${t}: arrastar o dedo desliza a lista da caixa (${Math.round(y)} px)`);
    dedo(`Touch(${ponto(H(), 0.7, 0.7)}, ${ponto(H(), 0.7, 0.7)})`); await wait(600);
    ok(await ler('n') === 3, `${t}: toque entregue à própria caixa conta uma só vez (${await ler('n') - 2}x)`);
    await ler('window.d=[];addEventListener("pointerdown",window.__pd=(e)=>d.push(Math.round(e.clientX/innerWidth*10)),true);0');
    const e2 = dedo(`Dois(${ponto(P2(), 0.6, 0.7)}, ${ponto(P2(), 0.8, 0.7)})`); await wait(500);
    const dd = await host.webContents.executeJavaScript('removeEventListener("pointerdown",__pd,true);d.join(",")') as string;
    ok(dd === '6,8', `${t}: dois dedos ao mesmo tempo: os dois chegam à caixa (${dd}) ${e2}`);
    await ler('document.activeElement.blur();0');
    dedo(`Touch(${ponto(P2(), 0.3, 0.14)}, ${ponto(P2(), 0.3, 0.14)})`); await wait(500);
    ok(await ler('document.activeElement.id === "i" ? 1 : 0') === 1, `${t}: tocar no campo de escrever põe lá o cursor`);
    const v = await digitar('q7w'); ok(v === 'q7w', `${t}: e o que se digita entra («${v}»)`);
    ok(onde(host) !== onde(pub()) && host.isFullScreen(), `${t}: tocar não muda a caixa de ecrã`);
  };

  const t0 = Date.now();
  log('abrir: ' + JSON.stringify(await cd.openCustomerDisplay()) + ` ${Date.now() - t0} ms`);
  await wait(15_000); // 1.ª vez: o Windows compila o ajudante
  await conferir('1. abrir', P.id, '1-abrir');

  const sw = await cd.swapDisplays(); ok(sw.ok, '2. a app confirma que o Windows trocou ' + (sw.error ?? '')); await wait(4000);
  await conferir('2. Trocar ecrãs', S.id, '2-trocar');

  await toques('2. depois de trocar');
  // O que a janela da publicidade recebeu do rato (senão o teste passava sem o rato lá ter chegado).
  await pub()!.webContents.executeJavaScript(`window.rato=[];['pointermove','pointerdown','pointerup','pointerleave'].forEach(k=>addEventListener(k,e=>rato.push(k.slice(7)+' '+e.pointerType+' '+e.clientX+','+e.clientY),true));0`);
  const rato = async () => (await pub()!.webContents.executeJavaScript('rato.splice(0)') as string[]);
  await ler('n=0;0');
  dedo(`Rato(${ponto(onScreen(pub()!), 0.7, 0.7)}, $true)`); await wait(500);
  const r1 = await rato(); const mede = r1.some((x) => x.startsWith('down'));
  // O Windows de teste não entrega o premir do rato a uma janela sem foco: aí não há o que medir.
  if (!mede) log(`     o rato não chega à publicidade neste Windows: painel do tipo rato NÃO MEDIDO (${r1.join(' | ')})`);
  ok(await ler('n') === 0, '2. rato verdadeiro em cima da publicidade não carrega na caixa');
  dedo(`Rato(${ponto(onScreen(host), 0.1, 0.1)}, $true)`); await wait(300); await ler('n=0;0');
  dedo(`Rato(${ponto(onScreen(pub()!), 0.58, 0.65)}, $false)`); await wait(500);
  log('     recebido: ' + (await rato()).join(' | '));
  if (mede) ok(await ler('n') === 1, `2. painel que se apresenta como rato carrega na caixa (${await ler('n')}x)`);
  host.webContents.setZoomFactor(1.25); await wait(500); await ler('n=0;0');
  dedo(`Touch(${ponto(onScreen(pub()!), 0.7, 0.7)}, ${ponto(onScreen(pub()!), 0.7, 0.7)})`); await wait(600);
  ok(await ler('n') === 1, '2. caixa ampliada a 125%: o toque acerta no mesmo sítio');
  host.webContents.setZoomFactor(1);

  void cd.swapDisplays(); await wait(9000);
  await conferir('3. trocar de volta', P.id, '3-voltar');
  await toques('3. trocar de volta');

  void cd.swapDisplays(); await wait(9000);
  // PC que trabalhava em «Duplicar»: sem publicidade, os dois ecrãs voltam a mostrar o mesmo.
  store.mirrorScreens = true;
  const aberto = async () => { for (let i = 0; i < 24 && !(pub()?.isVisible() && screen.getAllDisplays().length > 1); i++) await wait(500); await wait(5000); };
  cd.closeCustomerDisplay(); await wait(7000);
  const juntos = screen.getAllDisplays().length === 1;
  if (juntos) {
    ok(true, '4. desligar a publicidade: os dois ecrãs voltam a mostrar o mesmo'); foto('4-duplicado');
    const n0 = screen.getAllDisplays()[0].bounds;
    await ler('n=0;0'); dedo(`Touch(${ponto({ bounds: n0 } as Electron.Display, 0.7, 0.7)}, ${ponto({ bounds: n0 } as Electron.Display, 0.7, 0.7)})`); await wait(600);
    ok(await ler('n') === 1, '4. duplicado: o toque carrega na caixa');
  } else log('     este Windows de teste não duplica os monitores virtuais: NÃO MEDIDO (' + ps(`Add-Type -Path '${path.join(OUT, 'ud', 'ecras', 'ecras-3.dll')}'; [LpsEcras]::Topology(0x82)`) + ')');
  await cd.openCustomerDisplay(); await aberto();
  if (juntos) {
    ok(screen.getAllDisplays().length > 1, '4. ligar a publicidade: volta a separar os ecrãs');
    host.minimize(); cd.suspendCustomerDisplay(); await wait(7000);
    ok(screen.getAllDisplays().length === 1, '4. minimizar a caixa: os ecrãs voltam ao normal');
    host.restore(); cd.resumeCustomerDisplay(); await aberto(); host.setFullScreen(true); host.focus(); await wait(1500);
    ok(screen.getAllDisplays().length > 1 && !!pub()?.isVisible(), '4. reabrir a caixa: a publicidade volta');
  }
  await conferir('4. fechar e reabrir (escolha memorizada: ' + store.cashierDisplay + ')', S.id, '4-reabrir');

  // Segundo caminho para mudar o principal (quando o Windows recusa o primeiro).
  store.mirrorScreens = false;
  const outro = screen.getAllDisplays().find((d) => d.id !== screen.getPrimaryDisplay().id)!;
  const pt = screen.dipToScreenPoint({ x: outro.bounds.x, y: outro.bounds.y });
  cd.closeCustomerDisplay(); await wait(500);
  const mod = ps(`Add-Type -Path '${path.join(OUT, 'ud', 'ecras', 'ecras-3.dll')}'; [LpsEcras]::Modern(${pt.x}, ${pt.y})`); await wait(2500);
  ok(mod === 'ok' && screen.getPrimaryDisplay().id === outro.id, `segundo caminho muda o ecrã principal (${mod})`);
  store.cashierDisplay = cd.displayKey(screen.getAllDisplays().find((d) => d.id !== outro.id)!);
  await cd.keepCashierPrimary(); await wait(3000);
  ok(screen.getPrimaryDisplay().id !== outro.id, 'ao abrir a app sem publicidade: o ecrã da caixa volta a ser o principal');
  await cd.openCustomerDisplay(); await wait(5000);

  void cd.swapDisplays(); void cd.swapDisplays(); await wait(12_000);
  ok(onde(host) !== onde(pub()), '5. dois toques seguidos: nunca no mesmo ecrã');
  ok(screen.getPrimaryDisplay().id === onde(host), '5. dois toques seguidos: a caixa está no principal');
  const v = await digitar('xyz9'); ok(v === 'xyz9', `5. dois toques seguidos: digita-se na caixa («${v}»)`);
  foto('5-dois-toques');

  // ── 6. Inatividade: os monitores apagam-se e voltam (o Windows desliga-os ao fim de uns minutos) ──
  const idd = (on: 0 | 1) => ps(`$e=Get-ChildItem "$env:RUNNER_TEMP\\monitores" -Recurse -Filter deviceinstaller64.exe | Select-Object -First 1; Push-Location $e.DirectoryName; Start-Process $e.FullName -ArgumentList 'enableidd','${on}' -Wait -NoNewWindow; Pop-Location; 'feito'`);
  store.mirrorScreens = false;
  const antes = screen.getAllDisplays().length;
  log('     apagar um monitor: ' + idd(0)); await wait(8000);
  ok(screen.getAllDisplays().length < antes, `6. um monitor apagou-se (${screen.getAllDisplays().length} de ${antes})`);
  ok(!pub()?.isVisible() || onde(pub()) !== onde(host), '6. com um só ecrã, a publicidade nunca fica por cima da caixa');
  ok(host.isFullScreen() && cobre(host), '6. a caixa continua em ecrã inteiro no ecrã que ficou');
  { const v = await digitar('l0ck'); ok(v === 'l0ck', `6. com um ecrã: digita-se na caixa («${v}»)`); }
  log('     acender o monitor: ' + idd(1)); await wait(12_000);
  ps('DisplaySwitch.exe /extend'); await wait(6000); ps('Get-Process DisplaySwitch -ErrorAction SilentlyContinue | Stop-Process -Force');
  ok(screen.getAllDisplays().length >= 2, `6. o monitor voltou (${screen.getAllDisplays().length})`);
  for (let i = 0; i < 20 && !(pub()?.isVisible() && onde(pub()) !== onde(host)); i++) await wait(500);
  await wait(3000);
  ok(!!pub()?.isVisible() && onde(pub()) !== onde(host) && cobre(pub()!), '6. a publicidade volta sozinha ao outro ecrã');
  ok(screen.getPrimaryDisplay().id === onde(host), '6. a caixa continua no ecrã principal');
  { const v = await digitar('v0lta'); ok(v === 'v0lta', `6. depois de voltar: digita-se na caixa («${v}»)`); }
  await toques('6. depois de os monitores voltarem');
  foto('6-monitores-voltam');

  // ── 7. Caixa bloqueada por inatividade e Windows bloqueado (PC que trabalhava em «Duplicar») ──
  store.mirrorScreens = true;
  if (juntos) {
    cd.suspendCustomerDisplay('lock'); await wait(7000);
    ok(screen.getAllDisplays().length === 1, '7. caixa bloqueada: os ecrãs voltam a «Duplicar»');
    await ler('n=0;0'); const b0 = screen.getAllDisplays()[0];
    dedo(`Touch(${ponto(b0, 0.7, 0.7)}, ${ponto(b0, 0.7, 0.7)})`); await wait(600);
    ok(await ler('n') === 1, '7. bloqueada: o toque chega à caixa (para escrever o PIN)');
    cd.suspendCustomerDisplay('windows-lock'); cd.resumeCustomerDisplay('lock'); await wait(5000);
    ok(screen.getAllDisplays().length === 1, '7. Windows ainda bloqueado: os ecrãs continuam iguais');
    cd.resumeCustomerDisplay('windows-lock'); await aberto(); await wait(2000);
    ok(screen.getAllDisplays().length > 1 && !!pub()?.isVisible(), '7. desbloqueado: a publicidade volta');
    { const v = await digitar('pin1'); ok(v === 'pin1', `7. desbloqueado: digita-se na caixa («${v}»)`); }
    foto('7-desbloqueado');

    // ── 7b. Sair da caixa por qualquer caminho: «Duplicar»; voltar: «Estender», publicidade e escrita ──
    const ate = async (n: (x: number) => boolean, seg = 12) => { const t = Date.now(); while (Date.now() - t < seg * 1000) { if (n(screen.getAllDisplays().length)) return Date.now() - t; await wait(100); } return -1; };
    const voltou = async (t: string, txt: string) => {
      const ms = await ate((x) => x > 1, 20); await aberto();
      ok(ms >= 0 && !!pub()?.isVisible() && onde(pub()) !== onde(host), `${t}: ao voltar à caixa estende e a publicidade reaparece (${ms} ms)`);
      const v = await digitar(txt); ok(v === txt, `${t}: e escreve-se logo na caixa («${v}»)`);
    };
    // Outro programa à frente (navegador, bloco de notas…).
    ps('Start-Process notepad'); let ms = await ate((x) => x === 1);
    ok(ms >= 0 && !host.isFocused(), `7b. outro programa à frente: os ecrãs duplicam (${ms} ms)`); foto('7b-outro-programa');
    ps('Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force'); host.focus(); await voltou('7b. outro programa', 'nota1');
    // A janela de imprimir do Windows.
    const janelas = () => ps(`Add-Type -Namespace L -Name J -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);'; [L.J]::FindWindow('#32770',[NullString]::Value)`);
    // Quem tem o teclado do Windows (a janela à frente de todas).
    const frente = () => dedo('Frente()');
    // Primeiro sem mexer nos ecrãs (publicidade desligada): é a medida do que este Windows faz à tecla Esc.
    const esc = async () => { ps(`${WIN} [Windows.Forms.SendKeys]::SendWait('{ESC}')`); for (let i = 0; i < 5 && janelas() !== '0'; i++) await wait(500); return janelas() === '0'; };
    const fecha = () => ps(`Add-Type -Namespace L -Name F -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'; [void][L.F]::PostMessage([L.F]::FindWindow('#32770',[NullString]::Value),0x10,[IntPtr]::Zero,[IntPtr]::Zero)`);
    cd.closeCustomerDisplay(); await ate((x) => x === 1); await wait(3000); host.focus(); await wait(500);
    await host.webContents.executeJavaScript('setTimeout(()=>window.print(),60);0'); await wait(3000); log(`     sem publicidade, à frente: ${frente()}`);
    const semNos = janelas() !== '0' && await esc(); log(`     sem publicidade, a tecla Esc fecha a janela de imprimir: ${semNos ? 'sim' : 'não'}`); if (janelas() !== '0') fecha(); await wait(1500);
    host.focus(); await cd.openCustomerDisplay(); await aberto(); host.focus(); await wait(7000);
    await host.webContents.executeJavaScript('setTimeout(()=>window.print(),60);0'); await wait(150); log(`     à frente ao abrir: ${frente()}`); ms = await ate((x) => x === 1);
    const dlg = janelas();
    if (dlg !== '0') {
      ok(ms >= 0, `7b. janela de imprimir aberta: os ecrãs duplicam (${ms} ms)`); log(`     à frente depois de duplicar: ${frente()}`); await wait(1200); log(`     e daí a pouco: ${frente()}`); foto('7b-imprimir');
      const d0 = screen.getAllDisplays()[0]; log(`     janela ${dlg}, ecrãs ${screen.getAllDisplays().length}, ${d0.bounds.width}x${d0.bounds.height}`);
      const saiu = await esc(); if (semNos) ok(saiu, '7b. a janela de imprimir ficou com o teclado (fecha com Esc)'); else log(`     tecla Esc: NÃO MEDIDO (este Windows não a entrega nem sem nós); à frente: ${frente()}`);
      if (!saiu) fecha();
      await voltou('7b. imprimir', 'papel2');
    } else log(`     este Windows não abriu a janela de imprimir (sem impressora): só medido por outro programa`);
    // Impressora direta, sem janela: a pausa acaba sozinha.
    cd.hostPrinting(true); ms = await ate((x) => x === 1); ok(ms >= 0, `7b. a imprimir: duplica logo (${ms} ms)`); await voltou('7b. impressão sem janela', 'rapid3');
    // Um aviso que aparece e some não mexe nos ecrãs.
    { const n0 = screen.getAllDisplays().length; let mexeu = 0; const m = () => { mexeu++; }; screen.on('display-removed', m);
      const av = new BrowserWindow({ width: 300, height: 120, title: 'AVISO', alwaysOnTop: true }); av.focus(); await wait(250); av.destroy(); host.focus(); await wait(3500); screen.off('display-removed', m);
      ok(!mexeu && screen.getAllDisplays().length === n0, `7b. aviso que aparece e some: os ecrãs não mexem (${mexeu})`); }
    // Entrar com a caixa ainda bloqueada (depois de se atualizar): a publicidade espera pelo PIN.
    cd.closeCustomerDisplay(); await ate((x) => x === 1); cd.suspendCustomerDisplay('lock'); await cd.openCustomerDisplay(); await wait(5000);
    ok(screen.getAllDisplays().length === 1, '7b. caixa bloqueada ao abrir: os ecrãs ficam iguais até ao PIN');
    cd.resumeCustomerDisplay('lock'); await voltou('7b. PIN escrito', 'pin4');
    // Ir para a Gestão fecha a publicidade; de volta à caixa, a página volta a abri-la.
    const caixa = host.webContents.getURL(); await host.loadURL('data:text/html,<title>GESTAO</title>GESTAO'); ms = await ate((x) => x === 1);
    ok(ms >= 0 && !cd.customerDisplayActive(), `7b. passar para a Gestão: os ecrãs duplicam (${ms} ms)`);
    await host.loadURL(caixa); host.focus(); await cd.openCustomerDisplay(); await voltou('7b. de volta da Gestão', 'fim5');

    // ── 8. Fechar a app com a publicidade ligada: a app espera que os ecrãs voltem ao normal ──
    const tq = Date.now();
    await cd.closeForQuit();
    ok(screen.getAllDisplays().length === 1, `8. fechar a app: os ecrãs voltam a «Duplicar» antes de ela sair (${Date.now() - tq} ms)`);
    ok(Date.now() - tq < 8000, '8. fechar a app não demora mais de 8 s');
    foto('8-fechada');
  } else log('     7–8: este Windows não duplica os monitores virtuais: NÃO MEDIDO');
  fim();
}).catch((e) => { erros++; log('ERRO ' + (e?.stack || e)); fim(); });
