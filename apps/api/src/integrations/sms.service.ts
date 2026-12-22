import { Injectable, Logger } from '@nestjs/common';
import { createCipheriv, pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { isSafePublicUrl } from '../common/net/safe-request';
import { IntegrationsService, type ActiveIntegration } from './integrations.service';

const derive = promisify(pbkdf2);
const SMS_GATE = 'https://api.sms-gate.app/3rdparty/v1';
const HOUR = 3600_000;
export type SmsKind = 'code' | 'order' | 'other';

/** Número para SMS em formato internacional (+244…), ou null se não for um telemóvel. */
export function smsNumber(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D+/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9) d = `244${d}`;
  // Angola: só telemóveis (9XX…); os fixos não recebem SMS.
  if (d.startsWith('244')) return /^2449\d{8}$/.test(d) ? `+${d}` : null;
  return d.length >= 10 && d.length <= 15 ? `+${d}` : null;
}

/** Texto curto e sem acentos: um SMS leva 160 letras sem acentos, mas só 70 com eles (gastava a dobrar). */
export function smsText(text: string, max = 300): string {
  const t = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00ab\u00bb\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014\u2022\u00b7]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[^\x20-\x7e\n]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

/** Cifra da app (frase secreta): AES-256-CBC com chave PBKDF2-SHA1; o sal serve também de IV. */
export async function encryptSms(value: string, passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const rounds = 75_000;
  const c = createCipheriv('aes-256-cbc', await derive(passphrase, salt, rounds, 32, 'sha1'), salt);
  const body = Buffer.concat([c.update(value, 'utf8'), c.final()]).toString('base64');
  return ['', 'aes-256-cbc/pbkdf2-sha1', `i=${rounds}`, salt.toString('base64'), body].join('$');
}

/**
 * SMS DIRETO PARA O NÚMERO, pelo chip de um telemóvel Android da empresa (app gratuita e de código
 * aberto «SMS Gateway for Android», sms-gate.app): não há fornecedor a pagar, só o plano de SMS do
 * chip. Chega sem internet, sem WhatsApp e com a app fechada. Super Admin → Integrações → SMS.
 *
 * Códigos, recuperação de senha e encomendas vão SEMPRE por SMS; os outros avisos só quando o
 * WhatsApp não saiu (ou sempre/nunca, conforme a configuração). Os limites protegem o chip.
 */
@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly integrations: IntegrationsService) {}

  private async active(): Promise<(ActiveIntegration & { user: string; password: string; passphrase: string }) | null> {
    const c = await this.integrations.getActive('SMS').catch(() => null);
    const user = String(c?.settings?.username ?? '').trim();
    // A senha pode levar a frase de cifra a seguir a um espaço: o texto e o número seguem cifrados
    // de ponta a ponta e só o telemóvel emissor os lê.
    const [password, ...rest] = (c?.secret ?? '').trim().split(/\s+/);
    return c && user && password ? { ...c, user, password, passphrase: rest.join(' ') } : null;
  }

  async ready(): Promise<boolean> { return !!(await this.active()); }

  /** Já atingiu `max` envios nesta janela? */
  private full(key: string, max: number, window: number): boolean {
    const since = Date.now() - window;
    const v = (this.hits.get(key) ?? []).filter((t) => t > since);
    this.hits.set(key, v);
    return v.length >= max;
  }

  /**
   * `code`: códigos/recuperação (prioridade máxima); `order`: encomendas; `other`: restantes avisos
   * (`waSent` diz se o WhatsApp já saiu). Devolve se o pedido foi aceite para envio.
   */
  async send(phone: string | null | undefined, text: string, kind: SmsKind, waSent = false): Promise<boolean> {
    const to = smsNumber(phone);
    const c = to ? await this.active() : null;
    if (!to || !c) return false;
    if (kind === 'other') {
      const mode = String(c.settings?.others ?? '').trim().toLowerCase();
      if (mode.startsWith('n') || (waSent && !mode.startsWith('s'))) return false;
    }
    // Por número e por hora, e no total por dia (o do chip). Os códigos têm contagem própria: uma
    // enchente de avisos nunca impede alguém de recuperar a senha.
    const perDay = Math.min(5000, Number(String(c.settings?.perDay ?? '').replace(/\D/g, '')) || 400);
    const mine = `${kind}|${to}`;
    const day = kind === 'code' ? 'day|code' : 'day|rest';
    if (this.full(mine, { code: 6, order: 12, other: 10 }[kind], HOUR) || this.full(day, perDay, 24 * HOUR)) {
      this.log.warn(`SMS não enviado: limite atingido (${kind})`);
      return false;
    }
    const now = Date.now();
    this.hits.get(mine)!.push(now);
    this.hits.get(day)!.push(now);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!k.startsWith('day|') && !v.some((t) => t > now - HOUR)) this.hits.delete(k);
    const err = await this.post(c, to, smsText(text), kind === 'code' ? 110 : kind === 'order' ? 50 : 0, kind === 'code' ? 600 : 6 * 3600);
    if (err) this.log.warn(`SMS: ${err}`);
    return !err;
  }

  /** Envia já um SMS de teste (Super Admin → Integrações → SMS → Testar ligação). */
  async test(): Promise<{ ok: boolean; status: string }> {
    const c = await this.active();
    if (!c) return { ok: false, status: 'Faltam o utilizador ou a senha que a app do telemóvel mostra' };
    const to = smsNumber(String(c.settings?.testPhone ?? ''));
    if (!to) return { ok: false, status: 'Indique o telemóvel que recebe o SMS de teste' };
    const err = await this.post(c, to, 'LPS Vendas: SMS de teste. As notificacoes por SMS estao a funcionar.', 110, 600);
    return err ? { ok: false, status: err }
      : { ok: true, status: `pedido aceite, o telemóvel emissor vai enviar para o número terminado em ${to.slice(-3)}. Se não chegar em 1 minuto, confirme que a app está ligada e que o chip tem SMS` };
  }

  private async post(c: { settings: Record<string, unknown>; user: string; password: string; passphrase: string }, to: string, text: string, priority: number, ttl: number): Promise<string | null> {
    const base = String(c.settings?.server ?? '').trim().replace(/\/+$/, '') || SMS_GATE;
    const local = process.env.NODE_ENV !== 'production' && process.env.SMS_ALLOW_LOCAL === '1';
    if (!local && (!/^https:/i.test(base) || !isSafePublicUrl(base))) return 'endereço do servidor de SMS inválido (use https)';
    try {
      const enc = (v: string): Promise<string> => (c.passphrase ? encryptSms(v, c.passphrase) : Promise.resolve(v));
      const sim = Number(String(c.settings?.sim ?? '').replace(/\D/g, '')) || undefined;
      const res = await fetch(`${base}/messages`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Basic ${Buffer.from(`${c.user}:${c.password}`).toString('base64')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ textMessage: { text: await enc(text) }, phoneNumbers: [await enc(to)], isEncrypted: !!c.passphrase, priority, ttl, ...(sim ? { simNumber: sim } : {}) }),
      });
      if (res.ok) return null;
      if (res.status === 401 || res.status === 403) return 'utilizador ou senha da app de SMS errados';
      return `o serviço de SMS respondeu HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 120)}`;
    } catch (e) { return `sem ligação ao serviço de SMS: ${(e as Error).message}`; }
  }
}
