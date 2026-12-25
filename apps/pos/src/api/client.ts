import { API_URL } from '../config';
import type { ResetDelivery } from '../components/ResetDeliveryNote';
import { checkCloudNow, cloudReady } from '../cloudApi';
import { isNativeApp } from '../config';
import { anotarFalhaDaLoja, anotarSucessoDaLoja, baseParaPedido } from '../offline/shopLink';
import { normalizeCompany } from '@nexus/offline-core';
import { companyScope, readCacheGet, readCacheSet } from '../offline/company';
import { queryCatalog } from '../offline/catalog';
import { customersStore } from '../offline/indexedList';
import { syncAuth, setSyncRefresh } from '../offline/syncIdentity';
import { isOfflineToken } from '../offline/credentials';
import { canQueue, enqueueWrite, newOpId, replayOutbox, withSnake, type OutboxOp, type SendResult } from '../offline/outbox';
import type { PromoRow } from '../pos/promo';
import type {
  CashSession,
  ChatContact,
  ChatMessage,
  Customer,
  CustomerChatMessage,
  CustomerContact,
  DocumentIdentity,
  EmitInvoiceInput,
  EmittedInvoice,
  Operator,
  OperatorsResponse,
  Product,
  ReceiptFiscalInfo,
  ReportX,
  SaleRow,
  SaleDetail,
  SalaryAdvance,
  AdvanceLimit,
  ConsumptionLimit,
  SelfConsumption,
  ShiftClose,
  TenantLoginInput,
  TokenPair,
} from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthHooks {
  getAccessToken(): string | null;
  getCompanyCode(): string | undefined;
  refresh(): Promise<boolean>;
  onAuthLost(): void;
}

let hooks: AuthHooks | null = null;
export function configureApi(h: AuthHooks): void {
  hooks = h;
}

interface RequestOptions {
  auth?: boolean;
  retry?: boolean;
  /** `false` = esta escrita nunca vai para a fila offline. */
  queue?: boolean;
  /**
   * Pedido do MOTOR DA FILA (vendas/turnos/alterações feitas sem rede). Sem
   * sessão viva utilizável, usa a identidade de sincronização do aparelho —
   * a fila sobe sem ninguém ter de entrar na Caixa (ver pos/syncAuth.ts).
   */
  background?: boolean;
  /** Empresa a que o pedido PERTENCE (trabalho em fila): recusa sair com a credencial de outra. */
  company?: string;
  /** Interno: já é a repetição noutro servidor (não troca outra vez). */
  failover?: boolean;
}

/** Credencial do pedido: sessão viva; no motor da fila, a do aparelho se não houver sessão viva. */
async function credencial(background: boolean): Promise<{ token: string | null; code: string | undefined; doAparelho: boolean }> {
  const token = hooks?.getAccessToken() ?? null;
  const code = hooks?.getCompanyCode();
  if (background && isNativeApp() && (!token || isOfflineToken(token))) {
    await syncAuth.waitSettled();
    const vivo = hooks?.getAccessToken() ?? null;
    if (vivo && !isOfflineToken(vivo)) return { token: vivo, code: hooks?.getCompanyCode(), doAparelho: false };
    const b = await syncAuth.credential();
    if (b) return { token: b.accessToken, code: b.companyCode, doAparelho: true };
  }
  return { token, code, doAparelho: false };
}

/** Empresa da credencial com que a fila vai subir AGORA (`undefined` = ninguém identificado). */
export async function queueCompany(): Promise<string | undefined> {
  return normalizeCompany((await credencial(true)).code) ?? undefined;
}

async function parseError(res: Response): Promise<ApiError> {
  let message = `Erro ${res.status}`;
  let body: unknown;
  try {
    body = await res.json();
    const m = (body as { message?: string | string[] })?.message;
    if (Array.isArray(m)) message = m.join('; ');
    else if (typeof m === 'string') message = m;
  } catch {
    /* sem corpo JSON */
  }
  return new ApiError(res.status, message, body);
}

/** Página da PLATAFORMA (Render suspenso, Railway sem serviço…), não um erro JSON da nossa API: o pedido nunca chegou à API. */
function isPlatformDown(res: Response): boolean {
  // Só 503 em HTML (ex.: «Service Suspended» do Render): um 502/504 de gateway pode vir DEPOIS de a API ter gravado.
  return res.status === 503 && !(res.headers.get('content-type') || '').includes('application/json');
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const { auth = true, retry = true, background = false } = options;
  // OFFLINE-FIRST (read-through cache): LEITURAS (GET) guardadas na cache
  // partilhada e servidas de lá quando não há rede. ADITIVO: online devolve
  // sempre fresco; escrita/POST não têm cache. Mesma cache que a Gestão usa
  // (mesma origem no Android) → dados partilhados localmente sem servidor.
  const isGet = method.toUpperCase() === 'GET';
  // Dados "ao vivo" NUNCA vêm da memória: o rascunho do carrinho (voltariam artigos
  // já vendidos) e o turno atual (a app tem o seu espelho próprio, offline/shifts).
  // `/changes` (incrementais) e `/auth/` (credenciais offline) nunca vêm da memória:
  // uma página antiga repetida sobrepunha edições offline ou renovava credenciais.
  const cacheavel = isGet && !/^\/(pos\/cart-draft|cashbox\/session\/current|pos\/products|auth\/)/.test(path) && !/\/changes(\?|$)/.test(path);
  // Produtos: base indexada própria (offline/catalog) — milhões de produtos.
  const produtos = isGet && /^\/pos\/products(\?|$)/.test(path);
  const clientes = isGet && /^\/pos\/customers(\?|$)/.test(path);
  const doCatalogo = async (): Promise<T | null> => {
    const company = hooks?.getCompanyCode();
    if (clientes && company) {
      const u = new URL(path, 'http://x');
      const rows = await customersStore.query(company, { q: u.searchParams.get('q') ?? '', limit: Number(u.searchParams.get('limit')) || 300 }).catch(() => []);
      return rows.length || u.searchParams.get('q') ? (rows as unknown as T) : null;
    }
    if (!produtos || !company) return null;
    const u = new URL(path, 'http://x');
    const rows = await queryCatalog(company, {
      q: u.searchParams.get('q') ?? '', limit: Number(u.searchParams.get('limit')) || 300,
      offset: Number(u.searchParams.get('offset')) || 0, anyStore: u.searchParams.get('caixa') !== '1',
    }).catch(() => []);
    return rows as unknown as T;
  };
  const empresa = companyScope.current();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let doAparelho = false;
  if (auth) {
    const cred = await credencial(background);
    doAparelho = cred.doAparelho;
    // Entrou outra empresa entretanto: este trabalho espera pela sua (401 = «sem credencial», fica em fila).
    if (options.company && normalizeCompany(cred.code) !== normalizeCompany(options.company)) {
      throw new ApiError(401, 'À espera que esta empresa volte a entrar neste aparelho.');
    }
    if (cred.token) headers.Authorization = `Bearer ${cred.token}`;
    if (cred.code) headers['X-Tenant-Code'] = cred.code;
  }

  // ESCRITA na app instalada (cliente novo, tema, autoconsumo, férias, pedidos…):
  // UUID de idempotência desde a 1.ª tentativa; sem rede vai para a FILA do
  // aparelho e sobe sozinha quando a ligação volta (vendas e turnos têm o seu
  // próprio motor, `offline/sync`, e ficam de fora — ver `canQueue`).
  const queueable = isNativeApp() && !isGet && options.queue !== false && canQueue(method, path);
  const opId = queueable ? newOpId() : undefined;
  if (opId) headers['X-Client-Op-Id'] = opId;

  // NOTA: NÃO usamos `navigator.onLine` para decidir se há rede — nas apps nativas
  // (Electron ndombaxi://, WebView Android) ele reporta `false` mesmo com internet,
  // bloqueando tudo ("sem ligação"). Fiável é tentar o fetch e, ao falhar, servir a
  // cache (catch abaixo). A venda offline continua a ser tratada pela fila.

  // MEMÓRIA INTERNA PRIMEIRO: se o aparelho já sabe que está sem servidor, não
  // espera por um pedido que vai falhar — leituras da memória, escritas seguem
  // logo pelo caminho offline (fila de vendas/turno). Sonda em 2.º plano.
  if (isNativeApp() && semRede) {
    sondarServidor();
    if (queueable && opId) return (await guardarNaFila(method, path, body, opId)) as T;
    const cat = await doCatalogo();
    if (cat) return cat;
    if (cacheavel) {
      const mem = (await readCacheGet<T>(path)) ?? (await readCacheGet<T>(path.split('?')[0]));
      if (mem != null) return mem;
    }
    throw new ApiError(0, 'Sem ligação ao servidor.');
  }

  let res: Response;
  // Troca de servidor da nuvem quando este falha (1.ª tentativa e não é o servidor da loja/local).
  // Só LEITURAS se repetem sozinhas; uma ESCRITA só se repete quando é CERTO que não chegou à API
  // (página da plataforma) — nunca uma venda/pagamento em duplicado. As da app vão para a fila (mesmo id).
  const canFailover = options.failover !== false && (!isNativeApp() || baseParaPedido(API_URL) === API_URL);
  const again = () => request<T>(method, path, body, { ...options, failover: false });
  // Trocou de servidor (esta verificação ou outra em paralelo) desde que este pedido começou?
  const switched = async (from: string) => (await checkCloudNow()) || API_URL !== from;
  if (canFailover) await cloudReady(); // 1.º pedido: espera pela escolha do servidor (≤ 3 s, depois é instantâneo)
  const startBase = API_URL;
  // Timeout defensivo: evita spinner infinito quando o servidor está a acordar.
  // Na app, uma leitura não espera mais de 12 s — responde a memória interna.
  const ctrl = new AbortController();
  // Escrita que pode ir para a fila: no máximo 8 s à espera da rede, depois fica
  // guardada (idempotente — X-Client-Op-Id). Vendas e turnos têm o seu motor.
  const timer = setTimeout(() => ctrl.abort(), isNativeApp() && isGet ? 12_000 : queueable ? 8_000 : 90_000);
  try {
    // SERVIDOR DA LOJA primeiro, se houver um configurado e a responder. É o
    // que dá ao telemóvel o sistema INTEIRO sem internet: quem responde é a
    // mesma API, a correr no computador do balcão. Sem loja configurada — ou
    // com ela em silêncio — isto devolve exatamente a nuvem de sempre.
    const base = isNativeApp() ? baseParaPedido(API_URL) : API_URL;
    const eraDaLoja = base !== API_URL;
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    // Respondeu (mesmo que com erro): o servidor da loja está vivo.
    if (eraDaLoja) anotarSucessoDaLoja();
    if (isNativeApp()) marcarComRede();
  } catch (e) {
    // Servidor da nuvem sem resposta (ex.: suspenso): verifica já e repete UMA vez no outro.
    // Sem resposta: verifica a nuvem já. Leitura → repete no servidor que responde; escrita/tempo
    // esgotado → não repete (pode ter chegado), mas os pedidos seguintes já vão para o servidor bom.
    if (canFailover && isGet && (e as Error)?.name !== 'AbortError' && await switched(startBase)) return again();
    if (canFailover) void checkCloudNow();
    if (isNativeApp()) marcarSemRede();
    // Silêncio do servidor da loja. Ao fim de algumas falhas seguidas o
    // aparelho volta à nuvem sozinho — quem saiu da loja continua a trabalhar.
    if (isNativeApp() && baseParaPedido(API_URL) !== API_URL) anotarFalhaDaLoja();
    if (queueable && opId) return (await guardarNaFila(method, path, body, opId)) as T;
    if (isNativeApp()) { const cat = await doCatalogo(); if (cat) return cat; }
    if (cacheavel && (isNativeApp() || (e as Error)?.name !== 'AbortError')) {
      const cached = (await readCacheGet<T>(path)) ?? (await readCacheGet<T>(path.split('?')[0]));
      if (cached != null) return cached;
    }
    throw new ApiError(0, (e as Error)?.name === 'AbortError'
      ? 'O servidor demorou demasiado a responder. Tente novamente.'
      : 'Sem ligação ao servidor. Verifique a rede e o endereço da API.');
  } finally { clearTimeout(timer); }

  // 502/503/504 (servidor em baixo/suspenso): troca de servidor e repete UMA vez.
  if (canFailover && (isGet || isPlatformDown(res)) && (res.status === 502 || res.status === 503 || res.status === 504) && await switched(startBase)) return again();
  if (res.status === 401 && auth && retry && doAparelho) {
    // Identidade do aparelho: renova-a (nunca toca na sessão viva) e repete uma vez.
    if (await syncAuth.renew() === 'ok') return request<T>(method, path, body, { ...options, retry: false });
    throw await parseError(res);
  }
  if (res.status === 401 && auth && retry && hooks) {
    const ok = await hooks.refresh();
    if (ok) return request<T>(method, path, body, { ...options, auth, retry: false });
    // O refresh decide se termina a sessão: só o faz quando o refresh token é
    // REJEITADO (401/403). Falhas de rede/servidor (API a acordar) preservam a
    // sessão — devolvemos o erro para a UI tratar (ex.: modo offline) sem logout.
    throw await parseError(res);
  }

  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = (text ? JSON.parse(text) : undefined) as T;
  if (cacheavel && data !== undefined) {
    // `empresa` lida ANTES do pedido: a resposta guarda-se na empresa que a pediu.
    void readCacheSet(path, data, empresa);
    if (path.includes('?')) void readCacheSet(path.split('?')[0], data, empresa);
  }
  return data;
}

/** Guarda a escrita na fila e reflete-a já na memória (cliente novo aparece na pesquisa). */
async function guardarNaFila(method: string, path: string, body: unknown, opId: string): Promise<unknown> {
  const res = await enqueueWrite(method, path, body, opId);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ndombaxi:outbox-changed'));
  const company = hooks?.getCompanyCode();
  const M = method.toUpperCase();
  const c = path.split('?')[0].match(/^\/pos\/customers(?:\/([^/]+))?$/);
  if (company && c) {
    const b = withSnake((body && typeof body === 'object' ? body : {}) as Record<string, unknown>);
    if (M === 'POST' && !c[1]) await customersStore.apply(company, 'create', String((res as { id?: string }).id), b).catch(() => undefined);
    else if (c[1]) await customersStore.apply(company, M === 'DELETE' ? 'delete' : 'update', c[1], b).catch(() => undefined);
  }
  return res;
}

/** Envia UMA operação da fila offline (com o seu UUID de idempotência). */
async function sendQueuedWrite(op: OutboxOp, refreshed = false): Promise<SendResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Client-Op-Id': op.id };
  const cred = await credencial(true);
  if (cred.token) headers.Authorization = `Bearer ${cred.token}`;
  const code = cred.code;
  // A empresa mudou a meio do envio: pára aqui, a alteração continua guardada.
  if (!companyScope.owns(op, code)) return { ok: false, status: 401, message: 'À espera da empresa desta alteração.', retry: true };
  if (code) headers['X-Tenant-Code'] = code;
  let res: Response;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60_000);
    res = await fetch(`${baseParaPedido(API_URL)}${op.path}`, { method: op.method, headers, body: op.body === undefined ? undefined : JSON.stringify(op.body), signal: ctrl.signal });
    clearTimeout(t);
  } catch { return { ok: false, status: 0, message: 'Sem ligação ao servidor.', retry: true }; }
  if (res.status === 401 && cred.doAparelho && !refreshed) {
    if (await syncAuth.renew() === 'ok') return sendQueuedWrite(op, true);
    return { ok: false, status: 401, message: 'Sessão expirada.', retry: true };
  }
  if (res.status === 401 && hooks && !refreshed) {
    if (await hooks.refresh()) return sendQueuedWrite(op, true);
    return { ok: false, status: 401, message: 'Sessão expirada.', retry: true };
  }
  if (res.ok) {
    const text = res.status === 204 ? '' : await res.text().catch(() => '');
    let data: unknown; try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    // Cliente criado sem rede já subiu: troca o registo provisório pelo do servidor.
    const company = code;
    if (company && op.localId && /^\/pos\/customers(\?|$)/.test(op.path)) {
      await customersStore.apply(company, 'delete', op.localId).catch(() => undefined);
      const id = data && typeof data === 'object' ? (data as { id?: string }).id : undefined;
      if (id) await customersStore.apply(company, 'create', id, data as Record<string, unknown>).catch(() => undefined);
    }
    return { ok: true, data };
  }
  const err = await parseError(res);
  return { ok: false, status: res.status, message: err.message, retry: res.status >= 500 || res.status === 429 || res.status === 408 || res.status === 401 };
}

/** Reenvia as alterações feitas sem rede (antes das vendas, pelo motor de sincronização). */
export async function replayQueuedWrites(company?: string): Promise<number> {
  return replayOutbox((op) => sendQueuedWrite(op), company ?? (await queueCompany()));
}

/** Estado de ligação conhecido pela app (ver `request`). */
let semRede = false;
let ultimaSonda = 0;
function marcarSemRede(): void { semRede = true; }
function marcarComRede(): void {
  if (semRede && typeof window !== 'undefined') window.dispatchEvent(new Event('online')); // a fila sobe sozinha
  semRede = false;
}
/** O motor da fila confirmou que o servidor responde: os pedidos voltam a sair já (sem esperar pela sonda de 15 s). */
export function confirmarRede(): void { marcarComRede(); }
function sondarServidor(): void {
  if (Date.now() - ultimaSonda < 15_000) return;
  ultimaSonda = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8_000);
  fetch(`${baseParaPedido(API_URL)}/health`, { signal: ctrl.signal })
    .then((r) => { if (r.ok) marcarComRede(); else void checkCloudNow().then((m) => { if (m) marcarComRede(); }); })
    .catch(() => { void checkCloudNow().then((m) => { if (m) marcarComRede(); }); })
    .finally(() => clearTimeout(t));
}

/** Quantos produtos a grelha da Caixa carrega: com menos do que isto, tem o catálogo todo. */
export const POS_GRID = 300;

export const api = {
  /** Notificações do aparelho (Web Push). */
  pushKey: () => request<{ key: string }>('GET', '/push/key', undefined, { auth: false, background: true }),
  pushSubscribe: (sub: PushSubscriptionJSON) => request<{ ok: true }>('POST', '/push/subscribe', sub, { background: true }),
  login: (input: TenantLoginInput) =>
    request<TokenPair>('POST', '/auth/login', input, { auth: false }),
  /** Operadores da empresa — aceita o E-MAIL registado ou o código. */
  operators: (identifier: string) =>
    request<OperatorsResponse>('GET', `/auth/operators?company=${encodeURIComponent(identifier)}`, undefined, { auth: false }),
  /** Login com Google (a empresa é encontrada pelo e-mail da conta). */
  loginGoogle: (idToken: string, companyCode?: string) =>
    request<TokenPair & { companyCode: string; companyName: string }>('POST', '/auth/login/google', { idToken, companyCode }, { auth: false }),
  loginFacebook: (accessToken: string, companyCode?: string) =>
    request<TokenPair & { companyCode: string; companyName: string }>('POST', '/auth/login/facebook', { accessToken, companyCode }, { auth: false }),
  /** Aparência pública do login (cores e botões sociais do Super Admin) e App ID do Facebook. */
  publicLanding: () => request<{ config?: { authConfig?: Record<string, unknown>; trialDays?: number }; plans?: unknown[]; facebookAppId?: string | null }>('GET', '/public/landing', undefined, { auth: false }),
  /** Login do operador por nome (id) + PIN. */
  loginPin: (input: { companyCode: string; userId: string; pin: string }) =>
    request<TokenPair>('POST', '/auth/login/pin', input, { auth: false }),
  /** Login da caixa por E-MAIL do funcionário + PIN (descobre empresa+loja). */
  staffLogin: (email: string, pin: string) =>
    request<TokenPair & { companyCode: string }>('POST', '/auth/login/staff', { email, pin }, { auth: false }),
  /** Esqueci o PIN — envia link de recuperação por e-mail. */
  forgotPin: (email: string, companyCode?: string, via: 'EMAIL' | 'WHATSAPP' = 'EMAIL') =>
    request<{ ok: boolean; emailConfigured: boolean; channelConfigured?: boolean; delivery?: ResetDelivery }>('POST', '/auth/forgot-password', { email, kind: 'PIN', companyCode, via }, { auth: false }),
  /** Estado de entrega da mensagem de recuperação por WhatsApp. */
  forgotStatus: (track: string) => request<{ status: string; error: string | null }>('GET', `/auth/forgot-password/status?t=${encodeURIComponent(track)}`, undefined, { auth: false }),
  /** Canais de recuperação ligados (e-mail, WhatsApp). */
  recoveryChannels: () => request<{ email: boolean; whatsapp: boolean; sms?: boolean }>('GET', '/auth/recovery-channels', undefined, { auth: false }),
  /** Define o novo PIN a partir do token recebido por e-mail. */
  resetPin: (token: string, secret: string) =>
    request<{ ok: boolean; kind: string }>('POST', '/auth/reset-password', { token, secret }, { auth: false }),
  refresh: (refreshToken: string) =>
    request<TokenPair>('POST', '/auth/refresh', { refreshToken }, { auth: false }),
  logout: (refreshToken: string) =>
    request<void>('POST', '/auth/logout', { refreshToken }, { auth: false }),
  preferences: {
    get: () => request<{ theme: string }>('GET', '/auth/me/preferences'),
    setTheme: (theme: string) =>
      request<{ theme: string }>('PATCH', '/auth/me/preferences', { theme }),
    /** Telemóvel (obrigatório) e canais de aviso do próprio utilizador. */
    notify: () => request<{ supported: boolean; phone: string | null; phoneVerified: boolean; email: string | null; codeChannels: { email: boolean; whatsapp: boolean; waLink?: boolean }; phoneRequired?: boolean }>('GET', '/auth/me/notify'),
    setNotify: (dto: { phone: string; password?: string }) => request<{ supported: boolean; phone: string | null }>('PATCH', '/auth/me/notify', dto),
    sendPhoneCode: (dto: { phone: string; channel: 'whatsapp' | 'email'; password?: string }) => request<{ sent: 'whatsapp' | 'email'; to: string }>('POST', '/auth/me/phone/send', dto),
    startPhoneWa: (dto: { phone: string; password?: string }) => request<{ link: string; text: string; to: string }>('POST', '/auth/me/phone/wa', dto),
    verifyPhoneCode: (code: string) => request<{ phone: string | null; phoneVerified: boolean }>('POST', '/auth/me/phone/verify', { code }),
  },

  /** Página/pesquisa do catálogo, até `POS_GRID` de cada vez (q: código/barras exatos, nome, marca). Nunca a lista inteira. */
  listProducts: (o: { q?: string; limit?: number; offset?: number; /** Procura em todas as lojas da empresa. */ anyStore?: boolean } = {}) => {
    const p = new URLSearchParams();
    if (o.q) p.set('q', o.q);
    p.set('limit', String(o.limit ?? POS_GRID));
    if (o.offset) p.set('offset', String(o.offset));
    // Várias lojas: a caixa só mostra o que se vende na loja em que está.
    if (!o.anyStore) p.set('caixa', '1');
    return request<Product[]>('GET', `/pos/products?${p.toString()}`);
  },
  /** Produtos do carrinho que não estão na grelha. Só o servidor sabe: sem rede dá erro (o carrinho fica como está). */
  productsByIds: (ids: string[]) => request<Product[]>('GET', `/pos/products/by-ids?ids=${ids.join(',')}`),
  /** Categorias de produto (separadores do catálogo no POS). */
  categories: () => request<Array<{ id: string; name: string }>>('GET', '/erp/stock/categories'),
  /** Estado resumido da subscrição (todas as funções): % do período gasto e dias restantes. */
  subscriptionStatus: () => request<{ active: boolean; pct: number; leftPct?: number; totalDays?: number; usedDays?: number; daysLeft: number; expiresAt: string | null; provider?: 'VENDUS'; plan?: string | null; renewUrl?: string }>('GET', '/subscription/status'),
  /** Alterações do catálogo (memória interna aos poucos). */
  productChanges: (since: string, after: string, limit = 5000) =>
    request<{ items: Product[]; next: { since: string; after: string } | null }>(
      'GET', `/pos/products/changes?limit=${limit}&since=${encodeURIComponent(since)}&after=${encodeURIComponent(after)}`),
  listPromotions: () => request<PromoRow[]>('GET', '/promotions'),
  /** Alterações de clientes (memória interna aos poucos). */
  customerChanges: (since: string, after: string, limit = 5000) =>
    request<{ items: Customer[]; next: { since: string; after: string } | null }>(
      'GET', `/pos/customers/changes?limit=${limit}&since=${encodeURIComponent(since)}&after=${encodeURIComponent(after)}`),
  /** Clientes: página + pesquisa no servidor (nome, NIF, telefone, e-mail). */
  listCustomers: (o: { q?: string; limit?: number } = {}) =>
    request<Customer[]>('GET', `/pos/customers?limit=${o.limit ?? 300}${o.q ? `&q=${encodeURIComponent(o.q)}` : ''}`),
  createCustomer: (input: { taxId?: string; name: string; phone?: string }) =>
    request<Customer>('POST', '/pos/customers', input),
  /** Confirma o PIN do supervisor/gerente que aprova um desconto manual. */
  /** `maxRate`: desconto que o supervisor aprova — o token do servidor só cobre até aí (uma venda). */
  approveDiscount: (pin: string, maxRate?: number) => request<{ approverName: string; self: boolean; approvalToken?: string }>('POST', '/pos/discount/approve', { pin, ...(maxRate ? { maxRate } : {}) }),
  emitInvoice: (input: EmitInvoiceInput, opts: { background?: boolean; company?: string } = {}) =>
    request<EmittedInvoice>('POST', '/pos/invoices', input, { background: opts.background, company: opts.company }),
  /** Preços de um GRUPO DE PREÇO (só os produtos com preço próprio). */
  priceGroupPrices: (groupId: string) =>
    request<{ product_id: string; unit_price: string }[]>('GET', `/pos/price-groups/${groupId}/prices`),
  /** Selo da barra: a facturação desta empresa é emitida pelo Cegid Vendus? */
  fiscalBadge: () => request<{ vendus: boolean; validationNo?: string; feCertNo?: string; validUntil?: string | null }>('GET', '/fiscal-engine/badge'),
  /** Documento fiscal do motor externo (Cegid Vendus) de uma venda. */
  externalFiscal: (invoiceId: string) =>
    request<{ id: string; state: string; number: string | null; agt_number?: string | null; has_pdf: boolean; last_error: string | null } | null>('GET', `/fiscal-engine/invoice/${invoiceId}`),
  /** PDF ORIGINAL emitido pelo motor externo (sem alterações). */
  externalFiscalPdf: async (docId: string): Promise<Blob> => {
    const headers: Record<string, string> = {};
    const token = hooks?.getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const code = hooks?.getCompanyCode();
    if (code) headers['X-Tenant-Code'] = code;
    const res = await fetch(`${API_URL}/fiscal-engine/documents/${docId}/pdf`, { headers });
    if (!res.ok) throw await parseError(res);
    return res.blob();
  },
  /** Talão térmico gerado pelo Cegid Vendus: `html` (diálogo de impressão) ou `escpos` (base64). */
  externalFiscalPrint: (docId: string, format: 'html' | 'escpos', copy: 'ORIGINAL' | 'DUPLICATE') =>
    request<{ format: 'html' | 'escpos'; data: string; number: string | null }>('GET', `/fiscal-engine/documents/${docId}/print?format=${format}&copy=${copy}`),
  /** Apresenta este posto e recebe a sua série fiscal exclusiva (idempotente). */
  registerDevice: (input: { deviceKey: string; name: string; platform: string; storeId?: string }) =>
    request<{ deviceKey: string; name: string; series: string; storeId: string | null; settings?: { defaultDocType: 'FT' | 'FS'; pricesWithTax: boolean; showReference: boolean; paperWidth: '80' | '58' | null } }>(
      'POST', '/devices/register', input,
    ),
  /** Motivos das Notas de Crédito definidos no painel (Configuração › Motivos - Notas Crédito). */
  ncReasons: () => request<{ id: string; label: string }[]>('GET', '/config-lists/nc-reasons'),
  cancelInvoice: (id: string, reason: string) =>
    request<{ creditNoteNumber: string; grossTotal: number; refunds?: { type: string; amount: number }[] }>('POST', `/pos/invoices/${id}/cancel`, { reason }),
  /** `clientOpId`: chave estável entre tentativas — impede uma 2.ª nota de crédito
   *  quando a resposta se perde e o operador repete a MESMA devolução. */
  returnItems: (id: string, items: { productCode: string; quantity: number }[], reason: string, clientOpId?: string) =>
    request<{ creditNoteNumber: string; refundTotal: number; refunds?: { type: string; amount: number }[] }>('POST', `/pos/invoices/${id}/return`, { items, reason, clientOpId }),
  listSales: (from?: string, to?: string) => {
    const p = new URLSearchParams();
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    const qs = p.toString();
    return request<SaleRow[]>('GET', `/pos/invoices${qs ? '?' + qs : ''}`);
  },
  getSale: (id: string) => request<SaleDetail>('GET', `/pos/invoices/${id}`),
  // Rascunho do carrinho por operador (guardado no servidor → cross-device).
  getCartDraft: () =>
    request<{ lines: { productId: string; quantity: number }[]; customerId?: string | null } | null>('GET', '/pos/cart-draft'),
  saveCartDraft: (lines: { productId: string; quantity: number }[], customerId?: string | null) =>
    request<void>('POST', '/pos/cart-draft', { lines, customerId: customerId ?? null }),
  clearCartDraft: () => request<void>('DELETE', '/pos/cart-draft'),
  receiptInfo: () => request<ReceiptFiscalInfo>('GET', '/fiscal/receipt-info'),
  documentIdentity: () => request<DocumentIdentity>('GET', '/fiscal/document-identity'),

  // ── Turno de caixa ─────────────────────────────────────────
  currentSession: () => request<CashSession | null>('GET', '/cashbox/session/current'),
  // O aparelho (caixa) vai no pedido: o turno fica com o nome do caixa e a loja do funcionário.
  openSession: async (openingFloat: number, registerCode?: string) => {
    const deviceKey = await import('../offline/device').then((m) => m.deviceKey()).catch(() => undefined);
    return request<{ id: string }>('POST', '/cashbox/session/open', { openingFloat, registerCode, deviceKey });
  },
  // ── Multi-loja ─────────────────────────────────────────────
  myStores: () => request<{ current: string | null; canSwitchFreely: boolean; stores: { id: string; code: string; name: string }[]; mine?: string[]; openShift?: boolean }>('GET', '/auth/my-stores'),
  switchStore: (storeId: string, approvalPin?: string) =>
    request<TokenPair & { storeId: string; storeName: string; approvedBy: string | null }>('POST', '/auth/switch-store', { storeId, approvalPin }),
  cashMovement: (type: 'CASH_IN' | 'CASH_OUT', amount: number, reference?: string) =>
    request<{ id: string }>('POST', '/cashbox/session/movement', { type, amount, reference }),
  closeSession: (countedCash: number, notes?: string) =>
    request<ShiftClose>('POST', '/cashbox/session/close', { countedCash, notes }),
  reportX: () => request<ReportX>('GET', '/cashbox/report/x'),

  /**
   * Sobe o que foi feito SEM REDE (hoje: abertura e fecho de turno).
   *
   * Cada operação leva a sua chave (`opId`) e a sequência que este posto lhe
   * atribuiu. É por essa sequência que o servidor ordena o lote — a abertura do
   * turno entra antes das vendas, o fecho depois — e é a chave que impede um
   * reenvio de criar um segundo turno.
   */
  syncPush: (ops: {
    opId: string; seq: number; entity: string; op: 'create' | 'update' | 'delete';
    localId: string; payload: Record<string, unknown>; createdAt: string;
  }[], opts: { company?: string } = {}) => request<{ results: { opId: string; status: string; message?: string }[] }>(
    'POST', '/sync/push', { ops }, { background: true, company: opts.company },
  ),

  // ── Chat de equipa 1:1 (caixa ↔ gerente) ───────────────────
  chatContacts: () => request<ChatContact[]>('GET', '/chat/contacts'),
  chatMessages: (peer: string) => request<ChatMessage[]>('GET', `/chat/messages?peer=${encodeURIComponent(peer)}`),
  chatSend: (recipientId: string, body: string) => request<ChatMessage>('POST', '/chat/messages', { recipientId, body }),
  chatMarkRead: (peerId: string) => request<{ ok: boolean }>('POST', '/chat/read', { peerId }),
  chatDelete: (ids: string[]) => request<{ deleted: number }>('POST', '/chat/delete', { ids }),
  chatUnread: () => request<{ count: number }>('GET', '/chat/unread'),

  // ── Chat com clientes da loja (caixa) ──────────────────────
  custChatContacts: () => request<CustomerContact[]>('GET', '/ecommerce/customer-chat/contacts'),
  custChatMessages: (customer: string) => request<CustomerChatMessage[]>('GET', `/ecommerce/customer-chat/messages?customer=${encodeURIComponent(customer)}`),
  custChatSend: (customerId: string, body: string) => request<CustomerChatMessage>('POST', '/ecommerce/customer-chat/messages', { customerId, body }),
  custChatMarkRead: (customerId: string) => request<{ ok: boolean }>('POST', '/ecommerce/customer-chat/read', { customerId }),
  custChatDelete: (ids: string[]) => request<{ deleted: number }>('POST', '/ecommerce/customer-chat/delete', { ids }),
  custChatUnread: () => request<{ count: number }>('GET', '/ecommerce/customer-chat/unread'),

  /** Credenciais offline da empresa (permite a QUALQUER operador abrir a Caixa
   *  sem rede neste posto — ver `offline/credentials.ts`). */
  offlineCredentials: () =>
    request<import('../offline/credentials').CredentialBundle>('GET', '/auth/offline-credentials'),

  // ── Desbloqueio do ecrã de bloqueio (re-verifica o PIN do próprio caixa) ──
  /** Desbloquear quem não tem PIN: confirma a palavra-passe da sessão aberta. */
  verifyPassword: (password: string) => request<{ ok: boolean }>('POST', '/auth/verify-password', { password }),
  verifyPin: (pin: string) => request<{ ok: boolean }>('POST', '/auth/verify-pin', { pin }),
  /** Pass do funcionário (QR / código de barras). */
  loginPass: (code: string) =>
    request<TokenPair & { kind: 'TENANT' | 'PLATFORM'; companyCode?: string; companyName?: string }>('POST', '/auth/login/pass', { code }, { auth: false }),
  verifyPass: (code: string) => request<{ ok: boolean }>('POST', '/auth/verify-pass', { code }),
  /** Foto do utilizador autenticado (utilizador ou ficha de funcionário ligada). */
  myPhoto: () => request<{ photoUrl: string | null }>('GET', '/auth/me/photo'),

  // ── Consumo próprio (desconta no salário) ──────────────────
  registerConsumption: (productId: string, quantity: number) =>
    request<SelfConsumption & { employeeLinked: boolean }>('POST', '/hr/self-consumption', { productId, quantity }),
  registerConsumptions: (items: { productId: string; quantity: number }[]) =>
    request<{ registered: number; total: number; employeeLinked: boolean }>('POST', '/hr/self-consumption/bulk', { items }),
  myConsumptions: () => request<SelfConsumption[]>('GET', '/hr/self-consumption/mine'),
  consumptionLimit: () => request<ConsumptionLimit>('GET', '/hr/self-consumption/limit'),

  // ── Adiantamento salarial (pede → gestor aprova → desconta na folha) ──
  advanceLimit: () => request<AdvanceLimit>('GET', '/hr/salary-advance/limit'),
  requestAdvance: (amount: number, reason?: string) =>
    request<SalaryAdvance>('POST', '/hr/salary-advance', { amount, reason }),
  myAdvances: () => request<SalaryAdvance[]>('GET', '/hr/salary-advance/mine'),
  // ── Férias / ausências (pede → o gestor é notificado e decide em RH) ──
  myLeaves: () => request<{ linked: boolean; rows: import('./types').MyLeave[] }>('GET', '/leave/mine'),
  requestLeave: (dto: { type: string; startDate: string; endDate: string; reason?: string }) =>
    request<{ id: string }>('POST', '/leave/mine', dto),

  // ── Restauração · balcão (enviar à cozinha → chamar o pronto) ──
  fireToKitchen: (items: { productCode: string; quantity: number }[], customerName?: string) =>
    request<{ id: string; label: string }>('POST', '/restaurant/counter-orders', { items, customerName }),
  readyKitchenOrders: () =>
    request<{ id: string; label: string; total: string; etaMin: number | null; waitMin: number; ready: boolean; fromTable?: boolean;
      items: { productCode: string; description: string; unitPrice: string; quantity: string; kitchenStatus: string }[] }[]>(
      'GET', '/restaurant/counter-orders/ready'),
  productionAvailability: () =>
    request<{ id: string; name: string; stock: number; inProduction: number; status: 'FREE' | 'BUSY' | 'OUT' }[]>('GET', '/restaurant/availability'),
};

// Renovação da identidade de sincronização com o mesmo cliente (mesma base: nuvem ou servidor da loja).
setSyncRefresh((rt, company) => {
  void company;
  return request<TokenPair>('POST', '/auth/refresh', { refreshToken: rt }, { auth: false });
});
