/**
 * CONHECIMENTO DO SISTEMA para as IAs (agente do painel e bot de suporte do site).
 * Mapa de TODOS os menus do painel (espelha TENANT_NAV de apps/web/src/App.tsx, com o mesmo nível mínimo),
 * do caixa, da loja online e do LPS Kwanza, e o ESTILO das respostas (caminho com setas, passos numerados).
 * Ao mudar os menus em App.tsx, atualizar aqui (o teste system-knowledge.spec confere os nomes).
 */

/** Nível de cada papel (menor = mais poder) — igual ao backend e ao App.tsx. */
export const ROLE_LEVEL: Record<string, number> = {
  SUPER_ADMIN: 0, COMPANY_ADMIN: 1, REGIONAL_MANAGER: 2, STORE_MANAGER: 3, SHIFT_SUPERVISOR: 4, CASHIER: 5, ATTENDANT: 6,
};
export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin da plataforma', COMPANY_ADMIN: 'Administrador da empresa', REGIONAL_MANAGER: 'Gerente regional',
  STORE_MANAGER: 'Gerente de loja', SHIFT_SUPERVISOR: 'Supervisor de turno', CASHIER: 'Operador de caixa', ATTENDANT: 'Atendente',
};

/** `key` = secção do painel (App.tsx) para o agente ABRIR a página certa. */
export interface Section { key: string; path: string; min: number; what: string }

/** Painel da empresa (admin.lpsvendas.com.de / app Windows). `min` = nível mais baixo que a vê (omisso no App.tsx = 3). */
export const PANEL_SECTIONS: Section[] = [
  { key: 'overview', path: 'Gestão ➜ Dashboard', min: 4, what: 'resumo do dia e do mês: vendas, ticket médio, gráficos, produtos mais vendidos e alertas.' },
  { key: 'products', path: 'Gestão ➜ Produtos ➜ Produtos', min: 3, what: 'catálogo: botão «+ Novo produto» (nome, preço com/sem IVA, categoria, marca, código de barras opcional com scanner 📷, fotos, stock mínimo, unidade); editar, importar e exportar.' },
  { key: 'stock-analysis', path: 'Gestão ➜ Produtos ➜ Análise de Stock', min: 3, what: 'stock por loja, valor do stock, produtos parados e a acabar.' },
  { key: 'inventory', path: 'Gestão ➜ Produtos ➜ Inventário', min: 3, what: '«Entrada de stock» (produto, loja, quantidade e CUSTO TOTAL pago → o sistema calcula o custo unitário), contagens e acertos de inventário, transferências entre lojas.' },
  { key: 'stock-movements', path: 'Gestão ➜ Produtos ➜ Movimentos de Stock', min: 3, what: 'histórico de todas as entradas, saídas, vendas, transferências e acertos.' },
  { key: 'documents-new', path: 'Gestão ➜ Documentos ➜ Criar Documento', min: 3, what: 'emitir faturas (FT), faturas-recibo (FR), faturas simplificadas (FS), notas de crédito (NC), proformas e guias, certificados pela AGT (QR + hash).' },
  { key: 'documents', path: 'Gestão ➜ Documentos ➜ Todos', min: 3, what: 'lista de documentos emitidos: ver, imprimir, enviar, anular, segunda via.' },
  { key: 'promotions', path: 'Gestão ➜ Promoções', min: 3, what: 'descontos por produto/categoria e período, talões e preços promocionais (também aparecem na loja online).' },
  { key: 'customers', path: 'Gestão ➜ Clientes ➜ Clientes', min: 3, what: 'ficha de clientes (nome, NIF, telefone, email), histórico de compras.' },
  { key: 'receivables', path: 'Gestão ➜ Clientes ➜ Conta Corrente', min: 2, what: 'dívidas dos clientes (vendas a crédito), pagamentos recebidos e extratos.' },
  { key: 'reports', path: 'Gestão ➜ Relatórios', min: 3, what: 'separadores: Movimentos de Caixa, Produtos, Clientes, Marcas, Categorias, Lojas, Utilizadores, Diário, Por Hora, Dias da Semana, Mensal, Evolução, Métodos de Pagamento, Listagem de Documentos, Mapa de Impostos; filtro de datas e exportação (Excel/PDF).' },
  { key: 'accounting', path: 'Gestão ➜ Contabilidade', min: 2, what: 'Listagem de Documentos, Mapa de Impostos, Listagem Produtos, Vendas Diárias, Tipos Pagamento, Mapa de Impostos Fornecedores; Plano de Contas, Lucros, Gastos, Fluxo de Caixa e Conciliação bancária.' },
  { key: 'purchasing', path: 'Gestão ➜ Compras ➜ Fornecedores / Encomendas / Faturas', min: 2, what: 'fornecedores, encomendas a fornecedores e faturas de compra (contas a pagar).' },
  { key: 'saft', path: 'Gestão ➜ AG Tributária', min: 1, what: 'ficheiro SAF-T (AO) para a AGT e dados fiscais da empresa.' },
  { key: 'assistant', path: 'Assistente IA', min: 2, what: 'este agente: analisa vendas/lucro/stock/funcionários, cria produtos, clientes, despesas, planilhas, PDF e imagens, mostra guias.' },
  { key: 'subscription', path: 'Subscrição', min: 1, what: 'plano atual, renovação e pagamento da subscrição (transferência + comprovativo).' },
  { key: 'stores', path: 'Lojas ➜ Criar lojas', min: 2, what: 'criar e editar as lojas/filiais da empresa (morada, telefone).' },
  { key: 'registers', path: 'Lojas ➜ Caixas', min: 3, what: 'caixas (terminais) de cada loja.' },
  { key: 'store', path: 'Lojas ➜ Loja online', min: 1, what: 'loja online da empresa (loja.lpsvendas.com.de/<código>): marca, cores, produtos visíveis, entregas e pagamentos.' },
  { key: 'kwanza', path: 'Lojas ➜ LPS Kwanza', min: 3, what: 'marketplace de associados: produtos publicados, comissões, pedidos de afiliação, ASSOCIADOS (ficha com documento de identidade e verificação), vendas e saques.' },
  { key: 'orders', path: 'Lojas ➜ Encomendas', min: 4, what: 'encomendas da loja online e do LPS Kwanza: aceitar, preparar, entregar, chat com o cliente.' },
  { key: 'commissions', path: 'Lojas ➜ Comissões', min: 2, what: 'comissões de vendedores/afiliados.' },
  { key: 'operations', path: 'Caixa ➜ Caixa & Auditoria', min: 4, what: 'turnos de caixa, fechos (Relatório X/Z), diferenças e auditoria dos operadores.' },
  { key: 'payments', path: 'Caixa ➜ Pagamentos', min: 2, what: 'métodos de pagamento aceites (numerário, TPA/Multicaixa, transferência, Express…).' },
  { key: 'users', path: 'Equipa ➜ Utilizadores', min: 3, what: 'contas de acesso: criar operador/gerente, papel (permissões), PIN do caixa, foto.' },
  { key: 'self-consumption', path: 'Equipa ➜ Autoconsumo', min: 2, what: 'consumo interno de produtos pela equipa.' },
  { key: 'employees', path: 'Equipa ➜ Funcionários', min: 3, what: 'ficha de RH: dados, salário, documentos, foto.' },
  { key: 'payroll', path: 'Equipa ➜ Folha Salarial', min: 2, what: 'botão «+ Processar folha» → mês → INSS 3% (trabalhador) / 8% (empresa) e IRT automáticos; recibos.' },
  { key: 'leave', path: 'Equipa ➜ Férias', min: 3, what: 'pedidos e mapa de férias.' },
  { key: 'cameras-config', path: 'Câmaras ➜ Configurar', min: 1, what: 'adicionar e configurar as câmaras de vigilância.' },
  { key: 'cameras-live', path: 'Câmaras ➜ Abrir', min: 3, what: 'ver as câmaras em direto.' },
  { key: 'cameras-map', path: 'Câmaras ➜ Olho de Deus', min: 4, what: 'mapa com as câmaras da empresa e públicas.' },
  { key: 'backup', path: 'Backup & Restauro', min: 1, what: 'cópias de segurança, restauro e migração de dados.' },
  { key: 'settings', path: 'Configurações', min: 1, what: 'dados da empresa (nome, NIF, logótipo, morada), impressão (talão/A4), impostos, tema e segurança (2FA).' },
];

/** Fora do painel — todos os utilizadores. */
export const OTHER_AREAS = `
• SITE (lpsvendas.com.de): topo com «Entrar» e «Criar conta»; planos; downloads das apps (Windows, Android).
• CRIAR CONTA: «Criar conta» ➜ e-mail + palavra-passe ➜ plano ➜ pagar por transferência ➜ enviar comprovativo ➜ o Super Admin aprova.
• LOGIN: só e-mail + palavra-passe (ou Google); o sistema encontra a empresa pelo e-mail. Esqueceu: «Recuperar Password».
• CAIXA (caixa.lpsvendas.com.de / app): e-mail da empresa ➜ «Continuar» ➜ escolher o operador ➜ PIN ➜ «Abrir caixa» com o fundo de caixa ➜ vender (toque, pesquisa ou scanner) ➜ «Pagar» (numerário/TPA/transferência/Express) ➜ talão/fatura certificada. Funciona sem internet e sincroniza depois. «Fechar caixa» ➜ contagem ➜ Relatório Z. Ecrã de bloqueio com PIN.
• LOJA ONLINE (loja.lpsvendas.com.de/<empresa>): catálogo com stock em tempo real, carrinho, checkout, acompanhar encomenda, chat com a loja.
• LPS KWANZA (loja.lpsvendas.com.de/kwanza): marketplace onde ASSOCIADOS revendem produtos das empresas e ganham comissão. Registo: NIF/BI confirmado nas Finanças + fotografia/PDF do documento (a IA compara o documento com as Finanças, com progresso 0–100 %). Pesquisa automática ao escrever e pesquisa por imagem (câmara). Saques das comissões.
  VÍDEO TUTORIAL (como criar conta de associado, ~1 min): https://loja.lpsvendas.com.de/kwanza#/tutorial — partilha esta ligação sempre que perguntarem como se registar no LPS Kwanza. Se as Finanças estiverem fora do ar, o registo continua e o NIF é confirmado automaticamente depois.
• APPS: LPS Vendas (Windows/Android), LPS Loja (Android), LPS Kwanza (Windows/Android) — atualizam sozinhas (barra 0–100 %).`;

/** Como responder: profissional, organizado, com o caminho marcado por setas. */
export const RESPONSE_STYLE = `
FORMATO DAS RESPOSTAS (obrigatório quando ensinas a fazer algo):
### 🧭 <tarefa em poucas palavras>
**Caminho:** Menu ➜ Submenu ➜ Botão   (os nomes EXATOS do sistema, em negrito)
1️⃣ passo curto e concreto (onde clicar, o que escrever)
2️⃣ …
✅ **Resultado:** o que acontece no fim.
💡 **Dica:** (opcional, uma só)
— Usa só os nomes de menus e botões que estão no MAPA. Máximo ~8 passos. Para dados/números usa tabelas Markdown.
— Se a pessoa NÃO tem permissão para essa área, di-lo com simpatia («Esta área é do <papel>; peça ao administrador da empresa») e não dês os passos.`;

/** Texto do mapa para o papel indicado (sem papel = visitante do site: mapa público, sem ações). */
export function knowledgeFor(role?: string | null): string {
  const level = role ? ROLE_LEVEL[role] ?? 3 : null;
  const lines = PANEL_SECTIONS.map((s) => {
    const ok = level === null || level <= s.min;
    return `• ${s.path} — ${s.what}${level !== null && !ok ? ` [SEM ACESSO para ${ROLE_LABEL[role!] ?? role}: só ${minLabel(s.min)}]` : ''}`;
  });
  const who = role ? `O utilizador é ${ROLE_LABEL[role] ?? role}. Ensina-lhe só o que o papel dele permite; nas áreas marcadas [SEM ACESSO] explica quem pode.` : 'Quem pergunta é um VISITANTE do site (sem sessão): explica as funcionalidades e como começar; não tens acesso a dados de empresas.';
  return `MAPA DO SISTEMA LPS VENDAS (menus reais do painel; ➜ = clicar em):\n${lines.join('\n')}\n${OTHER_AREAS}\n${who}\n${RESPONSE_STYLE}`;
}

function minLabel(min: number): string {
  const roles = Object.entries(ROLE_LEVEL).filter(([r, l]) => l <= min && r !== 'SUPER_ADMIN').map(([r]) => ROLE_LABEL[r]);
  return roles.join(', ');
}

/** Secção do painel pelo `key` (para a ferramenta abrir_pagina). */
export function sectionByKey(key: string): Section | undefined {
  return PANEL_SECTIONS.find((s) => s.key === key);
}

/** O papel pode ver esta secção? (mesmo nível mínimo do menu) */
export function canSee(role: string | null | undefined, s: Section): boolean {
  const level = role ? ROLE_LEVEL[role] ?? 3 : 99;
  return level <= s.min;
}
