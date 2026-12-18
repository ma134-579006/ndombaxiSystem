/** Markdown → texto simples (WhatsApp e balões de chat). */
export function plainText(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Texto para ser FALADO (chamada de voz): sem Markdown, emojis, endereços, tabelas nem símbolos
 * que a voz leria em voz alta; curto (até `max` caracteres, cortado no fim de uma frase).
 */
export function spokenText(s: string, max = 420): string {
  let t = plainText(s)
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1')
    .replace(/\(https?:\/\/[^)\s]+\)/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*\|.*\|\s*$/gm, '')
    // Só marcadores de lista («- », «1. », «2) », «3️⃣»): um número a abrir a frase («1500 Kz…») fica.
    .replace(/^\s*(?:[-*•▸➜→]|\d{1,2}[.)](?!\d)|\d\uFE0F?\u20E3)\s+/gmu, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{20E3}]/gu, '')
    // Markdown sem estragar texto normal: «>» só como citação no início da linha, «_» só a
    // envolver palavras (_assim_); «> 5» e nomes_com_traço ficam.
    .replace(/^\s*>+\s?/gm, '')
    .replace(/(^|[\s(])_([^_\s](?:[^_]*[^_\s])?)_(?=[\s.,;:!?)]|$)/gm, '$1$2')
    .replace(/[*#`~|]/g, '')
    // Quebra de linha → pausa: «. » só quando a linha não acaba já em pontuação (reticências ficam).
    .replace(/([.!?…:;,])?[ \t]*\n+\s*/g, (_m, p?: string) => (p ? `${p} ` : '. '))
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    t = end > max * 0.4 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
  }
  return t;
}
