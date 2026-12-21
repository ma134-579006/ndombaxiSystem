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
const ps = (c: string) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { encoding: 'utf8' }).trim(); } catch (e) { return 'ERRO ' + String(e).slice(0, 200); } };
const WIN = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;`;
const primary = () => ps(`${WIN} $s=[Windows.Forms.Screen]::PrimaryScreen; $s.DeviceName`);
const taskbar = () => ps(`${WIN} Add-Type -Namespace L -Name T -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);'; $h=[L.T]::FindWindow('Shell_TrayWnd',[NullString]::Value); if($h -eq 0){'sem barra'}else{[Windows.Forms.Screen]::FromHandle($h).DeviceName}`);
const foto = (n: string) => ps(`${WIN} $v=[Windows.Forms.SystemInformation]::VirtualScreen; $b=New-Object Drawing.Bitmap $v.Width,$v.Height; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($v.Left,$v.Top,0,0,$b.Size); $b.Save('${path.join(OUT, n + '.png')}')`);

const linhas: string[] = [];
let erros = 0;
const log = (t: string) => { linhas.push(t); console.log(t); };
const fim = () => { log(erros ? `${erros} ERRO(S)` : 'TUDO CERTO'); fs.writeFileSync(path.join(OUT, 'resultado.txt'), linhas.join('\n')); app.exit(erros ? 1 : 0); };
setTimeout(() => { erros++; log('TEMPO ESGOTADO'); fim(); }, 240_000);

app.whenReady().then(async () => {
  const all = screen.getAllDisplays();
  log('ecrãs: ' + all.map((d) => `${d.id} ${d.bounds.x},${d.bounds.y} ${d.bounds.width}x${d.bounds.height} esc=${d.scaleFactor}`).join(' | '));
  if (all.length < 2) { erros++; log('ERRO: o Windows de teste só tem um ecrã'); fim(); return; }

  const P = screen.getPrimaryDisplay();
  const S = all.find((d) => d.id !== P.id)!;
  const host = new BrowserWindow({ ...P.workArea, frame: false, title: 'CAIXA', webPreferences: { sandbox: true } });
  await host.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<title>CAIXA</title><body style="background:#0a5;font:60px sans-serif;color:#fff">CAIXA<br><input id=i autofocus style="font-size:50px;width:80%">'));
  host.setFullScreen(true); host.focus();
  await wait(1500);
  cd.initCustomerDisplay({ host: () => host, url: () => 'data:text/html,<title>PUB</title><body style="background:navy;color:white;font:60px sans-serif">PUBLICIDADE', scheme: 'data' });

  const pub = () => BrowserWindow.getAllWindows().find((w) => w !== host && !w.isDestroyed());
  const onde = (w?: BrowserWindow) => (w ? screen.getDisplayMatching(w.getBounds()).id : 0);
  const cobre = (w: BrowserWindow) => { const b = w.getBounds(), d = screen.getDisplayMatching(b).bounds; return Math.abs(b.x - d.x) < 3 && Math.abs(b.y - d.y) < 3 && Math.abs(b.width - d.width) < 3 && Math.abs(b.height - d.height) < 3; };
  const ok = (c: boolean, t: string) => { if (!c) erros++; log(`${c ? 'OK  ' : 'ERRO'} ${t}  [caixa=${onde(host)} publicidade=${onde(pub())} principal=${screen.getPrimaryDisplay().id}]`); };
  /** Teclas REAIS do Windows: vão para onde está o teclado, não para onde o teste quer. */
  const digitar = async (txt: string) => {
    await host.webContents.executeJavaScript(`document.getElementById('i').value=''`);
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

  const t0 = Date.now();
  log('abrir: ' + JSON.stringify(await cd.openCustomerDisplay()) + ` ${Date.now() - t0} ms`);
  await wait(15_000); // 1.ª vez: o Windows compila o ajudante
  await conferir('1. abrir', P.id, '1-abrir');

  cd.swapDisplays(); await wait(9000);
  await conferir('2. Trocar ecrãs', S.id, '2-trocar');

  cd.swapDisplays(); await wait(9000);
  await conferir('3. trocar de volta', P.id, '3-voltar');

  cd.swapDisplays(); await wait(9000);
  cd.closeCustomerDisplay(); await wait(1000);
  await cd.openCustomerDisplay(); await wait(6000);
  await conferir('4. fechar e reabrir (escolha memorizada: ' + store.cashierDisplay + ')', S.id, '4-reabrir');

  cd.swapDisplays(); cd.swapDisplays(); await wait(12_000);
  ok(onde(host) !== onde(pub()), '5. dois toques seguidos: nunca no mesmo ecrã');
  ok(screen.getPrimaryDisplay().id === onde(host), '5. dois toques seguidos: a caixa está no principal');
  const v = await digitar('xyz9'); ok(v === 'xyz9', `5. dois toques seguidos: digita-se na caixa («${v}»)`);
  foto('5-dois-toques');
  fim();
}).catch((e) => { erros++; log('ERRO ' + (e?.stack || e)); fim(); });
