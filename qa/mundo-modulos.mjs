/**
 * MUNDO POR RAMO — mil empreendedores de um só ramo, cada um com o seu feitio, a trabalhar um dia inteiro pela API
 * verdadeira (ver modulos/base.mjs). No fim conferem-se as contas de CADA empresa: stock, lotes, gaveta, vendas,
 * numeração fiscal, resumo do ramo, auditoria e separação entre empresas.
 *
 * Só dados fictícios e só em localhost (ver lib.mjs). Uso:
 *   MODULO=RESTAURANT|HOSPITALITY|SERVICES|CLINIC|PHARMACY|RETAIL EMPRESAS=1000 AO_MESMO_TEMPO=24 node qa/mundo-modulos.mjs
 *   LOTE=2 LOTES=5: só a segunda quinta parte das empresas (cinco máquinas ao mesmo tempo em vez de uma durante mais de uma hora).
 */
import fs from 'node:fs';
import { db, pct } from './lib.mjs';
import { achados, conta, contas, Empresa, FEITIOS, provas, tempos } from './modulos/base.mjs';
import { tarde } from './modulos/acaso.mjs';
import { FIM, RAMO_AO_ACASO } from './modulos/acaso-ramos.mjs';

const RAMOS = { RESTAURANT: 'restaurante', HOSPITALITY: 'hotel', SERVICES: 'servicos', CLINIC: 'clinica', PHARMACY: 'farmacia', RETAIL: 'comercio' };
const TITULO = { RESTAURANT: 'Restaurante', HOSPITALITY: 'Hotel', SERVICES: 'Serviços', CLINIC: 'Clínica', PHARMACY: 'Farmácia', RETAIL: 'Comércio' };
const MODULO = process.env.MODULO ?? 'RESTAURANT', LOTES = Number(process.env.LOTES || 1), LOTE = Number(process.env.LOTE || 1), EMPRESAS = Math.ceil(Number(process.env.EMPRESAS ?? 1000) / LOTES), DESDE = (LOTE - 1) * EMPRESAS, PAR = Number(process.env.AO_MESMO_TEMPO ?? 24), PASSOS = Number(process.env.PASSOS ?? 45);
if (!RAMOS[MODULO]) throw new Error(`Ramo desconhecido: ${MODULO}`);
const ramo = await import(`./modulos/${RAMOS[MODULO]}.mjs`), OUT = process.env.OUT ?? 'qa/out'; fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`;

// Poucas ligações para conferir as contas, sem tirar lugar às da API.
const base = await Promise.all([0, 1, 2].map(() => db())); let vez = 0;
const q = async (sql, p) => (await base[vez++ % base.length].query(sql, p)).rows;

const lista = Array.from({ length: EMPRESAS }, (_, i) => new Empresa(DESDE + i, MODULO, ramo.nome(DESDE + i))); let feitas = 0;
async function varios(itens, quantos, fn) { let k = 0; await Promise.all(Array.from({ length: Math.min(quantos, itens.length) }, async () => { while (k < itens.length) { const x = itens[k++]; await fn(x).catch((e) => x.achar(`a simulação parou a meio: ${String(e.message).slice(0, 90)}`, String(e.stack).split('\n').slice(0, 3).join(' '))); } })); }

/* Cada empresa nasce, trabalha e confere-se logo: assim há sempre umas a começar enquanto outras fecham a caixa. */
await varios(lista, PAR, async (e) => {
  await e.nasce(); if (!e.vivo) return;
  await ramo.dia(e, q); e.ultima = ramo.antes(e); e.acoes = (s) => RAMO_AO_ACASO[MODULO]?.(e, s, q) ?? {}; e.aoFim = FIM[MODULO]; if (PASSOS) await tarde(e, q, PASSOS);
  // Experimenta mexer numa empresa que já acabou o dia (nunca nela própria).
  const outra = lista.slice(0, e.i - DESDE).reverse().find((x) => x.ultima?.length);
  await provas(e, q, outra);
  for (const [label, valor] of Object.entries(e.esperado ?? {})) { const k = e.resumo?.kpis?.find((x) => x.label === label); e.exige(`o resumo do ramo está errado: ${label}`, k?.value === valor, `devia ser ${valor}, mostra ${k?.value}`); }
  e.acabou = true; if (++feitas % 50 === 0) console.log(`     ${feitas} empresas em ${seg()} · ${achados.size} assuntos por ver`);
});

const acabaram = lista.filter((e) => e.acabou).length, erros5 = [...achados.keys()].filter((k) => /^erro /.test(k)).length;
const ordem = [...achados].sort((a, b) => b[1].empresas.size - a[1].empresas.size || b[1].n - a[1].n);
const provar = (id, desc, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${extra !== '' ? ` — ${extra}` : ''}`); return ok; };
const certo = [
  provar('M-1', `${EMPRESAS} empresas de ${TITULO[MODULO].toLowerCase()} trabalham o dia todo`, acabaram === EMPRESAS, `${acabaram} em ${seg()}`),
  provar('M-2', 'o servidor nunca falhou', erros5 === 0, `${erros5} assuntos`),
  provar('M-3', 'nenhum erro nem conta errada', achados.size === 0, `${achados.size} assuntos`),
  provar('M-4', 'resposta do servidor', pct(tempos, 95) < 4000, `metade até ${Math.round(pct(tempos, 50))} ms, 95 % até ${Math.round(pct(tempos, 95))} ms, com ${PAR} empresas ao mesmo tempo`),
].every(Boolean);
for (const [k, a] of ordem) { console.log(`\n■ ${k}\n   ${a.empresas.size} empresas, ${a.n} vezes`); for (const x of a.exemplos) console.log(`   · ${x}`); }

conta('empresas', acabaram); console.log(`\n${Object.entries(contas).map(([k, n]) => `${k}: ${n}`).join(' · ')}`);
const md = [`## ${TITULO[MODULO]}: ${acabaram} empresas fictícias (${seg()})`, '', `${contas.passos ?? 0} passos (${contas['passos ao acaso'] ?? 0} ao acaso) · ${contas.documentos ?? 0} documentos · ${contas.recusas ?? 0} tentativas proibidas · ${contas['duplos cliques'] ?? 0} duplos cliques · ${contas['contas conferidas'] ?? 0} contas conferidas`, '',
  `Feitios: ${FEITIOS.map((f) => `${f} ${lista.filter((e) => e.acabou && e.feitio === f).length}`).join(', ')}.`, '', achados.size ? `**${achados.size} assuntos por resolver**` : '**Sem erros.**', '',
  ...ordem.slice(0, 40).map(([k, a]) => `- **${k}** (${a.empresas.size} empresas)\n  - ${a.exemplos[0].replace(/\n/g, ' ')}`)].join('\n');
fs.writeFileSync(`${OUT}/modulo-${MODULO}.md`, md); fs.writeFileSync(`${OUT}/modulo-${MODULO}.json`, JSON.stringify({ modulo: MODULO, empresas: EMPRESAS, acabaram, segundos: Math.round((Date.now() - t0) / 1000), contas, achados: ordem.map(([assunto, a]) => ({ assunto, empresas: a.empresas.size, vezes: a.n, exemplos: a.exemplos })) }, null, 1));
await Promise.all(base.map((c) => c.end().catch(() => undefined)));
process.exit(certo ? 0 : 1);
