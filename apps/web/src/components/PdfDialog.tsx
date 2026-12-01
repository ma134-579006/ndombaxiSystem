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

/**
 * Imprime as páginas JÁ desenhadas, tal e qual (cada página numa folha), num
 * <iframe> escondido — assim sai exactamente o documento original.
 */
function imprimirPaginas(box: HTMLElement, titulo: string): void {
  const paginas = Array.from(box.querySelectorAll('canvas')).map((c) => c.toDataURL('image/png'));
  if (!paginas.length) return;
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(f);
  const doc = f.contentDocument;
  const win = f.contentWindow;
  if (!doc || !win) { f.remove(); return; }
  doc.open();
  doc.write('<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:0}html,body{margin:0}img{display:block;width:100%;break-after:page;page-break-after:always}img:last-child{break-after:auto;page-break-after:auto}</style></head><body></body></html>');
  doc.close();
  doc.title = titulo;
  const imgs = paginas.map((src) => { const i = doc.createElement('img'); i.src = src; i.alt = ''; doc.body.appendChild(i); return i; });
  void Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.onload = r; i.onerror = r; })))).then(() => {
    win.focus();
    win.print();
    setTimeout(() => f.remove(), 60_000);
  });
}

export function PdfDialog({ title, load, onClose, autoPrint = false }: { title: string; load: () => Promise<Blob>; onClose: () => void; autoPrint?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [estado, setEstado] = useState<'carregar' | 'pronto' | 'erro'>('carregar');
  const [erro, setErro] = useState('');
  const [tudo, setTudo] = useState(false); // todas as páginas desenhadas (pode imprimir)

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
        const dpr = Math.min(window.devicePixelRatio || 1, 2); // nitidez sem gastar memória a mais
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
        if (!cancelado) {
          setTudo(true);
          if (autoPrint && pagesRef.current) imprimirPaginas(pagesRef.current, title);
        }
      } catch (e) {
        if (!cancelado) { setErro(e instanceof Error ? e.message : 'Não foi possível abrir o PDF.'); setEstado('erro'); }
      }
    })();
    return () => { cancelado = true; void doc?.destroy().catch(() => undefined); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- título e autoPrint só contam na abertura
  }, [load]);

  return (
    <dialog ref={ref} className="pdfv" aria-labelledby={titleId} onClose={onClose}>
      <div className="pdfv-h">
        <h1 id={titleId}>{title}</h1>
        <div className="pdfv-a">
          <button type="button" className="btn sm" disabled={!tudo} onClick={() => pagesRef.current && imprimirPaginas(pagesRef.current, title)}>Imprimir</button>
          <form method="dialog"><button className="btn ghost sm" autoFocus>Fechar</button></form>
        </div>
      </div>
      {estado === 'carregar' ? <p className="pdfv-msg" aria-live="polite">A abrir o documento…</p> : null}
      {estado === 'erro' ? <p className="pdfv-msg bad" role="alert">{erro}</p> : null}
      <div ref={pagesRef} className="pdfv-pages" />
    </dialog>
  );
}
