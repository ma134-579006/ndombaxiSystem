// Pesquisa tolerante do catálogo do LPS Kwanza (sem dependências: testável à parte).

/** Texto sem acentos e em minúsculas (pesquisa tolerante: «telemovel» encontra «Telemóvel»). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Palavras úteis de uma pergunta (sem «quero», «tem», artigos…). */
const STOP = new Set(['a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas', 'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'no', 'na', 'nos', 'nas', 'para', 'por', 'com', 'que', 'me', 'te', 'se',
  'quero', 'queria', 'gostaria', 'procuro', 'tem', 'tens', 'ha', 'existe', 'mostra', 'mostre', 'lista', 'liste', 'listar', 'ver', 'algum', 'alguma', 'alguns', 'algumas', 'produto', 'produtos',
  'preco', 'precos', 'quanto', 'custa', 'favor', 'pf', 'ola', 'oi', 'bom', 'boa', 'dia', 'tarde', 'noite', 'sim', 'nao', 'vcs', 'voces', 'loja', 'lojas', 'kwanza', 'lps']);
export function words(q: string): string[] {
  return fold(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w)).slice(0, 8);
}

/** Embalagem e medida: «Barra de chocolate» continua a ser chocolate. */
const PACK = new Set(['barra', 'barras', 'tablete', 'tabletes', 'caixa', 'caixas', 'cx', 'pacote', 'pacotes', 'pct', 'pack', 'kit', 'conjunto', 'saco', 'sacos', 'lata', 'latas', 'frasco', 'garrafa', 'embalagem', 'emb', 'unidade', 'unidades', 'un', 'duzia', 'par', 'pares']);
/** Higiene, beleza e limpeza: o que vem a seguir no nome é o cheiro ou o ingrediente («Desodorante chocolate»). */
const CARE = /^(sabonetes?|sabao|shampoos?|champos?|condicionador(es)?|am[a-z]*ciador(es)?|desodor[a-z]+|hidratantes?|esfoliantes?|perfumes?|loc(ao|oes)|cremes?|batom|batons|gloss|detergentes?|velas?|vernizes|verniz|esmaltes?)$/;
/**
 * O produto É o que se procura ou só tem a palavra no nome? «Sabonete de chocolate» não é chocolate; «Capa de telemóvel» não é um
 * telemóvel; «Milka chocolate de leite» e «Barra de chocolate» são. Verdadeiro só se TODAS as palavras encontradas forem um complemento.
 */
export function onlyInName(name: unknown, ws: string[]): boolean {
  const t = fold(String(name ?? '')).split(/[^a-z0-9]+/).filter(Boolean); let found = 0;
  for (const w of ws) {
    const stem = w.length > 4 ? w.slice(0, -1) : w, i = t.findIndex((x) => x.startsWith(stem)); if (i < 0) continue; found++;
    const linked = i > 1 && /^(de|do|da|dos|das|com|para|sabor|aroma|cheiro)$/.test(t[i - 1]) && !(PACK.has(t[i - 2]) || /^\d/.test(t[i - 2]));
    if (!linked && !t.slice(0, i).some((x) => CARE.test(x))) return false;
  }
  return found > 0;
}

/** Pontuação de um produto para uma pesquisa: nome vale mais que categoria/loja/descrição, e ser a coisa vale mais do que ter a palavra. */
export function score(p: { name: unknown; category: unknown; companyName: unknown; description: unknown }, ws: string[]): number {
  if (!ws.length) return 0;
  const name = fold(String(p.name ?? ''));
  const rest = fold(`${p.category ?? ''} ${p.companyName ?? ''}`);
  const desc = fold(String(p.description ?? ''));
  let s = 0;
  for (const w of ws) {
    const stem = w.length > 4 ? w.slice(0, -1) : w; // plural simples: «sapatos» → «sapato»
    if (name.includes(stem)) s += 3;
    else if (rest.includes(stem)) s += 2;
    else if (desc.includes(stem)) s += 1;
  }
  return onlyInName(p.name, ws) ? s * 0.4 : s;
}

