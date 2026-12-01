/**
 * Visualizador de PDF DENTRO da app (sem descarregar e sem abrir outro separador).
 *
 * Desenha as páginas com o pdf.js em <canvas>: funciona igual no site, na app do
 * Windows (incluindo o Electron do Windows 7) e no Android, onde o WebView não
 * mostra PDFs num <iframe>. O pdf.js só é carregado quando se abre um PDF.
 *
 * Usa o <dialog> nativo em modal (showModal): foco, Esc/gesto de voltar e fundo
 * inerte vêm do navegador.
 */
import React, { useEffect, useId, useRef, useState } from 'react';

type PdfJs = typeof import('pdfjs-dist');
let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= Promise.all([
    // Compilação «legacy»: corre no Chrome 64+ (o alvo do build), não só nos recentes.
    import('pdfjs-dist/legacy/build/pdf') as unknown as Promise<PdfJs>,
    import('pdfjs-dist/legacy/build/pdf.worker.min.js?url'),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
    return lib;
  }).catch((e) => { pdfjsPromise = null; throw e; });
  return pdfjsPromise;
}

export function PdfDialog({ title, load, onClose }: { title: string; load: () => Promise<Blob>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [estado, setEstado] = useState<'carregar' | 'pronto' | 'erro'>('carregar');
  const [erro, setErro] = useState('');

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    let cancelado = false;
    let doc: { destroy: () => Promise<void> } | null = null;
    void (async () => {
      try {
        const [pdfjs, blob] = await Promise.all([loadPdfJs(), load()]);
        const data = new Uint8Array(await blob.arrayBuffer());
        const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
        doc = pdf;
        const box = pagesRef.current;
        if (cancelado || !box) return;
        box.replaceChildren();
        const largura = Math.max(280, box.clientWidth - 2);
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        for (let n = 1; n <= pdf.numPages; n++) {
          const page = await pdf.getPage(n);
          if (cancelado) return;
          const base = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: (largura / base.width) * dpr });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.className = 'pdfv-page';
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `Página ${n} de ${pdf.numPages}`);
          box.appendChild(canvas);
          const ctx = canvas.getContext('2d');
          if (ctx) await page.render({ canvasContext: ctx, viewport: vp }).promise;
          if (n === 1 && !cancelado) setEstado('pronto');
        }
      } catch (e) {
        if (!cancelado) { setErro(e instanceof Error ? e.message : 'Não foi possível abrir o PDF.'); setEstado('erro'); }
      }
    })();
    return () => { cancelado = true; void doc?.destroy().catch(() => undefined); };
  }, [load]);

  return (
    <dialog ref={ref} className="pdfv" aria-labelledby={titleId} onClose={onClose}>
      <div className="pdfv-h">
        <h1 id={titleId}>{title}</h1>
        <form method="dialog"><button className="btn ghost sm" autoFocus>Fechar</button></form>
      </div>
      {estado === 'carregar' ? <p className="pdfv-msg" aria-live="polite">A abrir o documento…</p> : null}
      {estado === 'erro' ? <p className="pdfv-msg bad" role="alert">{erro}</p> : null}
      <div ref={pagesRef} className="pdfv-pages" />
    </dialog>
  );
}
