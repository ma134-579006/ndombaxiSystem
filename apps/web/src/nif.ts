/**
 * NIF ao criar a empresa: da empresa (10 algarismos, começa por 5) ou pessoal, de quem
 * trabalha em nome próprio (o número do BI: 9 algarismos, 2 letras e 3 algarismos).
 * O servidor aceita os dois; aqui escolhe-se o teclado certo e explica-se o que falta.
 */
export type NifKind = 'COMPANY' | 'PERSON';

export const NIF_KINDS: { id: NifKind; label: string; example: string }[] = [
  { id: 'COMPANY', label: 'Empresa (começa por 5)', example: '5000000000' },
  { id: 'PERSON', label: 'Pessoal (número do BI)', example: '000000000LA000' },
];

export const cleanNif = (v: string): string => v.replace(/[^0-9a-zA-Z]/g, '').toUpperCase().slice(0, 14);

/** O tipo que o número escrito mostra; null enquanto não se sabe. */
export function nifKindOf(v: string): NifKind | null {
  const n = cleanNif(v);
  if (/[A-Z]/.test(n)) return 'PERSON';
  return n.length === 10 && n.startsWith('5') ? 'COMPANY' : null;
}

/** Mensagem do que está errado, ou null se o NIF serve para este tipo. */
export function nifProblem(v: string, kind: NifKind): string | null {
  const n = cleanNif(v);
  if (!n) return 'Indique o NIF.';
  if (kind === 'COMPANY') return /^5\d{8,9}$/.test(n) ? null : 'O NIF da empresa tem 10 algarismos e começa por 5. Se trabalha em nome próprio, escolha «Pessoal».';
  // Há NIF pessoais antigos só com algarismos.
  return /^(\d{9}[A-Z]{2}\d{3}|\d{9,10})$/.test(n) ? null : 'O NIF pessoal é o número do BI: 9 algarismos, 2 letras e 3 algarismos.';
}
