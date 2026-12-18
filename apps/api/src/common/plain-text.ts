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

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/**
 * Como uma pessoa diria ao telefone: sem rótulos de relatório («Conclusão:», «Detalhe:»), o que
 * estava entre parênteses dito entre vírgulas, datas por extenso, «≈» → «cerca de», «Kz» →
 * «kwanzas», «A/B» → «A ou B». Curto (até `max` caracteres, no fim de uma frase), mas a PERGUNTA
 * final (ex.: confirmar uma ação) nunca se perde.
 */
export function conversational(s: string, max = 280, now = new Date()): string {
  // Parênteses (também aninhados) → entre vírgulas; um parêntese solto desaparece.
  // Links primeiro (o «(url)» de um link não é um parêntese a dizer).
  let src = s.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1').replace(/\(?https?:\/\/[^\s)]+\)?/g, '');
  for (let i = 0; i < 4 && /\([^()]*\)/.test(src); i++) src = src.replace(/\s*\(([^()]*)\)/g, ', $1,');
  src = src.replace(/[()]/g, '');
  let t = spokenText(src, 2000)
    .replace(/(^|[.!?]\s+)(?:Conclusão|Conclusao|Detalhes?|Resumo|Resposta|Nota|Observação|Sugestão|Próximo passo)\s*:\s*([a-zà-ÿ])?/giu, (_m, p: string, c?: string) => p + (c ? c.toUpperCase() : ''))
    .replace(/(?<![\w/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\w/])/g, (_m, d: string, mo: string, y: string) => {
      const m = MESES[Number(mo) - 1];
      if (!m || Number(d) < 1 || Number(d) > 31) return `${d}/${mo}/${y}`;
      // Ano atual na hora de Luanda (o servidor pode estar noutro fuso).
      const yNow = Number(new Intl.DateTimeFormat('en', { timeZone: 'Africa/Luanda', year: 'numeric' }).format(now));
      return Number(y) === yNow ? `${Number(d)} de ${m}` : `${Number(d)} de ${m} de ${y}`;
    })
    .replace(/≈\s*/g, 'cerca de ')
    .replace(/(?<![\d.,])1\s*Kz\b/g, '1 kwanza')
    .replace(/(\d)\s*Kz\b/g, '$1 kwanzas')
    .replace(/\bKz\b/g, 'kwanzas')
    .replace(/(\d)\s*%/g, '$1 por cento')
    .replace(/\be\/ou\b/gi, 'ou')
    // Só pares conhecidos («Excel/PDF», «sim/não») → «ou»; nomes (Silva/Santos) e séries (FT/FR) ficam.
    .replace(/\b(Excel|PDF|CSV|Word|XML|sim|não)\/(Excel|PDF|CSV|Word|XML|sim|não)\b/gi, '$1 ou $2')
    // Parênteses → entre vírgulas (como se diz), sem vírgulas duplicadas antes da pontuação.
    .replace(/,\s*([,.!?;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[a-zà-ÿ]/, (c) => c.toUpperCase())
    .trim();
  // Uma resposta que acaba em pergunta (ex.: confirmar uma ação com valor e cliente) só é
  // encurtada se for mesmo longa — os detalhes do que se confirma não podem ficar de fora.
  // Confirmações (valor, documento, cliente) e respostas que acabam em pergunta: até 700 caracteres,
  // para os detalhes do que se confirma não ficarem de fora; o resto fica curto (`max`).
  // Só quando se PEDE confirmação (não «pagamento confirmado»).
  const confirm = /\b(confirmas|confirma[- ]?me|para confirmar|diga sim|diz sim|autorizas|posso avançar)\b/i.test(t);
  if (t.trimEnd().endsWith('?') || confirm) max = Math.max(max, 700);
  if (t.length > max) {
    // A última pergunta (confirmação, «queres mais detalhe?») fica sempre, no fim.
    // Última frase = depois do último «. », «! » ou «? » (pontuação SEGUIDA de espaço — os pontos
    // de milhares e decimais, como em 10.000,25, não partem a frase).
    let q = '';
    if (t.trimEnd().endsWith('?') || confirm) {
      const body0 = t.trimEnd().replace(/[.!?]$/, '');
      const cuts = [...body0.matchAll(/[.!?]\s/g)];
      const at = cuts.length ? (cuts[cuts.length - 1].index ?? -2) + 2 : 0;
      q = t.trimEnd().slice(at).trim();
    }
    const room = Math.max(80, max - (q ? q.length + 1 : 0));
    const body = q ? t.slice(0, t.length - q.length).trim() : t;
    let head = body;
    if (body.length > room) {
      const cut = body.slice(0, room);
      const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
      // Sempre numa frase completa (o «…» soa mal na voz).
      head = end > 0 ? cut.slice(0, end + 1) : `${cut.replace(/[\s,;:]+\S*$/, '')}.`;
    }
    t = q ? `${head} ${q}`.trim() : head;
  }
  return t;
}
