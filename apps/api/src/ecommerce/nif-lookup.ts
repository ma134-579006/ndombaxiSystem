import { BadRequestException, Injectable, Logger } from '@nestjs/common';

/**
 * Consulta pública de contribuintes das Finanças de Angola (AGT): com o NIF (ou o nº do BI, para
 * particulares) devolve o nome oficial. Usada no registo do LPS Kwanza para preencher e confirmar
 * o nome. O serviço é público e não precisa de chave; se estiver em baixo, o registo continua
 * com o nome escrito pela pessoa.
 */
const AGT_TAXPAYER_URL = 'https://invoice.minfin.gov.ao/commonServer/common/taxpayer/get/';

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

  async lookup(raw: string): Promise<NifResult> {
    const nif = cleanNif(raw);
    if (!NIF_RE.test(nif)) return { found: false, reason: 'INVALID' };
    const hit = this.cache.get(nif);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.r;
    let r: NifResult;
    try {
      const res = await fetch(AGT_TAXPAYER_URL + encodeURIComponent(nif), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error' });
      r = res.ok ? parseAgt(nif, await res.json()) : { found: false, reason: 'UNAVAILABLE' };
    } catch (e) {
      this.log.warn(`Consulta de NIF indisponível: ${e instanceof Error ? e.message : 'erro'}`);
      r = { found: false, reason: 'UNAVAILABLE' };
    }
    if (r.found || r.reason === 'NOT_FOUND') {
      if (this.cache.size > 2000) this.cache.clear();
      this.cache.set(nif, { at: Date.now(), r });
    }
    return r;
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
