import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type SecurityAttack } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { clientIpOf, isCloudflareIp } from '../common/client-ip-throttler.guard';
import { MailService } from '../common/mail/mail.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';
import { PrismaService } from '../prisma/prisma.service';
import { quando, readReply, safePath, severityOf, view, type AttackView, type DefenseAction } from './alerts';
import { doorById, doorOf, type Door } from './doors';
import { forgedToken, inspect, Ledger, LIMIT, loginAccount, loginInjection, shape, Window, type Block, type Signal, type ThreatKind } from './threats';

const MIN = 60_000, HOUR = 60 * MIN;
const PANEL = (process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/$/, '');
const LAN = new BlockList();
for (const [n, b] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) LAN.addSubnet(n, b, 'ipv4');
for (const [n, b] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) LAN.addSubnet(n, b, 'ipv6');
const clean = (ip: string) => ip.replace(/^::ffff:/i, '');
/** Endereços que nunca se travam: a própria máquina, a rede da loja e o Cloudflare (a ponte do site serve muita gente). */
export function neverBlock(raw: string): boolean { const ip = clean(raw), v = isIP(ip); return !v || LAN.check(ip, v === 4 ? 'ipv4' : 'ipv6') || isCloudflareIp(ip); }

interface Hit { ip: string; kind: ThreatKind; door: string; path: string; n: number; first: number; last: number; action: DefenseAction; until: number | null; level: number }
const ORDER: DefenseAction[] = ['AVISO', 'RECUSADO', 'VIGIADO', 'BLOQUEADO', 'PORTA_FECHADA'];
/** Junta os avisos de vários endereços num só («*»): vale a ação mais forte e o total de pedidos. */
function mergeHits(g: Hit[]): Hit {
  const top = g.reduce((a, b) => (ORDER.indexOf(b.action) > ORDER.indexOf(a.action) ? b : a)), sum = (l: Hit[]) => l.reduce((n, h) => n + h.n, 0);
  return { ...top, ip: '*', n: Math.max(sum(g.filter((h) => h.ip !== '*')), sum(g.filter((h) => h.ip === '*'))), first: Math.min(...g.map((h) => h.first)), last: Math.max(...g.map((h) => h.last)) };
}
const LOGIN = new Set(['login', 'login-super', 'kwanza-login', 'loja-login']);

/**
 * AUTODEFESA DO SISTEMA. Lê só os pedidos que chegam a este servidor:
 *  1. deteta o ataque (threats.ts) e recusa o pedido antes de chegar às rotas;
 *  2. trava quem insiste — vigia, bloqueia 1 h, 6 h, 24 h — sem expulsar quem partilha a mesma rede e já entrou;
 *  3. num ataque de muitos endereços, fecha por uns minutos a porta atacada (só as que não param o trabalho);
 *  4. conta tudo ao Super Admin (painel, telemóvel, WhatsApp, e-mail) e obedece-lhe: bloquear, fechar, abrir.
 */
@Injectable()
export class DefenseService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Defesa');
  private readonly ledger = new Ledger();
  private readonly shut = new Map<string, { until: number; by: string }>();
  private readonly hits = new Map<string, Hit>();
  private readonly unknown = new Window(10 * MIN); private readonly fails = new Window(15 * MIN); private readonly good = new Window(15 * MIN);
  private readonly tokens = new Window(10 * MIN); private readonly flood = new Window(5 * MIN); private readonly pace = new Window(MIN);
  private readonly crowd = new Window(10 * MIN, 100, 500);
  /** Redes de onde o Super Admin trabalhou nas últimas 24 h: nunca se travam (o dono não fica à porta). */
  private readonly owner = new Map<string, number>();
  /** Quantos pedidos chegam sem se ver de quem são: se forem quase todos, a defesa está cega. */
  private sight = { from: 0, all: 0, hidden: 0 };
  get eyesight() { return { ...this.sight, blind: this.sight.all >= 50 && this.sight.hidden / this.sight.all > 0.9 }; }
  private readonly salt = randomBytes(8);
  private timers: NodeJS.Timeout[] = []; private busy = false; private phone: number[] = []; private lastMail = 0;
  private readonly prefix = (process.env.API_PREFIX ?? '').replace(/^\/|\/$/g, '');
  /** Só fora de produção: deixa ensaiar a defesa a partir do próprio computador. */
  private readonly rehearsal = process.env.NODE_ENV !== 'production' && process.env.DEFENSE_REHEARSAL === '1';
  readonly on = process.env.DEFENSE_OFF !== '1';
  /** Pergunta livre por WhatsApp: quem responde é o agente (registado pelo módulo da IA). */
  private talk: ((question: string, context: string) => Promise<string>) | null = null;
  setTalk(fn: (question: string, context: string) => Promise<string>): void { this.talk = fn; }

  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly audit: AuditService, private readonly mail: MailService, private readonly fanout: NotifyFanoutService) {}

  onModuleInit(): void {
    this.fanout.onReply('SEC', async ({ text, link }) => { if ((await this.fanout.waAdminNumbers()).includes(link.phone)) await this.onPhoneReply(link.target, text, link.phone); });
    if (process.env.NODE_ENV === 'test' || !this.on) return;
    void this.sync();
    this.timers = [setInterval(() => void this.flush(), 5000), setInterval(() => void this.sync(), MIN)]; this.timers.forEach((t) => t.unref());
  }
  onModuleDestroy(): void { this.timers.forEach(clearInterval); }

  /* ─────────── à entrada de cada pedido ─────────── */
  readonly handle = (req: Request, res: Response, next: NextFunction): void => {
    try { if (this.on && this.gate(req, res)) return; } catch (e) { this.log.warn(`defesa: ${(e as Error).message}`); } // nunca pára o sistema por erro próprio
    next();
  };

  /** true = pedido recusado aqui. */
  gate(req: Request, res: Response, now = Date.now()): boolean {
    const ip = clean(clientIpOf(req)), hidden = neverBlock(ip); if (now - this.sight.from > HOUR) this.sight = { from: now, all: 0, hidden: 0 }; this.sight.all++; if (hidden) this.sight.hidden++;
    if (hidden && !this.rehearsal) return false;
    const url = req.originalUrl ?? req.url ?? '/', path = this.pathOf(url), door = doorOf(path), auth = req.headers.authorization;
    const s = inspect({ method: req.method, url, headers: req.headers });
    if (s) { this.attack(ip, s, door, path, now); return this.refuse(res, s.kind === 'SONDA' ? 404 : 403, s.kind === 'SONDA' ? 'Não encontrado.' : 'Pedido recusado por segurança.'); }
    if (forgedToken(auth)) { this.attack(ip, { kind: 'TOKEN_FALSO', points: 60, detail: 'sessão sem assinatura' }, door, path, now); return this.refuse(res, 401, 'Sessão inválida.'); }
    const free = path === '/health' || path === '/auth/refresh' || door.id === 'avisos';
    const shut = this.shut.get(door.id);
    if (shut && shut.until > now && !free) { res.setHeader('Retry-After', String(Math.ceil((shut.until - now) / 1000))); return this.refuse(res, 503, door.closed); }
    const b = this.ledger.status(ip, now);
    if (b && !free && !this.session(auth)) {
      const wait = Math.max(1, Math.ceil((b.until - now) / MIN));
      if (b.level >= 2) { res.setHeader('Retry-After', String(wait * 60)); return this.refuse(res, 403, `Acesso suspenso por segurança nesta rede. Tente de novo dentro de ${wait} min.`); }
      if (this.pace.add(ip, '', now).n > 40) { res.setHeader('Retry-After', '60'); return this.refuse(res, 429, 'Demasiados pedidos. Aguarde um minuto.'); }
    }
    res.once('finish', () => { try { this.learn(ip, path, door, req, res.statusCode); } catch { /* só observa */ } });
    return false;
  }

  /** Depois da resposta: aprende com o resultado (logins falhados, endereços inexistentes, sessões inventadas). */
  learn(ip: string, path: string, door: Door, req: Pick<Request, 'method' | 'body' | 'headers'> & { route?: unknown; user?: unknown }, status: number, now = Date.now()): void {
    const u = req.user as { role?: string; subjectType?: string } | undefined;
    if (status < 400 && u?.subjectType === 'PLATFORM' && door.id === 'super') { this.owner.set(ip, now); if (this.owner.size > 200) this.owner.clear(); return; }
    if (LOGIN.has(door.id) && req.method === 'POST') {
      if (loginInjection(req.body)) return this.attack(ip, { kind: 'SQL', points: 60, detail: 'no nome da conta' }, door, path, now);
      if (status < 300) { this.good.add(ip, '', now); return; }
      if (status !== 401) return;
      const f = this.fails.add(ip, this.mark(loginAccount(req.body)), now), ok = this.good.peek(ip, now).n;
      // Muitas contas DIFERENTES a falhar e quase nenhuma a entrar: é uma lista de palavras-passe a ser testada.
      const many = f.distinct >= 12 && ok * 3 < f.distinct, stubborn = f.n >= 40 && ok === 0, boss = door.id === 'login-super' && f.n >= 10 && ok === 0;
      if (many || stubborn || boss) { this.fails.clear(ip); this.attack(ip, { kind: 'SENHAS', points: LIMIT, detail: `${f.n} tentativas` }, door, path, now, undefined, f.n); }
      return;
    }
    if (status === 404 && !req.route) { const w = this.unknown.add(ip, shape(path), now); if (w.distinct >= 25) { this.unknown.clear(ip); this.attack(ip, { kind: 'VARRIMENTO', points: LIMIT, detail: '' }, door, path, now, undefined, w.n); } return; }
    const auth = req.headers.authorization;
    // Só conta sessões DIFERENTES e com assinatura errada: uma app antiga com a sessão terminada não entra aqui.
    if (status === 401 && auth && !this.session(auth, true)) { const w = this.tokens.add(ip, this.mark(auth), now); if (w.distinct >= 15) { this.tokens.clear(ip); this.attack(ip, { kind: 'TOKEN_FALSO', points: LIMIT, detail: '' }, door, path, now, 1, w.n); } return; }
    if (status === 429) { const w = this.flood.add(ip, '', now); if (w.n >= 400) { this.flood.clear(ip); this.attack(ip, { kind: 'INUNDACAO', points: LIMIT, detail: '' }, door, path, now, 1, w.n); } }
  }

  private attack(ip: string, s: Signal, door: Door, path: string, now: number, maxLevel?: number, n = 1): void {
    const mine = now - (this.owner.get(ip) ?? 0) < 24 * HOUR;
    const block = mine ? null : this.ledger.hit(ip, s, now, maxLevel).block;
    if (block) this.saveBlock(block);
    const cur = this.ledger.status(ip, now);
    let action: DefenseAction = mine && s.points >= LIMIT ? 'AVISO' : cur ? (cur.level >= 2 ? 'BLOQUEADO' : 'VIGIADO') : 'RECUSADO', until = cur?.until ?? null;
    // Muitos endereços contra a mesma porta: bloquear um a um não chega.
    const crowd = s.points >= 50 && door.closable ? this.crowd.add(door.id, ip, now) : null;
    if (crowd && crowd.distinct >= 8 && !this.shut.has(door.id)) {
      this.crowd.clear(door.id);
      if (door.auto) { until = now + 15 * MIN; this.shutDoor(door, until, 'auto', s.kind); action = 'PORTA_FECHADA'; ip = '*'; n = crowd.n; } else { this.note({ ip: '*', kind: s.kind, door: door.id, path: safePath(shape(path)), n: crowd.n, first: now, last: now, action: 'AVISO', until: null, level: 0 }); }
    }
    this.note({ ip, kind: s.kind, door: door.id, path: safePath(shape(path)), n, first: now, last: now, action, until, level: cur?.level ?? 0 });
  }
  private note(h: Hit): void {
    const k = `${h.ip}|${h.kind}|${h.door}`, e = this.hits.get(k);
    if (e) { e.n += h.n; e.last = h.last; if (ORDER.indexOf(h.action) >= ORDER.indexOf(e.action)) { e.action = h.action; e.until = h.until; e.level = h.level; } return; }
    if (this.hits.size < 2000) this.hits.set(k, h);
  }

  /** Sessão verdadeira? (assinatura nossa; `signatureOnly` aceita a terminada, para não acusar apps antigas) */
  private session(auth: string | undefined, signatureOnly = false): boolean {
    const t = /^bearer\s+(\S+)$/i.exec(auth ?? '')?.[1]; const secret = process.env.JWT_ACCESS_SECRET; if (!t || !secret) return false;
    for (const k of [secret, `${secret}::kwanza`]) { try { this.jwt.verify(t, { secret: k, ignoreExpiration: signatureOnly, algorithms: ['HS256'] }); return true; } catch { /* tenta a outra */ } }
    return false;
  }
  private pathOf(url: string): string { const p = url.split('?')[0].replace(/\/{2,}/g, '/'); return this.prefix && p.startsWith(`/${this.prefix}/`) ? p.slice(this.prefix.length + 1) : p; }
  private mark(v: string): string { return createHash('sha256').update(this.salt).update(v).digest('hex').slice(0, 12); }
  private refuse(res: Response, statusCode: number, message: string): true { res.setHeader('Cache-Control', 'no-store'); res.status(statusCode).json({ statusCode, message, error: 'Security', timestamp: new Date().toISOString() }); return true; }

  /* ─────────── guardar e contar ao Super Admin ─────────── */
  private saveBlock(b: Block): void {
    const data = { level: b.level, reason: b.reason, by: b.by, from: new Date(b.from), until: new Date(b.until) };
    void this.prisma.securityBlock.upsert({ where: { ip: b.ip }, create: { ip: b.ip, ...data }, update: data }).catch((e) => this.log.warn(`bloqueio: ${(e as Error).message}`));
    void this.audit.record({ actorType: 'SYSTEM', action: 'SECURITY_BLOCK', entity: 'Ip', entityId: b.ip, ip: b.ip, after: { nivel: b.level, motivo: b.reason, ate: data.until.toISOString(), por: b.by } });
  }
  private shutDoor(d: Door, until: number, by: string, reason: string): void {
    this.shut.set(d.id, { until, by });
    void this.prisma.securityDoor.upsert({ where: { id: d.id }, create: { id: d.id, closedUntil: new Date(until), by, reason }, update: { closedUntil: new Date(until), by, reason } }).catch((e) => this.log.warn(`porta: ${(e as Error).message}`));
    void this.audit.record({ actorType: by === 'auto' ? 'SYSTEM' : 'PLATFORM', actorId: by === 'auto' ? null : by, action: 'SECURITY_DOOR_CLOSED', entity: 'Door', entityId: d.id, after: { ate: new Date(until).toISOString(), motivo: reason } });
  }

  async flush(): Promise<void> {
    if (this.busy || !this.hits.size) return; this.busy = true;
    try {
      let list = [...this.hits.values()]; this.hits.clear();
      // Rede de robôs: em vez de muitas mensagens iguais, uma só por tipo e porta, com o total.
      const groups = new Map<string, Hit[]>(); for (const h of list) { const k = `${h.kind}|${h.door}`; groups.set(k, [...(groups.get(k) ?? []), h]); }
      list = [...groups.values()].flatMap((g) => (g.length < 5 && !g.some((h) => h.ip === '*') ? g : [mergeHits(g)]));
      for (const h of list) await this.save(h);
    } catch (e) { this.log.warn(`registo: ${(e as Error).message}`); } finally { this.busy = false; }
  }
  private async save(h: Hit): Promise<void> {
    const sev = severityOf(h.kind, h.action, h.level), old = await this.prisma.securityAttack.findFirst({ where: { ip: h.ip, kind: h.kind, door: h.door, lastAt: { gte: new Date(h.first - 30 * MIN) } }, orderBy: { lastAt: 'desc' } });
    const worse = !old || ORDER.indexOf(h.action) > ORDER.indexOf(old.action as DefenseAction);
    const data = { lastAt: new Date(h.last), severity: Math.max(sev, old?.severity ?? 0), ...(worse || h.action === old?.action ? { action: h.action, until: h.until ? new Date(h.until) : null } : {}) };
    const row = old ? await this.prisma.securityAttack.update({ where: { id: old.id }, data: { ...data, count: { increment: h.n }, ...(worse ? { seenAt: null } : {}) } })
      : await this.prisma.securityAttack.create({ data: { ip: h.ip, kind: h.kind, door: h.door, path: h.path || null, count: h.n, firstAt: new Date(h.first), action: h.action, ...data } });
    // A mensagem de grupo substitui as individuais que ainda estavam por ver.
    if (h.ip === '*') await this.prisma.securityAttack.updateMany({ where: { kind: h.kind, door: h.door, ip: { not: '*' }, seenAt: null, lastAt: { gte: new Date(h.first - 30 * MIN) } }, data: { seenAt: new Date() } });
    if (worse && row.severity >= 2) void this.tell(row).catch((e) => this.log.warn(`aviso: ${(e as Error).message}`));
  }

  /** Conversa com o Super Admin fora do painel. Tudo aparece no painel; no telemóvel só o que é dirigido ou grave, no máximo 8 por hora. */
  private async tell(row: SecurityAttack): Promise<void> {
    const v = view(row), now = Date.now(), link = `${PANEL}/?s=security`;
    this.phone = this.phone.filter((t) => now - t < HOUR); if (this.phone.length >= 8) return; this.phone.push(now);
    const how = [v.ip && v.action !== 'BLOQUEADO' ? 'BLOQUEAR' : '', v.door.closable && v.action !== 'PORTA_FECHADA' ? 'FECHAR' : '', v.action === 'BLOQUEADO' ? 'DESBLOQUEAR' : '', v.action === 'PORTA_FECHADA' ? 'ABRIR' : ''].filter(Boolean).join(', ');
    await this.fanout.converseToAdmins(`${v.text}\n\nResponda ${how || 'OK'} ou faça-me uma pergunta.`, link, { kind: 'SEC', schema: null, target: row.id }, null, 'LPS Vendas · Segurança');
    if (row.severity < 3 || now - this.lastMail < 30 * MIN) return; this.lastMail = now;
    const admins = await this.prisma.platformUser.findMany({ where: { isActive: true, role: 'SUPER_ADMIN' }, select: { email: true, name: true } });
    for (const a of admins) await this.mail.sendRich(a.email, `Segurança: ${v.what} em «${v.door.label}»`, { greeting: `Olá ${a.name},`, intro: 'O agente de segurança detetou um ataque e já agiu.', rich: { details: [['O quê', `${v.what} (${v.count} pedidos)`], ['Onde', v.where], ['Porta', v.port], ['De onde', v.from], ['O que já fiz', v.done]] }, link, cta: 'Ver e decidir', signature: 'LPS Vendas · Segurança' }).catch(() => undefined);
  }
  private async onPhoneReply(id: string, text: string, phone: string): Promise<void> {
    const row = await this.prisma.securityAttack.findUnique({ where: { id } }); if (!row) return;
    const v = view(row), say = (t: string) => this.fanout.converse(phone, 'LPS Vendas · Segurança', t, '', { kind: 'SEC', schema: null, target: id }).then(() => undefined);
    let out: string;
    switch (readReply(text)) {
      case 'block': out = v.ip ? await this.block(v.ip, 24, 'whatsapp') : 'São muitos endereços. Responda FECHAR para fechar a porta.'; break;
      case 'free': out = v.ip ? await this.unblock(v.ip, 'whatsapp') : 'Não há um endereço único para desbloquear.'; break;
      case 'close': out = await this.closeDoor(v.door.id, 30, 'whatsapp'); break;
      case 'open': out = await this.openDoor(v.door.id, 'whatsapp'); break;
      case 'seen': out = 'Combinado. Continuo de guarda.'; break;
      default: out = this.talk ? await this.talk(text, v.text).catch(() => 'Agora não consigo responder. Abra o painel, em Segurança.') : 'Responda BLOQUEAR, DESBLOQUEAR, FECHAR ou ABRIR.';
    }
    await this.prisma.securityAttack.update({ where: { id }, data: { seenAt: new Date() } }); await say(out);
  }

  /** Dois servidores na mesma base: cada um respeita os bloqueios e as portas do outro (e o que o Super Admin mudou). */
  async sync(now = Date.now()): Promise<void> {
    this.ledger.sweep(now); for (const [k, d] of this.shut) if (d.until <= now) this.shut.delete(k);
    try {
      const [blocks, doors] = await Promise.all([this.prisma.securityBlock.findMany({ where: { until: { gt: new Date(now) } }, take: 5000 }), this.prisma.securityDoor.findMany({ where: { closedUntil: { gt: new Date(now) } } })]);
      const ips = new Set(blocks.map((b) => b.ip)), ids = new Set(doors.map((d) => d.id));
      for (const b of blocks) { const mine = this.ledger.status(b.ip, now); if (!mine || mine.until !== b.until.getTime()) this.ledger.put({ ip: b.ip, level: b.level, reason: b.reason, by: b.by === 'auto' ? 'auto' : 'admin', from: b.from.getTime(), until: b.until.getTime() }); }
      for (const b of this.ledger.active(now)) if (!ips.has(b.ip) && now - b.from > 90_000) this.ledger.free(b.ip);
      for (const d of doors) this.shut.set(d.id, { until: d.closedUntil.getTime(), by: d.by }); for (const k of this.shut.keys()) if (!ids.has(k)) this.shut.delete(k);
    } catch (e) { this.log.debug(`sincronizar: ${(e as Error).message}`); }
  }

  /* ─────────── ordens do Super Admin (painel, WhatsApp ou agente) ─────────── */
  async block(raw: string, hours: number, by: string, from?: string): Promise<string> {
    const ip = clean(raw.trim()); if (!isIP(ip)) throw new BadRequestException('Escreva um endereço IP válido.');
    if (neverBlock(ip)) throw new BadRequestException('Este endereço é da rede da loja ou da ponte do site: bloqueá-lo deixava clientes à porta.');
    if (clean(from ?? '') === ip || Date.now() - (this.owner.get(ip) ?? 0) < 24 * HOUR) throw new BadRequestException('Este é o endereço de onde o Super Admin está a trabalhar. Não o bloqueio, para não ficar à porta.');
    const now = Date.now(), until = now + Math.min(720, Math.max(1, hours || 24)) * HOUR;
    const b: Block = { ip, level: 4, from: now, until, reason: 'ADMIN', by: 'admin' }; this.ledger.put(b); this.saveBlock(b);
    await this.prisma.securityAttack.updateMany({ where: { ip, lastAt: { gte: new Date(now - 24 * HOUR) } }, data: { action: 'BLOQUEADO', until: new Date(until), seenAt: new Date() } });
    this.log.warn(`${ip} bloqueado por ${by}`); return `Feito. O endereço ${ip} fica bloqueado até ${quando(new Date(until))}. Quem já tinha entrado a partir dele continua a trabalhar.`;
  }
  async unblock(raw: string, by: string): Promise<string> {
    const ip = clean(raw.trim()); if (!isIP(ip)) throw new BadRequestException('Escreva um endereço IP válido.'); const had = this.ledger.free(ip);
    const r = await this.prisma.securityBlock.deleteMany({ where: { ip } }); await this.prisma.securityAttack.updateMany({ where: { ip, action: { in: ['BLOQUEADO', 'VIGIADO'] }, until: { gt: new Date() } }, data: { action: 'RECUSADO', until: null, seenAt: new Date() } });
    if (!had && !r.count) return `O endereço ${ip} não estava bloqueado.`; await this.audit.record({ actorType: 'PLATFORM', actorId: by, action: 'SECURITY_UNBLOCK', entity: 'Ip', entityId: ip }); return `Feito. O endereço ${ip} pode voltar a entrar.`;
  }
  async closeDoor(id: string, minutes: number, by: string): Promise<string> {
    const d = doorById(id); if (!d.closable) throw new BadRequestException(d.id === 'login-super' ? 'O login do Super Admin nunca fecha: ficaria sem forma de entrar.' : `«${d.label}» não se fecha, porque parava o trabalho de toda a gente. Posso bloquear o endereço de onde vem o ataque.`);
    const until = Date.now() + Math.min(24 * 60, Math.max(5, minutes || 30)) * MIN; this.shutDoor(d, until, by, 'ADMIN');
    return `Feito. A porta «${d.label}» fica fechada até ${quando(new Date(until))} e volta a abrir sozinha. O resto continua a funcionar.`;
  }
  async openDoor(id: string, by: string): Promise<string> {
    const d = doorById(id), had = this.shut.delete(d.id); const r = await this.prisma.securityDoor.deleteMany({ where: { id: d.id } }); this.crowd.clear(d.id);
    if (!had && !r.count) return `A porta «${d.label}» já estava aberta.`; await this.audit.record({ actorType: 'PLATFORM', actorId: by, action: 'SECURITY_DOOR_OPENED', entity: 'Door', entityId: d.id }); return `Feito. A porta «${d.label}» está aberta outra vez.`;
  }
  async seen(id: string): Promise<{ ok: true }> { await this.prisma.securityAttack.updateMany({ where: id === 'todos' ? { seenAt: null } : { id }, data: { seenAt: new Date() } }); return { ok: true }; }

  /** Mensagens do agente ainda por ver (para a conversa que se abre no painel). */
  async feed(): Promise<AttackView[]> { await this.flush(); return (await this.prisma.securityAttack.findMany({ where: { seenAt: null, lastAt: { gte: new Date(Date.now() - 7 * 24 * HOUR) } }, orderBy: [{ severity: 'desc' }, { lastAt: 'desc' }], take: 20 })).map((r) => view(r)); }
  async overview() {
    await this.flush(); const now = Date.now(), day = new Date(now - 24 * HOUR);
    const [list, sum, kinds] = await Promise.all([this.prisma.securityAttack.findMany({ where: { lastAt: { gte: new Date(now - 30 * 24 * HOUR) } }, orderBy: { lastAt: 'desc' }, take: 60 }), this.prisma.securityAttack.aggregate({ where: { lastAt: { gte: day } }, _count: true, _sum: { count: true } }), this.prisma.securityAttack.groupBy({ by: ['kind'], where: { lastAt: { gte: day } }, _sum: { count: true } })]);
    return {
      on: this.on, today: { attacks: sum._count, requests: sum._sum.count ?? 0, kinds: kinds.map((k) => ({ kind: k.kind, n: k._sum.count ?? 0 })) }, attacks: list.map((r) => view(r)),
      blocks: this.ledger.active(now).map((b) => ({ ip: b.ip, level: b.level, watch: b.level < 2, by: b.by, until: new Date(b.until).toISOString() })), doors: this.doors(now),
    };
  }
  doors(now = Date.now()) { return ['login', 'registo', 'senha', 'chat-site', 'kwanza-login', 'kwanza-registo', 'assistentes', 'loja-login'].map(doorById).map((d) => { const s = this.shut.get(d.id); return { id: d.id, label: d.label, closedUntil: s && s.until > now ? new Date(s.until).toISOString() : null }; }); }
  /** Este endereço apareceu mesmo num ataque registado? (o agente não bloqueia endereços inventados) */
  async known(ip: string): Promise<boolean> { return (await this.prisma.securityAttack.count({ where: { ip: clean(ip) } })) > 0; }
  /** Limpeza: mensagens com mais de 90 dias. */
  prune() { return this.prisma.$executeRaw(Prisma.sql`DELETE FROM nexus_public.security_attacks WHERE "lastAt" < now() - interval '90 days'`); }
}
