/**
 * A app PUBLICADA, instalada como na loja, num Windows real com dois monitores (virtuais):
 *  1. a versão anterior atualiza-se e reabre sozinha;
 *  2. na Caixa, «Trocar ecrãs», o toque entregue ao ecrã errado e o que se digita.
 * Só usa o ecrã de entrada da Caixa: não inicia sessão nem envia nada. Corre no CI (windows-app.yml).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.env.OUT, NOVA = process.env.NOVA;
const DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'LPS Vendas'), EXE = path.join(DIR, 'LPS Vendas.exe');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (c, timeout = 60_000) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { encoding: 'utf8', timeout }).trim(); } catch (e) { return 'ERRO ' + String(e.message).slice(0, 300); } };
const F = 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;';
let erros = 0;
const linhas = [];
const log = (t) => { linhas.push(t); console.log(t); };
const ok = (c, t) => { if (!c) erros++; log(`${c ? 'OK  ' : 'ERRO'} ${t}`); return c; };
const fim = () => { log(erros ? `${erros} ERRO(S)` : 'TUDO CERTO'); fs.writeFileSync(path.join(OUT, 'app-resultado.txt'), linhas.join('\n')); process.exit(erros ? 1 : 0); };
setTimeout(() => { ok(false, 'tempo esgotado'); foto('tempo'); fim(); }, 14 * 60_000);

const main = fs.readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
fs.writeFileSync(path.join(OUT, 'dedo.cs'), /const DEDO = `([\s\S]*?)`;/.exec(main)[1]);
const dedo = (c) => ps(`Add-Type -Path '${path.join(OUT, 'dedo.cs')}'; [Dedo]::${c}`);
const foto = (n) => ps(`${F} $v=[Windows.Forms.SystemInformation]::VirtualScreen; $b=New-Object Drawing.Bitmap $v.Width,$v.Height; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($v.Left,$v.Top,0,0,$b.Size); $b.Save('${path.join(OUT, 'app-' + n + '.png')}')`);
const versao = () => ps(`(Get-Item '${EXE}' -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`).split('.').slice(0, 3).join('.');
const janela = () => ps(`@(Get-Process 'LPS Vendas' -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0}).Count`) !== '0';
const ecras = () => JSON.parse(ps(`${F} ConvertTo-Json -Compress @([Windows.Forms.Screen]::AllScreens | ForEach-Object { @{n=$_.DeviceName;p=$_.Primary;x=$_.Bounds.X;y=$_.Bounds.Y;w=$_.Bounds.Width;h=$_.Bounds.Height} })`));
const barra = () => ps(`${F} Add-Type -Namespace L -Name T -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);'; $h=[L.T]::FindWindow('Shell_TrayWnd',[NullString]::Value); if($h -eq 0){'sem barra'}else{[Windows.Forms.Screen]::FromHandle($h).DeviceName}`);

/** Página da app, pelo protocolo de depuração. */
async function pagina(filtro, seg = 90) {
  for (let i = 0; i < seg; i++) {
    const l = await fetch('http://127.0.0.1:9222/json', { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => []);
    const t = l.find((x) => x.type === 'page' && filtro(x.url));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      let id = 0;
      const espera = new Map();
      ws.onmessage = (m) => { const d = JSON.parse(m.data); espera.get(d.id)?.(d); espera.delete(d.id); };
      return async (js) => {
        const n = ++id;
        const p = new Promise((r) => espera.set(n, r));
        ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: js, awaitPromise: true, returnByValue: true } }));
        const d = await Promise.race([p, wait(90_000).then(() => ({ tempo: 1 }))]);
        if (d.tempo) throw new Error('sem resposta: ' + js.slice(0, 80));
        if (d.result?.exceptionDetails) throw new Error(d.result.exceptionDetails.exception?.description ?? 'erro na página');
        return d.result?.result?.value;
      };
    }
    await wait(1000);
  }
  throw new Error('página não encontrada');
}
const abrir = () => spawn(EXE, ['--remote-debugging-port=9222'], { detached: true, stdio: 'ignore' }).unref();
const fechar = async () => { ps(`Get-Process 'LPS Vendas' -ErrorAction SilentlyContinue | Stop-Process -Force`); await wait(4000); };

try {
  // ── 1. Atualização automática ──
  const antes = versao();
  log(`instalada: ${antes}; publicada: ${NOVA}`);
  abrir();
  if (antes !== NOVA) {
    const t0 = Date.now();
    let fechou = false, instalada = false;
    while (Date.now() - t0 < 6 * 60_000) {
      await wait(3000);
      if (!fechou && Date.now() - t0 > 20_000 && !(await fetch('http://127.0.0.1:9222/json', { signal: AbortSignal.timeout(3000) }).catch(() => null))) { fechou = true; log(`     fechou para instalar aos ${Math.round((Date.now() - t0) / 1000)} s`); foto('0-a-instalar'); }
      if (versao() === NOVA && !instalada) { instalada = true; log(`     instalada aos ${Math.round((Date.now() - t0) / 1000)} s`); }
      if (instalada && janela()) break;
    }
    ok(versao() === NOVA, `atualizou-se sozinha para a ${NOVA} (${versao()}) em ${Math.round((Date.now() - t0) / 1000)} s`);
    ok(janela(), 'reabriu sozinha');
    await wait(5000); foto('1-reaberta');
    await fechar(); abrir();
  }

  // ── 2. Ecrã duplo na Caixa ──
  const lanc = await pagina((u) => u.startsWith('ndombaxi://'));
  await wait(6000);
  await lanc(`setTimeout(()=>{location.href='ndombaxi://caixa/index.html'},50);0`);
  await wait(9000);
  const caixa = await pagina((u) => u.startsWith('ndombaxi://caixa') && !u.includes('ecra-cliente'));
  log('caixa: ' + await caixa('document.title + " | " + location.href + " | " + document.body.innerText.slice(0,120).replace(/\\s+/g," ")'));
  await caixa(`window.__t=[];addEventListener('click',(e)=>__t.push([e.clientX/innerWidth,e.clientY/innerHeight]),true);0`);
  log('publicidade: ' + JSON.stringify(await caixa('ndombaxi.customerDisplay.open()')));
  const pub = await pagina((u) => u.includes('ecra-cliente'), 40);
  await wait(14_000);
  const onde = async (p) => {
    const [x, y, w, h] = await p('[screenX+innerWidth/2,screenY+innerHeight/2,innerWidth,innerHeight]');
    const e = ecras().find((s) => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h);
    return { ...e, cheio: !!e && Math.abs(w - e.w) < 3 && Math.abs(h - e.h) < 3 };
  };

  const conferir = async (t, n) => {
    const c = await onde(caixa), p = await onde(pub);
    ok(c.n !== p.n && c.cheio && p.cheio, `${t}: caixa e publicidade enchem ecrãs diferentes (${c.n} / ${p.n})`);
    ok(c.p === true, `${t}: o ecrã da caixa é o principal do Windows`);
    const b = barra();
    ok(b === 'sem barra' || b === c.n, `${t}: barra de tarefas do lado da caixa (${b})`);
    // Toque entregue ao ecrã da publicidade.
    await caixa('__t.length=0;0');
    // Fundo do ecrã de entrada, à esquerda do cartão: não carrega em nenhum botão.
    const X = Math.round(p.x + p.w * 0.1), Y = Math.round(p.y + p.h * 0.7);
    const e = dedo(`Touch(${X}, ${Y}, ${X}, ${Y})`);
    await wait(900);
    const l = await caixa('__t');
    ok(l.length === 1 && Math.abs(l[0][0] - 0.1) < 0.01 && Math.abs(l[0][1] - 0.7) < 0.01, `${t}: o toque entra na caixa, no mesmo ponto (${JSON.stringify(l)}) ${e}`);
    // Um campo a sério do ecrã de entrada: tocar e escrever.
    const alvo = await caixa(`(()=>{document.activeElement?.blur();const i=[...document.querySelectorAll('input')].find(e=>e.offsetParent&&['text','email','search','tel',''].includes(e.getAttribute('type')||''));if(!i)return null;i.dataset.alvo=1;const r=i.getBoundingClientRect();return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerHeight]})()`);
    if (!alvo) { ok(false, `${t}: não há campo de texto no ecrã da caixa`); foto(n); return; }
    const x = Math.round(p.x + p.w * alvo[0]), y = Math.round(p.y + p.h * alvo[1]);
    dedo(`Touch(${x}, ${y}, ${x}, ${y})`);
    await wait(900);
    ps(`${F} [Windows.Forms.SendKeys]::SendWait('teste7')`);
    await wait(600);
    const v = await caixa(`(()=>{const i=document.querySelector('[data-alvo]');return i.value+(document.activeElement===i?'':' (sem cursor)')})()`);
    ok(/teste7$/i.test(v), `${t}: tocar num campo da caixa e escrever («${v}»)`);
    foto(n);
    ps(`${F} [Windows.Forms.SendKeys]::SendWait('{BACKSPACE 6}')`);
  };

  await conferir('abrir', '2-abrir');
  const a = (await onde(caixa)).n;
  const s1 = await caixa('ndombaxi.customerDisplay.swap()');
  ok(s1.ok, 'Trocar ecrãs: a app confirma ' + (s1.error ?? ''));
  await wait(5000);
  ok((await onde(caixa)).n !== a, 'Trocar ecrãs: a caixa mudou de ecrã');
  await conferir('depois de trocar', '3-trocar');
  const s2 = await caixa('ndombaxi.customerDisplay.swap()');
  ok(s2.ok, 'trocar de volta: a app confirma ' + (s2.error ?? ''));
  await wait(5000);
  ok((await onde(caixa)).n === a, 'trocar de volta: a caixa voltou');
  await conferir('trocar de volta', '4-voltar');
} catch (e) { ok(false, String(e?.stack || e)); foto('erro'); }
fim();
