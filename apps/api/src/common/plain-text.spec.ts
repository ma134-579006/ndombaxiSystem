import { spokenText } from './plain-text';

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
});
