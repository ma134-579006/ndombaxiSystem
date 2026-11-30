/**
 * ATUALIZAÇÃO AUTOMÁTICA — regra permanente do produto.
 *
 * Quando há versão nova publicada, a app descarrega-a SOZINHA, mostra a barra
 * 0–100 % com os MB reais e, no fim, fecha e reabre já na versão nova. Ninguém
 * tem de ir a cada posto descarregar o instalador.
 *
 * Este módulo só escolhe o «anfitrião» que sabe instalar:
 *   • LPS Vendas Windows (Electron): `window.ndombaxi.update.install()` — o
 *     processo principal descarrega o instalador que ELE PRÓPRIO verificou
 *     (nunca um endereço vindo da página), corre-o em silêncio e reabre a app;
 *   • LPS Kwanza Windows: `window.lpsKwanzaUpdate` (a mesma ideia);
 *   • Android: o plugin nativo `LpsUpdater` (scripts/android-auto-update.mjs):
 *     descarrega o APK oficial e abre o instalador do sistema — o Android exige
 *     um toque em «Instalar»; depois a app reabre sozinha.
 *
 * Sem `window` no topo do ficheiro: o processo principal do Electron também
 * importa este pacote.
 */
import { isOfficialInstallerUrl } from './decide';

export interface InstallProgress { received: number; total: number }

export type InstallResult =
  | { ok: true }
  | { ok: false; error: string; needsPermission?: boolean };

interface DesktopUpdateHost {
  install?(): Promise<{ ok: boolean; error?: string }>;
  onProgress?(fn: (p: InstallProgress) => void): () => void;
}
interface CapListener { remove(): Promise<void> | void }
interface LpsUpdaterPlugin {
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallPermission(): Promise<void>;
  install(o: { url: string; size: number; sha256: string }): Promise<{ ok: boolean }>;
  addListener(ev: 'progress', fn: (p: InstallProgress) => void): Promise<CapListener> | CapListener;
}

function g(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>;
}
function desktopHost(): DesktopUpdateHost | null {
  const nd = g().ndombaxi as { update?: DesktopUpdateHost } | undefined;
  if (nd?.update?.install) return nd.update;
  const kw = g().lpsKwanzaUpdate as DesktopUpdateHost | undefined;
  return kw?.install ? kw : null;
}
function androidPlugin(): LpsUpdaterPlugin | null {
  const cap = g().Capacitor as { Plugins?: { LpsUpdater?: LpsUpdaterPlugin }; isNativePlatform?: () => boolean } | undefined;
  return cap?.Plugins?.LpsUpdater ?? null;
}

/** Esta app sabe atualizar-se sozinha? (apps antigas: não → página de downloads). */
export function autoInstallSupported(release?: { sha256?: string | null; downloadUrl?: string | null }): boolean {
  if (!desktopHost() && !androidPlugin()) return false;
  // Falha FECHADA: sem instalador oficial com SHA-256 publicado → botão manual.
  return !release || (!!release.sha256 && isOfficialInstallerUrl(release.downloadUrl));
}

/** No Android o sistema pede «Instalar» e, no fim, «Abrir» (o Android 10+ não deixa reabrir sozinho). */
export function autoInstallIsAndroid(): boolean {
  return !desktopHost() && !!androidPlugin();
}

/** «48,3 MB» — com vírgula, como se escreve em Portugal e Angola. */
export function formatMb(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return `${mb.toFixed(mb >= 100 ? 0 : 1).replace('.', ',')} MB`;
}

/**
 * Descarrega e instala. `release` só é usado no Android (no Windows o processo
 * principal usa a sua própria verificação). Nunca lança.
 */
export async function autoInstall(
  release: { downloadUrl: string | null; fileSize: number | null; sha256?: string | null },
  onProgress: (p: InstallProgress) => void,
): Promise<InstallResult> {
  try {
    const desk = desktopHost();
    if (desk?.install) {
      const off = desk.onProgress?.(onProgress);
      try {
        const r = await desk.install();
        return r.ok ? { ok: true } : { ok: false, error: r.error || 'Falha ao atualizar' };
      } finally {
        off?.();
      }
    }
    const plugin = androidPlugin();
    if (plugin) {
      if (!isOfficialInstallerUrl(release.downloadUrl)) return { ok: false, error: 'Sem instalador oficial publicado' };
      if (!release.sha256) return { ok: false, error: 'A versão publicada ainda não tem verificação (SHA-256)' };
      const perm = await plugin.canInstall().catch(() => ({ allowed: true }));
      if (!perm.allowed) {
        await plugin.openInstallPermission().catch(() => undefined);
        return { ok: false, error: 'Permita «Instalar apps desconhecidas» para o LPS e volte à app.', needsPermission: true };
      }
      const sub = await plugin.addListener('progress', onProgress);
      try {
        await plugin.install({ url: release.downloadUrl, size: release.fileSize ?? 0, sha256: release.sha256 ?? '' });
        return { ok: true };
      } finally {
        void sub.remove();
      }
    }
    return { ok: false, error: 'Esta versão da app não se atualiza sozinha' };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message ? e.message : 'Falha ao atualizar' };
  }
}
