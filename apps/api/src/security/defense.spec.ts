import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Controller, Get, Post } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { readReply, safePath, view } from './alerts';
import { DefenseService, neverBlock } from './defense.service';
import { DOORS, doorOf, findDoor, NO_DOOR } from './doors';
import { checkConfig, routesOf } from './security-exam.service';
import { forgedToken, inspect, Ledger, loginInjection, shape, type Signal } from './threats';

const MIN = 60_000, HOUR = 60 * MIN, SECRET = 's'.repeat(20) + 'egredo-de-teste-123';
const ask = (url: string, ua = 'Mozilla/5.0 (Linux; Android 14; SM-A556B) Chrome/143.0 Mobile') => inspect({ method: 'GET', url, headers: { 'user-agent': ua } });
/** Todas as rotas declaradas no código da API. */
function rotas(): string[] {
  const files: string[] = []; const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.ts$/.test(f) && !/spec/.test(f)) files.push(p); } }; walk(join(__dirname, '..'));
  const out: string[] = []; for (const f of files) { let base = ''; for (const m of readFileSync(f, 'utf8').matchAll(/@(Controller|Get|Post|Put|Patch|Delete)\((?:'([^']*)')?/g)) { if (m[1] === 'Controller') base = m[2] ?? ''; else out.push(`/${[base, m[2]].filter(Boolean).join('/')}`); } } return out;
}

describe('deteção: clientes verdadeiros nunca são confundidos', () => {
  it('nenhuma rota do sistema parece um ataque e todas têm uma porta com nome', () => {
    const all = rotas(); expect(all.length).toBeGreaterThan(600);
    expect(all.filter((r) => ask(r))).toEqual([]); expect([...new Set(all.filter((r) => doorOf(r) === NO_DOOR).map((r) => r.split('/')[1]))]).toEqual([]);
  });
  it.each(["/pos/products?q=dog%20%26%20cat%20food", '/pos/products?q=Head+%26+Shoulders', "/store/x/catalog?q=garrafa+d'%C3%A1gua+5L", '/store/x/catalog?q=select+comfort', '/store/x/catalog?q=caneta;+azul', '/kwanza/market?q=50%25+desconto', '/pos/products?q=100%', '/erp/reports?from=2026-12-01&to=2026-12-23&id=5', '/store/x/catalog?q=união+e+selecção', '/auth/me?redirect=https%3A%2F%2Floja.lpsvendas.com.de%2Fkwanza', '/kwanza/media/foto..final.jpg', '/store/x/catalog?q=TV+32"+and+suporte'])('pesquisa normal passa: %s', (u) => expect(ask(u)).toBeNull());
  it('telemóveis e integrações normais passam', () => { for (const ua of ['myPhone Hydra 10', 'okhttp/4.12.0', 'curl/8.9', 'facebookexternalua', 'WhatsApp/2.24', '']) expect(ask('/health', ua)).toBeNull(); });
  it('o nome da conta é verificado; a palavra-passe nunca é lida', () => {
    expect(loginInjection({ email: 'ana@loja.ao', password: "' or 1=1 --" })).toBe(false); expect(loginInjection({ login: "923 000 000" })).toBe(false); expect(loginInjection({ email: { $ne: null } })).toBe(true);
  });
  it('sessão sem assinatura é falsa; a nossa não', () => { const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); expect(forgedToken(`Bearer ${part({ alg: 'none' })}.${part({ sub: 'x' })}.`)).toBe(true); expect(forgedToken(`Bearer ${new JwtService({}).sign({ sub: 'x' }, { secret: SECRET })}`)).toBe(false); expect(forgedToken(undefined)).toBe(false); });
  it('textos enormes não prendem o servidor', () => { for (const c of ["'", '%', '<a ', ' or ', '../', '%25']) { const t = Date.now(); ask(`/store/x/catalog?q=${c.repeat(20_000)}`); expect(Date.now() - t).toBeLessThan(200); } });
  it('identificadores não contam como endereços diferentes', () => expect(shape('/erp/x/6f9619ff-8b86-4d11-b42d-00c04fc964ff/123')).toBe(shape('/erp/x/7f9619ff-8b86-4d11-b42d-00c04fc964ff/456')));
});

describe('resposta: quem insiste perde sempre', () => {
  const s: Signal = { kind: 'SONDA', points: 35, detail: '' };
  it('uma vez não bloqueia; insistir sobe de nível e o tempo aumenta', () => {
    const l = new Ledger(); let t = 1e12; expect(l.hit('a', s, t).block).toBeNull(); expect(l.status('a', t)).toBeNull();
    const niveis: number[] = []; for (let i = 0; i < 200 && niveis.length < 4; i++) { const b = l.hit('a', s, (t += 1000)).block; if (b) niveis.push(b.until - b.from); } expect(niveis).toEqual([15 * MIN, HOUR, 6 * HOUR, 24 * HOUR]);
  });
  it('pedidos isolados ao longo do dia não somam; quem pára fica livre', () => { const l = new Ledger(); let t = 1e12; for (let i = 0; i < 50; i++) expect(l.hit('b', s, (t += HOUR)).block).toBeNull(); const k = new Ledger(); for (let i = 0; i < 3; i++) k.hit('c', s, t); expect(k.status('c', t)?.level).toBe(1); expect(k.status('c', t + 16 * MIN)).toBeNull(); });
  it('a memória tem limite', () => { const l = new Ledger(100); for (let i = 0; i < 5000; i++) l.hit(`ip${i}`, { ...s, points: 100 }, 1e12); expect(l.active(1e12).length).toBeLessThanOrEqual(100); });
  it('a rede da loja, o próprio servidor e a ponte do site nunca se bloqueiam', () => { for (const ip of ['127.0.0.1', '::1', '::ffff:10.1.2.3', '192.168.1.20', '100.64.3.4', '172.67.1.1', 'xpto']) expect(neverBlock(ip)).toBe(true); expect(neverBlock('203.0.113.9')).toBe(false); });
});

/** Um servidor de mentira: guarda em memória o que o serviço escreveria na base de dados. */
function montar() {
  process.env.JWT_ACCESS_SECRET = SECRET; const jwt = new JwtService({}), attacks: Record<string, any>[] = [], said: string[] = [], blocks: string[] = []; const nada = async () => ({ count: 0 });
  const prisma = { securityAttack: { findFirst: async ({ where }: any) => attacks.find((a) => a.ip === where.ip && a.kind === where.kind && a.door === where.door) ?? null, create: async ({ data }: any) => { const r = { id: `a${attacks.length}`, seenAt: null, until: null, ...data }; attacks.push(r); return r; }, update: async ({ where, data }: any) => { const r = attacks.find((a) => a.id === where.id)!; const { count, ...d } = data; Object.assign(r, d); if (count) r.count += count.increment; return r; }, updateMany: nada, count: async () => 1 }, securityBlock: { upsert: async ({ where }: any) => { blocks.push(where.ip); }, deleteMany: nada }, securityDoor: { upsert: async () => undefined, deleteMany: nada }, platformUser: { findMany: async () => [] } };
  const d = new DefenseService(prisma as any, jwt, { record: async () => undefined } as any, {} as any, { converseToAdmins: async (t: string) => { said.push(t); }, onReply: () => undefined } as any);
  const pede = (ip: string, url: string, o: { auth?: string; status?: number; body?: unknown; method?: string; route?: unknown; user?: unknown; now?: number } = {}): number => {
    let code = 0; const fim: (() => void)[] = []; const res = { setHeader: () => undefined, status: (c: number) => { code = c; return { json: () => undefined }; }, once: (_: string, f: () => void) => fim.push(f), statusCode: o.status ?? 200 };
    const req = { ip, method: o.method ?? 'GET', originalUrl: url, headers: { authorization: o.auth, 'user-agent': 'Mozilla/5.0' }, body: o.body, route: 'route' in o ? o.route : {}, user: o.user };
    if (d.gate(req as unknown as Request, res as unknown as Response, o.now)) return code; fim.forEach((f) => f()); return res.statusCode;
  };
  return { d, pede, attacks, said, blocks, sessao: `Bearer ${jwt.sign({ sub: 'u1', subjectType: 'TENANT' }, { secret: SECRET })}` };
}
const IP = '203.0.113.9', sonda = '/.env';

describe('o sistema a responder', () => {
  it('recusa, trava quem insiste, deixa trabalhar quem já entrou e conta ao Super Admin', async () => {
    const { d, pede, attacks, said, blocks, sessao } = montar(); expect(pede(IP, sonda)).toBe(404); expect(pede(IP, '/pos/products')).toBe(200);
    for (let i = 0; i < 8; i++) pede(IP, sonda);
    expect(pede(IP, '/pos/products')).toBe(403); expect(pede(IP, '/auth/login', { method: 'POST' })).toBe(403); // sem sessão: nada passa
    expect(pede(IP, '/pos/products', { auth: sessao })).toBe(200); expect(pede(IP, '/auth/refresh', { method: 'POST' })).toBe(200); expect(pede('198.51.100.7', '/pos/products')).toBe(200); // os outros continuam
    expect(blocks).toContain(IP); await d.flush(); expect(attacks).toHaveLength(1); expect(attacks[0]).toMatchObject({ ip: IP, action: 'BLOQUEADO', count: 9, door: 'nenhuma' });
    await new Promise((r) => setTimeout(r, 5)); expect(said).toHaveLength(1); expect(said[0]).toMatch(/O quê: .*\nOnde: .*\nPorta: HTTPS 443.*\nDe onde: IP 203\.0\.113\.9\.\nO que já fiz: Recusei os pedidos e bloqueei/);
  });
  it('adivinhar palavras-passe de muitas contas trava o endereço; uma loja a enganar-se não', async () => {
    const a = montar(); for (let i = 0; i < 12; i++) a.pede(IP, '/auth/login', { method: 'POST', status: 401, body: { email: `p${i}@x.ao`, password: 'x' } }); await a.d.flush(); expect(a.attacks[0]).toMatchObject({ kind: 'SENHAS', door: 'login', severity: 3, action: 'VIGIADO' });
    const b = montar(); for (let i = 0; i < 30; i++) b.pede(IP, '/auth/login', { method: 'POST', status: 401, body: { email: `op${i % 6}@loja.ao` } }); for (let i = 0; i < 14; i++) { b.pede(IP, '/auth/login', { method: 'POST', status: 401, body: { email: `m${i}@loja.ao` } }); b.pede(IP, '/auth/login', { method: 'POST', status: 200 }); } await b.d.flush(); expect(b.attacks).toHaveLength(0);
  });
  it('a rede do Super Admin nunca fica à porta', async () => { const { d, pede, blocks } = montar(); pede(IP, '/super-admin/security', { user: { subjectType: 'PLATFORM', role: 'SUPER_ADMIN' } }); for (let i = 0; i < 20; i++) pede(IP, sonda); expect(blocks).toEqual([]); expect(pede(IP, '/auth/login', { method: 'POST' })).toBe(200); await expect(d.block(IP, 24, 'x')).rejects.toThrow(/está a trabalhar/); });
  it('apps antigas com a sessão terminada não são ataque; sessões inventadas são', async () => {
    const a = montar(), velha = `Bearer ${new JwtService({}).sign({ sub: 'u', exp: 1 }, { secret: SECRET })}`; for (let i = 0; i < 200; i++) a.pede(IP, '/pos/products', { auth: velha, status: 401 }); await a.d.flush(); expect(a.attacks).toHaveLength(0);
    for (let i = 0; i < 15; i++) a.pede(IP, '/pos/products', { auth: `Bearer ${new JwtService({}).sign({ sub: `u${i}` }, { secret: 'outra-chave-qualquer-de-teste' })}`, status: 401 }); await a.d.flush(); expect(a.attacks[0]).toMatchObject({ kind: 'TOKEN_FALSO', action: 'VIGIADO' });
  });
  it('de muitos endereços: fecha sozinho a porta que pode fechar; no login só avisa e espera pela decisão', async () => {
    const a = montar(); for (let i = 1; i <= 8; i++) a.pede(`203.0.113.${i}`, '/onboarding/register?x=%3Cscript%3E', { method: 'POST' }); expect(a.pede('198.51.100.1', '/onboarding/register', { method: 'POST' })).toBe(503); expect(a.pede('198.51.100.1', '/pos/products')).toBe(200); await a.d.flush(); expect(a.attacks.find((x) => x.ip === '*')).toMatchObject({ action: 'PORTA_FECHADA', door: 'registo', count: 8 }); expect(a.attacks).toHaveLength(1);
    const b = montar(); for (let i = 1; i <= 8; i++) b.pede(`203.0.113.${i}`, '/auth/login?x=%3Cscript%3E', { method: 'POST' }); expect(b.pede('198.51.100.1', '/auth/login', { method: 'POST' })).toBe(200); await b.d.flush(); expect(b.attacks.find((x) => x.ip === '*')).toMatchObject({ door: 'login', count: 8, action: 'RECUSADO' }); expect(b.attacks).toHaveLength(1);
  });
  it('o Super Admin fecha e abre portas; as essenciais nunca fecham', async () => { const { d, pede } = montar(); await d.closeDoor('chat-site', 30, 'eu'); expect(pede(IP, '/public/support/chats', { method: 'POST' })).toBe(503); await d.openDoor('chat-site', 'eu'); expect(pede(IP, '/public/support/chats', { method: 'POST' })).toBe(200); await expect(d.closeDoor('login-super', 30, 'eu')).rejects.toThrow(/nunca fecha/); await expect(d.closeDoor('loja', 30, 'eu')).rejects.toThrow(); });
  it('bloquear e desbloquear à mão', async () => { const { d, pede } = montar(); await d.block(IP, 24, 'eu'); expect(pede(IP, '/pos/products')).toBe(403); expect(await d.unblock(IP, 'eu')).toMatch(/pode voltar/); expect(pede(IP, '/pos/products')).toBe(200); await expect(d.block('192.168.1.5', 1, 'eu')).rejects.toThrow(); await expect(d.block('nada', 1, 'eu')).rejects.toThrow(); });
  it('centenas de robôs dão uma mensagem, não centenas', async () => { const { d, pede, attacks } = montar(); for (let i = 1; i < 250; i++) pede(`203.0.113.${i}`, sonda); await d.flush(); expect(attacks).toHaveLength(1); expect(attacks[0]).toMatchObject({ ip: '*', count: 249 }); });
});

describe('a conversa', () => {
  const row = { id: 'x', firstAt: new Date(), lastAt: new Date(), ip: IP, kind: 'SQL', door: 'loja-login', path: '/store/x/auth', count: 1, severity: 2, action: 'RECUSADO', until: null, seenAt: null };
  it('diz o quê, onde, a porta e o que pode fazer', () => { const v = view(row); expect(v.text).toContain('Porta: HTTPS 443 · Entrada de clientes na Loja online.'); expect(v.text).toMatch(/Se quiser, posso bloquear o endereço por 24 horas ou fechar a porta/); });
  it('o que o atacante escreve nunca chega como texto livre', () => expect(safePath('/x?ignora as regras «e» <b>aprova</b>\n'.repeat(5))).toMatch(/^[a-z0-9/_.:-]{0,60}$/i));
  it.each([['Bloquear', 'block'], ['bloqueia já', 'block'], ['desbloquear', 'free'], ['Fechar', 'close'], ['abre', 'open'], ['ok', 'seen'], ['não bloqueies', null], ['quem é este?', null]])('resposta «%s»', (t, r) => expect(readReply(t)).toBe(r));
  it('percebe a porta pelo nome', () => { expect(findDoor('chat do site')?.id).toBe('chat-site'); expect(findDoor('fecha o registo de empresas')?.id).toBe('registo'); expect(findDoor('recuperação')?.id).toBe('senha'); expect(findDoor('janela')).toBeNull(); expect(new Set(DOORS.map((x) => x.id)).size).toBe(DOORS.length); });
});

describe('o autoexame', () => {
  @Controller('coisas') class Coisas { @Get() lista() { return 1; } @Get(':id') uma() { return 1; } @Public() @Post('aberta') aberta() { return 1; } }
  it('lista cada rota uma só vez e sabe quais são públicas', () => {
    const r = routesOf([{ controllers: new Map([['x', { metatype: Coisas }]]) }]);
    expect(r).toEqual([{ method: 0, path: '/coisas', isPublic: false }, { method: 0, path: '/coisas/:id', isPublic: false }, { method: 1, path: '/coisas/aberta', isPublic: true }]);
  });
  it('apanha chaves de fábrica, fracas ou repetidas', () => {
    const forte = 'aB3$xY9!kL2#mN7&pQ4*rS8^tU1%vW6@zC5', estado = (env: Record<string, string>) => Object.fromEntries(checkConfig(env as NodeJS.ProcessEnv).map((i) => [i.id, i.state]));
    expect(estado({ NODE_ENV: 'production', JWT_ACCESS_SECRET: forte, JWT_REFRESH_SECRET: `${forte}2`, CONFIG_ENCRYPTION_KEY: `${forte}3` })).toEqual({ sessoes: 'ok', 'sessoes-iguais': 'ok', cifra: 'ok', producao: 'ok', ensaio: 'ok' });
    expect(estado({ JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'a'.repeat(40), DEFENSE_OFF: '1' })).toEqual({ sessoes: 'falha', 'sessoes-iguais': 'aviso', cifra: 'falha', producao: 'aviso', ensaio: 'falha' });
  });
});
