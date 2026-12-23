import { AgentLoopService, compact, dataNumbers, unsupportedNumbers, type AgentEvent, type AgentRun } from './agent-loop.service';
import { AiConfigService } from './ai-config.service';
import { AiProviderClient, type AgentMessage, type AgentReply } from './ai-provider.client';

const G = { id: 'g', name: 'Gemini', adapter: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-helium' };
const Q = { id: 'q', name: 'Groq', adapter: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' };
const def = (name: string, description = name) => ({ name, description, parameters: { type: 'object', properties: {} } });
const call = (name: string, args: unknown = {}, id = name) => ({ id, name, argsJson: JSON.stringify(args) });
type Step = Partial<AgentReply> | Error;

/** Motor com um modelo a fingir que segue um guião; regista os pedidos que recebeu. */
function motor(steps: Step[], providers = [G]) {
  const cfg = new AiConfigService({} as never, {} as never); jest.spyOn(cfg, 'resolveAllForCapability').mockResolvedValue(providers.map((provider) => ({ provider, apiKey: 'k' })) as never);
  const pedidos: { p: string; model: string; messages: AgentMessage[]; system: string; defs: string[] }[] = [];
  const client = { chatTools: async (p: { name: string; model: string }, _k: string, messages: AgentMessage[], system: string, defs: { name: string }[]) => {
    pedidos.push({ p: p.name, model: p.model, messages: JSON.parse(JSON.stringify(messages)), system, defs: defs.map((d) => d.name) }); const s = steps.shift() ?? { text: 'fim' }; if (s instanceof Error) throw s;
    return { text: null, toolCalls: [], model: p.model, ...s };
  } };
  return { loop: new AgentLoopService(cfg, client as never), pedidos };
}
const run = (o: Partial<AgentRun>): AgentRun => ({ system: 'sistema', messages: [{ role: 'user', content: 'olá' }], defs: [def('vendas'), def('stock')], exec: async () => ({ result: 'ok' }), emit: () => undefined, ...o });

describe('motor de agente comum', () => {
  it('consultas independentes correm ao mesmo tempo e os resultados voltam pela ordem pedida', async () => {
    const { loop, pedidos } = motor([{ toolCalls: [call('vendas'), call('stock')] }, { text: 'Tudo bem.' }]); let vivas = 0, max = 0;
    const r = await loop.run(run({ exec: async (n) => { max = Math.max(max, ++vivas); await new Promise((x) => setTimeout(x, n === 'vendas' ? 40 : 5)); vivas--; return { result: `res-${n}` }; } }));
    expect(max).toBe(2); expect(r.text).toBe('Tudo bem.'); expect(pedidos[1].messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(['res-vendas', 'res-stock']);
  });
  it('quando há uma alteração no meio, faz tudo uma coisa de cada vez', async () => {
    const { loop } = motor([{ toolCalls: [call('vendas'), call('stock')] }, { text: 'ok' }]); let vivas = 0, max = 0;
    await loop.run(run({ writes: new Set(['stock']), exec: async () => { max = Math.max(max, ++vivas); await new Promise((x) => setTimeout(x, 5)); vivas--; return { result: 'x' }; } })); expect(max).toBe(1);
  });
  it('um número inventado é devolvido ao modelo para corrigir, antes de chegar à pessoa', async () => {
    const { loop, pedidos } = motor([{ toolCalls: [call('vendas')] }, { text: 'Vendeu 987.654 Kz.' }, { text: 'Vendeu 125.300 Kz.' }]);
    const r = await loop.run(run({ checkNumbers: true, exec: async () => ({ result: 'total: 125.300 Kz em 18 documentos' }) }));
    expect(r.text).toBe('Vendeu 125.300 Kz.'); expect(pedidos).toHaveLength(3); expect(pedidos[2].messages.at(-1)!.content).toContain('987654');
  });
  it('não anda em círculos: a mesma consulta não se repete', async () => {
    let n = 0; const { loop, pedidos } = motor([{ toolCalls: [call('vendas', { dias: 7 }, 'a')] }, { toolCalls: [call('vendas', { dias: 7 }, 'b')] }, { text: 'feito' }]);
    await loop.run(run({ exec: async () => { n++; return { result: 'dados' }; } })); expect(n).toBe(1); expect(pedidos[2].messages.at(-1)!.content).toContain('já tinhas feito');
  });
  it('quota do Gemini acabou em todos os modelos gratuitos → passa ao Groq, com um pedido que cabe no plano grátis', async () => {
    const quota = () => new Error('Provedor de IA respondeu 429: quota exceeded'); const { loop, pedidos } = motor([quota(), quota(), quota(), quota(), quota(), quota(), { text: 'Olá do Groq' }], [G, Q]);
    const defs = Array.from({ length: 40 }, (_, i) => def(`ferramenta_${i}`, 'x'.repeat(400))); const r = await loop.run(run({ system: 'S'.repeat(30_000), systemShort: 'curto', defs }));
    expect(r.text).toBe('Olá do Groq'); expect(new Set(pedidos.slice(0, 6).map((p) => p.model)).size).toBe(6); const g = pedidos.at(-1)!; expect(g.p).toBe('Groq'); expect(g.system).toBe('curto'); expect(g.defs.length).toBeLessThan(40);
  });
  it('ferramenta fora da lista ou argumentos estragados não executam nada', async () => {
    let n = 0; const { loop, pedidos } = motor([{ toolCalls: [call('apagar_tudo'), { id: 'z', name: 'vendas', argsJson: '{mau' }] }, { text: 'ok' }]);
    await loop.run(run({ exec: async () => { n++; return { result: 'x' }; } })); expect(n).toBe(0); expect(pedidos[1].messages.filter((m) => m.role === 'tool').map((m) => m.content).join(' ')).toMatch(/não está disponível[\s\S]*JSON válido/);
  });
  it('se a quota acaba a meio, diz o que já ficou feito em vez de dar erro', async () => {
    const quota = Array.from({ length: 12 }, () => new Error('Provedor de IA respondeu 429: quota exceeded')); const { loop } = motor([{ toolCalls: [call('vendas')] }, ...quota]); const ev: AgentEvent[] = [];
    const r = await loop.run(run({ emit: (e) => ev.push(e) })); expect(r.stopped).toBe('quota'); expect(r.text).toContain('vendas'); expect(ev.map((e) => e.type)).toEqual(['step_start', 'step_done']);
  });
});

describe('conferência de números', () => {
  it('lê os formatos usados em Angola e ignora datas, horas, ligações e numeração', () => {
    expect(dataNumbers('Total 1.250.000,50 Kz, 35,5 % e 12 500 unidades')).toEqual(['1250000.5', '35.5', '12500']);
    expect(dataNumbers('1. Abra a página\n2. Clique\nDia 23/12/2026 às 14:30, https://x.pt/9999, em 2026')).toEqual([]);
  });
  it('aceita arredondamentos e contas simples; apanha os inventados', () => {
    const s = ['vendas 125.300 Kz; mês anterior 100.000 Kz; 18 documentos'];
    expect(unsupportedNumbers('Vendeu cerca de 125 mil (125.000 Kz), mais 25.300 Kz, ou 25,3 %, com ticket médio de 6.961 Kz.', s)).toEqual([]);
    expect(unsupportedNumbers('Vendeu 431.900 Kz.', s)).toEqual(['431900']); expect(unsupportedNumbers('São 500 Kz.', ['sem números'])).toEqual([]);
  });
});

describe('pedido compacto (Groq gratuito)', () => {
  it('cabe no limite, guarda as ferramentas ligadas à pergunta e começa sempre pela pessoa', () => {
    const defs = [...Array.from({ length: 30 }, (_, i) => def(`outra_${i}`, 'descrição comprida '.repeat(20))), def('resumo_vendas', 'Resumo das vendas do período')];
    const messages: AgentMessage[] = [{ role: 'user', content: 'antiga '.repeat(900) }, { role: 'assistant', content: '', toolCalls: [call('resumo_vendas')] }, { role: 'tool', toolCallId: 'resumo_vendas', name: 'resumo_vendas', content: 'r'.repeat(6000) }, { role: 'user', content: 'Quanto foi em vendas esta semana?' }];
    const c = compact(messages, 'S'.repeat(20_000), defs, 19_000); expect(JSON.stringify(c).length).toBeLessThan(21_500); expect(c.defs.map((d) => d.name)).toContain('resumo_vendas'); expect(c.messages[0].role).toBe('user'); expect(c.messages.at(-1)!.content).toContain('Quanto foi');
  });
});

describe('raciocínio do Gemini entre passos', () => {
  const pedido = async (p: object, m: AgentMessage[], resposta: object) => {
    let body: Record<string, never> = {}; const f = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_u, i) => { body = JSON.parse(String((i as RequestInit).body)); return new Response(JSON.stringify(resposta), { status: 200 }); });
    const r = await new AiProviderClient().chatTools(p as never, 'k', m, 's', [def('vendas')], { effort: 'medium', maxTokens: 1000 }); f.mockRestore(); return { r, body: body as unknown as Record<string, unknown> };
  };
  it('guarda a assinatura do raciocínio e devolve-a sem alterações', async () => {
    const extra = { google: { thought_signature: 'ABC' } }; const { r } = await pedido(G, [{ role: 'user', content: 'x' }], { choices: [{ message: { tool_calls: [{ id: '1', function: { name: 'vendas', arguments: '{}' }, extra_content: extra }] } }] });
    expect(r.toolCalls[0].extra).toEqual(extra); const { body } = await pedido(G, [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', toolCalls: r.toolCalls }, { role: 'tool', toolCallId: '1', name: 'vendas', content: 'ok' }], { choices: [{ message: { content: 'fim' } }] });
    expect((body.messages as { tool_calls?: { extra_content: unknown }[] }[])[2].tool_calls![0].extra_content).toEqual(extra); expect(body.reasoning_effort).toBe('medium'); expect(body.temperature).toBeUndefined(); expect(body.max_tokens).toBeGreaterThan(8000);
  });
  it('no Groq não vai a assinatura do Gemini e o raciocínio não aparece na resposta', async () => {
    const { body } = await pedido(Q, [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', toolCalls: [{ ...call('vendas'), extra: { google: { thought_signature: 'ABC' } } }] }, { role: 'tool', toolCallId: 'vendas', name: 'vendas', content: 'ok' }], { choices: [{ message: { content: 'fim' } }] });
    expect(JSON.stringify(body)).not.toContain('thought_signature'); expect(body.include_reasoning).toBe(false);
  });
});
