/** Os dados da app deste site, para «Instalar» no iPhone, iPad e Mac. Só este ficheiro muda entre apps/web e apps/pos. */
export const APP = {
  /** Nome por baixo do ícone e chave das videoaulas (aulas.json). */
  nome: 'LPS Vendas', chave: 'vendas', para: 'Painel de gestão', artigo: 'o Painel de gestão',
  url: 'https://admin.lpsvendas.com.de/',
  /** Fundo do ecrã de arranque: o mesmo do index.html. */
  fundo: '#0b1020',
};
/** Sites onde a app se pode instalar. Noutro endereço (o site público) o botão leva para cá. */
export const AQUI = (h: string): boolean => /^admin\./i.test(h) || h.endsWith('.pages.dev') || h === 'localhost' || h === '127.0.0.1';
