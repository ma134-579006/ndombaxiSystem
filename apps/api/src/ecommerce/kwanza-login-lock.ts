import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Bloqueio POR CONTA (complementa o limite por IP): 8 senhas erradas para o mesmo telefone/email em 15 min
 * → essa conta fica 15 min sem aceitar senhas, venha o pedido de que IP vier. Uma entrada certa limpa a contagem.
 */
export class LoginLock {
  private readonly fails = new Map<string, { n: number; first: number; until: number }>();
  constructor(private readonly max = 8, private readonly windowMs = 15 * 60_000) {}
  check(login: string, now = Date.now()) {
    const f = this.fails.get(login);
    if (f && f.until > now) throw new HttpException(`Demasiadas tentativas erradas. Tente de novo dentro de ${Math.ceil((f.until - now) / 60_000)} min ou use «Recuperar senha».`, HttpStatus.TOO_MANY_REQUESTS);
  }
  fail(login: string, now = Date.now()) {
    let f = this.fails.get(login);
    if (!f || now - f.first > this.windowMs) f = { n: 0, first: now, until: 0 };
    f.n++;
    if (f.n >= this.max) f.until = now + this.windowMs;
    this.fails.set(login, f);
    if (this.fails.size > 50_000) for (const [k, v] of this.fails) if (v.until < now && now - v.first > this.windowMs) this.fails.delete(k);
  }
  ok(login: string) { this.fails.delete(login); }
}

/**
 * Chave da conta igual à do serviço (email em minúsculas; telefone só com dígitos e sem o 244/00244),
 * para «923…», «+244 923…» e «00244923…» contarem como a MESMA conta.
 */
export function loginKey(login: string): string {
  const l = (login ?? '').trim().toLowerCase();
  if (l.includes('@')) return l;
  const d = l.replace(/\D/g, '');
  return `tel:${d.startsWith('00244') ? d.slice(5) : d.length > 9 && d.startsWith('244') ? d.slice(3) : d}`;
}
