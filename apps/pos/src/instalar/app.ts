/** Os dados da app deste site, para «Instalar» no iPhone, iPad e Mac. Só este ficheiro muda entre apps/web e apps/pos. */
export const APP = {
  /** Nome por baixo do ícone e chave das videoaulas (aulas.json). */
  nome: 'LPS Caixa', chave: 'caixa', para: 'Caixa para vender', artigo: 'a Caixa',
  url: 'https://caixa.lpsvendas.com.de/',
  /** Fundo do ecrã de arranque: o mesmo do index.html. */
  fundo: '#0b1020',
};
/** Sites onde a app se pode instalar. */
export const AQUI = (_h: string): boolean => true;
