/**
 * DE QUE EMPRESA É ISTO? — a regra única de separação da memória do aparelho.
 *
 * Um aparelho pode servir mais do que uma empresa (contabilista, duas lojas do
 * mesmo dono, posto emprestado). O servidor separa-as por esquema; o aparelho não
 * separava: a cópia das leituras, o turno local e as filas de envio eram comuns.
 * Consequências reais, todas sem aviso:
 *   • sem rede, a empresa B via (e IMPRIMIA no talão) o nome e o NIF da empresa A;
 *   • uma venda feita sem rede na empresa A, ainda por subir, era emitida com a
 *     sessão da empresa B — um documento fiscal no contribuinte errado.
 *
 * Aqui vive a regra, para a Gestão e a Caixa a aplicarem da MESMA maneira (no
 * Android partilham a memória, por isso as chaves têm de ser iguais nas duas).
 */

/** Código de empresa comparável: sem espaços nem maiúsculas. Vazio → null. */
export function normalizeCompany(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toLowerCase();
  return c === '' ? null : c;
}

/** Chave da memória interna que pertence a UMA empresa. Sem empresa, a chave de sempre. */
export function companyKey(base: string, company: string | null | undefined): string {
  const c = normalizeCompany(company);
  return c ? `${base}@${c}` : base;
}

/** Chave da cópia local de uma leitura (GET). Igual na Gestão e na Caixa. */
export function readCacheKey(path: string, company: string | null | undefined): string {
  const c = normalizeCompany(company);
  return c ? `GET@${c} ${path}` : `GET ${path}`;
}

/**
 * O registo é desta empresa? Os guardados por versões anteriores não trazem a
 * empresa: pertencem a quem usava o aparelho nessa altura (`legacyOwner`). Sem se
 * saber quem era, mantém-se o comportamento antigo — nada fica preso para sempre.
 */
export function belongsTo(
  item: { company?: string | null },
  company: string | null | undefined,
  legacyOwner: string | null,
): boolean {
  const active = normalizeCompany(company);
  const owner = normalizeCompany(item.company) ?? normalizeCompany(legacyOwner);
  return owner === null || active === null || owner === active;
}

/** O que se usa do `localStorage` (injetável nos testes). */
export interface KeyStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CompanyScope {
  /** Empresa em uso agora (ou a última que entrou neste aparelho). */
  current(): string | null;
  /** Liga a fonte viva (a sessão). Sem ela vale o que ficou no aparelho. */
  setSource(fn: () => string | null | undefined): void;
  /** Dono do que foi guardado antes de existir esta separação. Fixa-se uma só vez. */
  legacyOwner(): string | null;
  owns(item: { company?: string | null }, company?: string | null): boolean;
}

export function createCompanyScope(o: {
  store: () => KeyStore | null;
  /** Onde fica memorizado o dono dos dados antigos. */
  ownerKey: string;
  /** Pistas (por ordem) de quem usava o aparelho antes desta versão. */
  hints: ((s: KeyStore) => string | null | undefined)[];
}): CompanyScope {
  let source: (() => string | null | undefined) | null = null;
  const read = <T>(fn: (s: KeyStore) => T): T | null => {
    try { const s = o.store(); return s ? fn(s) : null; } catch { return null; }
  };
  const hint = (): string | null => {
    for (const h of o.hints) {
      const c = normalizeCompany(read(h));
      if (c) return c;
    }
    return null;
  };
  const scope: CompanyScope = {
    current: () => normalizeCompany(source?.()) ?? hint(),
    setSource: (fn) => { source = fn; },
    legacyOwner: () => {
      const saved = normalizeCompany(read((s) => s.getItem(o.ownerKey)));
      if (saved) return saved;
      const owner = hint() ?? scope.current();
      if (owner) read((s) => s.setItem(o.ownerKey, owner));
      return owner;
    },
    owns: (item, company) => belongsTo(item, company === undefined ? scope.current() : company, scope.legacyOwner()),
  };
  return scope;
}

/** Pista: a identidade de sincronização guardada no aparelho diz quem entrou por último com rede. */
export const deviceIdentityHint = (identityKey: string) => (s: KeyStore): string | null => {
  try {
    const raw = s.getItem(`ndombaxi.durable.${identityKey}`);
    return raw ? (JSON.parse(raw) as { companyCode?: string } | null)?.companyCode ?? null : null;
  } catch { return null; }
};
