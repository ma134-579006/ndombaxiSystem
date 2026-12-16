import React, { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { kz } from '../members/parts';
import { ShareBar } from './Affiliate';
import { kw, shortShareLink } from './api';
import { track } from './ranking';
import { shareImage, type ShareProduct } from './shareImage';

/** Produto escolhido para partilhar (o associado tem de estar afiliado e aprovado). */
export interface ShareItem extends ShareProduct { companyCode: string; productCode: string; category?: string | null }

/**
 * Janela de partilha: gera a imagem (o produto, ou os 4 primeiros em montagem), cria a ligação
 * curta no servidor e deixa escolher a rede — WhatsApp, Estado/imagem, Facebook, Instagram,
 * Telegram, X ou copiar. Nas redes, a pré-visualização mostra ESTA imagem, não o logótipo.
 */
export function ShareDialog({ token, items, onClose, flash }: { token: string; items: ShareItem[]; onClose(): void; flash(t: string): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [img, setImg] = useState<{ blob: Blob; dataUrl: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      setBusy(true); setErr(null);
      const pic = await shareImage(items).catch(() => null);
      if (!live) return;
      setImg(pic);
      try {
        const r = await kw.createShare(token, items.map((i) => ({ companyCode: i.companyCode, productCode: i.productCode })), pic?.dataUrl);
        if (live) setLink(shortShareLink(r.path));
      } catch (e) {
        if (live) setErr(e instanceof ApiError ? e.message : 'Não foi possível criar a ligação. Tente de novo.');
      } finally { if (live) setBusy(false); }
    })();
    return () => { live = false; };
  }, [token, items]);
  const one = items.length === 1 ? items[0] : null;
  const text = one
    ? `🛍️ ${one.name} — ${kz(one.price)}\nCompre no LPS Kwanza:`
    : `🛍️ ${items.length} produtos no LPS Kwanza:\n${items.slice(0, 5).map((i) => `• ${i.name} — ${kz(i.price)}`).join('\n')}${items.length > 5 ? `\n… e mais ${items.length - 5}` : ''}\nVer todos:`;
  const close = () => { ref.current?.close(); onClose(); };
  const shared = () => { for (const i of items.slice(0, 20)) track('SHARE', { companyCode: i.companyCode, productCode: i.productCode, category: i.category ?? null }); };
  return (
    <dialog ref={ref} className="kk-shdlg" aria-labelledby="kk-shdlg-t" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="kk-shdlg-h">
        <h2 id="kk-shdlg-t">{one ? 'Partilhar produto' : `Partilhar ${items.length} produtos`}</h2>
        <button type="button" className="kk-shdlg-x" onClick={close} aria-label="Fechar">×</button>
      </div>
      <div className="kk-shdlg-b">
        <div className="kk-shdlg-prev" aria-live="polite">
          {img ? <img src={img.dataUrl} alt={one ? `Imagem de ${one.name}` : `Montagem dos ${Math.min(4, items.length)} primeiros produtos`} /> : busy ? 'A preparar a imagem…' : null}
        </div>
        {err ? <div className="kk-shdlg-err" role="alert">{err}</div> : null}
        {link ? <ShareBar link={link} text={text} flash={flash} image={img?.blob ?? null} onShare={shared} /> : busy ? <p className="kk-shdlg-n" role="status">A preparar…</p> : null}
      </div>
    </dialog>
  );
}
