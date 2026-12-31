import { ownMarkup, salePrice, splitLine, totalMarkup } from './kwanza-price';
import { sellWithoutStock } from '../common/stock-policy';
import { onlineStockSql } from '../erp/stock.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { createHash, randomInt } from 'node:crypto';
import { MailService } from '../common/mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorefrontService } from './storefront.service';
import { SOLD_STATUSES } from './affiliates.service';
import { AdminNotificationsService } from './admin-notifications';
import { NotifyFanoutService, samePhone } from '../common/notify/notify-fanout.service';

/** Endereço público da LPS Kwanza (links das notificações por e-mail/WhatsApp). */
const KWANZA_URL = `${(process.env.STORE_URL || 'https://loja.lpsvendas.com.de').replace(/\/+$/, '')}/kwanza`;
/** Painel (links das conversas do LPS Kwanza enviadas ao Super Admin). */
const PANEL = (process.env.PANEL_URL || 'https://admin.lpsvendas.com.de').replace(/\/+$/, '');
import { KwanzaRulesService, withdrawalDue } from './kwanza-rules';
import { TwoFactorService, maskEmail, maskPhone } from '../security/two-factor.service';

/** Conversa do associado com o LPS Kwanza (Super Admin): mesma tabela, empresa «virtual» com este id. */
export const KW_PLATFORM_ID = '00000000-0000-0000-0000-000000000000';
export const KW_PLATFORM_CODE = 'lps-kwanza';

/**
 * LPS KWANZA — marketplace central de associados (todas as empresas que aderirem).
 *  • Cada empresa publica, no seu painel LPS Vendas, os produtos para associados: % de comissão,
 *    afiliação aberta ou restrita (aprovação), "venda no teu preço" e materiais de divulgação.
 *  • O associado tem uma conta global (telefone + senha), escolhe produtos de qualquer empresa e
 *    partilha a ligação: o cliente compra na loja da empresa (entrega pela equipa dela, com GPS).
 *  • A comissão é registada quando a encomenda é criada; fica disponível quando a empresa marca a
 *    encomenda como vendida (paga) e o saque é pedido a cada empresa, que o paga e anexa o comprovativo.
 */
const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const num = (v: unknown) => Number(v ?? 0) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const phoneNorm = (p: string) => { const d = String(p ?? '').replace(/\D/g, ''); return d.startsWith('00244') ? d.slice(5) : d.length > 9 && d.startsWith('244') ? d.slice(3) : d; };

export interface KwanzaClaims { sub: string; typ: 'kwanza'; name: string; sv?: number }
/** Favoritos válidos: «empresa::produto» ou «empresa::produto::associado», sem repetidos, no máximo 200. */
export const cleanFavorites = (codes: string[]) => [...new Set(codes.map((x) => String(x ?? '').trim()).filter((x) => /^[\w.-]{1,60}::[\w.-]{1,80}(::[\w.-]{1,12})?$/.test(x)))].slice(0, 200);
export interface AssociateRow {
  id: string; name: string; phone: string; email: string | null; code: string; photoUrl: string | null; taxId: string | null;
  province: string | null; municipality: string | null; address: string | null; bio: string | null; status: string; createdAt: Date;
  mustChangePassword?: boolean;
  taxIdVerified?: boolean;
}
/** Stock total do produto (todas as lojas); sem saldos por loja, o stock da ficha. */
/** Quantidade a mostrar no marketplace: -1 no retrato = a empresa vende sem stock (o número não aparece). */
const shownQty = (v: unknown): number | undefined => (num(v) < 0 ? undefined : num(v));

// Stock que se pode mesmo faturar online (ver `onlineStockSql`): antes somava todas as lojas.
const STOCK = onlineStockSql('p');

/** Resultado de uma sincronização: publicados na empresa, no marketplace, fora do catálogo e recusados. */
export interface SyncResult { published: number; live: number; notInCatalog: number; failed: { code: string; error: string }[] }

/** Texto que a base aceita em JSON: sem o carácter nulo e sem metades de emoji soltas. */
const cleanText = (v: unknown, max = 5000): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  return s.slice(0, max);
};
/** Inteiro dentro do que a coluna aceita (int de 32 bits). */
const int32 = (v: unknown, min = -1) => Math.min(2_147_483_647, Math.max(min, Math.floor(Number(v) || 0)));
/** Valor com 2 casas que cabe na coluna (Decimal(14,2) ou (5,2)). */
const dec = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n * 100) / 100)) : 0; };
/** Só os endereços de imagem (texto não vazio) de uma lista JSON. */
const urlList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
const urls = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x).map((x) => cleanText(x, 3_000_000)!) : []);

/** Linhas do retrato do marketplace: só os publicados que estão no catálogo, com os valores já limpos. */
export function buildListingRows(pubs: Record<string, unknown>[], byCode: Map<string, { code: string; name: string; description?: string | null; imageUrl?: string | null; gallery?: unknown; category?: string | null; grossPrice: number; listPrice?: number | null; inStock?: boolean; madeToOrder?: boolean; stockQty?: number; views?: number; sold?: number }>) {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const p of pubs) {
    const cp = byCode.get(String(p.code));
    if (!cp || seen.has(cp.code)) continue;
    seen.add(cp.code);
    rows.push({
      code: cp.code, name: cleanText(cp.name, 500) || cp.code, description: cleanText(cp.description), imageUrl: cleanText(cp.imageUrl, 3_000_000), gallery: urls(cp.gallery), category: cleanText(cp.category, 200),
      grossPrice: dec(cp.grossPrice, 999_999_999_999), listPrice: cp.listPrice == null ? null : dec(cp.listPrice, 999_999_999_999), inStock: !!(cp.inStock || cp.madeToOrder),
      stockQty: cp.stockQty === undefined && !cp.madeToOrder ? -1 : int32(cp.stockQty, 0),
      pct: dec(p.pct, 999), mode: p.mode === 'RESTRICTED' ? 'RESTRICTED' : 'OPEN', mk: !!p.mk, maxmk: p.maxmk == null ? null : dec(p.maxmk, 999),
      mats: urls(p.mats), views: int32(cp.views, 0), sold: int32(cp.sold, 0),
    });
  }
  return rows;
}

/** O que o painel da empresa mostra: quantos dos publicados estão mesmo à venda no marketplace. */
export const marketplaceSummary = (r: SyncResult) => ({ published: r.published, live: r.live, notInCatalog: r.notInCatalog, failed: r.failed.length, examples: r.failed.slice(0, 5) });

export interface ListingInput { published: boolean; percent?: number | null; mode?: 'OPEN' | 'RESTRICTED'; allowMarkup?: boolean; maxMarkupPct?: number | null; materials?: string[] }

@Injectable()
export class KwanzaService implements OnModuleInit {
  private readonly log = new Logger('LPS Kwanza');
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly storefront: StorefrontService,
    private readonly adminNotes: AdminNotificationsService,
    private readonly twoFactor: TwoFactorService,
    private readonly rules: KwanzaRulesService,
    private readonly fanout: NotifyFanoutService,
  ) {}

  /** Mantém os preços/stock do marketplace alinhados com as lojas (a cada 10 min). */
  onModuleInit() {
    // E-mail confirmado (Google): só estas contas entram com «Entrar com Google».
    void this.prisma.$executeRawUnsafe(`ALTER TABLE nexus_public."kwanza_associates" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMPTZ`).catch(() => undefined);
    // Respostas no WhatsApp às conversas do LPS Kwanza (voltam ao sistema e seguem para o outro lado).
    this.fanout.onReply('KW_CO', async ({ text, link }) => {
      const c = link.schema ? await this.prisma.company.findFirst({ where: { schemaName: link.schema }, select: { id: true } }) : null;
      if (!c) return;
      const u = await this.fanout.staffMember(link.schema!, link.userId);
      if (!u) return;
      await this.companySend(c.id, link.target, u.name, text, await this.fanout.userPhone(link.schema!, u.id));
    });
    // Só quem continua a ser número do Super Admin (Integrações → WhatsApp) responde pelo LPS Kwanza.
    this.fanout.onReply('KW_PL', async ({ text, link }) => { if ((await this.fanout.waAdminNumbers()).includes(link.phone)) await this.platformSend(link.target, text, link.phone); });
    this.fanout.onReply('KW_AS', async ({ text, link }) => {
      const [aid, code] = link.target.split('|');
      const rows = await this.prisma.$queryRaw<AssociateRow[]>(Prisma.sql`
        SELECT id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt" FROM ${T('kwanza_associates')} WHERE id = ${aid}::uuid`);
      if (!rows[0] || rows[0].status !== 'ACTIVE' || !code) return;
      await this.associateSend(rows[0], code, text, true);
    });
    if (process.env.NODE_ENV === 'test') return;
    const t = setInterval(() => { void this.syncAll().catch((e) => this.log.warn(`sync: ${(e as Error).message}`)); }, 10 * 60_000);
    t.unref?.();
  }

  private get secret(): string { return `${this.config.get('JWT_ACCESS_SECRET')}::kwanza`; }
  /** `sv` = versão das sessões do associado: só vale enquanto for a atual (ver verify). */
  private sign(a: { id: string; name: string; sessionVersion?: number }) {
    return this.jwt.signAsync({ sub: a.id, typ: 'kwanza', name: a.name, sv: a.sessionVersion ?? 0 }, { secret: this.secret, expiresIn: '30d' });
  }
  private publicAssociate(a: AssociateRow) {
    return { id: a.id, name: a.name, phone: a.phone, email: a.email, code: a.code, photoUrl: a.photoUrl, taxId: a.taxId, taxIdVerified: !!a.taxIdVerified, province: a.province, municipality: a.municipality, address: a.address, bio: a.bio, createdAt: a.createdAt, mustChangePassword: !!a.mustChangePassword };
  }

  /* ═══════════════ contas de associado ═══════════════ */
  async register(p: { name: string; phone: string; email?: string; password: string; taxId?: string | null; taxIdVerified?: boolean; province?: string | null; municipality?: string | null; interests?: string[]; document?: string | null; documentAi?: string | null; idCheckStatus?: string; idCheckNote?: string | null }) {
    const name = (p.name ?? '').trim().slice(0, 120);
    const phone = phoneNorm(p.phone ?? '');
    const email = (p.email ?? '').trim().toLowerCase() || null;
    if (name.length < 3) throw new BadRequestException('Indique o seu nome.');
    if (!/^9\d{8}$/.test(phone)) throw new BadRequestException('Telefone inválido (9 dígitos, começa por 9).');
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new BadRequestException('Email inválido.');
    if ((p.password ?? '').length < 6) throw new BadRequestException('A senha tem de ter pelo menos 6 caracteres.');
    const dup = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_associates')} WHERE phone = ${phone} OR (${email}::text IS NOT NULL AND email = ${email}) LIMIT 1`);
    if (dup.length) throw new ConflictException('Já existe uma conta com este telefone ou email. Entre ou recupere a senha.');
    const hash = await argon2.hash(p.password);
    for (let i = 0; i < 8; i++) {
      const code = genCode();
      try {
        const rows = await this.prisma.$queryRaw<AssociateRow[]>(Prisma.sql`
          INSERT INTO ${T('kwanza_associates')} (id, name, phone, email, "passwordHash", code, status, "taxId", "taxIdVerified", province, municipality, interests, "documentUrl", "documentAiUrl", "idCheckStatus", "idCheckNote", "createdAt", "updatedAt")
          VALUES (gen_random_uuid(), ${name}, ${phone}, ${email}, ${hash}, ${code}, 'ACTIVE', ${p.taxId ?? null}, ${!!p.taxIdVerified}, ${p.province ?? null}, ${p.municipality ?? null}, ${p.interests ?? []}::text[], ${p.document ?? null}, ${p.documentAi ?? null}, ${p.idCheckStatus ?? 'PENDING'}, ${p.idCheckNote ?? null}, now(), now())
          RETURNING id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt"`);
        return { token: await this.sign(rows[0]), associate: this.publicAssociate(rows[0]) };
      } catch (e) { if (!String((e as Error).message).includes('code')) throw e; }
    }
    throw new BadRequestException('Não foi possível criar a conta. Tente de novo.');
  }

  async login(p: { login: string; password: string; twoFaCode?: string; twoFaResend?: boolean }) {
    const l = (p.login ?? '').trim().toLowerCase();
    const phone = phoneNorm(l);
    const rows = await this.prisma.$queryRaw<(AssociateRow & { passwordHash: string; sessionVersion: number })[]>(Prisma.sql`
      SELECT id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt", "passwordHash", "sessionVersion", "mustChangePassword"
      FROM ${T('kwanza_associates')} WHERE phone = ${phone} OR email = ${l} LIMIT 1`);
    const a = rows[0];
    if (!a || !(await argon2.verify(a.passwordHash, p.password ?? '').catch(() => false))) throw new UnauthorizedException('Telefone/email ou senha errados.');
    if (a.status !== 'ACTIVE') throw new UnauthorizedException('Conta bloqueada. Contacte o suporte.');
    // Senha temporária (dada pela empresa) só vale 7 dias: depois disso, «Recuperar senha».
    if (a.mustChangePassword && Date.now() - new Date(a.createdAt).getTime() > 7 * 24 * 3600_000) {
      throw new UnauthorizedException('A senha temporária expirou. Use «Recuperar senha» ou peça uma nova à empresa.');
    }
    // Verificação em 2 passos (opcional): sem código, envia-o e pede-o; com código, confere.
    await this.twoFactor.gate(TwoFactorService.kwanza(a.id), 'LOGIN', p.twoFaCode, p.twoFaResend === true);
    return { token: await this.sign(a), associate: this.publicAssociate(a) };
  }

  /**
   * Entrar com Google: o e-mail verificado da conta Google tem de ser o de um associado.
   * Sem conta, devolve o nome e o e-mail para o registo já vir preenchido (o NIF, o telefone,
   * a senha e o termo continuam obrigatórios).
   */
  /** Token Google (ID token) validado: e-mail verificado e emitido para ESTA app (falha fechada). */
  private async googleProfile(credential: string): Promise<{ email: string; name: string }> {
    const cred = (credential ?? '').trim();
    if (!/^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(cred)) throw new UnauthorizedException('Não foi possível validar a conta Google.');
    let g: Record<string, unknown> | null = null;
    try {
      const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(cred)}`, { signal: AbortSignal.timeout(8000) });
      if (r.ok) g = (await r.json()) as Record<string, unknown>;
    } catch { g = null; }
    const expected = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
    if (!expected || !g?.sub || g.aud !== expected || !['accounts.google.com', 'https://accounts.google.com'].includes(String(g.iss ?? ''))) throw new UnauthorizedException('Não foi possível validar a conta Google.');
    const email = String(g.email ?? '').toLowerCase();
    if (!email || String(g.email_verified) !== 'true') throw new UnauthorizedException('O e-mail da conta Google não está verificado.');
    return { email, name: String(g.name ?? '').slice(0, 120) };
  }

  /**
   * Entrar com Google. Só entra numa conta cujo e-mail JÁ foi confirmado (criada com Google ou
   * ligada depois de entrar com a senha): sem isso, quem registasse o e-mail de outra pessoa
   * ficaria com a conta dela. Sem conta: devolve o nome e o e-mail para o registo.
   */
  async googleLogin(p: { credential: string; twoFaCode?: string; twoFaResend?: boolean }) {
    const g = await this.googleProfile(p.credential);
    const rows = await this.prisma.$queryRaw<(AssociateRow & { sessionVersion: number; emailVerifiedAt: Date | null })[]>(Prisma.sql`
      SELECT id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt", "sessionVersion", "mustChangePassword", "emailVerifiedAt"
      FROM ${T('kwanza_associates')} WHERE lower(email) = ${g.email} LIMIT 1`);
    const a = rows[0];
    if (!a) return { needsRegister: true as const, email: g.email, name: g.name };
    if (a.status !== 'ACTIVE') throw new UnauthorizedException('Conta bloqueada. Contacte o suporte.');
    if (!a.emailVerifiedAt) return { needsLink: true as const, email: g.email };
    if (a.mustChangePassword) throw new UnauthorizedException('Defina primeiro a sua senha: entre com o telefone ou email e a senha temporária.');
    await this.twoFactor.gate(TwoFactorService.kwanza(a.id), 'LOGIN', p.twoFaCode, p.twoFaResend === true);
    const { emailVerifiedAt: _v, ...row } = a;
    return { token: await this.sign(row), associate: this.publicAssociate(row) };
  }

  /** Liga a conta Google (mesmo e-mail) ao associado com sessão: o e-mail fica confirmado. */
  async googleLink(a: AssociateRow, credential: string) {
    const g = await this.googleProfile(credential);
    if ((a.email ?? '').toLowerCase() !== g.email) throw new BadRequestException('A conta Google tem outro e-mail.');
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_associates')} SET "emailVerifiedAt" = now() WHERE id = ${a.id}::uuid`);
    return { ok: true as const };
  }

  /**
   * Sessão do associado. Com a senha TEMPORÁRIA (conta criada pela empresa) a sessão só
   * serve para ver o perfil e trocar a senha (`allowTemp`): tudo o resto é recusado no
   * servidor até à troca — não depende da app.
   */
  async verify(auth?: string, allowTemp = false): Promise<AssociateRow> {
    const token = (auth ?? '').replace(/^Bearer\s+/i, '');
    if (!token) throw new UnauthorizedException('Sessão em falta.');
    let c: KwanzaClaims;
    try { c = await this.jwt.verifyAsync<KwanzaClaims>(token, { secret: this.secret }); } catch { throw new UnauthorizedException('Sessão expirada. Entre de novo.'); }
    if (c.typ !== 'kwanza') throw new UnauthorizedException('Sessão inválida.');
    const rows = await this.prisma.$queryRaw<(AssociateRow & { sessionVersion: number })[]>(Prisma.sql`
      SELECT id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt", "sessionVersion", "mustChangePassword" FROM ${T('kwanza_associates')} WHERE id = ${c.sub}::uuid`);
    if (!rows[0] || rows[0].status !== 'ACTIVE') throw new UnauthorizedException('Conta indisponível.');
    // Senha mudada/recuperada depois desta sessão ser emitida → a sessão deixa de valer
    // (um telemóvel roubado ou uma sessão copiada não sobrevivem à troca de senha).
    // Por VERSÃO (não por data: sem fusos horários nem relógios desacertados).
    // Sessões emitidas antes desta funcionalidade não têm `sv` → contam como 0.
    if ((c.sv ?? 0) !== Number(rows[0].sessionVersion ?? 0)) throw new UnauthorizedException('Sessão expirada. Entre de novo.');
    const { sessionVersion: _sv, ...row } = rows[0];
    if (row.mustChangePassword && !allowTemp) throw new ForbiddenException('Defina primeiro a sua senha (a senha temporária só serve para isso).');
    return row;
  }

  async me(a: AssociateRow) { return this.publicAssociate(a); }

  /* ═══════════════ favoritos e categorias de interesse ═══════════════ */
  async favorites(a: AssociateRow) {
    const r = await this.prisma.kwanzaAssociate.findUnique({ where: { id: a.id }, select: { favorites: true } });
    return r?.favorites ?? [];
  }
  async saveFavorites(a: AssociateRow, codes: string[]) {
    const favorites = cleanFavorites(codes);
    await this.prisma.kwanzaAssociate.update({ where: { id: a.id }, data: { favorites } });
    return favorites;
  }
  async interests(a: AssociateRow) {
    const r = await this.prisma.kwanzaAssociate.findUnique({ where: { id: a.id }, select: { interests: true } });
    return r?.interests ?? [];
  }
  async saveInterests(a: AssociateRow, list: string[]) {
    const interests = [...new Set(list.map((x) => x.trim().slice(0, 60)).filter(Boolean))].slice(0, 60);
    await this.prisma.kwanzaAssociate.update({ where: { id: a.id }, data: { interests } });
    return interests;
  }

  async updateProfile(a: AssociateRow, p: Partial<Pick<AssociateRow, 'name' | 'email' | 'photoUrl' | 'taxId' | 'province' | 'municipality' | 'address' | 'bio'>>) {
    const clip = (v: unknown, n: number) => (v === undefined ? undefined : (String(v ?? '').trim().slice(0, n) || null));
    const email = p.email === undefined ? undefined : (String(p.email ?? '').trim().toLowerCase() || null);
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new BadRequestException('Email inválido.');
    if (email) {
      const d = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_associates')} WHERE email = ${email} AND id <> ${a.id}::uuid`);
      if (d.length) throw new ConflictException('Este email já está noutra conta.');
    }
    const name = clip(p.name, 120);
    if (name === null) throw new BadRequestException('O nome não pode ficar vazio.');
    const photo = p.photoUrl === undefined ? undefined : (p.photoUrl ? String(p.photoUrl).slice(0, 1_500_000) : null);
    const rows = await this.prisma.$queryRaw<AssociateRow[]>(Prisma.sql`
      UPDATE ${T('kwanza_associates')} SET
        -- Nome e NIF confirmados nas Finanças não se alteram no perfil.
        name = CASE WHEN "taxIdVerified" THEN name ELSE COALESCE(${name ?? null}, name) END,
        email = CASE WHEN ${email !== undefined} THEN ${email ?? null} ELSE email END,
        "photoUrl" = CASE WHEN ${photo !== undefined} THEN ${photo ?? null} ELSE "photoUrl" END,
        "taxId" = CASE WHEN "taxIdVerified" THEN "taxId" WHEN ${p.taxId !== undefined} THEN ${clip(p.taxId, 20) ?? null} ELSE "taxId" END,
        province = CASE WHEN ${p.province !== undefined} THEN ${clip(p.province, 60) ?? null} ELSE province END,
        municipality = CASE WHEN ${p.municipality !== undefined} THEN ${clip(p.municipality, 60) ?? null} ELSE municipality END,
        address = CASE WHEN ${p.address !== undefined} THEN ${clip(p.address, 200) ?? null} ELSE address END,
        bio = CASE WHEN ${p.bio !== undefined} THEN ${clip(p.bio, 400) ?? null} ELSE bio END,
        "updatedAt" = now()
      WHERE id = ${a.id}::uuid
      RETURNING id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt"`);
    return this.publicAssociate(rows[0]);
  }

  async changePassword(a: AssociateRow, current: string, next: string, twoFaCode?: string) {
    const rows = await this.prisma.$queryRaw<{ h: string }[]>(Prisma.sql`SELECT "passwordHash" AS h FROM ${T('kwanza_associates')} WHERE id = ${a.id}::uuid`);
    if (!(await argon2.verify(rows[0].h, current ?? '').catch(() => false))) throw new BadRequestException('A senha atual está errada.');
    if ((next ?? '').length < 6) throw new BadRequestException('A nova senha tem de ter pelo menos 6 caracteres.');
    // Com a 2FA ligada, mudar a senha pede o código (enviado por "pedir código" ou na 1.ª tentativa).
    await this.twoFactor.gate(TwoFactorService.kwanza(a.id), 'CHANGE_PW', twoFaCode);
    const upd = await this.prisma.$queryRaw<{ v: number }[]>(Prisma.sql`UPDATE ${T('kwanza_associates')} SET "passwordHash" = ${await argon2.hash(next)}, "sessionVersion" = "sessionVersion" + 1, "mustChangePassword" = FALSE, "updatedAt" = now() WHERE id = ${a.id}::uuid RETURNING "sessionVersion" AS v`);
    // Todas as sessões antigas caem; quem mudou a senha recebe já uma sessão nova.
    return { ok: true as const, token: await this.sign({ ...a, sessionVersion: Number(upd[0]?.v ?? 0) }) };
  }

  /**
   * Recuperar a senha: código de 6 dígitos por email; sem email (ou com `via: 'WHATSAPP'`),
   * pelo WhatsApp do telefone da conta, quando o Super Admin o tem configurado.
   * Com a verificação em 2 passos ligada, o confirmar pede também o código da 2FA.
   */
  async recoverRequest(login: string, via?: 'EMAIL' | 'WHATSAPP') {
    const l = (login ?? '').trim().toLowerCase();
    const rows = await this.prisma.$queryRaw<{ id: string; email: string | null; phone: string }[]>(Prisma.sql`SELECT id, email, phone FROM ${T('kwanza_associates')} WHERE phone = ${phoneNorm(l)} OR email = ${l} LIMIT 1`);
    const a = rows[0];
    const ch = await this.twoFactor.channels();
    const emailOk = await this.mail.isEnabled().catch(() => false);
    const useWa = !!a && ch.whatsapp && (via === 'WHATSAPP' || !a.email || !emailOk);
    // Pedido do dono do produto: a pessoa tem de saber se a mensagem saiu ou não (e porquê).
    if (!a) throw new BadRequestException('Mensagem não enviada: não encontrámos uma conta com este telefone ou e-mail.');
    if (!a.email && !useWa) throw new BadRequestException('Mensagem não enviada: esta conta não tem e-mail e o WhatsApp não está disponível.');
    if (!useWa && !emailOk && !ch.email) throw new BadRequestException('A recuperação da senha não está disponível de momento. Contacte o suporte.');
    // Reenvios: no máximo 1 a cada 15 s e 6 por hora por conta (evita spam e esgotar a quota de e-mail).
    const recent = await this.prisma.$queryRaw<{ n: number; fresh: boolean }[]>(Prisma.sql`
      SELECT count(*)::int AS n, coalesce(bool_or("createdAt" > now() - interval '14 seconds'), false) AS fresh
      FROM ${T('kwanza_password_resets')} WHERE "associateId" = ${a.id}::uuid AND "createdAt" > now() - interval '1 hour'`);
    const masked = { sent: true as const, viaEmail: !useWa, via: useWa ? 'WHATSAPP' : 'EMAIL', to: useWa ? maskPhone(a.phone) : maskEmail(a.email!), twoFa: false };
    // Limite atingido: mesma resposta que uma conta inexistente (não revela quem está registado).
    if ((recent[0]?.n ?? 0) >= 6) { this.log.warn('Recuperação Kwanza: limite de 6 códigos/h atingido para uma conta'); throw new BadRequestException('Mensagem não enviada: pediu demasiados códigos. Tente de novo dentro de uma hora.'); }
    if (recent[0]?.fresh) return masked;
    const code = String(randomInt(100000, 1000000));
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_password_resets')} SET "usedAt" = now() WHERE "associateId" = ${a.id}::uuid AND "usedAt" IS NULL`);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_password_resets')} (id, "associateId", "codeHash", attempts, "expiresAt", "createdAt")
      VALUES (gen_random_uuid(), ${a.id}::uuid, ${sha(code)}, 0, now() + interval '15 minutes', now())`);
    let track: string | null = null;
    if (useWa) track = await this.twoFactor.sendRaw('WHATSAPP', a.phone, code, 'RESET');
    else if (emailOk) await this.mail.send(a.email!, 'LPS Kwanza — código para recuperar a senha', `O seu código é: ${code}\n\nVálido durante 15 minutos. Se não pediu, ignore este email.`)
      .catch((e) => { this.log.error(`Recuperação Kwanza: falha ao enviar o e-mail (${maskEmail(a.email!)}): ${(e as Error).message}`); throw new BadRequestException('Não foi possível enviar o email agora. Tente de novo dentro de 1 minuto.'); });
    else await this.twoFactor.sendRaw('EMAIL', a.email!, code, 'RESET');
    // Código por e-mail: segue também por SMS para o telefone da conta (no WhatsApp já sai pelos dois).
    const sms = useWa ? await this.fanout.smsReady() : await this.fanout.smsTo(a.phone, `O seu codigo LPS Kwanza e ${code}. Vale 15 minutos. Nao o partilhe.`, 'code');
    const twoFa = await this.twoFactor.isEnabled(TwoFactorService.kwanza(a.id));
    return { sent: true as const, viaEmail: !useWa, via: useWa ? 'WHATSAPP' : 'EMAIL', to: useWa ? maskPhone(a.phone) : maskEmail(a.email!), twoFa, track, sms };
  }

  async recoverConfirm(login: string, code: string, password: string, twoFaCode?: string, twoFaResend = false) {
    if ((password ?? '').length < 6) throw new BadRequestException('A nova senha tem de ter pelo menos 6 caracteres.');
    const l = (login ?? '').trim().toLowerCase();
    const acc = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM ${T('kwanza_associates')} WHERE phone = ${phoneNorm(l)} OR email = ${l} LIMIT 1`);
    if (!acc[0]) throw new BadRequestException('Código inválido ou expirado.');
    const rs = await this.prisma.$queryRaw<{ id: string; h: string; attempts: number }[]>(Prisma.sql`
      SELECT id, "codeHash" AS h, attempts FROM ${T('kwanza_password_resets')}
      WHERE "associateId" = ${acc[0].id}::uuid AND "usedAt" IS NULL AND "expiresAt" > now() ORDER BY "createdAt" DESC LIMIT 1`);
    const r = rs[0];
    if (!r || r.attempts >= 5) throw new BadRequestException('Código inválido ou expirado.');
    if (r.h !== sha((code ?? '').trim())) {
      await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_password_resets')} SET attempts = attempts + 1 WHERE id = ${r.id}::uuid`);
      throw new BadRequestException('Código inválido ou expirado.');
    }
    // Conta com 2FA: o código de recuperação não chega — pede também o da verificação em 2 passos.
    await this.twoFactor.gate(TwoFactorService.kwanza(acc[0].id), 'RESET', twoFaCode, twoFaResend);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_password_resets')} SET "usedAt" = now() WHERE id = ${r.id}::uuid`);
    // Recuperar a senha corta TODAS as sessões abertas (ex.: telemóvel perdido).
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_associates')} SET "passwordHash" = ${await argon2.hash(password)}, "sessionVersion" = "sessionVersion" + 1, "mustChangePassword" = FALSE, "updatedAt" = now() WHERE id = ${acc[0].id}::uuid`);
    return { ok: true as const };
  }

  /* ═══════════════ mercado ═══════════════ */
  /**
   * Produtos do marketplace. Os associados (com sessão) veem todos para se afiliarem;
   * os clientes sem sessão de associado só veem os produtos que já têm um associado aprovado.
   */
  /* ── tempo real ──
   * O marketplace lê um retrato (kwanza_listings) dos produtos de cada empresa. Antes de o
   * servir, volta a copiar preços, stock, nomes e imagens das empresas cujo retrato tem mais
   * de FRESH_MS — sem ninguém ter de carregar em "Atualizar". Um só refrescamento de cada vez. */
  private static readonly FRESH_MS = 8_000;
  private readonly syncedAt = new Map<string, number>();
  private refreshing: Promise<void> | null = null;
  private refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const ids = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT DISTINCT "companyId"::text AS id FROM ${T('kwanza_listings')} WHERE active = TRUE`);
      await Promise.all(ids.map(async ({ id }) => {
        if (Date.now() - (this.syncedAt.get(id) ?? 0) < KwanzaService.FRESH_MS) return;
        this.syncedAt.set(id, Date.now());
        await this.syncCompany(id).catch((e) => { this.syncedAt.delete(id); this.log.warn(`marketplace: sincronização falhou (${(e as Error).message.slice(0, 200)})`); });
      }));
    })().catch(() => undefined).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  /**
   * Responde JÁ com o retrato guardado e atualiza-o em segundo plano. Antes, cada pedido
   * esperava que o retrato de TODAS as empresas fosse recopiado produto a produto; com o
   * servidor longe da base de dados isso passava dos 30 s e a loja mostrava «Ainda sem
   * produtos» (2026-11-29). Só espera quando ainda não há retrato nenhum.
   */
  private async refreshSoon(): Promise<void> {
    const any = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM ${T('kwanza_listings')} WHERE active = TRUE LIMIT 1) x`).catch(() => [{ n: 0 }]);
    const p = this.refresh();
    if (!any[0]?.n) await p;
  }

  /** Um produto aberto pela ligação de um associado (ou sem associado): para o cliente sem conta. */
  async listing(companyCode: string, productCode: string, associateCode?: string) {
    await this.refreshSoon();
    if (associateCode && /^[A-Za-z0-9]{6}$/.test(associateCode)) {
      const p = await this.posts({ companyCode, productCode, associateCode });
      if (p[0]) return p[0];
    }
    const all = await this.market(true);
    const l = all.find((x) => x.companyCode === companyCode && x.productCode === productCode);
    if (!l) throw new NotFoundException('Produto indisponível no marketplace.');
    // Ligação de um associado ainda sem afiliação (produto aberto): o mesmo preço que o checkout vai cobrar.
    const mk = associateCode ? (await this.markupsForCompany(companyCode, associateCode))[productCode] ?? 0 : 0;
    if (!mk) return l;
    const price = salePrice(l.grossPrice, mk);
    return { ...l, grossPrice: price, basePrice: l.grossPrice, listPrice: l.listPrice != null && l.listPrice > price ? l.listPrice : null };
  }

  async market(forAssociate = false) {
    await this.refreshSoon();
    if (!forAssociate) return this.posts();
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT "companyCode", "companyName", "productCode", name, description, "imageUrl", gallery, category, "grossPrice", "listPrice", "inStock", "stockQty",
             "commissionPct", affiliation, "allowMarkup", "maxMarkupPct", materials, views, sold,
             (SELECT COUNT(*) FROM ${T('kwanza_affiliations')} f WHERE f."companyId" = l."companyId" AND f."productCode" = l."productCode" AND f.status = 'APPROVED') AS associates
      FROM ${T('kwanza_listings')} l
      WHERE active = TRUE AND EXISTS (SELECT 1 FROM nexus_public.companies c WHERE c.id = l."companyId" AND c.status = 'ACTIVE')
      ORDER BY sold DESC, views DESC LIMIT 20000`);
    return rows.map((r) => ({
      companyCode: r.companyCode, companyName: r.companyName, productCode: r.productCode, name: r.name, description: r.description,
      imageUrl: r.imageUrl, gallery: Array.isArray(r.gallery) ? r.gallery : [], category: r.category, grossPrice: num(r.grossPrice),
      listPrice: r.listPrice == null ? null : num(r.listPrice), inStock: !!r.inStock, stockQty: shownQty(r.stockQty), commissionPct: num(r.commissionPct),
      affiliation: r.affiliation, allowMarkup: !!r.allowMarkup, maxMarkupPct: r.maxMarkupPct == null ? null : num(r.maxMarkupPct),
      materials: Array.isArray(r.materials) ? r.materials : [], views: num(r.views), sold: num(r.sold), associates: num(r.associates),
    }));
  }

  /**
   * Publicações dos associados (o que o cliente normal vê e compra): o preço é o do associado
   * (nunca abaixo do da empresa), com as suas imagens, vídeo e texto. A compra leva o código
   * do associado, por isso a comissão e a diferença do preço ficam atribuídas automaticamente.
   */
  async posts(only?: { companyCode: string; productCode: string; associateCode: string }) {
    // `only`: a ligação de UM associado para um produto (mesmo sem publicação) — o cliente
    // que a abre vê o produto ao preço desse associado e a compra fica atribuída.
    const filter = only
      ? Prisma.sql`f.status = 'APPROVED' AND l."companyCode" = ${only.companyCode} AND l."productCode" = ${only.productCode} AND a.code = ${only.associateCode.toUpperCase()}`
      : Prisma.sql`f.status = 'APPROVED' AND f.published = TRUE AND NOT f."companyHidden"`;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT f.id AS "postId", f."markupPct", f."postImages", f."companyImages", f."postVideo", f."postCaption", f."publishedAt",
             a.code AS "aCode", a.name AS "aName", a."photoUrl" AS "aPhoto",
             l."companyCode", l."companyName", l."productCode", l.name, l.description, l."imageUrl", l.gallery, l.category, l."grossPrice", l."listPrice", l."inStock", l."stockQty",
             COALESCE(f."commissionPct", l."commissionPct") AS "commissionPct", l.affiliation, l."allowMarkup", l."maxMarkupPct", l.materials, l.views, l.sold
      FROM ${T('kwanza_affiliations')} f
      JOIN ${T('kwanza_associates')} a ON a.id = f."associateId" AND a.status = 'ACTIVE'
      JOIN ${T('kwanza_listings')} l ON l."companyId" = f."companyId" AND l."productCode" = f."productCode" AND l.active = TRUE
      WHERE ${filter}
        AND EXISTS (SELECT 1 FROM nexus_public.companies c WHERE c.id = l."companyId" AND c.status = 'ACTIVE')
      ORDER BY f."publishedAt" DESC NULLS LAST LIMIT 20000`);
    return rows.map((r) => {
      const base = num(r.grossPrice);
      const price = salePrice(base, totalMarkup(num(r.commissionPct), ownMarkup(!!r.allowMarkup, r.markupPct == null ? null : num(r.markupPct), r.maxMarkupPct == null ? null : num(r.maxMarkupPct))));
      // Imagens do associado + as que a empresa juntou (mesma ordem que kwanza-media serve).
      const gallery = Array.isArray(r.gallery) ? (r.gallery as string[]) : [];
      // Associado + imagens juntadas pela empresa + as imagens ATUAIS do produto (sempre em
      // sincronia com o que a empresa muda). Mesma ordem que kwanza-media serve.
      const imgs = [...new Set([
        ...(Array.isArray(r.postImages) ? r.postImages : []), ...(Array.isArray(r.companyImages) ? r.companyImages : []),
        ...(typeof r.imageUrl === 'string' && r.imageUrl ? [r.imageUrl] : []), ...gallery,
      ].filter((x): x is string => typeof x === 'string' && !!x))];
      return {
        postId: r.postId, companyCode: r.companyCode, companyName: r.companyName, productCode: r.productCode, name: r.name, description: r.description,
        // Publicação do associado: as imagens dele são as fotos do produto (a primeira é a principal).
        // As fotos da empresa só aparecem quando o associado publicou sem nenhuma imagem.
        imageUrl: imgs.length ? imgs[0] : (r.imageUrl as string | null) ?? null, gallery: imgs.length ? imgs.slice(1) : gallery, postImages: imgs,
        category: r.category, grossPrice: price, basePrice: base,
        // Promoção da empresa continua visível ao cliente (preço antigo só se for maior que o do associado).
        listPrice: r.listPrice != null && num(r.listPrice) > price ? num(r.listPrice) : null, inStock: !!r.inStock, stockQty: shownQty(r.stockQty),
        commissionPct: num(r.commissionPct), affiliation: r.affiliation, allowMarkup: !!r.allowMarkup, maxMarkupPct: r.maxMarkupPct == null ? null : num(r.maxMarkupPct),
        materials: [], views: num(r.views), sold: num(r.sold), associates: 1,
        associate: { code: r.aCode, name: r.aName, photoUrl: r.aPhoto ?? null },
        videoUrl: r.postVideo ?? null, caption: r.postCaption ?? null, publishedAt: r.publishedAt ? (r.publishedAt as Date).toISOString() : null,
      };
    });
  }

  /**
   * O associado publica o produto: o seu preço (≥ preço da empresa e ≤ limite que a empresa
   * definir), imagens publicitárias, vídeo e texto. Só com a afiliação aprovada.
   */
  async savePost(a: AssociateRow, companyCode: string, productCode: string, d: { price?: number | null; images?: string[]; videoUrl?: string | null; caption?: string | null; published: boolean }) {
    const l = await this.prisma.$queryRaw<{ companyId: string; grossPrice: unknown; allowMarkup: boolean; maxMarkupPct: unknown; pct: unknown }[]>(Prisma.sql`
      SELECT "companyId", "grossPrice", "allowMarkup", "maxMarkupPct",
        COALESCE((SELECT f."commissionPct" FROM ${T('kwanza_affiliations')} f WHERE f."associateId" = ${a.id}::uuid AND f."companyId" = l."companyId" AND f."productCode" = l."productCode"), l."commissionPct") AS pct
      FROM ${T('kwanza_listings')} l WHERE "companyCode" = ${companyCode} AND "productCode" = ${productCode} AND active = TRUE`);
    if (!l[0]) throw new NotFoundException('Produto indisponível no marketplace.');
    // O preço mínimo é o da empresa AGORA (não o do último retrato).
    await this.syncCompany(l[0].companyId).catch(() => undefined);
    const fresh = await this.prisma.$queryRaw<{ grossPrice: unknown }[]>(Prisma.sql`SELECT "grossPrice" FROM ${T('kwanza_listings')} WHERE "companyCode" = ${companyCode} AND "productCode" = ${productCode} AND active = TRUE`);
    if (!fresh[0]) throw new NotFoundException('Produto indisponível no marketplace.');
    l[0].grossPrice = fresh[0].grossPrice;
    const base = num(l[0].grossPrice);
    const max = l[0].maxMarkupPct == null ? 100 : num(l[0].maxMarkupPct);
    let mk: number | null = null;
    if (d.price != null && d.price > 0) {
      const price = r2(d.price);
      // O mínimo é o preço da empresa com a comissão; acima disso é a margem própria. Um preço entre os
      // dois (apps ainda por atualizar enviam o da empresa) passa ao mínimo, sem erro.
      const pct = num(l[0].pct);
      const floor = salePrice(base, totalMarkup(pct, 0));
      if (price < base) throw new BadRequestException(`O preço não pode ser abaixo de ${floor.toLocaleString('pt-PT')} Kz (preço da empresa com a comissão).`);
      if (price > floor) {
        if (!l[0].allowMarkup) throw new BadRequestException('Esta empresa não permite preço próprio neste produto.');
        mk = r2((price / base - 1) * 100 - pct);
        if (mk > max) throw new BadRequestException(`O preço máximo permitido é ${salePrice(base, totalMarkup(pct, max)).toLocaleString('pt-PT')} Kz.`);
        if (mk <= 0) mk = null;
      }
    }
    const images = (d.images ?? []).filter((x) => typeof x === 'string' && (/^https:\/\//i.test(x) || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(x)));
    if (images.length > 6) throw new BadRequestException('Máximo de 6 imagens.');
    if (images.some((x) => x.length > 1_200_000)) throw new BadRequestException('Cada imagem pode ter até ~900 KB.');
    const video = (d.videoUrl ?? '').trim();
    if (video && (!/^https:\/\/\S+$/i.test(video) || video.length > 500)) throw new BadRequestException('Indique uma ligação https válida para o vídeo.');
    const caption = (d.caption ?? '').trim().slice(0, 600) || null;
    if (d.published) {
      const h = await this.prisma.$queryRaw<{ h: boolean }[]>(Prisma.sql`SELECT "companyHidden" AS h FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${l[0].companyId}::uuid AND "productCode" = ${productCode}`);
      if (h[0]?.h) throw new BadRequestException('A empresa tirou esta publicação do marketplace. Fale com a empresa para a voltar a mostrar.');
    }
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_affiliations')} SET "markupPct" = ${mk}, "postImages" = ${JSON.stringify(images)}::jsonb, "postVideo" = ${video || null}, "postCaption" = ${caption},
        published = ${!!d.published} AND NOT "companyHidden", "publishedAt" = CASE WHEN ${!!d.published} AND NOT "companyHidden" THEN COALESCE("publishedAt", now()) ELSE NULL END, "updatedAt" = now()
      WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${l[0].companyId}::uuid AND "productCode" = ${productCode} AND status = 'APPROVED'`);
    if (!n) throw new BadRequestException('A afiliação a este produto ainda não foi aprovada.');
    return { ok: true as const, price: r2(base * (1 + (mk ?? 0) / 100)), published: !!d.published };
  }

  async view(companyCode: string, productCode: string) {
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_listings')} SET views = views + 1 WHERE "companyCode" = ${companyCode} AND "productCode" = ${productCode}`);
    const c = await this.prisma.company.findUnique({ where: { code: companyCode } });
    if (c) await this.storefront.countView(c.schemaName, productCode).catch(() => undefined);
    return { ok: true as const };
  }

  private async listingOf(companyCode: string, productCode: string) {
    const r = await this.prisma.$queryRaw<{ companyId: string; affiliation: string; allowMarkup: boolean; maxMarkupPct: unknown; commissionPct: unknown }[]>(Prisma.sql`
      SELECT "companyId", affiliation, "allowMarkup", "maxMarkupPct", "commissionPct" FROM ${T('kwanza_listings')}
      WHERE "companyCode" = ${companyCode} AND "productCode" = ${productCode} AND active = TRUE`);
    if (!r[0]) throw new NotFoundException('Produto indisponível no marketplace.');
    return r[0];
  }

  /* ═══════════════ afiliações (associar-me / pedidos) ═══════════════ */
  async affiliate(a: AssociateRow, companyCode: string, productCode: string, note?: string) {
    const l = await this.listingOf(companyCode, productCode);
    // Associado criado pela própria empresa: já é «da casa», aprovado sem esperar.
    const own = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_associates')} WHERE id = ${a.id}::uuid AND "addedByCompanyId" = ${l.companyId}::uuid`);
    const status = l.affiliation === 'RESTRICTED' && !own.length ? 'PENDING' : 'APPROVED';
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_affiliations')} (id, "associateId", "companyId", "productCode", status, note, "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), ${a.id}::uuid, ${l.companyId}::uuid, ${productCode}, ${status}, ${(note ?? '').slice(0, 300) || null}, now(), now())
      ON CONFLICT ("associateId", "companyId", "productCode") DO UPDATE SET
        status = CASE WHEN ${T('kwanza_affiliations')}.status = 'APPROVED' THEN 'APPROVED' ELSE EXCLUDED.status END,
        note = COALESCE(EXCLUDED.note, ${T('kwanza_affiliations')}.note), "updatedAt" = now()`);
    if (status === 'PENDING') await this.notifyCompany(l.companyId, { kind: 'KWANZA_REQUEST', title: `Pedido de afiliação de ${a.name}`, body: `Produto ${productCode}${note ? ` — “${note.slice(0, 120)}”` : ''}`, section: 'kwanza', ref: 'requests' });
    return { status };
  }

  async setMarkup(a: AssociateRow, companyCode: string, productCode: string, markupPct: number | null) {
    const l = await this.listingOf(companyCode, productCode);
    if (!l.allowMarkup) throw new BadRequestException('Esta empresa não permite preço próprio neste produto.');
    const max = l.maxMarkupPct == null ? 100 : num(l.maxMarkupPct);
    // Entre o preço da empresa (0%) e o máximo que a empresa definiu — nunca abaixo, nunca acima.
    if (markupPct != null && markupPct < 0) throw new BadRequestException('O preço não pode ser abaixo do preço da empresa.');
    if (markupPct != null && r2(markupPct) > max) throw new BadRequestException(`O máximo que esta empresa permite é +${max}%.`);
    const m = markupPct == null || markupPct <= 0 ? null : r2(markupPct);
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_affiliations')} SET "markupPct" = ${m}, "updatedAt" = now()
      WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${l.companyId}::uuid AND "productCode" = ${productCode} AND status = 'APPROVED'`);
    if (!n) throw new BadRequestException('Associe-se primeiro a este produto.');
    return { markupPct: m };
  }

  async myAffiliations(a: AssociateRow) {
    await this.refreshSoon();
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT f.id, f.status, f."productCode", f."commissionPct" AS "ownPct", f."markupPct", f.note, f.published, f."postImages", f."companyImages", f."postVideo", f."postCaption",
             l."companyCode", l."companyName", l.name, l."imageUrl", l.gallery,
             l."grossPrice", l."commissionPct", l.affiliation, l."allowMarkup", l."maxMarkupPct"
      FROM ${T('kwanza_affiliations')} f JOIN ${T('kwanza_listings')} l ON l."companyId" = f."companyId" AND l."productCode" = f."productCode"
      WHERE f."associateId" = ${a.id}::uuid ORDER BY f."updatedAt" DESC`);
    return rows.map((r) => {
      const own = urlList(r.postImages);
      // Imagens da empresa (as que juntou à publicação + as do produto): ficam SEMPRE, mesmo quando
      // o associado junta as suas — o cliente vê primeiro as do associado e depois estas.
      const company = [...new Set([...urlList(r.companyImages), ...urlList([r.imageUrl]), ...urlList(r.gallery)])].filter((x) => !own.includes(x));
      return {
      id: r.id, status: r.status, companyCode: r.companyCode, companyName: r.companyName, productCode: r.productCode, name: r.name,
      imageUrl: own[0] ?? company[0] ?? null, companyImages: company,
      grossPrice: num(r.grossPrice), commissionPct: r.ownPct == null ? num(r.commissionPct) : num(r.ownPct), negotiated: r.ownPct != null,
      markupPct: r.markupPct == null ? null : num(r.markupPct), affiliation: r.affiliation, allowMarkup: !!r.allowMarkup,
      maxMarkupPct: r.maxMarkupPct == null ? null : num(r.maxMarkupPct),
      published: !!r.published, postImages: own, postVideo: r.postVideo ?? null, postCaption: r.postCaption ?? null,
      price: salePrice(num(r.grossPrice), totalMarkup(r.ownPct == null ? num(r.commissionPct) : num(r.ownPct), ownMarkup(!!r.allowMarkup, r.markupPct == null ? null : num(r.markupPct), r.maxMarkupPct == null ? null : num(r.maxMarkupPct)))),
      };
    });
  }

  /** Acréscimos por empresa (para uma partilha com produtos de várias lojas). */
  async markupsByCompany(companyCodes: string[], rawCode: string): Promise<Array<[string, Record<string, number>]>> {
    return Promise.all([...new Set(companyCodes)].map(async (c) => [c, await this.markupsForCompany(c, rawCode).catch(() => ({}))] as [string, Record<string, number>]));
  }
  private async markupsForCompany(companyCode: string, rawCode: string): Promise<Record<string, number>> {
    const c = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "companyId" AS id FROM ${T('kwanza_listings')} WHERE "companyCode" = ${companyCode} LIMIT 1`);
    return c[0] ? this.markupsFor(c[0].id, rawCode) : {};
  }

  /**
   * Acréscimo de cada produto quando a compra vem por este associado: comissão + margem própria,
   * em % sobre o preço da empresa ({ códigoProduto: % }). Produtos abertos contam só com a ligação.
   */
  async markupsFor(companyId: string, rawCode: string | undefined): Promise<Record<string, number>> {
    const code = (rawCode ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return {};
    const rows = await this.prisma.$queryRaw<{ p: string; pct: unknown; allow: boolean; mk: unknown; max: unknown }[]>(Prisma.sql`
      SELECT l."productCode" AS p, COALESCE(f."commissionPct", l."commissionPct") AS pct, l."allowMarkup" AS allow,
             CASE WHEN f.status = 'APPROVED' THEN f."markupPct" END AS mk, l."maxMarkupPct" AS max
      FROM ${T('kwanza_listings')} l
      JOIN ${T('kwanza_associates')} a ON a.code = ${code} AND a.status = 'ACTIVE'
      LEFT JOIN ${T('kwanza_affiliations')} f ON f."associateId" = a.id AND f."companyId" = l."companyId" AND f."productCode" = l."productCode"
      WHERE l."companyId" = ${companyId}::uuid AND l.active = TRUE
        AND (f.status = 'APPROVED' OR (l.affiliation <> 'RESTRICTED' AND f.status IS DISTINCT FROM 'REJECTED'))`);
    const out: Record<string, number> = {};
    for (const r of rows) {
      const pct = num(r.pct);
      // Sem comissão não há venda de associado: fica o preço da empresa.
      if (pct > 0) out[r.p] = totalMarkup(pct, ownMarkup(!!r.allow, r.mk == null ? null : num(r.mk), r.max == null ? null : num(r.max)));
    }
    return out;
  }

  /* ═══════════════ atribuição na encomenda (chamada pelo checkout de cada loja) ═══════════════ */
  async attribute(tenant: { companyId: string; schema: string }, companyCode: string, orderId: string, rawCode: string | undefined, buyerEmail: string | null, markups: Record<string, number> = {}) {
    const code = (rawCode ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return;
    // Código de um associado da própria loja: já tratado pelo programa da loja (sem comissão a dobrar).
    const local = await this.prisma.runInTenant(tenant.schema, (tx) => tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM customers WHERE affiliate_code = ${code} LIMIT 1`)).catch(() => []);
    if (local.length) return;
    const as = await this.prisma.$queryRaw<{ id: string; email: string | null; status: string }[]>(Prisma.sql`SELECT id, email, status FROM ${T('kwanza_associates')} WHERE code = ${code}`);
    const a = as[0];
    if (!a || a.status !== 'ACTIVE') return;
    if (buyerEmail && a.email && buyerEmail.toLowerCase() === a.email) return; // sem comissão das próprias compras
    const items = await this.prisma.runInTenant(tenant.schema, (tx) => tx.$queryRaw<{ code: string; name: string; q: unknown; g: unknown; n: string }[]>(Prisma.sql`
      SELECT wi.product_code AS code, wi.description AS name, wi.quantity AS q, wi.gross_amount AS g, wo.order_number AS n
      FROM web_order_items wi JOIN web_orders wo ON wo.id = wi.order_id WHERE wi.order_id = ${orderId}::uuid`));
    let any = false;
    for (const it of items) {
      const ls = await this.prisma.$queryRaw<{ pct: unknown; aff: string }[]>(Prisma.sql`
        SELECT "commissionPct" AS pct, affiliation AS aff FROM ${T('kwanza_listings')} WHERE "companyId" = ${tenant.companyId}::uuid AND "productCode" = ${it.code} AND active = TRUE`);
      const l = ls[0];
      if (!l) continue;
      const fs = await this.prisma.$queryRaw<{ status: string; pct: unknown; mk: unknown }[]>(Prisma.sql`
        SELECT status, "commissionPct" AS pct, "markupPct" AS mk FROM ${T('kwanza_affiliations')}
        WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${tenant.companyId}::uuid AND "productCode" = ${it.code}`);
      const f = fs[0];
      // Restrita: só com afiliação aprovada pela empresa. Aberta: basta a ligação.
      if (l.aff === 'RESTRICTED' && f?.status !== 'APPROVED') continue;
      if (f && f.status === 'REJECTED') continue;
      const pct = f?.pct == null ? num(l.pct) : num(f.pct);
      if (pct <= 0) continue;
      // A linha já vem com o acréscimo (comissão + margem): a empresa fica com o preço dela por inteiro.
      const { base, amount, markupAmount } = splitLine(num(it.g), pct, markups[it.code] ?? 0);
      const isNew = await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO ${T('kwanza_commissions')} (id, "associateId", "companyId", "companyCode", "orderId", "orderNumber", "productCode", "productName", quantity, "baseAmount", percent, amount, "markupAmount", "createdAt")
        VALUES (gen_random_uuid(), ${a.id}::uuid, ${tenant.companyId}::uuid, ${companyCode}, ${orderId}::uuid, ${it.n}, ${it.code}, ${it.name}, ${num(it.q)}, ${base}, ${pct}, ${amount}, ${markupAmount}, now())
        ON CONFLICT ("companyId", "orderId", "productCode") DO NOTHING`);
      if (isNew) await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_listings')} SET sold = sold + ${Math.max(1, Math.round(num(it.q)))} WHERE "companyId" = ${tenant.companyId}::uuid AND "productCode" = ${it.code}`);
      any = true;
    }
    if (any) await this.notifyAssociate(a.id, { kind: 'SALE', title: 'Nova venda pela tua ligação', body: `Encomenda ${items[0]?.n ?? ''} — a comissão fica disponível quando a loja a marcar como vendida.`, link: '#/vendas' });
    if (any) await this.prisma.runInTenant(tenant.schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE web_orders SET affiliate_code = ${code} WHERE id = ${orderId}::uuid AND affiliate_code IS NULL`)).catch(() => undefined);
  }

  /* ═══════════════ painel do associado (todas as empresas) ═══════════════ */
  async dashboard(a: AssociateRow) {
    // Os saldos somam TODAS as vendas e TODOS os saques. Com limite, a partir de 1000 vendas o saldo
    // encolhia e a partir de 300 saques os mais antigos voltavam a contar como dinheiro por levantar.
    // Só a lista devolvida ao ecrã é cortada.
    const cs = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT k."companyId", k."companyCode", c.name AS "companyName", c."schemaName", k."orderId", k."orderNumber", k."productName", k.quantity, k.amount, k."createdAt"
      FROM ${T('kwanza_commissions')} k JOIN nexus_public.companies c ON c.id = k."companyId"
      WHERE k."associateId" = ${a.id}::uuid ORDER BY k."createdAt" DESC`);
    // Estado de cada encomenda lido na loja da empresa (fonte de verdade).
    const bySchema = new Map<string, string[]>();
    for (const c of cs) { const s = String(c.schemaName); bySchema.set(s, [...(bySchema.get(s) ?? []), String(c.orderId)]); }
    const status = new Map<string, string>();
    const detail = new Map<string, { claimed: boolean; at: Date }>();
    for (const [schema, ids] of bySchema) {
      const rows = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; status: string; claimed: boolean; upd: Date }[]>(Prisma.sql`SELECT w.id::text, w.status, (w.payment_claimed_at IS NOT NULL OR EXISTS (SELECT 1 FROM payment_proofs pp WHERE pp.order_id = w.id AND pp.status = 'PENDING')) AS claimed, w.updated_at AS upd FROM web_orders w WHERE w.id = ANY(${ids}::uuid[])`)).catch(() => []);
      for (const r of rows) { status.set(r.id, r.status); detail.set(r.id, { claimed: r.claimed, at: r.upd }); }
    }
    const wd = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT w.id, w."companyId", c.code AS "companyCode", c.name AS "companyName", w.amount, w.method, w.details, w.status, w.note, w."proofUrl", w."createdAt",
             w."dueAt", w.escalation, w."extendedUntil", w."complainedAt", w."refundRef", w."decidedAt", w."postponedAt"
      FROM ${T('kwanza_withdrawals')} w JOIN nexus_public.companies c ON c.id = w."companyId" WHERE w."associateId" = ${a.id}::uuid ORDER BY w."createdAt" DESC`);
    const perCompany = new Map<string, { companyId: string; companyCode: string; companyName: string; pending: number; available: number; withdrawn: number; requested: number; balance: number }>();
    const company = (id: string, code: string, name: string) => {
      if (!perCompany.has(id)) perCompany.set(id, { companyId: id, companyCode: code, companyName: name, pending: 0, available: 0, withdrawn: 0, requested: 0, balance: 0 });
      return perCompany.get(id)!;
    };
    const sales = cs.map((c) => {
      const st = status.get(String(c.orderId)) ?? 'PENDING';
      const state = SOLD_STATUSES.includes(st) ? 'AVAILABLE' : st === 'CANCELLED' ? 'CANCELLED' : 'PENDING';
      const pc = company(String(c.companyId), String(c.companyCode), String(c.companyName));
      if (state === 'PENDING') pc.pending += num(c.amount);
      if (state === 'AVAILABLE') pc.available += num(c.amount);
      return { companyCode: c.companyCode, companyName: c.companyName, orderNumber: c.orderNumber, product: c.productName, quantity: num(c.quantity), amount: num(c.amount), date: (c.createdAt as Date).toISOString(), state,
        // Estado da encomenda na empresa, para o associado acompanhar passo a passo.
        orderStatus: st, paymentClaimed: detail.get(String(c.orderId))?.claimed ?? false, updatedAt: (detail.get(String(c.orderId))?.at ?? (c.createdAt as Date)).toISOString() };
    });
    for (const w of wd) {
      const pc = company(String(w.companyId), String(w.companyCode), String(w.companyName));
      if (w.status === 'PAID' || w.status === 'REFUNDED') pc.withdrawn += num(w.amount);
      if (w.status === 'REQUESTED') pc.requested += num(w.amount);
    }
    // Bancos de cada empresa (o associado recebe na hora com conta no mesmo banco).
    const bankRows = perCompany.size ? await this.prisma.$queryRaw<{ id: string; banks: unknown }[]>(Prisma.sql`SELECT "companyId"::text AS id, banks FROM ${T('kwanza_policies')} WHERE "companyId" = ANY(${[...perCompany.keys()]}::uuid[])`).catch(() => []) : [];
    const banksOf = new Map(bankRows.map((b) => [b.id, Array.isArray(b.banks) ? (b.banks as unknown[]).map(String) : []]));
    const companies = [...perCompany.values()].map((p) => ({ ...p, banks: banksOf.get(p.companyId) ?? [], pending: r2(p.pending), available: r2(p.available), withdrawn: r2(p.withdrawn), requested: r2(p.requested), balance: r2(Math.max(0, p.available - p.withdrawn - p.requested)) }));
    // Saldo congelado pela empresa (reclamações em análise, fraude…): o saque fica bloqueado.
    const fz = await this.prisma.$queryRaw<{ code: string; reason: string }[]>(Prisma.sql`SELECT c.code, f.reason FROM ${T('kwanza_freezes')} f JOIN nexus_public.companies c ON c.id = f."companyId" WHERE f."associateId" = ${a.id}::uuid`);
    const frozen: Record<string, string> = Object.fromEntries(fz.map((r) => [r.code, r.reason]));
    const tot = (k: 'pending' | 'available' | 'withdrawn' | 'requested' | 'balance') => r2(companies.reduce((s, p) => s + p[k], 0));
    return {
      code: a.code, pending: tot('pending'), available: tot('available'), withdrawn: tot('withdrawn'), requested: tot('requested'), balance: tot('balance'),
      companies, sales: sales.slice(0, 1000), frozen,
      withdrawals: wd.slice(0, 300).map((w) => ({
        id: w.id, companyCode: w.companyCode, companyName: w.companyName, amount: num(w.amount), method: w.method, details: w.details, status: w.status, note: w.note, proofUrl: w.proofUrl,
        date: (w.createdAt as Date).toISOString(), dueAt: ((w.dueAt as Date | null) ?? withdrawalDue(w.createdAt as Date)).toISOString(), escalation: (w.escalation as string | null) ?? null,
        extendedUntil: w.extendedUntil ? (w.extendedUntil as Date).toISOString() : null, complainedAt: w.complainedAt ? (w.complainedAt as Date).toISOString() : null,
        refundRef: (w.refundRef as string | null) ?? null, decidedAt: w.decidedAt ? (w.decidedAt as Date).toISOString() : null,
        postponedAt: w.postponedAt ? (w.postponedAt as Date).toISOString() : null,
      })),
    };
  }

  /* ═══════════════ contas para saque e saques (pagos por cada empresa) ═══════════════ */
  async accounts(a: AssociateRow) {
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`SELECT id, method, bank, holder, details, "createdAt" FROM ${T('kwanza_payout_accounts')} WHERE "associateId" = ${a.id}::uuid ORDER BY "createdAt"`);
    return rows.map((r) => ({ id: r.id, method: r.method, bank: r.bank, holder: r.holder, details: r.details, createdAt: (r.createdAt as Date).toISOString() }));
  }
  async addAccount(a: AssociateRow, p: { method: string; bank?: string; holder: string; details: string }) {
    const method = (p.method ?? '').trim().slice(0, 40); const holder = (p.holder ?? '').trim().slice(0, 120); const details = (p.details ?? '').trim().slice(0, 60);
    if (!method || holder.length < 3 || details.length < 6) throw new BadRequestException('Preencha o titular e o número da conta.');
    // Um pedido de cada vez por associado: em simultâneo liam a mesma contagem e passavam das 3 (QA-026).
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`kw_acc:${a.id}`}))`);
      const n = await tx.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n FROM ${T('kwanza_payout_accounts')} WHERE "associateId" = ${a.id}::uuid`);
      if (Number(n[0]?.n ?? 0) >= 3) throw new BadRequestException('Pode ter no máximo 3 contas.');
      await tx.$executeRaw(Prisma.sql`INSERT INTO ${T('kwanza_payout_accounts')} (id, "associateId", method, bank, holder, details, "createdAt") VALUES (gen_random_uuid(), ${a.id}::uuid, ${method}, ${(p.bank ?? '').trim().slice(0, 60) || null}, ${holder}, ${details}, now())`);
    });
    return { ok: true as const };
  }
  async removeAccount(a: AssociateRow, id: string) {
    const n = await this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_payout_accounts')} WHERE id = ${id}::uuid AND "associateId" = ${a.id}::uuid`);
    if (!n) throw new NotFoundException('Conta não encontrada.');
    return { ok: true as const };
  }
  async withdraw(a: AssociateRow, companyCode: string, amount: number, accountId: string, twoFaCode?: string, twoFaResend = false) {
    const v = r2(amount);
    if (!(v > 0)) throw new BadRequestException('Indique o valor do saque.');
    // Com a verificação em 2 passos ligada, o saque só segue com o código (e-mail/WhatsApp).
    await this.twoFactor.gate(TwoFactorService.kwanza(a.id), 'WITHDRAW', twoFaCode, twoFaResend);
    const rulesNow = await this.rules.get();
    // Um pedido de cada vez por associado: sem isto, vários pedidos simultâneos liam o
    // mesmo saldo e eram todos aceites (pedia-se 3× o saldo). O lock é da transação e
    // só se solta depois de o pedido ficar gravado; um segundo pedido em paralelo não
    // espera (não prende ligações do pool) — é recusado e o associado tenta de novo.
    // O saldo é lido ANTES de abrir a transação: lá dentro ocupava uma ligação à espera de outra e,
    // com o servidor cheio, o pedido ficava 20 s parado e falhava. Dentro da transação, já com o
    // lock, confirma-se que nenhum saque entrou ou mudou entretanto.
    const snapshot = Prisma.sql`SELECT count(*)::int AS n, coalesce(sum(amount), 0)::float8 AS v, coalesce(string_agg(status, ',' ORDER BY id), '') AS s
      FROM ${T('kwanza_withdrawals')} WHERE "associateId" = ${a.id}::uuid`;
    type Snap = { n: number; v: number; s: string };
    const before = (await this.prisma.$queryRaw<Snap[]>(snapshot))[0];
    const d = await this.dashboard(a);
    const acc = (await this.accounts(a)).find((x) => x.id === accountId);
    const res = await this.prisma.$transaction(async (tx) => {
      const lock = await tx.$queryRaw<{ ok: boolean }[]>(Prisma.sql`SELECT pg_try_advisory_xact_lock(hashtext(${`kwanza_wd:${a.id}`})) AS ok`);
      if (!lock[0]?.ok) throw new BadRequestException('Já há um pedido de saque a ser processado. Tente de novo dentro de instantes.');
      const now = (await tx.$queryRaw<Snap[]>(snapshot))[0];
      if (now.n !== before.n || now.v !== before.v || now.s !== before.s) throw new BadRequestException('O seu saldo mudou agora mesmo. Confirme o valor e tente de novo.');
      const pc = d.companies.find((c) => c.companyCode === companyCode);
      if (d.frozen[companyCode] !== undefined) throw new BadRequestException(`O seu saldo nesta empresa está congelado: ${d.frozen[companyCode]}`);
      if (!pc || v > pc.balance) throw new BadRequestException('O valor é maior do que o saldo disponível nesta empresa.');
      if (!acc) throw new BadRequestException('Escolha uma conta para receber.');
      const label = acc.method === 'Multicaixa Express' ? String(acc.method) : `${acc.method}${acc.bank ? ` · ${acc.bank}` : ''}`;
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO ${T('kwanza_withdrawals')} (id, "associateId", "companyId", amount, method, details, status, "createdAt", "dueAt")
        VALUES (gen_random_uuid(), ${a.id}::uuid, ${pc.companyId}::uuid, ${v}, ${label}, ${`${acc.details} · ${acc.holder}`}, 'REQUESTED', now(), ${withdrawalDue(new Date(), rulesNow)})`);
      return { pc, label };
    }, { timeout: 20_000 });
    const { pc, label } = res;
    const due = withdrawalDue(new Date(), await this.rules.get()).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    await this.notifyCompany(pc.companyId, { kind: 'KWANZA_WITHDRAWAL', title: `Pedido de saque de ${a.name}`, body: `${v.toLocaleString('pt-PT')} Kz · ${label} · pagar até ${due}`, section: 'kwanza', ref: 'withdrawals' });
    return { ok: true as const };
  }

  /* ═══════════════ painel da empresa (LPS Vendas → LPS Kwanza) ═══════════════ */
  async companyProducts(schema: string, q?: string) {
    const term = `%${(q ?? '').trim().toLowerCase()}%`;
    const rows = await this.prisma.runInTenant(schema, async (tx) => tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT p.id::text AS id, code, name, image_url, (p.unit_price > 0) AS priced, kwanza_published AS pub, affiliate_percent AS pct, affiliate_mode AS mode, allow_markup AS mk, max_markup_pct AS maxmk, affiliate_materials AS mats,
             ${STOCK}::float8 AS stock, (${await this.madeToOrder(tx)} OR ${await sellWithoutStock(tx)}) AS mto, ${await sellWithoutStock(tx)} AS nos
      FROM products p WHERE is_active = TRUE AND (lower(name) LIKE ${term} OR lower(code) LIKE ${term})
      ORDER BY kwanza_published DESC, name LIMIT 20000`)); // com 500, «Selecionar todos» deixava o resto por publicar, sem aviso
    return rows.map((r) => ({ id: r.id, stock: num(r.stock), canPublish: !!r.priced && (num(r.stock) > 0 || !!r.mto), noPrice: !r.priced, sellNoStock: !!r.nos, code: r.code, name: r.name, imageUrl: r.image_url, published: !!r.pub, percent: r.pct == null ? null : num(r.pct), mode: r.mode ?? 'OPEN', allowMarkup: !!r.mk, maxMarkupPct: r.maxmk == null ? null : num(r.maxmk), materials: Array.isArray(r.mats) ? r.mats : [] }));
  }

  /** Produto feito por encomenda (ficha técnica): vende-se sem stock próprio. */
  private async madeToOrder(tx: Prisma.TransactionClient): Promise<Prisma.Sql> {
    const reg = await tx.$queryRaw<{ r: string | null }[]>(Prisma.sql`SELECT to_regclass('product_recipes')::text AS r`);
    return reg[0]?.r ? Prisma.sql`EXISTS (SELECT 1 FROM product_recipes r WHERE r.product_id = p.id)` : Prisma.sql`FALSE`;
  }

  async saveCompanyProduct(tenant: { companyId: string; schema: string }, productCode: string, p: ListingInput) {
    if (p.published) await this.assertNotBanned(tenant.companyId);
    const pct = p.percent == null || p.percent <= 0 ? null : Math.min(90, r2(p.percent));
    if (p.published && !pct) throw new BadRequestException('Defina a % de comissão para publicar no LPS Kwanza.');
    if (p.published) {
      // Sem stock não se publica (o associado ia divulgar um produto que a empresa não tem).
      // …a não ser que a empresa venda sem stock (Configurações → Stock).
      const st = await this.prisma.runInTenant(tenant.schema, async (tx) => tx.$queryRaw<{ ok: boolean; priced: boolean }[]>(Prisma.sql`
        SELECT (${STOCK} > 0 OR ${await this.madeToOrder(tx)} OR ${await sellWithoutStock(tx)}) AS ok, p.unit_price > 0 AS priced FROM products p WHERE code = ${productCode}`));
      // Sem preço (0 Kz) o produto não aparece no marketplace nem na loja online: ficava «publicado» sem estar.
      if (st[0] && !st[0].priced) throw new BadRequestException('Produto sem preço: defina o preço antes de publicar no LPS Kwanza.');
      if (st[0] && !st[0].ok) throw new BadRequestException('Produto sem stock: adicione stock antes de publicar no LPS Kwanza.');
    }
    const mats = (p.materials ?? []).map((m) => String(m).trim()).filter((m) => /^https?:\/\//i.test(m)).slice(0, 10);
    const n = await this.prisma.runInTenant(tenant.schema, (tx) => tx.$executeRaw(Prisma.sql`
      UPDATE products SET kwanza_published = ${!!p.published}, show_online = (show_online OR ${!!p.published}), affiliate_percent = ${pct}, affiliate_mode = ${p.mode === 'RESTRICTED' ? 'RESTRICTED' : 'OPEN'},
        allow_markup = ${!!p.allowMarkup}, max_markup_pct = ${p.maxMarkupPct == null ? null : Math.min(100, r2(p.maxMarkupPct))}, affiliate_materials = ${JSON.stringify(mats)}::jsonb
      WHERE code = ${productCode}`));
    if (!n) throw new NotFoundException('Produto não encontrado.');
    this.storefront.forgetCatalog(tenant.schema);
    await this.syncCompany(tenant.companyId);
    return { ok: true as const };
  }

  /**
   * Configura VÁRIOS produtos de uma vez: os marcados (`codes`) ou todos os ativos (`all`,
   * opcionalmente só os que correspondem à pesquisa `q`). Só mexe nos campos enviados; os
   * outros ficam como estão em cada produto. Publicar exige comissão: os produtos sem % (e
   * sem % neste pedido) ficam de fora e são contados em `skipped`.
   */
  async saveCompanyProductsBulk(tenant: { companyId: string; schema: string }, p: { codes?: string[]; all?: boolean; q?: string; published?: boolean; percent?: number | null; mode?: 'OPEN' | 'RESTRICTED'; allowMarkup?: boolean; maxMarkupPct?: number | null }) {
    if (p.published) await this.assertNotBanned(tenant.companyId);
    const codes = [...new Set((p.codes ?? []).map((c) => String(c)))];
    if (!p.all && !codes.length) throw new BadRequestException('Escolha pelo menos um produto.');
    const sets: Prisma.Sql[] = [];
    const mto = await this.prisma.runInTenant(tenant.schema, async (tx) => Prisma.sql`(${await this.madeToOrder(tx)} OR ${await sellWithoutStock(tx)})`);
    const pct = p.percent === undefined ? undefined : p.percent == null || p.percent <= 0 ? null : Math.min(90, r2(p.percent));
    if (pct !== undefined) sets.push(Prisma.sql`affiliate_percent = ${pct}`);
    if (p.mode !== undefined) sets.push(Prisma.sql`affiliate_mode = ${p.mode === 'RESTRICTED' ? 'RESTRICTED' : 'OPEN'}`);
    if (p.allowMarkup !== undefined) sets.push(Prisma.sql`allow_markup = ${!!p.allowMarkup}`);
    if (p.maxMarkupPct !== undefined) sets.push(Prisma.sql`max_markup_pct = ${p.maxMarkupPct == null ? null : Math.min(100, r2(p.maxMarkupPct))}`);
    if (p.published !== undefined) {
      // Publicar só o que fica com comissão (a nova, ou a que o produto já tem).
      sets.push(p.published
        ? Prisma.sql`kwanza_published = ((${pct ?? null}::numeric IS NOT NULL OR (${pct === undefined} AND COALESCE(affiliate_percent, 0) > 0)) AND (${STOCK} > 0 OR ${mto}) AND p.unit_price > 0)`
        : Prisma.sql`kwanza_published = FALSE`);
      // A compra faz-se na loja online da empresa: o que se publica aqui tem de estar lá.
      if (p.published) sets.push(Prisma.sql`show_online = (show_online OR ((${pct ?? null}::numeric IS NOT NULL OR (${pct === undefined} AND COALESCE(affiliate_percent, 0) > 0)) AND (${STOCK} > 0 OR ${mto}) AND p.unit_price > 0))`);
    }
    if (!sets.length) throw new BadRequestException('Nada para alterar.');
    void mto;
    if (p.published && pct === null) throw new BadRequestException('Defina a % de comissão para publicar no LPS Kwanza.');
    const term = `%${(p.q ?? '').trim().toLowerCase()}%`;
    const where = p.all
      ? Prisma.sql`is_active = TRUE AND (lower(name) LIKE ${term} OR lower(code) LIKE ${term})`
      : Prisma.sql`is_active = TRUE AND code = ANY(${codes}::text[])`;
    const res = await this.prisma.runInTenant(tenant.schema, async (tx) => {
      const updated = await tx.$executeRaw(Prisma.sql`UPDATE products p SET ${Prisma.join(sets, ', ')}, updated_at = now() WHERE ${where}`);
      // Quantos ficaram FORA e porquê (antes só «X não foram publicados», sem dizer a causa).
      const why = p.published
        ? await tx.$queryRaw<{ n: number; nopct: number; nostock: number; noprice: number }[]>(Prisma.sql`
            SELECT COUNT(*)::int AS n,
                   COUNT(*) FILTER (WHERE p.unit_price <= 0)::int AS noprice,
                   COUNT(*) FILTER (WHERE p.unit_price > 0 AND COALESCE(p.affiliate_percent, 0) <= 0)::int AS nopct,
                   COUNT(*) FILTER (WHERE p.unit_price > 0 AND COALESCE(p.affiliate_percent, 0) > 0 AND NOT (${STOCK} > 0 OR ${mto}))::int AS nostock
            FROM products p WHERE ${where} AND kwanza_published = FALSE`)
        : [{ n: 0, nopct: 0, nostock: 0, noprice: 0 }];
      const w = why[0] ?? { n: 0, nopct: 0, nostock: 0, noprice: 0 };
      return { updated: Number(updated), skipped: w.n, skippedNoCommission: w.nopct, skippedNoStock: w.nostock, skippedNoPrice: w.noprice };
    });
    this.storefront.forgetCatalog(tenant.schema);
    const sync = await this.syncCompany(tenant.companyId);
    return { ok: true as const, ...res, marketplace: sync ? marketplaceSummary(sync) : null };
  }

  /**
   * Uma sincronização de cada vez por empresa: o refrescamento do mercado, a publicação em massa e
   * a sincronização em tempo real chegavam a correr ao mesmo tempo sobre os mesmos produtos.
   */
  private readonly syncing = new Map<string, Promise<SyncResult | undefined>>();
  /** Último resultado de cada empresa (o painel mostra quantos estão mesmo no marketplace). */
  readonly lastSyncResult = new Map<string, SyncResult & { at: string }>();
  syncCompany(companyId: string): Promise<SyncResult | undefined> {
    const prev = this.syncing.get(companyId) ?? Promise.resolve(undefined);
    const job = prev.catch(() => undefined).then(() => this.doSyncCompany(companyId));
    this.syncing.set(companyId, job);
    void job.catch(() => undefined).finally(() => { if (this.syncing.get(companyId) === job) this.syncing.delete(companyId); });
    return job;
  }

  /** Copia para o marketplace os produtos publicados da empresa (preço com IVA e promoções do catálogo). */
  private async doSyncCompany(companyId: string): Promise<SyncResult | undefined> {
    const c = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!c) return;
    // Empresa banida pelo Super Admin (saque não pago): fica fora do marketplace.
    if (await this.isBanned(c.id)) {
      await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_listings')} SET active = FALSE, "updatedAt" = now() WHERE "companyId" = ${c.id}::uuid AND active = TRUE`);
      return;
    }
    // Ordem fixa (por código): duas escritas sobre os mesmos produtos nunca se bloqueiam uma à outra.
    const pubs = await this.prisma.runInTenant(c.schemaName, (tx) => tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT code, affiliate_percent AS pct, affiliate_mode AS mode, allow_markup AS mk, max_markup_pct AS maxmk, affiliate_materials AS mats
      FROM products WHERE kwanza_published = TRUE AND is_active = TRUE ORDER BY code`)).catch((e) => { this.log.warn(`marketplace: ${c.code} não lido (${(e as Error).message})`); return null; });
    const catalog = pubs?.length ? await this.storefront.catalog(c.schemaName).catch((e) => { this.log.warn(`marketplace: catálogo de ${c.code} não lido (${(e as Error).message})`); return null; }) : [];
    // Falha de leitura NÃO é «sem produtos»: antes, um erro momentâneo da base tirava do marketplace
    // todos os produtos da empresa. Fica como está e a sincronização seguinte corrige.
    if (!pubs || !catalog) return;
    // Medicamentos com receita não entram no marketplace: só se vendem na farmácia.
    const byCode = new Map(catalog.filter((p) => !p.needsPrescription).map((p) => [p.code, p]));
    const rows = buildListingRows(pubs, byCode);
    const live = rows.map((r) => String(r.code));
    const upsert = (chunk: Record<string, unknown>[]) => this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO ${T('kwanza_listings')} (id, "companyId", "companyCode", "companyName", "productCode", name, description, "imageUrl", gallery, category, "grossPrice", "listPrice", "inStock", "stockQty",
          "commissionPct", affiliation, "allowMarkup", "maxMarkupPct", materials, views, sold, active, "updatedAt")
        SELECT gen_random_uuid(), ${c.id}::uuid, ${c.code}, ${c.name}, r.code, r.name, r.description, r."imageUrl", COALESCE(r.gallery, '[]'::jsonb), r.category,
          r."grossPrice", r."listPrice", r."inStock", r."stockQty", r.pct, r.mode, r.mk, r.maxmk, COALESCE(r.mats, '[]'::jsonb), r.views, r.sold, TRUE, now()
        FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS r(code text, name text, description text, "imageUrl" text, gallery jsonb, category text, "grossPrice" numeric, "listPrice" numeric,
          "inStock" boolean, "stockQty" int, pct numeric, mode text, mk boolean, maxmk numeric, mats jsonb, views int, sold int)
        ON CONFLICT ("companyId", "productCode") DO UPDATE SET "companyName" = EXCLUDED."companyName", name = EXCLUDED.name, description = EXCLUDED.description,
          "imageUrl" = EXCLUDED."imageUrl", gallery = EXCLUDED.gallery, category = EXCLUDED.category, "grossPrice" = EXCLUDED."grossPrice", "listPrice" = EXCLUDED."listPrice",
          "inStock" = EXCLUDED."inStock", "stockQty" = EXCLUDED."stockQty", "commissionPct" = EXCLUDED."commissionPct", affiliation = EXCLUDED.affiliation, "allowMarkup" = EXCLUDED."allowMarkup",
          "maxMarkupPct" = EXCLUDED."maxMarkupPct", materials = EXCLUDED.materials, views = GREATEST(${T('kwanza_listings')}.views, EXCLUDED.views), active = TRUE, "updatedAt" = now()`);
    // Em blocos; se um bloco falhar, produto a produto: um só produto com um valor que a base
    // recusa deixava de fora todos os que vinham depois dele (a Loja da Mulher ficou com ~500 de 2000+).
    const failed: { code: string; error: string }[] = [];
    for (let k = 0; k < rows.length; k += 250) {
      const chunk = rows.slice(k, k + 250);
      try { await upsert(chunk); continue; } catch (e) { this.log.warn(`marketplace: ${c.code} bloco ${k / 250 + 1} recusado (${(e as Error).message.slice(0, 300)}); a gravar um a um`); }
      for (const r of chunk) {
        try { await upsert([r]); } catch (e) { failed.push({ code: String(r.code), error: (e as Error).message.split('\n').filter(Boolean).pop()?.slice(0, 200) ?? 'erro' }); }
      }
    }
    if (failed.length) this.log.warn(`marketplace: ${c.code}: ${failed.length} produto(s) fora do marketplace — ${failed.slice(0, 5).map((f) => `${f.code}: ${f.error}`).join(' | ')}`);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_listings')} SET active = FALSE, "updatedAt" = now() WHERE "companyId" = ${c.id}::uuid AND active = TRUE AND NOT ("productCode" = ANY(${live}::text[]))`);
    const res: SyncResult = { published: pubs.length, live: rows.length - failed.length, notInCatalog: pubs.length - rows.length, failed };
    this.lastSyncResult.set(c.id, { ...res, at: new Date().toISOString() });
    return res;
  }

  /**
   * TEMPO REAL: a empresa alterou produtos (preço, imagens, stock…) → o marketplace e as
   * publicações dos associados são atualizados ~2 s depois. Várias alterações seguidas
   * juntam-se numa só sincronização.
   */
  private readonly pendingSync = new Map<string, NodeJS.Timeout>();
  private readonly lastSync = new Map<string, number>();
  scheduleSyncBySchema(schema: string) {
    if (this.pendingSync.has(schema)) return;
    // ~2 s depois da alteração, mas no máximo uma sincronização por empresa a cada 30 s
    // (o caixa a sincronizar sem parar não pode recarregar o catálogo a toda a hora).
    const wait = Math.max(2000, (this.lastSync.get(schema) ?? 0) + 30_000 - Date.now());
    const t = setTimeout(() => {
      this.pendingSync.delete(schema);
      this.lastSync.set(schema, Date.now());
      void (async () => {
        const c = await this.prisma.company.findUnique({ where: { schemaName: schema } });
        if (c) await this.syncCompany(c.id);
      })().catch((e) => this.log.warn(`sync em tempo real: ${(e as Error).message}`));
    }, wait);
    t.unref?.();
    this.pendingSync.set(schema, t);
  }

  /** Publica/despublica MUITAS afiliações aprovadas numa só operação (mantém imagens, texto e preço). */
  async publishMany(a: AssociateRow, raw: { companyCode: string; productCode: string }[], published: boolean) {
    const items = [...new Map(raw.map((x) => [`${x.companyCode}::${x.productCode}`, x])).values()]; // sem repetidos
    if (!items.length) return { ok: 0, skipped: 0 };
    const keys = JSON.stringify(items.map((x) => ({ c: x.companyCode, p: x.productCode })));
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_affiliations')} f SET published = ${published},
        "publishedAt" = CASE WHEN ${published} THEN COALESCE(f."publishedAt", now()) ELSE NULL END, "updatedAt" = now()
      FROM jsonb_to_recordset(${keys}::jsonb) AS k(c text, p text), ${T('kwanza_listings')} l
      WHERE f."associateId" = ${a.id}::uuid AND f.status = 'APPROVED' AND NOT f."companyHidden"
        AND l."companyCode" = k.c AND l."productCode" = k.p AND l.active = TRUE
        AND f."companyId" = l."companyId" AND f."productCode" = l."productCode"`);
    return { ok: n, skipped: items.length - n };
  }

  /**
   * Margem do associado em MUITOS produtos de uma vez (numa só escrita). Cada produto respeita
   * a regra da empresa: sem margem permitida → 0; acima do limite → o limite.
   */
  async markupMany(a: AssociateRow, raw: { companyCode: string; productCode: string }[], pct: number) {
    const items = [...new Map(raw.map((x) => [`${x.companyCode}::${x.productCode}`, x])).values()];
    if (!items.length) return { ok: 0, capped: 0, blocked: 0 };
    const want = r2(Math.max(0, Math.min(100, pct)));
    const keys = JSON.stringify(items.map((x) => ({ c: x.companyCode, p: x.productCode })));
    const rows = await this.prisma.$queryRaw<{ applied: number | null }[]>(Prisma.sql`
      UPDATE ${T('kwanza_affiliations')} f SET
        "markupPct" = CASE WHEN NOT l."allowMarkup" THEN NULL ELSE NULLIF(LEAST(${want}::numeric, COALESCE(l."maxMarkupPct", 100)), 0) END,
        "updatedAt" = now()
      FROM jsonb_to_recordset(${keys}::jsonb) AS k(c text, p text), ${T('kwanza_listings')} l
      WHERE f."associateId" = ${a.id}::uuid AND f.status = 'APPROVED' AND l."companyCode" = k.c AND l."productCode" = k.p
        AND f."companyId" = l."companyId" AND f."productCode" = l."productCode"
      RETURNING f."markupPct" AS applied`);
    const capped = rows.filter((r) => r.applied != null && num(r.applied) < want).length;
    const blocked = want > 0 ? rows.filter((r) => r.applied == null).length : 0;
    return { ok: rows.length - blocked, capped, blocked, skipped: items.length - rows.length };
  }

  /** Afilia a MUITOS produtos numa só operação (aberta = aprovada; restrita = pedido; «da casa» = aprovada). */
  async affiliateMany(a: AssociateRow, raw: { companyCode: string; productCode: string }[]) {
    // Sem repetidos: o mesmo produto duas vezes no lote fazia falhar o pedido inteiro (ON CONFLICT).
    const items = [...new Map(raw.map((x) => [`${x.companyCode}::${x.productCode}`, x])).values()];
    if (!items.length) return [];
    const keys = JSON.stringify(items.map((x) => ({ c: x.companyCode, p: x.productCode })));
    // 1) os produtos pedidos que existem no marketplace (um só pedido à BD)
    const found = await this.prisma.$queryRaw<{ companyId: string; companyCode: string; productCode: string }[]>(Prisma.sql`
      SELECT DISTINCT l."companyId"::text AS "companyId", l."companyCode", l."productCode"
      FROM jsonb_to_recordset(${keys}::jsonb) AS k(c text, p text)
      JOIN ${T('kwanza_listings')} l ON l."companyCode" = k.c AND l."productCode" = k.p AND l.active = TRUE`);
    if (!found.length) return items.map((it) => ({ companyCode: it.companyCode, productCode: it.productCode, error: 'Produto indisponível no marketplace.' }));
    const codeOf = new Map(found.map((f) => [f.companyId, f.companyCode]));
    const pairs = JSON.stringify(found.map((f) => ({ c: f.companyId, p: f.productCode })));
    // 2) cria/confirma todas as afiliações numa só escrita
    const ins = await this.prisma.$queryRaw<{ companyId: string; productCode: string; status: string }[]>(Prisma.sql`
      INSERT INTO ${T('kwanza_affiliations')} (id, "associateId", "companyId", "productCode", status, "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${a.id}::uuid, l."companyId", l."productCode",
             CASE WHEN l.affiliation = 'RESTRICTED' AND NOT EXISTS (SELECT 1 FROM ${T('kwanza_associates')} x WHERE x.id = ${a.id}::uuid AND x."addedByCompanyId" = l."companyId") THEN 'PENDING' ELSE 'APPROVED' END,
             now(), now()
      FROM jsonb_to_recordset(${pairs}::jsonb) AS k(c uuid, p text)
      JOIN ${T('kwanza_listings')} l ON l."companyId" = k.c AND l."productCode" = k.p
      ON CONFLICT ("associateId", "companyId", "productCode") DO UPDATE SET
        status = CASE WHEN ${T('kwanza_affiliations')}.status = 'APPROVED' THEN 'APPROVED' ELSE EXCLUDED.status END, "updatedAt" = now()
      RETURNING "companyId"::text AS "companyId", "productCode", status`);
    const rows = ins.map((r) => ({ ...r, companyCode: codeOf.get(r.companyId) ?? '' }));
    const got = new Set(rows.map((r) => `${r.companyCode}::${r.productCode}`));
    const pend = rows.filter((r) => r.status === 'PENDING');
    // Um aviso por empresa (não um por produto).
    for (const cid of [...new Set(pend.map((r) => r.companyId))]) {
      const n = pend.filter((r) => r.companyId === cid).length;
      void this.notifyCompany(cid, { kind: 'KWANZA_REQUEST', title: `Pedidos de afiliação de ${a.name}`, body: `${n} produto${n > 1 ? 's' : ''} a aguardar aprovação`, section: 'kwanza', ref: 'requests' }).catch(() => undefined);
    }
    return items.map((it) => {
      const r = rows.find((x) => x.companyCode === it.companyCode && x.productCode === it.productCode);
      return got.has(`${it.companyCode}::${it.productCode}`) && r ? { companyCode: it.companyCode, productCode: it.productCode, status: r.status } : { companyCode: it.companyCode, productCode: it.productCode, error: 'Produto indisponível no marketplace.' };
    });
  }

  async syncAll() {
    const ids = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT DISTINCT "companyId"::text AS id FROM ${T('kwanza_listings')}`);
    for (const r of ids) await this.syncCompany(r.id).catch(() => undefined);
  }

  async companyRequests(companyId: string) {
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT f.id, f.status, f."productCode", f."commissionPct", f."markupPct", f.note, f."createdAt", a.name AS associate, a.phone, a."photoUrl", l.name AS product, l."commissionPct" AS "basePct"
      FROM ${T('kwanza_affiliations')} f JOIN ${T('kwanza_associates')} a ON a.id = f."associateId"
      LEFT JOIN ${T('kwanza_listings')} l ON l."companyId" = f."companyId" AND l."productCode" = f."productCode"
      WHERE f."companyId" = ${companyId}::uuid ORDER BY (f.status = 'PENDING') DESC, f."updatedAt" DESC LIMIT 500`);
    return rows.map((r) => ({ id: r.id, status: r.status, productCode: r.productCode, product: r.product, associate: r.associate, phone: r.phone, photoUrl: r.photoUrl, note: r.note,
      commissionPct: r.commissionPct == null ? null : num(r.commissionPct), basePct: num(r.basePct), markupPct: r.markupPct == null ? null : num(r.markupPct), date: (r.createdAt as Date).toISOString() }));
  }

  async decideRequest(companyId: string, id: string, p: { status?: 'APPROVED' | 'REJECTED'; commissionPct?: number | null }) {
    const pct = p.commissionPct === undefined ? undefined : p.commissionPct == null || p.commissionPct <= 0 ? null : Math.min(90, r2(p.commissionPct));
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_affiliations')} SET
        status = COALESCE(${p.status ?? null}, status),
        "commissionPct" = CASE WHEN ${pct !== undefined} THEN ${pct ?? null} ELSE "commissionPct" END, "updatedAt" = now()
      WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!n) throw new NotFoundException('Pedido não encontrado.');
    const f = await this.prisma.$queryRaw<{ a: string; p: string; c: string }[]>(Prisma.sql`SELECT f."associateId"::text AS a, f."productCode" AS p, c.name AS c FROM ${T('kwanza_affiliations')} f JOIN nexus_public.companies c ON c.id = f."companyId" WHERE f.id = ${id}::uuid`);
    if (f[0] && p.status) await this.notifyAssociate(f[0].a, { kind: p.status === 'APPROVED' ? 'AFF_APPROVED' : 'AFF_REJECTED', title: p.status === 'APPROVED' ? `Afiliação aprovada por ${f[0].c}` : `Afiliação recusada por ${f[0].c}`, body: `Produto ${f[0].p}`, link: '#/afiliacoes' });
    else if (f[0] && pct !== undefined) await this.notifyAssociate(f[0].a, { kind: 'AFF_COMMISSION', title: `${f[0].c} negociou a tua comissão`, body: `Produto ${f[0].p}: ${pct ?? 'base'}%`, link: '#/afiliacoes' });
    return { ok: true as const };
  }

  async companyAssociates(companyId: string, schema: string) {
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT a.id, a.name, a.phone, a.code, a."photoUrl", k."orderId", k.amount
      FROM ${T('kwanza_commissions')} k JOIN ${T('kwanza_associates')} a ON a.id = k."associateId" WHERE k."companyId" = ${companyId}::uuid`);
    const ids = [...new Set(rows.map((r) => String(r.orderId)))];
    const st = new Map<string, string>();
    if (ids.length) {
      const os = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; status: string }[]>(Prisma.sql`SELECT id::text, status FROM web_orders WHERE id = ANY(${ids}::uuid[])`));
      for (const o of os) st.set(o.id, o.status);
    }
    const wds = await this.prisma.$queryRaw<{ a: string; s: string; v: unknown }[]>(Prisma.sql`SELECT "associateId"::text AS a, status AS s, amount AS v FROM ${T('kwanza_withdrawals')} WHERE "companyId" = ${companyId}::uuid`);
    const map = new Map<string, { id: string; name: string; phone: string; code: string; photoUrl: string | null; orders: Set<string>; pending: number; available: number; paid: number; requested: number }>();
    for (const r of rows) {
      const k = String(r.id);
      if (!map.has(k)) map.set(k, { id: k, name: String(r.name), phone: String(r.phone), code: String(r.code), photoUrl: (r.photoUrl as string) ?? null, orders: new Set(), pending: 0, available: 0, paid: 0, requested: 0 });
      const m = map.get(k)!;
      const s = st.get(String(r.orderId)) ?? 'PENDING';
      if (s !== 'CANCELLED') m.orders.add(String(r.orderId));
      if (SOLD_STATUSES.includes(s)) m.available += num(r.amount); else if (s !== 'CANCELLED') m.pending += num(r.amount);
    }
    // Também os que a empresa criou ou que têm afiliação aprovada (ainda sem vendas).
    const extra = await this.prisma.$queryRaw<{ id: string; name: string; phone: string; code: string; photoUrl: string | null }[]>(Prisma.sql`
      SELECT a.id::text, a.name, a.phone, a.code, a."photoUrl" FROM ${T('kwanza_associates')} a
      WHERE a."addedByCompanyId" = ${companyId}::uuid
         OR EXISTS (SELECT 1 FROM ${T('kwanza_affiliations')} f WHERE f."associateId" = a.id AND f."companyId" = ${companyId}::uuid AND f.status = 'APPROVED')`);
    for (const e of extra) if (!map.has(e.id)) map.set(e.id, { id: e.id, name: e.name, phone: e.phone, code: e.code, photoUrl: e.photoUrl ?? null, orders: new Set(), pending: 0, available: 0, paid: 0, requested: 0 });
    for (const w of wds) { const m = map.get(w.a); if (!m) continue; if (w.s === 'PAID' || w.s === 'REFUNDED') m.paid += num(w.v); if (w.s === 'REQUESTED') m.requested += num(w.v); }
    return [...map.values()].map((m) => ({ id: m.id, name: m.name, phone: m.phone, code: m.code, photoUrl: m.photoUrl, sales: m.orders.size, pending: r2(m.pending), available: r2(m.available), paid: r2(m.paid), requested: r2(m.requested), balance: r2(Math.max(0, m.available - m.paid - m.requested)) }));
  }

  /**
   * A empresa cria um associado sem passar pelo registo do site: nome, telefone, email e
   * documento opcionais e uma SENHA TEMPORÁRIA (1 a 8 caracteres). No primeiro acesso o
   * associado é obrigado a trocá-la; fica «da casa» (afiliações aprovadas logo).
   */
  async companyCreateAssociate(companyId: string, p: { name: string; phone: string; email?: string | null; document?: string | null; password: string }) {
    const name = (p.name ?? '').trim().slice(0, 120);
    const phone = phoneNorm(p.phone ?? '');
    const email = (p.email ?? '').trim().toLowerCase() || null;
    const pw = p.password ?? '';
    if (name.length < 3) throw new BadRequestException('Indique o nome do associado.');
    if (!/^9\d{8}$/.test(phone)) throw new BadRequestException('Telefone inválido (9 dígitos, começa por 9).');
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new BadRequestException('Email inválido.');
    if (pw.length < 1 || pw.length > 8) throw new BadRequestException('A senha temporária tem de ter de 1 a 8 caracteres.');
    // Com o R2 ligado o documento já chega como endereço https (ver UploadOffloadInterceptor).
    const doc = p.document && (/^data:(image\/(png|jpe?g|webp)|application\/pdf);base64,/i.test(p.document) || /^https:\/\/\S+$/i.test(p.document)) && p.document.length <= 3_000_000 ? p.document : null;
    if (p.document && !doc) throw new BadRequestException('Documento inválido (imagem ou PDF até ~2 MB).');
    // Diz QUAL campo já existe, e se o associado já é desta empresa (ex.: pedido repetido).
    const dup = await this.prisma.$queryRaw<{ name: string; code: string; phone: string; email: string | null; own: boolean }[]>(Prisma.sql`
      SELECT name, code, phone, email, ("addedByCompanyId" = ${companyId}::uuid) AS own FROM ${T('kwanza_associates')}
      WHERE phone = ${phone} OR (${email}::text IS NOT NULL AND email = ${email}) LIMIT 1`);
    if (dup.length) {
      const d = dup[0];
      const campo = d.phone === phone ? `o telefone ${phone}` : `o email ${email}`;
      if (d.own) throw new ConflictException(`${d.name} (código ${d.code}) já é associado da sua empresa com ${campo}. Veja-o em «Associados».`);
      throw new ConflictException(`Já existe uma conta de associado no LPS Kwanza com ${campo}. Use outro ${d.phone === phone ? 'telefone' : 'email'}.`);
    }
    const hash = await argon2.hash(pw);
    for (let i = 0; i < 8; i++) {
      const code = genCode();
      try {
        const rows = await this.prisma.$queryRaw<AssociateRow[]>(Prisma.sql`
          INSERT INTO ${T('kwanza_associates')} (id, name, phone, email, "passwordHash", code, status, "documentUrl", "mustChangePassword", "addedByCompanyId", "createdAt", "updatedAt")
          VALUES (gen_random_uuid(), ${name}, ${phone}, ${email}, ${hash}, ${code}, 'ACTIVE', ${doc}, TRUE, ${companyId}::uuid, now(), now())
          RETURNING id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", province, municipality, address, bio, status, "createdAt"`);
        return { ...this.publicAssociate(rows[0]), mustChangePassword: true };
      } catch (e) { if (!String((e as Error).message).includes('code')) throw e; }
    }
    throw new BadRequestException('Não foi possível criar o associado. Tente de novo.');
  }

  /** Tudo o que os associados publicaram com os produtos da empresa (para ver, escolher, tirar e juntar imagens). */
  async companyPosts(companyId: string, associateId?: string) {
    const only = associateId ? Prisma.sql`AND f."associateId" = ${associateId}::uuid` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT f.id, f."productCode", f.published, f."companyHidden", f."postImages", f."companyImages", f."postVideo", f."postCaption", f."publishedAt",
             f."commissionPct" AS "ownPct", f."markupPct", a.id AS "aId", a.name AS "aName", a.phone AS "aPhone", a.code AS "aCode", a."photoUrl" AS "aPhoto",
             l.name AS product, l."imageUrl", l."grossPrice", l."commissionPct" AS "basePct", l."allowMarkup", l."maxMarkupPct",
             (SELECT COUNT(DISTINCT k."orderId")::int FROM ${T('kwanza_commissions')} k WHERE k."associateId" = a.id AND k."companyId" = f."companyId") AS sales,
             (SELECT COALESCE(SUM(k.amount), 0) FROM ${T('kwanza_commissions')} k WHERE k."associateId" = a.id AND k."companyId" = f."companyId") AS earned
      FROM ${T('kwanza_affiliations')} f
      JOIN ${T('kwanza_associates')} a ON a.id = f."associateId"
      JOIN ${T('kwanza_listings')} l ON l."companyId" = f."companyId" AND l."productCode" = f."productCode"
      WHERE f."companyId" = ${companyId}::uuid AND f.status = 'APPROVED' ${only}
      ORDER BY f.published DESC, f."publishedAt" DESC NULLS LAST, f."updatedAt" DESC LIMIT 20000`);
    return rows.map((r) => {
      const base = num(r.grossPrice);
      const pct = r.ownPct == null ? num(r.basePct) : num(r.ownPct);
      const mk = ownMarkup(!!r.allowMarkup, r.markupPct == null ? null : num(r.markupPct), r.maxMarkupPct == null ? null : num(r.maxMarkupPct));
      const price = salePrice(base, totalMarkup(pct, mk));
      return {
        id: r.id, productCode: r.productCode, product: r.product, productImage: r.imageUrl ?? null,
        published: !!r.published && !r.companyHidden, companyHidden: !!r.companyHidden, publishedAt: r.publishedAt ? (r.publishedAt as Date).toISOString() : null,
        postImages: Array.isArray(r.postImages) ? r.postImages : [], companyImages: Array.isArray(r.companyImages) ? r.companyImages : [],
        videoUrl: r.postVideo ?? null, caption: r.postCaption ?? null,
        associate: { id: r.aId, name: r.aName, phone: r.aPhone, code: r.aCode, photoUrl: r.aPhoto ?? null },
        // Lucro do associado por unidade: comissão (% do preço da empresa) + a diferença do preço próprio.
        basePrice: base, price, commissionPct: pct, markupPct: mk, profitPerUnit: r2(price - base),
        sales: num(r.sales), earned: r2(num(r.earned)),
      };
    });
  }

  /** A empresa tira/repõe a publicação no marketplace e junta-lhe imagens suas. */
  async companyUpdatePost(companyId: string, id: string, d: { published?: boolean; companyImages?: string[] }) {
    const set: Prisma.Sql[] = [];
    if (d.published === false) set.push(Prisma.sql`published = FALSE, "companyHidden" = TRUE`);
    // Repor: devolve só o que a EMPRESA tinha tirado, e só fica no marketplace se o
    // associado o tinha publicado (publishedAt guardado) — nunca publica por ele.
    if (d.published === true) set.push(Prisma.sql`"companyHidden" = FALSE, published = ("publishedAt" IS NOT NULL)`);
    if (d.companyImages) {
      const imgs = d.companyImages.filter((x) => typeof x === 'string' && (/^https:\/\//i.test(x) || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(x)));
      if (imgs.length > 6) throw new BadRequestException('Máximo de 6 imagens da empresa.');
      if (imgs.some((x) => x.length > 3_000_000)) throw new BadRequestException('Cada imagem pode ter até ~2 MB.');
      set.push(Prisma.sql`"companyImages" = ${JSON.stringify(imgs)}::jsonb`);
    }
    if (!set.length) return { ok: true as const };
    const onlyHidden = d.published === true ? Prisma.sql`AND "companyHidden" = TRUE` : Prisma.empty;
    const n = await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_affiliations')} SET ${Prisma.join(set, ', ')}, "updatedAt" = now() WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid AND status = 'APPROVED' ${onlyHidden}`);
    if (!n) throw new NotFoundException('Publicação não encontrada.');
    return { ok: true as const };
  }

  /** Ficha de um associado para a empresa: dados, a taxa de lucro em cada produto e os totais. */
  async companyAssociateDetail(companyId: string, schema: string, associateId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(associateId)) throw new NotFoundException();
    const a = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT id, name, phone, email, code, "photoUrl", "taxId", "taxIdVerified", "idCheckStatus", province, municipality, address, bio, status, interests, "createdAt",
             "mustChangePassword", ("addedByCompanyId" = ${companyId}::uuid) AS own, ("documentUrl" IS NOT NULL) AS "hasDocument", "idCheckNote"
      FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid`);
    if (!a[0]) throw new NotFoundException('Associado não encontrado.');
    const linked = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid LIMIT 1`);
    if (!linked.length && !a[0].own) throw new NotFoundException('Este associado não trabalha com a sua empresa.');
    const posts = await this.companyPosts(companyId, associateId);
    const totals = (await this.companyAssociates(companyId, schema)).find((x) => x.id === associateId) ?? null;
    const r = a[0];
    return {
      id: r.id, name: r.name, phone: r.phone, email: r.email ?? null, code: r.code, photoUrl: r.photoUrl ?? null,
      taxId: r.taxId ?? null, taxIdVerified: !!r.taxIdVerified, idCheckStatus: r.idCheckStatus, idCheckNote: r.idCheckNote ?? null, hasDocument: !!r.hasDocument,
      province: r.province ?? null, municipality: r.municipality ?? null, address: r.address ?? null, bio: r.bio ?? null,
      status: r.status, interests: Array.isArray(r.interests) ? r.interests : [], since: (r.createdAt as Date).toISOString(),
      addedByCompany: !!r.own, mustChangePassword: !!r.mustChangePassword,
      // Taxa de lucro média (comissão + preço próprio) nos produtos desta empresa.
      avgCommissionPct: posts.length ? r2(posts.reduce((s, p) => s + p.commissionPct, 0) / posts.length) : null,
      products: posts.map((p) => ({ id: p.id, product: p.product, productCode: p.productCode, published: p.published, companyHidden: p.companyHidden, commissionPct: p.commissionPct, markupPct: p.markupPct, basePrice: p.basePrice, price: p.price, profitPerUnit: p.profitPerUnit })),
      totals,
    };
  }

  /**
   * Documento de identidade do associado, para a empresa controlar os SEUS associados: só se o associado
   * trabalha com a empresa (afiliação) ou foi criado por ela. Dados pessoais: não vai para listas nem caches.
   */
  async companyAssociateDocument(companyId: string, associateId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(associateId)) throw new NotFoundException();
    const a = await this.prisma.$queryRaw<{ documentUrl: string | null; own: boolean }[]>(Prisma.sql`
      SELECT "documentUrl", ("addedByCompanyId" = ${companyId}::uuid) AS own FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid`);
    if (!a[0]) throw new NotFoundException('Associado não encontrado.');
    const linked = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid LIMIT 1`);
    if (!linked.length && !a[0].own) throw new NotFoundException('Este associado não trabalha com a sua empresa.');
    if (!a[0].documentUrl) throw new NotFoundException('Este associado não enviou documento.');
    return { document: a[0].documentUrl };
  }

  async companySales(companyId: string, schema: string) {
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT k."orderId"::text AS "orderId", k."orderNumber", k."productName", k.quantity, k.amount, k."createdAt", a.name AS associate, a.code
      FROM ${T('kwanza_commissions')} k JOIN ${T('kwanza_associates')} a ON a.id = k."associateId" WHERE k."companyId" = ${companyId}::uuid ORDER BY k."createdAt" DESC LIMIT 5000`);
    // Estado de cada encomenda: as canceladas não pagam comissão (o total somava-as).
    const ids = [...new Set(rows.map((r) => String(r.orderId)))];
    const os = ids.length ? await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; status: string }[]>(Prisma.sql`SELECT id::text, status FROM web_orders WHERE id = ANY(${ids}::uuid[])`)) : [];
    const st = new Map(os.map((o) => [o.id, o.status]));
    const state = (id: string) => { const s = st.get(id) ?? 'PENDING'; return SOLD_STATUSES.includes(s) ? 'AVAILABLE' : s === 'CANCELLED' ? 'CANCELLED' : 'PENDING'; };
    return rows.map((r) => ({ state: state(String(r.orderId)), orderNumber: r.orderNumber, product: r.productName, quantity: num(r.quantity), amount: num(r.amount), associate: r.associate, code: r.code, date: (r.createdAt as Date).toISOString() }));
  }

  async companyWithdrawals(companyId: string) {
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT w.id, a.name, a.code, w.amount, w.method, w.details, w.status, w.note, w."proofUrl", w."createdAt", w."dueAt", w.escalation, w."extendedUntil", w."refundRef", w."postponedAt"
      FROM ${T('kwanza_withdrawals')} w
      JOIN ${T('kwanza_associates')} a ON a.id = w."associateId" WHERE w."companyId" = ${companyId}::uuid
      ORDER BY (w.status = 'REQUESTED') DESC, COALESCE(w."extendedUntil", w."dueAt", w."createdAt") ASC, w."createdAt" DESC LIMIT 300`);
    return rows.map((r) => ({
      id: r.id, name: r.name, code: r.code, amount: num(r.amount), method: r.method, details: r.details, status: r.status, note: r.note, proofUrl: r.proofUrl, date: (r.createdAt as Date).toISOString(),
      dueAt: ((r.dueAt as Date | null) ?? withdrawalDue(r.createdAt as Date)).toISOString(), escalation: (r.escalation as string | null) ?? null,
      extendedUntil: r.extendedUntil ? (r.extendedUntil as Date).toISOString() : null, refundRef: (r.refundRef as string | null) ?? null,
      postponedAt: r.postponedAt ? (r.postponedAt as Date).toISOString() : null,
    }));
  }

  async decideWithdrawal(companyId: string, id: string, paid: boolean, note?: string, proofUrl?: string) {
    // Recusa: só com o motivo escrito e só dentro do prazo (depois do prazo, ou com
    // reclamação aberta no Super Admin, a empresa já só pode pagar).
    // Regra do LPS Kwanza: a empresa NÃO recusa saques — paga ou adia (uma vez, com motivo).
    if (!paid) throw new BadRequestException('A empresa não pode recusar saques: pague ou adie com o motivo.');
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_withdrawals')} SET status = ${paid ? 'PAID' : 'REJECTED'}, note = ${(note ?? '').trim().slice(0, 300) || null}, "proofUrl" = ${paid ? (proofUrl || null) : null}, "decidedAt" = now(),
        escalation = CASE WHEN escalation IN ('OPEN', 'NOTIFIED') THEN 'RESOLVED' ELSE escalation END
      WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid AND status = 'REQUESTED'`);
    if (!n) throw new NotFoundException('Pedido de saque não encontrado ou já decidido.');
    const w = await this.prisma.$queryRaw<{ a: string; v: unknown; c: string }[]>(Prisma.sql`SELECT w."associateId"::text AS a, w.amount AS v, c.name AS c FROM ${T('kwanza_withdrawals')} w JOIN nexus_public.companies c ON c.id = w."companyId" WHERE w.id = ${id}::uuid`);
    if (w[0]) await this.notifyAssociate(w[0].a, { kind: paid ? 'WITHDRAWAL_PAID' : 'WITHDRAWAL_REJECTED', title: paid ? `${w[0].c} pagou o teu saque` : `${w[0].c} recusou o teu saque`, body: `${num(w[0].v).toLocaleString('pt-PT')} Kz${note ? ` — ${note.slice(0, 120)}` : ''}`, link: '#/saques' });
    return { ok: true as const };
  }

  async isBanned(companyId: string): Promise<boolean> {
    const r = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_bans')} WHERE "companyId" = ${companyId}::uuid`).catch(() => []);
    return r.length > 0;
  }
  async assertNotBanned(companyId: string) {
    if (await this.isBanned(companyId)) throw new BadRequestException('A empresa está banida do LPS Kwanza por um saque não pago. Contacte a equipa do LPS Kwanza.');
  }

  /* ═══════════ verificação em 2 passos do associado ═══════════ */
  twoFaStatus(a: AssociateRow) { return this.twoFactor.status(TwoFactorService.kwanza(a.id)); }
  twoFaSetup(a: AssociateRow, method: 'EMAIL' | 'WHATSAPP', target?: string) {
    return this.twoFactor.startSetup(TwoFactorService.kwanza(a.id), method, (target ?? '').trim() || (method === 'WHATSAPP' ? a.phone : a.email ?? ''));
  }
  twoFaConfirm(a: AssociateRow, code: string) { return this.twoFactor.confirmSetup(TwoFactorService.kwanza(a.id), code, a.code.toLowerCase()); }
  twoFaDisableRequest(a: AssociateRow) { return this.twoFactor.requestDisable(TwoFactorService.kwanza(a.id)); }
  twoFaDisable(a: AssociateRow, code: string) { return this.twoFactor.disable(TwoFactorService.kwanza(a.id), code); }
  twoFaCode(a: AssociateRow) { return this.twoFactor.requestCode(TwoFactorService.kwanza(a.id), 'CHANGE_PW'); }

  /**
   * Adiar um saque (em vez de recusar): uma só vez, com o motivo escrito e uma data nova até
   * 7 dias depois do prazo. O associado vê o motivo e, se não concordar, contesta ao Super Admin.
   */
  async postponeWithdrawal(companyId: string, id: string, note: string, until: string) {
    const cfg = await this.rules.get();
    const why = (note ?? '').trim().slice(0, 300);
    if (why.length < cfg.postponeReasonMin) throw new BadRequestException(`Escreva o motivo do adiamento (pelo menos ${cfg.postponeReasonMin} caracteres).`);
    const at = new Date(until);
    if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now() + 60 * 60_000) throw new BadRequestException('Escolha a nova data (pelo menos 1 hora a partir de agora).');
    const r = await this.prisma.$queryRaw<{ esc: string | null; st: string; post: Date | null; okDate: boolean }[]>(Prisma.sql`
      SELECT escalation AS esc, status AS st, "postponedAt" AS post,
             ${at} <= COALESCE("dueAt", "createdAt" + interval '24 hours') + (${cfg.postponeMaxDays}::int * interval '1 day') AS "okDate"
      FROM ${T('kwanza_withdrawals')} WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    const w = r[0];
    if (!w) throw new NotFoundException('Pedido de saque não encontrado.');
    if (w.st !== 'REQUESTED') throw new BadRequestException('Este saque já foi decidido.');
    if (w.esc === 'OPEN' || w.esc === 'NOTIFIED') throw new BadRequestException('Este saque está em reclamação na equipa do LPS Kwanza: só pode ser pago.');
    if (w.post) throw new BadRequestException('Este saque já foi adiado uma vez: agora só pode ser pago.');
    if (!w.okDate) throw new BadRequestException(`O adiamento pode ir no máximo até ${cfg.postponeMaxDays} dias depois do prazo.`);
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE ${T('kwanza_withdrawals')} SET note = ${why}, "dueAt" = ${at}, "postponedAt" = now()
      WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid AND status = 'REQUESTED' AND "postponedAt" IS NULL AND escalation IS NULL`);
    if (!n) throw new BadRequestException('O pedido mudou entretanto. Atualize a lista.');
    const x = await this.prisma.$queryRaw<{ a: string; v: unknown; c: string }[]>(Prisma.sql`SELECT w."associateId"::text AS a, w.amount AS v, c.name AS c FROM ${T('kwanza_withdrawals')} w JOIN nexus_public.companies c ON c.id = w."companyId" WHERE w.id = ${id}::uuid`);
    const quando = at.toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    if (x[0]) await this.notifyAssociate(x[0].a, { kind: 'WITHDRAWAL_POSTPONED', title: `${x[0].c} adiou o teu saque`, body: `${num(x[0].v).toLocaleString('pt-PT')} Kz — até ${quando}. Motivo: ${why.slice(0, 160)}`, link: '#/saques' });
    return { ok: true as const };
  }

  /* ═══════════════ notificações ═══════════════ */
  private async notifyCompany(companyId: string, n: { kind: string; title: string; body?: string; section?: string; ref?: string }) {
    const c = await this.prisma.company.findUnique({ where: { id: companyId } }).catch(() => null);
    if (c) await this.adminNotes.push(c.schemaName, n);
  }
  /** `chatWith`: código da conversa — a mensagem pode ser respondida no WhatsApp e volta a ela. */
  private async notifyAssociate(associateId: string, n: { kind: string; title: string; body?: string; link?: string }, chatWith: string | null = null, exceptPhone: string | null = null) {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO ${T('kwanza_notifications')} (id, "associateId", kind, title, body, link, "createdAt")
      VALUES (gen_random_uuid(), ${associateId}::uuid, ${n.kind}, ${n.title.slice(0, 160)}, ${(n.body ?? '').slice(0, 400) || null}, ${n.link ?? null}, now())`).catch(() => undefined);
    // Também por e-mail E WhatsApp (mesmo com a app fechada), com link direto — pede login ao abrir.
    const r = await this.prisma.$queryRaw<{ id: string; name: string; email: string | null; phone: string }[]>(Prisma.sql`
      SELECT id::text AS id, name, email, phone FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid`).catch(() => []);
    if (r[0]) void this.fanout.toContact(r[0], 'LPS Kwanza', {
      title: n.title, body: n.body ?? null, link: `${KWANZA_URL}${n.link ?? '#/painel'}`, cta: 'Abrir na LPS Kwanza',
      dedupeKey: `kw|${n.kind}|${n.title}|${n.body ?? ''}${chatWith ? `|${Date.now()}` : ''}`,
      reply: chatWith ? { kind: 'KW_AS', schema: null, target: `${associateId}|${chatWith}` } : null,
      push: n.kind === 'MESSAGE' ? 'message' : 'notification',
      smsAlways: n.kind === 'SALE' || n.kind.startsWith('WITHDRAWAL_'),
      exceptPhone,
    });
  }
  async notifications(a: AssociateRow) {
    const items = await this.prisma.$queryRaw<{ id: string; kind: string; title: string; body: string | null; link: string | null; readAt: Date | null; createdAt: Date }[]>(Prisma.sql`
      SELECT id, kind, title, body, link, "readAt", "createdAt" FROM ${T('kwanza_notifications')} WHERE "associateId" = ${a.id}::uuid ORDER BY "createdAt" DESC LIMIT 200`);
    return { unread: items.filter((i) => !i.readAt).length, items: items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, body: i.body, link: i.link, read: !!i.readAt, createdAt: i.createdAt.toISOString() })) };
  }
  async markNotifications(a: AssociateRow, ids: string[] | 'all', read = true) {
    if (ids === 'all') await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_notifications')} SET "readAt" = now() WHERE "associateId" = ${a.id}::uuid AND "readAt" IS NULL`);
    else if (ids.length) await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_notifications')} SET "readAt" = ${read ? new Date() : null} WHERE "associateId" = ${a.id}::uuid AND id = ANY(${ids}::uuid[])`);
    return { ok: true as const };
  }
  async deleteNotifications(a: AssociateRow, ids: string[] | 'all') {
    if (ids === 'all') await this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_notifications')} WHERE "associateId" = ${a.id}::uuid`);
    else if (ids.length) await this.prisma.$executeRaw(Prisma.sql`DELETE FROM ${T('kwanza_notifications')} WHERE "associateId" = ${a.id}::uuid AND id = ANY(${ids}::uuid[])`);
    return { ok: true as const };
  }

  /* ═══════════════ chat associado ↔ empresa ═══════════════ */
  private async companyByCode(code: string) {
    const c = await this.prisma.company.findUnique({ where: { code } });
    if (!c || c.status !== 'ACTIVE') throw new NotFoundException('Empresa não encontrada.');
    return c;
  }
  /**
   * O associado só escreve a uma empresa quando há relação com ela: associado (aprovado) a pelo menos
   * um produto, conta criada por ela, ou a empresa já lhe escreveu. Até lá fala com o LPS Kwanza.
   */
  private async canTalk(associateId: string, companyId: string): Promise<boolean> {
    const r = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT 1 AS n FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid AND status = 'APPROVED'
      UNION ALL SELECT 1 FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid AND "addedByCompanyId" = ${companyId}::uuid
      UNION ALL SELECT 1 FROM ${T('kwanza_messages')} WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid AND sender = 'COMPANY'
      LIMIT 1`);
    return r.length > 0;
  }
  /** Empresas com quem o associado pode conversar (para o mercado mostrar «Mensagem»). */
  async associateTalkable(a: AssociateRow): Promise<string[]> {
    const r = await this.prisma.$queryRaw<{ code: string }[]>(Prisma.sql`
      SELECT DISTINCT c.code FROM nexus_public.companies c WHERE c.id IN (
        SELECT "companyId" FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${a.id}::uuid AND status = 'APPROVED'
        UNION SELECT "addedByCompanyId" FROM ${T('kwanza_associates')} WHERE id = ${a.id}::uuid AND "addedByCompanyId" IS NOT NULL
        UNION SELECT "companyId" FROM ${T('kwanza_messages')} WHERE "associateId" = ${a.id}::uuid AND sender = 'COMPANY')`);
    return r.map((x) => x.code);
  }
  async associateChats(a: AssociateRow) {
    const rows = await this.prisma.$queryRaw<{ cid: string; code: string; name: string; last: string; at: Date; unread: bigint }[]>(Prisma.sql`
      SELECT m."companyId"::text AS cid, c.code, c.name,
        (SELECT body FROM ${T('kwanza_messages')} x WHERE x."associateId" = m."associateId" AND x."companyId" = m."companyId" ORDER BY "createdAt" DESC LIMIT 1) AS last,
        MAX(m."createdAt") AS at,
        COUNT(*) FILTER (WHERE m.sender = 'COMPANY' AND m."readAt" IS NULL) AS unread
      FROM ${T('kwanza_messages')} m JOIN nexus_public.companies c ON c.id = m."companyId"
      WHERE m."associateId" = ${a.id}::uuid GROUP BY m."companyId", m."associateId", c.code, c.name ORDER BY at DESC`);
    const talk = new Set(await this.associateTalkable(a));
    // Empresas a que está associado (aprovado) aparecem mesmo sem mensagens.
    const affs = await this.prisma.$queryRaw<{ code: string; name: string }[]>(Prisma.sql`
      SELECT DISTINCT c.code, c.name FROM ${T('kwanza_affiliations')} f JOIN nexus_public.companies c ON c.id = f."companyId" WHERE f."associateId" = ${a.id}::uuid AND f.status = 'APPROVED'`);
    const out = rows.map((r) => ({ companyCode: r.code, companyName: r.name, last: r.last, at: r.at.toISOString(), unread: Number(r.unread), canSend: talk.has(r.code), platform: false }));
    for (const f of affs) if (!out.some((o) => o.companyCode === f.code)) out.push({ companyCode: f.code, companyName: f.name, last: '', at: '', unread: 0, canSend: true, platform: false });
    // LPS Kwanza (Super Admin): sempre disponível e sempre no topo.
    const p = await this.prisma.$queryRaw<{ last: string | null; at: Date | null; unread: bigint }[]>(Prisma.sql`
      SELECT (SELECT body FROM ${T('kwanza_messages')} x WHERE x."associateId" = ${a.id}::uuid AND x."companyId" = ${KW_PLATFORM_ID}::uuid ORDER BY "createdAt" DESC LIMIT 1) AS last,
        MAX("createdAt") AS at, COUNT(*) FILTER (WHERE sender = 'PLATFORM' AND "readAt" IS NULL) AS unread
      FROM ${T('kwanza_messages')} WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${KW_PLATFORM_ID}::uuid`);
    return [{ companyCode: KW_PLATFORM_CODE, companyName: 'LPS Kwanza', last: p[0]?.last ?? '', at: p[0]?.at ? p[0].at.toISOString() : '', unread: Number(p[0]?.unread ?? 0), canSend: true, platform: true }, ...out];
  }
  async associateThread(a: AssociateRow, companyCode: string) {
    if (companyCode === KW_PLATFORM_CODE) {
      await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_messages')} SET "readAt" = now() WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${KW_PLATFORM_ID}::uuid AND sender = 'PLATFORM' AND "readAt" IS NULL`);
      await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_notifications')} SET "readAt" = now() WHERE "associateId" = ${a.id}::uuid AND kind = 'MESSAGE' AND link = ${`#/mensagens/${KW_PLATFORM_CODE}`} AND "readAt" IS NULL`).catch(() => undefined);
      return this.thread(a.id, KW_PLATFORM_ID);
    }
    const c = await this.companyByCode(companyCode);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_messages')} SET "readAt" = now() WHERE "associateId" = ${a.id}::uuid AND "companyId" = ${c.id}::uuid AND sender = 'COMPANY' AND "readAt" IS NULL`);
    // Abrir a conversa marca como lidos os avisos dessa conversa.
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_notifications')} SET "readAt" = now() WHERE "associateId" = ${a.id}::uuid AND kind = 'MESSAGE' AND link = ${`#/mensagens/${c.code}`} AND "readAt" IS NULL`).catch(() => undefined);
    return this.thread(a.id, c.id);
  }
  /** `viaWhatsapp`: a mensagem veio do WhatsApp do associado (número provado pela Meta) — só então
   *  o número dele exclui alguém da equipa da cópia (um número escrito à mão não silencia ninguém). */
  async associateSend(a: AssociateRow, companyCode: string, body: string, viaWhatsapp = false) {
    const own = viaWhatsapp ? a.phone : null;
    const text = (body ?? '').trim().slice(0, 2000);
    if (!text) throw new BadRequestException('Escreva a mensagem.');
    if (companyCode === KW_PLATFORM_CODE) {
      await this.prisma.$executeRaw(Prisma.sql`INSERT INTO ${T('kwanza_messages')} (id, "associateId", "companyId", sender, "senderName", body, "createdAt") VALUES (gen_random_uuid(), ${a.id}::uuid, ${KW_PLATFORM_ID}::uuid, 'ASSOCIATE', ${a.name}, ${text}, now())`);
      // Super Admin: WhatsApp (pode responder ali) e notificação.
      void this.fanout.converseToAdmins(`Mensagem de ${a.name} (associado ${a.code}) no LPS Kwanza\n\n«${text.slice(0, 1200)}»`,
        `${PANEL}/?s=kwanza-chats&ref=${encodeURIComponent(a.id)}`, { kind: 'KW_PL', schema: null, target: a.id }, own).catch(() => undefined);
      return this.thread(a.id, KW_PLATFORM_ID);
    }
    const c = await this.companyByCode(companyCode);
    if (!(await this.canTalk(a.id, c.id))) throw new ForbiddenException('Só pode escrever a esta empresa depois de estar associado a pelo menos um produto dela.');
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO ${T('kwanza_messages')} (id, "associateId", "companyId", sender, "senderName", body, "createdAt") VALUES (gen_random_uuid(), ${a.id}::uuid, ${c.id}::uuid, 'ASSOCIATE', ${a.name}, ${text}, now())`);
    await this.adminNotes.push(c.schemaName, { kind: 'KWANZA_MESSAGE', title: `Mensagem de ${a.name}`, body: text.slice(0, 700), section: 'kwanza', ref: `chat:${a.id}`,
      reply: { kind: 'KW_CO', schema: c.schemaName, target: a.id }, push: 'message', exceptPhone: own });
    return this.thread(a.id, c.id);
  }
  private async thread(associateId: string, companyId: string) {
    const rows = await this.prisma.$queryRaw<{ id: string; sender: string; senderName: string; body: string; createdAt: Date }[]>(Prisma.sql`
      SELECT id, sender, "senderName", body, "createdAt" FROM ${T('kwanza_messages')} WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid ORDER BY "createdAt" ASC LIMIT 500`);
    return rows.map((r) => ({ id: r.id, sender: r.sender, senderName: r.senderName, body: r.body, createdAt: r.createdAt.toISOString() }));
  }
  /* ── LPS Kwanza (Super Admin) ↔ associados ── */
  async platformChats() {
    const rows = await this.prisma.$queryRaw<{ aid: string; name: string; phone: string; code: string; photo: string | null; last: string; at: Date; unread: bigint }[]>(Prisma.sql`
      SELECT a.id::text AS aid, a.name, a.phone, a.code, a."photoUrl" AS photo,
        (SELECT body FROM ${T('kwanza_messages')} x WHERE x."associateId" = a.id AND x."companyId" = ${KW_PLATFORM_ID}::uuid ORDER BY "createdAt" DESC LIMIT 1) AS last,
        MAX(m."createdAt") AS at, COUNT(*) FILTER (WHERE m.sender = 'ASSOCIATE' AND m."readAt" IS NULL) AS unread
      FROM ${T('kwanza_messages')} m JOIN ${T('kwanza_associates')} a ON a.id = m."associateId"
      WHERE m."companyId" = ${KW_PLATFORM_ID}::uuid GROUP BY a.id ORDER BY at DESC LIMIT 500`);
    return rows.map((r) => ({ associateId: r.aid, name: r.name, phone: r.phone, code: r.code, photoUrl: r.photo, last: r.last, at: r.at.toISOString(), unread: Number(r.unread) }));
  }
  async platformThread(associateId: string) {
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_messages')} SET "readAt" = now() WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${KW_PLATFORM_ID}::uuid AND sender = 'ASSOCIATE' AND "readAt" IS NULL`);
    return this.thread(associateId, KW_PLATFORM_ID);
  }
  async platformSend(associateId: string, body: string, senderPhone: string | null = null) {
    const text = (body ?? '').trim().slice(0, 2000);
    if (!text) throw new BadRequestException('Escreva a mensagem.');
    const ok = await this.prisma.$queryRaw<{ n: number; phone: string | null }[]>(Prisma.sql`SELECT 1 AS n, phone FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid AND status <> 'DELETED'`);
    if (!ok.length) throw new NotFoundException('Associado não encontrado.');
    // Pelo painel do Super Admin (contas sem telefone): com UM só número de admin configurado,
    // quem escreve é esse admin — o associado com esse mesmo número não recebe o eco no WhatsApp.
    // Com vários admins não se presume ninguém (ninguém fica sem a mensagem por engano).
    if (!senderPhone && ok[0].phone) {
      const mine = await this.fanout.waAdminNumbers().catch(() => [] as string[]);
      if (mine.length === 1 && samePhone(mine[0], ok[0].phone)) senderPhone = ok[0].phone;
    }
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO ${T('kwanza_messages')} (id, "associateId", "companyId", sender, "senderName", body, "createdAt") VALUES (gen_random_uuid(), ${associateId}::uuid, ${KW_PLATFORM_ID}::uuid, 'PLATFORM', 'LPS Kwanza', ${text}, now())`);
    await this.notifyAssociate(associateId, { kind: 'MESSAGE', title: 'Mensagem do LPS Kwanza', body: text.slice(0, 700), link: `#/mensagens/${KW_PLATFORM_CODE}` }, KW_PLATFORM_CODE, senderPhone);
    return this.thread(associateId, KW_PLATFORM_ID);
  }
  async companyChats(companyId: string) {
    const rows = await this.prisma.$queryRaw<{ aid: string; name: string; phone: string; photo: string | null; last: string; at: Date; unread: bigint }[]>(Prisma.sql`
      SELECT a.id::text AS aid, a.name, a.phone, a."photoUrl" AS photo,
        (SELECT body FROM ${T('kwanza_messages')} x WHERE x."associateId" = a.id AND x."companyId" = ${companyId}::uuid ORDER BY "createdAt" DESC LIMIT 1) AS last,
        MAX(m."createdAt") AS at, COUNT(*) FILTER (WHERE m.sender = 'ASSOCIATE' AND m."readAt" IS NULL) AS unread
      FROM ${T('kwanza_messages')} m JOIN ${T('kwanza_associates')} a ON a.id = m."associateId"
      WHERE m."companyId" = ${companyId}::uuid GROUP BY a.id ORDER BY at DESC`);
    return rows.map((r) => ({ associateId: r.aid, name: r.name, phone: r.phone, photoUrl: r.photo, last: r.last, at: r.at.toISOString(), unread: Number(r.unread) }));
  }
  async companyThread(companyId: string, associateId: string) {
    await this.prisma.$executeRaw(Prisma.sql`UPDATE ${T('kwanza_messages')} SET "readAt" = now() WHERE "associateId" = ${associateId}::uuid AND "companyId" = ${companyId}::uuid AND sender = 'ASSOCIATE' AND "readAt" IS NULL`);
    const co = await this.prisma.company.findUnique({ where: { id: companyId }, select: { schemaName: true } });
    if (co?.schemaName) {
      await this.prisma.runInTenant(co.schemaName, (tx) => tx.$executeRaw(Prisma.sql`UPDATE admin_notifications SET read_at = now() WHERE kind = 'KWANZA_MESSAGE' AND ref = ${`chat:${associateId}`} AND read_at IS NULL`)).catch(() => undefined);
    }
    return this.thread(associateId, companyId);
  }
  /** Telefone do membro da equipa que escreve (para não lhe devolver a própria mensagem). */
  staffPhone(schema: string, userId: string | null | undefined) { return this.fanout.userPhone(schema, userId); }

  async companySend(companyId: string, associateId: string, senderName: string, body: string, senderPhone: string | null = null) {
    const text = (body ?? '').trim().slice(0, 2000);
    if (!text) throw new BadRequestException('Escreva a mensagem.');
    const ok = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT 1 AS n FROM ${T('kwanza_associates')} WHERE id = ${associateId}::uuid`);
    if (!ok.length) throw new NotFoundException('Associado não encontrado.');
    const c = await this.prisma.company.findUnique({ where: { id: companyId } });
    await this.prisma.$executeRaw(Prisma.sql`INSERT INTO ${T('kwanza_messages')} (id, "associateId", "companyId", sender, "senderName", body, "createdAt") VALUES (gen_random_uuid(), ${associateId}::uuid, ${companyId}::uuid, 'COMPANY', ${c?.name ?? senderName}, ${text}, now())`);
    await this.notifyAssociate(associateId, { kind: 'MESSAGE', title: `Mensagem de ${c?.name ?? 'uma empresa'}`, body: text.slice(0, 700), link: `#/mensagens/${c?.code ?? ''}` }, c?.code ?? null, senderPhone);
    return this.thread(associateId, companyId);
  }
}
