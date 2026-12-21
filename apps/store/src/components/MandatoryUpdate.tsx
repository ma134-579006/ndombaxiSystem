import React, { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL, KWANZA_APP } from '../config';
import { isNativeApp } from '../native';

/**
 * ATUALIZAÇÃO OBRIGATÓRIA da app LPS Loja (Android).
 *
 * REGRA PERMANENTE (igual à Gestão e à Caixa): quando o CI publica uma versão
 * nova, o servidor regista-a sozinho e esta app — se for mais antiga — fica
 * bloqueada, com o botão para a página oficial. No site (navegador) não se
 * aplica: o site atualiza-se ao recarregar.
 *
 * Regras de segurança (as mesmas de @nexus/update-core):
 *  - sem resposta do servidor NÃO se bloqueia (cliente sem rede continua a ver a loja);
 *  - só se bloqueia com uma versão oficial válida e MAIOR do que a instalada;
 *  - o botão só abre páginas https.
 */
const INSTALLED = KWANZA_APP?.version || ((import.meta.env.VITE_APP_VERSION as string | undefined) ?? '');
/** Que app é: LPS Kwanza (Android/Windows) ou LPS Loja (Android). */
const PLATFORM = KWANZA_APP ? `${KWANZA_APP.os}-kwanza` : 'android-loja';
const BRAND = KWANZA_APP ? 'LPS Kwanza' : 'LPS Loja';
const OFFICIAL_PAGE = 'https://lpsvendas.com.de/baixar';
const EVERY_MS = 30 * 1000; // tempo real

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0), pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

interface Official { version: string; downloadPageUrl: string; downloadUrl: string | null; fileSize: number; sha256: string }

/** Releases oficiais: o ÚNICO sítio de onde a app aceita instalar sozinha. */
const OFFICIAL_RELEASES = 'https://github.com/ma134-579006/ndombaxiSystem/releases/download/';
function officialInstaller(url: unknown): string | null {
  return typeof url === 'string' && url.startsWith(OFFICIAL_RELEASES) && /^[^\s?#]+\.(exe|apk)$/i.test(url) && !url.includes('..') ? url : null;
}

/** Decide se a versão instalada tem de ser bloqueada (puro — testável). */
export function mustBlock(installed: string, raw: unknown): Official | null {
  if (!/^\d+(\.\d+)*/.test(installed)) return null;
  const r = raw as { version?: unknown; mandatory?: unknown; downloadPageUrl?: unknown; channel?: unknown } | null;
  if (!r || typeof r.version !== 'string' || !/^\d+(\.\d+)*/.test(r.version)) return null;
  if (r.channel && r.channel !== 'production') return null;
  if (compareVersions(r.version, installed) <= 0) return null;
  if (r.mandatory === false) return null;
  const page = typeof r.downloadPageUrl === 'string' && /^https:\/\/\S+$/i.test(r.downloadPageUrl) ? r.downloadPageUrl : OFFICIAL_PAGE;
  const rr = raw as { downloadUrl?: unknown; fileSize?: unknown; sha256?: unknown };
  const size = typeof rr.fileSize === 'number' && rr.fileSize > 0 ? rr.fileSize : 0;
  const sha = typeof rr.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(rr.sha256) ? rr.sha256.toLowerCase() : '';
  return { version: r.version, downloadPageUrl: page, downloadUrl: officialInstaller(rr.downloadUrl), fileSize: size, sha256: sha };
}

export function MandatoryUpdate() {
  const [block, setBlock] = useState<Official | null>(null);

  useEffect(() => {
    if (!(isNativeApp || KWANZA_APP) || !INSTALLED) return;
    let alive = true;
    const check = async () => {
      try {
        // AbortController (e não AbortSignal.timeout, Chrome 103+): numa WebView
        // Android antiga o AbortSignal.timeout lançava, o erro era engolido e a
        // app NUNCA pedia a atualização.
        const ctrl = new AbortController();
        const to = window.setTimeout(() => ctrl.abort(), 10_000);
        const res = await fetch(`${API_URL}/downloads/latest?chave=1&platform=${PLATFORM}`, { cache: 'no-store', signal: ctrl.signal }).finally(() => window.clearTimeout(to));
        if (!res.ok) return; // servidor sem resposta útil → não bloqueia
        const raw = await res.json().catch(() => null);
        const b = mustBlock(INSTALLED, raw);
        if (alive && b) setBlock(b);
      } catch { /* sem rede → não bloqueia */ }
    };
    const t = window.setTimeout(() => void check(), 3000);
    const i = window.setInterval(() => { if (document.visibilityState !== 'hidden') void check(); }, EVERY_MS + Math.floor(Math.random() * 10_000));
    const vis = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('online', vis);
    return () => { alive = false; clearTimeout(t); clearInterval(i); document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', vis); };
  }, []);

  if (!block) return null;
  return (
    <div className="mu-wrap" role="alertdialog" aria-modal="true" aria-label="Atualização obrigatória">
      <div className="mu-card">
        <div className="mu-brand">{BRAND}</div>
        <h1>Nova versão disponível</h1>
        <p>Foi publicada uma nova versão da app. Para continuar é obrigatório atualizar.</p>
        <div className="mu-vers">
          <div><span>Versão instalada</span><b>{INSTALLED}</b></div>
          <div className="new"><span>Nova versão</span><b>{block.version}</b></div>
        </div>
        <AutoInstall block={block} />
      </div>
    </div>
  );
}

// ── ATUALIZAÇÃO AUTOMÁTICA (regra permanente) ─────────────────────────────────
// Barra 0–100 % com os MB reais; no fim a app fecha e reabre na versão nova.
//   • LPS Kwanza Windows: `window.lpsKwanzaUpdate` (o processo principal verifica
//     a versão e o instalador oficial, descarrega e instala em silêncio);
//   • Android (Loja e Kwanza): plugin nativo `LpsUpdater` — o sistema pede um
//     toque em «Instalar» e a app reabre sozinha.
interface Prog { received: number; total: number }
interface DeskHost { install(): Promise<{ ok: boolean; error?: string }>; onProgress?(fn: (p: Prog) => void): () => void }
interface CapSub { remove(): Promise<void> | void }
interface Updater {
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallPermission(): Promise<void>;
  install(): Promise<unknown>;
  addListener(ev: 'progress', fn: (p: Prog) => void): Promise<CapSub> | CapSub;
}
function deskHost(): DeskHost | null {
  return (window as unknown as { lpsKwanzaUpdate?: DeskHost }).lpsKwanzaUpdate ?? null;
}
function androidUpdater(): Updater | null {
  return (window as unknown as { Capacitor?: { Plugins?: { LpsUpdater?: Updater } } }).Capacitor?.Plugins?.LpsUpdater ?? null;
}
const mb = (b: number) => { const v = Math.max(0, b) / 1048576; return `${v.toFixed(v >= 100 ? 0 : 1).replace('.', ',')} MB`; };

/**
 * LPS Kwanza para Windows até à 3.5.637: a app descarregava tudo e falhava antes
 * de instalar (erro no processo principal, que o site não consegue corrigir).
 * Nessas, uma última vez à mão; da versão seguinte em diante é automático.
 */
const KWANZA_WIN_SEM_INSTALAR = KWANZA_APP?.os === 'windows' && compareVersions(INSTALLED, '3.5.637') <= 0;

function AutoInstall({ block }: { block: Official }) {
  const desk = KWANZA_WIN_SEM_INSTALAR ? null : deskHost();
  const plugin = block.downloadUrl && /\.apk$/i.test(block.downloadUrl) ? androidUpdater() : null;
  // Falha FECHADA: sem instalador oficial com SHA-256 publicado → botão manual.
  const suportado = (!!desk || !!plugin) && !!block.sha256 && !!block.downloadUrl;
  const [fase, setFase] = useState<'espera' | 'descarregar' | 'instalar' | 'erro'>('espera');
  const [p, setP] = useState<Prog>({ received: 0, total: block.fileSize });
  const [erro, setErro] = useState('');
  // Sem botões: depois de uma falha volta a tentar SOZINHO (5 s, 10 s, 20 s… até 60 s).
  const [falhas, setFalhas] = useState(0);
  const [contagem, setContagem] = useState(0);
  const aCorrer = useRef(false);
  const concluido = useRef(false); // instalador lançado: não volta a descarregar
  const esperaRede = useRef(false);
  const pedePermissao = useRef(false); // ao voltar da definição do Android, retoma sozinho
  // A verificação cria um objeto NOVO a cada 30 s com os mesmos dados: os
  // efeitos dependem da CHAVE, não do objeto (senão repetiam a descarga).
  const blockRef = useRef(block);
  blockRef.current = block;
  const chave = `${block.version}|${block.downloadUrl ?? ''}|${block.sha256}`;

  const iniciar = useCallback(async () => {
    if (aCorrer.current || concluido.current || !suportado) return;
    if (navigator.onLine === false) { esperaRede.current = true; setFase('espera'); return; }
    esperaRede.current = false;
    aCorrer.current = true;
    setErro('');
    setFase('descarregar');
    const block = blockRef.current;
    const onP = (x: Prog) => setP({ received: x.received, total: x.total || block.fileSize });
    try {
      if (desk) {
        const off = desk.onProgress?.(onP);
        const r = await desk.install().finally(() => off?.());
        if (!r.ok) throw new Error(r.error || 'Falha ao atualizar');
      } else if (plugin && block.downloadUrl) {
        const perm = await plugin.canInstall().catch(() => ({ allowed: true }));
        if (!perm.allowed) {
          await plugin.openInstallPermission().catch(() => undefined);
          pedePermissao.current = true;
          throw new Error('Permita «Instalar apps desconhecidas» para a app e volte aqui.');
        }
        const sub = await plugin.addListener('progress', onP);
        // O nativo obtém a versão, o endereço e o SHA-256 da API oficial.
        await plugin.install().finally(() => { void sub.remove(); });
      }
      concluido.current = true;
      setFase('instalar');
    } catch (e) {
      setErro(e instanceof Error && e.message ? e.message : 'Falha ao atualizar');
      setFalhas((n) => n + 1);
      setFase('erro');
    } finally {
      aCorrer.current = false;
    }
  }, [desk, plugin, suportado]);

  // Nova tentativa AUTOMÁTICA depois de um erro (contagem decrescente visível).
  useEffect(() => {
    if (fase !== 'erro' || !suportado) return;
    // Falta a permissão «Instalar apps desconhecidas» (Android): não insiste de
    // segundos a segundos — retoma sozinho quando a pessoa volta à app.
    // Até 5 tentativas seguidas; depois para (dados móveis!) e só retoma quando
    // a pessoa volta à app — nunca um ciclo infinito de descargas.
    if (pedePermissao.current || falhas > 5) { pedePermissao.current = true; setContagem(0); return; }
    const espera = Math.min(60, 5 * 2 ** Math.max(0, falhas - 1));
    setContagem(espera);
    const fim = Date.now() + espera * 1000;
    const tic = window.setInterval(() => setContagem(Math.max(0, Math.ceil((fim - Date.now()) / 1000))), 1000);
    const t = window.setTimeout(() => { void iniciar(); }, espera * 1000);
    return () => { window.clearInterval(tic); window.clearTimeout(t); };
  }, [fase, falhas, iniciar, suportado]);

  useEffect(() => {
    if (!suportado) return;
    void iniciar();
    const tenta = () => {
      if (aCorrer.current || document.visibilityState !== 'visible') return;
      if (pedePermissao.current) { pedePermissao.current = false; void iniciar(); return; }
      // Android: voltou à app sem instalar (instalador cancelado) → repete sozinho.
      if (concluido.current && !desk) { concluido.current = false; pedePermissao.current = true; setErro('A instalação não foi concluída. Na próxima vez que voltar à app, toque em «Instalar».'); setFalhas((n) => n + 1); setFase('erro'); }
    };
    const online = () => { if (!aCorrer.current && !concluido.current && esperaRede.current) void iniciar(); };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', tenta);
    return () => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', tenta); };
  }, [iniciar, suportado, desk, chave]);

  if (KWANZA_WIN_SEM_INSTALAR && block.downloadUrl) {
    return (
      <>
        <a className="mu-btn" href={block.downloadUrl} target="_blank" rel="noreferrer">Descarregar a versão nova</a>
        <p>No fim, abra o ficheiro descarregado e siga os passos. É só desta vez: depois a app atualiza-se sozinha.</p>
      </>
    );
  }
  if (!suportado) {
    return <a className="mu-btn" href={block.downloadPageUrl} target="_blank" rel="noreferrer">Atualizar Agora</a>;
  }
  const total = p.total || block.fileSize;
  const pct = fase === 'instalar' ? 100 : total > 0 ? Math.min(100, Math.floor((p.received / total) * 100)) : 0;
  const titulo = fase === 'instalar' ? (desk ? 'A instalar… a app vai fechar e reabrir sozinha' : 'A instalar… a app vai reabrir sozinha (se o Android pedir, confirme)')
    : fase === 'erro' ? 'Não foi possível concluir a atualização'
      : fase === 'espera' ? 'À espera de ligação à internet…' : `A descarregar a versão ${block.version}`;
  return (
    <div className="mu-prog" aria-live="polite">
      <div className="mu-prog-h"><span>{titulo}</span><b>{pct}%</b></div>
      <div className="mu-prog-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progresso da atualização">
        <div className={`mu-prog-bar${fase === 'erro' ? ' err' : ''}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="mu-prog-mb">{total > 0 ? `${mb(fase === 'instalar' ? total : p.received)} de ${mb(total)}` : mb(p.received)}</div>
      {fase === 'erro' ? (
        <>
          <div className="mu-prog-err">{erro}</div>
          <div className="mu-prog-mb">{contagem > 0 ? `Nova tentativa automática em ${contagem} s…` : 'Volta a tentar sozinha quando regressar à app.'}</div>
          {falhas >= 3 ? <a className="mu-prog-manual" href={block.downloadPageUrl} target="_blank" rel="noreferrer">Descarregar manualmente</a> : null}
        </>
      ) : null}
    </div>
  );
}
