/**
 * Guardar/abrir um ficheiro criado pela IA (Excel, PDF, imagem) em QUALQUER sítio:
 *  • App Android/iPhone (Capacitor): grava na cache da app e abre «Abrir com / Partilhar»
 *    (a WebView não descarrega ligações `data:` nem `blob:`).
 *  • Telemóvel no navegador: partilha do sistema (iPhone ignora `download` em ligações).
 *  • Computador (navegador e app Windows): descarrega por Blob — nunca por ligação `data:`,
 *    que o Chrome recusa em ficheiros grandes.
 */
export interface SavableFile { name: string; mime: string; base64: string }

type CapPlugins = {
  Filesystem?: {
    writeFile(o: { path: string; data: string; directory: string; recursive?: boolean }): Promise<{ uri: string }>;
    rmdir?(o: { path: string; directory: string; recursive?: boolean }): Promise<void>;
  };
  Share?: { share(o: { title?: string; url?: string; files?: string[]; dialogTitle?: string }): Promise<unknown> };
};
type CapWin = { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: CapPlugins } };

export function base64ToBlob(base64: string, mime: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

const safeName = (n: string) => (n || 'ficheiro').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120);

function download(blob: Blob, name: string, popup: Window | null): void {
  // IE/Edge antigo (Legacy): API própria para guardar.
  const legacy = navigator as unknown as { msSaveOrOpenBlob?: (b: Blob, n: string) => boolean };
  if (typeof legacy.msSaveOrOpenBlob === 'function') { legacy.msSaveOrOpenBlob(blob, name); popup?.close(); return; }
  const url = URL.createObjectURL(blob);
  if ('download' in HTMLAnchorElement.prototype) {
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    popup?.close();
  } else if (popup) {
    // Navegadores sem `download` (Safari antigo do iPhone): abre o ficheiro no separador aberto no toque.
    popup.location.href = url;
  } else {
    window.location.href = url;
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Devolve `null` se correu bem; senão a mensagem a mostrar. */
/** O utilizador fechou a folha de partilha (Web Share: AbortError; Capacitor: «Share canceled»). */
function isCancel(e: unknown): boolean {
  const x = e as { name?: string; message?: string } | null;
  return x?.name === 'AbortError' || /cancel/i.test(x?.message ?? '');
}

export async function saveAiFile(f: SavableFile): Promise<string | null> {
  const name = safeName(f.name);
  let popup: Window | null = null;
  try {
    const cap = (window as unknown as CapWin).Capacitor;
    const P = cap?.Plugins;
    if (cap?.isNativePlatform?.() && P?.Filesystem && P?.Share) {
      // Higiene: apaga os ficheiros partilhados antes (o atual fica até à próxima partilha).
      await P.Filesystem.rmdir?.({ path: 'ia', directory: 'CACHE', recursive: true }).catch(() => undefined);
      const { uri } = await P.Filesystem.writeFile({ path: `ia/${Date.now()}-${name}`, data: f.base64, directory: 'CACHE', recursive: true });
      await P.Share.share({ title: name, files: [uri], dialogTitle: name });
      return null;
    }
    // Sem `download`: o separador abre JÁ, ainda no toque (senão o navegador bloqueia-o).
    popup = !('download' in HTMLAnchorElement.prototype) ? window.open('', '_blank') : null;
    const blob = base64ToBlob(f.base64, f.mime);
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (coarse && typeof navigator.share === 'function' && typeof File !== 'undefined') {
      const file = new File([blob], name, { type: blob.type });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: name }); popup?.close(); return null; }
        catch (e) { if (isCancel(e)) { popup?.close(); return null; } /* sem partilha: descarrega */ }
      }
    }
    download(blob, name, popup);
    return null;
  } catch (e) {
    try { popup?.close(); } catch { /* já fechado */ }
    if (isCancel(e)) return null;
    return 'Não foi possível guardar o ficheiro. Tente de novo.';
  }
}

