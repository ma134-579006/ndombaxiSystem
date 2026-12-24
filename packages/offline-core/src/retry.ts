/**
 * CARREGAR OUTRA VEZ SEM PAGAR DUAS VEZES.
 *
 * Quando a internet cai depois de o servidor gravar mas antes de a resposta chegar, a pessoa vê um erro e carrega outra vez. Numa
 * venda isso já estava protegido; noutras escritas (receber uma dívida, cobrar parte de uma mesa, dar entrada de stock, lançar um
 * consumo) a segunda valia a dobrar. Cada uma dessas escritas leva um número de operação; se a resposta não chegou e o pedido
 * seguinte é IGUAL, leva o MESMO número, e o servidor devolve o que já tinha feito em vez de o repetir.
 */
const WORTH_TWICE = /\/(payment|pay|invoice|split-invoice|dispense|folio|items|production|entry|write-off|transfer|batches|movement|receive|expenses|withdrawals|advances|orders|reservations|appointments|admissions|consultations|exams|prescriptions|service-orders)$/;
/** Como se paga pode mudar entre as duas tentativas (o cliente tira o cartão e dá dinheiro): continua a ser a mesma cobrança. */
const HOW_TO_PAY = new Set(['paymentType', 'payments', 'tendered', 'changeGiven', 'method']);
/** Passado este tempo já não é «carregar outra vez»: é outra operação igual. */
const STILL_SAME_MS = 3 * 60_000;

export class RetryGuard {
  private readonly unsure = new Map<string, { id: string; at: number }>();
  constructor(private readonly newId: () => string, private readonly now: () => number = Date.now) {}

  /** Número da operação para este pedido, ou `null` se repeti-lo não faz mal. */
  begin(method: string, path: string, body?: unknown): { key: string; id: string } | null {
    if (method.toUpperCase() !== 'POST' || !WORTH_TWICE.test(path.split('?')[0].replace(/\/$/, ''))) return null;
    const what = body && typeof body === 'object' && !Array.isArray(body) ? Object.fromEntries(Object.entries(body).filter(([k]) => !HOW_TO_PAY.has(k))) : body;
    const key = `${path} ${JSON.stringify(what ?? null)}`, last = this.unsure.get(key);
    if (last && this.now() - last.at < STILL_SAME_MS) return { key, id: last.id };
    this.unsure.delete(key);
    return { key, id: this.newId() };
  }
  /** Não se sabe se o servidor gravou (sem resposta, tempo esgotado, servidor em baixo). */
  doubt(op: { key: string; id: string } | null): void {
    if (!op) return;
    if (this.unsure.size > 50) this.unsure.clear();
    this.unsure.set(op.key, { id: op.id, at: this.now() });
  }
  /** O servidor respondeu: gravou ou recusou. A próxima igual é uma operação nova. */
  settle(op: { key: string } | null): void { if (op) this.unsure.delete(op.key); }
}
