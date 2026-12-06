import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Agent, request as httpsRequest } from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { rootCertificates } from 'node:tls';
import { DIGICERT_G2_TLS_RSA_SHA256_2020_CA1 } from './minfin-ca';

/**
 * DNS À PROVA DE FALHAS para *.minfin.gov.ao. Em 06/12/2026 os servidores de nomes das Finanças deixaram de
 * responder (SERVFAIL no mundo inteiro): sem DNS o registo dizia «as Finanças não respondem» mesmo quando os
 * servidores web estavam de pé. Ordem: DNS do sistema → DNS-over-HTTPS (Cloudflare/Google, que servem a
 * última resposta conhecida) → último IP que funcionou → IPs conhecidos. O TLS continua a validar o nome
 * (SNI + certificado), por isso um IP errado nunca é aceite.
 */
const KNOWN_IPS: Record<string, string> = {
  'invoice.minfin.gov.ao': '80.88.9.4',
  'portaldocontribuinte.minfin.gov.ao': '80.88.9.120',
};
const lastGood = new Map<string, string>();

async function dohResolve(host: string): Promise<string | null> {
  const urls = [
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
    `https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`,
  ];
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(2500) });
      const j = (await r.json()) as { Answer?: { type: number; data: string }[] };
      const a = j.Answer?.filter((x) => x.type === 1).pop()?.data;
      if (a && /^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return a;
    } catch { /* tenta o seguinte */ }
  }
  return null;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
/** `lookup` do agente HTTPS (net.connect): mesmo contrato do dns.lookup, com as reservas acima. */
export function minfinLookup(host: string, opts: { all?: boolean } | number | undefined, cb: LookupCb): void {
  const all = typeof opts === 'object' && !!opts?.all;
  const done = (ip: string) => { lastGood.set(host, ip); all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4); };
  dnsLookup(host, { family: 4 }, (err, address) => {
    if (!err && address) { done(address); return; }
    void dohResolve(host).then((ip) => {
      const fb = ip ?? lastGood.get(host) ?? KNOWN_IPS[host];
      if (fb) done(fb);
      else cb(err ?? Object.assign(new Error(`DNS sem resposta para ${host}`), { code: 'ENOTFOUND' }), all ? [] : '');
    });
  });
}

/** HTTPS para as Finanças: raízes normais + o intermediário que os servidores delas não enviam (ver minfin-ca.ts). */
const minfinAgent = new Agent({ ca: [...rootCertificates, DIGICERT_G2_TLS_RSA_SHA256_2020_CA1], keepAlive: false, lookup: minfinLookup as never });
interface MinfinRes { status: number; text: string; cookies: string[] }
/** Pedido HTTPS a *.minfin.gov.ao (só estes anfitriões), com prazo. Exportado para testes. */
export function minfinFetch(url: string, opts: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; timeoutMs: number }): Promise<MinfinRes> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !/(^|\.)minfin\.gov\.ao$/.test(u.hostname)) return Promise.reject(new Error('anfitrião não permitido'));
  return new Promise((resolve, reject) => {
    const req = httpsRequest(u, { method: opts.method ?? 'GET', agent: minfinAgent, headers: { 'user-agent': 'Mozilla/5.0 (LPS Vendas; consulta de NIF)', ...(opts.headers ?? {}), ...(opts.body ? { 'content-length': Buffer.byteLength(opts.body).toString() } : {}) }, timeout: opts.timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > 2_000_000) { req.destroy(new Error('resposta grande demais')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), cookies: ([] as string[]).concat(res.headers['set-cookie'] ?? []) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
    // Prazo ABSOLUTO (o `timeout` acima é só de inatividade): corta mesmo um servidor que responde gota a gota.
    const hard = setTimeout(() => req.destroy(new Error('tempo esgotado')), opts.timeoutMs);
    req.on('close', () => clearTimeout(hard));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/**
 * Consulta pública de contribuintes das Finanças de Angola (AGT): com o NIF (ou o nº do BI, para
 * particulares) devolve o nome oficial. Usada no registo do LPS Kwanza para preencher e confirmar
 * o nome. O serviço é público e não precisa de chave; se estiver em baixo, o registo continua
 * com o nome escrito pela pessoa.
 */
const AGT_TAXPAYER_URL = 'https://invoice.minfin.gov.ao/commonServer/common/taxpayer/get/';
/** Reserva: «Consultar NIF do Contribuinte» do Portal do Contribuinte (quando o serviço acima está em baixo). */
const PORTAL = 'https://portaldocontribuinte.minfin.gov.ao';

const unhtml = (t: string) => t.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
/** Lê a resposta (PrimeFaces partial-response) do Portal do Contribuinte. Exportado para testes. */
export function parsePortal(nif: string, xml: string): NifResult {
  if (/NIF n[ãa]o encontrado/i.test(xml)) return { found: false, reason: 'NOT_FOUND' };
  const field = (label: string) => unhtml(xml.match(new RegExp(`>\\s*${label}:\\s*</label>\\s*<div[^>]*>\\s*<label[^>]*>([\\s\\S]*?)</label>`, 'i'))?.[1] ?? '');
  const name = field('Nome').slice(0, 120);
  if (!name) return { found: false, reason: 'UNAVAILABLE' };
  return { found: true, info: { nif, name, email: null, active: /^activo|^ativo/i.test(field('Estado')) } };
}

export const NIF_RE = /^[A-Za-z0-9]{6,15}$/;
export const cleanNif = (v: string) => (v ?? '').replace(/[\s.-]+/g, '').toUpperCase();

export interface NifInfo { nif: string; name: string; email: string | null; active: boolean }
export type NifResult = { found: true; info: NifInfo } | { found: false; reason: 'INVALID' | 'NOT_FOUND' | 'UNAVAILABLE' };

/** Converte a resposta da AGT ({ success, data: { gsmc, email, hdzt, … } }) — só o necessário. */
export function parseAgt(nif: string, body: unknown): NifResult {
  const b = body as { success?: boolean; data?: Record<string, unknown> | null } | null;
  if (!b || typeof b !== 'object') return { found: false, reason: 'UNAVAILABLE' };
  const d = b.success ? b.data : null;
  const name = typeof d?.gsmc === 'string' ? d.gsmc.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  if (!name) return { found: false, reason: 'NOT_FOUND' };
  const mail = typeof d?.email === 'string' ? d.email.trim().toLowerCase() : '';
  return { found: true, info: { nif, name, email: /^\S+@\S+\.\S+$/.test(mail) ? mail.slice(0, 160) : null, active: String(d?.hdzt ?? '').toLowerCase() === 'active' } };
}

@Injectable()
export class NifLookupService {
  private readonly log = new Logger(NifLookupService.name);
  private readonly cache = new Map<string, { at: number; r: NifResult }>();
  /** Serviço principal em baixo há pouco → nos 5 min seguintes vai direto à reserva (resposta rápida). */
  private primaryDown = 0;
  /** Portal também em baixo → respostas imediatas (sem 10 s de espera) até voltar a tentar. */
  private portalDown = 0;

  /** As duas fontes das Finanças estão em baixo neste momento? (o re-verificador espera que voltem) */
  isDown(): boolean { return this.primaryDown > Date.now() && this.portalDown > Date.now(); }

  async lookup(raw: string): Promise<NifResult> {
    const nif = cleanNif(raw);
    if (!NIF_RE.test(nif)) return { found: false, reason: 'INVALID' };
    const hit = this.cache.get(nif);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.r;
    let r: NifResult = { found: false, reason: 'UNAVAILABLE' };
    // Serviço principal em baixo há pouco → não espera por ele (vai direto à reserva); volta a tentar 5 min depois.
    const skip = this.primaryDown > Date.now();
    if (!skip) {
      try {
        const res = await minfinFetch(AGT_TAXPAYER_URL + encodeURIComponent(nif), { headers: { accept: 'application/json' }, timeoutMs: 4_000 });
        r = res.status >= 200 && res.status < 300 ? parseAgt(nif, JSON.parse(res.text)) : { found: false, reason: 'UNAVAILABLE' };
        // Só um erro do SERVIDOR (5xx) conta como «em baixo»; um 4xx/JSON estranho afeta só este NIF.
        this.primaryDown = res.status >= 500 ? Date.now() + 5 * 60_000 : 0;
      } catch (e) {
        // Sem resposta (rede/timeout): em baixo — os próximos NIFs vão direto à reserva durante 5 min.
        this.primaryDown = Date.now() + 5 * 60_000;
        this.log.warn(`Consulta de NIF indisponível: ${e instanceof Error ? e.message : 'erro'}`);
      }
    }
    // Sem o serviço principal → confirma pelo Portal do Contribuinte (mesmos dados oficiais da AGT).
    let fromPortal = false;
    if (!r.found && r.reason === 'UNAVAILABLE') { r = await this.viaPortal(nif); fromPortal = true; }
    if (r.found || r.reason === 'NOT_FOUND') {
      if (this.cache.size > 2000) this.cache.clear();
      // Do portal (sem email): 30 min, para voltar aos dados completos quando o serviço principal regressar.
      this.cache.set(nif, { at: fromPortal ? Date.now() - 6 * 3600_000 + 30 * 60_000 : Date.now(), r });
    }
    return r;
  }

  private async viaPortal(nif: string): Promise<NifResult> {
    if (this.portalDown > Date.now()) return { found: false, reason: 'UNAVAILABLE' };
    try {
      const page = await minfinFetch(`${PORTAL}/consultar-nif-do-contribuinte`, { timeoutMs: 10_000 });
      if (page.status !== 200) return { found: false, reason: 'UNAVAILABLE' };
      const html = page.text;
      const vs = html.match(/javax\.faces\.ViewState:2" value="([^"]+)"/)?.[1] ?? html.match(/name="javax\.faces\.ViewState"[^>]*value="([^"]+)"/)?.[1];
      const form = html.match(/id="([^"]+):txtNIFNumber"/)?.[1];
      const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const btn = form && /^[\w:-]+$/.test(form) ? html.match(new RegExp(`<button id="(${esc(form)}:[^"]+)"`))?.[1] : null;
      if (!vs || !form || !btn) return { found: false, reason: 'UNAVAILABLE' };
      const cookie = page.cookies.map((c) => c.split(';')[0]).join('; ');
      const body = new URLSearchParams({
        'javax.faces.partial.ajax': 'true', 'javax.faces.source': btn, 'javax.faces.partial.execute': form,
        'javax.faces.partial.render': 'showpanelNIF', [btn]: btn, [`${form}:txtNIFNumber`]: nif, [`${form}_SUBMIT`]: '1', 'javax.faces.ViewState': vs,
      });
      const res = await minfinFetch(`${PORTAL}/consultar-headNifId-do-contribuinte`, {
        method: 'POST', body: body.toString(), timeoutMs: 12_000,
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'faces-request': 'partial/ajax', 'x-requested-with': 'XMLHttpRequest', ...(cookie ? { cookie } : {}) },
      });
      if (res.status >= 500) this.portalDown = Date.now() + 2 * 60_000;
      return res.status === 200 ? parsePortal(nif, res.text) : { found: false, reason: 'UNAVAILABLE' };
    } catch (e) {
      this.portalDown = Date.now() + 2 * 60_000;
      this.log.warn(`Portal do Contribuinte indisponível: ${e instanceof Error ? e.message : 'erro'}`);
      return { found: false, reason: 'UNAVAILABLE' };
    }
  }
}

/** Documento de identidade do registo: fotografia (JPEG/PNG/WebP) ou PDF, até 5 MB, com a assinatura do ficheiro conferida. */
export function parseIdDocument(v: string | undefined | null): string {
  if (!v) throw new BadRequestException('Envie a fotografia ou o PDF do documento de identidade.');
  const m = /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m) throw new BadRequestException('O documento tem de ser uma fotografia (JPEG, PNG, WebP) ou um PDF.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) throw new BadRequestException('O documento passa de 5 MB.');
  const head = buf.subarray(0, 12);
  const ok = m[1] === 'application/pdf' ? head.subarray(0, 5).toString('latin1') === '%PDF-'
    : m[1] === 'image/png' ? head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG'
    : m[1] === 'image/jpeg' ? head[0] === 0xff && head[1] === 0xd8
    : head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
  if (!ok || buf.length < 100) throw new BadRequestException('O ficheiro do documento está danificado ou não corresponde ao tipo.');
  return v;
}
