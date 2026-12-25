import { aoPhone, PHONE_HELP } from '../common/phone';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  Optional,
} from '@nestjs/common';
import type { JwtPayload, RoleName } from '@nexus/types';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantUserRepository, type TenantUser } from '../tenancy/tenant-user.repository';
import { AuditService } from '../audit/audit.service';
import { ROLE_LEVEL, Role } from '../rbac/roles.enum';
import { PasswordService } from './password.service';
import { TwoFaService } from './twofa.service';
import { TwoFactorService } from '../security/two-factor.service';
import { TokenService, TokenPair } from './token.service';
import { GoogleAuthService } from './google-auth.service';
import { FacebookAuthService } from './facebook-auth.service';
import { OfflineCredentialsService, type OfflineBundle } from './offline-credentials.service';
import { MailService } from '../common/mail/mail.service';
import { NotifyFanoutService } from '../common/notify/notify-fanout.service';
import { PlatformLoginDto, TenantLoginDto } from './dto/auth.dto';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { StaffPassService } from './staff-pass.service';

/** Resultado do envio da recuperação: SENT (e-mail aceite), ACCEPTED (WhatsApp aceite pela Meta; seguir por `track`) ou FAILED. */
export type ResetDelivery = { status: 'SENT' | 'ACCEPTED' | 'FAILED'; error?: string; track?: string; to?: string; /** Também saiu por SMS, direto para o número. */ sms?: boolean };

interface RequestCtx {
  ip?: string | null;
  userAgent?: string | null;
}

/** Mensagem amigável de bloqueio temporário, com o tempo que falta. */
function lockMessage(until: Date): string {
  const secs = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  const human = secs >= 60 ? `${Math.ceil(secs / 60)} min` : `${secs} s`;
  return `Conta bloqueada temporariamente por tentativas falhadas. Tente novamente dentro de ${human} ou peça ao gestor para desbloquear o acesso.`;
}

/** Hash do código do telemóvel (ligado ao utilizador: o mesmo código noutra conta não serve). */
function phoneCodeHash(userId: string, code: string): string {
  return createHash('sha256').update(`phone:${userId}:${code}`).digest('hex');
}

/** E-mail parcialmente escondido (ex.: lo***0@gmail.com). */
function maskEmail(e: string | null): string | null {
  if (!e) return null;
  const [u, d] = e.split('@');
  if (!d) return null;
  return `${u.length > 3 ? u.slice(0, 2) : u.slice(0, 1)}***${u.length > 4 ? u.slice(-1) : ''}@${d}`;
}

/** Porque é que ninguém entra numa empresa que não está a funcionar. */
const companyClosed = (status: string): string => (status === 'SUSPENDED' ? 'Esta empresa está suspensa. Fale com o apoio do LPS Vendas.'
  : status === 'CANCELLED' ? 'Esta empresa foi cancelada.' : status === 'PENDING' ? 'Esta empresa ainda espera aprovação.' : 'Esta empresa não está ativa.');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantUsers: TenantUserRepository,
    private readonly passwords: PasswordService,
    private readonly twoFa: TwoFaService,
    private readonly twoFactor: TwoFactorService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly google: GoogleAuthService,
    private readonly mail: MailService,
    private readonly offlineCreds: OfflineCredentialsService,
    private readonly facebook: FacebookAuthService,
    private readonly passes: StaffPassService,
    @Optional() private readonly fanout?: NotifyFanoutService,
  ) {}

  /**
   * ENTRAR COM O PASS (cartão com QR/código de barras): serve funcionários, gestores e
   * Super Admin. O pass substitui a senha/PIN; quem tem verificação em 2 passos continua
   * a ter de pôr o código (o mesmo pedido «TwoFaRequired» do login normal).
   */
  async passLogin(
    dto: { code: string; twoFaToken?: string; twoFaResend?: boolean },
    ctx: RequestCtx,
  ): Promise<TokenPair & { kind: 'TENANT' | 'PLATFORM'; companyCode?: string; companyName?: string }> {
    const p = await this.passes.resolve(dto.code);
    if (!p) {
      await this.audit.record({ actorType: 'TENANT', actorId: null, action: 'LOGIN_FAILED_PASS', entity: 'Pass', entityId: null, ip: ctx.ip });
      throw new UnauthorizedException('Pass inválido ou já substituído. Peça um pass novo ao gestor.');
    }
    if (p.kind === 'PLATFORM') {
      const user = await this.prisma.platformUser.findUnique({ where: { id: p.userId } });
      if (!user || !user.isActive) throw new UnauthorizedException('Pass inválido ou conta inativa.');
      const twoFaVerified = (await this.twoFactor.gate(TwoFactorService.platform(user.id), 'LOGIN', dto.twoFaToken, dto.twoFaResend === true))
        || this.checkTwoFa(user.twoFaEnabled, user.twoFaSecret, dto.twoFaToken);
      await this.prisma.platformUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await this.audit.record({ actorType: 'PLATFORM', actorId: user.id, action: 'LOGIN_SUCCESS_PASS', entity: 'PlatformUser', entityId: user.id, ip: ctx.ip });
      const pair = await this.tokens.issuePair({ sub: user.id, email: user.email, role: user.role as RoleName, subjectType: 'PLATFORM', twoFaVerified }, ctx);
      return { ...pair, kind: 'PLATFORM' };
    }
    const company = p.companyId ? await this.prisma.company.findUnique({ where: { id: p.companyId } }) : null;
    if (!company) throw new UnauthorizedException('Pass inválido.');
    if (company.status === 'SUSPENDED' || company.status === 'CANCELLED') throw new ForbiddenException(companyClosed(company.status));
    const user = await this.tenantUsers.findById(company.schemaName, p.userId);
    if (!user || !user.is_active) throw new UnauthorizedException('Pass inválido ou funcionário inativo.');
    if (user.locked_until && user.locked_until > new Date()) throw new ForbiddenException(lockMessage(user.locked_until));
    const twoFaVerified = (await this.twoFactor.gate(TwoFactorService.tenant(company.schemaName, user.id), 'LOGIN', dto.twoFaToken, dto.twoFaResend === true))
      || this.checkTwoFa(user.two_fa_enabled, user.two_fa_secret, dto.twoFaToken);
    await this.tenantUsers.markLoginSuccess(company.schemaName, user.id);
    await this.audit.record({ actorType: 'TENANT', actorId: user.id, tenantSchema: company.schemaName, action: 'LOGIN_SUCCESS_PASS', entity: 'User', entityId: user.id, ip: ctx.ip });
    const pair = await this.tokens.issuePair({
      sub: user.id, email: user.email, name: user.name, role: user.role, subjectType: 'TENANT',
      tenantId: company.id, tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined, storeName: user.store_name ?? undefined, twoFaVerified,
    }, ctx);
    return { ...pair, kind: 'TENANT', companyCode: company.code, companyName: company.name };
  }

  /** Desbloqueio do ecrã com o pass: só aceita o pass da PRÓPRIA conta com sessão aberta. */
  async verifyPass(user: JwtPayload, code: string): Promise<{ ok: boolean }> {
    const p = await this.passes.resolve(code).catch(() => null);
    if (!p || p.userId !== user.sub) return { ok: false };
    if (user.subjectType === 'PLATFORM') return { ok: p.kind === 'PLATFORM' };
    return { ok: p.kind === 'TENANT' && !!user.tenantId && p.companyId === user.tenantId };
  }

  /**
   * Pacote de credenciais offline da empresa do utilizador autenticado.
   * É o que permite a um aparelho entrar sem rede com QUALQUER utilizador da
   * empresa — não só com quem já lá escreveu a senha uma vez.
   */
  async offlineBundle(user: JwtPayload): Promise<OfflineBundle> {
    if (user.subjectType !== 'TENANT' || !user.tenantSchema || !user.tenantId) {
      throw new ForbiddenException('Só disponível para utilizadores de empresa.');
    }
    const company = await this.prisma.company.findUnique({ where: { id: user.tenantId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');
    const full = await this.offlineCreds.bundle(user.tenantSchema, company.code, company.name);
    // SEGURANÇA (AUD-009): o aparelho recebe SÓ o verificador de quem pede. Um PIN de
    // 6 dígitos parte-se offline em minutos a partir do verificador — dar os dos
    // colegas permitia a um caixa descobrir o PIN de outro e vender em nome dele.
    // Um colega continua a entrar sem rede em qualquer posto onde já tenha entrado
    // COM rede (cofre local da app); as apps ignoram quem não vem no pacote.
    const users = full.users.filter((u) => u.id === user.sub);
    return { ...full, users };
  }

  // ─── Preferências do utilizador (tema por perfil) ───────────
  /** Temas profissionais (os de cores fortes foram retirados). O padrão é o Claro. */
  private static readonly THEME_WHITELIST = new Set(['claro', 'profissional', 'grafite', 'meianoite']);
  /** Tema guardado → tema válido (vazio ou retirado = Claro). */
  private static themeOrDefault(t: string | null | undefined): string {
    return t && AuthService.THEME_WHITELIST.has(t) ? t : 'claro';
  }

  /** Tema guardado para o utilizador autenticado (vazio = padrão). */
  async getPreferences(user: JwtPayload): Promise<{ theme: string }> {
    try {
      if (user.subjectType === 'PLATFORM') {
        const pu = await this.prisma.platformUser.findUnique({
          where: { id: user.sub },
          select: { theme: true },
        });
        return { theme: AuthService.themeOrDefault(pu?.theme) };
      }
      const theme = await this.tenantUsers.getTheme(user.tenantSchema!, user.sub);
      return { theme: AuthService.themeOrDefault(theme) };
    } catch {
      return { theme: 'claro' };
    }
  }

  /**
   * Foto do utilizador autenticado, para TODOS os sítios com perfil (menu da
   * conta, ecrã de bloqueio, login seguinte). Usa a foto do utilizador e, se não
   * houver, a da ficha de funcionário ligada a este login. Nunca falha o pedido.
   */
  async getMyPhoto(user: JwtPayload): Promise<{ photoUrl: string | null }> {
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) {
      const p = await this.prisma.platformUser.findUnique({ where: { id: user.sub }, select: { photoUrl: true } }).catch(() => null);
      return { photoUrl: p?.photoUrl || null };
    }
    try {
      const rows = await this.prisma.runInTenant(user.tenantSchema, (tx) =>
        tx.$queryRaw<{ photo_url: string | null }[]>(Prisma.sql`
          SELECT COALESCE(
                   NULLIF(u.photo_url, ''),
                   (SELECT NULLIF(e.photo_url, '') FROM employees e
                     WHERE e.user_id = u.id AND e.photo_url IS NOT NULL AND e.photo_url <> ''
                     ORDER BY e.updated_at DESC LIMIT 1)
                 ) AS photo_url
            FROM users u WHERE u.id = ${user.sub}::uuid LIMIT 1`),
      );
      return { photoUrl: rows[0]?.photo_url ?? null };
    } catch {
      return { photoUrl: null };
    }
  }

  /**
   * O próprio perfil (nome/foto). Antes a página usava a rota de gestão de funcionários,
   * que exige sessão de empresa e papel de administrador: o Super Admin e os gerentes
   * recebiam «Esta operação exige uma sessão de empresa».
   */
  async setMyProfile(user: JwtPayload, p: { name?: string; photoUrl?: string | null }): Promise<{ name: string | null; photoUrl: string | null }> {
    const name = p.name?.trim() || undefined;
    const photo = p.photoUrl === undefined ? undefined : p.photoUrl || null;
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) {
      const r = await this.prisma.platformUser.update({ where: { id: user.sub }, data: { ...(name ? { name } : {}), ...(photo !== undefined ? { photoUrl: photo } : {}) }, select: { name: true, photoUrl: true } });
      return { name: r.name, photoUrl: r.photoUrl ?? null };
    }
    const sets: Prisma.Sql[] = [];
    if (name) sets.push(Prisma.sql`name = ${name}`);
    if (photo !== undefined) sets.push(Prisma.sql`photo_url = ${photo}`);
    if (!sets.length) return { name: null, photoUrl: (await this.getMyPhoto(user)).photoUrl };
    const rows = await this.prisma.runInTenant(user.tenantSchema, (tx) =>
      tx.$queryRaw<{ name: string; photo_url: string | null }[]>(Prisma.sql`
        UPDATE users SET ${Prisma.join(sets, ', ')}, updated_at = now() WHERE id = ${user.sub}::uuid RETURNING name, photo_url`));
    if (!rows[0]) throw new NotFoundException('Utilizador não encontrado.');
    return { name: rows[0].name, photoUrl: rows[0].photo_url ?? null };
  }

  /** Telemóvel e canais de aviso do próprio utilizador (só utilizadores de empresa). */
  async getMyNotify(user: JwtPayload): Promise<{ supported: boolean; phone: string | null; phoneVerified: boolean; email: string | null; codeChannels: { email: boolean; whatsapp: boolean; waLink: boolean }; phoneRequired: boolean; notifyEmail: boolean; notifyWhatsapp: boolean; channels: { email: boolean; whatsapp: boolean; sms: boolean } }> {
    const channels = await this.recoveryChannels();
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) return { supported: false, phone: null, phoneVerified: true, email: null, codeChannels: { email: false, whatsapp: false, waLink: false }, phoneRequired: false, notifyEmail: false, notifyWhatsapp: false, channels };
    const rows = await this.prisma.runInTenant(user.tenantSchema, (tx) => tx.$queryRaw<{ phone: string | null; email: string | null; verified: boolean }[]>(Prisma.sql`
      SELECT phone, email, (phone_verified_at IS NOT NULL AND phone_verified_num = right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9)) AS verified FROM users WHERE id = ${user.sub}::uuid`));
    const r = rows[0];
    // Avisos OBRIGATÓRIOS pelos dois canais (já não se desligam no perfil).
    // Canais por onde o código de confirmação pode sair (sem nenhum, o painel não bloqueia a pessoa).
    // O código por WhatsApp só chega a números novos com o modelo aprovado pela Meta. Até lá o
    // telemóvel fica OPCIONAL («Mais tarde»); quando a Meta aprovar passa sozinho a obrigatório.
    const tpl = channels.whatsapp ? await this.fanout?.whatsappTemplateState().catch(() => null) ?? null : false;
    const waOk = tpl === true || channels.sms;
    // Confirmar ENVIANDO uma mensagem ao número da plataforma: não precisa de modelo aprovado nem
    // da verificação da empresa na Meta (a mensagem recebida prova que o WhatsApp é da pessoa).
    const waLink = channels.whatsapp && !!(process.env.WHATSAPP_APP_SECRET ?? '').trim() && !!(await this.fanout?.waBusinessNumber().catch(() => null));
    const codeChannels = { email: channels.email && !!r?.email, whatsapp: waOk, waLink };
    // «Não se sabe» (a Meta não respondeu) não abre o «Mais tarde»: só um «não aprovado» confirmado.
    const phoneRequired = tpl !== false;
    return { supported: true, phone: r?.phone ?? null, phoneVerified: !!(r?.phone && r.verified), email: maskEmail(r?.email ?? null), codeChannels, phoneRequired, notifyEmail: true, notifyWhatsapp: true, channels };
  }

  /**
   * TELEMÓVEL CONFIRMADO (obrigatório): envia um código de 6 dígitos por WhatsApp ou e-mail
   * para o número indicado. O código vale 10 minutos; 8 tentativas por meia hora (acumulam entre reenvios); um envio por minuto.
   * Trocar um número JÁ confirmado por outro pede a senha ou o PIN (uma sessão roubada não chega).
   */
  async sendPhoneCode(user: JwtPayload, p: { phone: string; channel: string; password?: string }): Promise<{ sent: 'whatsapp' | 'email'; to: string }> {
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) throw new BadRequestException('Só para utilizadores de empresa.');
    const schema = user.tenantSchema;
    const t = aoPhone(p.phone);
    if (!t) throw new BadRequestException(PHONE_HELP);
    const channel = p.channel === 'email' ? 'email' : 'whatsapp';
    if (await this.tenantUsers.phoneTakenByOther(schema, t, user.sub)) throw new BadRequestException('Este telemóvel já está noutra conta desta empresa.');
    const cur = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ phone: string | null; email: string | null; has_secret: boolean; blocked: boolean }[]>(Prisma.sql`
      SELECT phone, email, (phone_code_tries >= 8 AND phone_code_sent_at > now() - interval '30 minutes') AS blocked,
        (password_hash IS NOT NULL AND password_hash <> '') OR (pin_hash IS NOT NULL AND pin_hash <> '') AS has_secret
      FROM users WHERE id = ${user.sub}::uuid`)))[0];
    if (!cur) throw new BadRequestException('Conta não encontrada.');
    if (cur.blocked) throw new BadRequestException('Demasiadas tentativas erradas. Peça um novo código daqui a 30 minutos.');
    const sms = channel === 'whatsapp' && !!(await this.fanout?.smsReady());
    if (channel === 'whatsapp' && !sms && !(await this.fanout?.whatsappTemplateApproved().catch(() => false))) {
      throw new BadRequestException('O código por WhatsApp ainda não está disponível. Escolha receber por e-mail.');
    }
    // Mesma regra do perfil: pôr um número DIFERENTE do guardado pede a senha ou o PIN (uma sessão
    // roubada não chega para ligar o telemóvel de outra pessoa). Confirmar o número já guardado não pede.
    if (aoPhone(cur.phone ?? '') !== t && (cur.has_secret || /\d/.test(cur.phone ?? ''))) {
      const secret = p.password ?? '';
      const ok = (await this.verifyPassword(user, secret)).ok || (/^\d{4,8}$/.test(secret) && (await this.verifyPin(user, secret)).ok);
      if (!ok) throw new ForbiddenException('Confirme com a sua senha atual (ou o PIN da caixa).');
    }
    // Um envio por minuto, reservado de forma atómica (dois pedidos em paralelo não passam os dois).
    const slot = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE users SET phone_code_sent_at = now(),
        -- As tentativas acumulam entre reenvios (8 por meia hora), para o reenvio não dar mais palpites.
        phone_code_tries = CASE WHEN phone_code_sent_at IS NULL OR phone_code_sent_at < now() - interval '30 minutes' THEN 0 ELSE phone_code_tries END
      WHERE id = ${user.sub}::uuid
        AND (phone_code_sent_at IS NULL OR phone_code_sent_at <= now() - interval '60 seconds') RETURNING id::text AS id`));
    if (!slot.length) throw new BadRequestException('Aguarde um minuto antes de pedir outro código.');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const company = (await this.prisma.company.findFirst({ where: { schemaName: schema }, select: { name: true } }).catch(() => null))?.name ?? 'LPS Vendas';
    const text = `O seu código de confirmação do telemóvel é ${code}. Válido 10 minutos. Não o partilhe com ninguém.`;
    let sent = false;
    // Modelo de AUTENTICAÇÃO da Meta (chega a qualquer número; os de marketing não servem para códigos).
    // Com o SMS ligado sai também por SMS: basta um deles chegar.
    if (channel === 'whatsapp') sent = (await Promise.all([this.fanout?.whatsappCode(t, code).catch(() => false), sms ? this.fanout?.smsTo(t, text, 'code') : false])).some(Boolean);
    else if (cur.email) sent = await this.mail.send(cur.email, `${company}: código de confirmação do telemóvel`, `${text}\n\n— ${company} · LPS Vendas`).then(() => true, () => false);
    if (!sent) {
      // Falhou: liberta o minuto (sem apagar a janela das tentativas) para tentar já pelo outro canal.
      await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET phone_code_sent_at = now() - interval '61 seconds' WHERE id = ${user.sub}::uuid`)).catch(() => undefined);
      throw new BadRequestException(channel === 'whatsapp'
        ? 'Não foi possível enviar o código para o telemóvel. Escolha receber o código por e-mail.'
        : 'Não foi possível enviar o e-mail. Escolha receber o código por WhatsApp.');
    }
    await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`
      UPDATE users SET phone_pending = ${t}, phone_code_hash = ${phoneCodeHash(user.sub, code)}, phone_code_exp = now() + interval '10 minutes',
        phone_code_sent_at = now(), updated_at = now() WHERE id = ${user.sub}::uuid`));
    return { sent: channel, to: channel === 'whatsapp' ? `+244 ${t.slice(0, 3)} *** ${t.slice(-3)}` : (maskEmail(cur.email) ?? '') };
  }

  private waCodesTable: Promise<unknown> | null = null;
  private ensureWaCodes(): Promise<unknown> {
    this.waCodesTable ??= this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.phone_wa_codes (
        code_hash TEXT PRIMARY KEY,
        schema_name TEXT NOT NULL,
        user_id UUID NOT NULL,
        phone TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).catch((e) => { this.waCodesTable = null; throw e; });
    return this.waCodesTable;
  }

  /**
   * CONFIRMAR PELO WHATSAPP (sem modelo da Meta): gera um código e devolve o link wa.me para a
   * pessoa ENVIAR «LPS 123456» ao número da plataforma. O webhook recebe a mensagem e, se vier do
   * número indicado, confirma-o (WaBridgeService.confirmPhoneByWa). Válido 10 minutos.
   */
  async startPhoneWa(user: JwtPayload, p: { phone: string; password?: string }): Promise<{ link: string; text: string; to: string }> {
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) throw new BadRequestException('Só para utilizadores de empresa.');
    const schema = user.tenantSchema;
    const t = aoPhone(p.phone);
    if (!t) throw new BadRequestException(PHONE_HELP);
    const biz = await this.fanout?.waBusinessNumber().catch(() => null);
    if (!biz || !(process.env.WHATSAPP_APP_SECRET ?? '').trim()) throw new BadRequestException('A confirmação pelo WhatsApp não está disponível. Escolha receber o código por e-mail.');
    if (await this.tenantUsers.phoneTakenByOther(schema, t, user.sub)) throw new BadRequestException('Este telemóvel já está noutra conta desta empresa.');
    const cur = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ phone: string | null; has_secret: boolean }[]>(Prisma.sql`
      SELECT phone, (password_hash IS NOT NULL AND password_hash <> '') OR (pin_hash IS NOT NULL AND pin_hash <> '') AS has_secret
      FROM users WHERE id = ${user.sub}::uuid`)))[0];
    if (!cur) throw new BadRequestException('Conta não encontrada.');
    // Mesma regra do envio do código: um número DIFERENTE do guardado pede a senha ou o PIN.
    if (aoPhone(cur.phone ?? '') !== t && (cur.has_secret || /\d/.test(cur.phone ?? ''))) {
      const secret = p.password ?? '';
      const ok = (await this.verifyPassword(user, secret)).ok || (/^\d{4,8}$/.test(secret) && (await this.verifyPin(user, secret)).ok);
      if (!ok) throw new ForbiddenException('Confirme com a sua senha atual (ou o PIN da caixa).');
    }
    await this.ensureWaCodes();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    // O hash liga o código ao NÚMERO: só uma mensagem vinda desse número o encontra.
    const hash = createHash('sha256').update(`wa-phone:${t}:${code}`).digest('hex');
    // Um código ativo por pessoa (o anterior deixa de servir) e limpeza dos antigos.
    await this.prisma.$executeRaw(Prisma.sql`DELETE FROM public.phone_wa_codes WHERE (schema_name = ${schema} AND user_id = ${user.sub}::uuid) OR expires_at < now() - interval '1 day'`);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.phone_wa_codes (code_hash, schema_name, user_id, phone, expires_at)
      VALUES (${hash}, ${schema}, ${user.sub}::uuid, ${t}, now() + interval '10 minutes')
      ON CONFLICT (code_hash) DO UPDATE SET schema_name = EXCLUDED.schema_name, user_id = EXCLUDED.user_id, phone = EXCLUDED.phone, expires_at = EXCLUDED.expires_at, created_at = now()`);
    const text = `LPS ${code}`;
    return { link: `https://wa.me/${biz}?text=${encodeURIComponent(text)}`, text, to: `+244 ${t.slice(0, 3)} *** ${t.slice(-3)}` };
  }

  /** Confirma o código: o número fica guardado e confirmado. */
  async verifyPhoneCode(user: JwtPayload, code: string) {
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) throw new BadRequestException('Só para utilizadores de empresa.');
    const schema = user.tenantSchema;
    const r = (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ pending: string | null; hash: string | null; valid: boolean; tries: number }[]>(Prisma.sql`
      SELECT phone_pending AS pending, phone_code_hash AS hash, (phone_code_exp IS NOT NULL AND phone_code_exp > now()) AS valid, phone_code_tries AS tries
      FROM users WHERE id = ${user.sub}::uuid`)))[0];
    if (!r?.pending || !r.hash || !r.valid) throw new BadRequestException('O código expirou. Peça um novo.');
    // Conta a tentativa ANTES de comparar e de forma atómica (pedidos paralelos não passam do limite).
    const tryOk = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE users SET phone_code_tries = phone_code_tries + 1 WHERE id = ${user.sub}::uuid AND phone_code_tries < 8 RETURNING id::text AS id`));
    if (!tryOk.length) throw new BadRequestException('Demasiadas tentativas erradas. Peça um novo código daqui a 30 minutos.');
    const a = Buffer.from(phoneCodeHash(user.sub, String(code ?? '').trim()));
    const b = Buffer.from(r.hash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new BadRequestException('Código errado.');
    }
    if (await this.tenantUsers.phoneTakenByOther(schema, r.pending, user.sub)) throw new BadRequestException('Este telemóvel já está noutra conta desta empresa.');
    // Atómico: só grava se o código ainda for o mesmo (sem reenvio pelo meio) e se o número não
    // tiver sido confirmado por outra conta entretanto.
    const n = await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(Prisma.sql`
      UPDATE users u SET phone = phone_pending, phone_verified_at = now(), phone_verified_num = phone_pending, phone_pending = NULL, phone_code_hash = NULL, phone_code_exp = NULL,
        phone_code_tries = 0, notify_email = TRUE, notify_whatsapp = TRUE, updated_at = now()
      WHERE u.id = ${user.sub}::uuid AND u.phone_code_hash = ${r.hash} AND u.phone_pending = ${r.pending}
        AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id <> u.id AND o.is_active = TRUE
          AND right(regexp_replace(coalesce(o.phone, ''), '\\D', '', 'g'), 9) = u.phone_pending)`));
    if (!n) throw new BadRequestException('O código mudou ou o número já está noutra conta. Peça um novo código.');
    await this.audit.record({ actorType: 'TENANT', actorId: user.sub, tenantSchema: schema, action: 'PHONE_VERIFIED', entity: 'User', entityId: user.sub, after: { phone: `***${r.pending.slice(-3)}` } }).catch(() => undefined);
    return this.getMyNotify(user);
  }

  async setMyNotify(user: JwtPayload, p: { phone?: string; password?: string; notifyEmail?: boolean; notifyWhatsapp?: boolean }) {
    if (user.subjectType === 'PLATFORM' || !user.tenantSchema) throw new BadRequestException('Os avisos por email/WhatsApp são para utilizadores de empresa.');
    const sets: Prisma.Sql[] = [];
    if (p.phone !== undefined) {
      // Obrigatório e com 9 dígitos (serve para entrar, recuperar a conta e receber avisos por WhatsApp).
      const t = aoPhone(p.phone);
      if (!t) throw new BadRequestException(PHONE_HELP);
      if (await this.tenantUsers.phoneTakenByOther(user.tenantSchema, t, user.sub)) {
        throw new BadRequestException('Este telemóvel já está noutra conta desta empresa.');
      }
      // O telemóvel recupera a conta: mudá-lo pede a senha atual (uma sessão roubada não chega).
      const stored = (await this.getMyNotify(user)).phone ?? '';
      const cur = aoPhone(stored) ?? '';
      // Aceita a senha OU o PIN da caixa (quem entra por Google/Facebook pode não ter senha local).
      const secret = p.password ?? '';
      // Pede-se SEMPRE prova (senha ou PIN) quando a conta tem uma: uma sessão roubada não chega
      // para pôr o número de outra pessoa. Só contas sem senha nem PIN (entram por Google/Facebook)
      // guardam o 1.º número apenas com a sessão.
      const creds = await this.prisma.runInTenant(user.tenantSchema, (tx) => tx.$queryRaw<{ has: boolean }[]>(Prisma.sql`
        SELECT (password_hash IS NOT NULL AND password_hash <> '') OR (pin_hash IS NOT NULL AND pin_hash <> '') AS has FROM users WHERE id = ${user.sub}::uuid`));
      const hasSecret = !!creds[0]?.has;
      const needsProof = t !== cur && (hasSecret || /\d/.test(stored));
      const ok = !needsProof || (await this.verifyPassword(user, secret)).ok || (/^\d{4,8}$/.test(secret) && (await this.verifyPin(user, secret)).ok);
      if (!ok) {
        throw new ForbiddenException('Confirme com a sua senha atual (ou o PIN da caixa) para mudar o telemóvel.');
      }
      // Número novo = por confirmar (código por WhatsApp ou e-mail).
      sets.push(Prisma.sql`phone = ${t}`);
      // e apaga um código pendente (um código antigo não pode trocar o número acabado de pôr).
      if (t !== cur) sets.push(Prisma.sql`phone_verified_at = NULL`, Prisma.sql`phone_pending = NULL`, Prisma.sql`phone_code_hash = NULL`, Prisma.sql`phone_code_exp = NULL`);
    }
    // Os dois canais são obrigatórios: repõe-nos ligados (contas que os tinham desligado).
    sets.push(Prisma.sql`notify_email = TRUE`, Prisma.sql`notify_whatsapp = TRUE`);
    if (sets.length) await this.prisma.runInTenant(user.tenantSchema, (tx) => tx.$executeRaw(Prisma.sql`UPDATE users SET ${Prisma.join(sets, ', ')}, updated_at = now() WHERE id = ${user.sub}::uuid`));
    return this.getMyNotify(user);
  }

  /** Grava o tema do utilizador (ignora valores fora da lista). */
  async setPreferences(user: JwtPayload, theme: string): Promise<{ theme: string }> {
    const clean = AuthService.themeOrDefault(theme);
    try {
      if (user.subjectType === 'PLATFORM') {
        await this.prisma.platformUser.update({
          where: { id: user.sub },
          data: { theme: clean },
        });
      } else {
        await this.tenantUsers.setTheme(user.tenantSchema!, user.sub, clean);
      }
    } catch {
      /* best-effort — não falha o pedido por causa da preferência */
    }
    return { theme: clean };
  }

  // ─── Login do Super Admin (plataforma) ──────────────────────
  async platformLogin(
    dto: PlatformLoginDto,
    ctx: RequestCtx,
  ): Promise<TokenPair> {
    const user = await this.prisma.platformUser.findUnique({
      where: { email: dto.email.toLowerCase() },
    });

    const ok =
      user && user.isActive && (await this.passwords.verify(user.passwordHash, dto.password));

    if (!user || !ok) {
      await this.audit.record({
        actorType: 'PLATFORM',
        actorId: user?.id ?? null,
        action: 'LOGIN_FAILED',
        entity: 'PlatformUser',
        entityId: user?.id ?? null,
        ip: ctx.ip,
        after: { email: dto.email },
      });
      throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
    }

    // Verificação em 2 passos por e-mail/WhatsApp (opcional); sem ela, a antiga por aplicação (TOTP).
    const twoFaVerified = (await this.twoFactor.gate(TwoFactorService.platform(user.id), 'LOGIN', dto.twoFaToken, dto.twoFaResend === true))
      || this.checkTwoFa(user.twoFaEnabled, user.twoFaSecret, dto.twoFaToken);

    await this.prisma.platformUser.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role as RoleName,
      subjectType: 'PLATFORM',
      twoFaVerified,
    };

    await this.audit.record({
      actorType: 'PLATFORM',
      actorId: user.id,
      action: 'LOGIN_SUCCESS',
      entity: 'PlatformUser',
      entityId: user.id,
      ip: ctx.ip,
    });

    return this.tokens.issuePair(payload, ctx);
  }

  // ─── Resolução de empresa por código OU e-mail ──────────────
  /**
   * O código da empresa deixou de ser pedido no login: a empresa é encontrada
   * pelo E-MAIL do utilizador (responsável ou qualquer utilizador ativo).
   * Devolve TODOS os candidatos — quem chama decide o que fazer se houver
   * mais do que um (o mesmo e-mail pode existir em várias empresas).
   */
  private async companiesForEmail(email: string) {
    const v = email.trim().toLowerCase();
    const seen = new Set<string>();
    const out: Awaited<ReturnType<typeof this.prisma.company.findMany>> = [];
    const byResponsible = await this.prisma.company.findMany({
      where: { responsibleEmail: { equals: v, mode: 'insensitive' }, status: { notIn: ['SUSPENDED', 'CANCELLED'] } },
      take: 10,
    });
    for (const c of byResponsible) { seen.add(c.id); out.push(c); }
    // E nos utilizadores de TODAS as empresas (operadores/equipa), pelo diretório global.
    const schemas = await this.tenantUsers.tenantsWithEmail(v);
    if (schemas.length > 0) {
      const byUser = await this.prisma.company.findMany({
        where: { schemaName: { in: schemas }, status: { notIn: ['SUSPENDED', 'CANCELLED'] } },
        orderBy: { createdAt: 'asc' },
      });
      for (const c of byUser) if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
    }
    return out;
  }

  /** Empresa por código (compatibilidade) ou, sem código, pelo e-mail dado. */
  private async resolveCompany(companyCode: string | undefined, email: string) {
    if (companyCode) {
      const c = await this.prisma.company.findUnique({ where: { code: companyCode.toLowerCase() } });
      if (!c) throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
      return c;
    }
    const candidates = await this.companiesForEmail(email);
    if (candidates.length === 0) throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
    if (candidates.length > 1) {
      // o frontend mostra um seletor e repete o pedido com companyCode
      throw new BadRequestException({
        message: 'Este e-mail existe em várias empresas. Escolhe a empresa.',
        error: 'ChooseCompany',
        companies: candidates.map((c) => ({ code: c.code, name: c.name })),
      });
    }
    return candidates[0];
  }

  // ─── Recuperação de senha/PIN ("esqueci-me") ────────────────
  private get frontendWeb(): string { return process.env.PUBLIC_WEB_URL || 'https://lpsvendas.com.de'; }
  private get frontendCaixa(): string { return process.env.PUBLIC_CAIXA_URL || 'https://caixa.lpsvendas.com.de'; }

  /** Canais de recuperação ligados (o ecrã só mostra os que funcionam). */
  private channelsCache: { at: number; v: { email: boolean; whatsapp: boolean; sms: boolean } } | null = null;
  /** `whatsapp` = há como chegar ao telemóvel (WhatsApp ou SMS); `sms` = sai também por SMS. */
  async recoveryChannels(): Promise<{ email: boolean; whatsapp: boolean; sms: boolean }> {
    // Público (ecrã de login): cache de 60 s para não consultar a BD/integração a cada pedido.
    if (this.channelsCache && this.channelsCache.at > Date.now() - 60_000) return this.channelsCache.v;
    const [email, wa, sms] = await Promise.all([this.mail.isEnabled(), this.fanout?.whatsappReady() ?? false, this.fanout?.smsReady() ?? false]);
    const v = { email, whatsapp: wa || sms, sms };
    this.channelsCache = { at: Date.now(), v };
    return v;
  }

  /** Pedidos de recuperação por telemóvel: no máximo 3 por número a cada 10 min (a procura passa por todas as empresas). */
  private readonly phoneResetHits = new Map<string, number[]>();
  private phoneResetAllowed(phone: string): boolean {
    const now = Date.now();
    const hits = (this.phoneResetHits.get(phone) ?? []).filter((t) => t > now - 10 * 60_000);
    if (hits.length >= 3) { this.phoneResetHits.set(phone, hits); return false; }
    hits.push(now);
    this.phoneResetHits.set(phone, hits);
    // Limpa só os números sem pedidos recentes (nunca apaga limites ainda ativos).
    if (this.phoneResetHits.size > 5000) for (const [k, v] of this.phoneResetHits) if (!v.some((t) => t > now - 10 * 60_000)) this.phoneResetHits.delete(k);
    return true;
  }

  /** Contas (e-mail + empresa) com este telemóvel, em todas as empresas ativas ou só na indicada. */
  private async accountsByPhone(phone: string, companyCode?: string): Promise<{ email: string; companyCode: string }[]> {
    const hits = companyCode
      ? await this.prisma.company.findMany({ where: { code: companyCode.toLowerCase() }, select: { code: true, schemaName: true } })
      : await this.prisma.company.findMany({ where: { schemaName: { in: await this.tenantUsers.tenantsWithPhone(phone) }, status: { notIn: ['SUSPENDED', 'CANCELLED'] } }, select: { code: true, schemaName: true } });
    const out: { email: string; companyCode: string }[] = [];
    for (const c of hits) {
      for (const em of await this.tenantUsers.emailsByPhone(c.schemaName, phone)) out.push({ email: em.toLowerCase(), companyCode: c.code });
      if (out.length > 1) break;
    }
    return out;
  }

  /**
   * Pede a recuperação de senha (painel) ou PIN (caixa). Envia um link com token (1h) por e-mail
   * ou WhatsApp (à escolha) e diz SE A MENSAGEM SAIU: `delivery` = SENT (e-mail aceite pelo
   * servidor), ACCEPTED (WhatsApp aceite pela Meta; o estado de entrega segue por `track`) ou
   * FAILED com o motivo. Pedido do dono do produto: a pessoa tem de saber se recebeu ou não.
   */
  async requestPasswordReset(email: string, kind: 'PASSWORD' | 'PIN', companyCode?: string, via: 'EMAIL' | 'WHATSAPP' = 'EMAIL'): Promise<{ ok: true; emailConfigured: boolean; channelConfigured: boolean; via: 'EMAIL' | 'WHATSAPP'; delivery: ResetDelivery }> {
    let e = email.trim().toLowerCase();
    const ch = await this.recoveryChannels();
    const emailConfigured = ch.email;
    const channelConfigured = via === 'WHATSAPP' ? ch.whatsapp : ch.email;
    const out = (delivery: ResetDelivery) => ({ ok: true as const, emailConfigured, channelConfigured, via, delivery });
    // Também pelo TELEMÓVEL (como no login): encontra a conta com esse número.
    const byPhone = !e.includes('@') ? aoPhone(e) : null;
    if (!byPhone && !/^\S+@\S+\.\S+$/.test(e)) return out({ status: 'FAILED', error: 'Indique o e-mail ou o telemóvel (9 dígitos) da conta.' });
    if (byPhone) {
      if (!channelConfigured) return out({ status: 'FAILED', error: via === 'WHATSAPP' ? 'O WhatsApp ainda não está configurado.' : 'O envio de e-mail ainda não está configurado.' });
      if (!this.phoneResetAllowed(byPhone)) return out({ status: 'FAILED', error: 'Demasiados pedidos para este número. Tente de novo dentro de 10 minutos.' });
      const found = await this.accountsByPhone(byPhone, companyCode).catch((err) => { this.logger.warn(`Recuperação por telemóvel: ${(err as Error).message}`); return null; });
      if (!found) return out({ status: 'FAILED', error: 'Não foi possível enviar agora. Tente de novo dentro de momentos.' });
      if (found.length === 0) return out({ status: 'FAILED', error: 'Não encontrámos uma conta ativa com este telemóvel.' });
      // Várias contas com o mesmo número: não se escolhe por ninguém (nem se listam as contas).
      if (found.length > 1) return out({ status: 'FAILED', error: 'Este telemóvel está em mais do que uma conta. Use o e-mail da conta.' });
      e = found[0].email;
      companyCode = found[0].companyCode;
    }
    if (!channelConfigured) return out({ status: 'FAILED', error: via === 'WHATSAPP' ? 'O WhatsApp ainda não está configurado.' : 'O envio de e-mail ainda não está configurado.' });
    const notFound: ResetDelivery = { status: 'FAILED', error: via === 'WHATSAPP'
      ? 'Não encontrámos uma conta ativa com este e-mail e um número de WhatsApp registado.'
      : 'Não encontrámos uma conta ativa com este e-mail.' };
    try {
      // Super Admin (plataforma) — apenas senha
      if (kind === 'PASSWORD' && via === 'EMAIL') {
        const pu = await this.prisma.platformUser.findUnique({ where: { email: e } });
        if (pu) return out(await this.createAndSendReset({ email: e, scope: 'PLATFORM', userId: pu.id, kind }));
      }
      // Utilizador de empresa (tenant)
      const companies = companyCode
        ? [await this.prisma.company.findUnique({ where: { code: companyCode.toLowerCase() } })]
        : await this.companiesForEmail(e);
      for (const c of companies) {
        if (!c) continue;
        const u = await this.tenantUsers.findByEmail(c.schemaName, e).catch(() => null);
        if (u && u.is_active === false) break; // conta desativada: não recebe link
        if (u) {
          const phone = (u as unknown as { phone?: string | null }).phone ?? null;
          if (via === 'WHATSAPP' && !phone) break;
          return out(await this.createAndSendReset({ email: e, scope: 'TENANT', companyCode: c.code, tenantSchema: c.schemaName, userId: u.id, kind, via, phone, empresa: c.name }));
        }
      }
    } catch (err) {
      this.logger.warn(`Recuperação: ${(err as Error).message}`);
      return out({ status: 'FAILED', error: 'Não foi possível enviar agora. Tente de novo dentro de momentos.' });
    }
    return out(notFound);
  }

  /** Estado de entrega de uma mensagem de recuperação por WhatsApp (seguido pelo webhook da Meta). */
  async resetDeliveryStatus(track: string): Promise<{ status: string; error: string | null }> {
    return (await this.fanout?.waTrackStatus(track)) ?? { status: 'UNKNOWN', error: null };
  }

  private async createAndSendReset(p: {
    email: string; scope: 'PLATFORM' | 'TENANT'; companyCode?: string; tenantSchema?: string; userId: string; kind: 'PASSWORD' | 'PIN';
    via?: 'EMAIL' | 'WHATSAPP'; phone?: string | null; empresa?: string;
  }): Promise<ResetDelivery> {
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await this.prisma.passwordReset.create({
      data: {
        email: p.email, scope: p.scope, companyCode: p.companyCode ?? null, tenantSchema: p.tenantSchema ?? null,
        userId: p.userId, kind: p.kind, tokenHash, expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    const base = p.kind === 'PIN' ? this.frontendCaixa : this.frontendWeb;
    const what = p.kind === 'PIN' ? 'PIN da caixa' : 'senha';
    const url = `${base.replace(/\/+$/, '')}/?reset=${token}&k=${p.kind === 'PIN' ? 'pin' : 'pw'}`;
    // Recuperação: também por SMS para o telemóvel da conta, seja qual for o canal escolhido.
    const smsSent = p.phone && this.fanout
      ? this.fanout.smsTo(p.phone, `LPS Vendas: para definir ${p.kind === 'PIN' ? 'um novo PIN' : 'uma nova senha'}, abra (1 hora): ${url}`, 'code') : Promise.resolve(false);
    if (p.via === 'WHATSAPP') {
      if (!this.fanout) return { status: 'FAILED', error: 'O WhatsApp não está disponível.' };
      const logo = p.tenantSchema ? await this.fanout.companyLogo(p.tenantSchema).catch(() => undefined) : undefined;
      const r = await this.fanout.whatsappTracked(p.phone, p.empresa ?? 'LPS Vendas',
        `Recuperar a ${what}\nPara definir uma nova ${what}, abra o link abaixo (válido durante 1 hora):\n${url}\n\nSe não foi você que pediu, ignore esta mensagem — nada muda na sua conta.`, logo);
      const digits = String(p.phone ?? '').replace(/\D/g, '');
      const to = digits ? `•••${digits.slice(-3)}` : undefined;
      const sms = await smsSent;
      if (r.status === 'ACCEPTED') return { status: 'ACCEPTED', track: r.track, to, sms };
      return sms ? { status: 'SENT', to, sms } : { status: 'FAILED', error: r.error };
    }
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#16202c">
        <h2 style="color:#0f62fe">LPS Vendas</h2>
        <p>Recebemos um pedido para recuperar a tua <strong>${what}</strong>.</p>
        <p>Clica no botão abaixo (válido por <strong>1 hora</strong>):</p>
        <p style="text-align:center;margin:24px 0">
          <a href="${url}" style="background:#0f62fe;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700">Definir nova ${what}</a>
        </p>
        <p style="font-size:13px;color:#6b7686">Se não foste tu, ignora este e-mail — nada muda. Link: ${url}</p>
      </div>`;
    try {
      await this.mail.sendHtml(p.email, `Recuperar ${what} — LPS Vendas`, html);
      return { status: 'SENT', sms: await smsSent };
    } catch (err) {
      this.logger.warn(`Recuperação por e-mail: ${(err as Error).message}`);
      const digits = String(p.phone ?? '').replace(/\D/g, '');
      if (await smsSent) return { status: 'SENT', sms: true, to: `•••${digits.slice(-3)}` };
      return { status: 'FAILED', error: 'O servidor de e-mail recusou o envio. Tente o WhatsApp ou mais tarde.' };
    }
  }

  /** Aplica a nova senha/PIN a partir do token recebido por e-mail. */
  async performPasswordReset(token: string, secret: string, twoFaCode?: string, twoFaResend = false): Promise<{ ok: true; kind: 'PASSWORD' | 'PIN' }> {
    if (!token || !secret) throw new BadRequestException('Dados incompletos.');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const pr = await this.prisma.passwordReset.findFirst({
      where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!pr) throw new BadRequestException('Link inválido ou expirado. Pede um novo.');
    const kind = pr.kind as 'PASSWORD' | 'PIN';
    if (kind === 'PIN') {
      if (!/^\d{6}$/.test(secret)) throw new BadRequestException('O PIN tem de ter 6 dígitos.');
    } else if (secret.length < 6) {
      throw new BadRequestException('A senha tem de ter pelo menos 6 caracteres.');
    }
    // Com a verificação em 2 passos ligada, o link do e-mail não chega: pede também o código.
    const subject = pr.scope === 'PLATFORM' && pr.userId ? TwoFactorService.platform(pr.userId)
      : pr.scope === 'TENANT' && pr.tenantSchema && pr.userId ? TwoFactorService.tenant(pr.tenantSchema, pr.userId) : null;
    if (subject) await this.twoFactor.gate(subject, 'RESET', twoFaCode, twoFaResend);
    const hash = await this.passwords.hash(secret);
    if (pr.scope === 'PLATFORM' && pr.userId) {
      await this.prisma.platformUser.update({ where: { id: pr.userId }, data: { passwordHash: hash } });
    } else if (pr.scope === 'TENANT' && pr.tenantSchema && pr.userId) {
      if (kind === 'PIN') await this.tenantUsers.setPinHash(pr.tenantSchema, pr.userId, hash);
      else await this.tenantUsers.setPasswordHash(pr.tenantSchema, pr.userId, hash);
      // Sem isto, quem mudasse a senha ficava com o verificador ANTIGO nos
      // aparelhos: online entrava, offline era recusado — o pior dos mundos,
      // porque só se descobre quando já não há rede para corrigir.
      await this.offlineCreds.remember(pr.tenantSchema, pr.userId, kind, secret);
    } else {
      throw new BadRequestException('Pedido inválido.');
    }
    await this.prisma.passwordReset.update({ where: { id: pr.id }, data: { usedAt: new Date() } });
    return { ok: true, kind };
  }

  // ─── Login de utilizador de empresa (tenant) ────────────────
  /**
   * Entrar com o TELEMÓVEL: descobre a empresa e o e-mail da conta com esse número.
   * Vários resultados → o ecrã escolhe a empresa (ChooseCompany), como com o e-mail.
   * Devolve null quando o identificador é um e-mail (segue o fluxo normal).
   */
  private async identifyByPhone(
    identifier: string,
    companyCode?: string,
    proof?: { kind: 'password' | 'pin'; secret: string },
  ): Promise<{ email: string; companyCode: string } | null> {
    const raw = identifier.trim();
    if (raw.includes('@')) return null;
    const phone = aoPhone(raw);
    if (!phone) throw new UnauthorizedException('Escreva o e-mail ou o telemóvel (9 dígitos) e a palavra-passe.');
    const notFound = () => new UnauthorizedException('Telemóvel ou palavra-passe incorretos.');
    let companies: Awaited<ReturnType<typeof this.prisma.company.findMany>>;
    if (companyCode) {
      const c = await this.prisma.company.findUnique({ where: { code: companyCode.toLowerCase() } });
      if (!c) throw notFound();
      companies = [c];
    } else {
      // Em todas as empresas ativas, pelo diretório global (sem abrir cada uma).
      companies = await this.prisma.company.findMany({ where: { schemaName: { in: await this.tenantUsers.tenantsWithPhone(phone) }, status: { notIn: ['SUSPENDED', 'CANCELLED'] } } });
    }
    if (companies.length === 0) throw notFound();
    if (companies.length > 1) {
      // Número em várias empresas: só se revelam as empresas onde a senha/PIN dada confere
      // (nada de listar empresas a quem só sabe o número).
      const proven: typeof companies = [];
      if (proof?.secret) {
        for (const c of companies) {
          const em = await this.tenantUsers.emailsByPhone(c.schemaName, phone).catch(() => [] as string[]);
          if (em.length !== 1) continue;
          const u = await this.tenantUsers.findByEmail(c.schemaName, em[0]).catch(() => null);
          const hash = proof.kind === 'pin' ? u?.pin_hash : u?.password_hash;
          if (!u?.is_active || !hash) continue;
          if (u.locked_until && u.locked_until > new Date()) continue; // conta bloqueada: não testa
          // Sem contar falhas aqui: o número não é verificado, e contar bloquearia contas de terceiros
          // (alguém regista o número da vítima). As tentativas ficam limitadas pelo throttle do login por IP.
          if (await this.passwords.verify(hash, proof.secret).catch(() => false)) proven.push(c);
        }
      }
      if (proven.length === 0) throw notFound();
      companies = proven;
    }
    if (companies.length > 1) {
      throw new BadRequestException({
        message: 'Este telemóvel existe em várias empresas. Escolhe a empresa.',
        error: 'ChooseCompany',
        companies: companies.map((c) => ({ code: c.code, name: c.name })),
      });
    }
    const emails = await this.tenantUsers.emailsByPhone(companies[0].schemaName, phone);
    if (emails.length === 0) throw notFound();
    if (emails.length > 1) throw notFound();
    return { email: emails[0], companyCode: companies[0].code };
  }

  async tenantLogin(
    dto: TenantLoginDto,
    ctx: RequestCtx,
  ): Promise<TokenPair & { companyCode: string; companyName: string }> {
    const viaPhone = await this.identifyByPhone(dto.email, dto.companyCode, { kind: 'password', secret: dto.password });
    if (viaPhone) dto = { ...dto, email: viaPhone.email, companyCode: viaPhone.companyCode };
    else if (!/^\S+@\S+\.\S+$/.test(dto.email.trim())) throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
    const company = await this.resolveCompany(dto.companyCode, dto.email);
    // PENDING é permitido entrar (vê o ecrã de "aguarda aprovação" + chat);
    // só SUSPENDED/CANCELLED é que bloqueiam totalmente.
    if (company.status === 'SUSPENDED' || company.status === 'CANCELLED') {
      throw new ForbiddenException(companyClosed(company.status));
    }

    const user = await this.tenantUsers.findByEmail(
      company.schemaName,
      dto.email.toLowerCase(),
    );

    if (!user || !user.is_active) {
      throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
    }

    if (user.locked_until && user.locked_until > new Date()) {
      throw new ForbiddenException(lockMessage(user.locked_until));
    }

    const passwordOk = await this.passwords.verify(
      user.password_hash,
      dto.password,
    );
    if (!passwordOk) {
      await this.tenantUsers.markLoginFailure(company.schemaName, user.id);
      await this.audit.record({
        actorType: 'TENANT',
        actorId: user.id,
        tenantSchema: company.schemaName,
        action: 'LOGIN_FAILED',
        entity: 'User',
        entityId: user.id,
        ip: ctx.ip,
      });
      throw new UnauthorizedException('E-mail ou palavra-passe incorretos.');
    }

    const twoFaVerified = (await this.twoFactor.gate(TwoFactorService.tenant(company.schemaName, user.id), 'LOGIN', dto.twoFaToken, dto.twoFaResend === true))
      || this.checkTwoFa(user.two_fa_enabled, user.two_fa_secret, dto.twoFaToken);

    await this.tenantUsers.markLoginSuccess(company.schemaName, user.id);

    // Este é um dos poucos instantes em que o servidor tem a senha em claro —
    // aproveitamo-lo para manter o verificador offline em dia. Fora do caminho
    // crítico (sem `await`) e best-effort: nunca atrasa nem quebra o login.
    void this.offlineCreds.remember(company.schemaName, user.id, 'PASSWORD', dto.password, {
      salt: user.offline_pw_salt, verifier: user.offline_pw_verifier, iterations: user.offline_pw_iters,
    });

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      subjectType: 'TENANT',
      tenantId: company.id,
      tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined,
      twoFaVerified,
    };

    await this.audit.record({
      actorType: 'TENANT',
      actorId: user.id,
      tenantSchema: company.schemaName,
      action: 'LOGIN_SUCCESS',
      entity: 'User',
      entityId: user.id,
      ip: ctx.ip,
    });

    const pair = await this.tokens.issuePair(payload, ctx);
    // o frontend já não pede o código — devolvemos o resolvido (X-Tenant-Code)
    return { ...pair, companyCode: company.code, companyName: company.name };
  }

  /**
   * Login com Google (aditivo ao login por palavra-passe). A empresa é
   * encontrada automaticamente pelo e-mail da conta Google (o companyCode é
   * opcional — só usado para desempatar quando o e-mail existe em várias).
   * Usado no painel do gestor E na caixa.
   */
  async googleLogin(
    dto: { companyCode?: string; idToken: string },
    ctx: RequestCtx,
  ): Promise<TokenPair & { companyCode: string; companyName: string }> {
    const profile = await this.google.verify(dto.idToken);
    if (!profile.email) throw new UnauthorizedException('Conta Google sem e-mail.');
    return this.socialLogin('GOOGLE', profile.email, dto.companyCode, ctx);
  }

  /** Login com Facebook (access token do SDK): mesmas regras do Google. */
  async facebookLogin(
    dto: { companyCode?: string; accessToken: string },
    ctx: RequestCtx,
  ): Promise<TokenPair & { companyCode: string; companyName: string }> {
    const profile = await this.facebook.verify(dto.accessToken);
    return this.socialLogin('FACEBOOK', profile.email, dto.companyCode, ctx);
  }

  /** Entrada por conta externa já verificada (Google/Facebook): empresa pelo e-mail. */
  private async socialLogin(
    provider: 'GOOGLE' | 'FACEBOOK', email: string, companyCode: string | undefined, ctx: RequestCtx,
  ): Promise<TokenPair & { companyCode: string; companyName: string }> {
    const label = provider === 'GOOGLE' ? 'Google' : 'Facebook';
    const profile = { email };
    const dto = { companyCode };
    const company = await this.resolveCompany(dto.companyCode, profile.email);
    if (company.status === 'SUSPENDED' || company.status === 'CANCELLED') throw new ForbiddenException(companyClosed(company.status));

    const user = await this.tenantUsers.findByEmail(company.schemaName, profile.email);
    if (!user || !user.is_active) {
      throw new UnauthorizedException(`Esta conta ${label} não está associada a nenhum utilizador desta empresa.`);
    }

    await this.tenantUsers.markLoginSuccess(company.schemaName, user.id);

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      subjectType: 'TENANT',
      tenantId: company.id,
      tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined,
      twoFaVerified: !user.two_fa_enabled, // Google/Facebook já é 2º fator forte
    };
    await this.audit.record({
      actorType: 'TENANT', actorId: user.id, tenantSchema: company.schemaName,
      action: `LOGIN_SUCCESS_${provider}`, entity: 'User', entityId: user.id, ip: ctx.ip,
    });
    const pair = await this.tokens.issuePair(payload, ctx);
    return { ...pair, companyCode: company.code, companyName: company.name };
  }

  // ─── Caixa: lista de operadores (nomes) por empresa ─────────
  /**
   * `identifier` aceita o CÓDIGO da empresa (compatibilidade) ou o E-MAIL
   * registado (responsável ou de qualquer utilizador ativo). Devolve também
   * o código/nome resolvidos — a caixa usa-os no login por PIN — ou a lista
   * de empresas quando o e-mail existe em várias (`choices`).
   */
  async listOperators(identifier: string): Promise<{
    companyCode: string | null;
    companyName: string | null;
    operators: { id: string; name: string; role: string; store_id: string | null; store_name: string | null; photo_url: string | null }[];
    choices?: { code: string; name: string }[];
  }> {
    const v = identifier.trim().toLowerCase();
    if (!v) return { companyCode: null, companyName: null, operators: [] };
    let company = await this.prisma.company.findUnique({ where: { code: v } });
    if (!company && v.includes('@')) {
      const candidates = (await this.companiesForEmail(v)).filter((c) => c.status === 'ACTIVE');
      if (candidates.length > 1) {
        return {
          companyCode: null, companyName: null, operators: [],
          choices: candidates.map((c) => ({ code: c.code, name: c.name })),
        };
      }
      company = candidates[0] ?? null;
    }
    if (!company || company.status !== 'ACTIVE') return { companyCode: null, companyName: null, operators: [] };
    const operators = await this.tenantUsers.listOperators(company.schemaName);
    return { companyCode: company.code, companyName: company.name, operators };
  }

  /** Plano expirado? True só se a empresa já teve subscrições e nenhuma é válida
   *  agora (empresas legadas sem subscrição NÃO são bloqueadas). */
  private async isPlanExpired(companyId: string): Promise<boolean> {
    const subs = await this.prisma.subscription.findMany({
      where: { companyId },
      select: { status: true, expiresAt: true },
    });
    // Só bloqueia se a empresa JÁ teve um plano ATIVADO (com validade) e este
    // expirou. Empresas sem subscrição ou só com subscrições por aprovar (sem
    // expiresAt) NÃO são bloqueadas — protege os tenants existentes.
    const wasActivated = subs.some((s) => s.expiresAt);
    if (!wasActivated) return false;
    const now = Date.now();
    return !subs.some((s) => s.status === 'ACTIVE' && (!s.expiresAt || s.expiresAt.getTime() > now));
  }

  // ─── Caixa: login por NOME (id) + PIN (estilo Vendus) ───────
  async pinLogin(
    dto: { companyCode: string; userId: string; pin: string },
    ctx: RequestCtx,
  ): Promise<TokenPair> {
    const company = await this.prisma.company.findUnique({ where: { code: dto.companyCode } });
    if (!company) throw new UnauthorizedException('Credenciais inválidas');
    if (company.status !== 'ACTIVE') {
      throw new ForbiddenException(companyClosed(company.status));
    }
    // Plano expirado → bloqueia o caixa (acesso geral). O gestor renova no painel.
    if (await this.isPlanExpired(company.id)) {
      throw new ForbiddenException('Plano expirado. O gestor deve renovar no painel de gestão.');
    }
    const user = await this.tenantUsers.findById(company.schemaName, dto.userId);
    if (!user || !user.is_active || !user.pin_hash) {
      throw new UnauthorizedException('Operador inválido ou sem PIN');
    }
    if (user.locked_until && user.locked_until > new Date()) {
      throw new ForbiddenException(lockMessage(user.locked_until));
    }
    const ok = await this.passwords.verify(user.pin_hash, dto.pin);
    if (!ok) {
      await this.tenantUsers.markLoginFailure(company.schemaName, user.id);
      throw new UnauthorizedException('PIN incorreto');
    }
    await this.tenantUsers.markLoginSuccess(company.schemaName, user.id);
    // PIN em claro em mãos → mantém o verificador offline em dia (ver tenantLogin).
    void this.offlineCreds.remember(company.schemaName, user.id, 'PIN', dto.pin, {
      salt: user.offline_pin_salt, verifier: user.offline_pin_verifier, iterations: user.offline_pin_iters,
    });
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      subjectType: 'TENANT',
      tenantId: company.id,
      tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined,
      storeName: user.store_name ?? undefined,
      twoFaVerified: true, // operador de caixa entra por PIN (sem 2FA)
    };
    await this.audit.record({
      actorType: 'TENANT', actorId: user.id, tenantSchema: company.schemaName,
      action: 'LOGIN_SUCCESS_PIN', entity: 'User', entityId: user.id, ip: ctx.ip,
    });
    return this.tokens.issuePair(payload, ctx);
  }

  /**
   * Login da CAIXA pelo E-MAIL DO FUNCIONÁRIO + PIN (sem escolher empresa nem
   * operador): o sistema descobre a empresa e a loja a que o funcionário pertence.
   */
  async staffPinLogin(
    dto: { email: string; pin: string },
    ctx: RequestCtx,
  ): Promise<TokenPair & { companyCode: string }> {
    // Telemóvel → e-mail da conta (o funcionário pode entrar na caixa com o número).
    let viaPhone: { email: string; companyCode: string } | null = null;
    try { viaPhone = await this.identifyByPhone(dto.email, undefined, { kind: 'pin', secret: dto.pin }); }
    catch (e) {
      // Número em várias empresas onde este PIN confere: o ecrã escolhe a empresa.
      if (e instanceof BadRequestException) throw e;
      throw new UnauthorizedException('Funcionário não encontrado ou sem PIN definido. Fala com o gestor.'); }
    const email = (viaPhone?.email ?? dto.email).trim().toLowerCase();
    const companies = viaPhone
      ? (await this.prisma.company.findMany({ where: { code: viaPhone.companyCode } }))
      : await this.companiesForEmail(email);
    // Encontra a empresa onde este e-mail é um utilizador COM PIN (operador).
    let match: { company: (typeof companies)[number]; user: TenantUser } | null = null;
    for (const c of companies) {
      const u = await this.tenantUsers.findByEmail(c.schemaName, email).catch(() => null);
      if (u && u.is_active && u.pin_hash) { match = { company: c, user: u }; break; }
    }
    if (!match) throw new UnauthorizedException('Funcionário não encontrado ou sem PIN definido. Fala com o gestor.');
    const { company, user } = match;
    if (company.status !== 'ACTIVE') throw new ForbiddenException(companyClosed(company.status));
    if (await this.isPlanExpired(company.id)) {
      throw new ForbiddenException('Plano expirado. O gestor deve renovar no painel de gestão.');
    }
    if (user.locked_until && user.locked_until > new Date()) {
      throw new ForbiddenException(lockMessage(user.locked_until));
    }
    const ok = await this.passwords.verify(user.pin_hash!, dto.pin);
    if (!ok) {
      await this.tenantUsers.markLoginFailure(company.schemaName, user.id);
      throw new UnauthorizedException('PIN incorreto');
    }
    await this.tenantUsers.markLoginSuccess(company.schemaName, user.id);
    // PIN em claro em mãos → mantém o verificador offline em dia (ver tenantLogin).
    void this.offlineCreds.remember(company.schemaName, user.id, 'PIN', dto.pin, {
      salt: user.offline_pin_salt, verifier: user.offline_pin_verifier, iterations: user.offline_pin_iters,
    });
    // store_name (join) p/ mostrar a loja no recibo/topo
    const full = await this.tenantUsers.findById(company.schemaName, user.id).catch(() => null);
    const payload: JwtPayload = {
      sub: user.id, email: user.email, name: user.name, role: user.role,
      subjectType: 'TENANT', tenantId: company.id, tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined, storeName: full?.store_name ?? undefined,
      twoFaVerified: true,
    };
    await this.audit.record({
      actorType: 'TENANT', actorId: user.id, tenantSchema: company.schemaName,
      action: 'LOGIN_SUCCESS_PIN', entity: 'User', entityId: user.id, ip: ctx.ip,
    });
    const tokens = await this.tokens.issuePair(payload, ctx);
    return { ...tokens, companyCode: company.code };
  }

  // ─── Acesso shadow do Super Admin (impersonation, §2.2) ─────
  /**
   * O Super Admin entra no painel de uma empresa SEM saber a senha: emite um
   * par de tokens TENANT em nome do administrador da empresa. Auditado como
   * SHADOW_ACCESS. Não revela nem altera a senha do utilizador.
   */
  async impersonate(
    companyId: string,
    ctx: { adminId?: string | null; ip?: string | null },
  ): Promise<{ tokens: TokenPair; companyCode: string; companyName: string; email: string }> {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada');

    const user = await this.tenantUsers.findByEmail(
      company.schemaName,
      company.responsibleEmail.toLowerCase(),
    );
    if (!user || !user.is_active) {
      throw new BadRequestException('A empresa não tem um administrador activo para aceder.');
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      subjectType: 'TENANT',
      tenantId: company.id,
      tenantSchema: company.schemaName,
      storeId: user.store_id ?? undefined,
      twoFaVerified: true,
    };

    await this.audit.record({
      actorType: 'PLATFORM',
      actorId: ctx.adminId ?? null,
      tenantSchema: company.schemaName,
      action: 'SHADOW_ACCESS',
      entity: 'Company',
      entityId: companyId,
      after: { impersonated: user.email },
      ip: ctx.ip,
    });

    const tokens = await this.tokens.issuePair(payload, { ip: ctx.ip });
    return { tokens, companyCode: company.code, companyName: company.name, email: user.email };
  }

  // ─── MULTI-LOJA: trocar de loja ──────────────────────────────
  /** Lojas activas da empresa, com a loja actual do utilizador (caixa: «Trocar de loja»). */
  async myStores(user: JwtPayload): Promise<{ current: string | null; canSwitchFreely: boolean; stores: { id: string; code: string; name: string }[]; mine: string[]; openShift: boolean }> {
    if (user.subjectType !== 'TENANT' || !user.tenantSchema) throw new ForbiddenException('Só para funcionários de uma empresa.');
    const stores = await this.prisma.runInTenant(user.tenantSchema, (tx) => tx.$queryRaw<{ id: string; code: string; name: string }[]>(
      Prisma.sql`SELECT id::text AS id, code, name FROM stores WHERE is_active = TRUE ORDER BY is_default DESC, name`));
    // As lojas dele (com mais de uma, escolhe ao entrar) e se tem o turno aberto (aí não escolhe: fica na loja do turno).
    const own = await this.ownStores(user);
    const turno = await this.prisma.runInTenant(user.tenantSchema, (tx) => tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM cash_sessions WHERE status = 'OPEN' AND opened_by = ${user.sub}::uuid LIMIT 1`)).catch(() => []);
    return {
      current: user.storeId ?? null, canSwitchFreely: podeTrocarSemAprovacao(user.role), stores,
      mine: stores.filter((s) => own.includes(s.id)).map((s) => s.id), openShift: !!turno[0],
    };
  }

  /** Lojas onde a direção autorizou esta pessoa a trabalhar (vazio = só a sua). */
  private async ownStores(user: JwtPayload): Promise<string[]> {
    const r = await this.prisma.runInTenant(user.tenantSchema!, (tx) => tx.$queryRaw<{ ids: string[] | null }[]>(
      Prisma.sql`SELECT to_jsonb(u) -> 'store_ids' AS ids FROM users u WHERE u.id = ${user.sub}::uuid`)).catch(() => []);
    return Array.isArray(r[0]?.ids) ? r[0].ids : [];
  }

  /**
   * TROCAR DE LOJA (caixa e backoffice). A loja do funcionário passa a ser a
   * escolhida (fica gravada) e recebe já uma sessão nova com essa loja — a partir
   * daí só vê e vende os dados dessa loja.
   *  • Administrador da empresa e gestor regional: trocam directamente.
   *  • Entre as lojas que a direção lhe deu: directamente (escolhe ao entrar).
   *  • Restantes: precisam do PIN de um GERENTE da loja de destino (ou da direção).
   *  • Nunca com o turno de caixa aberto (o turno pertence à loja onde abriu).
   */
  async switchStore(user: JwtPayload, storeId: string, approvalPin: string | undefined, ctx: RequestCtx): Promise<TokenPair & { storeId: string; storeName: string; approvedBy: string | null }> {
    if (user.subjectType !== 'TENANT' || !user.tenantSchema || !user.tenantId) throw new ForbiddenException('Só para funcionários de uma empresa.');
    const schema = user.tenantSchema;
    const lojas = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string }[]>(
      Prisma.sql`SELECT id::text AS id, name FROM stores WHERE id = ${storeId}::uuid AND is_active = TRUE LIMIT 1`)).catch(() => []);
    const loja = lojas[0];
    if (!loja) throw new BadRequestException('Loja não encontrada ou inactiva.');
    if (loja.id === user.storeId) throw new BadRequestException('Já está nesta loja.');
    const turno = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM cash_sessions WHERE status = 'OPEN' AND opened_by = ${user.sub}::uuid LIMIT 1`)).catch(() => []);
    if (turno[0]) throw new BadRequestException('Feche o turno de caixa antes de trocar de loja (o turno pertence a esta loja).');

    let approvedBy: { id: string; name: string } | null = null;
    if (!podeTrocarSemAprovacao(user.role) && !(await this.ownStores(user)).includes(loja.id)) {
      if (!approvalPin?.trim()) throw new ForbiddenException('Trocar de loja precisa do PIN de um gerente da loja de destino.');
      const gestores = Object.values(Role).filter((r) => ROLE_LEVEL[r] <= ROLE_LEVEL[Role.STORE_MANAGER] && r !== Role.SUPER_ADMIN);
      const candidatos = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ id: string; name: string; pin_hash: string }[]>(
        Prisma.sql`SELECT id::text AS id, name, pin_hash FROM users
                   WHERE is_active = TRUE AND pin_hash IS NOT NULL AND id::text <> ${user.sub}
                     AND role IN (${Prisma.join(gestores)})
                     AND (store_id IS NULL OR store_id = ${loja.id}::uuid OR to_jsonb(users) -> 'store_ids' @> to_jsonb(${loja.id}::text) OR role IN ('COMPANY_ADMIN','REGIONAL_MANAGER'))
                   ORDER BY role, name LIMIT 40`));
      for (const c of candidatos) {
        if (await this.passwords.verify(c.pin_hash, approvalPin.trim())) { approvedBy = { id: c.id, name: c.name }; break; }
      }
      if (!approvedBy) throw new ForbiddenException('PIN inválido: tem de ser o PIN de um gerente da loja de destino (ou da direção).');
    }

    const antes = user.storeId ?? null;
    await this.prisma.runInTenant(schema, (tx) => tx.$executeRaw(
      Prisma.sql`UPDATE users SET store_id = ${loja.id}::uuid, updated_at = now() WHERE id = ${user.sub}::uuid`));
    await this.audit.record({
      actorType: 'TENANT', actorId: user.sub, tenantSchema: schema, action: 'STORE_SWITCH', entity: 'User', entityId: user.sub,
      before: { storeId: antes }, after: { storeId: loja.id, storeName: loja.name, approvedBy }, ip: ctx.ip,
    });
    const payload: JwtPayload = {
      sub: user.sub, email: user.email, name: user.name, role: user.role, subjectType: 'TENANT',
      tenantId: user.tenantId, tenantSchema: schema, storeId: loja.id, storeName: loja.name,
      twoFaVerified: user.twoFaVerified,
    };
    const tokens = await this.tokens.issuePair(payload, ctx);
    return { ...tokens, storeId: loja.id, storeName: loja.name, approvedBy: approvedBy?.name ?? null };
  }

  // ─── Refresh com rotação ────────────────────────────────────
  async refresh(rawRefresh: string, ctx: RequestCtx): Promise<TokenPair> {
    const payload = await this.reconstructPayload(rawRefresh);
    return this.tokens.rotate(rawRefresh, payload, ctx);
  }

  async logout(rawRefresh: string): Promise<void> {
    await this.tokens.revoke(rawRefresh);
  }

  // ─── Setup de 2FA ───────────────────────────────────────────
  async beginTwoFaSetup(
    user: JwtPayload,
  ): Promise<{ secret: string; qrCodeDataUrl: string; otpAuthUrl: string }> {
    const secret = this.twoFa.generateSecret();
    const otpAuthUrl = this.twoFa.buildOtpAuthUrl(user.email, secret);
    const qrCodeDataUrl = await this.twoFa.buildQrCodeDataUrl(otpAuthUrl);

    if (user.subjectType === 'PLATFORM') {
      await this.prisma.platformUser.update({
        where: { id: user.sub },
        data: { twoFaSecret: secret, twoFaEnabled: false },
      });
    } else {
      await this.tenantUsers.setTwoFaSecret(
        user.tenantSchema!,
        user.sub,
        secret,
        false,
      );
    }
    return { secret, qrCodeDataUrl, otpAuthUrl };
  }

  async confirmTwoFa(user: JwtPayload, token: string): Promise<void> {
    let secret: string | null = null;
    if (user.subjectType === 'PLATFORM') {
      const pu = await this.prisma.platformUser.findUnique({
        where: { id: user.sub },
      });
      secret = pu?.twoFaSecret ?? null;
    } else {
      const tu = await this.tenantUsers.findById(user.tenantSchema!, user.sub);
      secret = tu?.two_fa_secret ?? null;
    }
    if (!secret || !this.twoFa.verify(token, secret)) {
      throw new UnauthorizedException('Código errado ou já expirado. Confirme os 6 números e tente outra vez.');
    }
    if (user.subjectType === 'PLATFORM') {
      await this.prisma.platformUser.update({
        where: { id: user.sub },
        data: { twoFaEnabled: true },
      });
    } else {
      await this.tenantUsers.setTwoFaSecret(
        user.tenantSchema!,
        user.sub,
        secret,
        true,
      );
    }
    await this.audit.record({
      actorType: user.subjectType,
      actorId: user.sub,
      tenantSchema: user.tenantSchema ?? null,
      action: 'TWOFA_ENABLED',
      ip: null,
    });
  }

  /**
   * Re-verifica o PIN do PRÓPRIO utilizador (ecrã de bloqueio do POS). Não emite
   * tokens nem mexe na sessão — apenas confirma a identidade para desbloquear.
   */
  async verifyPin(user: JwtPayload, pin: string): Promise<{ ok: boolean }> {
    if (user.subjectType !== 'TENANT' || !user.tenantSchema) return { ok: false };
    const u = await this.tenantUsers.findById(user.tenantSchema, user.sub).catch(() => null);
    if (!u || !u.is_active || !u.pin_hash) return { ok: false };
    return { ok: await this.passwords.verify(u.pin_hash, (pin ?? '').trim()) };
  }

  /**
   * Re-verifica a palavra-passe do PRÓPRIO utilizador (ecrã de bloqueio do
   * painel). Suporta gestor (tenant) e super admin (plataforma).
   */
  async verifyPassword(user: JwtPayload, password: string): Promise<{ ok: boolean }> {
    const pw = password ?? '';
    if (user.subjectType === 'PLATFORM') {
      const pu = await this.prisma.platformUser.findUnique({ where: { id: user.sub } }).catch(() => null);
      if (!pu || !pu.isActive) return { ok: false };
      return { ok: await this.passwords.verify(pu.passwordHash, pw) };
    }
    if (user.tenantSchema) {
      const u = await this.tenantUsers.findById(user.tenantSchema, user.sub).catch(() => null);
      if (!u || !u.is_active) return { ok: false };
      return { ok: await this.passwords.verify(u.password_hash, pw) };
    }
    return { ok: false };
  }

  /**
   * O próprio utilizador muda a senha (Super Admin ou empresa): pede a senha atual e,
   * com a verificação em 2 passos ligada, o código enviado por e-mail/WhatsApp.
   */
  async changeOwnPassword(user: JwtPayload, current: string, next: string, twoFaCode?: string): Promise<{ ok: true }> {
    if ((next ?? '').length < 8) throw new BadRequestException('A nova palavra-passe deve ter pelo menos 8 caracteres.');
    if (!(await this.verifyPassword(user, current)).ok) throw new BadRequestException('A palavra-passe atual está errada.');
    if (user.subjectType === 'PLATFORM') {
      const subject = TwoFactorService.platform(user.sub);
      if (await this.twoFactor.isEnabled(subject)) await this.twoFactor.check(subject, 'CHANGE_PW', twoFaCode);
      await this.prisma.platformUser.update({ where: { id: user.sub }, data: { passwordHash: await this.passwords.hash(next) } });
    } else if (user.subjectType === 'TENANT' && user.tenantSchema) {
      const subject = TwoFactorService.tenant(user.tenantSchema, user.sub);
      if (await this.twoFactor.isEnabled(subject)) await this.twoFactor.check(subject, 'CHANGE_PW', twoFaCode);
      await this.tenantUsers.setPasswordHash(user.tenantSchema, user.sub, await this.passwords.hash(next));
      await this.offlineCreds.remember(user.tenantSchema, user.sub, 'PASSWORD', next);
    } else {
      throw new BadRequestException('Conta inválida.');
    }
    await this.audit.record({ actorType: user.subjectType, actorId: user.sub, tenantSchema: user.tenantSchema ?? null, action: 'PASSWORD_CHANGED', ip: null });
    return { ok: true };
  }

  // ─── Helpers ────────────────────────────────────────────────
  private checkTwoFa(
    enabled: boolean,
    secret: string | null,
    token?: string,
  ): boolean {
    if (!enabled) return true;
    if (!secret) return true;
    if (!token) {
      throw new UnauthorizedException({
        message: 'Escreva o código de verificação de 6 números.',
        error: 'TwoFaRequired',
      });
    }
    if (!this.twoFa.verify(token, secret)) {
      throw new UnauthorizedException('Código errado ou já expirado. Confirme os 6 números e tente outra vez.');
    }
    return true;
  }

  private async reconstructPayload(rawRefresh: string): Promise<JwtPayload> {
    const { createHash } = await import('node:crypto');
    const tokenHash = createHash('sha256').update(rawRefresh).digest('hex');
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
    });
    if (!record || record.revokedAt || record.expiresAt < new Date()) {
      throw new UnauthorizedException('A sua sessão terminou. Entre outra vez.');
    }

    if (record.subjectType === 'PLATFORM') {
      const u = await this.prisma.platformUser.findUnique({
        where: { id: record.subjectId },
      });
      if (!u || !u.isActive) throw new UnauthorizedException('Account disabled');
      return {
        sub: u.id,
        email: u.email,
        role: u.role as RoleName,
        subjectType: 'PLATFORM',
        twoFaVerified: !u.twoFaEnabled,
      };
    }

    const company = await this.prisma.company.findUnique({
      where: { schemaName: record.tenantSchema! },
    });
    if (!company || company.status !== 'ACTIVE') {
      throw new ForbiddenException(companyClosed(company?.status ?? ''));
    }
    const u = await this.tenantUsers.findById(
      record.tenantSchema!,
      record.subjectId,
    );
    if (!u || !u.is_active) throw new UnauthorizedException('Account disabled');
    return {
      sub: u.id,
      email: u.email,
      // Sem o nome, depois do 1.º refresh os recibos/auditoria ficavam sem operador.
      name: u.name ?? undefined,
      role: u.role,
      subjectType: 'TENANT',
      tenantId: company.id,
      tenantSchema: company.schemaName,
      storeId: u.store_id ?? undefined,
      storeName: u.store_name ?? undefined,
      twoFaVerified: !u.two_fa_enabled,
    };
  }
}

/** Direção (administrador da empresa e gestor regional) troca de loja sem aprovação. */
function podeTrocarSemAprovacao(role: string | undefined): boolean {
  return role === Role.COMPANY_ADMIN || role === Role.REGIONAL_MANAGER;
}

export { Role };
