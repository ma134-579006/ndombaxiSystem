import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { AuditService } from '../audit/audit.service';
import { IS_PUBLIC_KEY } from '../auth/decorators/public.decorator';
import { MailService } from '../common/mail/mail.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';
import { withSchedulerLease } from '../common/scheduler-lease';
import { envSchema } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { DefenseService } from './defense.service';

export type ExamState = 'ok' | 'aviso' | 'falha';
export interface ExamItem { id: string; area: string; title: string; state: ExamState; detail: string; fix?: string }
export interface ExamView { at: string; by: string; ok: number; warn: number; fail: number; items: ExamItem[] }
/** Só os NOSSOS endereços, escritos aqui: nada nem ninguém (nem a IA) pode mandar examinar outro sistema. */
const OWN_SITES = ['lpsvendas.com.de', 'admin.lpsvendas.com.de', 'caixa.lpsvendas.com.de', 'loja.lpsvendas.com.de'] as const;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const soon = <T>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('sem resposta a tempo')), ms).unref())]);

export interface RouteInfo { method: number; path: string; isPublic: boolean }
/** Todas as rotas da API, lidas do próprio programa. */
export function routesOf(modules: Iterable<{ controllers: Map<unknown, { metatype?: unknown }> }>): RouteInfo[] {
  const out = new Map<string, RouteInfo>(); const list = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map((x) => String(x ?? '').replace(/^\/|\/$/g, ''));
  for (const m of modules) for (const c of m.controllers.values()) {
    const ctor = c.metatype as { prototype?: Record<string, unknown> } | undefined; if (!ctor?.prototype) continue;
    for (const k of Object.getOwnPropertyNames(ctor.prototype)) {
      if (k === 'constructor') continue; // é a própria classe: o caminho dela não é uma rota
      const fn = Object.getOwnPropertyDescriptor(ctor.prototype, k)?.value as object | undefined; if (typeof fn !== 'function') continue; const p = Reflect.getMetadata('path', fn) as unknown; if (p === undefined) continue;
      const method = Number(Reflect.getMetadata('method', fn) ?? 0), isPublic = !!(Reflect.getMetadata(IS_PUBLIC_KEY, fn) ?? Reflect.getMetadata(IS_PUBLIC_KEY, ctor));
      for (const a of list(Reflect.getMetadata('path', ctor))) for (const b of list(p)) { const path = `/${[a, b].filter(Boolean).join('/')}`; out.set(`${method} ${path}`, { method, path, isPublic }); }
    }
  }
  return [...out.values()];
}
const concrete = (path: string) => path.replace(/:[A-Za-z]+(\([^)]*\))?\??/g, '00000000-0000-4000-8000-000000000000').replace(/\*/g, 'x');

/** Chaves do ambiente: fracas, repetidas ou de fábrica (o código é público — quem o lê conhece as de fábrica). */
export function checkConfig(env: NodeJS.ProcessEnv): ExamItem[] {
  const a = env.JWT_ACCESS_SECRET ?? '', r = env.JWT_REFRESH_SECRET ?? '', c = env.CONFIG_ENCRYPTION_KEY ?? '', factory = String(envSchema.shape.CONFIG_ENCRYPTION_KEY.parse(undefined)); const variety = (s: string) => new Set(s).size;
  const item = (id: string, title: string, bad: boolean, detail: string, fix: string, good: string, state: ExamState = 'falha'): ExamItem => ({ id, area: 'Configuração', title, state: bad ? state : 'ok', detail: bad ? detail : good, ...(bad ? { fix } : {}) });
  return [
    item('sessoes', 'Chave das sessões', a.length < 32 || variety(a) < 12, 'A chave que assina as sessões é curta ou previsível.', 'No servidor, trocar JWT_ACCESS_SECRET por um valor aleatório comprido.', 'Forte.'),
    item('sessoes-iguais', 'Chaves separadas', !!a && a === r, 'A mesma chave serve para duas coisas.', 'Usar valores diferentes em JWT_ACCESS_SECRET e JWT_REFRESH_SECRET.', 'Cada função tem a sua chave.', 'aviso'),
    item('cifra', 'Chave que cifra os segredos guardados', !c || c === factory, 'Está a ser usada a chave de fábrica, que é pública.', 'No servidor, definir CONFIG_ENCRYPTION_KEY e voltar a guardar as chaves das integrações.', 'Própria deste servidor.'),
    item('producao', 'Modo de produção', env.NODE_ENV !== 'production', 'O servidor não está em modo de produção (mostra a documentação interna).', 'Definir NODE_ENV=production.', 'Ligado.', 'aviso'),
    item('ensaio', 'Opções de ensaio', env.TWOFA_DEV_LOG === '1' || env.DEFENSE_REHEARSAL === '1' || env.DEFENSE_OFF === '1', 'Há uma opção de ensaio ligada ou a defesa está desligada.', 'Retirar TWOFA_DEV_LOG, DEFENSE_REHEARSAL e DEFENSE_OFF do servidor.', 'Nenhuma ligada; defesa ativa.'),
  ];
}

/**
 * AUTOEXAME: todos os dias (e quando o Super Admin pede) o sistema procura as SUAS próprias fraquezas e diz como as
 * corrigir. Só lê: não altera dados, não experimenta palavras-passe de pessoas e não contacta sistemas de terceiros
 * (exceto a lista pública de falhas conhecidas, onde só pergunta por nomes e versões de bibliotecas).
 */
/** Só vale para a biblioteca `lib`. `from`: a partir desta versão já está corrigida (a lista pública não sabe). Sem `from`: não toca no que usamos (o teste confirma-o). */
export const REVIEWED: Record<string, { lib: string; from?: string; why: string }> = {
  'GHSA-4r6h-8v6p-xvw6': { lib: 'xlsx', from: '0.19.3', why: 'já corrigida na versão instalada' },
  'GHSA-5pgg-2g8v-p4x9': { lib: 'xlsx', from: '0.20.2', why: 'já corrigida na versão instalada' },
  'GHSA-mrhx-c7xc-m3w5': { lib: 'zod', why: 'só lê as definições do servidor, nunca dados de fora' },
  'GHSA-36xv-jgw5-4q75': { lib: '@nestjs/core', why: 'só atinge uma função que não usamos' },
};
/** Versão de ensaio ou que não se lê (1.2.3-beta, 1.2) conta como «não corrigida»: mais vale avisar a mais. */
const nums = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
const atLeast = (v: string, min: string) => { const a = nums(v), b = nums(min); if (!a || !b) return false; const i = a.findIndex((x, k) => x !== b[k]); return i < 0 || a[i] > b[i]; };

/** Junta o que a lista pública disse com o que já foi visto: só pede ação para o que nos atinge, mas mostra tudo. */
export function librariesItem(total: number, hits: { name: string; version: string; ids: string[] }[]): ExamItem {
  const seen = (h: { name: string; version: string }, id: string) => { const r = REVIEWED[id]; return r && r.lib === h.name && (!r.from || atLeast(h.version, r.from)) ? r : null; };
  const bad = hits.map((h) => ({ ...h, ids: h.ids.filter((id) => !seen(h, id)) })).filter((h) => h.ids.length);
  const fine = hits.filter((h) => h.ids.some((id) => seen(h, id))).map((h) => `${h.name} ${h.version} (${seen(h, h.ids.find((id) => seen(h, id))!)!.why})`);
  const known = fine.length ? ` Vistas e sem risco para nós: ${fine.join('; ')}.` : '';
  return { id: 'bibliotecas', area: 'Bibliotecas', title: 'Falhas conhecidas nas bibliotecas', state: bad.length ? 'aviso' : 'ok',
    detail: ((bad.length ? `${bad.map((b) => `${b.name} ${b.version} (${b.ids.slice(0, 3).join(', ')})`).join('; ')}.` : `${total} bibliotecas verificadas, nenhuma com falhas que nos atinjam.`) + known).slice(0, 700), ...(bad.length ? { fix: 'Atualizar estas bibliotecas.' } : {}) };
}

@Injectable()
export class SecurityExamService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Autoexame'); private timer: NodeJS.Timeout | null = null; private running: Promise<ExamView> | null = null;
  constructor(private readonly prisma: PrismaService, private readonly modules: ModulesContainer, private readonly jwt: JwtService, private readonly audit: AuditService, private readonly defense: DefenseService, private readonly fanout: NotifyFanoutService, private readonly mail: MailService) {}
  onModuleInit(): void { if (process.env.NODE_ENV !== 'production') return; this.timer = setInterval(() => void this.daily(), HOUR / 2); this.timer.unref(); }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  private async daily(): Promise<void> {
    try {
      const last = await this.prisma.securityExam.findFirst({ orderBy: { at: 'desc' } }); if (last && Date.now() - last.at.getTime() < 23 * HOUR) return;
      await withSchedulerLease(this.prisma, 'security-exam', HOUR / 2, async () => {
        const before = new Set(((last?.result as unknown as ExamItem[] | undefined) ?? []).filter((i) => i.state === 'falha').map((i) => i.id)), now = await this.run('auto'); await this.defense.prune().catch(() => undefined);
        const fresh = now.items.filter((i) => i.state === 'falha' && !before.has(i.id)); if (!fresh.length) return;
        const text = `Fiz o exame diário de segurança e encontrei ${fresh.length === 1 ? 'uma fraqueza' : `${fresh.length} fraquezas`}:\n${fresh.map((i) => `• ${i.title}: ${i.detail}${i.fix ? ` ${i.fix}` : ''}`).join('\n')}`;
        const link = `${(process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/$/, '')}/?s=security`;
        await this.fanout.converseToAdmins(text, link, { kind: 'SEC', schema: null, target: '00000000-0000-4000-8000-000000000000' }, null, 'LPS Vendas · Segurança').catch(() => undefined);
        for (const a of await this.prisma.platformUser.findMany({ where: { isActive: true, role: 'SUPER_ADMIN' }, select: { email: true } })) await this.mail.send(a.email, 'Segurança: o exame diário encontrou uma fraqueza', `${text}\n\nVer: ${link}\n\n— LPS Vendas`).catch(() => undefined);
      });
    } catch (e) { this.log.warn((e as Error).message); }
  }
  async last(): Promise<ExamView | null> { const r = await this.prisma.securityExam.findFirst({ orderBy: { at: 'desc' } }); return r ? { at: r.at.toISOString(), by: r.by, ok: r.ok, warn: r.warn, fail: r.fail, items: r.result as unknown as ExamItem[] } : null; }

  /** Um exame de cada vez: pedir outro enquanto corre devolve o mesmo. */
  run(by: string): Promise<ExamView> { return (this.running ??= this.examine(by).finally(() => { this.running = null; })); }
  private async examine(by: string): Promise<ExamView> {
    const part = async (area: string, id: string, fn: () => Promise<ExamItem[]>): Promise<ExamItem[]> => { try { return await soon(fn(), 45_000); } catch (e) { return [{ id: `${id}-erro`, area, title: 'Não consegui verificar', state: 'aviso', detail: (e as Error).message.slice(0, 160) }]; } };
    const items = (await Promise.all([Promise.resolve(checkConfig(process.env)), part('Contas', 'contas', () => this.accounts()), part('Base de dados', 'base', () => this.database()), part('Entradas do sistema', 'entradas', () => this.entrances()), part('Bibliotecas', 'bibliotecas', () => this.libraries()), ...(process.env.NODE_ENV === 'production' ? OWN_SITES.map((h) => part('Sites', h, () => this.site(h))) : [])])).flat();
    const n = (s: ExamState) => items.filter((i) => i.state === s).length, rank = { falha: 0, aviso: 1, ok: 2 }; items.sort((a, b) => rank[a.state] - rank[b.state]);
    const row = await this.prisma.securityExam.create({ data: { by, ok: n('ok'), warn: n('aviso'), fail: n('falha'), result: items as unknown as Prisma.InputJsonValue } });
    return { at: row.at.toISOString(), by, ok: row.ok, warn: row.warn, fail: row.fail, items };
  }

  private async accounts(): Promise<ExamItem[]> {
    const users = await this.prisma.platformUser.findMany({ where: { isActive: true }, select: { id: true, passwordHash: true, lastLoginAt: true, createdAt: true } }), factory = String(envSchema.shape.SUPER_ADMIN_PASSWORD.parse(undefined));
    const on = new Set((await this.prisma.twoFactorSetting.findMany({ where: { enabled: true, subject: { startsWith: 'PLATFORM:' } }, select: { subject: true } })).map((s) => s.subject.slice(9)));
    let weak = 0; for (const u of users) if (await argon2.verify(u.passwordHash, factory).catch(() => false)) weak++;
    const no2fa = users.filter((u) => !on.has(u.id)).length, idle = users.filter((u) => Date.now() - (u.lastLoginAt ?? u.createdAt).getTime() > 90 * DAY).length;
    return [
      { id: 'senha-fabrica', area: 'Contas', title: 'Palavra-passe de fábrica', state: weak ? 'falha' : 'ok', detail: weak ? `${weak} conta(s) de Super Admin ainda usam a palavra-passe de fábrica, que é pública.` : 'Nenhuma conta de Super Admin a usa.', ...(weak ? { fix: 'Mudar já em Perfil → Palavra-passe.' } : {}) },
      { id: '2fa', area: 'Contas', title: 'Verificação em 2 passos do Super Admin', state: no2fa ? 'aviso' : 'ok', detail: no2fa ? `${no2fa} de ${users.length} conta(s) entram só com a palavra-passe.` : 'Ligada em todas as contas.', ...(no2fa ? { fix: 'Ligar em Perfil → Verificação em 2 passos.' } : {}) },
      { id: 'contas-paradas', area: 'Contas', title: 'Contas de Super Admin sem uso', state: idle ? 'aviso' : 'ok', detail: idle ? `${idle} conta(s) sem entrar há mais de 90 dias.` : 'Todas em uso.', ...(idle ? { fix: 'Desativar as que já não são precisas.' } : {}) },
    ];
  }
  private async database(): Promise<ExamItem[]> {
    const [open, tail] = await Promise.all([
      this.prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT table_schema || '.' || table_name)::int AS n FROM information_schema.role_table_grants WHERE grantee IN ('PUBLIC', 'anon', 'authenticated') AND table_schema NOT IN ('pg_catalog', 'information_schema') AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE') AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = table_schema AND c.relname = table_name AND c.relrowsecurity)`,
      this.audit.verifyRecent(1000),
    ]); const n = open[0]?.n ?? 0;
    return [
      { id: 'tabelas-abertas', area: 'Base de dados', title: 'Tabelas abertas a qualquer utilizador', state: n ? 'falha' : 'ok', detail: n ? `${n} tabela(s) podem ser lidas sem ser pelo sistema.` : 'Só o sistema lê e escreve nas tabelas.', ...(n ? { fix: 'Retirar as permissões públicas dessas tabelas.' } : {}) },
      { id: 'auditoria', area: 'Base de dados', title: 'Registo de auditoria intacto', state: tail.valid ? 'ok' : 'falha', detail: tail.valid ? `Os últimos ${tail.checked} registos não foram alterados.` : `O registo n.º ${tail.brokenAtSeq} não bate certo com o anterior: pode ter sido alterado.`, ...(tail.valid ? {} : { fix: 'Comparar com a última cópia de segurança.' }) },
    ];
  }
  /** Bate às próprias portas, sem sessão ou com sessões que não valem: todas têm de responder «não». */
  private async entrances(): Promise<ExamItem[]> {
    const base = `http://127.0.0.1:${process.env.PORT ?? 3001}${process.env.API_PREFIX ? `/${process.env.API_PREFIX.replace(/^\/|\/$/g, '')}` : ''}`;
    const ask = async (path: string, headers: Record<string, string> = {}) => { const r = await fetch(base + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) }); void r.body?.cancel(); return r; };
    const all = routesOf(this.modules.values()), gets = all.filter((r) => r.method === 0 && !r.isPublic).map((r) => r.path), open: string[] = []; let i = 0;
    await Promise.all(Array.from({ length: 5 }, async () => { while (i < gets.length) { const p = gets[i++]; const s = (await ask(concrete(p))).status; if (s !== 401 && s !== 403) open.push(`${p} (${s})`); } }));
    const probe = concrete(gets.find((p) => p === '/super-admin/security') ?? gets[0] ?? '/auth/me'), secret = process.env.JWT_ACCESS_SECRET ?? '', who = { sub: 'exame', email: 'exame', role: 'SUPER_ADMIN', subjectType: 'PLATFORM' };
    const bearer = async (p: object, key: string) => (await ask(probe, { authorization: `Bearer ${await this.jwt.signAsync(p, { secret: key, expiresIn: 30 })}` })).status;
    const [wrong, guest, health] = await Promise.all([bearer(who, `${secret.split('').reverse().join('')}#`), bearer({ sub: 'exame', typ: 'customer' }, secret), ask('/health', { origin: 'https://site-desconhecido.example' })]);
    const cors = health.headers.get('access-control-allow-origin'), heads = ['strict-transport-security', 'x-content-type-options', 'x-frame-options'].filter((h) => !health.headers.get(h));
    const eyes = this.defense.eyesight;
    return [
      { id: 'visao', area: 'Entradas do sistema', title: 'A defesa vê de onde vem cada pedido', state: eyes.blind ? 'falha' : 'ok', detail: eyes.blind ? `De ${eyes.all} pedidos, ${eyes.hidden} chegaram sem se ver o endereço do visitante: a defesa não os consegue travar.` : `Endereço do visitante visível (${eyes.all - eyes.hidden} de ${eyes.all} pedidos na última hora).`, ...(eyes.blind ? { fix: 'Rever a leitura do endereço atrás do alojamento (client-ip-throttler.guard.ts).' } : {}) },
      { id: 'rotas', area: 'Entradas do sistema', title: 'Rotas privadas pedem sessão', state: open.length ? 'falha' : 'ok', detail: open.length ? `${open.length} rota(s) responderam sem sessão: ${open.slice(0, 5).join(', ')}.` : `Bati a ${gets.length} rotas sem sessão e todas recusaram.`, ...(open.length ? { fix: 'Exigir sessão nestas rotas.' } : {}) },
      { id: 'sessao-falsa', area: 'Entradas do sistema', title: 'Sessões falsas recusadas', state: wrong === 401 && guest === 401 ? 'ok' : 'falha', detail: wrong === 401 && guest === 401 ? 'Uma sessão com outra assinatura e a sessão de um cliente da loja não entram no painel.' : 'O painel aceitou uma sessão que não é da equipa.', ...(wrong === 401 && guest === 401 ? {} : { fix: 'Rever a verificação das sessões.' }) },
      { id: 'outros-sites', area: 'Entradas do sistema', title: 'Outros sites não usam a nossa API', state: cors ? 'falha' : 'ok', detail: cors ? 'Um site desconhecido foi aceite.' : 'Só as nossas páginas e apps são aceites.', ...(cors ? { fix: 'Rever CORS_ORIGINS e CORS_EXTRA_HOSTS.' } : {}) },
      { id: 'cabecalhos', area: 'Entradas do sistema', title: 'Proteções do navegador', state: heads.length ? 'aviso' : 'ok', detail: heads.length ? `Faltam: ${heads.join(', ')}.` : 'Todas presentes nas respostas da API.' },
      { id: 'publicas', area: 'Entradas do sistema', title: 'Portas públicas', state: 'ok', detail: `${all.filter((r) => r.isPublic).length} de ${all.length} rotas são públicas (site, lojas e logins) e estão vigiadas pela defesa.` },
    ];
  }
  private async site(host: (typeof OWN_SITES)[number]): Promise<ExamItem[]> {
    const get = (p: string) => fetch(`https://${host}${p}`, { redirect: 'follow', signal: AbortSignal.timeout(12_000) }); const [home, env, git, days] = await Promise.all([get('/'), get('/.env'), get('/.git/config'), this.certificate(host)]);
    const miss = [!home.headers.get('strict-transport-security') && 'HTTPS obrigatório', !home.headers.get('content-security-policy') && 'lista de conteúdos permitidos', !home.headers.get('x-content-type-options') && 'tipo de ficheiro fixo', !home.headers.get('x-frame-options') && !/frame-ancestors/.test(home.headers.get('content-security-policy') ?? '') && 'proteção contra moldura'].filter(Boolean);
    const leak = [env, git].some((r) => r.ok && !/html/i.test(r.headers.get('content-type') ?? '')); for (const r of [home, env, git]) void r.body?.cancel();
    return [
      { id: `${host}-cert`, area: 'Sites', title: `${host}: certificado`, state: days < 7 ? 'falha' : days < 20 ? 'aviso' : 'ok', detail: `Válido por mais ${days} dias.`, ...(days < 20 ? { fix: 'Verificar a renovação no Cloudflare.' } : {}) },
      { id: `${host}-ficheiros`, area: 'Sites', title: `${host}: ficheiros internos`, state: leak ? 'falha' : 'ok', detail: leak ? 'Há um ficheiro interno que qualquer pessoa pode abrir.' : 'Nenhum exposto.', ...(leak ? { fix: 'Retirar o ficheiro da publicação e trocar as chaves que lá estavam.' } : {}) },
      { id: `${host}-protecoes`, area: 'Sites', title: `${host}: proteções do navegador`, state: miss.length ? 'aviso' : 'ok', detail: miss.length ? `Faltam: ${miss.join(', ')}.` : 'Todas presentes.', ...(miss.length ? { fix: 'Acrescentar no ficheiro _headers do site.' } : {}) },
    ];
  }
  private certificate(host: (typeof OWN_SITES)[number]): Promise<number> {
    return new Promise((ok, no) => { const s = connect({ host, port: 443, servername: host, timeout: 10_000 }, () => { const to = s.getPeerCertificate().valid_to; s.end(); ok(Math.floor((new Date(to).getTime() - Date.now()) / DAY)); }); s.once('error', no); s.once('timeout', () => { s.destroy(); no(new Error('certificado sem resposta')); }); });
  }
  /** Falhas conhecidas nas bibliotecas que usamos (base pública OSV, gratuita e sem conta). */
  private async libraries(): Promise<ExamItem[]> {
    const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as { version?: string; dependencies?: Record<string, string> }, root = join(__dirname, '..', '..'), names = Object.keys(read(join(root, 'package.json')).dependencies ?? {}).filter((n) => !n.startsWith('@nexus/'));
    const deps = names.flatMap((name) => { try { const version = read(join(root, 'node_modules', name, 'package.json')).version; return version ? [{ name, version }] : []; } catch { return []; } }); if (!deps.length) throw new Error('não encontrei as bibliotecas instaladas');
    const r = await fetch('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: deps.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version })) }), signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`a lista de falhas respondeu ${r.status}`);
    const res = ((await r.json()) as { results?: { vulns?: { id: string }[] }[] }).results ?? [], hits = deps.map((d, k) => ({ ...d, ids: (res[k]?.vulns ?? []).map((v) => String(v.id).replace(/[^\w-]/g, '')) })).filter((d) => d.ids.length);
    return [librariesItem(deps.length, hits)];
  }
}
