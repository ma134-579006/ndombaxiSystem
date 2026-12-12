import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PHONE9_SQL } from '../phone';
import { richText, type RichDetails } from '../mail/mail-template';
import { assertValidSchemaName } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { IntegrationsService } from '../../integrations/integrations.service';
import { ROLE_LEVEL, Role } from '../../rbac/roles.enum';

/** Endereço do painel nas mensagens (o link leva o utilizador à página certa depois de entrar). */
const PANEL_URL = (process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/$/, '');
/** A mesma notificação ao mesmo utilizador só sai uma vez em 10 min (evita rajadas). */
const DEDUPE_MS = 10 * 60_000;
/** No máximo 30 envios por utilizador por hora em cada canal (protege a conta de email/WhatsApp). */
const PER_HOUR = 30;

export interface FanoutMessage {
  title: string; body?: string | null; section?: string | null;
  /** Registo concreto a abrir (ex.: id da encomenda) — o link leva diretamente a ele. */
  ref?: string | null;
  /** Detalhes ricos (cliente, produtos com imagem/quantidade/preço, totais). */
  rich?: RichDetails | null;
  /** Chave de deduplicação própria (ex.: id da mensagem). */ dedupeKey?: string;
}
interface Recipient { id: string; name: string; email: string | null; phone: string | null; notify_email: boolean; notify_whatsapp: boolean }

/**
 * Mensagem de WhatsApp com aspeto profissional (texto livre, sem modelo da Meta):
 *   *LPS Vendas · Empresa*
 *   ━━━━━━━━━━
 *   *Título*
 *   ▸ Ver no painel: link
 *   _Mensagem automática — não responda._
 */
export function waText(empresa: string, msg: string, link: string): string {
  const head = empresa && empresa !== 'LPS Vendas' ? `*LPS Vendas · ${empresa}*` : '*LPS Vendas*';
  const body = msg.trim().replace(/\n{3,}/g, '\n\n');
  return [head, '━━━━━━━━━━━━', `*${body.split('\n')[0]}*${body.includes('\n') ? `\n${body.split('\n').slice(1).join('\n')}` : ''}`,
    link ? `\n▸ Ver no painel:\n${link}` : '', '\n_Mensagem automática do LPS Vendas — não responda._'].filter(Boolean).join('\n');
}

/** Número angolano/internacional → formato da Meta (só dígitos, com indicativo). */
export function waNumber(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D+/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('9')) d = `244${d}`; // telemóvel angolano sem indicativo
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/**
 * NOTIFICAÇÕES POR EMAIL E WHATSAPP — tudo o que cai no painel (sino) e as mensagens da equipa
 * chega também ao email e ao WhatsApp de cada utilizador que tem PERMISSÃO para o ver.
 *   • Email: SMTP do Super Admin (MailService). Sem SMTP, não envia (fica no log).
 *   • WhatsApp: Meta Cloud API (Super Admin → Integrações → WhatsApp). Mensagens iniciadas pela
 *     empresa exigem um MODELO aprovado pela Meta (campo «Modelo»); sem modelo só chegam a quem
 *     falou com o número nas últimas 24 h.
 * OBRIGATÓRIO: cada notificação vai SEMPRE pelos dois canais (email e WhatsApp), mesmo sem ninguém
 * com sessão aberta (é o servidor que envia). Nunca bloqueia nem falha o pedido original.
 */
@Injectable()
export class NotifyFanoutService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(NotifyFanoutService.name);
  private readonly recent = new Map<string, number>();
  private readonly hourly = new Map<string, { at: number; n: number }>();
  private readonly companyName = new Map<string, string>();

  constructor(private readonly prisma: PrismaService, private readonly mail: MailService, private readonly integrations: IntegrationsService) {}

  // ── Lembrete «adicione o seu telemóvel» (obrigatório) ──
  // O SERVIDOR envia (não depende de ninguém ter o painel aberto): de 6 em 6 horas procura
  // utilizadores ativos sem telemóvel válido e manda um email a cada um, no máximo a cada 3 dias,
  // até o número ser guardado no perfil.
  private nudgeTimer: NodeJS.Timeout | null = null;
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => void this.nudgeMissingPhones().catch((e) => this.log.warn(`lembrete telemóvel: ${(e as Error).message}`));
    this.nudgeTimer = setInterval(run, 6 * 3600_000);
    setTimeout(run, 3 * 60_000).unref?.();
    this.nudgeTimer.unref?.();
  }
  onModuleDestroy(): void { if (this.nudgeTimer) clearInterval(this.nudgeTimer); }

  async nudgeMissingPhones(): Promise<number> {
    if (!(await this.mail.isEnabled())) return 0;
    const companies = await this.prisma.company.findMany({ where: { status: { notIn: ['SUSPENDED', 'CANCELLED'] } }, select: { schemaName: true, name: true } });
    let sent = 0;
    for (const c of companies) {
      try { assertValidSchemaName(c.schemaName); } catch { continue; }
      const rows = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$queryRaw<{ id: string; name: string; email: string }[]>(Prisma.sql`
        SELECT id::text AS id, name, email FROM users
        WHERE is_active = TRUE AND email IS NOT NULL
          AND ${Prisma.raw(PHONE9_SQL)} !~ '^9[0-9]{8}$'
          AND (phone_nudged_at IS NULL OR phone_nudged_at < now() - interval '3 days')
        LIMIT 200`)).catch(() => [] as { id: string; name: string; email: string }[]);
      for (const u of rows) {
        // Reserva atómica: com várias réplicas da API só uma envia este lembrete.
        const claimed = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET phone_nudged_at = now()
          WHERE id = ${u.id}::uuid AND (phone_nudged_at IS NULL OR phone_nudged_at < now() - interval '3 days')`)).catch(() => 0);
        if (!claimed) continue;
        const link = `${PANEL_URL}/?s=profile&telemovel=1`;
        const text = `Olá ${u.name},\n\nFalta o seu número de telemóvel na conta da ${c.name} no LPS Vendas — é obrigatório.\n\n` +
          `Com ele recebe os avisos por WhatsApp, recupera a senha ou o PIN e pode entrar com o número.\n\n` +
          `Adicione-o agora (1 minuto): ${link}\n\n— ${c.name} · LPS Vendas`;
        const ok = await this.mail.send(u.email, `${c.name}: adicione o seu número de telemóvel`, text).then(() => true, () => false);
        if (!ok) {
          // Falhou: liberta a reserva para tentar na próxima volta.
          await this.prisma.runInTenant(c.schemaName, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET phone_nudged_at = NULL WHERE id = ${u.id}::uuid`)).catch(() => undefined);
          continue;
        }
        sent++;
      }
    }
    if (sent) this.log.log(`Lembrete de telemóvel enviado a ${sent} utilizador(es).`);
    return sent;
  }

  /** Para todos os utilizadores ativos com pelo menos este papel (ex.: notificações do painel = gerente de loja). */
  toRole(schema: string, minRole: Role, m: FanoutMessage): void {
    const roles = (Object.keys(ROLE_LEVEL) as Role[]).filter((r) => ROLE_LEVEL[r] <= ROLE_LEVEL[minRole] && r !== Role.SUPER_ADMIN);
    void this.recipients(schema, Prisma.sql`role IN (${Prisma.join(roles)})`).then((rs) => this.deliver(schema, rs, m)).catch((e) => this.log.warn(`notify(role): ${(e as Error).message}`));
  }

  /** Para um utilizador (ex.: mensagem da equipa para ele). */
  toUser(schema: string, userId: string, m: FanoutMessage): void {
    void this.recipients(schema, Prisma.sql`id = ${userId}::uuid`).then((rs) => this.deliver(schema, rs, m)).catch((e) => this.log.warn(`notify(user): ${(e as Error).message}`));
  }

  /** O WhatsApp está configurado (token + Phone Number ID)? */
  async whatsappReady(): Promise<boolean> {
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    return !!(wa?.secret && String(wa.settings?.phoneNumberId ?? '').trim());
  }

  /** Envio direto por WhatsApp (ex.: link de recuperação de senha/PIN). Devolve se a Meta aceitou. */
  async whatsappTo(phone: string | null | undefined, empresa: string, text: string): Promise<boolean> {
    const to = waNumber(phone);
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    if (!to || !wa?.secret || !phoneId) return false;
    // Recuperação de senha/PIN: no máximo 3 mensagens por número por hora (evita spam e custos na Meta).
    const hk = `wa-direct|${to}`;
    if (this.overLimit(hk, 3)) { this.log.warn('Recuperação por WhatsApp: limite de 3/h atingido para um número'); return false; }
    const ok = await this.postWa(wa.secret, phoneId, to, String(wa.settings?.templateName ?? '').trim(), String(wa.settings?.templateLang ?? '').trim() || 'pt_PT', empresa, text, '');
    if (ok) this.bump(hk); // só os envios aceites contam: pedidos de terceiros não esgotam o limite
    return ok;
  }

  private async postWa(token: string, phoneId: string, to: string, template: string, lang: string, empresa: string, msg: string, link: string): Promise<boolean> {
    // O link vai sempre dentro da mensagem e nunca é cortado (só o texto é encurtado).
    // Modelo da Meta: parâmetro numa só linha e corpo até ~1024 carateres; texto livre aceita mais.
    const room = (template ? 900 : 1500) - (link ? link.length + 1 : 0);
    const clean = `${msg.replace(/\s+/g, ' ').slice(0, Math.max(60, room))}${link ? ` ${link}` : ''}`;
    const payload = template
      ? { messaging_product: 'whatsapp', to, type: 'template', template: { name: template, language: { code: lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: empresa.slice(0, 60) }, { type: 'text', text: clean }] }] } }
      : { messaging_product: 'whatsapp', to, type: 'text', text: { body: waText(empresa, msg.slice(0, Math.max(60, room)), link) } };
    try {
      const res = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) { this.log.warn(`WhatsApp ${res.status}: ${(await res.text()).slice(0, 200)}`); return false; }
      return true;
    } catch (e) { this.log.warn(`WhatsApp: ${(e as Error).message}`); return false; }
  }

  private recipients(schema: string, where: Prisma.Sql): Promise<Recipient[]> {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<Recipient[]>(Prisma.sql`
      SELECT id::text AS id, name, email, phone, TRUE AS notify_email, TRUE AS notify_whatsapp
      FROM users WHERE is_active = TRUE AND ${where} LIMIT 50`));
  }

  /** Pode enviar? (não repetido nos últimos 10 min e dentro do limite por hora). Não marca nada. */
  private allow(key: string): boolean {
    const now = Date.now();
    if ((this.recent.get(key) ?? 0) > now - DEDUPE_MS) return false;
    if (this.overLimit(key.split('|').slice(0, 2).join('|'), PER_HOUR)) {
      this.log.warn(`Aviso não enviado: limite de ${PER_HOUR}/h atingido (${key.split('|')[1]})`);
      return false;
    }
    return true;
  }

  /** Marca um envio CONCLUÍDO (só depois de o email/WhatsApp ter sido aceite). */
  private mark(key: string): void {
    const now = Date.now();
    this.recent.set(key, now);
    this.bump(key.split('|').slice(0, 2).join('|'));
    if (this.recent.size > 5000) for (const [k, t] of this.recent) if (t < now - DEDUPE_MS) this.recent.delete(k);
    if (this.hourly.size > 5000) for (const [k, v] of this.hourly) if (v.at < now - 3600_000) this.hourly.delete(k);
  }

  private bump(hk: string): number {
    const now = Date.now();
    const h = this.hourly.get(hk);
    if (!h || h.at < now - 3600_000) { this.hourly.set(hk, { at: now, n: 1 }); return 1; }
    return ++h.n;
  }

  /** Já atingiu o limite por hora desta chave? */
  private overLimit(hk: string, max: number): boolean {
    const h = this.hourly.get(hk);
    return !!h && h.at >= Date.now() - 3600_000 && h.n >= max;
  }

  private async company(schema: string): Promise<string> {
    const hit = this.companyName.get(schema);
    if (hit) return hit;
    const c = await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } }).catch(() => null);
    const name = c?.name ?? 'LPS Vendas';
    this.companyName.set(schema, name);
    return name;
  }

  private async deliver(schema: string, rs: Recipient[], m: FanoutMessage): Promise<void> {
    if (!rs.length) return;
    const empresa = await this.company(schema);
    const q = [m.section ? `s=${encodeURIComponent(m.section)}` : '', m.ref ? `ref=${encodeURIComponent(m.ref)}` : ''].filter(Boolean).join('&');
    const link = `${PANEL_URL}/${q ? `?${q}` : ''}`;
    const body = (m.body ?? '').trim();
    const wa = await this.integrations.getActive('WHATSAPP').catch(() => null);
    const waToken = wa?.secret ?? null;
    const phoneId = String(wa?.settings?.phoneNumberId ?? '').trim();
    const template = String(wa?.settings?.templateName ?? '').trim();
    const lang = String(wa?.settings?.templateLang ?? '').trim() || 'pt_PT';
    for (const r of rs) {
      const mk = `${r.id}|mail|${m.dedupeKey ?? `${m.title}|${body}`}`;
      if (r.notify_email && r.email && this.allow(mk)) {
        const subject = `${empresa}: ${m.title}`.slice(0, 150);
        const sent = m.rich
          ? this.mail.sendRich(r.email, subject, { greeting: `Olá ${r.name},`, intro: body || undefined, rich: m.rich, link, cta: 'Abrir no painel', signature: `${empresa} · LPS Vendas` })
          : this.mail.send(r.email, subject, `Olá ${r.name},\n\n${m.title}${body ? `\n\n${body}` : ''}\n\nAbrir no painel: ${link}\n\n— ${empresa} · LPS Vendas`);
        const ok = await sent.then(() => true, (e) => { this.log.warn(`email: ${(e as Error).message}`); return false; });
        if (ok) this.mark(mk);
      }
      const to = waNumber(r.phone);
      const wk = `${r.id}|wa|${m.dedupeKey ?? `${m.title}|${body}`}`;
      if (r.notify_whatsapp && to && waToken && phoneId && this.allow(wk)) {
        // WhatsApp (Meta): só o título e o link — os detalhes (clientes, valores) ficam no painel.
        // Com detalhes ricos (encomendas), segue também o resumo dos produtos e o total.
        const waMsg = m.rich ? `${m.title}\n${richText(m.rich, 5)}` : m.title;
        if (await this.postWa(waToken, phoneId, to, template, lang, empresa, waMsg, link)) this.mark(wk);
      }
    }
  }
}
