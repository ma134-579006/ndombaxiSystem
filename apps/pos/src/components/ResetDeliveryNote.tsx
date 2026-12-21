import { useEffect, useState } from 'react';

/** Resultado do envio da recuperação devolvido pela API. */
export type ResetDelivery = { status: 'SENT' | 'ACCEPTED' | 'FAILED'; error?: string; track?: string; to?: string; /** Saiu também por SMS, direto para o número. */ sms?: boolean };

/**
 * Mostra se a mensagem de recuperação saiu MESMO: e-mail enviado, WhatsApp enviado → entregue →
 * lido (seguido em tempo real pelo webhook da Meta) ou «não enviada» com o motivo.
 */
export function ResetDeliveryNote({ delivery, email, poll }: {
  delivery: ResetDelivery;
  email: string;
  poll: (track: string) => Promise<{ status: string; error: string | null }>;
}) {
  const [live, setLive] = useState<{ status: string; error: string | null } | null>(null);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    setLive(null); setWaited(false);
    const track = delivery.track;
    if (delivery.status !== 'ACCEPTED' || !track) return;
    let stop = false;
    const t0 = Date.now();
    let timer = 0;
    const tick = async () => {
      if (stop) return;
      const r = await poll(track).catch(() => null);
      if (stop) return;
      if (r) setLive(r);
      const final = r && ['DELIVERED', 'READ', 'FAILED'].includes(r.status);
      if (final) return;
      if (Date.now() - t0 > 90_000) { setWaited(true); return; }
      timer = window.setTimeout(() => void tick(), 3000);
    };
    timer = window.setTimeout(() => void tick(), 1500);
    return () => { stop = true; window.clearTimeout(timer); };
  }, [delivery, poll]);

  if (delivery.status === 'FAILED') {
    return <div className="va-error" role="alert"><b>Mensagem não enviada.</b> {delivery.error}</div>;
  }
  const bySms = delivery.sms ? ' Enviámos também por SMS para o seu telemóvel.' : '';
  if (delivery.status === 'SENT' && delivery.sms && delivery.to) {
    return <div className="va-ok" role="status"><b>SMS enviado</b> para {delivery.to}. Abra o link (válido 1 hora).</div>;
  }
  if (delivery.status === 'SENT') {
    return <div className="va-ok" role="status"><b>E-mail enviado</b> para {email}. Válido 1 hora. Veja também a pasta Spam/Promoções.{bySms}</div>;
  }
  const st = live?.status ?? 'ACCEPTED';
  const to = delivery.to ? ` para ${delivery.to}` : '';
  if (st === 'FAILED' && delivery.sms) {
    return <div className="va-ok" role="status"><b>SMS enviado</b>{to}. O WhatsApp não entregou, mas o link também foi por SMS (válido 1 hora).</div>;
  }
  if (st === 'FAILED') {
    return <div className="va-error" role="alert"><b>Mensagem não entregue no WhatsApp.</b> {live?.error ?? ''}</div>;
  }
  if (st === 'READ') return <div className="va-ok" role="status"><b>✓✓ Mensagem lida</b> no WhatsApp{to}. Abra o link (válido 1 hora).</div>;
  if (st === 'DELIVERED') return <div className="va-ok" role="status"><b>✓✓ Mensagem entregue</b> no WhatsApp{to}. Abra o link (válido 1 hora).</div>;
  return (
    <div className="va-ok" role="status" aria-live="polite">
      <b>✓ Mensagem enviada</b> por WhatsApp{to}.{' '}
      {waited ? 'A Meta ainda não confirmou a entrega.' : 'A confirmar a entrega…'}{bySms}
    </div>
  );
}
