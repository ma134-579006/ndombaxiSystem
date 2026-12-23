/**
 * ATUALIZAÇÃO AUTOMÁTICA num Windows real: a app fecha e tem de voltar SEMPRE na versão nova — PC lento, instalador que
 * falha à primeira, app que não abre à primeira, PowerShell proibido, nome de utilizador com acentos, internet que cai.
 * Uso (CI): node teste.mjs   ·   OUT = pasta de trabalho com electron, main.js, instalador.exe e nova.exe.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto'; import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
const OUT = process.env.OUT, EL = path.join(OUT, 'node_modules', 'electron', 'dist', 'electron.exe');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let mal = 0; const linhas = [];
const log = (t) => { linhas.push(t); console.log(t); }; const ok = (c, t) => { if (!c) mal++; log(`${c ? 'OK  ' : 'ERRO'} ${t}`); return c; };
const ps = (c) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { encoding: 'utf8', timeout: 60_000 }).trim(); } catch (e) { return 'ERRO ' + String(e.message).slice(0, 200); } };
const foto = (n) => ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $v=[Windows.Forms.SystemInformation]::VirtualScreen; $b=New-Object Drawing.Bitmap $v.Width,$v.Height; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($v.Left,$v.Top,0,0,$b.Size); $b.Save('${path.join(OUT, `foto-${n}.png`)}')`);
const ler = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const limpar = () => ps(`Get-Process | Where-Object { $_.Path -like '${OUT}*' -or $_.MainWindowTitle -like 'Instala*' } | Stop-Process -Force -ErrorAction SilentlyContinue`);

/** Corre um caso e devolve o que aconteceu. */
async function caso(nome, { env = {}, seg = 90, perfil = 'perfil', fotos = [] } = {}) {
  const dir = path.join(OUT, `caso-${nome}`); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const novo = path.join(dir, 'instalada', `App ${nome}.exe`), p = `${perfil}-${nome}`; fs.rmSync(path.join(OUT, 'app-disse.txt'), { force: true });
  const t0 = Date.now(); const c = spawn(EL, [path.join(OUT, 'main.js')], { stdio: 'ignore', env: { ...process.env, MODO: 'novo', PERFIL: p, NOVO: novo, INSTALADOR: path.join(OUT, 'instalador.exe'), LPS_F_APP: path.join(OUT, 'nova.exe'), LPS_F_DIR: dir, ...env } });
  let fechou = 0; c.on('exit', () => { fechou = Date.now() - t0; });
  const diario = path.join(OUT, p, 'atualizacao.log'); let abriu = 0; const tiradas = new Set();
  while (Date.now() - t0 < seg * 1000) {
    await wait(300); const l = ler(diario);
    for (const [n, marca, atraso = 600] of fotos) if (!tiradas.has(n) && l.includes(marca)) { tiradas.add(n); await wait(atraso); foto(n); }
    if (fs.existsSync(path.join(dir, 'aberta.txt')) && !abriu) abriu = Date.now() - t0;
    if (/app aberta na versão|não foi possível instalar sozinho/.test(l) || (env.MODO === 'antigo' && abriu)) break;
  }
  await wait(700);
  const r = { fechou, abriu, instalou: Number(ler(path.join(dir, 'instalador.txt')) || 0), abertas: Number(ler(path.join(dir, 'aberta.txt')) || 0), args: ler(path.join(dir, 'args.txt')).trim().split('\n')[0], diario: ler(diario), existe: fs.existsSync(novo), disse: ler(path.join(OUT, 'app-disse.txt')) };
  limpar(); await wait(800); return r;
}
/** PC lento: processador e disco ocupados, como logo a seguir a gravar 190 MB com o antivírus a ler. */
const carga = () => { const n = os.cpus().length * 3; const ps = Array.from({ length: n }, (_, i) => spawn(process.execPath, ['-e', i % 3 ? 'for(;;);' : `const fs=require('fs');const b=Buffer.alloc(8<<20,1);for(;;){fs.writeFileSync('${path.join(OUT, `lixo${i}`).replace(/\\/g, '/')}',b)}`], { stdio: 'ignore' })); return () => ps.forEach((p) => p.kill()); };

try {
  const a = await caso('normal', { fotos: [['1-acompanhante', 'a postos'], ['2-instalador', 'tentativa 1', 1500], ['3-aberta', 'app aberta']] });
  ok(a.instalou === 1 && a.abertas === 1, `normal: instala uma vez e abre uma vez (app fechou aos ${a.fechou} ms, nova aberta aos ${a.abriu} ms)`);
  ok(a.args === '/currentuser --updated', `normal: sem administrador nem cliques (${a.args})`);
  ok(/a postos em \d+ ms; a app vai fechar[\s\S]*a postos para a versão/.test(a.diario) || /a postos para a versão[\s\S]*a app vai fechar/.test(a.diario), 'normal: a app só fecha depois de o acompanhante dar sinal');
  const b = await caso('falha2', { env: { LPS_F_FALHAS: '2' } }); ok(b.instalou === 3 && b.abertas === 1, `instalador que falha duas vezes: repete e abre (${b.instalou} tentativas)`);
  const c = await caso('app-rebenta', { env: { LPS_F_APPFALHAS: '1' } }); ok(c.abertas === 2 && /app aberta/.test(c.diario), `app que não abre à primeira: volta a abri-la (${c.abertas}x)`);
  const d = await caso('nunca', { env: { LPS_F_FALHAS: '9' }, fotos: [['4-desistiu', 'não foi possível', 300]] }); ok(d.instalou === 3 && /não foi possível instalar sozinho/.test(d.diario), `instalador que nunca acaba: 3 tentativas e fica com os botões (${d.instalou})`);
  const f = await caso('acentos', { perfil: 'João & Maria (loja) ção' }); ok(f.abertas === 1, 'nome de utilizador com acentos, espaços, & e parênteses');

  // Antes e depois, no mesmo PC lento.
  const parar = carga(); await wait(4000);
  let antigo = 0, novo = 0; const N = 6;
  for (let i = 0; i < N; i++) { const r = await caso(`antigo${i}`, { env: { MODO: 'antigo', ESPERA: '0' }, seg: 45 }); if (r.abertas) antigo++; }
  for (let i = 0; i < N; i++) { const r = await caso(`lento${i}`, { seg: 150 }); if (r.abertas === 1) novo++; else log(r.diario); }
  parar(); log(`     PC lento, como era (fecha sem confirmar): abriu ${antigo} de ${N}`);
  ok(novo === N, `PC lento, como ficou: abriu ${novo} de ${N}`);

  // PowerShell proibido (política da empresa, antivírus): segue pelo cmd.
  const reg = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\powershell.exe';
  execFileSync('reg', ['add', reg, '/v', 'Debugger', '/d', 'C:\\nao-existe.exe', '/f']);
  const g = await caso('sem-powershell', { seg: 110, env: { ESPERA: '0' } }).finally(() => execFileSync('reg', ['delete', reg, '/f']));
  await wait(3000); ok(Number(ler(path.join(OUT, 'caso-sem-powershell', 'aberta.txt')) || 0) === 1, `PowerShell proibido: instala na mesma (${/cmd a postos/.test(g.diario) ? 'pelo cmd' : g.diario.slice(-300)})`);

  // Internet que cai: 6 cortes a meio; não recomeça do princípio.
  const corpo = crypto.randomBytes(24 << 20), sha = crypto.createHash('sha256').update(corpo).digest('hex'); let cortes = 0, enviados = 0;
  const srv = http.createServer((q, s) => {
    const de = Number(/bytes=(\d+)-/.exec(q.headers.range ?? '')?.[1] ?? 0); s.writeHead(de ? 206 : 200, { 'Content-Length': corpo.length - de, ...(de ? { 'Content-Range': `bytes ${de}-${corpo.length - 1}/${corpo.length}` } : {}) });
    const ate = cortes < 6 ? Math.min(corpo.length, de + (4 << 20)) : corpo.length; cortes++; let i = de;
    const t = setInterval(() => { if (i >= ate) { clearInterval(t); if (ate < corpo.length) q.socket.destroy(); else s.end(); return; } const x = corpo.subarray(i, Math.min(ate, i + 262144)); enviados += x.length; i += x.length; s.write(x); }, 4);
    s.on('close', () => clearInterval(t)); // quem desligou já não recebe mais nada
  }).listen(0, '127.0.0.1'); await wait(300);
  const url = `http://127.0.0.1:${srv.address().port}/x.exe`, baixa = async (n, env = {}) => { fs.rmSync(path.join(OUT, 'app-disse.txt'), { force: true }); const p = spawn(EL, [path.join(OUT, 'main.js')], { stdio: 'ignore', env: { ...process.env, MODO: 'descarga', PERFIL: 'descarga', URL_: url, SHA: sha, TAM: String(corpo.length), ...env } }); for (let i = 0; i < n * 5 && !fs.existsSync(path.join(OUT, 'app-disse.txt')); i++) await wait(200); await wait(300); p.kill(); return ler(path.join(OUT, 'app-disse.txt')); };
  const r1 = JSON.parse((await baixa(80)) || '{}'); ok(r1.ok && r1.sobe && r1.ultimo === corpo.length, `internet que cai 6 vezes: acaba sozinha e a barra nunca volta atrás (${JSON.stringify(r1)})`);
  ok(enviados < corpo.length * 1.25, `sem descarregar outra vez o que já tinha (${(enviados / 1048576).toFixed(1)} MB para ${corpo.length / 1048576} MB)`);
  const antes = enviados; const r2 = JSON.parse((await baixa(20)) || '{}'); ok(r2.ok && enviados === antes, 'já descarregado: não volta a gastar internet');
  const r3 = await baixa(25, { TAM: String(corpo.length + 5), SHA: 'f'.repeat(64) }); ok(/publicada mudou|oficial/.test(r3) && enviados - antes < 8 << 20, `saiu outra versão a meio: para logo (${((enviados - antes) / 1048576).toFixed(1)} MB)`);
  srv.close();
} catch (e) { ok(false, String(e?.stack || e)); foto('erro'); }
log(mal ? `${mal} ERRO(S)` : 'TUDO CERTO'); fs.writeFileSync(path.join(OUT, 'resultado.txt'), linhas.join('\n')); process.exit(mal ? 1 : 0);
