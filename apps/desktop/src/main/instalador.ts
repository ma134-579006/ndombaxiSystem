/**
 * DESCARREGAR E INSTALAR a versão nova — a parte comum ao LPS Vendas (updater.ts) e ao LPS Kwanza do Windows
 * (kwanza/main.cjs). Não decide nada: quem chama já confirmou a versão publicada, o endereço oficial e o SHA-256.
 */
import { app, net } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ACOMPANHANTE } from './acompanhante';

export interface InstallProgress { received: number; total: number }

/**
 * Diário da atualização (userData/atualizacao.log): o que se descarregou, quando o instalador arrancou, como acabou.
 * Num posto sem consola é a única forma de saber porque uma atualização não ficou feita.
 */
export const pastaAtualizacao = () => path.join(app.getPath('userData'), 'atualizacao');
const diario = () => path.join(app.getPath('userData'), 'atualizacao.log');
export function nota(t: string): void {
  try {
    const f = diario();
    if (fs.existsSync(f) && fs.statSync(f).size > 300_000) fs.renameSync(f, `${f}.1`);
    fs.appendFileSync(f, `${new Date().toISOString()} [app ${app.getVersion()}] ${t}\r\n`);
  } catch { /* sem disco: segue */ }
}
const tamanho = (f: string): number => { try { return fs.statSync(f).size; } catch { return 0; } };
export const apaga = (f: string): void => { try { fs.unlinkSync(f); } catch { /* não existe ou em uso */ } };
const espera = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/**
 * Uma ligação: descarrega o que FALTA para o ficheiro (retoma onde ficou, com «Range»). Funciona no Electron 22
 * (Windows 7) e atuais. Nunca fica pendurada: ligação interrompida, erro de disco ou 60 s sem dados → rejeita, e o que
 * já chegou fica guardado para a tentativa seguinte.
 */
function descarregaResto(url: string, parte: string, esperado: number, onProgress: (p: InstallProgress) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tinha = tamanho(parte);
    let settled = false;
    let idle: NodeJS.Timeout | null = null;
    let out: fs.WriteStream | null = null;
    // Redirecionamentos só para https do GitHub (releases → servidor de ficheiros).
    const req = net.request({ url, method: 'GET', redirect: 'manual' });
    if (tinha > 0) req.setHeader('Range', `bytes=${tinha}-`);
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      try { req.abort(); } catch { /* já terminou */ }
      // O que já está escrito fica em disco antes de se voltar a tentar.
      if (out) out.end(() => reject(e)); else reject(e);
    };
    req.on('redirect', (_status: number, _method: string, to: string) => {
      let ok = false;
      try { const u = new URL(to); ok = u.protocol === 'https:' && /(^|\.)(github\.com|githubusercontent\.com)$/i.test(u.hostname); } catch { ok = false; }
      if (ok) req.followRedirect(); else fail(new Error('Redirecionamento não oficial'));
    });
    const bump = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => fail(new Error('Ligação parada (60 s sem dados)')), 60_000); };
    bump();
    req.on('response', (res) => {
      const cab = (n: string) => ([] as string[]).concat(res.headers[n] ?? [])[0] ?? '';
      // 416: o que está em disco já não serve (o ficheiro publicado mudou) → recomeça do princípio.
      if (res.statusCode === 416) { apaga(parte); fail(new Error('A recomeçar a descarga')); return; }
      if (res.statusCode !== 200 && res.statusCode !== 206) { fail(new Error(`HTTP ${res.statusCode}`)); return; }
      const retoma = res.statusCode === 206 && new RegExp(`^bytes ${tinha}-`).test(cab('content-range'));
      if (res.statusCode === 206 && !retoma) { apaga(parte); fail(new Error('A recomeçar a descarga')); return; }
      const resto = Number(cab('content-length'));
      let received = retoma ? tinha : 0;
      const total = Number.isFinite(resto) && resto > 0 ? received + resto : esperado;
      // Saiu outra versão entretanto (o endereço «latest» já é de outro ficheiro): quem chama volta a perguntar qual é.
      if (esperado > 0 && total > 0 && total !== esperado) { apaga(parte); fail(Object.assign(new Error('A versão publicada mudou'), { fim: true })); return; }
      const w = fs.createWriteStream(parte, { flags: retoma ? 'a' : 'w' });
      out = w;
      w.on('error', (e) => { out = null; fail(e); });
      let last = 0;
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        bump();
        received += chunk.length;
        // Respeita o disco: pausa a rede enquanto o ficheiro não escoa.
        // (o IncomingMessage do Electron é um Readable em execução; os tipos não o dizem)
        const flow = res as unknown as { pause?: () => void; resume?: () => void };
        if (!w.write(chunk) && flow.pause && flow.resume) { flow.pause(); w.once('drain', () => flow.resume?.()); }
        const now = Date.now();
        if (now - last > 120) { last = now; onProgress({ received, total }); }
      });
      res.on('aborted', () => fail(new Error('Ligação interrompida')));
      res.on('error', (e: Error) => fail(e));
      res.on('end', () => {
        if (settled) return;
        if (total > 0 && received !== total) { fail(new Error('Ligação interrompida')); return; }
        settled = true;
        if (idle) clearTimeout(idle);
        w.end(() => { onProgress({ received, total: total || received }); resolve(); });
      });
    });
    req.on('error', (e) => fail(e));
    req.end();
  });
}

/**
 * Traz o instalador até ao fim, por mais que a internet falhe: enquanto for avançando, volta a ligar sozinha e continua
 * de onde parou (são quase 200 MB; antes, um corte aos 90 % recomeçava do zero). Só desiste depois de 8 tentativas
 * seguidas sem receber nada; a próxima continua na mesma do ponto onde ficou, mesmo depois de reiniciar o computador.
 */
export async function descarrega(url: string, dest: string, sha: string, esperado: number, onProgress: (p: InstallProgress) => void): Promise<void> {
  if (tamanho(dest) > 0 && await sha256File(dest) === sha) { nota('instalador já estava descarregado e certo'); return; }
  apaga(dest);
  const parte = `${dest}.parte`;
  const t0 = Date.now(), inicio = tamanho(parte);
  nota(`a descarregar${inicio ? `, a continuar dos ${Math.round(inicio / 1048576)} MB` : ''}`);
  for (let vazias = 0; ;) {
    const antes = tamanho(parte);
    try {
      if (!(esperado > 0 && antes === esperado)) await descarregaResto(url, parte, esperado, onProgress);
      // Integridade: o SHA-256 publicado pelo GitHub tem de bater certo.
      if (await sha256File(parte) === sha) { fs.renameSync(parte, dest); nota(`descarregado e verificado em ${Math.round((Date.now() - t0) / 1000)} s`); return; }
      apaga(parte);
      nota('o ficheiro recebido não é o oficial (SHA-256 diferente)');
      throw Object.assign(new Error('O ficheiro descarregado não é o oficial (verificação falhou)'), { fim: true });
    } catch (e) {
      if ((e as { fim?: boolean }).fim) throw e;
      vazias = tamanho(parte) > antes ? 0 : vazias + 1;
      nota(`ligação: ${(e as Error).message} (${Math.round(tamanho(parte) / 1048576)} MB em disco)`);
      if (vazias >= 8) throw e;
      await espera(Math.min(30_000, 2000 * (vazias + 1)));
    }
  }
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// ── Onde fica a app depois de atualizar ──────────────────────────────────────
//
// A atualização instala SEMPRE no perfil do utilizador (`/currentuser`): é a
// única forma de atualizar sem o Windows pedir a senha de administrador.
// Postos instalados «para todos os utilizadores» (C:\Program Files) ficavam com
// DUAS cópias: a nova no perfil e a antiga em Program Files, que é a do ícone
// público do ambiente de trabalho → a pessoa voltava à versão antiga e acabava
// por atualizar à mão. Por isso: (1) reabre-se SEMPRE a cópia do perfil e
// (2) a cópia antiga de Program Files é removida uma vez (ver mais abaixo).

export const q = (s: string) => `"${s}"`;
const cmdExe = () => process.env.ComSpec || 'cmd.exe';

export function naPastaDoUtilizador(exe: string): boolean {
  const la = process.env.LOCALAPPDATA;
  return !!la && exe.toLowerCase().startsWith(path.resolve(la).toLowerCase() + path.sep);
}

/** O executável que a atualização deixa instalado (no perfil do utilizador). */
function exeDepoisDeAtualizar(): string {
  const exe = app.getPath('exe');
  const la = process.env.LOCALAPPDATA;
  if (naPastaDoUtilizador(exe) || !la) return exe;
  return path.join(la, 'Programs', path.basename(path.dirname(exe)), path.basename(exe));
}

// Ferramentas do Windows pelo caminho COMPLETO: no PATH pode haver outras com o
// mesmo nome (ex.: o `find` do Git), que não fazem o mesmo.
export const sys = (exe: string) => `"%SystemRoot%\\System32\\${exe}"`;
/** Espera (até ~30 s) que ESTA app feche — o instalador não pode ser filho dela. */
export const esperaFechar = (pid: number) => `(for /l %i in (1,1,30) do (${sys("tasklist.exe")} /fi "PID eq ${pid}" | ${sys("find.exe")} "${pid}" >nul && ${sys("PING.EXE")} -n 2 127.0.0.1 >nul))`;

/**
 * Corre um comando do cmd escondido, que SOBREVIVE ao fecho desta app.
 *
 * Testado no Windows: com `detached` o cmd arranca sem consola e os ciclos com
 * `|` (tasklist | find) falham em silêncio; sem `detached` o Node/Electron mete
 * o filho num «job» que o Windows mata quando a app fecha. Por isso há DOIS cmd:
 * o primeiro (no job, consola escondida) arranca o segundo, que fica FORA do job
 * (o job permite «breakaway» silencioso) e herda a consola escondida. A linha
 * vai numa variável de ambiente e é expandida com `!…!` DEPOIS de o primeiro cmd
 * a analisar — assim os `&` dela só são lidos pelo segundo.
 */
export function correDestacado(linha: string, env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(cmdExe(), ['/d', '/v:on', '/c', 'cmd /d /s /c "!LPS_LINHA!"'], {
        stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
        env: { ...process.env, ...env, LPS_LINHA: linha },
      });
      child.once('error', reject); // antivírus, EACCES, ENOENT… → a app NÃO fecha
      child.once('spawn', () => { child.unref(); resolve(); });
    } catch (e) {
      reject(e);
    }
  });
}

/** Espera que o ajudante diga que está vivo (escreve o ficheiro). */
async function esperaSinal(f: string, ms: number): Promise<boolean> {
  for (const fim = Date.now() + ms; Date.now() < fim;) { if (fs.existsSync(f)) return true; await espera(150); }
  return fs.existsSync(f);
}

/**
 * ENTREGA A INSTALAÇÃO A UM ACOMPANHANTE e só depois deixa a app fechar.
 *
 * A app fechava 0,8 s depois de mandar abrir o instalador, sem saber se a ordem tinha chegado. Num PC lento (disco ocupado
 * com os 190 MB acabados de escrever, antivírus) o Windows ainda não tinha arrancado o processo que sobrevive à app: matava-o
 * com ela, e não abria mais nada. Agora espera-se pelo sinal desse processo; sem sinal, a app não fecha.
 *
 * O acompanhante (acompanhante.ts) mostra uma janela «A instalar…», corre o instalador à vista (só a barra: `--updated` salta as
 * páginas, sem administrador: `/currentuser`), confirma que a versão nova ficou mesmo instalada, repete se falhar e abre a app.
 * Se o PowerShell estiver proibido neste Windows, a mesma ordem segue pelo cmd, também com sinal.
 */
export async function launchInstaller(file: string, versao: string, novo = exeDepoisDeAtualizar()): Promise<void> {
  const atual = app.getPath('exe');
  const dir = pastaAtualizacao();
  const guiao = path.join(dir, 'acompanhante.ps1');
  fs.writeFileSync(guiao, `\ufeff${ACOMPANHANTE}`); // com BOM: o PowerShell do Windows lê os acentos
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const caminhos: [string, number, (sinal: string) => string][] = [
    ['acompanhante', 45_000, () => `${q(powershell)} -NoLogo -NoProfile -ExecutionPolicy Bypass -STA -File ${q(guiao)}`],
    ['cmd', 20_000, (sinal) => `echo cmd> ${q(sinal)} & ${esperaFechar(process.pid)} & if not exist ${q(`${sinal}.nao`)} (`
      // Os parênteses à volta do «if» são precisos: sem eles, o cmd só abria a app quando o instalador falhava.
      + `start "" /wait ${q(file)} /currentuser --updated & (if errorlevel 1 (${sys('PING.EXE')} -n 6 127.0.0.1 >nul & start "" /wait ${q(file)} /currentuser --updated))`
      + ` & if exist ${q(novo)} (start "" ${q(novo)}) else (start "" ${q(atual)}))`],
  ];
  for (const [nome, ms, linha] of caminhos) {
    const sinal = path.join(dir, `sinal-${process.pid}-${nome}`);
    apaga(sinal); apaga(`${sinal}.nao`);
    const t0 = Date.now();
    try {
      await correDestacado(linha(sinal), {
        LPS_PID: String(process.pid), LPS_INST: file, LPS_NOVO: novo, LPS_ATUAL: atual, LPS_VERSAO: versao, LPS_LOG: diario(), LPS_SINAL: sinal, LPS_NOME: app.getName(),
      });
      if (await esperaSinal(sinal, ms)) { nota(`${nome} a postos em ${Date.now() - t0} ms; a app vai fechar`); return; }
      nota(`${nome} não deu sinal em ${ms / 1000} s`);
    } catch (e) { nota(`${nome} não arrancou: ${(e as Error).message}`); }
    // Se ainda vier a arrancar, desiste: nunca dois instaladores ao mesmo tempo.
    try { fs.writeFileSync(`${sinal}.nao`, ''); } catch { /* segue */ }
  }
  throw new Error('O Windows não deixou abrir o instalador. A app continua aberta e volta a tentar.');
}
