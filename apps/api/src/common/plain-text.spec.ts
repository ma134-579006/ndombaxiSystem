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
  it('texto vazio continua vazio', () => {
    expect(spokenText('   ')).toBe('');
  });
});
