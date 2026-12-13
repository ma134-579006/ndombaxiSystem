import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Env } from '../../config/env.validation';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret, maskSecret } from '../crypto/secret-box';
import { htmlToText, richEmailHtml, richText, textToEmailHtml, wrapHtmlFragment, type RichDetails } from './mail-template';

/** "joao.silva@x.com" → "jo***@x.com" (para logs: identifica sem expor). */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}

/**
 * Envio de e-mails transaccionais (boas-vindas, recuperação de senha/PIN, alertas).
 *
 * Configuração SMTP, por ordem de prioridade:
 *   1) BD (mail_config) — gerida pelo SUPER ADMIN no painel, sem código nem env;
 *   2) Env do Render (SMTP_HOST/PORT/USER/PASS/FROM/SECURE) — fallback.
 * Sem nenhuma das duas, os e-mails só vão para o log e `isEnabled()` é falso.
 */
export interface MailConfigView {
  host: string | null;
  port: number;
  secure: boolean;
  username: string | null;
  fromAddr: string | null;
  enabled: boolean;
  hasPassword: boolean;
  passwordMask: string | null;
  source: 'db' | 'env' | 'none';
}

interface Sender { sendMail(m: { from: string; to: string; subject: string; text?: string; html?: string }): Promise<unknown> }
interface Resolved { transporter: Sender; from: string }

/**
 * «Ponte Google»: quando o servidor não pode abrir SMTP (o Render grátis bloqueia as portas
 * 25/465/587), o «host» guarda o URL de um Google Apps Script da conta Gmail, que envia pelo
 * MailApp. A API fala com ele por HTTPS (porta 443). O URL é longo e secreto (fica só na BD).
 */
export function isRelayUrl(host: string | null | undefined): boolean {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/.test(String(host ?? '').trim());
}

function relaySender(url: string, key: string): Sender {
  return {
    async sendMail(m) {
      const name = /^\s*"?([^"<]+?)"?\s*</.exec(m.from)?.[1]?.trim() || 'LPS Vendas';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, to: m.to, subject: m.subject, text: m.text ?? '', html: m.html ?? '', name }),
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.text();
      let j: { ok?: boolean; error?: string } = {};
      try { j = JSON.parse(body) as typeof j; } catch { /* resposta não-JSON */ }
      if (!res.ok || j.ok !== true) throw new Error(`Ponte Google: ${j.error || `HTTP ${res.status}`}`);
      return j;
    },
  };
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private cache: { key: string; resolved: Resolved } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key(): string {
    return this.config.get('CONFIG_ENCRYPTION_KEY', { infer: true });
  }

  /** Lê os parâmetros SMTP efectivos (BD tem prioridade; senão env). */
  private async params(): Promise<
    { host: string; port: number; secure: boolean; user: string; pass: string; from: string; source: 'db' | 'env'; cacheKey: string } | null
  > {
    const row = await this.prisma.mailConfig.findFirst().catch(() => null);
    if (row && row.enabled && isRelayUrl(row.host) && row.passwordEnc) {
      // Ponte Google (HTTPS): a «senha» é a chave secreta que o script exige.
      let key = '';
      try { key = decryptSecret(row.passwordEnc, this.key); } catch { key = ''; }
      if (key) return {
        host: row.host!.trim(), port: 443, secure: true, user: row.username ?? '', pass: key,
        from: row.fromAddr || (row.username ? `LPS Vendas <${row.username}>` : 'LPS Vendas'),
        source: 'db', cacheKey: `relay:${row.updatedAt.getTime()}`,
      };
    }
    if (row && row.enabled && row.host && row.username && row.passwordEnc) {
      let pass = '';
      try { pass = decryptSecret(row.passwordEnc, this.key); } catch { pass = ''; }
      if (pass) {
        return {
          host: row.host, port: row.port, secure: row.secure, user: row.username, pass,
          from: row.fromAddr || `LPS Vendas <${row.username}>`,
          source: 'db', cacheKey: `db:${row.updatedAt.getTime()}`,
        };
      }
    }
    const host = process.env.SMTP_HOST;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (host && user && pass) {
      const port = Number(process.env.SMTP_PORT ?? 465);
      const secure = (process.env.SMTP_SECURE ?? (port === 465 ? 'true' : 'false')) === 'true';
      return {
        host, port, secure, user, pass,
        from: process.env.SMTP_FROM || `LPS Vendas <${user}>`,
        source: 'env', cacheKey: `env:${host}:${port}:${user}`,
      };
    }
    return null;
  }

  private async resolve(): Promise<Resolved | null> {
    const p = await this.params();
    if (!p) { this.cache = null; return null; }
    if (this.cache?.key === p.cacheKey) return this.cache.resolved;
    if (isRelayUrl(p.host)) {
      this.cache = { key: p.cacheKey, resolved: { transporter: relaySender(p.host, p.pass), from: p.from } };
      this.logger.log('E-mail pronto pela ponte Google (Apps Script, HTTPS).');
      return this.cache.resolved;
    }
    // Tempos curtos: uma porta SMTP bloqueada falha em ~20 s em vez de pendurar o pedido 2 min.
    const transporter = nodemailer.createTransport({
      host: p.host, port: p.port, secure: p.secure, auth: { user: p.user, pass: p.pass },
      connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000,
    });
    this.cache = { key: p.cacheKey, resolved: { transporter, from: p.from } };
    this.logger.log(`E-mail SMTP pronto (${p.host}:${p.port}, fonte: ${p.source}).`);
    return this.cache.resolved;
  }

  /** Há SMTP real configurado? (a recuperação por e-mail precisa disto). */
  async isEnabled(): Promise<boolean> {
    return (await this.params()) !== null;
  }

  /** Envia texto simples (ou regista no log se não houver SMTP). */
  async send(to: string, subject: string, body: string): Promise<void> {
    const r = await this.resolve();
    // Sem SMTP: regista só destinatário (mascarado) e assunto. NUNCA o corpo —
    // leva senhas temporárias e links de recuperação, que ficavam legíveis nos
    // logs do servidor (achado na auditoria, logs do Render 2026-11-07).
    if (!r) { this.logger.warn(`[MAIL-LOG] e-mail NÃO enviado (SMTP não configurado) to=${maskEmail(to)} subject="${subject}" (${body.length} caracteres)`); return; }
    // Texto + HTML com o modelo da marca (o cliente de e-mail escolhe o que mostra).
    await r.transporter.sendMail({ from: r.from, to, subject, text: body, html: textToEmailHtml(subject, body) });
  }

  /** Notificação rica (detalhes + produtos + totais + botão) com o modelo da marca. */
  async sendRich(to: string, subject: string, p: { greeting?: string; intro?: string; rich: RichDetails; link?: string; cta?: string; signature?: string }): Promise<void> {
    const r = await this.resolve();
    if (!r) { this.logger.warn(`[MAIL-LOG rich] e-mail NÃO enviado (SMTP não configurado) to=${maskEmail(to)} subject="${subject}"`); return; }
    const text = [p.greeting, p.intro, richText(p.rich), p.link ? `${p.cta || 'Ver no painel'}: ${p.link}` : '', p.signature ? `— ${p.signature}` : '']
      .filter(Boolean).join('\n\n');
    await r.transporter.sendMail({ from: r.from, to, subject, text, html: richEmailHtml({ subject, ...p }) });
  }

  /** Envia HTML. Lança se o SMTP não estiver configurado (para a UI avisar). */
  async sendHtml(to: string, subject: string, html: string): Promise<void> {
    const r = await this.resolve();
    if (!r) { this.logger.warn(`[MAIL-LOG html] to=${maskEmail(to)} subject="${subject}"`); throw new Error('Serviço de e-mail não configurado.'); }
    const full = wrapHtmlFragment(subject, html);
    await r.transporter.sendMail({ from: r.from, to, subject, html: full, text: htmlToText(html) });
  }

  async sendWelcome(to: string, companyName: string, companyCode: string, tempPassword: string): Promise<void> {
    await this.send(
      to,
      `Bem-vindo ao LPS Vendas — ${companyName}`,
      [
        `Olá,`, ``,
        `A sua empresa "${companyName}" foi registada na plataforma LPS Vendas.`,
        `Código da empresa: ${companyCode}`,
        `Senha temporária: ${tempPassword}`, ``,
        `O acesso será activado após aprovação. Altere a senha no primeiro login.`,
      ].join('\n'),
    );
  }

  // ── Gestão (Super Admin) ───────────────────────────────────
  /** Vista segura da configuração (sem a password em claro). */
  async getConfig(): Promise<MailConfigView> {
    const row = await this.prisma.mailConfig.findFirst().catch(() => null);
    if (row) {
      let mask: string | null = null;
      if (row.passwordEnc) { try { mask = maskSecret(decryptSecret(row.passwordEnc, this.key)); } catch { mask = '••••••••'; } }
      return {
        host: row.host, port: row.port, secure: row.secure, username: row.username,
        fromAddr: row.fromAddr, enabled: row.enabled, hasPassword: !!row.passwordEnc,
        passwordMask: mask, source: (row.enabled && row.passwordEnc && (isRelayUrl(row.host) || (row.host && row.username))) ? 'db' : (process.env.SMTP_HOST ? 'env' : 'none'),
      };
    }
    return {
      host: process.env.SMTP_HOST ?? null, port: Number(process.env.SMTP_PORT ?? 465),
      secure: (process.env.SMTP_SECURE ?? 'true') === 'true', username: process.env.SMTP_USER ?? null,
      fromAddr: process.env.SMTP_FROM ?? null, enabled: !!process.env.SMTP_HOST,
      hasPassword: !!process.env.SMTP_PASS, passwordMask: process.env.SMTP_PASS ? '••••••••' : null,
      source: process.env.SMTP_HOST ? 'env' : 'none',
    };
  }

  /** Guarda a configuração SMTP (password encriptada; só roda se vier nova). */
  async saveConfig(dto: {
    host?: string; port?: number; secure?: boolean; username?: string;
    password?: string; fromAddr?: string; enabled?: boolean;
  }): Promise<MailConfigView> {
    const existing = await this.prisma.mailConfig.findFirst().catch(() => null);
    const passwordEnc = dto.password === undefined
      ? undefined
      : dto.password ? encryptSecret(dto.password, this.key) : null;
    const data = {
      host: dto.host?.trim() || null,
      port: dto.port ?? 465,
      secure: dto.secure ?? true,
      username: dto.username?.trim() || null,
      fromAddr: dto.fromAddr?.trim() || null,
      enabled: dto.enabled ?? true,
      ...(passwordEnc !== undefined ? { passwordEnc } : {}),
    };
    if (existing) await this.prisma.mailConfig.update({ where: { id: existing.id }, data });
    else await this.prisma.mailConfig.create({ data: { id: 'singleton', ...data, passwordEnc: passwordEnc ?? null } });
    this.cache = null; // força reconstrução do transporter
    return this.getConfig();
  }

  /** Envia um e-mail de teste para confirmar a configuração. */
  async sendTest(to: string): Promise<{ ok: boolean; message: string }> {
    try {
      await this.sendHtml(
        to,
        'Teste de e-mail — LPS Vendas',
        '<p style="margin:0 0 14px">O envio de e-mails do <strong>LPS Vendas</strong> está a funcionar.</p>' +
        '<p style="margin:0">A partir de agora, as notificações, os códigos de verificação e a recuperação de senha chegam a este formato.</p>',
      );
      return { ok: true, message: `E-mail de teste enviado para ${to}.` };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Falha ao enviar.';
      // Porta SMTP bloqueada pelo alojamento (ex.: Render grátis) → indica a ponte Google.
      if (/timeout|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|Greeting never received/i.test(msg)) {
        return { ok: false, message: `O servidor não consegue ligar ao SMTP (${msg}). O alojamento pode bloquear as portas de e-mail: use a ponte Google (URL do Apps Script no campo «Servidor»).` };
      }
      return { ok: false, message: msg };
    }
  }
}
