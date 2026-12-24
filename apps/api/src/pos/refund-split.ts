/** Um meio de pagamento e o valor que passou por ele. */
export interface MethodAmount { type: string; amount: number }

const cents = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Por onde volta o dinheiro de um estorno. Uma venda paga por vários meios (dinheiro + cartão) devolve-se
 * por onde entrou: começa-se na maior parcela e nunca se tira de um meio mais do que lá entrou (menos o que
 * já foi devolvido). Antes ia tudo para um só meio: anular uma venda meia em dinheiro, meia em cartão tirava
 * da gaveta o valor inteiro e a caixa fechava com falta.
 */
export function splitRefund(paid: MethodAmount[], refunded: MethodAmount[], amount: number): MethodAmount[] {
  const sum = (list: MethodAmount[]): Map<string, number> => list.reduce((m, p) => m.set(p.type, cents((m.get(p.type) ?? 0) + p.amount)), new Map<string, number>());
  const back = sum(refunded);
  // Parcelas iguais: primeiro o dinheiro, que é o que o cliente leva logo na mão.
  const order = [...sum(paid)].sort((a, b) => b[1] - a[1] || Number(b[0] === 'CASH') - Number(a[0] === 'CASH'));
  const out = new Map<string, number>();
  let left = cents(amount);
  for (const [type, value] of order) {
    const part = Math.min(left, Math.max(0, cents(value - (back.get(type) ?? 0))));
    if (part > 0) { out.set(type, part); left = cents(left - part); }
  }
  // Sem registo do pagamento (ou estornos antigos a mais): fica no meio principal da venda.
  if (left > 0) { const type = order[0]?.[0] ?? 'CASH'; out.set(type, cents((out.get(type) ?? 0) + left)); }
  return [...out].map(([type, value]) => ({ type, amount: value }));
}
