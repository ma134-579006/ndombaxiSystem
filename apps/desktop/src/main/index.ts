/**
 * Processo principal do LPS Vendas para Windows.
 *
 * Postura de segurança, e o ataque que cada linha fecha:
 *   • `contextIsolation: true`      → uma biblioteca comprometida no frontend não
 *                                     alcança os módulos internos do Electron.
 *   • `nodeIntegration: false`      → nenhum `require` dentro da interface.
 *   • `sandbox: true`               → o renderer corre no sandbox do Chromium.
 *   • navegação bloqueada           → uma página externa nunca substitui a app;
 *                                     ligações externas abrem no navegador.
 *   • `setWindowOpenHandler` a negar→ sem janelas-filhas com privilégios.
 *   • instância única                → dois postos a escrever no mesmo SQLite dava
 *                                     corrupção; a 2.ª execução foca a 1.ª janela.
 */
import { LEGACY, mainFetch } from './compat';
import { app, BrowserWindow, ipcMain, powerMonitor, shell, dialog, screen, session as electronSession } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { registerScheme, serveModules, SCHEME } from './protocol';
import { openDatabase, closeDatabase, query, exec, batch, backupTo } from './database';
import { deviceSecret } from './secure-store';
import { readSettings, writeSettings, type ModuleId } from './settings';
import {
  checkForUpdates, installUpdate, lastDecision, noteUpdateResult, openDownloadPage, quitAfterUpdatePrompt, scheduleOldCopyCleanup, scheduleUpdateCheck,
} from './updater';
import { signInWithGoogle } from './google-auth';
import { buildMenu } from './menu';
import { closeCustomerDisplay, closeForQuit, customerDisplayActive, hostPrinting, initCustomerDisplay, keepCashierPrimary, openCustomerDisplay, openTouchSetup, resumeCustomerDisplay, suspendCustomerDisplay, swapDisplays, watchHost } from './customer-display';
import { getWindowsPosition, openWindows7LocationSettings, stopWindowsPosition } from './geolocation';

registerScheme(); // obrigatoriamente antes de `whenReady`

/**
 * COMPATIBILIDADE DO REBRAND (LPS Vendas): o Electron deriva a pasta de dados do nome do
 * produto. Fixamo-la no nome ANTIGO para que a base local, a chave do dispositivo e as
 * definições dos postos existentes continuem exactamente onde estão.
 */
app.setPath('userData', path.join(app.getPath('appData'), 'Ndombaxi System'));
// GPS no Windows: usa o serviço de localização do próprio Windows (o mapa traça
// o caminho até ao cliente sem pedir nada — o Electron concede a permissão).
app.commandLine.appendSwitch('enable-features', 'WinrtGeolocationImplementation');

// Notificações do Windows (mensagens e avisos novos) com o nome e o ícone da app: o Windows só as
// mostra quando o AppUserModelID é o do atalho criado pelo instalador (o appId do electron-builder).
if (process.platform === 'win32') app.setAppUserModelId(/kwanza/i.test(path.basename(process.execPath)) ? 'com.lpsvendas.kwanza' : 'com.ndombaxi.system');

/** Um único posto por máquina — protege a integridade da base local. */
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;

/**
 * Endereço da API que os frontends devem usar.
 *
 * `null` = usar o endereço gravado no build (a nuvem), que é o comportamento de
 * sempre. Passa a ter valor quando o SERVIDOR LOCAL arranca — aí as aplicações
 * falam com `127.0.0.1` e deixam de precisar de internet para trabalhar.
 *
 * O recuo é deliberado: se o servidor local não puder arrancar (binários em
 * falta numa atualização, disco cheio, porta tomada), a aplicação continua a
 * funcionar contra a nuvem em vez de não abrir. Uma funcionalidade nova não pode
 * tirar ao lojista o que ele já tinha.
 */
let localApiUrl: string | null = null;
/** Endereço deste posto na rede da loja — é o que os telemóveis usam. */
let localLanUrl: string | null = null;
let localServer: import('@nexus/local-server').LocalServer | null = null;
/**
 * O servidor local pode estar a correr (para levar à nuvem o que ficou por
 * replicar) SEM servir a aplicação: é o caso das empresas com o motor fiscal
 * externo (Cegid Vendus) — ver `Settings.fiscalEngineExternal`.
 */
let serveLocalApp = true;

/** Arranca o servidor local, se estiver disponível. Nunca impede a app de abrir. */
async function startLocalServer(): Promise<void> {
  // Edição legado (Windows 7/8): sem servidor local — o PostgreSQL 16 não corre lá.
  if (LEGACY) return;
  try {
    const { LocalServer, layout, binariesPresent, blockedReason } = await import('@nexus/local-server');
    const paths = layout({
      userDataDir: app.getPath('userData'),
      resourcesDir: app.isPackaged
        ? process.resourcesPath
        : path.join(__dirname, '..', '..', 'resources'),
    });
    if (!binariesPresent(paths)) {
      logLocal('servidor local indisponível (binários não incluídos) — a usar a nuvem');
      return;
    }
    // BARREIRA — não basta os binários existirem.
    //
    // Sem isto, bastava incluir o PostgreSQL no instalador para que, na
    // atualização seguinte, cada posto passasse a falar com uma base de dados
    // VAZIA: o lojista abria a aplicação e não encontrava a empresa, nem os
    // produtos, nem as vendas. A base local só serve a aplicação depois de ter
    // sido ligada de propósito E de ter recebido os dados da empresa.
    const blocked = blockedReason(paths, { enabled: readSettings().localServer === true });
    if (blocked) {
      logLocal(`servidor local não usado (${blocked}) — a usar a nuvem`);
      return;
    }
    localServer = new LocalServer({
      paths,
      apiDir: paths.apiDir,
      log: logLocal,
      // Partilhar com os outros aparelhos da loja, se o responsável o pediu.
      // Só a API sai para a rede; a base continua presa a 127.0.0.1.
      // Com o motor Vendus, nunca: os telemóveis emitiriam faturas pelo posto.
      lan: readSettings().shareOnLan === true && readSettings().fiscalEngineExternal !== true,
    });
    if (readSettings().fiscalEngineExternal === true) {
      serveLocalApp = false;
      logLocal('motor fiscal externo (Cegid Vendus): a aplicação fala com a nuvem; o servidor local só termina a replicação pendente');
    }
    const info = await localServer.start();
    localApiUrl = info.apiUrl;
    localLanUrl = info.lanUrl;
    logLocal(`servidor local pronto em ${info.apiUrl}`);
    if (info.lanUrl) logLocal(`a servir a loja em ${info.lanUrl}`);
  } catch (e) {
    localServer = null;
    localApiUrl = null;
    logLocal(`servidor local não arrancou (${(e as Error).message}) — a usar a nuvem`);
  }
}

/**
 * Traz a empresa para este posto, se for a altura certa.
 *
 * A decisão de SE copiar não está aqui — está em `shouldProvision`, isolada e
 * testada. Aqui só se reúnem os factos (binários, papel de quem entrou, espaço
 * em disco) e se executa o que ela mandar.
 *
 * A definição `localServer` é ligada **no fim de uma cópia bem sucedida**, e
 * nunca antes. É o que substitui o botão sem perder a proteção: a base local
 * continua a nunca servir a aplicação enquanto não tiver os dados lá dentro.
 */
/**
 * Pergunta à nuvem se a empresa fatura pelo Cegid Vendus. `null` = não se sabe
 * (sem rede, servidor antigo): quem chama mantém a decisão anterior.
 */
async function fiscalEngineIsExternal(session: { accessToken: string; companyCode: string; apiUrl: string }): Promise<boolean | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await mainFetch(`${session.apiUrl.replace(/\/+$/, '')}/fiscal-engine/badge`, {
      headers: { Authorization: `Bearer ${session.accessToken}`, 'X-Tenant-Code': session.companyCode },
      signal: ctl.signal,
    });
    if (!r.ok) return null;
    const b = (await r.json()) as { vendus?: boolean };
    return typeof b.vendus === 'boolean' ? b.vendus : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Último motivo de adiamento escrito no registo, para não o repetir. */
let ultimoAdiamento: string | null = null;

async function autoProvision(session: {
  accessToken: string; companyCode: string; apiUrl: string; role: string; busy?: boolean;
}): Promise<{ done: boolean; reason?: string; rows?: number }> {
  // Sessão emitida pelo PRÓPRIO servidor local: não vale na nuvem — usá-la para
  // copiar ou replicar seria o posto a falar consigo mesmo. A app entrega à parte
  // uma sessão da nuvem para isso.
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(session.apiUrl) || session.apiUrl === localApiUrl) {
    return { done: false, reason: 'sessão do servidor local (à espera da sessão da nuvem)' };
  }
  const ls = await import('@nexus/local-server');
  const paths = ls.layout({
    userDataDir: app.getPath('userData'),
    resourcesDir: app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources'),
  });

  let freeDiskBytes: number | null = null;
  try {
    freeDiskBytes = fs.statfsSync(app.getPath('userData')).bavail
      * fs.statfsSync(app.getPath('userData')).bsize;
  } catch { /* sistema sem statfs — não bloqueia por isso */ }

  // A replicação precisa de uma sessão para falar com a nuvem. Guardamo-la SÓ
  // em memória — morre quando a aplicação fecha, e não fica um token em disco.
  //
  // Qualquer papel serve: a nuvem só deixa cada um enviar o que já pode fazer
  // (caixa → vendas/turnos/stock; gerente → + catálogo; administrador → tudo), e
  // o posto deixa PENDENTE o que o papel atual não pode enviar. Fica a sessão de
  // papel MAIS ALTO — mas uma de papel inferior substitui-a quando a outra já
  // não é renovada (o administrador saiu): senão as vendas do caixa ficavam a
  // bater num token caducado.
  {
    const { tierForRole, tierRank } = ls;
    const tier = tierForRole(session.role);
    const atual = replicationSession;
    const caducou = !atual || Date.now() - atual.at > 12 * 60_000;
    if (tier && (caducou || tierRank(tier) >= tierRank(atual!.tier))) {
      replicationSession = {
        accessToken: session.accessToken, companyCode: session.companyCode, apiUrl: session.apiUrl, tier, at: Date.now(),
      };
      if (localApiUrl) {
        startReplicationClock();
        // Sessão nova depois de uma falha (sem rede / token caducado): a nuvem
        // está ao alcance AGORA — sobe já o que o posto fez offline.
        if (caducou || cloudOnline === false) { cloudOnline = true; void replicateOnce(); }
      }
    }
  }

  // Motor fiscal da empresa (Cegid Vendus?). Com o Vendus as faturas só podem ser
  // emitidas pela nuvem: o posto deixa de servir a aplicação a partir da base
  // local e não se volta a copiar a empresa. Falha de rede → mantém o último valor.
  const externo = await fiscalEngineIsExternal(session);
  if (externo === true) {
    if (readSettings().fiscalEngineExternal !== true) writeSettings({ fiscalEngineExternal: true });
    if (localApiUrl && serveLocalApp) {
      serveLocalApp = false;
      logLocal('motor fiscal externo (Cegid Vendus) detetado: a aplicação passa a falar com a nuvem');
      // As janelas leem o endereço no arranque (preload): recarregar aplica-o já.
      // O carrinho do caixa é persistente, por isso nada se perde.
      for (const w of BrowserWindow.getAllWindows()) w.webContents.reload();
    }
    return { done: false, reason: 'motor fiscal externo (Cegid Vendus): faturas emitidas pela nuvem' };
  }
  if (externo === false && readSettings().fiscalEngineExternal === true) writeSettings({ fiscalEngineExternal: false });

  const decisao = ls.shouldProvision(paths, {
    binariesPresent: ls.binariesPresent(paths),
    isCompanyAdmin: session.role === 'COMPANY_ADMIN',
    companyCode: session.companyCode,
    freeDiskBytes,
    busy: session.busy === true,
  });
  if (!decisao.provision) {
    // Escreve o motivo só quando MUDA. São duas janelas (Gestor e Caixa) a
    // oferecer a sessão de minuto a minuto: repetir a mesma linha encheria o
    // registo com milhares de "já provisionado" por dia e afogaria a única
    // linha que interessa quando algo corre mal. Este ficheiro é o único
    // diagnóstico que existe num posto sem consola.
    if (decisao.reason !== ultimoAdiamento) {
      ultimoAdiamento = decisao.reason;
      logLocal(`cópia automática adiada: ${decisao.reason}`);
    }
    return { done: false, reason: decisao.reason };
  }
  ultimoAdiamento = null;

  logLocal(`cópia automática a começar (empresa ${session.companyCode})`);
  const url = await ls.ensureLocalDatabase(paths);
  // Tabelas de PLATAFORMA (empresas, planos…) antes de copiar: sem elas a API
  // local não reconheceria a empresa e o posto nunca deixaria a nuvem.
  try { ls.applyPlatformSchema(paths.apiDir, url); } catch (e) { logLocal(`esquema de plataforma: ${(e as Error).message}`); }
  const runner = await ls.openRunner(url);
  try {
    const r = await ls.provisionFromCloud({
      paths,
      cloud: { apiUrl: session.apiUrl, accessToken: session.accessToken, companyCode: session.companyCode },
      run: runner.run,
      schema: 'public',
      // Modelo SQL das empresas (vem com a API empacotada): cria o schema da
      // empresa na base local com o mesmo nome da nuvem antes da cópia.
      sqlDir: path.join(paths.apiDir, 'prisma'),
      log: logLocal,
    });
    // Diário + gatilhos JÁ: o que se gravar neste posto a partir de agora sobe para a nuvem.
    try {
      const schema = await ls.companySchema({ query: runner.query, companyCode: session.companyCode });
      await ls.ensureJournal({ schema, run: runner.run, query: runner.query });
    } catch (e) { logLocal(`diário: ${(e as Error).message}`); }
    ls.recordSuccess(paths);
    // SÓ AGORA se liga: a partir do próximo arranque, este posto trabalha da
    // sua própria base. Antes disto seria servir uma empresa vazia.
    writeSettings({ localServer: true });
    logLocal(`cópia automática concluída: ${r.rows} linhas em ${r.tables} tabelas`);
    return { done: true, rows: r.rows };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'erro';
    ls.recordFailure(paths, msg);
    logLocal(`cópia automática falhou: ${msg}`);
    return { done: false, reason: msg };
  } finally {
    await runner.close();
  }
}

/**
 * Relógio da replicação: leva à nuvem o que este posto fez sem internet.
 *
 * Corre em segundo plano e NUNCA no caminho de uma operação — o utilizador é
 * libertado quando a venda fica gravada na base local, não quando a nuvem a
 * recebe. É essa a arquitetura pedida, e é o que faz a diferença num sítio onde
 * a internet vai e vem.
 *
 * Só arranca com o servidor local em uso: sem base local não há diário, e sem
 * diário não há nada para replicar (a app está a falar diretamente com a nuvem).
 */
let replicationTimer: NodeJS.Timeout | null = null;
/** Credenciais da sessão atual, guardadas SÓ em memória (nunca em disco). */
let replicationSession: {
  accessToken: string; companyCode: string; apiUrl: string;
  tier: import('@nexus/local-server').ReplicationTier; at: number;
} | null = null;

/**
 * Volta normal da replicação. Curta de propósito: com rede, o que se grava no
 * posto chega à nuvem em segundos (cada volta sem nada pendente é barata).
 */
const REPLICATION_EVERY_MS = 20_000;
/** De quanto em quanto tempo se verifica se a internet (a nuvem) voltou. */
const NET_PROBE_MS = 3_000;
let netTimer: NodeJS.Timeout | null = null;
/** Último estado conhecido da ligação à nuvem (null = ainda não verificado). */
let cloudOnline: boolean | null = null;
let replicating = false;
let ultimaFalhaReplicacao: string | null = null;

function startReplicationClock(): void {
  if (replicationTimer || netTimer) return;
  replicationTimer = setInterval(() => { void replicateOnce(); }, REPLICATION_EVERY_MS);
  // Sem botão: assim que a internet volta, o servidor local sobe para a nuvem
  // (e desce dela) logo, sem esperar pela volta seguinte do relógio.
  netTimer = setInterval(() => { void probeCloud(); }, NET_PROBE_MS);
  void replicateOnce();
}

/** Verifica a nuvem; na passagem de sem rede → com rede, replica de imediato. */
async function probeCloud(): Promise<void> {
  if (!replicationSession) return;
  let ok = false;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8_000);
    try { ok = (await mainFetch(`${replicationSession.apiUrl.replace(/\/$/, '')}/health`, { signal: ctl.signal })).ok; } finally { clearTimeout(t); }
  } catch { ok = false; }
  const voltou = ok && cloudOnline === false;
  if (ok !== cloudOnline) logLocal(ok ? 'internet: ligação à nuvem restabelecida' : 'internet: sem ligação à nuvem');
  cloudOnline = ok;
  if (voltou) void replicateOnce();
}

async function replicateOnce(): Promise<void> {
  if (!localApiUrl || !replicationSession) return; // sem servidor local, nada a fazer
  if (replicating) return; // uma volta de cada vez (o relógio e o regresso da rede podem coincidir)
  replicating = true;
  try {
    const ls = await import('@nexus/local-server');
    const paths = ls.layout({
      userDataDir: app.getPath('userData'),
      resourcesDir: app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources'),
    });
    const cfg = ls.readConfig(paths);
    if (!cfg) return;
    const runner = await ls.openRunner(ls.connectionUrl(cfg));
    try {
      // A empresa vive no schema com o MESMO nome da nuvem (tenant_…), não em
      // `public`; e o diário tem de existir — sem ele nada do que se grava aqui
      // subia (postos copiados antes desta versão recuperam o que mudou desde a cópia).
      const schema = await ls.companySchema({ query: runner.query, companyCode: replicationSession.companyCode });
      const j = await ls.ensureJournal({
        schema, run: runner.run, query: runner.query, desde: ls.readReadiness(paths).provisionedAt ?? null,
      });
      if (j.created) logLocal(`diário instalado em ${schema}: ${j.tables} tabelas, ${j.backfilled} alterações recuperadas`);
      const r = await ls.pushPending({
        apiUrl: replicationSession.apiUrl,
        accessToken: replicationSession.accessToken,
        companyCode: replicationSession.companyCode,
        schema,
        deviceId: 'desktop',
        tier: replicationSession.tier,
        query: runner.query,
        run: runner.run,
        log: logLocal,
      });
      if (r.sent > 0) {
        logLocal(`replicação (subida): ${r.applied} aplicadas, ${r.rejected} recusadas, ${r.conflicts} conflitos`);
      }

      // SUBIR PRIMEIRO, descer depois. A ordem não é indiferente: subindo
      // primeiro, o trabalho deste posto já está na nuvem quando comparamos
      // versões, e uma alteração feita aqui não corre o risco de ser tapada por
      // uma cópia mais velha que ainda vinha a caminho.
      const tabelas = await runner.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = $1 AND table_type = 'BASE TABLE'`, [schema],
      );
      const d = await ls.pullAndApply({
        apiUrl: replicationSession.apiUrl,
        accessToken: replicationSession.accessToken,
        companyCode: replicationSession.companyCode,
        schema,
        deviceId: 'desktop',
        tables: tabelas.map((x) => x.table_name),
        // 1.ª descida a partir da cópia (com 24 h de folga para o que mudou
        // enquanto ela corria) — não a empresa inteira outra vez.
        startAt: desdeCopia(ls.readReadiness(paths).provisionedAt),
        tier: replicationSession.tier,
        query: runner.query,
        run: runner.run,
        log: logLocal,
      });
      if (d.received > 0) {
        logLocal(`replicação (descida): ${d.applied} aplicadas, ${d.skipped} ignoradas, ${d.conflicts} conflitos`);
      }

      await ls.pruneJournal({ schema, run: runner.run });
      ultimaFalhaReplicacao = null;
    } finally {
      await runner.close();
    }
  } catch (e) {
    // Sem rede, sem base, sem sessão — nada disto é excecional num posto.
    cloudOnline = false;
    // Com a sonda a cada 3 s, a mesma falha repetia-se no ficheiro sem parar: só
    // se regista quando a razão muda.
    const msg = `replicação adiada: ${(e as Error).message}`;
    if (msg !== ultimaFalhaReplicacao) { ultimaFalhaReplicacao = msg; logLocal(msg); }
  } finally {
    replicating = false;
  }
}

function desdeCopia(provisionedAt?: string): string | null {
  const t = provisionedAt ? Date.parse(provisionedAt) : NaN;
  return Number.isNaN(t) ? null : new Date(t - 24 * 3600_000).toISOString();
}

/** Diagnóstico em ficheiro: num posto sem consola, é a única forma de saber. */
function logLocal(line: string): void {
  try {
    const f = path.join(app.getPath('userData'), 'local-server.log');
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* nada mais a fazer */ }
}

/** Pasta com os frontends compilados (empacotados como `resources/modules`). */
function modulesRoot(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'modules')
    : path.join(__dirname, '..', '..', 'resources', 'modules');
}

const MODULE_HOSTS: Record<ModuleId, string> = {
  gestao: 'gestao',
  caixa: 'caixa',
};

function moduleUrl(id: ModuleId): string {
  return `${SCHEME}://${MODULE_HOSTS[id]}/index.html`;
}

function createWindow(): BrowserWindow {
  const settings = readSettings();
  const bounds = settings.window;

  /**
   * Área utilizável do ecrã onde a janela vai nascer (o ecrã menos a barra de
   * tarefas). Se houver posição gravada, é o ecrã DESSA posição — senão, num
   * computador com dois monitores a janela reabria com as medidas do outro.
   */
  const ecra = bounds?.x !== undefined
    ? screen.getDisplayMatching({
      x: bounds.x, y: bounds.y ?? 0, width: bounds.width ?? 1440, height: bounds.height ?? 900,
    })
    : screen.getPrimaryDisplay();
  const area = ecra.workArea;

  /**
   * Os mínimos NUNCA podem ser maiores do que o ecrã.
   *
   * Era isto que impedia a janela de cobrir o ecrã inteiro: num portátil de
   * 1366×768 com o Windows a 150%, o ecrã em pontos lógicos fica com ~911×512 —
   * menos do que os 1024×640 exigidos. O Windows não consegue encolher a janela
   * até à área de trabalho, e ela fica MAIOR do que o ecrã, com parte de fora e
   * sem nunca assentar ao maximizar. Descendo os mínimos até ao que o ecrã dá,
   * o maximizado passa a assentar certo em qualquer resolução.
   */
  const minWidth = Math.min(1024, area.width);
  const minHeight = Math.min(640, area.height);

  const win = new BrowserWindow({
    width: Math.min(bounds?.width ?? 1440, area.width),
    height: Math.min(bounds?.height ?? 900, area.height),
    ...(bounds?.x !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth,
    minHeight,
    // A janela só aparece quando tiver conteúdo — evita o retângulo branco a
    // piscar que faz uma aplicação parecer amadora.
    show: false,
    backgroundColor: '#f3f7fe', // a cor de fundo do arranque e do login: a janela não pisca a escuro
    title: 'LPS Vendas',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    // Menu escondido — a navegação faz-se pelo LANÇADOR (1.º ecrã) e pela seta
    // de voltar dentro de cada módulo. Interface limpa, sem barra de menus.
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  // Maximizar SÓ quando a janela já tem conteúdo. Com `show: false`, um
  // `maximize()` feito ainda antes disto é desfeito pelo `show()` em várias
  // configurações do Windows — a janela abria no tamanho normal e o utilizador
  // tinha de maximizar à mão de cada vez.
  win.once('ready-to-show', () => {
    if (bounds?.maximized) win.maximize();
    // ECRÃ INTEIRO por omissão: cobre a barra de tarefas e esconde a barra de
    // título. Minimizar/fechar ficam na seta discreta do canto (preload) e no F11.
    win.setFullScreen(true);
    win.show();
  });
  // F11 alterna o ecrã inteiro (como em qualquer programa do Windows).
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });

  // Uma ligação externa (um site de banco, uma ajuda) abre no NAVEGADOR, nunca
  // dentro da app — dentro da app teria o nosso `preload` ao alcance.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // O ecrã do cliente abre-se na janela própria do 2.º monitor, nunca no Chrome.
    if (/#\/ecra-cliente\b/.test(url)) { void openCustomerDisplay(); return { action: 'deny' }; }
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // E também não deixamos a própria janela navegar para fora do esquema local.
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SCHEME}://`)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });

  const persistBounds = () => {
    if (win.isDestroyed()) return;
    const b = win.getNormalBounds();
    writeSettings({
      window: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() },
    });
  };
  win.on('resized', persistBounds);
  win.on('moved', persistBounds);
  win.on('close', persistBounds);

  // Com o 2.º ecrã ligado, o da caixa é o principal do Windows (depois de a janela abrir: nunca a atrasa).
  setTimeout(() => { void keepCashierPrimary().catch(() => undefined); }, 4000);

  // O LANÇADOR é sempre o primeiro ecrã (escolher Gestão ou Caixa). De dentro de
  // cada módulo, a seta de voltar (injetada pelo preload) regressa aqui.
  void win.loadURL(`${SCHEME}://launcher/index.html`);

  noteUpdateResult();
  scheduleUpdateCheck(win);
  scheduleOldCopyCleanup(win);
  // Fechar a caixa com a publicidade ligada: a janela só fecha depois de os ecrãs voltarem a
  // «Duplicar» (no máximo 6 s). Antes ficavam separados quando a app fechava depressa demais.
  let screensBack = false;
  win.on('close', (e) => {
    if (screensBack || !customerDisplayActive()) return;
    e.preventDefault();
    win.hide();
    void closeForQuit().finally(() => { screensBack = true; if (!win.isDestroyed()) win.close(); });
  });
  win.on('closed', () => closeCustomerDisplay(true));
  // Sair da caixa (imprimir, outro programa, minimizar, Gestão): os ecrãs voltam ao normal até se voltar a ela.
  watchHost(win, (url) => url.startsWith(`${SCHEME}://caixa`));
  return win;
}

initCustomerDisplay({ host: () => mainWindow, url: () => `${moduleUrl('caixa')}#/ecra-cliente`, scheme: SCHEME });
// Windows bloqueado (Windows + L ou inatividade) ou a adormecer: os ecrãs voltam ao normal, para o
// ecrã de entrada do Windows responder ao toque; a publicidade volta depois de desbloquear/acordar.
app.whenReady().then(() => {
  powerMonitor.on('lock-screen', () => suspendCustomerDisplay('windows-lock'));
  powerMonitor.on('unlock-screen', () => setTimeout(() => resumeCustomerDisplay('windows-lock'), 1500));
  powerMonitor.on('suspend', () => suspendCustomerDisplay('sleep'));
  powerMonitor.on('resume', () => setTimeout(() => resumeCustomerDisplay('sleep'), 4000));
}).catch(() => undefined);

function openModule(id: ModuleId): void {
  writeSettings({ module: id });
  if (mainWindow && !mainWindow.isDestroyed()) void mainWindow.loadURL(moduleUrl(id));
}

// ── Canais IPC ───────────────────────────────────────────────

/**
 * Só as páginas da PRÓPRIA aplicação (protocolo ndombaxi://) podem usar os
 * canais IPC. Defesa em profundidade: a navegação já está limitada a este
 * protocolo, mas canais como `db-exec` (SQL na base local) ou `device-secret`
 * não podem depender só disso — qualquer frame externo que chegasse a carregar
 * ficava com acesso total à base do posto. (Achado da análise REA ao app.asar
 * instalado: 17 handlers sem validação do remetente.)
 */
function isTrustedSender(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return url.startsWith(`${SCHEME}://`);
}

function handleTrusted(
  channel: string,
  listener: (e: IpcMainInvokeEvent, ...args: any[]) => unknown,
): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!isTrustedSender(e)) {
      logLocal(`IPC recusado (${channel}) de origem não autorizada`);
      throw new Error('Origem não autorizada.');
    }
    return listener(e, ...args);
  });
}

function registerIpc(): void {
  handleTrusted('ndombaxi:version', () => app.getVersion());

  /**
   * CÓPIA AUTOMÁTICA da empresa para este posto.
   *
   * Sem botão, por decisão do dono do produto. O frontend limita-se a dizer
   * "estou aqui, com esta sessão"; toda a inteligência de decidir SE e QUANDO
   * copiar vive em `@nexus/local-server/autoprovision`, isolada e testada.
   *
   * O token não é guardado em lado nenhum — é usado no momento e esquecido.
   */
  handleTrusted('ndombaxi:local-provision', async (_e, session: {
    accessToken: string; companyCode: string; apiUrl: string; role: string; busy?: boolean;
  }) => {
    try {
      return await autoProvision(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'erro';
      logLocal(`cópia automática falhou: ${msg}`);
      return { done: false, reason: msg };
    }
  });

  // SÍNCRONO de propósito: o `preload` precisa do endereço ANTES de o bundle do
  // frontend arrancar, para o primeiro pedido já sair para o sítio certo. É uma
  // leitura de uma variável em memória — não há trabalho a bloquear.
  ipcMain.on('ndombaxi:api-url', (e) => { e.returnValue = isTrustedSender(e) && serveLocalApp ? localApiUrl : null; });

  handleTrusted('ndombaxi:db-query', (_e, sql: string, params?: unknown[]) => query(sql, params ?? []));
  handleTrusted('ndombaxi:db-exec', (_e, sql: string, params?: unknown[]) => exec(sql, params ?? []));
  handleTrusted('ndombaxi:db-batch', (_e, statements: { sql: string; params?: unknown[] }[]) =>
    batch(statements ?? []));

  handleTrusted('ndombaxi:db-backup', async () => {
    const dir = path.join(app.getPath('documents'), 'Ndombaxi', 'Backups');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(dir, `lps-vendas-${stamp}.db`);
    try {
      await backupTo(dest);
      return { ok: true, path: dest };
    } catch {
      return { ok: false };
    }
  });

  handleTrusted('ndombaxi:device-secret', () => deviceSecret());

  handleTrusted('ndombaxi:settings-read', () => {
    const s = readSettings();
    // A janela guardada não interessa ao frontend e só suja o objeto.
    return { module: s.module, apiUrl: s.apiUrl };
  });

  handleTrusted('ndombaxi:settings-module', (_e, moduleId: string) => {
    if (moduleId === 'gestao' || moduleId === 'caixa') openModule(moduleId);
  });

  // Controlos da janela (seta discreta do canto, injetada pelo preload).
  handleTrusted('ndombaxi:window', (_e, action: string) => {
    const w = mainWindow;
    if (!w || w.isDestroyed()) return false;
    if (action === 'minimize') w.minimize();
    else if (action === 'fullscreen') w.setFullScreen(!w.isFullScreen());
    else if (action === 'close') w.close();
    return w.isFullScreen();
  });

  // GPS pela localização do Windows (o Electron sozinho precisaria de uma chave da Google).
  handleTrusted('ndombaxi:geo-get', (_e, opts?: { maxAgeMs?: number; timeoutMs?: number }) =>
    getWindowsPosition({ maxAgeMs: Number(opts?.maxAgeMs) || 0, timeoutMs: Number(opts?.timeoutMs) || 20_000 }, logLocal));
  // Abre as definições de localização do Windows (10/11); no Windows 7 abre o Painel de Controlo.
  handleTrusted('ndombaxi:geo-settings', async () => {
    try { await shell.openExternal('ms-settings:privacy-location'); }
    catch { openWindows7LocationSettings(); }
  });

  /**
   * ECRÃ DO CLIENTE (PC tátil de 2 ecrãs): janela sem moldura, em ecrã inteiro, no ecrã
   * SECUNDÁRIO, com a publicidade em vídeo. Sem preload (não precisa da ponte) e sem
   * foco: a caixa continua a receber o toque e o teclado normalmente.
   */
  handleTrusted('ndombaxi:customer-display', async (_e, action: string) => {
    if (action === 'close') { closeCustomerDisplay(); return { ok: true }; }
    // Caixa bloqueada por inatividade: os ecrãs voltam ao normal; ao desbloquear, a publicidade volta.
    if (action === 'lock') { suspendCustomerDisplay('lock'); return { ok: true }; }
    if (action === 'unlock') { resumeCustomerDisplay('lock'); return { ok: true }; }
    // A caixa abriu a janela de imprimir / acabou: imprime-se com os ecrãs iguais e depois volta a publicidade.
    if (action === 'print' || action === 'printed') { hostPrinting(action === 'print'); return { ok: true }; }
    if (action === 'swap') return swapDisplays();
    if (action === 'touch') return openTouchSetup();
    return openCustomerDisplay(action === 'auto');
  });

  // Voltar ao lançador (seta de voltar dentro de cada módulo).
  handleTrusted('ndombaxi:open-launcher', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadURL(`${SCHEME}://launcher/index.html`);
    }
  });

  /**
   * Entrar com Google — acontece no NAVEGADOR do sistema, nunca dentro da
   * janela (o Google recusa o seu login em WebViews). Devolve o `id_token`, que
   * segue o mesmo caminho do botão do site.
   */
  handleTrusted('ndombaxi:google-signin', async () => {
    try {
      return { idToken: await signInWithGoogle() };
    } catch (e) {
      return { idToken: null, error: e instanceof Error ? e.message : 'Falhou a entrada com Google.' };
    }
  });

  /**
   * Estado do SERVIDOR DESTA LOJA, para o Gestor o poder mostrar.
   *
   * Devolve factos, não conselhos: se os ficheiros vieram na instalação, se a
   * empresa já foi copiada para cá, se está a servir, e em que endereço os
   * outros aparelhos o encontram. Quem explica ao utilizador é a interface.
   */
  handleTrusted('ndombaxi:local-status', async () => {
    try {
      const ls = await import('@nexus/local-server');
      const paths = ls.layout({
        userDataDir: app.getPath('userData'),
        resourcesDir: app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources'),
      });
      const s = readSettings();
      const readiness = ls.readReadiness(paths);
      return {
        binaries: ls.binariesPresent(paths),
        provisioned: readiness.provisioned === true,
        companyCode: readiness.companyCode ?? null,
        running: localApiUrl != null,
        apiUrl: localApiUrl,
        sharing: s.shareOnLan === true,
        lanUrl: localLanUrl,
        blocked: ls.blockedReason(paths, { enabled: s.localServer === true }),
      };
    } catch (e) {
      return { binaries: false, provisioned: false, running: false, error: (e as Error).message };
    }
  });

  /**
   * Ligar/desligar a partilha com os outros aparelhos da loja.
   *
   * A mudança só produz efeito no arranque seguinte, e isso é dito a quem
   * clica: reiniciar o servidor por baixo de quem está a cobrar seria cortar
   * uma venda a meio para mudar uma definição.
   */
  handleTrusted('ndombaxi:local-share', (_e, ligar: boolean) => {
    writeSettings({ shareOnLan: ligar === true });
    logLocal(`partilha na loja ${ligar ? 'LIGADA' : 'desligada'} (aplica-se ao reabrir)`);
    return { sharing: ligar === true, needsRestart: true };
  });

  handleTrusted('ndombaxi:update-check', () => checkForUpdates());

  /** Atualização AUTOMÁTICA: descarrega com progresso, instala em silêncio e reabre. */
  handleTrusted('ndombaxi:update-install', (e) => installUpdate((p) => {
    if (!e.sender.isDestroyed()) e.sender.send('ndombaxi:update-progress', p);
  }));

  /**
   * "Atualizar Agora": abre a página oficial e ENCERRA a aplicação.
   *
   * Repare-se no que NÃO se faz aqui: não se pergunta ao servidor outra vez, e
   * não se aceita um endereço vindo do frontend. Perguntar outra vez deixava o
   * botão morto se a rede tivesse caído entretanto — e o utilizador preso num
   * ecrã sem saída. Aceitar o endereço do frontend transformava uma falha na
   * interface numa forma de abrir o que se quisesse na máquina do cliente.
   *
   * Usa-se o que a última verificação trouxe e, na falta dele, a página oficial.
   */
  handleTrusted('ndombaxi:update-open', async () => {
    const aberto = await openDownloadPage(lastDecision()?.release?.downloadPageUrl);
    // Não se encerra se a página não chegou a abrir: encerrar aí deixava o
    // lojista sem aplicação E sem saber onde ir buscar a nova.
    if (aberto) quitAfterUpdatePrompt();
    return { opened: aberto };
  });
}

// ── Arranque ─────────────────────────────────────────────────

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

void app.whenReady().then(async () => {
  // MAPAS: as páginas vêm de ndombaxi:// e o Chromium não envia Referer para
  // https a partir de um esquema próprio. O OpenStreetMap recusa mosaicos sem
  // Referer — identificamos a app como o site oficial (só para os mosaicos).
  electronSession.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://tile.openstreetmap.org/*', 'https://server.arcgisonline.com/*'] },
    (details, callback) => {
      callback({ requestHeaders: { ...details.requestHeaders, Referer: 'https://lpsvendas.com.de/' } });
    },
  );
  const root = modulesRoot();
  serveModules({
    gestao: path.join(root, 'gestao'),
    caixa: path.join(root, 'caixa'),
    launcher: path.join(root, 'launcher'),
  });

  try {
    openDatabase();
  } catch (e) {
    // Sem base local não há modo offline. Dizemos o que aconteceu em vez de
    // abrir uma app que perde vendas em silêncio.
    dialog.showErrorBox(
      'LPS Vendas',
      'Não foi possível abrir a base de dados local deste posto.\n\n'
      + `Detalhe: ${(e as Error).message}\n\n`
      + 'A aplicação vai fechar. Contacte o suporte — nenhum dado foi perdido.',
    );
    app.quit();
    return;
  }

  // O servidor local arranca ANTES da janela: assim o `preload` já encontra o
  // endereço e o primeiro pedido do frontend sai direto para o sítio certo, sem
  // um recarregamento a meio nem um erro de ligação no arranque.
  await startLocalServer();

  registerIpc();
  mainWindow = createWindow();
  buildMenu({ onOpenModule: openModule, getWindow: () => mainWindow });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on('window-all-closed', () => {
  closeDatabase(); // funde o WAL: deixa um ficheiro coerente e pronto a copiar
  app.quit();
});

app.on('before-quit', () => {
  stopWindowsPosition();
  closeDatabase();
  // Encerra a base local em modo `fast` (faz checkpoint): o próximo arranque não
  // tem de recuperar o WAL e nada fica por gravar.
  void localServer?.stop();
});

// Diagnóstico: um erro não apanhado fica registado em ficheiro em vez de
// desaparecer. Num posto sem consola, é a única forma de saber o que se passou.
process.on('uncaughtException', (err) => {
  try {
    const logFile = path.join(app.getPath('userData'), 'crash.log');
    fs.appendFileSync(logFile, `\n[${new Date().toISOString()}] ${err.stack ?? err.message}\n`);
  } catch { /* nada mais a fazer */ }
});
