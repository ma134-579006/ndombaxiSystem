/** Aviso à empresa sobre faturas que não chegaram à AGT. Só diz o que o LPS sabe de facto. */
export interface AgtAlertDoc { number: string | null; state: string; createdAt: Date }
export interface AgtNotice { title: string; body: string }

const HOUR = 3_600_000;
const LUANDA = 1 * HOUR; // UTC+1, sem hora de verão
/** O LPS tenta sozinho durante 1 h; o número AGT pode demorar até 24 h. Antes disso não há motivo para alarme. */
const WAIT: Record<string, number> = {
  CORRECCAO_NECESSARIA: 0, AGT_REJEITADO: 0,
  A_PREPARAR: HOUR, A_ENVIAR: HOUR, ERRO_DE_COMUNICACAO: HOUR, ESTADO_DESCONHECIDO: HOUR,
  COMUNICACAO_AGT_PENDENTE: 24 * HOUR,
};

/** Dia e semana (segunda-feira) em Luanda; `null` fora das 8 h às 20 h, para não incomodar de noite. */
export function alertMoment(now: Date): { day: string; week: string } | null {
  const l = new Date(now.getTime() + LUANDA);
  if (l.getUTCHours() < 8 || l.getUTCHours() >= 20) return null;
  const monday = new Date(l.getTime() - ((l.getUTCDay() + 6) % 7) * 24 * HOUR);
  return { day: l.toISOString().slice(0, 10), week: monday.toISOString().slice(0, 10) };
}

export function agtProblemNotice(docs: AgtAlertDoc[], now: Date): AgtNotice | null {
  const late = docs.filter((d) => WAIT[d.state] !== undefined && now.getTime() - new Date(d.createdAt).getTime() >= WAIT[d.state]);
  if (!late.length) return null;
  const fix = late.filter((d) => d.state === 'CORRECCAO_NECESSARIA' || d.state === 'AGT_REJEITADO').length;
  const names = late.map((d) => d.number).filter((x): x is string => !!x);
  const shown = names.slice(0, 5).join(', ') + (names.length > 5 ? ` e mais ${names.length - 5}` : '');
  const n = late.length;
  return {
    title: n === 1 ? '1 fatura ainda não chegou à AGT' : `${n} faturas ainda não chegaram à AGT`,
    body: [
      shown ? `${shown}.` : '',
      fix ? `${fix === 1 ? '1 precisa' : `${fix} precisam`} de correção.` : 'O LPS continua a tentar sozinho.',
      'Veja em AG Tributária.',
    ].filter(Boolean).join(' '),
  };
}

export const AGT_WEEKLY_NOTICE: AgtNotice = {
  title: 'Confirme se a AGT rejeitou alguma fatura',
  body: 'O Vendus não informa o LPS das rejeições. Entre no Vendus e abra «Rejeitados AGT». Se houver alguma, fale com o suporte do Vendus antes de reenviar.',
};
