import { doorById, type Door } from './doors';
import { THREAT_LABEL, type ThreatKind } from './threats';

/** O que o agente de segurança DIZ ao Super Admin sobre cada ataque (texto fixo: não gasta IA nem falha sem ela). */
export type DefenseAction = 'RECUSADO' | 'VIGIADO' | 'BLOQUEADO' | 'PORTA_FECHADA' | 'AVISO';
export interface AttackRow { id: string; firstAt: Date; lastAt: Date; ip: string; kind: string; door: string; path: string | null; count: number; severity: number; action: string; until: Date | null; seenAt: Date | null }
export interface AttackView { id: string; at: string; lastAt: string; what: string; where: string; port: string; from: string; ip: string | null; count: number; severity: number; action: string; done: string; until: string | null; seen: boolean; door: { id: string; label: string; closable: boolean }; text: string }

const hora = (d: Date) => d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Luanda' });
const dia = (d: Date) => d.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', timeZone: 'Africa/Luanda' });
/** «15:40» no próprio dia; «24 de dezembro às 15:40» noutro. */
export const quando = (d: Date, now = new Date()) => (dia(d) === dia(now) ? hora(d) : `${dia(d)} às ${hora(d)}`);
export const kindLabel = (k: string) => THREAT_LABEL[k as ThreatKind] ?? k.toLowerCase();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Caminho que se pode mostrar e dar a ler à IA: quem ataca escolhe o que escreve no endereço, por isso só
 * passam letras, números e sinais simples, e curto. Nunca chega texto livre do atacante ao agente.
 */
export const safePath = (p: string | null | undefined) => (p ?? '').replace(/[^a-z0-9/_.:-]/gi, '').slice(0, 60);

export function view(a: AttackRow, now = new Date()): AttackView {
  const door: Door = doorById(a.door), many = a.ip === '*', p = safePath(a.path), vezes = `${a.count} ${a.count === 1 ? 'pedido' : 'pedidos'}`;
  const ate = a.until ? ` até ${quando(a.until, now)}` : '';
  const done = a.action === 'BLOQUEADO' ? `Recusei os pedidos e bloqueei o endereço${ate}. Quem já tinha entrado continua a trabalhar.`
    : a.action === 'VIGIADO' ? `Recusei os pedidos e pus o endereço sob vigilância${ate}: só passam pedidos normais e devagar.`
      : a.action === 'PORTA_FECHADA' ? `Recusei os pedidos e fechei esta porta${ate}. O resto do sistema continua a funcionar.`
        : a.action === 'AVISO' ? 'Ainda não bloqueei ninguém: prefiro que decida.' : 'Recusei os pedidos. Nada chegou aos dados.';
  const from = many ? 'muitos endereços ao mesmo tempo' : `IP ${a.ip}`;
  const next = [!many && a.action !== 'BLOQUEADO' ? 'bloquear o endereço por 24 horas' : '', door.closable && a.action !== 'PORTA_FECHADA' ? `fechar a porta «${door.label}» por uns minutos` : ''].filter(Boolean);
  const what = cap(kindLabel(a.kind)), where = p ? `${door.label} (${p})` : door.label, port = `HTTPS 443 · ${door.label}`;
  const text = [`${a.severity >= 3 ? 'Atenção: detetei um ataque' : 'Detetei uma tentativa de ataque'} às ${hora(a.firstAt)}.`, `O quê: ${what} (${vezes}).`, `Onde: ${where}.`, `Porta: ${port}.`, `De onde: ${from}.`, `O que já fiz: ${done}`, next.length ? `Se quiser, posso ${next.join(' ou ')}.` : ''].filter(Boolean).join('\n');
  return { id: a.id, at: a.firstAt.toISOString(), lastAt: a.lastAt.toISOString(), what, where, port, from, ip: many ? null : a.ip, count: a.count, severity: a.severity, action: a.action, done, until: a.until?.toISOString() ?? null, seen: !!a.seenAt, door: { id: door.id, label: door.label, closable: door.closable }, text };
}

/** Gravidade: decide se toca no telemóvel (2 e 3) e se manda e-mail (3). */
export function severityOf(kind: ThreatKind, action: DefenseAction, level: number): number {
  if (kind === 'SENHAS' || action === 'PORTA_FECHADA' || (action === 'BLOQUEADO' && level >= 2)) return 3;
  return ['SQL', 'SCRIPT', 'PASTAS', 'COMANDO', 'TOKEN_FALSO'].includes(kind) || action === 'VIGIADO' ? 2 : 1;
}

/** Resposta do Super Admin por WhatsApp → o que ele quer. Só palavras claras; o resto vai para o agente. */
export function readReply(text: string): 'block' | 'close' | 'open' | 'free' | 'seen' | null {
  const t = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); if (t.length > 60 || /\bnao\b/.test(t)) return null;
  if (/^(desbloque|liberta|solta)/.test(t)) return 'free'; if (/^(bloque|trava)/.test(t)) return 'block'; if (/^fech/.test(t)) return 'close'; if (/^(abr[ea]|reabr)/.test(t)) return 'open';
  return /^(ok|visto|ja vi|obrigad[oa]|certo)[.! ]*$/.test(t) ? 'seen' : null;
}
