import { Body, Controller, Headers, Injectable, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsString, MaxLength, ValidateNested } from 'class-validator';
import type { Request, Response } from 'express';
import { kz, obj, PublicAgentService, str, type Turn } from '../ai/public-agent.service';
import type { AgentEvent } from '../ai/agent-loop.service';
import type { ToolDef, ToolOutcome } from '../ai/agent-tools.service';
import { Public } from '../auth/decorators/public.decorator';
import { KwanzaService } from './kwanza.service';

class TurnDto { @IsIn(['user', 'assistant']) role!: 'user' | 'assistant'; @IsString() @MaxLength(4000) content!: string }
class AskDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => TurnDto) messages!: TurnDto[] }
type Assoc = Awaited<ReturnType<KwanzaService['verify']>>;

const STORE = (process.env.STORE_URL || 'https://loja.lpsvendas.com.de').replace(/\/+$/, '');
const PAGINAS: Record<string, [string, string]> = { inicio: ['Início', '#/'], pesquisa: ['Pesquisar', '#/busca'], mercado: ['Mercado (associar produtos)', '#/mercado'], meus_produtos: ['Os meus produtos', '#/mercado/meus'], painel: ['O meu painel', '#/painel'], vendas: ['As minhas vendas', '#/vendas'], saques: ['Saques', '#/saques'], contas: ['Contas para receber', '#/contas'], compras: ['As minhas compras', '#/compras'], carrinho: ['Carrinho', '#/carrinho'], favoritos: ['Favoritos', '#/guardados'], mensagens: ['Mensagens', '#/mensagens'], perfil: ['Perfil', '#/perfil'], reclamacoes: ['Reclamações', '#/reclamacoes'], registar: ['Criar conta', '#/registar'], entrar: ['Entrar', '#/entrar'], recuperar: ['Recuperar a senha', '#/recuperar'], tutorial: ['Ver o vídeo', '#/tutorial'], instalar: ['Instalar a app', '?instalar=1'] };
const ESTADO: Record<string, string> = { PENDING: 'feita, por pagar ou confirmar', PAID: 'paga', SHIPPED: 'em entrega', DELIVERED: 'entregue', CANCELLED: 'cancelada', AVAILABLE: 'comissão disponível' };
const dia = (s: string) => new Date(s).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda' });

/** ASSISTENTE DO LPS KWANZA: ajuda a comprar e, com sessão, trabalha com os dados do próprio associado (só os dele). */
@Injectable()
export class KwanzaAssistantService {
  constructor(private readonly agent: PublicAgentService, private readonly k: KwanzaService) {}

  private defs(a: Assoc | null): ToolDef[] {
    return [...this.agent.catalogDefs(),
      { name: 'abrir_pagina', description: 'Mostra um botão para a página certa do LPS Kwanza.', parameters: obj({ pagina: str('Página', Object.keys(PAGINAS)) }, ['pagina']) },
      ...(a ? [
        { name: 'meu_painel', description: 'Os números DESTE associado: saldo disponível, comissões à espera, já levantado e pedido, por empresa.', parameters: obj() },
        { name: 'minhas_vendas', description: 'As vendas deste associado: produto, comissão, estado da encomenda e data.', parameters: obj({ limite: { type: 'number', description: 'Quantas (default 15)' } }) },
        { name: 'meus_saques', description: 'Os saques pedidos por este associado: valor, empresa, estado e prazo.', parameters: obj() },
        { name: 'mais_vendidos', description: 'Os produtos deste associado que mais comissão lhe deram.', parameters: obj() },
      ] : [])];
  }

  private async exec(a: Assoc | null, n: string, args: Record<string, unknown>): Promise<ToolOutcome | null> {
    if (n === 'abrir_pagina') { const p = PAGINAS[String(args.pagina)]; return p ? { result: `Botão «${p[0]}» mostrado.`, links: [{ label: p[0], url: `${STORE}/kwanza${p[1]}` }] } : { result: 'Erro: página desconhecida.' }; }
    if (!a || !['meu_painel', 'minhas_vendas', 'meus_saques', 'mais_vendidos'].includes(n)) return null;
    const d = await this.k.dashboard(a);
    if (n === 'meu_painel') return { result: `Saldo que já pode levantar: ${kz(d.balance)}. À espera de a encomenda ser paga ou entregue: ${kz(d.pending)}. Saques pedidos e ainda não pagos: ${kz(d.requested)}. Já recebido: ${kz(d.withdrawn)}. Vendas feitas: ${d.sales.length}.\nPor empresa: ${d.companies.map((c) => `${c.companyName}: saldo ${kz(c.balance)}, à espera ${kz(c.pending)}${d.frozen[c.companyCode] ? ` (CONGELADO: ${d.frozen[c.companyCode]})` : ''}`).join('; ') || 'ainda sem vendas'}.` };
    if (n === 'minhas_vendas') return { result: d.sales.slice(0, Math.min(40, Number(args.limite) || 15)).map((s) => `${dia(s.date)} · ${s.product} × ${s.quantity} · comissão ${kz(s.amount)} · ${ESTADO[s.orderStatus] ?? s.orderStatus} · ${s.companyName}`).join('\n') || 'Ainda não tem vendas.' };
    if (n === 'meus_saques') return { result: d.withdrawals.slice(0, 15).map((w) => `${dia(w.date)} · ${kz(w.amount)} · ${w.companyName} · ${w.status === 'PAID' ? 'pago' : w.status === 'REFUNDED' ? 'pago pela plataforma' : w.status === 'REJECTED' ? `recusado${w.note ? ` (${w.note})` : ''}` : `por pagar até ${dia(w.dueAt)}${new Date(w.dueAt) < new Date() ? ', FORA DO PRAZO: pode reclamar em «Reclamações»' : ''}`}`).join('\n') || 'Ainda não pediu saques.' };
    const m = new Map<string, { n: number; v: number }>(); for (const s of d.sales) if (s.state !== 'CANCELLED') { const x = m.get(String(s.product)) ?? { n: 0, v: 0 }; m.set(String(s.product), { n: x.n + s.quantity, v: x.v + s.amount }); }
    return { result: [...m].sort((x, y) => y[1].v - x[1].v).slice(0, 10).map(([p, x]) => `${p}: ${x.n} vendidos, ${kz(x.v)} de comissão`).join('\n') || 'Ainda sem vendas.' };
  }

  run(a: Assoc | null, key: string, turns: Turn[], emit: (e: AgentEvent) => void, signal?: AbortSignal) {
    const quem = a ? `Falas com ${a.name.split(' ')[0]}, associado com sessão iniciada (código ${a.code}). Podes consultar os números dele com as ferramentas; nunca os de outra pessoa.` : 'A pessoa não tem sessão iniciada: para saldos, vendas ou saques precisa de entrar primeiro (mostra o botão Entrar).';
    return this.agent.answer({ audience: 'kwanza', key, turns, emit, signal, defs: this.defs(a), exec: (n, x) => this.exec(a, n, x),
      system: `És o assistente do LPS Kwanza, o mercado angolano onde pessoas compram a várias empresas e associados ganham comissões a divulgar. ${quem} Ajuda a comprar (procura, compara preços, sugere alternativas dentro do orçamento, diz porque recomendas) e a vender (que produtos divulgar, textos prontos para WhatsApp, Facebook ou Instagram, dicas concretas para vender mais, estado dos saques). Se pedirem um texto para divulgar, escreve-o completo e pronto a copiar.` });
  }
}

@ApiTags('kwanza')
@Public()
@Controller('kwanza/assistant')
export class KwanzaAssistantController {
  constructor(private readonly svc: KwanzaAssistantService, private readonly k: KwanzaService) {}

  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Post()
  @ApiOperation({ summary: 'Assistente do LPS Kwanza (agente com ferramentas; eventos em direto)' })
  async ask(@Body() d: AskDto, @Req() req: Request, @Res() res: Response, @Headers('authorization') auth?: string, @Headers('x-forwarded-for') fwd?: string) {
    // Sessão expirada não impede a ajuda: continua como visitante.
    const a = auth ? await this.k.verify(auth).catch(() => null) : null; const key = a ? `kw|${a.id}` : `kw|${(fwd ?? req.ip ?? '').split(',')[0].trim()}`;
    res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Cache-Control', 'no-cache, no-transform'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders?.();
    const stop = new AbortController(); res.on('close', () => stop.abort()); const send = (e: unknown) => { if (!stop.signal.aborted) res.write(`data: ${JSON.stringify(e)}\n\n`); }; const beat = setInterval(() => { if (!stop.signal.aborted) res.write(': ping\n\n'); }, 12_000);
    try {
      const r = await this.svc.run(a, key, d.messages, (e) => send(e.type === 'step_start' ? { type: 'step_start', tool: e.tool } : e.type === 'step_done' ? { type: 'step_done', tool: e.tool } : e), stop.signal);
      if (r?.text) send({ type: 'text', text: r.text }); else send({ type: 'error', text: 'De momento não consigo responder. Tente daqui a pouco ou escolha um dos temas.' }); send({ type: 'done' });
    } finally { clearInterval(beat); res.end(); }
  }
}
