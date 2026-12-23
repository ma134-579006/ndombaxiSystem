/**
 * Cliente da API Cegid Vendus (Angola) — https://www.vendus.co.ao/ws/
 *
 * Contrato confirmado na especificação OpenAPI publicada pela Cegid
 * (https://www.vendus.co.ao/ws/v1.1/api.jsonapi, consultada a 21-11-2026):
 *   • versão por omissão 1.1 (existe 1.2); a versão vai no caminho: /ws/v1.1/<recurso>/
 *   • autenticação por "Authorization: Bearer <api_key>" (também há Basic e ?api_key=,
 *     que NÃO usamos — a chave nunca vai no URL, logo nunca aparece em logs de proxies);
 *   • códigos: 401 chave inválida, 403 sem permissão, 404, 415, 422 validação, 429 limite,
 *     5xx erro interno; cabeçalhos Rate-Limit-*; paginação per_page/page (máx. 1000).
 *
 * Este ficheiro não conhece a base de dados: recebe a chave já decifrada, faz o
 * pedido com prazo e devolve um resultado CLASSIFICADO (nunca lança por HTTP).
 */

/** Classes de falha que a monitorização distingue (missão, fase 15: A–F). */
export type VendusErrorCode =
  | 'CHAVE_INVALIDA' // A — 401
  | 'SEM_PERMISSAO' // 403 (utilizador da chave sem permissão / plano)
  | 'SUBSCRICAO_INACTIVA' // B — registo/plano sem subscrição activa
  | 'VALIDACAO' // 400/422 — pedido recusado pelo Vendus (dados)
  | 'NAO_ENCONTRADO' // 404
  | 'LIMITE' // 429
  | 'INDISPONIVEL' // D — 5xx
  | 'TIMEOUT' // D — sem resposta no prazo (pode ter sido processado!)
  | 'REDE' // D — falha de ligação antes de enviar
  | 'RESPOSTA_INVALIDA'; // resposta que não é JSON / PDF

export interface VendusResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  /** Binário (PDF). */
  bytes?: Buffer;
  error?: { code: VendusErrorCode; message: string };
  rateLimit?: { remaining?: number; reset?: number };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface VendusClientOptions {
  baseUrl: string; // ex.: https://www.vendus.co.ao/ws
  version: string; // ex.: 1.1
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/** Versões publicadas pela Cegid (a 21-11-2026). Outras são recusadas na configuração. */
export const VENDUS_VERSIONS = ['1.0', '1.1', '1.2'] as const;
export const VENDUS_DEFAULT_VERSION = '1.1';

/** Mensagem de erro legível a partir do corpo (formato não documentado → tolerante). */
export function vendusErrorMessage(body: unknown, fallback: string): string {
  if (!body) return fallback;
  if (typeof body === 'string') return body.slice(0, 300) || fallback;
  const b = body as Record<string, any>;
  if (Array.isArray(b.errors) && b.errors.length) {
    // Com errors_full=yes o Vendus devolve `message` como objecto (ex.: campo → texto).
    return b.errors.map((e: any) => (typeof e === 'string' ? e : [e.code, flat(e.message ?? e.description ?? e.field ?? e)].filter(Boolean).join(' '))).join('; ').slice(0, 800);
  }
  if (typeof b.message === 'string') return b.message.slice(0, 300);
  if (typeof b.error === 'string') return b.error.slice(0, 300);
  return fallback;
}

/** Texto legível de um valor de erro (string, objecto ou lista), sem "[object Object]". */
function flat(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(flat).filter(Boolean).join('; ');
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .filter(([k]) => k !== 'code')
      .map(([k, x]) => (/^\d+$/.test(k) ? flat(x) : `${k}: ${flat(x)}`))
      .filter(Boolean)
      .join('; ');
  }
  return String(v);
}

export function classifyStatus(status: number, body: unknown): VendusErrorCode {
  if (status === 401) return 'CHAVE_INVALIDA';
  if (status === 403) {
    const msg = vendusErrorMessage(body, '').toLowerCase();
    // O texto do Vendus sobre plano/subscrição não está documentado: só o
    // classificamos como subscrição quando a mensagem o diz explicitamente.
    return /subscri|assinatura|plano|expir/.test(msg) ? 'SUBSCRICAO_INACTIVA' : 'SEM_PERMISSAO';
  }
  if (status === 404) return 'NAO_ENCONTRADO';
  if (status === 429) return 'LIMITE';
  if (status === 400 || status === 415 || status === 422) return 'VALIDACAO';
  if (status >= 500) return 'INDISPONIVEL';
  return 'RESPOSTA_INVALIDA';
}

export class VendusClient {
  private readonly root: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(private readonly opts: VendusClientOptions) {
    if (!(VENDUS_VERSIONS as readonly string[]).includes(opts.version)) throw new Error(`Versão da API Vendus não suportada: ${opts.version}`);
    this.root = `${opts.baseUrl.replace(/\/+$/, '')}/v${opts.version}`;
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  /** URL de um recurso (sem a chave — a chave vai SEMPRE no cabeçalho). */
  url(path: string, query?: Record<string, string | number | undefined>): string {
    const clean = path.replace(/^\/+/, '');
    const qs = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    return `${this.root}/${clean}${qs ? `?${qs}` : ''}`;
  }

  async request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, opts: { query?: Record<string, string | number | undefined>; body?: unknown; binary?: boolean } = {}): Promise<VendusResult<T>> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    const headers: Record<string, string> = { Authorization: `Bearer ${this.opts.apiKey}`, Accept: opts.binary ? 'application/pdf' : 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await this.fetchImpl(this.url(path, opts.query), { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: ctrl.signal });
    } catch (e) {
      clearTimeout(timer);
      const aborted = (e as Error)?.name === 'AbortError' || ctrl.signal.aborted;
      return { ok: false, status: 0, error: { code: aborted ? 'TIMEOUT' : 'REDE', message: aborted ? `Sem resposta do Vendus em ${Math.round(this.timeoutMs / 1000)} s` : 'Falha de ligação ao Vendus' } };
    }
    const rateLimit = { remaining: num(res.headers.get('Rate-Limit-Remaining')), reset: num(res.headers.get('Rate-Limit-Reset')) };
    try {
      if (opts.binary && res.status >= 200 && res.status < 300) {
        const bytes = Buffer.from(await res.arrayBuffer());
        clearTimeout(timer);
        if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, status: res.status, rateLimit, error: { code: 'RESPOSTA_INVALIDA', message: 'O Vendus não devolveu um PDF' } };
        return { ok: true, status: res.status, bytes, rateLimit };
      }
      const text = await res.text();
      clearTimeout(timer);
      let body: unknown = undefined;
      if (text) {
        try { body = JSON.parse(text); } catch { body = text; }
      }
      if (res.status >= 200 && res.status < 300) {
        if (text && typeof body === 'string') return { ok: false, status: res.status, rateLimit, error: { code: 'RESPOSTA_INVALIDA', message: 'Resposta do Vendus não é JSON' } };
        return { ok: true, status: res.status, data: body as T, rateLimit };
      }
      const code = classifyStatus(res.status, body);
      return { ok: false, status: res.status, rateLimit, data: body as T, error: { code, message: vendusErrorMessage(body, `HTTP ${res.status}`) } };
    } catch (e) {
      clearTimeout(timer);
      const aborted = ctrl.signal.aborted;
      return { ok: false, status: res.status, error: { code: aborted ? 'TIMEOUT' : 'RESPOSTA_INVALIDA', message: aborted ? 'Resposta do Vendus interrompida (prazo)' : 'Resposta do Vendus ilegível' } };
    }
  }

  account() { return this.request('GET', 'account/'); }
  stores() { return this.request<any[]>('GET', 'stores/', { query: { type: 'store' } }); }
  registers() { return this.request<any[]>('GET', 'registers/'); }
  register(id: string) { return this.request('GET', `registers/${encodeURIComponent(id)}/`); }
  taxes() { return this.request<any[]>('GET', 'taxes/'); }
  exemptions() { return this.request<any[]>('GET', 'taxes/exemptions/'); }
  paymentMethods() { return this.request<any[]>('GET', 'documents/paymentmethods/'); }
  clients(q: Record<string, string>) { return this.request<any[]>('GET', 'clients/', { query: q }); }
  createClient(body: unknown) { return this.request('POST', 'clients/', { body }); }
  updateClient(id: string, body: unknown) { return this.request('PATCH', `clients/${encodeURIComponent(id)}/`, { body }); }
  products(q: Record<string, string>) { return this.request<any[]>('GET', 'products/', { query: q }); }
  createProduct(body: unknown) { return this.request('POST', 'products/', { body }); }
  updateProduct(id: string, body: unknown) { return this.request('PATCH', `products/${encodeURIComponent(id)}/`, { body }); }
  units() { return this.request<any[]>('GET', 'products/units/'); }
  createDocument(body: unknown) { return this.request('POST', 'documents/', { body }); }
  documents(q: Record<string, string | number | undefined>) { return this.request<any[]>('GET', 'documents/', { query: q }); }
  /** `mode=tests` para documentos de Formação/Testes (a listagem documenta o parâmetro `mode`). */
  document(id: string, mode?: string) { return this.request('GET', `documents/${encodeURIComponent(id)}/`, { query: { mode: mode === 'tests' ? 'tests' : undefined } }); }
  /**
   * Documento em formato IMPRIMÍVEL gerado pelo próprio Vendus (talão térmico):
   * `output` = html | escpos, `output_version` = ORIGINAL | SECOND (2.ª via; o LPS chama-lhe DUPLICATE) e
   * `register_id` = caixa cujas definições de impressão (largura do papel, modelo)
   * o Vendus aplica. A resposta traz `output` + `output_data`.
   */
  documentOutput(id: string, o: { output: 'html' | 'escpos'; version: 'ORIGINAL' | 'DUPLICATE'; registerId?: string | null; mode?: string }) {
    return this.request('GET', `documents/${encodeURIComponent(id)}/`, {
      // O Vendus real só aceita ORIGINAL | SECOND (P005); a 2.ª via chama-se SECOND.
      query: { output: o.output, output_version: o.version === 'DUPLICATE' ? 'SECOND' : 'ORIGINAL', register_id: o.registerId || undefined, mode: o.mode === 'tests' ? 'tests' : undefined },
    });
  }
  /** "To obtain a pdf version, just add .pdf extension to the document's id." */
  documentPdf(id: string, mode?: string) { return this.request('GET', `documents/${encodeURIComponent(id)}.pdf`, { binary: true, query: { mode: mode === 'tests' ? 'tests' : undefined } }); }
  /** Modelos de talão e de A4 da conta (um deles por caixa): GET da lista só traz id, título e tipo. */
  receipts() { return this.request<any[]>('GET', 'receipts/'); }
  receipt(id: string) { return this.request('GET', `receipts/${encodeURIComponent(id)}/`); }
  /** Mostrar ou não o operador no talão. Na API 1.2 a opção passou para dentro de «show». */
  setReceiptOperator(id: string, show: boolean) { const v = show ? 'yes' : 'no'; return this.request('PATCH', `receipts/${encodeURIComponent(id)}/`, { body: this.opts.version === '1.2' ? { show: { operator: v } } : { show_operator: v } }); }
  saft(year: number, month: number) { return this.request<{ year: number; month: number; xml: string }>('GET', 'taxauthority/saft/', { query: { year, month } }); }
}

function num(v: string | null): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
