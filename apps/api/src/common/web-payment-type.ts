/**
 * Meio de pagamento da encomenda online → chave do mapa de pagamentos do motor
 * Vendus (CASH/CARD/TRANSFER/REFERENCE/EXPRESS, configurado no Super Admin).
 * Sem meio conhecido → transferência (pagamento à loja, confirmado pelo gestor).
 */
export function webPaymentType(method: string | null | undefined): string {
  switch (String(method ?? '').toUpperCase()) {
    case 'CASH': return 'CASH';
    case 'MULTICAIXA_EXPRESS':
    case 'EXPRESS': return 'EXPRESS';
    case 'REFERENCE': return 'REFERENCE';
    case 'CARD':
    case 'TPA': return 'CARD';
    default: return 'TRANSFER';
  }
}
