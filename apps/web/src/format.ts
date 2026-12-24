export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x: number) => (x < 10 ? `0${x}` : `${x}`);
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendente',
  ACTIVE: 'Activa',
  SUSPENDED: 'Suspensa',
  CANCELLED: 'Cancelada',
  EXPIRED: 'Expirada',
  PAID: 'Paga',
  SHIPPED: 'Expedida',
  DELIVERED: 'Entregue',
};
export function statusLabel(s: string): string {
  return STATUS_LABELS[s] ?? s;
}

/** Formata um montante em Kwanzas (AOA). Aceita number ou string NUMERIC. */
export function formatKz(value: number | string): string {
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n)) return '—';
  // Nunca mostra «-0,00»: zero negativo e valores que arredondam a zero saem como 0,00.
  // Mesmo formato do Caixa e da Loja (pt-AO): milhares com «.», decimais com «,» — SEMPRE
  // agrupado (o pt-PT do browser não agrupa 4 dígitos: dava «5000,00» ao lado de «17 100,00»).
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  const sign = n < 0 && (int !== '0' || dec !== '00') ? '-' : '';
  return `${sign}${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec} Kz`;
}

/** Inteiro agrupado com «.» (1.500, 12.000). O pt-PT do browser não agrupa 4 dígitos. */
export function formatInt(value: number): string {
  return `${value < 0 ? '-' : ''}${Math.abs(Math.round(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** Preço de tabela: sem cêntimos quando são zero (45.000 Kz), senão como formatKz. */
export function formatKzShort(value: number): string {
  return Number.isInteger(value) ? `${formatInt(value)} Kz` : formatKz(value);
}

/** O dia de hoje em Luanda (UTC+1, sem hora de verão), mesmo num aparelho com o fuso errado ou fora de Angola.
 *  Devolve a meia-noite local desse dia, pronta para somar dias e escrever a data. */
export function luandaToday(at: Date | number = Date.now()): Date {
  const l = new Date(Number(at) + 3_600_000);
  return new Date(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate());
}

/** Data LOCAL no formato AAAA-MM-DD (para campos de data e filtros por dia).
 *  Não usar toISOString(): em UTC+1 a meia-noite local cai no dia anterior. */
export function localIso(d: Date = luandaToday()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Hora de Angola num campo «data e hora» (AAAA-MM-DDTHH:mm), seja qual for o fuso do aparelho. */
export function luandaInput(iso?: string | null): string {
  const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? new Date(t + 3_600_000).toISOString().slice(0, 16) : '';
}
/** O contrário: o que se escreveu no campo é a hora de Angola. */
export const luandaInstant = (v: string): string => (v ? `${v.slice(0, 16)}:00+01:00` : '');
/** Data e hora de Angola para ler: «24/12/2026, 10:30». */
export const luandaWhen = (iso: string, o: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' }): string => new Date(iso).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', ...o });

/** Dia de emissão (AAAA-MM-DD, em Luanda). Aceita 'AAAA-MM-DD' ou data-hora ISO; sem valor, é hoje. */
export function issueDay(date?: string | null): string {
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = date ? new Date(date) : new Date();
  return localIso(luandaToday(Number.isNaN(d.getTime()) ? Date.now() : d));
}
