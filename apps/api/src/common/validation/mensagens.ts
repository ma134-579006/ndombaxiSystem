/**
 * Avisos de validação em português. A biblioteca (class-validator) e o Nest escrevem-nos em inglês e com o nome
 * técnico do campo («lines.0.quantity must not be less than 0.001»); quem está na loja tem de ler
 * «Artigo 1: «quantidade» tem de ser 0,001 ou mais.» Os avisos já escritos em português passam como estão.
 */

/** Nome de cada campo como aparece nos ecrãs. O que não estiver aqui mostra o nome técnico. */
const FIELDS: Record<string, string> = {
  name: 'nome', fullName: 'nome completo', displayName: 'nome', tradeName: 'nome comercial', brandName: 'nome da marca', senderName: 'nome', guestName: 'nome do hóspede',
  patientName: 'nome do paciente', customerName: 'nome do cliente', supplierName: 'nome do fornecedor', responsibleName: 'nome do responsável', bankName: 'banco', bank: 'banco',
  holder: 'titular da conta', accountHolder: 'titular da conta', iban: 'IBAN', phone: 'telefone', customerPhone: 'telefone do cliente', guestPhone: 'telefone do hóspede',
  patientPhone: 'telefone do paciente', contactPhone: 'telefone', responsiblePhone: 'telefone do responsável', expressPhone: 'número do Multicaixa Express', email: 'e-mail',
  customerEmail: 'e-mail do cliente', guestEmail: 'e-mail do hóspede', patientEmail: 'e-mail do paciente', contactEmail: 'e-mail', responsibleEmail: 'e-mail do responsável', notifyEmail: 'e-mail',
  login: 'e-mail ou utilizador', username: 'utilizador', password: 'senha', current: 'senha atual', next: 'senha nova', pin: 'PIN', approvalPin: 'PIN do gerente', twoFaCode: 'código de verificação',
  code: 'código', companyCode: 'código da empresa', productCode: 'artigo', productId: 'artigo', ingredientCode: 'ingrediente', barcode: 'código de barras', batchCode: 'lote', registerCode: 'caixa',
  associateCode: 'código do associado', couponCode: 'cupão', affiliateCode: 'código do afiliado', nif: 'NIF', taxId: 'NIF', customerTaxId: 'NIF do cliente', producerTaxId: 'NIF do produtor', document: 'documento',
  address: 'morada', shippingAddress: 'morada de entrega', city: 'cidade', province: 'província', municipality: 'município', neighborhood: 'bairro', postalCode: 'código postal', region: 'região',
  quantity: 'quantidade', newQuantity: 'quantidade', countedQty: 'quantidade contada', minQty: 'stock mínimo', stockQty: 'stock', unit: 'unidade', unitPrice: 'preço', price: 'preço', priceKz: 'preço', salePrice: 'preço de venda',
  costPrice: 'preço de custo', unitCost: 'preço de custo', rate: 'preço', baseSalary: 'salário base', bonus: 'bónus', monthlyCost: 'custo mensal', amount: 'valor', amountKz: 'valor', value: 'valor', total: 'total', fee: 'taxa',
  tendered: 'valor entregue', openingFloat: 'fundo de caixa', countedCash: 'dinheiro contado', percent: 'percentagem', discountRate: 'desconto', markupPct: 'margem', maxMarkupPct: 'margem máxima', commissionPct: 'comissão',
  wastePct: 'desperdício', ivaCode: 'taxa de IVA', defaultIvaCode: 'taxa de IVA', exemptionCode: 'motivo de isenção', exemptionReason: 'motivo de isenção', paymentType: 'forma de pagamento', paymentMethod: 'forma de pagamento',
  method: 'forma de pagamento', deliveryMethod: 'forma de entrega', reason: 'motivo', note: 'nota', notes: 'notas', description: 'descrição', title: 'título', subtitle: 'subtítulo', body: 'texto', text: 'texto',
  content: 'texto', comment: 'comentário', reply: 'resposta', caption: 'legenda', label: 'nome', reference: 'referência', referenceNumber: 'referência', referenceEntity: 'entidade', documentRef: 'n.º do documento', prescriptionRef: 'número da receita',
  date: 'data', startDate: 'data de início', endDate: 'data de fim', dueDate: 'data de vencimento', expiryDate: 'validade', expectedDate: 'data prevista', expenseDate: 'data da despesa', birthDate: 'data de nascimento', hireDate: 'data de admissão',
  invoiceDate: 'data', periodStart: 'início do período', periodEnd: 'fim do período', checkIn: 'entrada', checkOut: 'saída', scheduledAt: 'data e hora', startsAt: 'início', endsAt: 'fim', from: 'data inicial', to: 'data final', month: 'mês', year: 'ano',
  role: 'cargo', position: 'função', department: 'departamento', employeeNumber: 'n.º do funcionário', inssNumber: 'n.º do INSS', employeeId: 'funcionário', storeId: 'loja', storeIds: 'lojas', warehouseId: 'loja', fromStoreId: 'loja de origem',
  toStoreId: 'loja de destino', fromWarehouseId: 'loja de origem', toWarehouseId: 'loja de destino', customerId: 'cliente', supplierId: 'fornecedor', supplier: 'fornecedor', categoryId: 'categoria', category: 'categoria', priceGroupId: 'grupo de preços',
  roomId: 'quarto', roomType: 'tipo de quarto', floor: 'piso', capacity: 'capacidade', guests: 'número de hóspedes', tableId: 'mesa', area: 'zona', seats: 'lugares', patientId: 'paciente', diagnosis: 'diagnóstico', symptoms: 'sintomas',
  ward: 'ala', room: 'sala', dailyRate: 'diária', fee: 'valor', risk: 'urgência', examType: 'exame', bedId: 'leito', coveragePct: 'parte coberta',
  prescription: 'receita', allergies: 'alergias', bloodType: 'grupo sanguíneo', professional: 'profissional', assignedTo: 'responsável', problem: 'problema', equipmentType: 'tipo de equipamento', equipmentLabel: 'equipamento', serial: 'n.º de série',
  plate: 'matrícula', brand: 'marca', model: 'modelo', color: 'cor', primaryColor: 'cor', secondaryColor: 'cor', accentColor: 'cor', km: 'quilómetros', kmIn: 'quilómetros', nextServiceKm: 'próxima revisão (km)', warrantyDays: 'dias de garantia',
  returnDays: 'dias de devolução', imei: 'IMEI', status: 'estado', type: 'tipo', kind: 'tipo', mode: 'modo', priority: 'prioridade', theme: 'tema', businessType: 'tipo de negócio', planTier: 'plano', planId: 'plano', url: 'endereço', website: 'site',
  baseUrl: 'endereço', endpointUrl: 'endereço', callbackUrl: 'endereço', linkUrl: 'ligação', link: 'ligação', imageUrl: 'imagem', photoUrl: 'foto', logoUrl: 'logótipo', image: 'imagem', images: 'imagens', gallery: 'fotos', photos: 'fotos',
  fileData: 'ficheiro', fileName: 'nome do ficheiro', contentBase64: 'ficheiro', rating: 'classificação', acceptTerms: 'termos', lines: 'artigos', items: 'artigos', payments: 'pagamentos', categories: 'categorias', ids: 'seleção', codes: 'códigos',
  geoLat: 'localização', geoLng: 'localização', lat: 'localização', lng: 'localização', geoAccuracy: 'localização', apiKey: 'chave', secret: 'segredo', token: 'código', limit: 'limite', days: 'dias', hours: 'horas', minutes: 'minutos', sortOrder: 'ordem',
};
/** Listas: «lines.0» lê-se «Artigo 1». */
const ROWS: Record<string, string> = { lines: 'Artigo', items: 'Artigo', payments: 'Pagamento', ops: 'Operação', images: 'Imagem', gallery: 'Foto', photos: 'Foto', keys: 'Chave', messages: 'Mensagem' };

const field = (p: string): string => `«${FIELDS[p] ?? p}»`;
const num = (n: string): string => n.replace('.', ',');
const plural = (n: string, one: string, many: string): string => `${num(n)} ${Number(n) === 1 ? one : many}`;

/** [padrão em inglês, texto, importância]. De cada campo mostra-se só o aviso mais útil (o de menor número). */
type Rule = [RegExp, (f: string, m: RegExpMatchArray) => string, number];
const P = '([A-Za-z_]\\w*)';
const rule = (re: string, say: Rule[1], rank = 2): Rule => [new RegExp(`^${re}$`, 's'), say, rank];
const RULES: Rule[] = [
  rule(`${P} must be longer than or equal to (\\d+)(?: and shorter than or equal to (\\d+))? characters`, (f, m) => (Number(m[2]) <= 1 && !m[3] ? `Falta preencher ${f}.`
    : m[3] ? `${f} tem de ter entre ${m[2]} e ${m[3]} caracteres.` : `${f} tem de ter pelo menos ${m[2]} caracteres.`), 0),
  rule(`${P} must be shorter than or equal to (\\d+) characters`, (f, m) => `${f} só pode ter até ${plural(m[2], 'carácter', 'caracteres')}.`),
  rule(`${P} should not be (?:empty|null or undefined)`, (f) => `Falta preencher ${f}.`, 0),
  rule(`${P} must be a number conforming to the specified constraints`, (f) => `${f} tem de ser um número.`, 1),
  rule(`${P} must be (?:a number string|an integer number)`, (f) => `${f} tem de ser um número inteiro.`),
  rule(`${P} must be a positive number`, (f) => `${f} tem de ser maior do que zero.`),
  rule(`${P} must not be less than (-?[\\d.]+)`, (f, m) => (Number(m[2]) === 0 ? `${f} não pode ser menos do que zero.` : `${f} tem de ser ${num(m[2])} ou mais.`)),
  rule(`${P} must not be greater than (-?[\\d.]+)`, (f, m) => `${f} não pode passar de ${num(m[2])}.`),
  rule(`${P} must contain at least (\\d+) elements`, (f, m) => (Number(m[2]) === 1 ? `Junte pelo menos um em ${f}.` : `${f} tem de ter pelo menos ${m[2]}.`), 1),
  rule(`${P} must contain no more than (\\d+) elements`, (f, m) => `${f} só pode ter até ${m[2]}.`),
  rule(`All ${P}'s elements must be unique`, (f) => `${f} tem valores repetidos.`),
  rule(`${P} must be (?:one of the following values: .*|a valid enum value)`, (f) => `Escolha uma opção válida em ${f}.`),
  rule(`${P} must be a UUID`, (f) => `Escolha uma opção da lista em ${f}.`),
  rule(`${P} must be an email`, (f) => `${f} não está certo (exemplo: nome@empresa.ao).`),
  rule(`${P} must be (?:a valid ISO 8601 date string|a Date instance|RFC 3339 date)`, (f) => `${f} não é uma data válida.`),
  rule(`${P} must be a (?:valid )?phone number`, (f) => `${f} não é um número de telefone válido.`),
  rule(`${P} must be a URL address`, (f) => `${f} tem de ser um endereço da internet (https://…).`),
  rule(`${P} must be a hexadecimal color`, (f) => `${f} não é uma cor válida.`),
  rule(`${P} must be an IBAN`, (f) => `${f} não é um IBAN válido.`),
  rule(`${P} must be a boolean value`, (f) => `${f} tem de ser sim ou não.`, 4),
  rule(`${P} must be a string`, (f) => `${f} tem de ser texto.`, 5),
  rule(`${P} must be an array`, (f) => `${f} tem de ser uma lista.`, 4),
  rule(`(?:nested property )?${P} must be (?:an object|a non-empty object|either object or array)`, (f) => `${f} não veio no formato certo.`, 4),
  rule(`${P} must match .* regular expression`, (f) => `${f} não está no formato certo.`, 3),
  rule(`property ${P} should not exist`, (f) => `O servidor não reconhece o campo ${f}. Atualize a aplicação.`),
  // Restantes regras da biblioteca, que hoje não se usam: ficam em português à mesma.
  rule(`${P} (?:must|should|is not|is) .*`, (f) => `${f} não está certo.`, 6),
];
/** Avisos do próprio Nest, sem campo. */
const PLAIN: [RegExp, string][] = [
  [/^Validation failed \(uuid.* is expected\)$/, 'Não se reconhece o registo pedido. Volte à lista e escolha-o outra vez.'],
  [/^Validation failed \((?:numeric string|boolean string|enum string).* is expected\)$/, 'Um dos valores não está certo.'],
  [/^(?:Unexpected (?:token|end|non-whitespace|number|string)|Expected |Bad control character|Unterminated string).*JSON/, 'O pedido chegou incompleto. Tente outra vez.'],
  [/^an unknown value was passed to the validate function$/, 'O pedido não veio no formato certo.'],
  [/^request entity too large$/i, 'O ficheiro é demasiado grande.'],
  [/^Forbidden(?: resource)?$/, 'Não tem permissão para fazer isto.'],
  [/^Unauthorized$/, 'A sua sessão terminou. Entre outra vez.'],
  [/^Internal server error$/i, 'Ocorreu um erro interno. Tente novamente.'],
  [/^ThrottlerException: Too Many Requests$/, 'Demasiados pedidos seguidos. Espere um pouco e tente outra vez.'],
];

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function read(message: string): { path: string; text: string; rank: number; changed: boolean } {
  // «lines.0.» antes do aviso é o caminho até ao campo.
  const [, path = '', rest = message] = /^((?:[A-Za-z_]\w*\.(?=\S)|\d+\.(?=\S))+)?(.*)$/s.exec(message) ?? [];
  const steps = path.split('.').filter(Boolean);
  const line = steps.map((s, i) => (/^\d+$/.test(s) ? `${ROWS[steps[i - 1]] ?? upper(FIELDS[steps[i - 1]] ?? steps[i - 1] ?? 'linha')} ${Number(s) + 1}` : '')).filter(Boolean).join(', ');
  const body = rest.replace(/^each value in /, '');
  for (const [re, say, rank] of RULES) {
    const m = re.exec(body);
    if (m) return { path: path + m[1], text: `${line ? `${line}: ` : ''}${line ? say(field(m[1]), m) : upper(say(field(m[1]), m))}`, rank, changed: true };
  }
  // Aviso nosso (já em português) dentro de uma lista: só se troca o caminho técnico.
  if (/^[a-z]/.test(path) && rest) return { path: message, text: line ? `${line}: ${rest}` : rest, rank: 0, changed: true };
  return { path: message, text: message, rank: 0, changed: false };
}

/** Um aviso solto. */
export function toPortuguese(message: string): string {
  for (const [re, text] of PLAIN) if (re.test(message)) return text;
  return message;
}

/** Os avisos de um formulário: um por campo, o mais útil, pela ordem dos campos. */
export function validationToPortuguese(messages: string[]): string[] {
  const best = new Map<string, { text: string; rank: number }>();
  for (const raw of messages.filter(Boolean)) {
    const plain = toPortuguese(raw), r = plain !== raw ? { path: raw, text: plain, rank: 0 } : read(raw), seen = best.get(r.path);
    if (!seen || r.rank < seen.rank) best.set(r.path, { text: r.text, rank: r.rank });
  }
  return [...new Set([...best.values()].map((b) => b.text))];
}
