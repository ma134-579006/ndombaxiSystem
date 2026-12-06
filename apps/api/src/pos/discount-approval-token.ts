import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * Prova ASSINADA de que um supervisor/gerente aprovou (com o PIN, no balcão e com
 * rede) um desconto manual a ESTE caixa, nesta empresa.
 *
 * Porquê: as vendas da fila offline (`offline: true`) não trazem o PIN — e até
 * aqui o servidor aceitava QUALQUER desconto nelas, «não verificado». Como a flag
 * vem do cliente, um caixa com rede podia enviar `offline: true` e vender com
 * 99,99 % de desconto sem aprovação (auditoria 2026-12, AUD-001). Agora a Caixa
 * guarda este token na venda em fila e o servidor confere-o ao sincronizar.
 *
 * Formato: base64url(JSON) + "." + HMAC-SHA256 (chave derivada de JWT_ACCESS_SECRET).
 */
export interface DiscountApproval {
  /** Caixa a quem foi dada a aprovação. */
  sub: string;
  /** Empresa (schema) — um token não serve noutra empresa. */
  tenant: string;
  approverId: string;
  approverName: string;
  /** Identificador único do token: cada aprovação serve UMA venda (uso único, conferido na auditoria). */
  jti: string;
  /** Desconto máximo aprovado (fração 0–1). Uma linha acima disto não fica coberta. */
  maxRate?: number;
  /** Expira (epoch s). Cobre vendas offline que só sobem dias depois. */
  exp: number;
}

/** Validade: a venda tem de ter sido feita pouco depois, mas a fila pode subir dias depois. */
export const APPROVAL_TTL_SECONDS = 7 * 24 * 3600;

function key(): Buffer {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_SECRET em falta');
  return createHmac('sha256', secret).update('lps:discount-approval:v1').digest();
}

export function signDiscountApproval(p: Omit<DiscountApproval, 'exp' | 'jti'>, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...p, jti: randomUUID(), exp: Math.floor(now / 1000) + APPROVAL_TTL_SECONDS })).toString('base64url');
  const mac = createHmac('sha256', key()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** Devolve a aprovação se o token for autêntico, válido e deste caixa/empresa; senão null. */
export function verifyDiscountApproval(token: string | null | undefined, sub: string, tenant: string, now = Date.now()): DiscountApproval | null {
  if (!token || token.length > 2048) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', key()).update(body).digest();
  let given: Buffer;
  try { given = Buffer.from(mac, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let p: DiscountApproval;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (p.sub !== sub || p.tenant !== tenant || typeof p.exp !== 'number' || p.exp * 1000 < now) return null;
  if (typeof p.jti !== 'string' || !p.jti) return null;
  return p;
}
