import { BadRequestException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../common/mail/mail.service';

/**
 * SERVIDORES E PAGAMENTOS (Super Admin) — nunca mais o sistema parar porque um plano
 * acabou sem ninguém dar conta (aconteceu a 2026-12-07: teste de 30 dias da Aiven terminou
 * e a base de dados desligou-se; o Render foi suspenso por passar dos 5 GB de tráfego).
 *
 * Por serviço: plano, custo, início/fim do período (data de pagamento ou de expiração) e a
 * página de faturação. O painel mostra a contagem em tempo real e a %; a API acrescenta
 * medições AUTOMÁTICAS (espaço usado na base de dados, estado de cada servidor) e avisa o
 * Super Admin por e-mail a 7, 3 e 1 dias do fim do período e quando o disco passa de 80 %.
 */
const T = Prisma.raw('nexus_public."infra_providers"');
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const ALERT_DAYS = [7, 3, 1, 0] as const;

export interface InfraProvider {
  id: string; name: string; role: string; plan: string; monthlyCost: number; currency: string;
  periodStart: string | null; periodEnd: string | null; billingUrl: string; dashboardUrl: string;
  storageLimitMb: number | null; healthUrl: string; notes: string; alerted: string; updatedAt: string;
}
export interface InfraLive {
  status: 'OK' | 'DOWN' | 'SUSPENDED' | 'UNKNOWN'; detail: string;
  storageUsedMb: number | null; storagePct: number | null;
}

/** Valores iniciais (o Super Admin corrige as datas/planos no painel). */
const SEED: Omit<InfraProvider, 'updatedAt' | 'alerted'>[] = [
  {
    id: 'aiven', name: 'Aiven — Base de dados (PostgreSQL)', role: 'Guarda TODOS os dados do sistema. Se parar, tudo para.',
    plan: 'Developer-1 (1 CPU · 1 GB RAM · 8 GB)', monthlyCost: 5, currency: 'USD', periodStart: null, periodEnd: null,
    billingUrl: 'https://console.aiven.io/account/billing', dashboardUrl: 'https://console.aiven.io/',
    storageLimitMb: 8192, healthUrl: '', notes: '',
  },
  {
    id: 'railway', name: 'Railway — Servidor da API (principal enquanto o Render está suspenso)', role: 'Responde às apps quando o Render não está ativo.',
    plan: '', monthlyCost: 0, currency: 'USD', periodStart: null, periodEnd: null,
    billingUrl: 'https://railway.com/account/billing', dashboardUrl: 'https://railway.com/dashboard',
    storageLimitMb: null, healthUrl: 'https://api-production-eb240263.up.railway.app/health', notes: '',
  },
  {
    id: 'render', name: 'Render — Servidor da API (preferido)', role: 'Servidor preferido; o sistema troca sozinho para o Railway se ele cair.',
    plan: 'Hobby (5 GB de tráfego grátis, depois US$ 0,15/GB)', monthlyCost: 0, currency: 'USD', periodStart: null, periodEnd: null,
    billingUrl: 'https://dashboard.render.com/billing', dashboardUrl: 'https://dashboard.render.com/',
    storageLimitMb: null, healthUrl: 'https://ndombaxi-api-bwwr.onrender.com/health', notes: 'Conta tecno.',
  },
  {
    id: 'cloudflare', name: 'Cloudflare — Sites, domínio e ficheiros (R2)', role: 'Site, painel, caixa, loja, ponte /papi e ficheiros (R2).',
    plan: 'Free (Pages + R2 até 10 GB)', monthlyCost: 0, currency: 'USD', periodStart: null, periodEnd: null,
    billingUrl: 'https://dash.cloudflare.com/?to=/:account/billing', dashboardUrl: 'https://dash.cloudflare.com/',
    storageLimitMb: null, healthUrl: 'https://lpsvendas.com.de/', notes: 'Renovação anual do domínio lpsvendas.com.de também aqui.',
  },
];

@Injectable()
export class InfraBillingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(InfraBillingService.name);
  private timer: NodeJS.Timeout | null = null;
  private ready: Promise<void> | null = null;
  /** Últimos destinatários lidos com a BD viva (para avisar mesmo quando a BD cai). */
  private lastAdmins: string[] = [];
  private lastDbDownMail = 0;
  /** Estado das plataformas (pedidos externos) guardado 30 s: vários ecrãs abertos não multiplicam pedidos. */
  private probeCache = new Map<string, { at: number; v: Pick<InfraLive, 'status' | 'detail'> }>();

  constructor(private readonly prisma: PrismaService, private readonly mail: MailService) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.checkAlerts().catch((e) => this.log.warn(`alertas: ${(e as Error).message}`)), HOUR);
    this.timer.unref();
    setTimeout(() => void this.checkAlerts().catch(() => undefined), 60_000).unref();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  /** Cria a tabela (idempotente) e os serviços iniciais. */
  private ensure(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await this.prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS nexus_public."infra_providers" (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', plan TEXT NOT NULL DEFAULT '',
          monthly_cost NUMERIC(12,2) NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
          period_start TIMESTAMPTZ, period_end TIMESTAMPTZ, billing_url TEXT NOT NULL DEFAULT '', dashboard_url TEXT NOT NULL DEFAULT '',
          storage_limit_mb INT, health_url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
          alerted TEXT NOT NULL DEFAULT '', sort INT NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
        let i = 0;
        for (const s of SEED) {
          await this.prisma.$executeRaw(Prisma.sql`
            INSERT INTO ${T} (id, name, role, plan, monthly_cost, currency, billing_url, dashboard_url, storage_limit_mb, health_url, notes, sort)
            VALUES (${s.id}, ${s.name}, ${s.role}, ${s.plan}, ${s.monthlyCost}, ${s.currency}, ${s.billingUrl}, ${s.dashboardUrl}, ${s.storageLimitMb}, ${s.healthUrl}, ${s.notes}, ${i++})
            ON CONFLICT (id) DO NOTHING`);
        }
      })().catch((e) => { this.ready = null; throw e; });
    }
    return this.ready;
  }

  private async rows(): Promise<InfraProvider[]> {
    await this.ensure();
    const r = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`SELECT * FROM ${T} ORDER BY sort, id`);
    return r.map((x) => ({
      id: String(x.id), name: String(x.name), role: String(x.role), plan: String(x.plan),
      monthlyCost: Number(x.monthly_cost ?? 0), currency: String(x.currency),
      periodStart: x.period_start ? new Date(x.period_start as string).toISOString() : null,
      periodEnd: x.period_end ? new Date(x.period_end as string).toISOString() : null,
      billingUrl: String(x.billing_url), dashboardUrl: String(x.dashboard_url),
      storageLimitMb: x.storage_limit_mb == null ? null : Number(x.storage_limit_mb),
      healthUrl: String(x.health_url), notes: String(x.notes), alerted: String(x.alerted ?? ''),
      updatedAt: new Date(x.updated_at as string).toISOString(),
    }));
  }

  /** Lista com as medições em tempo real (estado de cada servidor e espaço usado na base de dados). */
  async list(): Promise<{ now: string; providers: (InfraProvider & { live: InfraLive })[] }> {
    const ps = await this.rows();
    const dbMb = await this.prisma.$queryRawUnsafe<{ mb: number }[]>('SELECT (pg_database_size(current_database()) / 1048576.0)::float AS mb')
      .then((r) => Math.round((r[0]?.mb ?? 0) * 10) / 10).catch(() => null);
    const providers = await Promise.all(ps.map(async (p) => {
      const live: InfraLive = { status: 'UNKNOWN', detail: '', storageUsedMb: null, storagePct: null };
      if (p.id === 'aiven') {
        live.status = dbMb == null ? 'DOWN' : 'OK';
        live.detail = dbMb == null ? 'Base de dados sem resposta' : 'Base de dados a responder';
        live.storageUsedMb = dbMb;
        live.storagePct = dbMb != null && p.storageLimitMb ? Math.min(100, Math.round((dbMb / p.storageLimitMb) * 1000) / 10) : null;
      } else if (p.healthUrl) {
        Object.assign(live, await this.probe(p.healthUrl));
      }
      return { ...p, live };
    }));
    return { now: new Date().toISOString(), providers };
  }

  /** Duas tentativas antes de dar como em baixo (um só timeout não é falso alarme). */
  private async probe(url: string): Promise<Pick<InfraLive, 'status' | 'detail'>> {
    const c = this.probeCache.get(url);
    if (c && Date.now() - c.at < 30_000) return c.v;
    const first = await this.probeOnce(url);
    const v = first.status === 'DOWN' ? await this.probeOnce(url) : first;
    this.probeCache.set(url, { at: Date.now(), v });
    return v;
  }

  private async probeOnce(url: string): Promise<Pick<InfraLive, 'status' | 'detail'>> {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const body = (await r.text().catch(() => '')).slice(0, 2000);
      // Só o sinal da própria plataforma (cabeçalho do Render ou página de erro 5xx de suspensão),
      // nunca uma palavra qualquer no HTML de um site que responde bem.
      if (r.headers.get('x-render-routing')?.includes('suspend') || (r.status >= 500 && /service (has been )?suspended/i.test(body))) return { status: 'SUSPENDED', detail: 'Suspenso pela plataforma (pagamento/limite)' };
      if (!r.ok) return { status: 'DOWN', detail: `HTTP ${r.status}` };
      if (/"db":false/.test(body)) return { status: 'DOWN', detail: 'A responder, mas sem base de dados' };
      return { status: 'OK', detail: 'A responder' };
    } catch (e) {
      return { status: 'DOWN', detail: (e as Error).name === 'TimeoutError' ? 'Sem resposta (8 s)' : 'Sem ligação' };
    }
  }

  async update(id: string, d: Partial<Pick<InfraProvider, 'plan' | 'monthlyCost' | 'currency' | 'periodStart' | 'periodEnd' | 'billingUrl' | 'dashboardUrl' | 'storageLimitMb' | 'notes'>>) {
    await this.ensure();
    const sets: Prisma.Sql[] = [];
    const date = (v: string | null | undefined) => {
      if (v == null || v === '') return null;
      const t = new Date(v);
      if (Number.isNaN(t.getTime())) throw new BadRequestException('Data inválida.');
      return t;
    };
    if (d.plan !== undefined) sets.push(Prisma.sql`plan = ${d.plan.slice(0, 200)}`);
    if (d.monthlyCost !== undefined) sets.push(Prisma.sql`monthly_cost = ${Math.max(0, d.monthlyCost)}`);
    if (d.currency !== undefined) sets.push(Prisma.sql`currency = ${d.currency.slice(0, 8).toUpperCase()}`);
    if (d.periodStart !== undefined) sets.push(Prisma.sql`period_start = ${date(d.periodStart)}`);
    if (d.periodEnd !== undefined) sets.push(Prisma.sql`period_end = ${date(d.periodEnd)}, alerted = ''`);
    if (d.billingUrl !== undefined) sets.push(Prisma.sql`billing_url = ${safeUrl(d.billingUrl)}`);
    if (d.dashboardUrl !== undefined) sets.push(Prisma.sql`dashboard_url = ${safeUrl(d.dashboardUrl)}`);
    if (d.storageLimitMb !== undefined) sets.push(Prisma.sql`storage_limit_mb = ${d.storageLimitMb}`);
    if (d.notes !== undefined) sets.push(Prisma.sql`notes = ${d.notes.slice(0, 500)}`);
    if (!sets.length) return this.list();
    const n = await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T} SET ${Prisma.join(sets, ', ')}, updated_at = now() WHERE id = ${id}`);
    if (!n) throw new NotFoundException('Serviço não encontrado.');
    return this.list();
  }

  /**
   * Paguei: o período avança um mês a partir do fim atual; se esse mês novo já tiver passado
   * (pago muito tarde), começa hoje. `expectedEnd` é o fim que o ecrã mostrava: um segundo clique
   * (ou pedido repetido) já não coincide e não avança outro mês.
   */
  async renewed(id: string, expectedEnd?: string | null) {
    const p = (await this.rows()).find((x) => x.id === id);
    if (!p) throw new NotFoundException('Serviço não encontrado.');
    const prev = expectedEnd === undefined ? (p.periodEnd ? new Date(p.periodEnd) : null) : expectedEnd ? new Date(expectedEnd) : null;
    if (prev && Number.isNaN(prev.getTime())) throw new BadRequestException('Data inválida.');
    // Meses em SQL (interval '1 month' não transborda: 31 jan → 28/29 fev).
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T} SET
        period_start = CASE WHEN period_end IS NULL OR period_end + interval '1 month' <= now() THEN date_trunc('second', now()) ELSE period_end END,
        period_end = CASE WHEN period_end IS NULL OR period_end + interval '1 month' <= now() THEN date_trunc('second', now()) ELSE period_end END + interval '1 month',
        alerted = '', updated_at = now()
      WHERE id = ${id} AND date_trunc('milliseconds', period_end) IS NOT DISTINCT FROM ${prev}::timestamptz`); // o ecrã só tem milissegundos
    return this.list();
  }

  /** Avisos a 7/3/1/0 dias do fim do período e disco da base de dados acima de 80 %. */
  async checkAlerts(): Promise<number> {
    let providers: Awaited<ReturnType<InfraBillingService['list']>>['providers'];
    try {
      ({ providers } = await this.list());
    } catch (e) {
      // A própria base de dados caiu (o incidente que motivou este painel): avisa com o que
      // está em memória, no máximo de 6 em 6 horas.
      if (this.lastAdmins.length && Date.now() - this.lastDbDownMail > 6 * HOUR) {
        this.lastDbDownMail = Date.now();
        const text = `A base de dados (Aiven) não responde: ${(e as Error).message.slice(0, 200)}

Ver / pagar: https://console.aiven.io/

— LPS Vendas`;
        for (const to of this.lastAdmins) await this.mail.send(to, '⚠️ LPS Vendas — base de dados em baixo', text).catch(() => undefined);
        return 1;
      }
      return 0;
    }
    const admins = await this.prisma.platformUser.findMany({ where: { isActive: true }, select: { email: true } }).catch(() => []);
    if (!admins.length) return 0;
    this.lastAdmins = admins.map((a) => a.email);
    this.lastDbDownMail = 0;
    let sent = 0;
    const today = `down-${new Date().toISOString().slice(0, 10)}`;
    for (const p of providers) {
      // Só fica a marca «em baixo» de hoje (não acumula nem expulsa as marcas de prazo/disco).
      const marks = new Set(p.alerted.split(',').filter((m) => m && (!m.startsWith('down-') || m === today)));
      const out: string[] = [];
      if (p.periodEnd) {
        const days = Math.ceil((new Date(p.periodEnd).getTime() - Date.now()) / DAY);
        const hit = [...ALERT_DAYS].reverse().find((d) => days <= d && !marks.has(`d${d}`)); // o limiar mais próximo
        if (hit !== undefined) {
          // Marca também os limiares maiores já ultrapassados: um só e-mail, não 7/3/1/0 em horas seguidas.
          for (const d of ALERT_DAYS) if (d >= hit) marks.add(`d${d}`);
          out.push(days <= 0 ? `O período de «${p.name}» TERMINOU. Pague já para o sistema não parar.` : `Faltam ${days} dia(s) para o fim do período de «${p.name}» (${new Date(p.periodEnd).toLocaleDateString('pt-PT')}).`);
        }
      }
      if (p.live.storagePct != null && p.live.storagePct < 75) marks.delete('disk80'); // desceu: volta a avisar se subir
      if (p.live.storagePct != null && p.live.storagePct >= 80 && !marks.has('disk80')) {
        marks.add('disk80');
        out.push(`O disco da base de dados está a ${p.live.storagePct}% (${p.live.storageUsedMb} MB de ${p.storageLimitMb} MB).`);
      }
      if ((p.live.status === 'SUSPENDED' || p.live.status === 'DOWN') && p.id !== 'render' && !marks.has(today)) {
        marks.add(today);
        out.push(`«${p.name}»: ${p.live.detail}.`);
      }
      const next = [...marks].join(',');
      if (!out.length) {
        if (next !== p.alerted) await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T} SET alerted = ${next} WHERE id = ${p.id} AND alerted = ${p.alerted}`);
        continue;
      }
      // Reserva atómica: com duas instâncias da API (Railway e Render) só uma envia.
      const won = await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T} SET alerted = ${next} WHERE id = ${p.id} AND alerted = ${p.alerted}`);
      if (!won) continue;
      const text = `${out.join('\n')}\n\nPagar / ver: ${p.billingUrl}\nPainel: Super Admin → Servidores e pagamentos.\n\n— LPS Vendas`;
      let ok = 0;
      for (const a of admins) await this.mail.send(a.email, `⚠️ LPS Vendas — ${p.name.split(' — ')[0]}: ação necessária`, text).then(() => { ok++; }, () => undefined);
      // Nenhum envio saiu: devolve as marcas para tentar de novo na próxima hora.
      if (!ok) { await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T} SET alerted = ${p.alerted} WHERE id = ${p.id} AND alerted = ${next}`); continue; }
      sent++;
    }
    return sent;
  }
}

/** Só endereços https (evita javascript:/data: no botão). */
function safeUrl(v: string): string {
  const t = v.trim();
  if (!t) return '';
  if (!/^https:\/\/[^\s]+$/i.test(t)) throw new BadRequestException('Use um endereço https://');
  return t.slice(0, 500);
}
