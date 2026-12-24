/**
 * App de brincar que se atualiza com o código verdadeiro (src/main/instalador.ts). Corre no CI (windows-atualizar.yml),
 * comandada por teste.mjs. MODO: `novo` (como a app faz), `antigo` (como fazia: fecha 0,8 s depois, sem confirmar) ou `descarga`.
 */
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { correDestacado, descarrega, esperaFechar, launchInstaller, pastaAtualizacao, q } from '../src/main/instalador';

const e = process.env;
app.setPath('userData', path.join(e.OUT!, e.PERFIL || 'perfil'));
const fim = (t: string, c = 0) => { fs.writeFileSync(path.join(e.OUT!, 'app-disse.txt'), t); app.exit(c); };
app.whenReady().then(async () => {
  fs.mkdirSync(pastaAtualizacao(), { recursive: true });
  if (e.MODO === 'descarga') {
    const p: number[] = [];
    await descarrega(e.URL_!, path.join(pastaAtualizacao(), 'Atualizacao-9.9.9-teste.exe'), e.SHA!, Number(e.TAM), (x) => { p.push(x.received); });
    // A barra nunca anda para trás.
    fim(JSON.stringify({ ok: true, passos: p.length, sobe: p.every((v, i) => !i || v >= p[i - 1]), ultimo: p[p.length - 1] }));
    return;
  }
  const w = new BrowserWindow({ fullscreen: true, backgroundColor: '#0f1626' });
  void w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="background:#0f1626;color:#fff;font:40px Segoe UI;display:grid;place-items:center;height:90vh">A app (versão antiga) · 100%'));
  await new Promise((r) => setTimeout(r, 800));
  const inst = path.join(pastaAtualizacao(), 'Atualizacao-9.9.9-teste.exe'); fs.copyFileSync(e.INSTALADOR!, inst);
  if (e.MODO === 'antigo') {
    await correDestacado(`${esperaFechar(process.pid)} & start "" /wait ${q(inst)} /currentuser --updated & if exist ${q(e.NOVO!)} (start "" ${q(e.NOVO!)})`, { LPS_NOVO: e.NOVO! });
    setTimeout(() => { app.quit(); }, Number(e.ESPERA ?? 800));
    return;
  }
  await launchInstaller(inst, '9.9.9', e.NOVO!);
  setTimeout(() => { app.quit(); }, 400);
  setTimeout(() => { app.exit(0); }, 10_000);
}).catch((x) => fim(`ERRO ${x?.stack || x}`, 1));
