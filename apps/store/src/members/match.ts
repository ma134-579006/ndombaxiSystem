/**
 * Motor de pesquisa do catálogo (montra e LPS Kwanza), feito no browser.
 *  - ignora acentos, maiúsculas e pontuação («calcado» encontra «Calçado»);
 *  - cada palavra pode estar em qualquer campo e em qualquer ordem («camisa azul» encontra «Camisa Polo Azul»);
 *  - singular/plural («sapatos» encontra «Sapato») e pequenos erros de escrita («telemovl» encontra «Telemóvel»);
 *  - ordena por relevância: nome > categoria/loja > descrição; palavras no início do nome valem mais.
 * Se nenhum produto tiver TODAS as palavras, mostra os que têm mais palavras (nunca «0 resultados» por uma palavra a mais).
 */
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os', 'em', 'no', 'na', 'nos', 'nas', 'para', 'por', 'com', 'um', 'uma', 'the', 'of', 'and', 'for', 'with']);

/** Raiz simples (pt): «sapatos»→«sapato», «colheres»→«colher», «limões»/«limoes»→«limo», «papéis»→«pape». */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.length >= 6 && /oes$|aes$|ais$|eis$/.test(w)) return w.slice(0, -3);
  if (w.length >= 5 && /(r|z|l)es$/.test(w)) return w.slice(0, -2);
  if (/ns$/.test(w)) return `${w.slice(0, -2)}m`;
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

export const terms = (q: string) => norm(q).split(' ').filter((w) => w && !STOP.has(w)).map(stem).filter(Boolean);

/** Distância de edição ≤ 1 (troca, falta ou sobra de uma letra). */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (la > lb) i++; else if (lb > la) j++; else { i++; j++; }
  }
  return d + (la - i) + (lb - j) <= 1;
}

export interface Doc { name: string; cat: string; group: string; desc: string; code: string }
interface Prepared { name: string; nameW: string[]; other: string; desc: string; code: string }

export function prepare(d: Doc): Prepared {
  const name = norm(d.name);
  return { name, nameW: name.split(' ').map(stem), other: ` ${norm(`${d.cat} ${d.group}`)} `, desc: ` ${norm(d.desc)} `, code: norm(d.code) };
}

/** Pontos de UMA palavra num produto (0 = não aparece). */
function hit(p: Prepared, t: string): number {
  if (p.code && (p.code === t || p.code.split(' ').includes(t))) return 12;
  let best = 0;
  p.nameW.forEach((w, k) => {
    const s = w === t ? 10 : w.startsWith(t) && t.length >= 2 ? 8 : t.length >= 4 && w.includes(t) ? 5 : t.length >= 4 && w.length >= 4 && near(w, t) ? 4 : 0;
    if (s) best = Math.max(best, s + (k === 0 ? 2 : 0));
  });
  if (best) return best;
  if (p.other.includes(` ${t}`)) return 6;
  if (t.length >= 3 && p.desc.includes(` ${t}`)) return 3;
  return 0;
}

/**
 * Devolve os índices dos produtos que batem com a pesquisa, já ordenados por relevância.
 * `any`: palavras extra (pesquisa por imagem) — basta uma aparecer; valem menos que as do texto.
 * Com `any`, as palavras do texto também deixam de ser obrigatórias (a IA pode nomear o produto de outra forma);
 * os que têm mais palavras do texto vêm primeiro e cortam-se os que quase nada têm a ver.
 */
export function rank(docs: Prepared[], q: string, any: string[] = []): number[] {
  const soft = any.length > 0;
  const must = terms(q);
  const opt = Array.from(new Set(any.flatMap(terms))).filter((t) => !must.includes(t));
  if (!must.length && !opt.length) return docs.map((_, i) => i);
  const full = norm(q);
  const scored: Array<[number, number, number]> = []; // [índice, nº de palavras do texto, pontos]
  docs.forEach((p, i) => {
    let n = 0, s = 0;
    for (const t of must) { const h = hit(p, t); if (h) { n++; s += h; } }
    for (const t of opt) s += hit(p, t) * 0.6;
    if (!n && !s) return;
    if (full && p.name.includes(full)) s += 15; // frase inteira no nome
    if (full && p.name.startsWith(full)) s += 5;
    scored.push([i, n, s]);
  });
  if (soft) {
    const top = Math.max(0, ...scored.map((x) => x[2]));
    return scored.filter((x) => x[2] >= top * 0.25).sort((a, b) => b[1] - a[1] || b[2] - a[2]).map((x) => x[0]);
  }
  const all = must.length ? scored.filter((x) => x[1] === must.length) : scored;
  const pool = all.length ? all : scored; // nenhum com TODAS as palavras → os que têm mais
  return pool.sort((a, b) => b[1] - a[1] || b[2] - a[2]).map((x) => x[0]);
}
