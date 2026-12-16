import React, { useEffect, useMemo, useRef, useState } from 'react';
import { UiIcon } from '../components/UiIcon';
import QRCode from 'qrcode';
import './pass.css';
import { colorOf, initialsOf } from '../components/UserAvatar';
import { code128Svg } from './code128';
import { passBarcodeValue } from './passCode';
import { downloadBlob, initials, passFileName, passPdf, type PassCard } from './passPdf';

/** O cartão no ecrã (igual ao PDF). */
export function PassCardFace({ card }: { card: PassCard }) {
  const [qr, setQr] = useState<string | null>(null);
  const [logoOk, setLogoOk] = useState(true);
  const [photoOk, setPhotoOk] = useState(true);
  useEffect(() => setPhotoOk(true), [card.photoUrl]);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(card.code, { errorCorrectionLevel: 'M', margin: 1, scale: 8, color: { dark: '#0f172aff', light: '#ffffffff' } })
      .then((u: string) => { if (live) setQr(u); }).catch(() => undefined);
    return () => { live = false; };
  }, [card.code]);
  const bar = useMemo(() => code128Svg(passBarcodeValue(card.code), 60), [card.code]);
  return (
    <figure className="pass-card" aria-label={`Pass de ${card.name}`} style={{ margin: 0 }}>
      <div className="pass-card-top">
        <div className="pass-card-logo">
          {card.logoUrl && logoOk ? <img src={card.logoUrl} alt="" onError={() => setLogoOk(false)} /> : initials(card.companyName)}
        </div>
        <div className="pass-card-co">{card.companyName}</div>
        <div className="pass-card-kind">PASS DE FUNCIONÁRIO</div>
      </div>
      <div className="pass-card-photo" style={card.photoUrl && photoOk ? undefined : { background: colorOf(card.name || card.email || '') }}>
        {card.photoUrl && photoOk
          ? <img src={card.photoUrl} alt={`Fotografia de ${card.name}`} onError={() => setPhotoOk(false)} />
          : <span aria-label={card.name} role="img">{initialsOf(card.name, card.email)}</span>}
      </div>
      <div className="pass-card-name">{card.name}</div>
      <div className="pass-card-role">{card.role}</div>
      {card.storeName ? <div className="pass-card-store">{card.storeName}</div> : null}
      <div className="pass-card-qr">{qr ? <img src={qr} alt="QR code do pass" /> : <span style={{ display: 'block', width: '28cqw', height: '28cqw' }} />}</div>
      <div className="pass-card-bar" dangerouslySetInnerHTML={{ __html: bar }} aria-hidden />
      <div className="pass-card-code">{card.code.replace(/(.{5})/g, '$1 ').trim()}</div>
      <span className="pass-card-strip" aria-hidden />
    </figure>
  );
}

/**
 * Painel do pass: cartão + «Descarregar PDF», «Imprimir» e «Gerar novo pass».
 * `load` devolve o cartão; `regenerate` (opcional) substitui o pass.
 */
export function PassPanel({ load, regenerate, confirm }: {
  load(): Promise<PassCard>;
  regenerate?(): Promise<PassCard>;
  confirm?(msg: string): Promise<boolean>;
}) {
  const [card, setCard] = useState<PassCard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<'pdf' | 'print' | 'new' | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let live = true;
    loadRef.current().then((c) => { if (live) setCard(c); }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Não foi possível carregar o pass.'); });
    return () => { live = false; };
  }, []);

  const pdf = async () => {
    if (!card) return;
    setBusy('pdf');
    try { downloadBlob(await passPdf(card), passFileName(card)); } finally { setBusy(null); }
  };
  const print = async () => {
    if (!card) return;
    setBusy('print');
    try {
      const url = URL.createObjectURL(await passPdf(card));
      const w = window.open(url, '_blank');
      if (!w) downloadBlob(await passPdf(card), passFileName(card));
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } finally { setBusy(null); }
  };
  const renew = async () => {
    if (!regenerate) return;
    const ok = confirm ? await confirm('Gerar um pass novo? O pass atual deixa de funcionar de imediato (use quando o cartão se perdeu).') : window.confirm('Gerar um pass novo? O pass atual deixa de funcionar.');
    if (!ok) return;
    setBusy('new');
    try { setCard(await regenerate()); } catch (e) { setErr(e instanceof Error ? e.message : 'Falhou.'); } finally { setBusy(null); }
  };

  if (err) return <div className="pass-err" role="alert" style={{ margin: 0 }}>{err}</div>;
  if (!card) return <div className="pass-panel"><div className="pass-card" style={{ opacity: .4 }} aria-busy="true" /></div>;
  return (
    <div className="pass-panel">
      <PassCardFace card={card} />
      <div className="pass-actions">
        <button type="button" className="btn primary" onClick={() => void pdf()} disabled={!!busy}>{busy === 'pdf' ? 'A preparar…' : <><UiIcon e="download" size={16} /> Descarregar PDF</>}</button>
        <button type="button" className="btn" onClick={() => void print()} disabled={!!busy}><UiIcon e="printer" size={16} /> Imprimir</button>
        {regenerate ? <button type="button" className="btn ghost" onClick={() => void renew()} disabled={!!busy}>{busy === 'new' ? 'A gerar…' : 'Gerar novo pass'}</button> : null}
      </div>
      <p className="pass-note">Imprima em cartão (tamanho de cartão bancário). Serve para entrar e desbloquear o ecrã: na câmara (telemóvel/PC tátil) ou no leitor de código de barras. Mudar a senha ou o PIN não muda o pass: se o cartão se perder, gere um novo — o antigo deixa de funcionar de imediato.</p>
    </div>
  );
}
