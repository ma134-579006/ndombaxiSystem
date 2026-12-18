import { conversational, spokenText } from './plain-text';

describe('spokenText (o que a voz lê)', () => {
  it('tira Markdown, emojis, listas e endereços', () => {
    const t = spokenText('### 🧭 Caminho\n**Vendas** ➜ Relatórios\n1️⃣ Abra o painel\n- Veja em https://admin.lpsvendas.com.de/?s=relatorios 📊');
    expect(t).not.toMatch(/[#*📊🧭]|https?:/u);
    expect(t).toContain('Vendas');
    expect(t).toContain('Abra o painel');
  });
  it('corta respostas longas no fim de uma frase', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Esta é a frase número ${i + 1}.`).join(' ');
    const t = spokenText(long, 200);
    expect(t.length).toBeLessThanOrEqual(200);
    expect(t.endsWith('.')).toBe(true);
  });
  it('mantém números no início da frase (montantes, quantidades)', () => {
    const t = spokenText('1500 Kz em vendas hoje.\n2. Feche a caixa\n3) Imprima o resumo\n1.5 kg de arroz');
    expect(t).toContain('1500 Kz em vendas');
    expect(t).toContain('Feche a caixa');
    expect(t).not.toMatch(/\b2\. Feche|3\) Imprima/);
    expect(t).toContain('1.5 kg');
  });
  it('não estraga «>» nem «_» no meio do texto', () => {
    const t = spokenText('> Nota\nStock > 5 unidades no armazem_central e _promoção_ ativa.');
    expect(t).toContain('Stock > 5');
    expect(t).toContain('armazem_central');
    expect(t).toContain('promoção ativa');
    expect(t.startsWith('Nota')).toBe(true);
  });
  it('mantém reticências e junta linhas com uma pausa', () => {
    const t = spokenText('Um momento...\nJá está\nPronto!');
    expect(t).toContain('Um momento...');
    expect(t).toContain('Já está. Pronto!');
  });
  it('texto vazio continua vazio', () => {
    expect(spokenText('   ')).toBe('');
  });
  describe('conversational (chamada de voz)', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    it('resposta em formato de relatório soa como uma pessoa', () => {
      const r = '**Conclusão:** Até hoje (18/12/2026) faturaste **≈ 846 mil Kz** no mês de dezembro.\n\n**Detalhe:** soma das faturas dos dias 1 a 16 de dezembro (dias 13, 17 e 18 ainda sem registo). Se quiseres o relatório completo (incluindo os dias restantes ou exportar para Excel/PDF), avisa‑me que gero‑o para ti.';
      const t = conversational(r, 280, now);
      expect(t).not.toMatch(/Conclus|Detalhe|\(|\)|≈|\d+\/\d+\/\d+|Kz/);
      expect(t.startsWith('Até hoje, 18 de dezembro, faturaste cerca de 846 mil kwanzas')).toBe(true);
      expect(t).toContain('. Soma das faturas');
      expect(t.length).toBeLessThanOrEqual(280);
    });
    it('datas por extenso (com ano só se não for o atual)', () => {
      expect(conversational('Venceu a 5/1/2027.', 280, now)).toBe('Venceu a 5 de janeiro de 2027.');
      expect(conversational('Pago a 03/12/2026.', 280, now)).toBe('Pago a 3 de dezembro.');
    });
    it('confirmação com detalhes antes da pergunta não é cortada; documento e 1 kwanza', () => {
      const c = 'Vou anular a fatura FT 2026/15 do cliente Comandante Valodia, no valor exato de 10.000,25 Kz, emitida a 17/12/2026, e o stock do Comando PS3 volta para o armazém central. Confirmas a anulação?';
      expect(conversational(c, 280, now)).toContain('10.000,25 kwanzas');
      expect(conversational(c, 280, now).endsWith('Confirmas a anulação?')).toBe(true);
      expect(conversational('Documento AB/12/2026/7 custa 1 Kz.', 280, now)).toBe('Documento AB/12/2026/7 custa 1 kwanza.');
    });
    it('pergunta com valor (10.000,25) fica inteira mesmo numa resposta longa', () => {
      const long = Array.from({ length: 40 }, (_, i) => `Linha ${i + 1} do resumo de vendas.`).join(' ');
      const t = conversational(`${long} Confirmas o pagamento de 10.000,25 Kz ao fornecedor Angola Import?`, 280, now);
      expect(t.endsWith('Confirmas o pagamento de 10.000,25 kwanzas ao fornecedor Angola Import?')).toBe(true);
    });
    it('confirmação sem «?» não é encurtada; parênteses aninhados', () => {
      const long = Array.from({ length: 30 }, (_, i) => `Linha ${i + 1} do resumo.`).join(' ');
      const t = conversational(`${long} Para confirmar o pagamento de 10.000,25 Kz ao fornecedor Angola Import, diga sim.`, 280, now);
      expect(t).toContain('10.000,25 kwanzas ao fornecedor Angola Import, diga sim.');
      expect(conversational('Total de 500 Kz (com IVA (14%) incluído).', 280, now)).toBe('Total de 500 kwanzas, com IVA, 14 por cento, incluído.');
    });
    it('links com parênteses e confirmação longa sem «?» mantém a instrução final', () => {
      expect(conversational('Veja o [relatório](https://admin.lpsvendas.com.de/?s=r) de hoje.', 280, now)).toBe('Veja o relatório de hoje.');
      const long = Array.from({ length: 60 }, (_, i) => `Linha ${i + 1} do resumo.`).join(' ');
      const t = conversational(`${long} Para confirmar o pagamento de 10.000,25 Kz, diga sim.`, 280, now);
      expect(t.endsWith('Para confirmar o pagamento de 10.000,25 kwanzas, diga sim.')).toBe(true);
      expect(t.length).toBeLessThanOrEqual(700);
    });
    it('«pagamento confirmado» não alarga a resposta', () => {
      const long = Array.from({ length: 30 }, (_, i) => `Pagamento confirmado na linha ${i + 1}.`).join(' ');
      expect(conversational(long, 280, now).length).toBeLessThanOrEqual(280);
    });
    it('a pergunta final nunca é cortada', () => {
      const long = Array.from({ length: 20 }, (_, i) => `Linha ${i + 1} do resumo de vendas.`).join(' ');
      const t = conversational(`${long} Confirmas a anulação da fatura FT 2026/15?`, 280, now);
      expect(t.endsWith('Confirmas a anulação da fatura FT 2026/15?')).toBe(true);
      expect(t.length).toBeLessThanOrEqual(700);
    });
    it('parênteses ditos entre vírgulas; e/ou; data inválida fica', () => {
      expect(conversational('Total de 500 Kz (IVA incluído).', 280, now)).toBe('Total de 500 kwanzas, IVA incluído.');
      expect(conversational('Pode pagar em dinheiro e/ou cartão.', 280, now)).toBe('Pode pagar em dinheiro ou cartão.');
      expect(conversational('Data 45/12/2026.', 280, now)).toBe('Data 45/12/2026.');
      expect(conversational('Séries FT/FR e NC/ND.', 280, now)).toBe('Séries FT/FR e NC/ND.');
      expect(conversational('Cliente Silva/Santos.', 280, now)).toBe('Cliente Silva/Santos.');
    });
    it('Excel/PDF → Excel ou PDF; 15% → 15 por cento', () => {
      expect(conversational('Exporto em Excel/PDF com 15% de desconto.', 280, now)).toBe('Exporto em Excel ou PDF com 15 por cento de desconto.');
    });
  });
});
