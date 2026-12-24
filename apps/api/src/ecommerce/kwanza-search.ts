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

/** Higiene, beleza, limpeza e acessórios: o que vem a seguir no nome é o cheiro, o ingrediente ou o aparelho («Desodorante chocolate», «Capa de telemóvel»). */
const APART = /^(sabonetes?|sabao|shampoos?|champos?|condicionador(es)?|am[a-z]*ciador(es)?|desodor[a-z]+|hidratantes?|esfoliantes?|perfumes?|loc(ao|oes)|cremes?|oleos?|batom|batons|gloss|detergentes?|velas?|vernizes|verniz|esmaltes?|capas?|capinhas?|peliculas?|carregador(es)?|cabos?|suportes?|estojos?|adaptador(es)?)$/;
/** Para quem ou para que parte do corpo é: «Perfume mulher» serve a quem procura coisas de mulher. */
const FOR_WHOM = /^(mulher|homem|homen|senhor|menin|crianc|beb|cabel|pele|rosto|corpo|unha|barba|mao|roupa|casa|cozinha)/;
/**
 * O produto É o que se procura ou só tem a palavra no nome? «Sabonete de chocolate» não é chocolate e «Capa de telemóvel» não é um
 * telemóvel; «Barra de chocolate», «Milka chocolate» e «Bolo de chocolate» servem. Verdadeiro só se TODAS as palavras encontradas
 * vierem depois de um produto de higiene, limpeza ou acessório.
 */
export function onlyInName(name: unknown, ws: string[]): boolean {
  const t = fold(String(name ?? '')).split(/[^a-z0-9]+/).filter(Boolean); let found = 0;
  for (const w of ws) {
    const stem = w.length > 4 ? w.slice(0, -1) : w, i = t.findIndex((x) => x.startsWith(stem)); if (i < 0) continue; found++;
    if (FOR_WHOM.test(w) || !t.slice(0, i).some((x) => APART.test(x))) return false;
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

