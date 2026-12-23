import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { luandaDate } from '../common/luanda-date';
import { DashboardService } from '../dashboard/dashboard.service';
import { PrismaService } from '../prisma/prisma.service';
import { roleHasAtLeast, Role } from '../rbac/roles.enum';
import { ReportsService } from '../reports/reports.service';
import { likeEsc, type ToolDef, type ToolOutcome } from './agent-tools.service';
import { articleText, searchKnowledge, type Audience } from './knowledge-base';

const kz = (n: unknown) => `${Math.round(Number(n) || 0).toLocaleString('pt-PT')} Kz`;
const DIA = 86_400_000;
const PORS = ['total', 'dia', 'mes', 'hora', 'dia_semana', 'produto', 'categoria', 'marca', 'loja', 'operador', 'cliente', 'pagamento', 'iva'] as const;
export type Por = (typeof PORS)[number];
const SEMANA = ['', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];
const PAGA: Record<string, string> = { CASH: 'numerário', CARD: 'TPA/Multicaixa', TPA: 'TPA/Multicaixa', TRANSFER: 'transferência', EXPRESS: 'Multicaixa Express', REFERENCE: 'referência', CREDIT: 'a crédito', MIXED: 'misto', SEM_TURNO: 'sem turno aberto' };

/** Períodos por palavras («ontem», «mes_passado»…) ou por datas, sempre em dias de Luanda. Devolve também o período anterior igual. */
export function periodo(p: { periodo?: unknown; de?: unknown; ate?: unknown }, hoje = luandaDate()): { de: string; ate: string; antesDe: string; antesAte: string } {
  const d = (s: string) => Date.parse(`${s}T12:00:00Z`), f = (ms: number) => new Date(ms).toISOString().slice(0, 10), ok = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && f(d(s)) === s;
  const h = d(hoje), y = Number(hoje.slice(0, 4)), m = Number(hoje.slice(5, 7)), mes = (a: number, b: number) => f(Date.UTC(a, b - 1, 1, 12)), fim = (a: number, b: number) => f(Date.UTC(a, b, 0, 12)); const dow = (new Date(h).getUTCDay() + 6) % 7;
  let de = f(h - 6 * DIA), ate = hoje;
  if (ok(p.de) || ok(p.ate)) { ate = ok(p.ate) ? p.ate : hoje; de = ok(p.de) ? p.de : f(d(ate) - 6 * DIA); if (de > ate) [de, ate] = [ate, de]; }
  else switch (String(p.periodo ?? '')) {
    case 'hoje': de = hoje; break;
    case 'ontem': de = ate = f(h - DIA); break;
    case 'esta_semana': de = f(h - dow * DIA); break;
    case 'semana_passada': de = f(h - (dow + 7) * DIA); ate = f(h - (dow + 1) * DIA); break;
    // meses inteiros comparam-se com o mês anterior: até ao MESMO dia, para não comparar meio mês com um mês
    case 'este_mes': { const [pa, pm] = m === 1 ? [y - 1, 12] : [y, m - 1]; const ult = fim(pa, pm), mesmo = `${mes(pa, pm).slice(0, 8)}${hoje.slice(8)}`; return { de: mes(y, m), ate: hoje, antesDe: mes(pa, pm), antesAte: mesmo > ult ? ult : mesmo }; }
    case 'mes_passado': { const [a, b] = m === 1 ? [y - 1, 12] : [y, m - 1], [c, e] = b === 1 ? [a - 1, 12] : [a, b - 1]; return { de: mes(a, b), ate: fim(a, b), antesDe: mes(c, e), antesAte: fim(c, e) }; }
    case 'este_ano': return { de: `${y}-01-01`, ate: hoje, antesDe: `${y - 1}-01-01`, antesAte: `${y - 1}${hoje.slice(4)}`.replace(/-02-29$/, '-02-28') };
    case '30_dias': de = f(h - 29 * DIA); break;
    case '90_dias': de = f(h - 89 * DIA); break;
    default: break;
  }
  const n = Math.round((d(ate) - d(de)) / DIA) + 1; return { de, ate, antesDe: f(d(de) - n * DIA), antesAte: f(d(de) - DIA) };
}
export const varia = (a: number, b: number): string => (b ? `${a >= b ? '+' : '−'}${Math.abs(((a - b) / b) * 100).toLocaleString('pt-PT', { maximumFractionDigits: 1 })} %` : a ? 'antes não havia vendas' : 'igual');

type Row = Record<string, unknown>;
/** Ferramentas de ANÁLISE do agente do painel: qualquer pergunta sobre vendas, com os mesmos números dos relatórios. */
@Injectable()
export class AgentInsightsService {
  constructor(private readonly reports: ReportsService, private readonly dash: DashboardService, private readonly prisma: PrismaService) {}

  static readonly NAMES = new Set(['analisar_vendas', 'previsao_mes', 'procurar_documento', 'procurar_ajuda']);
  static readonly MIN: Record<string, Role> = { analisar_vendas: Role.STORE_MANAGER, previsao_mes: Role.STORE_MANAGER, procurar_documento: Role.SHIFT_SUPERVISOR, procurar_ajuda: Role.ATTENDANT };
  allowed(name: string, role: string | undefined): boolean { const min = AgentInsightsService.MIN[name]; return !!min && roleHasAtLeast(role as Role, min); }

  defsFor(role: string | undefined): ToolDef[] {
    const s = (description: string, e?: readonly string[]) => ({ type: 'string', description, ...(e ? { enum: [...e] } : {}) });
    return ([
      { name: 'analisar_vendas', description: 'A ferramenta PRINCIPAL para perguntas sobre vendas: qualquer período (hoje, ontem, este mês, datas…), agrupado como quiseres (dia, hora, produto, categoria, loja, operador, cliente, pagamento…), já comparado com o período anterior. Líquido de devoluções, igual aos Relatórios. Chama-a várias vezes ao mesmo tempo para cruzar vistas.', parameters: { type: 'object', properties: { por: s('Como agrupar', PORS), periodo: s('Período por palavras', ['hoje', 'ontem', 'esta_semana', 'semana_passada', '7_dias', 'este_mes', 'mes_passado', '30_dias', '90_dias', 'este_ano']), de: s('Ou data inicial AAAA-MM-DD'), ate: s('Data final AAAA-MM-DD'), limite: { type: 'number', description: 'Máximo de linhas (default 12)' }, ordem: s('melhores (default) ou piores', ['melhores', 'piores']) }, required: ['por'] } },
      { name: 'previsao_mes', description: 'Previsão de quanto a empresa vai vender até ao fim deste mês, com base no histórico.', parameters: { type: 'object', properties: {} } },
      { name: 'procurar_documento', description: 'Procura faturas e notas de crédito por número, cliente, NIF ou valor: data, total, estado, operador e o que foi vendido.', parameters: { type: 'object', properties: { texto: s('Número, nome do cliente, NIF ou valor'), dias: { type: 'number', description: 'Quantos dias para trás (default 60)' } }, required: ['texto'] } },
      { name: 'procurar_ajuda', description: 'Manual do sistema: como se faz algo no painel, na caixa, na loja online, no LPS Kwanza ou com a AGT. Usa SEMPRE antes de ensinar passos.', parameters: { type: 'object', properties: { pergunta: s('A dúvida, em poucas palavras') }, required: ['pergunta'] } },
    ] as ToolDef[]).filter((d) => this.allowed(d.name, role));
  }

  async execute(schema: string, a: { role?: string; storeId?: string | null }, name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (!this.allowed(name, a.role)) return { result: 'Sem permissão: esta consulta é de um gestor. Explica isto à pessoa.' };
    // Gerente de loja e abaixo: só a sua loja, como nos relatórios do painel.
    const store = !roleHasAtLeast(a.role as Role, Role.REGIONAL_MANAGER) && a.storeId ? a.storeId : undefined;
    if (name === 'procurar_ajuda') return AgentInsightsService.help(String(args.pergunta ?? ''), 'painel', a.role);
    if (name === 'previsao_mes') {
      const [p, mes] = await Promise.all([this.dash.monthForecast(schema, store), this.total(schema, periodo({ periodo: 'este_mes' }), store)]);
      return { result: p.ready ? `Este mês já se vendeu ${kz(mes.agora)}. Espera-se vender mais ${kz(p.restGross)} até ao fim do mês (faltam ${p.daysLeft} dias além de hoje): cerca de ${kz(mes.agora + p.restGross)} no total. É uma estimativa pelo ritmo das últimas semanas.` : `Ainda não há histórico para prever${p.readyIn ? ` (faltam ${p.readyIn} dias de vendas)` : ''}. Este mês: ${kz(mes.agora)}.` };
    }
    if (name === 'procurar_documento') return this.documento(schema, String(args.texto ?? ''), Math.min(730, Number(args.dias) || 60), store);
    return this.vendas(schema, args, store);
  }

  static help(q: string, para: Audience, role?: string | null): ToolOutcome {
    const r = searchKnowledge(q, para, { role, limit: 3 });
    return r.length ? { result: r.map(articleText).join('\n\n') } : { result: 'O manual não tem nada sobre isto. Se não souberes de certeza, di-lo e oferece falar com a equipa; não inventes botões.' };
  }

  private async total(schema: string, p: ReturnType<typeof periodo>, store?: string) {
    const soma = (r: unknown) => (r as Row[]).reduce<{ g: number; n: number }>((x, i) => ({ g: x.g + Number(i.gross ?? 0), n: x.n + Number(i.sales ?? 0) }), { g: 0, n: 0 });
    const [a, b] = await Promise.all([this.reports.salesByTime(schema, 'day', p.de, p.ate, store), this.reports.salesByTime(schema, 'day', p.antesDe, p.antesAte, store)]); const x = soma(a), y = soma(b); return { agora: x.g, n: x.n, antes: y.g, nAntes: y.n };
  }

  private async rows(schema: string, por: Por, de: string, ate: string, store?: string): Promise<{ nome: string; v: number; n: number }[]> {
    const r = this.reports; const g = (x: Row[], nome: (i: Row) => string) => x.map((i) => ({ nome: nome(i), v: Number(i.gross ?? i.total ?? 0), n: Number(i.sales ?? i.count ?? i.qty ?? 0) })); const nm = (i: Row) => String(i.name ?? i.bucket ?? '—');
    switch (por) {
      case 'dia': return g(await r.salesByTime(schema, 'day', de, ate, store) as Row[], nm);
      case 'mes': return g(await r.salesByTime(schema, 'month', de, ate, store) as Row[], nm);
      case 'hora': return g(await r.salesByTime(schema, 'hour', de, ate, store) as Row[], (i) => `${i.bucket}h`);
      case 'dia_semana': return g(await r.salesByTime(schema, 'weekday', de, ate, store) as Row[], (i) => SEMANA[Number(i.bucket)] ?? String(i.bucket));
      case 'categoria': return g(await r.salesByCategory(schema, de, ate, store) as Row[], (i) => String(i.name ?? 'Sem categoria'));
      case 'marca': return g(await r.salesByBrand(schema, de, ate, store) as Row[], nm);
      case 'loja': return g(await r.salesByStore(schema, de, ate, store) as Row[], nm);
      case 'operador': return g(await r.salesByUser(schema, de, ate, store) as Row[], nm);
      case 'cliente': return g(await r.salesByCustomer(schema, de, ate, store) as Row[], nm);
      case 'pagamento': return g(await r.paymentMethods(schema, de, ate, store) as Row[], (i) => PAGA[String(i.method)] ?? String(i.method));
      case 'iva': return (await r.taxMap(schema, de, ate, store) as Row[]).map((i) => ({ nome: `IVA ${Number(i.rate ?? i.iva_rate ?? 0)} %`, v: Number(i.gross ?? 0), n: Number(i.iva ?? 0) }));
      default: return (await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<{ nome: string; v: number; n: number }[]>(Prisma.sql`
        SELECT ii.description AS nome, SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.gross_amount ELSE ii.gross_amount END)::float AS v, SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.quantity ELSE ii.quantity END)::float AS n
          FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id LEFT JOIN invoices src ON src.id = i.source_invoice_id
         WHERE ((i.doc_type IN ('FT','FS','FR') AND i.status <> 'A') OR (i.doc_type = 'NC' AND src.status <> 'A'))
           AND (i.system_entry_date AT TIME ZONE 'Africa/Luanda')::date BETWEEN ${de}::date AND ${ate}::date ${store ? Prisma.sql`AND i.store_id = ${store}::uuid` : Prisma.empty}
         GROUP BY 1 HAVING SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.quantity ELSE ii.quantity END) <> 0 ORDER BY v DESC LIMIT 2000`)));
    }
  }

  private async vendas(schema: string, args: Record<string, unknown>, store?: string): Promise<ToolOutcome> {
    const por = (PORS as readonly string[]).includes(String(args.por)) ? (String(args.por) as Por) : 'total'; const p = periodo(args); const t = await this.total(schema, p, store);
    const cab = `Vendas de ${p.de}${p.ate !== p.de ? ` a ${p.ate}` : ''}: ${kz(t.agora)} em ${t.n} vendas (média por venda ${kz(t.n ? t.agora / t.n : 0)}). Período anterior (${p.antesDe}${p.antesAte !== p.antesDe ? ` a ${p.antesAte}` : ''}): ${kz(t.antes)} em ${t.nAntes} vendas → ${varia(t.agora, t.antes)}.${store ? ' (só a loja deste utilizador)' : ''}`;
    if (por === 'total') return { result: cab };
    const [agora, antes] = await Promise.all([this.rows(schema, por, p.de, p.ate, store), ['dia', 'mes', 'iva'].includes(por) ? Promise.resolve([]) : this.rows(schema, por, p.antesDe, p.antesAte, store)]);
    const tempo = ['dia', 'mes', 'hora', 'dia_semana'].includes(por); const ant = new Map(antes.map((r) => [r.nome, r.v])); const lim = Math.min(60, Math.max(3, Number(args.limite) || (tempo ? 31 : 12)));
    const ord = tempo ? agora : [...agora].sort((a, b) => (args.ordem === 'piores' ? a.v - b.v : b.v - a.v)); const un = ['produto', 'categoria', 'marca'].includes(por) ? 'un' : por === 'iva' ? 'Kz de imposto' : 'vendas';
    const linhas = ord.slice(0, lim).map((r, i) => `${tempo ? '' : `${i + 1}. `}${r.nome}: ${kz(r.v)} (${Number(r.n).toLocaleString('pt-PT', { maximumFractionDigits: 2 })} ${un}${t.agora && !tempo ? `, ${((r.v / t.agora) * 100).toLocaleString('pt-PT', { maximumFractionDigits: 1 })} % do total` : ''}${ant.size || antes.length ? `; antes ${kz(ant.get(r.nome) ?? 0)}, ${varia(r.v, ant.get(r.nome) ?? 0)}` : ''})`);
    // Quem vendia e deixou de vender não aparece na lista de agora: é muitas vezes o que explica uma descida.
    const sumiu = tempo ? [] : antes.filter((r) => r.v > 0 && !agora.some((a) => a.nome === r.nome)).sort((a, b) => b.v - a.v).slice(0, 5);
    return { result: `${cab}\nPor ${por.replace('_', ' ')}${ord.length > lim ? ` (${lim} de ${ord.length})` : ''}:\n${linhas.join('\n') || 'sem vendas'}${sumiu.length ? `\nVendiam no período anterior e agora nada: ${sumiu.map((r) => `${r.nome} (${kz(r.v)})`).join('; ')}.` : ''}` };
  }

  private async documento(schema: string, texto: string, dias: number, store?: string): Promise<ToolOutcome> {
    const q = texto.trim(); if (q.length < 2) return { result: 'Diz o número, o cliente, o NIF ou o valor.' };
    const valor = Number(q.replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); const like = `%${likeEsc(q)}%`;
    const r = await this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<Row[]>(Prisma.sql`
      SELECT i.number, i.doc_type, i.status, i.gross_total::float AS total, to_char(i.system_entry_date AT TIME ZONE 'Africa/Luanda', 'DD/MM/YYYY HH24:MI') AS quando, COALESCE(NULLIF(c.name,''),'Consumidor final') AS cliente, u.name AS operador, w.name AS loja,
             (SELECT string_agg(ii.quantity::float || ' × ' || ii.description, '; ') FROM (SELECT * FROM invoice_items x WHERE x.invoice_id = i.id LIMIT 6) ii) AS itens
        FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN users u ON u.id = i.cashier_id LEFT JOIN stores w ON w.id = i.store_id
       WHERE i.system_entry_date > now() - (${dias} || ' days')::interval ${store ? Prisma.sql`AND i.store_id = ${store}::uuid` : Prisma.empty}
         AND (i.number ILIKE ${like} OR c.name ILIKE ${like} OR i.customer_tax_id ILIKE ${like} ${Number.isFinite(valor) && valor > 0 ? Prisma.sql`OR abs(i.gross_total - ${valor}) < 1` : Prisma.empty})
       ORDER BY i.system_entry_date DESC LIMIT 10`));
    return { result: r.length ? r.map((d) => `${d.number} (${d.doc_type}${d.status === 'A' ? ', ANULADA' : ''}) · ${d.quando} · ${kz(d.total)} · ${d.cliente} · ${d.operador ?? '—'}${d.loja ? ` · ${d.loja}` : ''} · ${d.itens ?? ''}`).join('\n') : `Nenhum documento com «${q}» nos últimos ${dias} dias.` };
  }
}
