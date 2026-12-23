/**
 * AVISO DE ALERGIA ao receitar: compara o que está escrito na ficha do paciente com os medicamentos da receita (nome e princípio
 * ativo). Conhece as famílias em que o nome não ajuda: quem é alérgico à penicilina também não toma amoxicilina. É só um aviso,
 * quem decide é o médico.
 */
const strip = (v: string | null | undefined): string => (v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const FAMILIES: [RegExp, string[]][] = [
  [/penicilin|amoxicilin|ampicilin|cilina\b|cilinas\b/, ['penicilin', 'amoxicilin', 'ampicilin', 'cloxacilin', 'oxacilin', 'piperacilin', 'clavulan', 'augmentin', 'clamoxyl', 'bactocill']],
  [/cefalosporin|ceftriaxon|cefalexin|cefixim/, ['ceftriaxon', 'cefalexin', 'cefixim', 'cefuroxim', 'cefadroxil', 'cefotaxim', 'cefaclor', 'cefazolin', 'rocephin']],
  [/sulf[ao]|cotrimoxazol|bactrim|fansidar/, ['sulfametoxazol', 'cotrimoxazol', 'co-trimoxazol', 'bactrim', 'sulfadiazin', 'sulfadoxin', 'fansidar', 'sulfassalazin']],
  [/aspirin|acetilsalicilic|salicilat/, ['aspirin', 'acetilsalicilic', 'salicilat', 'aas ']],
  [/\baines?\b|anti-?\s?inflamat|ibuprofen|diclofenac|naproxen/, ['ibuprofen', 'diclofenac', 'naproxen', 'cetoprofen', 'ketoprofen', 'indometacin', 'piroxicam', 'meloxicam', 'nimesulid', 'aspirin', 'acetilsalicilic', 'brufen', 'voltaren']],
  [/dipiron|metamizol|novalgin/, ['dipiron', 'metamizol', 'novalgin', 'nolotil']],
  [/quinolon|ciprofloxacin|levofloxacin/, ['ciprofloxacin', 'levofloxacin', 'norfloxacin', 'ofloxacin', 'moxifloxacin']],
  [/macrolid|eritromicin|azitromicin/, ['eritromicin', 'azitromicin', 'claritromicin']],
  [/tetraciclin|doxiciclin/, ['tetraciclin', 'doxiciclin', 'minociclin']],
  [/quinin/, ['quinin', 'cloroquin', 'mefloquin']],
  [/paracetamol|acetaminofen/, ['paracetamol', 'acetaminofen', 'panadol', 'ben-u-ron', 'efferalgan']],
];
const NONE = /^(nenhum|nenhuma|nao|nega|negativ|sem|desconhec|n\/?a|nada|-+)\b/;

/** Medicamentos da receita que batem com as alergias da ficha. Vazio = nada a avisar. */
export function allergyHits(allergies: string | null | undefined, meds: { medication: string; more?: string | null }[]): string[] {
  const parts = strip(allergies).split(/[,;/\n.()+]|\s+e\s+/)
    .map((p) => p.trim().replace(/^(alergi[ac]\w*|intoleran\w*|reac?[cç]ao)\s*(a|ao|aos|as|à|de|:)?\s*/, '').trim()).filter((p) => p.length >= 3 && !NONE.test(p));
  if (!parts.length) return [];
  const words = new Set<string>();
  for (const p of parts) {
    for (const [is, list] of FAMILIES) if (is.test(p)) list.forEach((x) => words.add(x));
    // O próprio nome escrito na ficha; de várias palavras, só as que chegam para ser um nome de medicamento.
    if (p.length >= 4) words.add(p); p.split(/\s+/).filter((x) => x.length >= 6).forEach((x) => words.add(x));
  }
  return meds.filter((m) => { const t = `${strip(m.medication)} ${strip(m.more)} `; return [...words].some((w) => t.includes(w)); }).map((m) => m.medication);
}
