/**
 * Verificação de atualizações — lado do processo principal.
 *
 * A decisão de trancar ou não **não está aqui**: está em `@nexus/update-core`,
 * partilhada com o Gestor, a Caixa e o Android. Se cada um decidisse à sua
 * maneira, mais cedo ou mais tarde um deles trancava alguém que os outros
 * deixavam trabalhar.
 *
 * Regras vindas do desenho do produto, e a razão de cada uma:
 *   • Corre em segundo plano ao arrancar e NUNCA atrasa a abertura da app. Quem
 *     abre a caixa às 8h tem clientes à espera — não pode ficar preso num ecrã
 *     "a verificar atualizações".
 *   • Falhar é normal e silencioso. Sem internet, a app abre e trabalha. Um erro
 *     de atualização jamais pode impedir alguém de vender.
 *   • O download NUNCA aponta diretamente para o Drive/Mega. Mandamos sempre o
 *     utilizador à página oficial de downloads: é lá que estão o hash e a
 *     assinatura para ele confirmar que o ficheiro não foi trocado no caminho.
 */
import { mainFetch, PLATFORM } from './compat';
import { app, BrowserWindow, dialog, net, shell } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decideUpdate, isOfficialInstallerUrl, isSafeDownloadPage, type UpdateDecision } from '@nexus/update-core';
import { CLOUD_APIS, readSettings } from './settings';

/**
 * Página oficial de downloads, usada só como ÚLTIMO recurso.
 *
 * O botão "Atualizar Agora" nunca pode ficar morto: se a rede caiu entre o
 * momento em que se decidiu trancar e o clique do utilizador, ele ficaria preso
 * num ecrã sem saída. É o nosso próprio site, e a mesma página para onde a
 * publicação normal aponta.
 */
const PAGINA_OFICIAL = 'https://lpsvendas.com.de/baixar';

/** Última decisão conhecida — para o clique não depender de haver rede. */
let ultimaDecisao: UpdateDecision | null = null;

export function lastDecision(): UpdateDecision | null {
  return ultimaDecisao;
}

/** Pergunta ao servidor oficial. Devolve sempre — nunca lança. */
export async function checkForUpdates(): Promise<UpdateDecision> {
  const current = app.getVersion();
  const { apiUrl } = readSettings();

  let raw: unknown = null;
  // O servidor guardado e, se não responder, os da nuvem por ordem (Render ⇄ Railway).
  for (const base of [...new Set([apiUrl, ...CLOUD_APIS].filter(Boolean))]) {
    if (raw) break;
    try {
      const ctrl = new AbortController();
      // Curto de propósito: isto corre em segundo plano e não interessa a
      // ninguém esperar 30 s por uma verificação.
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      try {
        const res = await mainFetch(`${base}/downloads/latest?platform=${PLATFORM}`, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json' },
        });
        if (res.ok) raw = await res.json();
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Sem rede, DNS em baixo, servidor a dormir: a app segue o seu caminho.
      raw = null;
    }
  }

  const decision = decideUpdate(current, raw, { platform: PLATFORM });
  // Só se guarda uma decisão COM conteúdo: uma verificação falhada (offline) não
  // pode apagar o que já se sabia — senão o botão ficava sem destino.
  if (decision.release) ultimaDecisao = decision;
  return decision;
}

/**
 * Abre a página OFICIAL de downloads no navegador do sistema e diz se
 * conseguiu. Só `https` — sem isto, um servidor comprometido podia devolver um
 * `file://` e transformar a atualização num vetor de execução na máquina do
 * cliente.
 */
export async function openDownloadPage(url?: string | null): Promise<boolean> {
  const alvo = isSafeDownloadPage(url) ? url : PAGINA_OFICIAL;
  try {
    await shell.openExternal(alvo);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encerra a aplicação em segurança depois de encaminhar para o download.
 *
 * O atraso não é decoração: dá tempo ao navegador para abrir antes de a janela
 * desaparecer. Fechar no mesmo instante deixava o utilizador a olhar para o
 * ambiente de trabalho sem perceber se alguma coisa aconteceu.
 */
export function quitAfterUpdatePrompt(): void {
  setTimeout(() => { app.quit(); }, 1500);
}

/** Verifica em segundo plano e avisa a janela quando houver novidade. */
export function scheduleUpdateCheck(win: BrowserWindow): void {
  const run = async () => {
    const decision = await checkForUpdates();
    if (decision.state !== 'none' && !win.isDestroyed()) {
      win.webContents.send('ndombaxi:update-available', decision);
    }
  };
  // 5 s depois de abrir — a app já está a ser usada, ninguém repara.
  setTimeout(() => { void run(); }, 5_000);
  // TEMPO REAL: de 30 em 30 s — uma versão publicada chega às apps abertas logo.
  setInterval(() => { void run(); }, 30 * 1000 + Math.floor(Math.random() * 10_000));
}

// ── ATUALIZAÇÃO AUTOMÁTICA (regra permanente) ────────────────────────────────
//
// A app descarrega SOZINHA o instalador oficial, com a barra 0–100 % (os MB
// reais), corre-o em silêncio e reabre já na versão nova. Ninguém tem de ir a
// cada posto descarregar nada.
//
// Segurança: o endereço vem SEMPRE da verificação feita aqui no processo
// principal (nunca da página) e só pode ser uma release oficial do GitHub do
// projeto (`isOfficialInstallerUrl`). O tamanho recebido tem de bater certo.

export interface InstallProgress { received: number; total: number }

let aInstalar = false;

/**
 * Descarrega para um ficheiro com progresso. Funciona no Electron 22 (Windows 7)
 * e atuais. Nunca fica pendurado: ligação interrompida, erro de disco ou 60 s
 * sem dados → rejeita (e a barra mostra «Tentar de novo»). Calcula o SHA-256.
 */
function download(url: string, dest: string, expected: number, onProgress: (p: InstallProgress) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let idle: NodeJS.Timeout | null = null;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(dest);
    // Redirecionamentos só para https do GitHub (releases → servidor de ficheiros).
    const req = net.request({ url, method: 'GET', redirect: 'manual' });
    req.on('redirect', (_status: number, _method: string, to: string) => {
      let ok = false;
      try { const u = new URL(to); ok = u.protocol === 'https:' && /(^|\.)(github\.com|githubusercontent\.com)$/i.test(u.hostname); } catch { ok = false; }
      if (ok) req.followRedirect(); else fail(new Error('Redirecionamento não oficial'));
    });
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      try { req.abort(); } catch { /* já terminou */ }
      out.destroy();
      reject(e);
    };
    const bump = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => fail(new Error('Ligação parada (60 s sem dados)')), 60_000); };
    out.on('error', (e) => fail(e));
    bump();
    req.on('response', (res) => {
      if (res.statusCode !== 200) { fail(new Error(`HTTP ${res.statusCode}`)); return; }
      const header = Number(([] as string[]).concat(res.headers['content-length'] ?? [])[0]);
      const total = Number.isFinite(header) && header > 0 ? header : expected;
      let received = 0;
      let last = 0;
      res.on('data', (chunk: Buffer) => {
        bump();
        received += chunk.length;
        hash.update(chunk);
        // Respeita o disco: pausa a rede enquanto o ficheiro não escoa.
        // (o IncomingMessage do Electron é um Readable em execução; os tipos não o dizem)
        const flow = res as unknown as { pause?: () => void; resume?: () => void };
        if (!out.write(chunk) && flow.pause && flow.resume) { flow.pause(); out.once('drain', () => flow.resume?.()); }
        const now = Date.now();
        if (now - last > 120) { last = now; onProgress({ received, total }); }
      });
      res.on('aborted', () => fail(new Error('Ligação interrompida')));
      res.on('error', (e: Error) => fail(e));
      res.on('end', () => {
        if (settled) return;
        if (idle) clearTimeout(idle);
        out.end(() => {
          if (settled) return;
          settled = true;
          onProgress({ received, total: total || received });
          if (total > 0 && received !== total) reject(new Error('Download incompleto'));
          else resolve(hash.digest('hex'));
        });
      });
    });
    req.on('error', (e) => fail(e));
    req.end();
  });
}

function sha256File(file: string): Promise<string> {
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

const q = (s: string) => `"${s}"`;
const cmdExe = () => process.env.ComSpec || 'cmd.exe';

function naPastaDoUtilizador(exe: string): boolean {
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
const sys = (exe: string) => `"%SystemRoot%\\System32\\${exe}"`;
/** Espera (até ~30 s) que ESTA app feche — o instalador não pode ser filho dela. */
const esperaFechar = (pid: number) => `(for /l %i in (1,1,30) do (${sys("tasklist.exe")} /fi "PID eq ${pid}" | ${sys("find.exe")} "${pid}" >nul && ${sys("PING.EXE")} -n 2 127.0.0.1 >nul))`;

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
function correDestacado(linha: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(cmdExe(), ['/d', '/v:on', '/c', 'cmd /d /s /c "!LPS_LINHA!"'], {
        stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
        env: { ...process.env, LPS_LINHA: linha },
      });
      child.once('error', reject); // antivírus, EACCES, ENOENT… → a app NÃO fecha
      child.once('spawn', () => { child.unref(); resolve(); });
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Corre o instalador COM A JANELA À VISTA (só a barra de instalação: o
 * `--updated` salta as páginas — installer/atualizacao.nsh) e, NO FIM, reabre a
 * app. Em silêncio (`/S`) não se via nada durante ~45 s e parecia que a app não
 * voltava. Sem administrador (`/currentuser`). O instalador só arranca depois
 * de esta app fechar: fecha à força a árvore de processos do «LPS Vendas» e, se
 * fosse filho dela, matava-se a si próprio.
 */
function launchInstaller(file: string): Promise<void> {
  const novo = exeDepoisDeAtualizar();
  const atual = app.getPath('exe');
  return correDestacado(
    `${esperaFechar(process.pid)} & start "" /wait ${q(file)} /currentuser --updated`
    + ` & if exist ${q(novo)} (start "" ${q(novo)}) else (start "" ${q(atual)})`,
  );
}

// ── Cópia antiga em Program Files (instalação «para todos») ──────────────────

/** Desinstalador da cópia antiga «para todos», se existir e não for esta. */
function copiaAntigaParaTodos(): { dir: string; exe: string; desinstalador: string } | null {
  const exe = app.getPath('exe');
  if (!app.isPackaged || process.platform !== 'win32' || !naPastaDoUtilizador(exe)) return null;
  const pasta = path.basename(path.dirname(exe));
  const raizes = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432]
    .filter((x): x is string => !!x);
  for (const raiz of [...new Set(raizes)]) {
    const dir = path.join(raiz, pasta);
    const velho = path.join(dir, path.basename(exe));
    try {
      if (!fs.existsSync(velho)) continue;
      const un = fs.readdirSync(dir).find((f) => /^Uninstall .+\.exe$/i.test(f));
      if (un) return { dir, exe: velho, desinstalador: path.join(dir, un) };
    } catch { /* sem acesso: ignora */ }
  }
  return null;
}

/**
 * Remove UMA vez a cópia antiga de Program Files (os dados ficam: o
 * desinstalador não apaga os dados do posto). O Windows pede um «Sim»
 * (administrador) — é o último; daí em diante as atualizações são 100 %
 * automáticas. Recusado ou sem administrador: volta a propor 3 dias depois.
 */
export function scheduleOldCopyCleanup(win: BrowserWindow): void {
  const marca = path.join(app.getPath('userData'), 'copia-antiga.json');
  setTimeout(() => {
    void (async () => {
      const velha = copiaAntigaParaTodos();
      if (!velha || aInstalar || win.isDestroyed()) return;
      try {
        const ultima = Number(JSON.parse(fs.readFileSync(marca, 'utf8')).em) || 0;
        if (Date.now() - ultima < 3 * 24 * 60 * 60 * 1000) return;
      } catch { /* nunca tentou */ }
      try { fs.writeFileSync(marca, JSON.stringify({ em: Date.now() })); } catch { /* ignora */ }
      const nome = app.getName();
      const r = await dialog.showMessageBox(win, {
        type: 'info',
        title: nome,
        message: 'Falta remover a versão antiga deste computador',
        detail: `Há uma cópia antiga do ${nome} em «${velha.dir}». Enquanto existir, o ícone antigo abre a versão antiga.\n\n`
          + 'A app fecha uns segundos e reabre sozinha. O Windows vai pedir confirmação: carregue em «Sim». '
          + 'As vendas, os produtos e as definições ficam todos.\n\nDepois disto, as atualizações são sempre automáticas.',
        buttons: ['Remover agora', 'Mais tarde'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (r.response !== 0 || aInstalar) return;
      // Fica marcado até a app fechar: nenhuma atualização arranca em paralelo
      // (duas cadeias a mexer nas mesmas pastas).
      aInstalar = true;
      const eu = app.getPath('exe');
      // Espera que esta app feche → desinstalador (pede «Sim») → espera que a
      // pasta antiga desapareça enquanto o desinstalador corre (máx. ~80 s) → reabre.
      await correDestacado(
        `${esperaFechar(process.pid)} & start "" /wait ${q(velha.desinstalador)} /S /allusers`
        + ` & (for /l %i in (1,1,40) do (if exist ${q(velha.exe)} (${sys("tasklist.exe")} | ${sys("findstr.exe")} /i /b "Un_" >nul && ${sys("PING.EXE")} -n 3 127.0.0.1 >nul)))`
        + ` & start "" ${q(eu)}`,
      ).catch((e) => { aInstalar = false; throw e; });
      // A pessoa escolheu «Remover agora» (o carrinho fica guardado). Fecha
      // mesmo: se algo segurar o quit, sai à força antes de a cadeia avançar.
      setTimeout(() => { app.quit(); }, 500);
      setTimeout(() => { app.exit(0); }, 8_000);
    })().catch(() => { /* nunca impede ninguém de trabalhar */ });
  }, 20_000);
}

/**
 * Descarrega e instala a versão nova; no fim a app fecha e o instalador
 * (janela só com a barra, `/currentuser --updated`) e a app reabre. Devolve só em caso de erro.
 */
export async function installUpdate(onProgress: (p: InstallProgress) => void): Promise<{ ok: boolean; error?: string }> {
  if (aInstalar) return { ok: false, error: 'A atualização já está em curso' };
  aInstalar = true;
  try {
    // Dados FRESCOS: o instalador «*-latest» muda a cada publicação; o hash e o
    // tamanho têm de ser os da versão que está lá agora.
    let d = await checkForUpdates();
    if (!d.release) d = ultimaDecisao ?? d;
    const rel = d?.state === 'none' ? null : d?.release;
    const url = rel?.downloadUrl;
    if (!rel || !isOfficialInstallerUrl(url) || !/\.exe$/i.test(url)) {
      return { ok: false, error: 'Sem instalador oficial publicado para este computador' };
    }
    // Sem hash publicado não se instala sozinho (falha FECHADA): fica o botão manual.
    if (!rel.sha256) return { ok: false, error: 'A versão publicada ainda não tem verificação (SHA-256)' };
    // Pasta do PERFIL da app (não o %TEMP% partilhado): menos sítios onde trocar o ficheiro.
    const dir = path.join(app.getPath('userData'), 'atualizacao');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* em uso */ } }
    const dest = path.join(dir, `Atualizacao-${rel.version.replace(/[^\d.]/g, '')}.exe`);
    const sha = await download(url, dest, rel.fileSize ?? 0, onProgress);
    // Integridade: o SHA-256 publicado pelo GitHub tem de bater certo.
    if (sha !== rel.sha256) {
      try { fs.unlinkSync(dest); } catch { /* ignora */ }
      return { ok: false, error: 'O ficheiro descarregado não é o oficial (verificação falhou)' };
    }
    // Silencioso + reabrir no fim (electron-builder NSIS). Destacado: continua
    // depois de esta app fechar. Só fecha se o instalador arrancou mesmo.
    // Volta a calcular o hash IMEDIATAMENTE antes de lançar (o ficheiro não mudou?).
    if (await sha256File(dest) !== rel.sha256) {
      try { fs.unlinkSync(dest); } catch { /* ignora */ }
      return { ok: false, error: 'O ficheiro foi alterado depois de descarregado' };
    }
    // A barra mostra 100 % (descarga concluída e verificada) ANTES de fechar.
    onProgress({ received: rel.fileSize || 1, total: rel.fileSize || 1 });
    await launchInstaller(dest);
    setTimeout(() => { app.quit(); }, 800);
    // O instalador só arranca quando esta app fecha: nada a pode segurar aberta.
    setTimeout(() => { app.exit(0); }, 10_000);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Falha ao atualizar' };
  } finally {
    aInstalar = false;
  }
}
