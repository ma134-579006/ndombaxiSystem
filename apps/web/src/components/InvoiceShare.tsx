import React from 'react';
import { api, ApiError } from '../api/client';
import { runDownload, runTransfer, toast } from './feedback';
import { Modal } from './ui';
import { formatKz } from '../format';

/**
 * Documento do motor fiscal externo (Vendus) desta fatura, com PDF original — ou
 * null se não houver (motor próprio). Falha de rede/servidor LANÇA: nunca se
 * entrega em silêncio a cópia do LPS de uma fatura que tem original na AGT.
 */
export async function originalFiscalDoc(invoiceId: string) {
  try {
    // Devolve o documento mesmo SEM PDF ainda (quem chama decide); null = motor próprio.
    return (await api.fiscalEngine.forInvoice(invoiceId)) ?? null;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null; // sem motor externo / servidor local
    throw e;
  }
}

/** Gera e descarrega o PDF da fatura (fatura física = imprimir; digital = enviar o PDF). */
export async function invoicePdf(invoiceId: string): Promise<void> {
  // Emitida pelo Cegid Vendus: entrega-se a fatura ORIGINAL (a que a AGT
  // conhece: Nº AGT e QR da AGT), nunca uma cópia refeita pelo LPS.
  let orig: Awaited<ReturnType<typeof originalFiscalDoc>>;
  try { orig = await originalFiscalDoc(invoiceId); } catch {
    toast.error('Sem ligação para confirmar a fatura original. Tente de novo.');
    return;
  }
  if (orig && !orig.has_pdf) {
    // Emitida pelo Vendus mas o PDF original ainda não chegou: não se entrega a cópia do LPS.
    toast.error('A fatura original ainda está a ser obtida do Cegid Vendus. Tente daqui a um minuto.');
    return;
  }
  if (orig) {
    const nome = String(orig.agt_number ?? orig.number ?? 'fatura').replace(/[\\/:*?"<>|\s]+/g, '_');
    await runDownload({ title: 'Fatura original', fileName: `${nome}.pdf`, make: () => api.fiscalEngine.pdf(orig.id) });
    return;
  }
  await runTransfer({ title: 'A gerar a fatura em PDF', kind: 'generate', task: async () => {
    const [{ buildInvoicePdf, invoiceFileName }, sale, identity] = await Promise.all([
      import('../pdf/invoicePdf'), api.sales.detail(invoiceId), api.branding().catch(() => null),
    ]);
    const pdf = await buildInvoicePdf(sale, identity);
    pdf.save(invoiceFileName(sale));
  } });
}

export type IssuedInvoice = { id: string; number: string; total: number };

/** Depois de faturar: o cliente escolhe fatura física (imprimir) ou digital (PDF, WhatsApp, e-mail). */
export function InvoiceShareModal({ inv, onClose, phone }: { inv: IssuedInvoice; onClose(): void; phone?: string | null }) {
  const msg = `Fatura ${inv.number} — ${formatKz(inv.total)}. Obrigado pela preferência!`;
  const wa = phone ? phone.replace(/[^\d]/g, '').replace(/^(?!244)(\d{9})$/, '244$1') : '';
  return (
    <Modal title={`Fatura ${inv.number}`} onClose={onClose}>
      <div className="rt-inv-total"><span>Total</span><strong>{formatKz(inv.total)}</strong></div>
      <div className="rt-inv-opts">
        <button className="vd-btn" onClick={() => void invoicePdf(inv.id)}>Imprimir (fatura física)</button>
        <button className="vd-btn outline" onClick={() => void invoicePdf(inv.id)}>Descarregar PDF</button>
        <a className="vd-btn outline" target="_blank" rel="noopener noreferrer" href={`https://wa.me/${wa}?text=${encodeURIComponent(msg)}`}>Enviar por WhatsApp</a>
        <a className="vd-btn outline" href={`mailto:?subject=${encodeURIComponent(`Fatura ${inv.number}`)}&body=${encodeURIComponent(msg)}`}>Enviar por e-mail</a>
      </div>
      <button className="btn ghost block" style={{ marginTop: 10 }} onClick={onClose}>Concluir</button>
    </Modal>
  );
}
