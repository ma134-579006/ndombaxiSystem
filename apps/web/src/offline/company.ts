/**
 * A memória da Gestão separada por EMPRESA (regra em `@nexus/offline-core/company`).
 * No Android a Caixa lê a mesma memória: as chaves têm de ser as mesmas nas duas apps.
 */
import { createCompanyScope, deviceIdentityHint, readCacheKey } from '@nexus/offline-core';
import { sharedDel, sharedGet, sharedSet } from '../sharedCache';

export const companyScope = createCompanyScope({
  store: () => (typeof localStorage === 'undefined' ? null : localStorage),
  ownerKey: 'ndombaxi.dados-antigos.gestao',
  hints: [deviceIdentityHint('offline:syncIdentity:gestao')],
});
// Fixa já de quem são os dados de versões anteriores, ANTES de outra empresa poder entrar.
companyScope.legacyOwner();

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
