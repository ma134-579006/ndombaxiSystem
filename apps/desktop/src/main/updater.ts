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
import { app, BrowserWindow, net, shell } from 'electron';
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

/** Corre o instalador e só devolve quando o Windows o arrancou de facto. */
function launchInstaller(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(file, ['/S', '/currentuser', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', reject); // antivírus, EACCES, ENOENT… → a app NÃO fecha
      child.once('spawn', () => { child.unref(); resolve(); });
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Descarrega e instala a versão nova; no fim a app fecha e o instalador
 * (silencioso, `/S --force-run`) volta a abri-la. Devolve só em caso de erro.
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
    setTimeout(() => { app.quit(); }, 1500);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Falha ao atualizar' };
  } finally {
    aInstalar = false;
  }
}
