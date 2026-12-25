import { Role, roleHasAtLeast } from '../rbac/roles.enum';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../prisma/prisma.service';
import { fiscalDoc, NET_LINES, NET_SALES } from '../common/net-sales';
import { AuditService } from '../audit/audit.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { IvaCode } from '@nexus/agt-xml';
import { PosRepository } from '../pos/pos.repository';
import { HrRepository } from '../hr/hr.repository';
import { AiConfigService } from './ai-config.service';
import { PANEL_SECTIONS, sectionByKey, canSee } from './system-knowledge';

/**
 * FERRAMENTAS do agente IA do gestor — operam sobre os dados REAIS da empresa
 * (schema do tenant) com regras de segurança duras:
 *   • LEITURA livre (vendas, lucros, stock, funcionários, anomalias…);
 *   • ESCRITA só por ferramentas whitelisted (preço, cliente, despesa,
 *     stock mínimo); eliminar/cessar só com confirmação do utilizador verificada no servidor — e TUDO fica na auditoria imutável;
 *   • SAÍDAS: planilhas XLSX, PDFs, imagens (Gemini), guias visuais e
 *     mensagens WhatsApp (Meta Cloud API ou links wa.me).
 */

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolFile { kind: 'xlsx' | 'pdf' | 'png'; name: string; base64: string; mime: string }
export interface ToolOutcome {
  /** secção do painel a abrir (ferramenta abrir_pagina) */
  navTo?: string;
  navLabel?: string;
  /** vídeo tutorial (Cloudflare R2) para ver no chat */
  videoUrl?: string;
  /** resumo textual para o modelo continuar a raciocinar */
  result: string;
  /** anexos para o frontend (ficheiros, imagens, guia, link whatsapp) */
  file?: ToolFile;
  imageBase64?: string;
  guideUrl?: string;
  waLink?: string;
  /** cartões e botões (assistentes do site, do Kwanza e da Loja) */
  cards?: { title: string; subtitle?: string; price?: string; oldPrice?: string; image?: string | null; url: string; badge?: string }[];
  links?: { label: string; url: string }[];
}

const GUIDES: Record<string, string> = {
  criar_conta: '/guides/criar-conta.png', login_caixa: '/guides/login-caixa.png',
  vender_caixa: '/guides/vender-caixa.png', criar_produto: '/guides/criar-produto.png',
  entrada_stock: '/guides/entrada-stock.png', folha_salarial: '/guides/folha-salarial.png',
  relatorios: '/guides/relatorios.png', loja_online: '/guides/loja-online.png',
};

const fmtKz = (n: number) => `${Math.round(n).toLocaleString('pt-PT')} Kz`;

/** Escapa os curingas do LIKE (% e _) num texto do utilizador. */
export function likeEsc(t: string): string { return t.replace(/[\\%_]/g, (c) => `\\${c}`); }

/** Resposta só afirmativa e curta («sim», «confirmo», «pode», «ok, avança»…). */
export function isPlainYes(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 40) return false;
  return /^(sim|confirmo|confirmado|pode|podes|pode sim|sim pode|sim podes|sim confirmo|sim por favor|pode avançar|ok pode)( por favor| obrigad[oa])?$/.test(t);
}

@Injectable()
export class AgentToolsService {
  private readonly logger = new Logger(AgentToolsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly integrations: IntegrationsService,
    private readonly aiCfg: AiConfigService,
    private readonly pos: PosRepository,
    private readonly hr: HrRepository,
  ) {}

  /** Definições (function-calling, formato OpenAI/Gemini). */
  /**
   * PAPEL MÍNIMO por ferramenta. Antes todas estavam disponíveis para qualquer
   * utilizador: um caixa pedia "muda o preço do X para 1 Kz" e a IA fazia; via os
   * salários de todos e o lucro da empresa. Escrita e dados sensíveis exigem
   * GERENTE (ou ADMIN); a verificação repete-se em `execute` (não só na lista).
   */
  private static readonly MIN_ROLE: Record<string, Role> = {
    resumo_vendas: Role.STORE_MANAGER, top_produtos: Role.STORE_MANAGER,
    desempenho_funcionarios: Role.STORE_MANAGER, detetar_anomalias: Role.STORE_MANAGER,
    stock_critico: Role.SHIFT_SUPERVISOR, lucro_resumo: Role.COMPANY_ADMIN, gastos_resumo: Role.STORE_MANAGER,
    listar_funcionarios: Role.COMPANY_ADMIN, listar_clientes: Role.STORE_MANAGER, mapa_iva: Role.STORE_MANAGER,
    atualizar_preco_produto: Role.STORE_MANAGER, criar_cliente: Role.CASHIER, criar_produto: Role.STORE_MANAGER,
    criar_despesa: Role.STORE_MANAGER, ajustar_stock_minimo: Role.STORE_MANAGER, enviar_whatsapp: Role.STORE_MANAGER,
    // Mesmo nível do menu do painel (App.tsx): o agente nunca mostra mais do que o utilizador veria no ecrã.
    procurar_produto: Role.CASHIER, encomendas_online: Role.SHIFT_SUPERVISOR, turnos_caixa: Role.SHIFT_SUPERVISOR,
    promocoes_ativas: Role.STORE_MANAGER, contas_receber: Role.REGIONAL_MANAGER, abrir_pagina: Role.ATTENDANT, video_tutorial: Role.ATTENDANT,
    // Mesmos papéis dos botões do painel (Produtos: gerente de loja; Funcionários: administrador).
    editar_produto: Role.STORE_MANAGER, eliminar_produto: Role.STORE_MANAGER,
    cessar_funcionario: Role.COMPANY_ADMIN, eliminar_funcionario: Role.COMPANY_ADMIN,
  };

  /** Ações que apagam/cortam acesso: só com confirmação explícita do utilizador (verificada no servidor). */
  static readonly DESTRUCTIVE = new Set(['eliminar_produto', 'cessar_funcionario', 'eliminar_funcionario']);
  /** Escritas simples (o modo de simulação não as executa). */
  static readonly WRITES = new Set(['criar_produto', 'criar_cliente', 'criar_despesa', 'atualizar_preco_produto', 'ajustar_stock_minimo', 'enviar_whatsapp', 'criar_imagem']);
  /** Pedidos de confirmação pendentes: utilizador+ferramenta → alvo e validade (10 min). */
  private readonly pending = new Map<string, { target: string; at: number; seq: number }>();
  /** Nº da mensagem do utilizador na conversa (a confirmação só vale na mensagem logo a seguir ao resumo). */
  private readonly turns = new Map<string, number>();
  /** Chamado uma vez por cada mensagem do utilizador (AgentService). */
  nextTurn(userId: string): number {
    const n = (this.turns.get(userId) ?? 0) + 1;
    this.turns.set(userId, n);
    if (this.turns.size > 5000) this.turns.clear();
    return n;
  }

  /** Pode este papel usar esta ferramenta? (desconhecido = só administrador) */
  allowed(name: string, role: string | undefined): boolean {
    const min = AgentToolsService.MIN_ROLE[name];
    if (min === undefined) return ['criar_planilha', 'criar_pdf', 'criar_imagem', 'mostrar_guia'].includes(name) || roleHasAtLeast(role as Role, Role.COMPANY_ADMIN);
    return roleHasAtLeast(role as Role, min);
  }

  /** Ferramentas oferecidas à IA para este papel. */
  defsFor(role: string | undefined): ToolDef[] {
    return this.defs().filter((d) => this.allowed(d.name, role));
  }

  defs(): ToolDef[] {
    const num = (d: string) => ({ type: 'number', description: d });
    const str = (d: string) => ({ type: 'string', description: d });
    return [
      { name: 'resumo_vendas', description: 'Resumo REAL de vendas do período: total, nº de documentos, ticket médio, IVA, por dia.', parameters: { type: 'object', properties: { dias: num('Nº de dias para trás (1-365). Default 7.') } } },
      { name: 'top_produtos', description: 'Produtos mais vendidos no período (quantidade e valor).', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 30.'), limite: num('Quantos produtos. Default 10.') } } },
      { name: 'desempenho_funcionarios', description: 'Desempenho REAL por operador: vendas, total, ticket médio, cancelamentos. Usa para encontrar os melhores e os fracos.', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 30.') } } },
      { name: 'detetar_anomalias', description: 'Auditoria anti-fraude: cancelamentos suspeitos por operador, vendas fora de horas (22h-06h), diferenças de fecho de caixa, stock negativo, ajustes de stock sem venda. Usa quando o gestor suspeitar de roubo, quebras ou erros de cálculo.', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 30.') } } },
      { name: 'stock_critico', description: 'Stock baixo/negativo e lotes a expirar.', parameters: { type: 'object', properties: {} } },
      { name: 'lucro_resumo', description: 'Lucro bruto/líquido REAL do período (vendas - custos - gastos).', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 30.') } } },
      { name: 'gastos_resumo', description: 'Gastos/despesas do período por categoria.', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 30.') } } },
      { name: 'listar_funcionarios', description: 'Lista funcionários (nome, função, telefone, salário).', parameters: { type: 'object', properties: {} } },
      { name: 'listar_clientes', description: 'Lista clientes registados (nome, telefone, email).', parameters: { type: 'object', properties: { limite: num('Default 30.') } } },
      { name: 'mapa_iva', description: 'Mapa de IVA do mês (base e imposto por taxa) — alinhado à AGT.', parameters: { type: 'object', properties: { ano: num('Ano (ex.: 2026)'), mes: num('Mês 1-12') } } },
      { name: 'procurar_produto', description: 'Procura produtos por nome, código ou código de barras: preço, stock total e por loja (o custo só para gerentes). Usa quando perguntarem «quanto custa», «há stock de», «onde está».', parameters: { type: 'object', properties: { texto: str('Nome, código ou código de barras') }, required: ['texto'] } },
      { name: 'encomendas_online', description: 'Encomendas da loja online / LPS Kwanza: pendentes, por estado, valores e clientes.', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 7.') } } },
      { name: 'turnos_caixa', description: 'Turnos de caixa: abertos agora e fechos recentes com diferenças (esperado vs contado), operador e loja.', parameters: { type: 'object', properties: { dias: num('Período em dias. Default 7.') } } },
      { name: 'promocoes_ativas', description: 'Promoções ativas agora (tipo, desconto, período).', parameters: { type: 'object', properties: {} } },
      { name: 'contas_receber', description: 'Conta corrente: dívidas dos clientes em aberto e vencidas.', parameters: { type: 'object', properties: {} } },
      { name: 'abrir_pagina', description: 'ABRE no painel a página certa para o utilizador (botão «Abrir»). Usa sempre que ensinares a fazer algo numa página, ou quando pedirem «leva-me a…».', parameters: { type: 'object', properties: { pagina: { type: 'string', enum: PANEL_SECTIONS.map((x) => x.key), description: 'Secção do painel' } }, required: ['pagina'] } },
      { name: 'video_tutorial', description: 'Mostra no chat o VÍDEO TUTORIAL oficial (como criar conta no LPS Kwanza) e a ligação para partilhar. Usa quando perguntarem como se registar/associar no LPS Kwanza ou pedirem um vídeo.', parameters: { type: 'object', properties: {} } },
      // ── escrita RESTRITA (eliminar só com confirmação; tudo auditado) ──
      { name: 'atualizar_preco_produto', description: 'ALTERA o preço de venda de um produto (não elimina nada; fica auditado). Confirma sempre com o gestor antes de usar.', parameters: { type: 'object', properties: { produto: str('Nome ou código do produto'), novo_preco: num('Novo preço de venda em Kz (sem IVA)') }, required: ['produto', 'novo_preco'] } },
      { name: 'criar_cliente', description: 'Cria um cliente novo (auditado).', parameters: { type: 'object', properties: { nome: str('Nome'), telefone: str('Telefone (opcional)'), email: str('Email (opcional)') }, required: ['nome'] } },
      { name: 'criar_produto', description: 'CRIA um produto novo no catálogo (gravado na base de dados, com stock inicial em todas as lojas, auditado; NUNCA elimina). Usa quando o gestor pedir para cadastrar/criar/adicionar um produto.', parameters: { type: 'object', properties: { nome: str('Nome do produto'), preco: num('Preço de venda em Kz (sem IVA)'), custo: num('Preço de custo em Kz (opcional)'), stock_inicial: num('Quantidade de stock inicial (opcional, default 0)'), codigo: str('Código/código de barras (opcional — gerado se faltar)'), iva: str("Código de IVA: NOR (14%), INT, RED, ISE (isento), OUT (não sujeito). Default = o padrão da empresa.") }, required: ['nome', 'preco'] } },
      { name: 'criar_despesa', description: 'Regista uma despesa/gasto (auditado).', parameters: { type: 'object', properties: { descricao: str('Descrição'), valor: num('Valor em Kz'), categoria: str('Categoria (opcional, ex.: RENDA, AGUA_LUZ, OUTROS)') }, required: ['descricao', 'valor'] } },
      { name: 'ajustar_stock_minimo', description: 'Define o stock mínimo de alerta de um produto (auditado).', parameters: { type: 'object', properties: { produto: str('Nome ou código'), minimo: num('Stock mínimo') }, required: ['produto', 'minimo'] } },
      { name: 'editar_produto', description: 'EDITA um produto existente: nome, preço de venda, preço de custo, descrição, visibilidade na loja online ou ativo/inativo (auditado). Indica só os campos a mudar.', parameters: { type: 'object', properties: { produto: str('Nome exato, código ou código de barras do produto'), nome: str('Novo nome (opcional)'), preco: num('Novo preço de venda em Kz sem IVA (opcional)'), custo: num('Novo preço de custo em Kz (opcional)'), descricao: str('Nova descrição (opcional)'), mostrar_online: { type: 'boolean', description: 'Mostrar na loja online (opcional)' }, ativo: { type: 'boolean', description: 'Ativo no caixa e no catálogo (opcional)' } }, required: ['produto'] } },
      { name: 'eliminar_produto', description: 'ELIMINA um produto (sem vendas = apagado; com vendas = desativado para manter o histórico fiscal). DESTRUTIVO: chama primeiro com confirmado=false para obter o resumo, pergunta ao utilizador e só chama com confirmado=true depois de ele responder «sim».', parameters: { type: 'object', properties: { produto: str('Nome exato, código ou código de barras'), confirmado: { type: 'boolean', description: 'true só depois de o utilizador confirmar' } }, required: ['produto', 'confirmado'] } },
      { name: 'cessar_funcionario', description: 'CESSA o contrato de um funcionário e tira-lhe o acesso (painel e PIN da Caixa). DESTRUTIVO: primeiro confirmado=false, pergunta, depois confirmado=true.', parameters: { type: 'object', properties: { funcionario: str('Nome completo ou nº (F-001)'), confirmado: { type: 'boolean', description: 'true só depois de o utilizador confirmar' } }, required: ['funcionario', 'confirmado'] } },
      { name: 'eliminar_funcionario', description: 'ELIMINA a ficha de um funcionário (com histórico de salários fica só cessado) e tira-lhe o acesso. DESTRUTIVO: primeiro confirmado=false, pergunta, depois confirmado=true.', parameters: { type: 'object', properties: { funcionario: str('Nome completo ou nº (F-001)'), confirmado: { type: 'boolean', description: 'true só depois de o utilizador confirmar' } }, required: ['funcionario', 'confirmado'] } },
      // ── saídas ──
      { name: 'criar_planilha', description: 'Cria uma planilha Excel (.xlsx) para o gestor descarregar. Usa dados REAIS obtidos antes com outras ferramentas.', parameters: { type: 'object', properties: { titulo: str('Nome do ficheiro'), colunas: { type: 'array', items: { type: 'string' }, description: 'Cabeçalhos' }, linhas: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Linhas (arrays de células)' } }, required: ['titulo', 'colunas', 'linhas'] } },
      { name: 'criar_pdf', description: 'Cria um PDF profissional (relatório/carta) para descarregar.', parameters: { type: 'object', properties: { titulo: str('Título'), paragrafos: { type: 'array', items: { type: 'string' }, description: 'Parágrafos do documento' }, tabela_colunas: { type: 'array', items: { type: 'string' }, description: 'Cabeçalhos da tabela (opcional)' }, tabela_linhas: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Linhas da tabela (opcional)' } }, required: ['titulo', 'paragrafos'] } },
      { name: 'criar_imagem', description: 'Gera uma imagem com IA (ex.: cartaz de promoção, logótipo de campanha).', parameters: { type: 'object', properties: { descricao: str('Descrição detalhada da imagem') }, required: ['descricao'] } },
      { name: 'mostrar_guia', description: 'Mostra um screenshot REAL do sistema com marcações que ensina um fluxo.', parameters: { type: 'object', properties: { nome: { type: 'string', enum: Object.keys(GUIDES), description: 'Qual guia' } }, required: ['nome'] } },
      { name: 'enviar_whatsapp', description: 'Envia (ou prepara) uma mensagem WhatsApp para um funcionário, cliente ou número. Com a integração Meta configurada envia DIRETO; senão devolve um link wa.me pronto.', parameters: { type: 'object', properties: { para: str('Nome do funcionário/cliente OU número com indicativo (ex.: 2449xxxxxxx)'), mensagem: str('Texto da mensagem') }, required: ['para', 'mensagem'] } },
    ];
  }

  /** Executa uma ferramenta no schema do tenant (as destrutivas passam pelo portão de confirmação). */
  async execute(schema: string, actor: { id: string; email: string; storeId?: string | null; role?: string; lastUserText?: string; seq?: number; dryRun?: boolean }, name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (!this.allowed(name, actor.role)) {
      return { result: 'Sem permissão: esta ação exige um gestor ou o administrador da empresa. Explica isto ao utilizador.' };
    }
    const days = Math.min(365, Math.max(1, Number(args?.dias ?? 0) || 0));
    // Modo de simulação (exame da IA): as escritas não gravam nada, só descrevem o que fariam.
    if (actor.dryRun && AgentToolsService.WRITES.has(name)) {
      return { result: `[simulação] ${name} executaria com ${JSON.stringify(args).slice(0, 300)}. ✅` };
    }
    try {
      switch (name) {
        case 'resumo_vendas': return await this.resumoVendas(schema, days || 7);
        case 'top_produtos': return await this.topProdutos(schema, days || 30, Number(args?.limite) || 10);
        case 'desempenho_funcionarios': return await this.desempenho(schema, days || 30);
        case 'detetar_anomalias': return await this.anomalias(schema, days || 30);
        case 'stock_critico': return await this.stockCritico(schema);
        case 'lucro_resumo': return await this.lucro(schema, days || 30);
        case 'gastos_resumo': return await this.gastos(schema, days || 30);
        case 'listar_funcionarios': return await this.funcionarios(schema);
        case 'listar_clientes': return await this.clientes(schema, Number(args?.limite) || 30);
        case 'mapa_iva': return await this.mapaIva(schema, Number(args?.ano), Number(args?.mes));
        case 'atualizar_preco_produto': return await this.atualizarPreco(schema, actor, String(args?.produto ?? ''), Number(args?.novo_preco));
        case 'criar_cliente': return await this.criarCliente(schema, actor, args);
        case 'criar_produto': return await this.criarProduto(schema, actor, args);
        case 'criar_despesa': return await this.criarDespesa(schema, actor, args);
        case 'ajustar_stock_minimo': return await this.ajustarMinimo(schema, actor, String(args?.produto ?? ''), Number(args?.minimo));
        case 'criar_planilha': return this.planilha(args);
        case 'criar_pdf': return await this.pdf(args);
        case 'criar_imagem': return await this.imagem(String(args?.descricao ?? ''));
        case 'mostrar_guia': {
          const g = GUIDES[String(args?.nome ?? '')];
          return g ? { result: `Guia visual anexado (${args?.nome}).`, guideUrl: g } : { result: 'Guia desconhecido.' };
        }
        case 'procurar_produto': return await this.procurarProduto(schema, String(args?.texto ?? ''), roleHasAtLeast(actor.role as Role, Role.STORE_MANAGER));
        case 'encomendas_online': return await this.encomendas(schema, days || 7);
        // Gerente de loja e abaixo: só a SUA loja (como no painel); regional/administrador: todas.
        case 'turnos_caixa': {
          const all = roleHasAtLeast(actor.role as Role, Role.REGIONAL_MANAGER);
          if (!all && !actor.storeId) return { result: 'Este utilizador não tem loja atribuída: só o gerente regional ou o administrador vê os turnos de todas as lojas.' };
          return await this.turnos(schema, days || 7, all ? null : actor.storeId ?? null);
        }
        case 'promocoes_ativas': return await this.promocoes(schema);
        case 'contas_receber': return await this.receber(schema);
        case 'video_tutorial': {
          const ad = await this.prisma.kwanzaPlatformAd.findFirst({ where: { slot: 'VIDEO', active: true, NOT: { videoUrl: '' } }, orderBy: { sortOrder: 'asc' }, select: { title: true, videoUrl: true } });
          return ad ? { result: `Vídeo «${ad.title}» mostrado no chat. Ligação para partilhar: https://loja.lpsvendas.com.de/kwanza#/tutorial`, videoUrl: ad.videoUrl } : { result: 'Ainda não há vídeo tutorial publicado. Explica os passos por texto.' };
        }
        case 'abrir_pagina': {
          const sec = sectionByKey(String(args?.pagina ?? ''));
          if (!sec) return { result: 'Página desconhecida.' };
          if (!canSee(actor.role, sec)) return { result: `Sem acesso: «${sec.path}» não está disponível para este utilizador. Explica quem pode (administrador/gerente).` };
          return { result: `Botão «Abrir ${sec.path}» mostrado ao utilizador.`, navTo: sec.key, navLabel: sec.path };
        }
        case 'enviar_whatsapp': return await this.whatsapp(schema, actor, String(args?.para ?? ''), String(args?.mensagem ?? ''));
        case 'editar_produto': return await this.editarProduto(schema, actor, args);
        case 'eliminar_produto': return await this.eliminarProduto(schema, actor, String(args?.produto ?? ''), args?.confirmado === true);
        case 'cessar_funcionario': return await this.funcionarioAcao(schema, actor, 'cessar', String(args?.funcionario ?? ''), args?.confirmado === true);
        case 'eliminar_funcionario': return await this.funcionarioAcao(schema, actor, 'eliminar', String(args?.funcionario ?? ''), args?.confirmado === true);
        default: return { result: `Ferramenta desconhecida: ${name}` };
      }
    } catch (e) {
      this.logger.warn(`tool ${name} falhou: ${(e as Error).message}`);
      return { result: `A ferramenta ${name} falhou: ${(e as Error).message?.slice(0, 200)}` };
    }
  }

  // ── leitura ─────────────────────────────────────────────────
  private q<T>(schema: string, sql: Prisma.Sql): Promise<T[]> {
    return this.prisma.runInTenant(schema, (tx) => tx.$queryRaw<T[]>(sql));
  }

  private async resumoVendas(schema: string, dias: number): Promise<ToolOutcome> {
    const tot = await this.q<{ n: number; total: number; iva: number }>(schema, Prisma.sql`
      SELECT COALESCE(SUM(sale),0)::int AS n, COALESCE(SUM(gross),0)::float AS total, COALESCE(SUM(iva),0)::float AS iva
      FROM ${NET_SALES} s WHERE system_entry_date > now() - (${dias} || ' days')::interval`);
    const porDia = await this.q<{ dia: string; total: number; n: number }>(schema, Prisma.sql`
      SELECT to_char(system_entry_date::date,'YYYY-MM-DD') AS dia, COALESCE(SUM(gross),0)::float AS total, COALESCE(SUM(sale),0)::int AS n
      FROM ${NET_SALES} s WHERE system_entry_date > now() - (${dias} || ' days')::interval
      GROUP BY 1 ORDER BY 1`);
    const t = tot[0];
    const ticket = t.n ? t.total / t.n : 0;
    return { result: `Vendas (${dias} dias): ${fmtKz(t.total)} em ${t.n} documentos (ticket médio ${fmtKz(ticket)}; IVA ${fmtKz(t.iva)}). Por dia: ${porDia.map((d) => `${d.dia}=${fmtKz(d.total)}(${d.n})`).join(', ') || 'sem vendas'}` };
  }

  private async topProdutos(schema: string, dias: number, limite: number): Promise<ToolOutcome> {
    const rows = await this.q<{ description: string; qty: number; total: number }>(schema, Prisma.sql`
      SELECT description, SUM(qty)::float AS qty, SUM(gross)::float AS total
      FROM ${NET_LINES} l WHERE system_entry_date > now() - (${dias} || ' days')::interval
      GROUP BY description HAVING SUM(qty) > 0 ORDER BY total DESC LIMIT ${Math.min(50, limite)}`);
    return { result: rows.length ? `Top produtos (${dias}d): ` + rows.map((r, i) => `${i + 1}. ${r.description}: ${r.qty} un, ${fmtKz(r.total)}`).join(' · ') : 'Sem vendas no período.' };
  }

  private async desempenho(schema: string, dias: number): Promise<ToolOutcome> {
    const rows = await this.q<{ cashier_name: string; n: number; total: number; canc: number }>(schema, Prisma.sql`
      SELECT COALESCE(u.name,'(sem nome)') AS cashier_name, SUM(i.sale)::int AS n, SUM(i.gross)::float AS total, SUM(i.canc)::int AS canc
      FROM (SELECT cashier_id, sale, gross, 0 AS canc, system_entry_date FROM ${NET_SALES} v
            UNION ALL SELECT cashier_id, 0, 0, 1, system_entry_date FROM invoices WHERE status = 'A' AND doc_type IN ('FT','FS')) i
      LEFT JOIN users u ON u.id = i.cashier_id
      WHERE i.system_entry_date > now() - (${dias} || ' days')::interval
      GROUP BY u.name ORDER BY total DESC`);
    return { result: rows.length ? `Desempenho por operador (${dias}d): ` + rows.map((r) => `${r.cashier_name}: ${fmtKz(r.total)} em ${r.n} vendas${r.canc ? `, ${r.canc} canceladas` : ''}`).join(' · ') : 'Sem atividade no período.' };
  }

  private async anomalias(schema: string, dias: number): Promise<ToolOutcome> {
    const findings: string[] = [];
    // 1. cancelamentos por operador (rácio alto = indício)
    const canc = await this.q<{ cashier_name: string; canc: number; tot: number }>(schema, Prisma.sql`
      SELECT COALESCE(u.name,'?') AS cashier_name, COUNT(*) FILTER (WHERE i.status='A')::int AS canc, COUNT(*)::int AS tot
      FROM invoices i LEFT JOIN users u ON u.id = i.cashier_id
      WHERE i.doc_type IN ('FT','FS','FR') AND i.system_entry_date > now() - (${dias} || ' days')::interval
      GROUP BY u.name HAVING COUNT(*) FILTER (WHERE i.status='A') > 0`);
    for (const c of canc) {
      const pct = Math.round((c.canc / Math.max(1, c.tot)) * 100);
      if (pct >= 15 || c.canc >= 5) findings.push(`⚠️ ${c.cashier_name}: ${c.canc} cancelamentos em ${c.tot} docs (${pct}%) — rever os motivos um a um`);
    }
    // 2. vendas fora de horas (22h-06h)
    const noturnas = await this.q<{ n: number; total: number }>(schema, Prisma.sql`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(gross_total),0)::float AS total FROM invoices
      WHERE status='N' AND doc_type IN ('FT','FS') AND system_entry_date > now() - (${dias} || ' days')::interval
        AND (EXTRACT(hour FROM system_entry_date) >= 22 OR EXTRACT(hour FROM system_entry_date) < 6)`);
    if (noturnas[0]?.n > 0) findings.push(`🌙 ${noturnas[0].n} vendas fora de horas (22h-06h) no valor de ${fmtKz(noturnas[0].total)} — confirma se a loja opera nesse horário`);
    // 3. diferenças de fecho de caixa
    const fechos = await this.q<{ opened_by_name: string; diff: number; closed_at: Date }>(schema, Prisma.sql`
      SELECT COALESCE(opened_by_name,'?') AS opened_by_name, (counted_cash - expected_cash)::float AS diff, closed_at
      FROM cash_sessions WHERE closed_at IS NOT NULL AND closed_at > now() - (${dias} || ' days')::interval
        AND counted_cash IS NOT NULL AND ABS(counted_cash - expected_cash) > 100`).catch(() => []);
    for (const f of fechos) findings.push(`💰 Fecho de ${f.opened_by_name} em ${new Date(f.closed_at).toLocaleDateString('pt-PT')}: diferença de ${fmtKz(f.diff)} entre contado e esperado`);
    // 4. stock negativo
    const neg = await this.q<{ name: string; stock_qty: number }>(schema, Prisma.sql`
      SELECT name, stock_qty::float FROM products WHERE is_active = TRUE AND stock_qty < 0 LIMIT 10`);
    for (const n of neg) findings.push(`📦 ${n.name} com stock NEGATIVO (${n.stock_qty}) — vendas sem entrada de stock registada`);
    // 5. saídas de stock manuais (ajustes) sem venda associada
    const ajustes = await this.q<{ n: number }>(schema, Prisma.sql`
      SELECT COUNT(*)::int AS n FROM stock_movements
      WHERE type='OUT' AND (reference IS NULL OR reference NOT ILIKE '%FT%' AND reference NOT ILIKE '%FS%' AND reference NOT ILIKE '%FR%' AND reference NOT ILIKE 'Venda%')
        AND created_at > now() - (${dias} || ' days')::interval`).catch(() => [{ n: 0 }]);
    if (ajustes[0]?.n > 3) findings.push(`📤 ${ajustes[0].n} saídas de stock manuais sem venda associada — confirmar justificativos (transferências/baixas)`);
    return { result: findings.length ? `ANÁLISE ANTI-FRAUDE (${dias} dias) — ${findings.length} indício(s):\n` + findings.join('\n') : `Sem indícios de fraude/quebras nos últimos ${dias} dias: cancelamentos normais, fechos de caixa certos, sem stock negativo nem vendas fora de horas. ✅` };
  }

  private async procurarProduto(schema: string, texto: string, verCusto: boolean): Promise<ToolOutcome> {
    const t = texto.trim().slice(0, 80);
    if (!t) return { result: 'Indica o nome, código ou código de barras.' };
    const rows = await this.q<{ id: string; name: string; code: string | null; unit_price: number; cost_price: number | null; stock: number; lojas: string | null }>(schema, Prisma.sql`
      SELECT p.id, p.name, p.code, p.unit_price::float, p.cost_price::float,
             COALESCE((SELECT SUM(si.quantity) FROM stock_items si WHERE si.product_id = p.id), p.stock_qty, 0)::float AS stock,
             (SELECT string_agg(s.name || ': ' || si.quantity::float, ', ') FROM stock_items si JOIN stores s ON s.id = si.warehouse_id WHERE si.product_id = p.id) AS lojas
      FROM products p
      WHERE p.is_active = TRUE AND (p.code = ${t} OR p.barcode = ${t} OR p.name ILIKE ${'%' + t + '%'})
      ORDER BY (LOWER(p.name) = LOWER(${t})) DESC, p.name LIMIT 8`);
    if (!rows.length) return { result: `Nenhum produto ativo encontrado para «${t}».` };
    return { result: 'PRODUTOS:\n' + rows.map((r) => `• ${r.name}${r.code ? ` [${r.code}]` : ''} — ${fmtKz(r.unit_price)}${verCusto && r.cost_price ? ` (custo ${fmtKz(r.cost_price)})` : ''} · stock ${r.stock}${r.lojas ? ` (${r.lojas})` : ''}`).join('\n') };
  }

  private async encomendas(schema: string, dias: number): Promise<ToolOutcome> {
    const by = await this.q<{ status: string; n: number; total: number }>(schema, Prisma.sql`
      SELECT status, COUNT(*)::int AS n, COALESCE(SUM(gross_total),0)::float AS total FROM web_orders
      WHERE created_at > now() - (${dias} || ' days')::interval GROUP BY status ORDER BY n DESC`);
    const last = await this.q<{ order_number: string; customer_name: string | null; status: string; gross_total: number; created_at: Date }>(schema, Prisma.sql`
      SELECT order_number, customer_name, status, gross_total::float, created_at FROM web_orders
      WHERE created_at > now() - (${dias} || ' days')::interval ORDER BY created_at DESC LIMIT 8`);
    if (!by.length) return { result: `Sem encomendas online nos últimos ${dias} dias.` };
    return { result: `ENCOMENDAS (${dias} dias) por estado: ` + by.map((b) => `${b.status}: ${b.n} (${fmtKz(b.total)})`).join(' · ') + '\nÚltimas: ' + last.map((l) => `${l.order_number} ${l.customer_name ?? ''} ${l.status} ${fmtKz(l.gross_total)} (${new Date(l.created_at).toLocaleString('pt-PT')})`).join(' | ') };
  }

  private async turnos(schema: string, dias: number, storeId: string | null): Promise<ToolOutcome> {
    const only = storeId ? Prisma.sql`AND c.store_id = ${storeId}::uuid` : Prisma.empty;
    const open = await this.q<{ register_code: string | null; opened_by_name: string | null; opened_at: Date; store: string | null }>(schema, Prisma.sql`
      SELECT c.register_code, c.opened_by_name, c.opened_at, s.name AS store FROM cash_sessions c LEFT JOIN stores s ON s.id = c.store_id
      WHERE c.closed_at IS NULL ${only} ORDER BY c.opened_at DESC LIMIT 10`);
    const closed = await this.q<{ opened_by_name: string | null; closed_at: Date; expected_cash: number | null; counted_cash: number | null; difference: number | null; total_sales: number | null; store: string | null }>(schema, Prisma.sql`
      SELECT c.opened_by_name, c.closed_at, c.expected_cash::float, c.counted_cash::float, c.difference::float, c.total_sales::float, s.name AS store
      FROM cash_sessions c LEFT JOIN stores s ON s.id = c.store_id
      WHERE c.closed_at > now() - (${dias} || ' days')::interval ${only} ORDER BY ABS(COALESCE(c.difference,0)) DESC, c.closed_at DESC LIMIT 10`);
    const parts = [`Caixas ABERTOS agora: ${open.length ? open.map((o) => `${o.register_code ?? 'caixa'} (${o.store ?? '—'}) por ${o.opened_by_name ?? '—'} desde ${new Date(o.opened_at).toLocaleString('pt-PT')}`).join(' · ') : 'nenhum'}`];
    if (closed.length) parts.push(`Fechos (${dias} dias, maiores diferenças primeiro): ` + closed.map((c) => `${c.opened_by_name ?? '—'} ${c.store ?? ''} ${new Date(c.closed_at).toLocaleDateString('pt-PT')}: vendas ${fmtKz(c.total_sales ?? 0)}, esperado ${fmtKz(c.expected_cash ?? 0)}, contado ${fmtKz(c.counted_cash ?? 0)}, diferença ${fmtKz(c.difference ?? 0)}`).join(' | '));
    return { result: parts.join('\n') };
  }

  private async promocoes(schema: string): Promise<ToolOutcome> {
    const rows = await this.q<{ name: string; type: string; percent: number | null; amount: number | null; ends_at: Date | null }>(schema, Prisma.sql`
      SELECT name, type, percent::float, amount::float, ends_at FROM promotions
      WHERE is_active = TRUE AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at >= now()) ORDER BY priority DESC NULLS LAST, name LIMIT 20`);
    return { result: rows.length ? 'PROMOÇÕES ATIVAS: ' + rows.map((r) => `${r.name} (${r.type}${r.percent ? ` ${r.percent}%` : ''}${r.amount ? ` ${fmtKz(r.amount)}` : ''}${r.ends_at ? ` até ${new Date(r.ends_at).toLocaleDateString('pt-PT')}` : ''})`).join(' · ') : 'Não há promoções ativas agora.' };
  }

  private async receber(schema: string): Promise<ToolOutcome> {
    const rows = await this.q<{ customer_name: string | null; due: number; vencido: boolean; due_date: Date | null }>(schema, Prisma.sql`
      SELECT customer_name, (original_amount - COALESCE(paid_amount,0))::float AS due, (due_date IS NOT NULL AND due_date < now()) AS vencido, due_date
      FROM receivables WHERE (original_amount - COALESCE(paid_amount,0)) > 0 ORDER BY vencido DESC, due DESC LIMIT 15`);
    if (!rows.length) return { result: 'Sem dívidas de clientes em aberto. ✅' };
    const [tot] = await this.q<{ total: number; n: number }>(schema, Prisma.sql`
      SELECT COALESCE(SUM(original_amount - COALESCE(paid_amount,0)),0)::float AS total, COUNT(*)::int AS n
      FROM receivables WHERE (original_amount - COALESCE(paid_amount,0)) > 0`);
    return { result: `CONTA CORRENTE: total em dívida ${fmtKz(tot?.total ?? 0)} (${tot?.n ?? rows.length} documentos). Maiores ${rows.length}: ` + rows.map((r) => `${r.customer_name ?? '—'} ${fmtKz(r.due)}${r.vencido ? ' VENCIDA' : ''}${r.due_date ? ` (venc. ${new Date(r.due_date).toLocaleDateString('pt-PT')})` : ''}`).join(' · ') };
  }

  private async stockCritico(schema: string): Promise<ToolOutcome> {
    const low = await this.q<{ name: string; quantity: number; min_qty: number; store: string }>(schema, Prisma.sql`
      SELECT p.name, si.quantity::float, COALESCE(si.min_qty,0)::float AS min_qty, s.name AS store
      FROM stock_items si JOIN products p ON p.id = si.product_id JOIN stores s ON s.id = si.warehouse_id
      WHERE p.is_active = TRUE AND si.min_qty IS NOT NULL AND si.quantity <= si.min_qty ORDER BY si.quantity LIMIT 15`).catch(() => []);
    const exp = await this.q<{ name: string; expiry_date: Date; quantity: number }>(schema, Prisma.sql`
      SELECT p.name, b.expiry_date, b.quantity::float FROM product_batches b JOIN products p ON p.id = b.product_id
      WHERE b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date < now() + interval '60 days' ORDER BY b.expiry_date LIMIT 10`).catch(() => []);
    const parts: string[] = [];
    if (low.length) parts.push('Stock no mínimo/abaixo: ' + low.map((l) => `${l.name} (${l.quantity} ≤ min ${l.min_qty}, ${l.store})`).join(' · '));
    if (exp.length) parts.push('Validade <60 dias: ' + exp.map((e) => `${e.name} (${e.quantity} un até ${new Date(e.expiry_date).toLocaleDateString('pt-PT')})`).join(' · '));
    return { result: parts.join('\n') || 'Sem alertas de stock: níveis acima do mínimo e sem validades próximas. ✅' };
  }

  private async lucro(schema: string, dias: number): Promise<ToolOutcome> {
    // Sem IVA (não é da loja) e sem o que foi devolvido, como em «Lucros».
    const v = await this.q<{ receita: number; custo: number }>(schema, Prisma.sql`
      SELECT COALESCE(SUM(net),0)::float AS receita, COALESCE(SUM(cost),0)::float AS custo
      FROM ${NET_LINES} l WHERE system_entry_date > now() - (${dias} || ' days')::interval`);
    const g = await this.q<{ gastos: number }>(schema, Prisma.sql`
      SELECT COALESCE(SUM(amount),0)::float AS gastos FROM expenses WHERE expense_date > now() - (${dias} || ' days')::interval`).catch(() => [{ gastos: 0 }]);
    const bruto = v[0].receita - v[0].custo;
    const liquido = bruto - g[0].gastos;
    return { result: `Lucro (${dias}d): receita sem IVA ${fmtKz(v[0].receita)} − custo mercadoria ${fmtKz(v[0].custo)} = bruto ${fmtKz(bruto)}; − gastos ${fmtKz(g[0].gastos)} = LÍQUIDO ${fmtKz(liquido)} (margem ${v[0].receita ? Math.round((liquido / v[0].receita) * 100) : 0}%).` };
  }

  private async gastos(schema: string, dias: number): Promise<ToolOutcome> {
    const rows = await this.q<{ category: string; total: number; n: number }>(schema, Prisma.sql`
      SELECT COALESCE(category,'OUTROS') AS category, COALESCE(SUM(amount),0)::float AS total, COUNT(*)::int AS n
      FROM expenses WHERE expense_date > now() - (${dias} || ' days')::interval GROUP BY 1 ORDER BY total DESC`).catch(() => []);
    return { result: rows.length ? `Gastos (${dias}d): ` + rows.map((r) => `${r.category}: ${fmtKz(r.total)} (${r.n})`).join(' · ') : 'Sem gastos registados no período.' };
  }

  private async funcionarios(schema: string): Promise<ToolOutcome> {
    const rows = await this.q<{ full_name: string; role_title: string; phone: string; base_salary: number }>(schema, Prisma.sql`
      SELECT e.full_name, COALESCE(e.position,'') AS role_title, COALESCE(u.phone,'') AS phone, COALESCE(e.base_salary,0)::float AS base_salary
      FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.status = 'ACTIVE' ORDER BY e.full_name LIMIT 200`).catch(() => []);
    return { result: rows.length ? 'Funcionários: ' + rows.map((r) => `${r.full_name}${r.role_title ? ` (${r.role_title})` : ''}${r.phone ? ` tel ${r.phone}` : ''}${r.base_salary ? ` salário ${fmtKz(r.base_salary)}` : ''}`).join(' · ') : 'Sem funcionários registados.' };
  }

  private async clientes(schema: string, limite: number): Promise<ToolOutcome> {
    const rows = await this.q<{ name: string; phone: string; email: string }>(schema, Prisma.sql`
      SELECT name, COALESCE(phone,'') AS phone, COALESCE(email,'') AS email FROM customers
      WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY name LIMIT ${Math.min(100, limite)}`);
    return { result: rows.length ? `Clientes (${rows.length}): ` + rows.map((r) => `${r.name}${r.phone ? ` tel ${r.phone}` : ''}${r.email ? ` ${r.email}` : ''}`).join(' · ') : 'Sem clientes registados.' };
  }

  private async mapaIva(schema: string, ano?: number, mes?: number): Promise<ToolOutcome> {
    const now = new Date();
    const y = ano && ano > 2000 ? ano : now.getFullYear();
    const m = mes && mes >= 1 && mes <= 12 ? mes : now.getMonth() + 1;
    const rows = await this.q<{ iva_code: string; base: number; iva: number }>(schema, Prisma.sql`
      SELECT ii.iva_code, COALESCE(SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.net_amount ELSE ii.net_amount END),0)::float AS base,
             COALESCE(SUM(CASE WHEN i.doc_type = 'NC' THEN -ii.iva_amount ELSE ii.iva_amount END),0)::float AS iva
      FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
      WHERE ${fiscalDoc('i')} AND i.doc_type IN ('FT','FS','FR','ND','NC') AND EXTRACT(year FROM i.invoice_date)=${y} AND EXTRACT(month FROM i.invoice_date)=${m}
      GROUP BY 1 ORDER BY 1`);
    return { result: rows.length ? `Mapa de IVA ${String(m).padStart(2, '0')}/${y}: ` + rows.map((r) => `${r.iva_code}: base ${fmtKz(r.base)}, IVA ${fmtKz(r.iva)}`).join(' · ') : `Sem documentos em ${String(m).padStart(2, '0')}/${y}.` };
  }

  // ── escrita restrita (auditada) ──────────────
  private async findProduct(schema: string, ident: string): Promise<{ id: string; name: string; unit_price: number } | null> {
    const rows = await this.q<{ id: string; name: string; unit_price: number }>(schema, Prisma.sql`
      SELECT id, name, unit_price::float FROM products
      WHERE is_active = TRUE AND (code = ${ident} OR barcode = ${ident} OR LOWER(name) = LOWER(${ident}) OR name ILIKE ${'%' + ident + '%'})
      ORDER BY (LOWER(name) = LOWER(${ident})) DESC LIMIT 2`);
    return rows.length === 1 ? rows[0] : rows.length > 1 && rows[0].name.toLowerCase() === ident.toLowerCase() ? rows[0] : rows[0] ?? null;
  }

  /** Produto inequívoco (para editar/eliminar): código, código de barras ou nome exato; ou um único resultado parecido. */
  private async resolveProduct(schema: string, ident: string, exactOnly = false): Promise<{ one?: { id: string; name: string; unit_price: number; is_active: boolean }; many?: string[] }> {
    const t = ident.trim();
    if (!t) return {};
    type R = { id: string; name: string; unit_price: number; is_active: boolean; code: string };
    const exact = await this.q<R>(schema, Prisma.sql`
      SELECT id, name, unit_price::float, is_active, code FROM products
      WHERE code = ${t} OR barcode = ${t} OR LOWER(btrim(name)) = LOWER(${t}) ORDER BY is_active DESC LIMIT 3`);
    if (exact.length === 1) return { one: exact[0] };
    if (exact.length > 1) return { many: exact.map((r) => `${r.name} (código ${r.code})`) };
    const like = await this.q<R>(schema, Prisma.sql`
      SELECT id, name, unit_price::float, is_active, code FROM products WHERE name ILIKE ${'%' + likeEsc(t) + '%'} ESCAPE '\\' ORDER BY is_active DESC, name LIMIT 6`);
    // Para eliminar só vale o nome exato/código: um «parecido» é sempre devolvido como sugestão.
    if (like.length === 1 && !exactOnly) return { one: like[0] };
    return like.length ? { many: like.map((r) => `${r.name} (código ${r.code})`) } : {};
  }

  /** Funcionário inequívoco (nº ou nome exato; ou um único parecido). */
  private async resolveEmployee(schema: string, ident: string, exactOnly = false): Promise<{ one?: { id: string; full_name: string; employee_number: string; status: string }; many?: string[] }> {
    const t = ident.trim();
    if (!t) return {};
    type R = { id: string; full_name: string; employee_number: string; status: string };
    const exact = await this.q<R>(schema, Prisma.sql`
      SELECT id, full_name, employee_number, status FROM employees WHERE employee_number = ${t} OR LOWER(btrim(full_name)) = LOWER(${t}) LIMIT 3`);
    if (exact.length === 1) return { one: exact[0] };
    if (exact.length > 1) return { many: exact.map((r) => `${r.full_name} (${r.employee_number})`) };
    const like = await this.q<R>(schema, Prisma.sql`SELECT id, full_name, employee_number, status FROM employees WHERE full_name ILIKE ${'%' + likeEsc(t) + '%'} ESCAPE '\\' ORDER BY full_name LIMIT 6`);
    if (like.length === 1 && !exactOnly) return { one: like[0] };
    return like.length ? { many: like.map((r) => `${r.full_name} (${r.employee_number})`) } : {};
  }

  /**
   * Portão das ações destrutivas: a 1.ª chamada (confirmado=false) só regista o pedido e devolve
   * o resumo; a execução exige confirmado=true, o MESMO alvo pedido há menos de 10 min e uma
   * resposta afirmativa do utilizador na última mensagem (não basta a IA dizer que confirmou).
   */
  private confirmGate(actor: { id: string; lastUserText?: string; seq?: number }, tool: string, target: string, confirmed: boolean, summary: string): ToolOutcome | null {
    const key = `${actor.id}|${tool}`;
    const p = this.pending.get(key);
    // A confirmação tem de ser uma mensagem NOVA do utilizador (outro turno, depois de ver o resumo),
    // curta e só afirmativa — «sim, elimina o X e o Y» no próprio pedido não conta.
    const yes = isPlainYes(actor.lastUserText ?? '');
    const seq = actor.seq ?? -1;
    // Só a mensagem IMEDIATAMENTE a seguir ao resumo confirma (um «sim» a outra pergunta não conta).
    if (confirmed && p && p.target === target && seq >= 0 && seq === p.seq + 1 && Date.now() - p.at < 10 * 60_000 && yes) {
      this.pending.delete(key);
      return null;
    }
    this.pending.set(key, { target, at: Date.now(), seq });
    if (this.pending.size > 2000) this.pending.clear();
    return { result: `CONFIRMAÇÃO NECESSÁRIA — ${summary} Pergunta ao utilizador se confirma (sim/não) e NÃO digas que já foi feito.` };
  }

  private async editarProduto(schema: string, actor: { id: string; email: string; dryRun?: boolean }, args: Record<string, unknown>): Promise<ToolOutcome> {
    // Mexer em preço/custo mexe em dinheiro: só com o nome exato ou o código (um «parecido» vira sugestão).
    const r = await this.resolveProduct(schema, String(args?.produto ?? ''), true);
    if (r.many) return { result: `Indica o nome exato ou o código. Encontrei: ${r.many.join(' · ')}. Nada alterado.` };
    if (!r.one) return { result: `Produto «${String(args?.produto ?? '')}» não encontrado. Nada alterado.` };
    const p = r.one;
    const ch: Record<string, unknown> = {};
    const nome = String(args?.nome ?? '').trim();
    if (nome) ch.name = nome.slice(0, 200);
    if (args?.preco !== undefined) { const v = Number(args.preco); if (!Number.isFinite(v) || v <= 0) return { result: 'Preço inválido (tem de ser maior que 0). Nada alterado.' }; ch.unitPrice = v; }
    if (args?.custo !== undefined) { const v = Number(args.custo); if (!Number.isFinite(v) || v < 0) return { result: 'Custo inválido. Nada alterado.' }; ch.costPrice = v; }
    if (typeof args?.descricao === 'string') ch.description = String(args.descricao).slice(0, 2000);
    if (typeof args?.mostrar_online === 'boolean') ch.showOnline = args.mostrar_online;
    // Desativar tira o produto do caixa e da loja: é uma ação destrutiva → eliminar_produto (com confirmação).
    if (args?.ativo === false) return { result: 'Para desativar/retirar um produto usa eliminar_produto (pede confirmação). Nada alterado.' };
    if (args?.ativo === true) ch.isActive = true;
    if (!Object.keys(ch).length) return { result: 'Não indicaste o que mudar (nome, preço, custo, descrição, loja online ou ativo). Nada alterado.' };
    if (actor.dryRun) return { result: `[simulação] «${p.name}» seria alterado: ${JSON.stringify(ch)}.` };
    await this.pos.updateProduct(schema, p.id, ch as Parameters<PosRepository['updateProduct']>[2]);
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_UPDATE_PRODUCT', entity: 'Product', entityId: p.id, before: { name: p.name, unit_price: p.unit_price }, after: { ...ch, by: 'assistente IA', user: actor.email } });
    const parts = [ch.name ? `nome «${ch.name}»` : '', ch.unitPrice !== undefined ? `preço ${fmtKz(Number(ch.unitPrice))}` : '', ch.costPrice !== undefined ? `custo ${fmtKz(Number(ch.costPrice))}` : '', ch.description !== undefined ? 'descrição' : '', ch.showOnline !== undefined ? (ch.showOnline ? 'visível online' : 'oculto online') : '', ch.isActive !== undefined ? (ch.isActive ? 'ativo' : 'inativo') : ''].filter(Boolean);
    return { result: `Produto «${p.name}» atualizado: ${parts.join(', ')} (registado na auditoria). ✅` };
  }

  private async eliminarProduto(schema: string, actor: { id: string; email: string; lastUserText?: string; dryRun?: boolean }, ident: string, confirmed: boolean): Promise<ToolOutcome> {
    const r = await this.resolveProduct(schema, ident, true);
    if (r.many) return { result: `Para eliminar preciso do nome exato ou do código. Encontrei: ${r.many.join(' · ')}. Pergunta qual. Nada eliminado.` };
    if (!r.one) return { result: `Produto «${ident}» não encontrado. Nada eliminado.` };
    const p = r.one;
    const gate = this.confirmGate(actor, 'eliminar_produto', p.id, confirmed, `Vai eliminar o produto «${p.name}» (${fmtKz(p.unit_price)}). Sem vendas: o produto, o stock em todas as lojas, os movimentos e os lotes são apagados de vez. Com vendas: fica só desativado (histórico fiscal).`);
    if (gate) return gate;
    if (actor.dryRun) return { result: `[simulação] «${p.name}» seria eliminado.` };
    const res = await this.pos.deleteProduct(schema, p.id);
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_DELETE_PRODUCT', entity: 'Product', entityId: p.id, before: { name: p.name }, after: { ...res, by: 'assistente IA', user: actor.email } });
    return { result: res.deleted ? `Produto «${p.name}» eliminado. ✅` : `«${p.name}» tem vendas: foi desativado (sai do caixa e da loja; o histórico fica). ✅` };
  }

  private async funcionarioAcao(schema: string, actor: { id: string; email: string; role?: string; lastUserText?: string; dryRun?: boolean }, acao: 'cessar' | 'eliminar', ident: string, confirmed: boolean): Promise<ToolOutcome> {
    const r = await this.resolveEmployee(schema, ident, true);
    if (r.many) return { result: `Preciso do nome completo ou do nº. Encontrei: ${r.many.join(' · ')}. Pergunta qual. Nada alterado.` };
    if (!r.one) return { result: `Funcionário «${ident}» não encontrado. Nada alterado.` };
    const e = r.one;
    // Mesmas proteções do painel: nunca a si próprio nem o único administrador.
    const l = await this.hr.linkedUser(schema, e.id);
    if (l?.user_id && l.user_id === actor.id) return { result: `Não pode ${acao} a sua própria ficha. Nada alterado.` };
    if (l?.role === 'COMPANY_ADMIN' && l.admins <= 1) return { result: `Não pode ${acao} o único administrador da empresa. Nada alterado.` };
    if (acao === 'cessar' && e.status === 'TERMINATED') return { result: `${e.full_name} já está cessado.` };
    const tool = acao === 'cessar' ? 'cessar_funcionario' : 'eliminar_funcionario';
    const gate = this.confirmGate(actor, tool, e.id, confirmed, `Vai ${acao} ${e.full_name} (${e.employee_number}) e tirar-lhe o acesso ao painel e à Caixa.`);
    if (gate) return gate;
    if (actor.dryRun) return { result: `[simulação] ${e.full_name} seria ${acao === 'cessar' ? 'cessado' : 'eliminado'}.` };
    if (acao === 'cessar') await this.hr.terminate(schema, e.id);
    const res = acao === 'eliminar' ? await this.hr.remove(schema, e.id) : null;
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: acao === 'cessar' ? 'AGENT_TERMINATE_EMPLOYEE' : 'AGENT_DELETE_EMPLOYEE', entity: 'Employee', entityId: e.id, before: { name: e.full_name }, after: { ...(res ?? {}), by: 'assistente IA', user: actor.email } });
    if (acao === 'cessar') return { result: `${e.full_name} foi cessado e ficou sem acesso ao sistema. ✅` };
    return { result: res?.deleted ? `Ficha de ${e.full_name} eliminada e acesso retirado. ✅` : `${e.full_name} tem histórico salarial: ficou cessado e sem acesso. ✅` };
  }

  private async atualizarPreco(schema: string, actor: { id: string; email: string }, ident: string, preco: number): Promise<ToolOutcome> {
    if (!Number.isFinite(preco) || preco <= 0) return { result: 'Preço inválido (tem de ser > 0). Nada alterado.' };
    const p = await this.findProduct(schema, ident);
    if (!p) return { result: `Produto «${ident}» não encontrado. Nada alterado.` };
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(Prisma.sql`UPDATE products SET unit_price = ${preco}, updated_at = now() WHERE id = ${p.id}::uuid`));
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_UPDATE_PRICE', entity: 'Product', entityId: p.id, before: { unit_price: p.unit_price }, after: { unit_price: preco, by: 'assistente IA', user: actor.email } });
    return { result: `Preço de «${p.name}» alterado de ${fmtKz(p.unit_price)} para ${fmtKz(preco)} (registado na auditoria).` };
  }

  private async criarCliente(schema: string, actor: { id: string; email: string }, args: Record<string, unknown>): Promise<ToolOutcome> {
    const nome = String(args?.nome ?? '').trim().slice(0, 150);
    if (!nome) return { result: 'Nome do cliente em falta.' };
    const rows = await this.q<{ id: string }>(schema, Prisma.sql`
      INSERT INTO customers (name, phone, email) VALUES (${nome}, ${String(args?.telefone ?? '') || null}, ${String(args?.email ?? '') || null}) RETURNING id`);
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_CREATE_CUSTOMER', entity: 'Customer', entityId: rows[0].id, after: { nome, by: 'assistente IA' } });
    return { result: `Cliente «${nome}» criado. ✅` };
  }

  /** CRIA um produto REAL no catálogo (reutiliza a criação oficial: grava em
   *  products + stock_items em todas as lojas + movimento de saldo inicial). */
  private async criarProduto(schema: string, actor: { id: string; email: string; storeId?: string | null }, args: Record<string, unknown>): Promise<ToolOutcome> {
    const nome = String(args?.nome ?? '').trim().slice(0, 200);
    const preco = Number(args?.preco);
    if (!nome) return { result: 'Falta o nome do produto. Nada criado.' };
    if (!Number.isFinite(preco) || preco < 0) return { result: 'Preço inválido. Indica o preço de venda em Kz. Nada criado.' };
    const custo = Number(args?.custo);
    const stockInicial = Number(args?.stock_inicial);
    // IVA: usa o indicado se válido, senão o padrão da empresa.
    const ivaIn = String(args?.iva ?? '').toUpperCase().trim();
    const ivaCode: IvaCode = ['NOR', 'INT', 'RED', 'ISE', 'OUT'].includes(ivaIn)
      ? (ivaIn as IvaCode)
      : await this.pos.defaultIvaCode(schema);
    // Código: o indicado ou um EAN-13 interno (prefixo 200 = uso interno GS1).
    const code = String(args?.codigo ?? '').trim()
      || `200${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
    const product = await this.pos.createProduct(schema, {
      code,
      name: nome,
      ivaCode,
      unitPrice: preco,
      costPrice: Number.isFinite(custo) && custo > 0 ? custo : 0,
      stockQty: Number.isFinite(stockInicial) && stockInicial > 0 ? stockInicial : 0,
      // Mesma regra do formulário: o stock inicial entra na LOJA de quem cria
      // (se tiver loja atribuída); sem loja → loja principal. Evita o stock ir
      // para a loja principal e o gestor/operador de outra loja ver 0.
      initialStoreId: actor.storeId ?? null,
      createdBy: actor.id,
      createdByName: `${actor.email} (assistente)`,
    });
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_CREATE_PRODUCT', entity: 'Product', entityId: product.id, after: { nome, preco, code, ivaCode, by: 'assistente IA', user: actor.email } });
    const extra = (Number.isFinite(stockInicial) && stockInicial > 0) ? `, stock inicial ${stockInicial}` : '';
    return { result: `Produto «${nome}» criado no catálogo (código ${code}, preço ${fmtKz(preco)}, IVA ${ivaCode}${extra}). Já aparece no caixa, na loja e no inventário. ✅` };
  }

  private async criarDespesa(schema: string, actor: { id: string; email: string }, args: Record<string, unknown>): Promise<ToolOutcome> {
    const desc = String(args?.descricao ?? '').trim().slice(0, 200);
    const valor = Number(args?.valor);
    if (!desc || !Number.isFinite(valor) || valor <= 0) return { result: 'Descrição/valor inválidos. Nada registado.' };
    const cat = String(args?.categoria ?? 'OUTROS').toUpperCase().slice(0, 40);
    const rows = await this.q<{ id: string }>(schema, Prisma.sql`
      INSERT INTO expenses (description, amount, category, expense_date) VALUES (${desc}, ${valor}, ${cat}, now()) RETURNING id`);
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_CREATE_EXPENSE', entity: 'Expense', entityId: rows[0].id, after: { desc, valor, by: 'assistente IA' } });
    return { result: `Despesa «${desc}» de ${fmtKz(valor)} registada (${cat}).` };
  }

  private async ajustarMinimo(schema: string, actor: { id: string; email: string }, ident: string, minimo: number): Promise<ToolOutcome> {
    if (!Number.isFinite(minimo) || minimo < 0) return { result: 'Mínimo inválido.' };
    const p = await this.findProduct(schema, ident);
    if (!p) return { result: `Produto «${ident}» não encontrado.` };
    await this.prisma.runInTenant(schema, (tx) =>
      tx.$executeRaw(Prisma.sql`UPDATE stock_items SET min_qty = ${minimo} WHERE product_id = ${p.id}::uuid`));
    await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_SET_MIN_STOCK', entity: 'Product', entityId: p.id, after: { minimo, by: 'assistente IA' } });
    return { result: `Stock mínimo de «${p.name}» definido para ${minimo} (todas as lojas).` };
  }

  // ── saídas ──────────────────────────────────────────────────
  private planilha(args: Record<string, unknown>): ToolOutcome {
    const titulo = String(args?.titulo ?? 'planilha').replace(/[^\wÀ-ɏ -]/g, '').slice(0, 60) || 'planilha';
    const colunas = (args?.colunas as string[]) ?? [];
    const linhas = (args?.linhas as string[][]) ?? [];
    const ws = XLSX.utils.aoa_to_sheet([colunas, ...linhas.slice(0, 2000)]);
    ws['!cols'] = colunas.map((c, i) => ({ wch: Math.max(12, String(c).length + 2, ...linhas.slice(0, 50).map((l) => String(l?.[i] ?? '').length + 2)) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Dados');
    const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
    return { result: `Planilha «${titulo}.xlsx» criada com ${linhas.length} linhas — anexada para download.`, file: { kind: 'xlsx', name: `${titulo}.xlsx`, base64, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } };
  }

  private pdf(args: Record<string, unknown>): Promise<ToolOutcome> {
    const titulo = String(args?.titulo ?? 'documento').slice(0, 90);
    const paragrafos = ((args?.paragrafos as string[]) ?? []).slice(0, 60);
    const cols = (args?.tabela_colunas as string[]) ?? [];
    const rows = ((args?.tabela_linhas as string[][]) ?? []).slice(0, 300);
    return new Promise((resolve) => {
      const doc = new PDFDocument({ size: 'A4', margin: 48 });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => {
        const base64 = Buffer.concat(chunks).toString('base64');
        resolve({ result: `PDF «${titulo}.pdf» criado — anexado para download.`, file: { kind: 'pdf', name: `${titulo.replace(/[^\wÀ-ɏ -]/g, '').slice(0, 60) || 'documento'}.pdf`, base64, mime: 'application/pdf' } });
      });
      doc.fontSize(19).fillColor('#0f1729').text(titulo, { align: 'left' });
      doc.moveDown(0.3);
      doc.fontSize(9).fillColor('#5a6679').text(`LPS Vendas · ${new Date().toLocaleDateString('pt-PT')}`);
      doc.moveTo(48, doc.y + 6).lineTo(547, doc.y + 6).strokeColor('#2563eb').lineWidth(2).stroke();
      doc.moveDown(1);
      doc.fontSize(11).fillColor('#1c2436');
      for (const p of paragrafos) { doc.text(String(p), { lineGap: 3 }); doc.moveDown(0.5); }
      if (cols.length && rows.length) {
        doc.moveDown(0.5);
        const w = (547 - 48) / cols.length;
        const y0 = doc.y;
        doc.rect(48, y0, 547 - 48, 20).fill('#eef2fb');
        doc.fillColor('#0f1729').fontSize(9.5);
        cols.forEach((c, i) => doc.text(String(c), 52 + i * w, y0 + 5, { width: w - 8, ellipsis: true }));
        let y = y0 + 22;
        doc.fontSize(9).fillColor('#1c2436');
        for (const r of rows) {
          if (y > 770) { doc.addPage(); y = 60; }
          cols.forEach((_, i) => doc.text(String(r?.[i] ?? ''), 52 + i * w, y, { width: w - 8, ellipsis: true }));
          doc.moveTo(48, y + 14).lineTo(547, y + 14).strokeColor('#e7eaf2').lineWidth(0.5).stroke();
          y += 17;
        }
      }
      doc.end();
    });
  }

  /** Imagem via Gemini (usa a MESMA chave do provedor CHAT configurado). */
  private async imagem(descricao: string): Promise<ToolOutcome> {
    if (!descricao) return { result: 'Descrição da imagem em falta.' };
    const resolved = await this.aiCfg.resolveForCapability('CHAT');
    if (!resolved?.apiKey || !resolved.provider.baseUrl.includes('googleapis')) {
      return { result: 'Geração de imagens precisa do provedor Gemini configurado no painel de IA.' };
    }
    // descobre os modelos de imagem REALMENTE disponíveis nesta chave
    let candidates = ['gemini-3.5-flash-image', 'gemini-2.5-flash-image', 'gemini-2.5-flash-image-preview', 'gemini-2.0-flash-preview-image-generation'];
    try {
      const ml = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': resolved.apiKey }, signal: AbortSignal.timeout(15_000),
      });
      if (ml.ok) {
        const j = (await ml.json()) as { models?: { name?: string }[] };
        const avail = (j.models ?? []).map((m) => String(m.name ?? '').replace('models/', '')).filter((n) => n.includes('image'));
        if (avail.length) candidates = [...avail.filter((a) => candidates.includes(a)), ...avail.filter((a) => !candidates.includes(a))];
      }
    } catch { /* usa a lista fixa */ }
    let lastErr = '';
    for (const model of candidates.slice(0, 4)) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': resolved.apiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text: descricao }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) { lastErr = `${model}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}`; continue; }
        const json = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[] };
        const data = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
        if (data) return { result: `Imagem gerada (${model}) — anexada.`, imageBase64: data };
        lastErr = `${model}: sem imagem na resposta`;
      } catch (e) { lastErr = `${model}: ${(e as Error).message?.slice(0, 80)}`; }
    }
    return { result: `Não consegui gerar a imagem agora (${lastErr || 'modelos indisponíveis'}). A quota grátis de imagens pode ter limites por minuto — tenta daqui a pouco.` };
  }

  /** WhatsApp: Meta Cloud API quando configurado; senão link wa.me pronto. */
  private async whatsapp(schema: string, actor: { id: string; email: string }, para: string, mensagem: string): Promise<ToolOutcome> {
    if (!para || !mensagem) return { result: 'Destinatário/mensagem em falta.' };
    // resolve número: direto, funcionário ou cliente (pelo nome)
    let numero = para.replace(/[^\d+]/g, '');
    let quem = para;
    if (numero.length < 9) {
      const emp = await this.q<{ full_name: string; phone: string }>(schema, Prisma.sql`
        SELECT e.full_name, u.phone FROM employees e JOIN users u ON u.id = e.user_id
        WHERE u.phone IS NOT NULL AND e.status = 'ACTIVE' AND e.full_name ILIKE ${'%' + para + '%'} LIMIT 1`).catch(() => []);
      const cli = emp.length ? [] : await this.q<{ name: string; phone: string }>(schema, Prisma.sql`
        SELECT name, phone FROM customers WHERE phone IS NOT NULL AND name ILIKE ${'%' + para + '%'} LIMIT 1`).catch(() => []);
      if (emp.length) { numero = emp[0].phone.replace(/[^\d+]/g, ''); quem = emp[0].full_name; }
      else if (cli.length) { numero = cli[0].phone.replace(/[^\d+]/g, ''); quem = cli[0].name; }
      else return { result: `Não encontrei telefone para «${para}» (nem funcionário nem cliente). Indica o número com indicativo.` };
    }
    if (!numero.startsWith('+') && !numero.startsWith('244') && numero.length === 9) numero = '244' + numero;
    numero = numero.replace(/^\+/, '');

    const integ = await this.integrations.getActive('WHATSAPP');
    if (integ?.secret && integ.settings?.phoneNumberId) {
      const res = await fetch(`https://graph.facebook.com/v20.0/${integ.settings.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${integ.secret}` },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: numero, type: 'text', text: { body: mensagem.slice(0, 3500) } }),
        signal: AbortSignal.timeout(20_000),
      });
      const ok = res.ok;
      await this.audit.record({ actorType: 'TENANT', actorId: actor.id, tenantSchema: schema, action: 'AGENT_WHATSAPP_SENT', after: { para: quem, numero, ok, by: 'assistente IA' } });
      if (ok) return { result: `Mensagem WhatsApp ENVIADA a ${quem} (${numero}). ✅` };
      const detail = await res.text().catch(() => '');
      return { result: `O envio direto falhou (${res.status}: ${detail.slice(0, 140)}). Link manual pronto.`, waLink: `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}` };
    }
    return { result: `Integração Meta não configurada — preparei o link wa.me para ${quem} (${numero}): basta clicar para enviar.`, waLink: `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}` };
  }
}
