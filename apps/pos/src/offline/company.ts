/**
 * A memória da Caixa separada por EMPRESA (regra em `@nexus/offline-core/company`).
 *
 * Tudo o que a Caixa guarda no aparelho e pertence a uma empresa — talão, identidade
 * fiscal, promoções, turno, filas de envio — passa por aqui. O que é do APARELHO
 * (impressora, série do posto, tema) continua comum.
 */
import { companyKey, createCompanyScope, deviceIdentityHint, readCacheKey } from '@nexus/offline-core';
import { sharedDel, sharedGet, sharedSet } from '../sharedCache';
import { kvGet, kvSet } from './store';

export const companyScope = createCompanyScope({
  store: () => (typeof localStorage === 'undefined' ? null : localStorage),
  ownerKey: 'ndombaxi.dados-antigos.caixa',
  hints: [(s) => s.getItem('nexus.pos.company'), deviceIdentityHint('offline:syncIdentity')],
});
// Fixa já de quem são os dados de versões anteriores, ANTES de outra empresa poder entrar.
companyScope.legacyOwner();

// ── Chave/valor da Caixa ─────────────────────────────────────────────
const adopted = new Map<string, Promise<void>>();
/** Passa (uma vez) o valor guardado sem empresa para a empresa que o guardou. */
function adoptLegacy(base: string, company: string): Promise<void> {
  if (company !== companyScope.legacyOwner()) return Promise.resolve();
  let p = adopted.get(base);
  if (!p) {
    p = (async () => {
      const old = await kvGet<unknown>(base);
      if (old == null) return;
      const key = companyKey(base, company);
      if ((await kvGet<unknown>(key)) == null) await kvSet(key, old);
      await kvSet(base, null);
    })().catch(() => { adopted.delete(base); });
    adopted.set(base, p);
  }
  return p;
}

export async function companyKvGet<T>(base: string, company = companyScope.current()): Promise<T | null> {
  if (!company) return kvGet<T>(base);
  await adoptLegacy(base, company);
  return kvGet<T>(companyKey(base, company));
}
export async function companyKvSet<T>(base: string, value: T, company = companyScope.current()): Promise<void> {
  if (!company) return kvSet(base, value);
  await adoptLegacy(base, company);
  return kvSet(companyKey(base, company), value);
}

// ── Cópia local das leituras (partilhada com a Gestão no Android) ────
export async function readCacheGet<T>(path: string, company = companyScope.current()): Promise<T | null> {
  const mine = await sharedGet<T>(readCacheKey(path, company));
  if (mine != null || !company || company !== companyScope.legacyOwner()) return mine;
  return sharedGet<T>(readCacheKey(path, null));
}
export async function readCacheSet<T>(path: string, value: T, company = companyScope.current()): Promise<void> {
  await sharedSet(readCacheKey(path, company), value);
  // A cópia antiga (sem empresa) deixa de fazer falta: não ocupa o aparelho a dobrar.
  if (company && company === companyScope.legacyOwner()) await sharedDel(readCacheKey(path, null));
}
