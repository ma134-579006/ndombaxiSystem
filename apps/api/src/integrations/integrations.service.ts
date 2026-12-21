import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation';
import { decryptSecret, encryptSecret } from '../common/crypto/secret-box';
import { PrismaService } from '../prisma/prisma.service';

export interface IntegrationFieldDef { name: string; label: string }
export interface IntegrationCatalogEntry {
  key: string;
  label: string;
  description: string;
  hasBaseUrl: boolean;
  baseUrlLabel: string;
  settingsFields: IntegrationFieldDef[];
  secretLabel: string;
}

/** Catálogo das integrações externas configuráveis pelo Super Admin. O código
 *  está pronto: cada uma activa assim que for preenchida e ligada. */
export const INTEGRATION_CATALOG: IntegrationCatalogEntry[] = [
  // AGT_SAFT foi REMOVIDA do catálogo: duplicava a página "Fiscal (AGT)" do
  // Super Admin, que é a fonte única (nº de validação, endpoint, credencial,
  // legendas, chave pública). Dados que existissem na linha AGT_SAFT são
  // migrados automaticamente para a config fiscal (ver AgtConfigService.get).
  {
    key: 'OPEN_FINANCE', label: 'Open Finance — Banco',
    description: 'Saldos e movimentos bancários ao vivo (Open Finance).',
    hasBaseUrl: true, baseUrlLabel: 'Endpoint da API do banco',
    settingsFields: [
      { name: 'bankCode', label: 'Banco (código)' },
      { name: 'clientId', label: 'Client ID' },
    ],
    secretLabel: 'Client secret',
  },
  {
    key: 'STRIPE', label: 'Stripe — Cobrança recorrente',
    description: 'Cobrança recorrente das subscrições (cartão internacional).',
    hasBaseUrl: false, baseUrlLabel: '',
    settingsFields: [
      { name: 'publishableKey', label: 'Publishable key' },
      { name: 'webhookId', label: 'Webhook ID' },
    ],
    secretLabel: 'Secret key',
  },
  {
    key: 'DOCUSIGN', label: 'DocuSign — Contratos',
    description: 'Assinatura digital de contratos de subscrição.',
    hasBaseUrl: true, baseUrlLabel: 'Base URL DocuSign',
    settingsFields: [
      { name: 'accountId', label: 'Account ID' },
      { name: 'integrationKey', label: 'Integration key' },
    ],
    secretLabel: 'Chave privada / secret',
  },
  {
    key: 'WHATSAPP', label: 'WhatsApp — Mensagens',
    description: 'Envio de mensagens WhatsApp a funcionários e clientes (Meta Cloud API). Sem token, o assistente gera links wa.me prontos a enviar.',
    hasBaseUrl: false, baseUrlLabel: '',
    settingsFields: [
      { name: 'phoneNumberId', label: 'Phone Number ID (Meta)' },
      { name: 'templateName', label: 'Modelo de aviso aprovado (Meta) — 2 variáveis: {{1}} empresa, {{2}} mensagem' },
      { name: 'templateLogoName', label: 'Modelo com logótipo (cabeçalho de imagem) — mesmas 2 variáveis' },
      { name: 'templateLang', label: 'Idioma do modelo (ex.: pt_PT ou pt_BR)' },
      { name: 'authTemplateName', label: 'Modelo de AUTENTICAÇÃO aprovado para códigos de confirmação (vazio = codigo_lps); enquanto não estiver aprovado, o telemóvel é opcional' },
      { name: 'wabaId', label: 'ID da conta WhatsApp Business (WABA) — liga as mensagens recebidas' },
      { name: 'adminPhone', label: 'WhatsApp do administrador — recebe os pedidos do chat do site (vários: separe por vírgula)' },
      { name: 'businessNumber', label: 'Número público do WhatsApp (botão «Falar no WhatsApp»; vazio = o da Meta)' },
      { name: 'shopAssistant', label: 'Assistente de compras LPS Kwanza no WhatsApp (sim / não; vazio = sim)' },
      { name: 'followUpHours', label: 'Horas depois da última mensagem do cliente para o seguimento «gostou?» (vazio = 3; 0 = desligado)' },
      { name: 'newsTemplateName', label: 'Modelo de marketing aprovado para novidades semanais — 2 variáveis: {{1}} nome, {{2}} novidades (vazio = não envia)' },
    ],
    secretLabel: 'Access token (Meta Cloud API)',
  },
  {
    key: 'SMS', label: 'SMS — Mensagens diretas para o número',
    description: 'Envia SMS pelo chip de um telemóvel Android da empresa, com a app gratuita «SMS Gateway for Android» (sms-gate.app): sem fornecedor a pagar, só o plano de SMS do chip. Códigos, recuperação de senha e encomendas vão sempre por SMS, mesmo com o WhatsApp indisponível. O telemóvel tem de ficar ligado, com internet e a app ativa.',
    hasBaseUrl: false, baseUrlLabel: '',
    settingsFields: [
      { name: 'username', label: 'Utilizador que a app mostra em «Cloud Server»' },
      { name: 'testPhone', label: 'Telemóvel que recebe o SMS de teste (9 dígitos)' },
      { name: 'others', label: 'Outros avisos por SMS: sim = sempre, não = nunca (vazio = só quando o WhatsApp falhar)' },
      { name: 'perDay', label: 'Máximo de SMS por dia, para não gastar o plano do chip (vazio = 400)' },
      { name: 'sim', label: 'Chip a usar, num telemóvel com dois (1 ou 2; vazio = o principal)' },
      { name: 'server', label: 'Servidor próprio da app, se tiver um (vazio = o gratuito da app)' },
    ],
    secretLabel: 'Senha que a app mostra (com a cifra da app ligada: senha, espaço, frase secreta)',
  },
  {
    key: 'PUBLIC_WEBCAMS', label: 'Câmaras públicas — Windy Webcams (opcional)',
    description: 'Chave gratuita em api.windy.com/keys (produto "Webcams API"). Sem chave usa só o OpenStreetMap, cujos servidores públicos ficam muitas vezes sobrecarregados.',
    hasBaseUrl: false, baseUrlLabel: '',
    settingsFields: [],
    secretLabel: 'Chave da API (x-windy-api-key)',
  },
  {
    key: 'FACEBOOK_LOGIN', label: 'Facebook Login — Entrar com Facebook',
    description: 'Botão "Entrar com Facebook" do login e do registo (developers.facebook.com → app → Facebook Login, domínio do site autorizado). Cores e textos do botão: Super Admin → Login & Registo.',
    hasBaseUrl: false, baseUrlLabel: '',
    settingsFields: [{ name: 'appId', label: 'App ID' }],
    secretLabel: 'App Secret',
  },
  {
    key: 'BIOMETRIC', label: 'Ponto biométrico',
    description: 'Controlo de assiduidade por dispositivo biométrico.',
    hasBaseUrl: true, baseUrlLabel: 'Endpoint do dispositivo/ponte',
    settingsFields: [
      { name: 'deviceModel', label: 'Modelo do dispositivo' },
      { name: 'location', label: 'Localização' },
    ],
    secretLabel: 'Token do dispositivo',
  },
];

export interface IntegrationView extends IntegrationCatalogEntry {
  enabled: boolean;
  environment: string;
  baseUrl: string | null;
  settings: Record<string, unknown>;
  hasSecret: boolean;
  lastStatus: string | null;
  lastTestAt: Date | null;
}

export interface UpdateIntegrationInput {
  enabled?: boolean;
  environment?: 'TEST' | 'PRODUCTION';
  baseUrl?: string | null;
  settings?: Record<string, unknown>;
  secret?: string; // se vazio/omitido, mantém o existente
}

/** Configuração ACTIVA (com segredo desencriptado) para os adaptadores usarem. */
export interface ActiveIntegration {
  key: string;
  environment: string;
  baseUrl: string | null;
  settings: Record<string, unknown>;
  secret: string | null;
}

@Injectable()
export class IntegrationsService {
  /** Números já registados (ou tentados) na Cloud API desde o arranque. O registo só
   *  acontece com WHATSAPP_REGISTER_PIN definido no ambiente (ação explícita do admin). */
  private static readonly registoRecusado = new Set<string>();
  private readonly logger = new Logger(IntegrationsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key(): string {
    return this.config.get('CONFIG_ENCRYPTION_KEY', { infer: true });
  }

  private entry(key: string): IntegrationCatalogEntry {
    const e = INTEGRATION_CATALOG.find((c) => c.key === key);
    if (!e) throw new BadRequestException(`Integração desconhecida: ${key}`);
    return e;
  }

  /** Lista todas as integrações (catálogo + estado actual), sem expor segredos. */
  async list(): Promise<IntegrationView[]> {
    const rows = await this.prisma.integration.findMany();
    const byKey = new Map(rows.map((r) => [r.key, r]));
    return INTEGRATION_CATALOG.map((c) => {
      const r = byKey.get(c.key);
      return {
        ...c,
        enabled: r?.enabled ?? false,
        environment: r?.environment ?? 'TEST',
        baseUrl: r?.baseUrl ?? null,
        settings: (r?.settings as Record<string, unknown>) ?? {},
        hasSecret: !!r?.secretEnc,
        lastStatus: r?.lastStatus ?? null,
        lastTestAt: r?.lastTestAt ?? null,
      };
    });
  }

  async update(key: string, dto: UpdateIntegrationInput): Promise<IntegrationView> {
    const entry = this.entry(key);
    const existing = await this.prisma.integration.findUnique({ where: { key } });
    const secretEnc =
      dto.secret && dto.secret.trim().length > 0
        ? encryptSecret(dto.secret.trim(), this.key)
        : existing?.secretEnc ?? null;

    await this.prisma.integration.upsert({
      where: { key },
      create: {
        key, label: entry.label,
        enabled: dto.enabled ?? false,
        environment: dto.environment ?? 'TEST',
        baseUrl: dto.baseUrl ?? null,
        settings: (dto.settings ?? {}) as object,
        secretEnc,
      },
      update: {
        enabled: dto.enabled ?? existing?.enabled ?? false,
        environment: dto.environment ?? existing?.environment ?? 'TEST',
        baseUrl: dto.baseUrl !== undefined ? dto.baseUrl : existing?.baseUrl ?? null,
        settings: (dto.settings ?? existing?.settings ?? {}) as object,
        secretEnc,
      },
    });
    return (await this.list()).find((v) => v.key === key)!;
  }

  /** Teste de ligação simples (reachability). Guarda o resultado. */
  async test(key: string, direct?: () => Promise<{ ok: boolean; status: string }>): Promise<{ ok: boolean; status: string }> {
    const entry = this.entry(key);
    const row = await this.prisma.integration.findUnique({ where: { key } });
    let result: { ok: boolean; status: string };

    if (!row || !row.enabled) {
      result = { ok: false, status: 'Integração desligada' };
    } else if (direct) {
      result = await direct();
    } else if (entry.hasBaseUrl) {
      if (!row.baseUrl) {
        result = { ok: false, status: 'Falta o endpoint (Base URL)' };
      } else if (!isSafePublicUrl(row.baseUrl)) {
        // Defesa SSRF: não deixar o servidor sondar alvos internos/privados.
        result = { ok: false, status: 'URL inválido (use https público, não endereços internos)' };
      } else {
        try {
          const res = await fetch(row.baseUrl, { method: 'GET', signal: AbortSignal.timeout(6000) });
          result = { ok: res.status < 500, status: `Resposta HTTP ${res.status}` };
        } catch (e) {
          result = { ok: false, status: `Sem ligação: ${(e as Error).message}` };
        }
      }
    } else if (key === 'PUBLIC_WEBCAMS' && row.secretEnc) {
      // Teste real: pergunta à Windy com a chave guardada (câmaras perto de Luanda).
      const secret = (await this.getActive(key).catch(() => null))?.secret;
      try {
        const res = await fetch(`${process.env.WINDY_WEBCAMS_URL || 'https://api.windy.com/webcams/api/v3/webcams'}?nearby=-8.8383,13.2344,250&limit=1`, {
          headers: { 'x-windy-api-key': secret ?? '', accept: 'application/json' }, signal: AbortSignal.timeout(8000),
        });
        if (res.status === 401 || res.status === 403) result = { ok: false, status: 'Chave da Windy inválida' };
        else if (!res.ok) result = { ok: false, status: `Windy respondeu HTTP ${res.status}` };
        else {
          const j = (await res.json().catch(() => ({}))) as { total?: number };
          result = { ok: true, status: `Chave válida · ${typeof j.total === 'number' ? j.total : '?'} câmaras até 250 km de Luanda` };
        }
      } catch (e) {
        result = { ok: false, status: `Sem ligação à Windy: ${(e as Error).message}` };
      }
    } else if (key === 'WHATSAPP') {
      result = await this.testWhatsapp(row.settings as Record<string, unknown> | null);
    } else if (key === 'FACEBOOK_LOGIN') {
      // Teste real: pede o app token à Graph API com App ID + App Secret.
      const appId = String((row.settings as Record<string, unknown> | null)?.appId ?? '').trim();
      const secret = (await this.getActive(key).catch(() => null))?.secret;
      if (!appId) result = { ok: false, status: 'Falta o App ID' };
      else if (!secret) result = { ok: false, status: 'Falta o App Secret' };
      else {
        try {
          const g = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v19.0';
          const res = await fetch(`${g}/oauth/access_token?client_id=${encodeURIComponent(appId)}&client_secret=${encodeURIComponent(secret)}&grant_type=client_credentials`, { signal: AbortSignal.timeout(8000) });
          const j = (await res.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
          result = res.ok && j.access_token
            ? { ok: true, status: 'App ID e App Secret válidos' }
            : { ok: false, status: `Facebook recusou: ${j.error?.message ?? `HTTP ${res.status}`}` };
        } catch (e) {
          result = { ok: false, status: `Sem ligação ao Facebook: ${(e as Error).message}` };
        }
      }
    } else {
      result = row.secretEnc
        ? { ok: true, status: 'Credenciais guardadas' }
        : { ok: false, status: 'Faltam credenciais' };
    }

    await this.prisma.integration.update({
      where: { key },
      data: { lastStatus: result.status, lastTestAt: new Date() },
    }).catch(() => undefined);
    return result;
  }

  /** Teste real do WhatsApp: valida token + Phone Number ID na Graph API e envia
   *  uma mensagem de teste ao(s) WhatsApp do administrador. */
  private async testWhatsapp(settings: Record<string, unknown> | null): Promise<{ ok: boolean; status: string }> {
    const phoneId = String(settings?.phoneNumberId ?? '').trim();
    const token = (await this.getActive('WHATSAPP').catch(() => null))?.secret;
    if (!phoneId) return { ok: false, status: 'Falta o Phone Number ID' };
    if (!token) return { ok: false, status: 'Falta o Access token' };
    const g = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v20.0';
    const auth = { authorization: `Bearer ${token}` };
    let numero = '';
    const avisos: string[] = [];
    type Num = { display_phone_number?: string; verified_name?: string; status?: string; platform_type?: string; name_status?: string; code_verification_status?: string; account_mode?: string; error?: { message?: string } };
    const ler = async (): Promise<{ ok: boolean; j: Num }> => {
      const res = await fetch(`${g}/${encodeURIComponent(phoneId)}?fields=display_phone_number,verified_name,quality_rating,status,platform_type,name_status,code_verification_status,account_mode`, { headers: auth, signal: AbortSignal.timeout(10_000) });
      return { ok: res.ok, j: (await res.json().catch(() => ({}))) as Num };
    };
    try {
      let { ok, j } = await ler();
      if (!ok) return { ok: false, status: `Meta recusou: ${j.error?.message ?? 'pedido inválido'}` };
      let registoTentado = false;
      // Número fora da Cloud API: não recebe nem entrega mensagens. Com o PIN de dois
      // passos em WHATSAPP_REGISTER_PIN (segredo só no ambiente), regista-o na API.
      const pin = String(process.env.WHATSAPP_REGISTER_PIN ?? '').replace(/\D/g, '');
      // Uma recusa (ex.: PIN errado) não se repete até reiniciar: a Meta limita os registos.
      if (j.platform_type && j.platform_type !== 'CLOUD_API' && pin.length === 6 && !IntegrationsService.registoRecusado.has(phoneId)) {
        registoTentado = true;
        const r = await fetch(`${g}/${encodeURIComponent(phoneId)}/register`, {
          method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
        });
        const rj = (await r.json().catch(() => ({}))) as { error?: { message?: string; error_user_msg?: string } };
        // Uma tentativa por número e por arranque (sucesso ou recusa): a Meta limita os registos.
        IntegrationsService.registoRecusado.add(phoneId);
        avisos.push(r.ok ? 'número registado na API agora' : `registo recusado: ${rj.error?.error_user_msg ?? rj.error?.message ?? `HTTP ${r.status}`}`);
        const nova = await ler().catch(() => null);
        if (nova?.ok) ({ ok, j } = nova);
      }
      numero = `${j.display_phone_number ?? phoneId}${j.verified_name ? ` (${j.verified_name})` : ''}`;
      const estado = [
        `estado ${j.status ?? '?'}`, `plataforma ${j.platform_type ?? '?'}`,
        `nome ${j.name_status ?? '?'}`, `verificação ${j.code_verification_status ?? '?'}`,
        ...(j.account_mode ? [`modo ${j.account_mode}`] : []),
      ].join(', ');
      numero = `${numero} [${estado}]`;
      if (j.platform_type && j.platform_type !== 'CLOUD_API' && !registoTentado) {
        avisos.push(pin.length === 6
          ? 'o número não está registado na Cloud API (registo já tentado; confirme o PIN e reinicie o serviço)'
          : 'o número não está registado na Cloud API: não recebe nem entrega mensagens (defina WHATSAPP_REGISTER_PIN e teste de novo)');
      }
    } catch (e) {
      return { ok: false, status: `Sem ligação à Meta: ${(e as Error).message}` };
    }
    // Liga a app à conta WABA para receber as mensagens e os estados de entrega.
    const waba = String(settings?.wabaId ?? '').replace(/\D/g, '');
    if (waba) {
      try {
        const r = await fetch(`${g}/${waba}/subscribed_apps`, { method: 'POST', headers: auth, signal: AbortSignal.timeout(10_000) });
        const rj = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
        avisos.push(r.ok ? 'app ligada à conta WABA' : `ligação à WABA recusada: ${rj.error?.message ?? 'erro'}`);
      } catch { avisos.push('sem ligação à Meta para a WABA'); }
    }
    if (avisos.length) numero = `${numero} · ${avisos.join(' · ')}`;
    // Mesmo formato dos avisos reais: 9 dígitos angolanos ganham o 244; «00» inicial sai.
    let to = (String(settings?.adminPhone ?? '').split(/[,;]/)[0] ?? '').replace(/\D/g, '');
    if (to.startsWith('00')) to = to.slice(2);
    if (to.length === 9 && to.startsWith('9')) to = `244${to}`;
    if (to && (to.length < 10 || to.length > 15)) return { ok: true, status: `Token válido · ${numero} · número do administrador inválido` };
    if (!to) return { ok: true, status: `Token válido · ${numero}` };
    try {
      const res = await fetch(`${g}/${encodeURIComponent(phoneId)}/messages`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: 'LPS Vendas: mensagem de teste do WhatsApp. A ligação está a funcionar.' } }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return res.ok
        ? { ok: true, status: `Token válido · ${numero} · teste enviado para +${to}` }
        : { ok: false, status: `Token válido · ${numero} · envio recusado: ${j.error?.message ?? `HTTP ${res.status}`}` };
    } catch (e) {
      return { ok: false, status: `Token válido · ${numero} · sem ligação no envio: ${(e as Error).message}` };
    }
  }

  /**
   * Configuração ACTIVA de uma integração (segredo desencriptado), para os
   * adaptadores. Devolve null se a integração não existir ou estiver desligada.
   */
  async getActive(key: string): Promise<ActiveIntegration | null> {
    const row = await this.prisma.integration.findUnique({ where: { key } });
    if (!row || !row.enabled) return null;
    let secret: string | null = null;
    if (row.secretEnc) {
      try { secret = decryptSecret(row.secretEnc, this.key); }
      catch (e) { this.logger.error(`Falha ao desencriptar segredo de ${key}`, (e as Error).stack); }
    }
    return {
      key: row.key,
      environment: row.environment,
      baseUrl: row.baseUrl,
      settings: (row.settings as Record<string, unknown>) ?? {},
      secret,
    };
  }
}

/**
 * Defesa SSRF: só permite testar URLs http(s) com host público — bloqueia
 * loopback, redes privadas e link-local (ex.: 169.254.169.254 metadata).
 */
export function isSafePublicUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return false;
  // IPv4 privado / loopback / link-local
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return false;
  }
  // IPv6 loopback / link-local / ULA
  if (host === '::1' || host.startsWith('fe80') || host.startsWith('fc') || host.startsWith('fd')) return false;
  return true;
}
