import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { AiProvider } from '@prisma/client';
import { AiConfigService } from './ai-config.service';
import { AiProviderClient, type AgentMessage, type AgentReply, type Effort } from './ai-provider.client';
import type { ToolDef, ToolOutcome } from './agent-tools.service';
import { currentModel, FAST_MODELS, FREE_MODELS, freeHost, maxRequestChars } from './free-models';
import { ModelHealth, race } from './model-race';

/**
 * MOTOR DE AGENTE COMUM a todos os assistentes (painel, super admin, site, LPS Kwanza e Loja online).
 *  • pensa → usa ferramentas → lê o resultado → volta a pensar, até ter a resposta;
 *  • consultas independentes correm AO MESMO TEMPO;
 *  • troca sozinho de modelo e de fornecedor quando uma quota gratuita acaba (Gemini → Groq → NVIDIA…);
 *  • antes de responder, confere os números: um valor que não veio de nenhuma ferramenta é devolvido ao modelo para corrigir.
 */
export interface AgentEvent {
  type: 'step_start' | 'step_done' | 'text' | 'attachment' | 'done' | 'error';
  tool?: string; args?: Record<string, unknown>; summary?: string; text?: string;
  file?: { kind: string; name: string; base64: string; mime: string }; imageBase64?: string; guideUrl?: string; waLink?: string;
  /** secção do painel a abrir (botão «Abrir») */
  navTo?: string; navLabel?: string; videoUrl?: string;
  /** cartões (produtos, lojas) e botões para o visitante */
  cards?: AgentCard[]; links?: AgentLink[];
}
export interface AgentCard { title: string; subtitle?: string; price?: string; oldPrice?: string; image?: string | null; url: string; badge?: string }
export interface AgentLink { label: string; url: string }

export interface AgentRun {
  system: string;
  /** Versão curta das instruções, para fornecedores com pedidos pequenos (Groq gratuito). */
  systemShort?: string;
  messages: AgentMessage[];
  defs: ToolDef[];
  exec(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  emit(e: AgentEvent): void;
  /** Ferramentas que ALTERAM dados: correm uma a uma e pela ordem pedida. */
  writes?: ReadonlySet<string>;
  maxRounds?: number;
  effort?: Effort;
  /** Modelos gratuitos leves primeiro (público e respostas curtas): poupa a quota dos melhores. */
  fast?: boolean;
  maxTokens?: number;
  /** Tempo máximo para começar mais uma ronda (o visitante não fica à espera sem fim). */
  deadlineMs?: number;
  /** Conferir os números da resposta com o que as ferramentas devolveram. */
  checkNumbers?: boolean;
  signal?: AbortSignal;
}
export interface AgentOutcome { text: string; steps: { tool: string; ok: boolean; file?: string }[]; stopped: 'answer' | 'limit' | 'quota' }

type Provider = { provider: AiProvider; apiKey: string | null };
type Cand = Provider & { key: string; reserve: boolean };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e as Error)?.message ?? '';
export const isQuota = (e: unknown): boolean => /\b(429|413)\b|quota|resource_exhausted|rate.?limit|too large/i.test(msg(e));

/** Números «de dados» de um texto (dinheiro, quantidades, percentagens), normalizados. Ignora 0–12, anos e a numeração das listas. */
export function dataNumbers(text: string): string[] {
  const t = text.replace(/https?:\/\/\S+/g, ' ').replace(/^\s*(\d+[.)]|[\d️⃣]+)\s/gm, ' ').replace(/\b\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?\b/g, ' ').replace(/\b\d{1,2}[:h]\d{2}\b/g, ' ');
  const out: string[] = [];
  for (const m of t.matchAll(/\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![\d])(?:[.,]\d{1,2})?|\d[\d.,]*\d|\d/g)) {
    const raw = m[0].replace(/[\u00a0\u202f ]/g, '').replace(/[.,]$/, ''); const parts = raw.split(/[.,]/);
    // último grupo com 3 algarismos = milhares; com 1 ou 2 = decimais
    const dec = parts.length > 1 && parts[parts.length - 1].length !== 3 ? parts.pop()! : ''; const n = Number(`${parts.join('')}${dec ? `.${dec}` : ''}`);
    if (!Number.isFinite(n) || (Number.isInteger(n) && n <= 12) || (Number.isInteger(n) && n >= 1990 && n <= 2100)) continue;
    out.push(String(n));
  }
  return [...new Set(out)];
}
/** Números da resposta que não aparecem em nenhum resultado (nem na pergunta), a contar com arredondamentos e contas simples. */
export function unsupportedNumbers(answer: string, sources: string[]): string[] {
  const src = dataNumbers(sources.join('\n')).map(Number); if (!src.length) return [];
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.51, Math.abs(b) * 0.006);
  return dataNumbers(answer).filter((x) => {
    const n = Number(x); if (src.some((s) => near(n, s) || near(n * 1000, s) || near(n * 1e6, s))) return false;
    // somas, diferenças, médias e percentagens de dois valores vistos são contas legítimas
    const top = src.slice(0, 60);
    for (const a of top) for (const b of top) if (near(n, a + b) || near(n, a - b) || (b !== 0 && (near(n, a / b) || near(n, (a / b) * 100) || near(n, ((a - b) / b) * 100)))) return false;
    return true;
  });
}

@Injectable()
export class AgentLoopService {
  private readonly logger = new Logger(AgentLoopService.name);
  private readonly health = new ModelHealth();
  constructor(private readonly cfg: AiConfigService, private readonly client: AiProviderClient) {}

  /** Modelos por onde perguntar, do preferido para o de recurso, com o fornecedor certo de cada um. */
  private candidates(providers: Provider[], fast: boolean): Cand[] {
    const lists = providers.map((p) => {
      const h = freeHost(p.provider), first = currentModel(p.provider, fast), names = h ? [...new Set([fast ? FAST_MODELS[h][0] : first, ...(fast ? FAST_MODELS : FREE_MODELS)[h]])] : [p.provider.model];
      return names.map((model) => ({ key: `${p.provider.id}:${model ?? ''}`, provider: { ...p.provider, model } as AiProvider, apiKey: p.apiKey, reserve: h === 'nvidia' }));
    });
    // Rápido: alterna fornecedores (se um está lento, o seguinte é de outra casa). Normal: os dois melhores do primeiro fornecedor e só depois os outros.
    const out: Cand[] = [], step = fast ? 1 : 2; for (let at = 0; at < Math.max(0, ...lists.map((l) => l.length)); at += step) for (const l of lists) out.push(...l.slice(at, at + step));
    return [...out.filter((c) => !c.reserve), ...out.filter((c) => c.reserve)];
  }

  /** Uma «conversa» com os modelos, que se lembra do que está a responder. */
  async session(fast = false, signal?: AbortSignal): Promise<{ ask(messages: AgentMessage[], system: string, defs: ToolDef[], o?: { short?: string; effort?: Effort; maxTokens?: number }): Promise<AgentReply> }> {
    const providers: Provider[] = await this.cfg.resolveAllForCapability('CHAT', fast);
    if (!providers.length) throw new BadRequestException('Nenhum provedor de IA configurado (painel do Super Admin → Inteligência Artificial).');
    const all = this.candidates(providers, fast), gapMs = fast ? 3500 : 12_000, tooSlow = fast ? 7000 : 25_000; let current: string | null = null;
    return {
      ask: async (messages, system, defs, o = {}) => {
        for (let turn = 0; ; turn++) {
          let onlyQuota = true, last = ''; const ranked = this.health.order(all, tooSlow), stay = ranked.findIndex((c) => c.key === current);
          if (stay > 0 && !this.health.report().some((x) => x.key === current && (x.resting || (x.ms ?? 0) > tooSlow))) ranked.unshift(...ranked.splice(stay, 1)); // continua com quem já conhece a conversa
          try {
            return await race(ranked, (c, sig) => {
              const max = maxRequestChars(c.provider), fit = max ? compact(messages, o.short ?? system, defs, max) : { messages, system, defs };
              return this.client.chatTools(c.provider, c.apiKey, fit.messages, fit.system, fit.defs, { effort: o.effort, maxTokens: o.maxTokens, signal: sig });
            }, {
              gapMs, signal, onOk: (c, ms) => { current = c.key; this.health.ok(c.key, ms); this.cfg.noteOk(c.provider.id); }, onLate: (c, ms) => { if (ms >= gapMs) this.health.slow(c.key, ms); },
              onFail: (c, e) => {
                const m = msg(e); last = m; if (!isQuota(e)) onlyQuota = false; this.logger.warn(`Agente: ${c.key.split(':').slice(1).join(':')} falhou: ${m.slice(0, 160)}`);
                // Chave recusada: não vale a pena experimentar os outros modelos da mesma chave.
                if (/respondeu (401|403)/.test(m)) { this.cfg.notePaused(c.provider.id, e); for (const x of all) if (x.provider.id === c.provider.id) this.health.fail(x.key, m); } else this.health.fail(c.key, m);
              },
            });
          } catch (e) {
            if (signal?.aborted) throw e;
            // Tudo ocupado ao mesmo tempo: espera uma vez o que pedirem, se for pouco.
            const s = isQuota(e) ? Number(last.match(/retry in (\d+(?:\.\d+)?)s/i)?.[1] ?? NaN) * 1000 + 300 : /\b(500|502|503|504)\b|unavailable|overloaded|try again/i.test(last) ? 1200 : NaN;
            if (turn === 0 && s <= 20_300) { await wait(s); continue; }
            if (onlyQuota) throw new BadRequestException('A quota gratuita das chaves de IA acabou por agora. Volta sozinha; para não parar, junte outra chave gratuita no Super Admin → Inteligência Artificial (Gemini, Groq ou NVIDIA).');
            throw e;
          }
        }
      },
    };
  }
  /** Como têm respondido os modelos (para o Super Admin). */
  report(): { model: string; ms: number | null; resting: boolean }[] { return this.health.report().map((x) => ({ model: x.key.split(':').slice(1).join(':'), ms: x.ms, resting: x.resting })); }

  async run(r: AgentRun): Promise<AgentOutcome> {
    const llm = await this.session(r.fast, r.signal); const t0 = Date.now(); const messages = [...r.messages]; const names = new Set(r.defs.map((d) => d.name));
    const steps: AgentOutcome['steps'] = []; const seen: string[] = [r.messages.map((m) => m.content).join('\n')]; const done = new Map<string, string>(); let checked = false;
    const ask = (defs: ToolDef[], effort = r.effort) => llm.ask(messages, r.system, defs, { short: r.systemShort, effort, maxTokens: r.maxTokens });
    const files = () => steps.map((s) => s.file).filter(Boolean) as string[];
    const resumo = () => `${steps.some((s) => s.ok) ? `Passos feitos: ${[...new Set(steps.filter((s) => s.ok).map((s) => s.tool.replace(/_/g, ' ')))].join(', ')}.` : ''}${files().length ? ` Ficheiro${files().length > 1 ? 's' : ''} pronto${files().length > 1 ? 's' : ''}: ${files().join(', ')}.` : ''}`.trim();
    const max = r.maxRounds ?? 12;
    for (let round = 0; round < max; round++) {
      if (r.signal?.aborted) return { text: '', steps, stopped: 'limit' };
      const late = !!r.deadlineMs && Date.now() - t0 > r.deadlineMs; let a: AgentReply;
      // Sem tempo para mais consultas: responde com o que já tem.
      try { a = await ask(late && steps.length ? [] : r.defs); }
      catch (e) { if (!steps.length || !(isQuota(e) || /quota/i.test(msg(e)))) throw e; return { text: `${resumo()} O limite gratuito da IA acabou antes de terminar tudo: peça para continuar daqui a pouco.`.trim(), steps, stopped: 'quota' }; }
      if (!a.toolCalls.length) {
        let text = (a.text ?? '').trim();
        if (!text) { messages.push({ role: 'user', content: 'Escreve agora a resposta final à pessoa, clara e curta, com o que obtiveste.' }); text = ((await ask([]).catch(() => null))?.text ?? '').trim() || resumo(); }
        if (r.checkNumbers && !checked && steps.length) {
          checked = true; const bad = unsupportedNumbers(text, seen);
          if (bad.length) {
            this.logger.warn(`Agente: números sem origem na resposta (${bad.slice(0, 6).join(', ')}): pede correção`);
            messages.push({ role: 'assistant', content: text }, { role: 'user', content: `[verificação automática] Estes números da tua resposta não aparecem em nenhum resultado das ferramentas: ${bad.slice(0, 12).join(', ')}. Confirma com uma ferramenta ou retira-os, e escreve de novo a resposta completa à pessoa, sem mencionar esta verificação.` });
            continue;
          }
        }
        return { text, steps, stopped: 'answer' };
      }
      messages.push({ role: 'assistant', content: a.text ?? '', toolCalls: a.toolCalls });
      const one = async (c: AgentReply['toolCalls'][number]) => {
        let args: Record<string, unknown> = {}, bad = false; try { const j = JSON.parse(c.argsJson || '{}'); if (j && typeof j === 'object') args = j as Record<string, unknown>; } catch { bad = true; }
        r.emit({ type: 'step_start', tool: c.name, args }); let out: ToolOutcome; let ok = names.has(c.name) && !bad; const key = `${c.name}:${JSON.stringify(args)}`;
        try {
          out = !names.has(c.name) ? { result: `A ferramenta ${c.name} não está disponível aqui (permissão ou canal). Explica à pessoa.` }
            : bad ? { result: 'Erro: os argumentos não eram JSON válido. Chama outra vez, corrigidos.' }
            // A mesma consulta duas vezes: devolve-se o que já se sabe, para não andar em círculos.
            : done.has(key) && !r.writes?.has(c.name) ? { result: `${done.get(key)}\n(já tinhas feito esta consulta: usa este resultado e avança)` } : await r.exec(c.name, args);
        } catch (e) { ok = false; out = { result: `Erro na ferramenta: ${msg(e).slice(0, 240)}. Tenta de outra forma ou explica à pessoa.` }; }
        if (ok && /^(Erro|Error)\b/i.test(out.result)) ok = false; if (ok) done.set(key, out.result); steps.push({ tool: c.name, ok, file: out.file?.name }); seen.push(out.result);
        r.emit({ type: 'step_done', tool: c.name, summary: out.result.slice(0, 400) });
        if (out.file || out.imageBase64 || out.guideUrl || out.waLink || out.navTo || out.videoUrl || out.cards?.length || out.links?.length) r.emit({ type: 'attachment', tool: c.name, file: out.file, imageBase64: out.imageBase64, guideUrl: out.guideUrl, waLink: out.waLink, navTo: out.navTo, navLabel: out.navLabel, videoUrl: out.videoUrl, cards: out.cards, links: out.links });
        return out;
      };
      const outs: ToolOutcome[] = [];
      if (a.toolCalls.some((c) => r.writes?.has(c.name))) for (const c of a.toolCalls) outs.push(await one(c));
      else outs.push(...await Promise.all(a.toolCalls.map(one)));
      a.toolCalls.forEach((c, i) => messages.push({ role: 'tool', toolCallId: c.id, name: c.name, content: outs[i].result.slice(0, 7000) }));
    }
    messages.push({ role: 'user', content: 'Chegaste ao limite de passos. Escreve agora a melhor resposta final com o que já apuraste e diz o que ficou por ver.' });
    const f = await ask([], 'low').catch(() => null);
    return { text: (f?.text ?? '').trim() || `${resumo()} Peça-me para continuar, que retomo daqui.`.trim(), steps, stopped: 'limit' };
  }
}

/** Faz caber o pedido: instruções curtas, só as ferramentas mais ligadas à conversa e o histórico mais recente. */
export function compact(messages: AgentMessage[], system: string, defs: ToolDef[], max: number): { messages: AgentMessage[]; system: string; defs: ToolDef[] } {
  const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); const sys = system.slice(0, Math.floor(max * 0.34));
  const talk = fold(messages.filter((m) => m.role === 'user').slice(-2).map((m) => m.content).join(' ')); const w = new Set(talk.match(/[a-z]{4,}/g)?.map((x) => x.slice(0, 5)) ?? []);
  const used = new Set(messages.flatMap((m) => m.toolCalls?.map((c) => c.name) ?? []));
  const pontos = (d: ToolDef) => (used.has(d.name) ? 100 : 0) + (fold(`${d.name} ${d.description}`).match(/[a-z]{4,}/g) ?? []).reduce((n, x) => n + (w.has(x.slice(0, 5)) ? 1 : 0), 0);
  const pick: ToolDef[] = []; let n = 0;
  for (const d of [...defs].sort((a, b) => pontos(b) - pontos(a))) { const s = { ...d, description: d.description.slice(0, 160) }; const c = JSON.stringify(s).length; if (n + c > max * 0.32) continue; pick.push(s); n += c; }
  let left = max - sys.length - n; const out: AgentMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]; const content = m.role === 'tool' ? m.content.slice(0, 1800) : m.content.slice(0, 2400); const c = content.length + JSON.stringify(m.toolCalls ?? '').length;
    if (c > left && out.length) break; out.unshift({ ...m, content }); left -= c;
  }
  // Um resultado de ferramenta sem o pedido que o originou é recusado: corta-se até à primeira mensagem da pessoa.
  while (out.length > 1 && out[0].role !== 'user') out.shift();
  if (out[0]?.role !== 'user') { const u = [...messages].reverse().find((m) => m.role === 'user'); return { messages: [{ role: 'user', content: `${u?.content.slice(0, 1500) ?? ''}\n\nJá apuraste isto:\n${messages.filter((m) => m.role === 'tool').map((m) => m.content.slice(0, 900)).join('\n---\n').slice(-Math.max(1500, left))}` }], system: sys, defs: pick }; }
  return { messages: out, system: sys, defs: pick };
}
