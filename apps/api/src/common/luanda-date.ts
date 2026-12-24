import { BadRequestException } from '@nestjs/common';

/**
 * Datas de negócio na hora LOCAL de Angola (Africa/Luanda, UTC+1, sem hora de
 * verão). O servidor corre em UTC: `toISOString()` dava o dia ANTERIOR às
 * vendas feitas entre as 00:00 e a 01:00, e `getFullYear()` dependia do fuso
 * da máquina (nuvem vs. posto local).
 */
const LUANDA_OFFSET_MS = 60 * 60 * 1000;

/** 'YYYY-MM-DD' do dia em Luanda para o instante dado (por omissão: agora). */
export function luandaDate(at: Date | number = Date.now()): string {
  const t = typeof at === 'number' ? at : at.getTime();
  return new Date(t + LUANDA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Ano civil em Luanda (para séries fiscais e contadores). */
export function luandaYear(at: Date | number = Date.now()): number {
  return Number(luandaDate(at).slice(0, 4));
}

/**
 * Data-hora LOCAL de Luanda com o desvio explícito: 'YYYY-MM-DDTHH:mm:ss+01:00'.
 * Os primeiros 19 caracteres (o que se assina e vai no SAF-T/FE) são a hora de
 * Angola; o desvio garante que o Postgres grava o instante certo.
 */
export function luandaDateTime(at: Date | number = Date.now()): string {
  const t = typeof at === 'number' ? at : at.getTime();
  return `${new Date(t + LUANDA_OFFSET_MS).toISOString().slice(0, 19)}+01:00`;
}

/** Instante de uma data-hora escrita por uma pessoa: sem fuso é a hora de Luanda, não a do servidor nem a do aparelho. Inválida → null. */
export function luandaInstant(v: string | null | undefined): Date | null {
  const t = (v ?? '').trim(); if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}|$)/.test(t)) return null;
  const at = new Date(t.length === 10 ? `${t}T09:00:00+01:00` : /(Z|[+-]\d{2}:?\d{2})$/.test(t) ? t : `${t}${/T\d{2}:\d{2}$/.test(t) ? ':00' : ''}+01:00`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * SystemEntryDate exactamente como foi ASSINADO (2.º campo da string assinada).
 * Documentos antigos foram assinados com a hora UTC; os novos com a de Luanda —
 * ler daqui mantém o SAF-T e a FE iguais à assinatura em ambos os casos.
 */
export function signedEntryDate(signable: string | null | undefined, fallback: Date): string {
  const part = signable?.split(';')[1];
  return part && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(part) ? part : luandaDateTime(fallback).slice(0, 19);
}

/**
 * Período escolhido num relatório, em dias de Luanda: das 00:00 do primeiro dia às 23:59 do último, seja qual for
 * o fuso do servidor. Sem datas são os últimos `days` dias, com hoje. Data que não existe é recusada com aviso.
 */
export function luandaRange(from?: string, to?: string, days = 30): { from: Date; to: Date; fromDay: string; toDay: string } {
  const day = (v: string | undefined, fallback: string): string => {
    if (!v) return fallback;
    const d = v.slice(0, 10);
    const at = new Date(`${d}T00:00:00Z`);
    if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== d) throw new BadRequestException('Data inválida (use AAAA-MM-DD).');
    return d;
  };
  const toDay = day(to, luandaDate());
  const fromDay = day(from, luandaDate(Date.parse(`${toDay}T12:00:00+01:00`) - (days - 1) * 86_400_000));
  return { from: new Date(`${fromDay}T00:00:00+01:00`), to: new Date(`${toDay}T23:59:59.999+01:00`), fromDay, toDay };
}
