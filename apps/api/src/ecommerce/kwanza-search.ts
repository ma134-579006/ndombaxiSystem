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

/** Pontuação de um produto para uma pesquisa: nome vale mais que categoria/loja/descrição. */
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
  return s;
}

