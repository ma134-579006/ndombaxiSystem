/**
 * Nomes dos botões do iPhone, iPad e Mac na língua do APARELHO. O guia continua em português, mas quem tem o
 * iPhone em inglês procura «Add to Home Screen», não «Adicionar ao ecrã principal». Tirados das páginas da
 * Apple (support.apple.com, «Transformar um site numa aplicação») e do simulador, 23/12/2026.
 */
export interface NomesApple { partilhar: string; mais: string; menu: string; verMais: string; ecra: string; adicionar: string; appWeb: string; ficheiro: string; dock: string }

const PT: NomesApple = { partilhar: 'Partilhar', mais: 'Mais', menu: 'Menu Página', verMais: 'Ver mais', ecra: 'Adicionar ao ecrã principal', adicionar: 'Adicionar', appWeb: 'Abrir como aplicação web', ficheiro: 'Ficheiro', dock: 'Adicionar ao Dock' };
const EN: NomesApple = { partilhar: 'Share', mais: 'More', menu: 'Page Menu', verMais: 'View More', ecra: 'Add to Home Screen', adicionar: 'Add', appWeb: 'Open as Web App', ficheiro: 'File', dock: 'Add to Dock' };
const LINGUAS: Record<string, NomesApple> = {
  pt: PT, en: EN,
  'pt-br': { partilhar: 'Compartilhar', mais: 'Mais', menu: 'Menu da Página', verMais: 'Ver Mais', ecra: 'Adicionar à Tela de Início', adicionar: 'Adicionar', appWeb: 'Abrir como App da Web', ficheiro: 'Arquivo', dock: 'Adicionar ao Dock' },
  fr: { partilhar: 'Partager', mais: 'Plus', menu: 'Menu de la page', verMais: 'Afficher plus', ecra: 'Sur l’écran d’accueil', adicionar: 'Ajouter', appWeb: 'Ouvrir comme app web', ficheiro: 'Fichier', dock: 'Ajouter au Dock' },
  es: { partilhar: 'Compartir', mais: 'Más', menu: 'Menú de página', verMais: 'Ver más', ecra: 'Añadir a pantalla de inicio', adicionar: 'Añadir', appWeb: 'Abrir como app web', ficheiro: 'Archivo', dock: 'Añadir al Dock' },
};

/** O Safari diz a língua do aparelho em `navigator.language`. Língua que não temos: os nomes em inglês. */
export function nomesApple(lingua = typeof navigator === 'undefined' ? 'pt' : navigator.language): NomesApple {
  const l = (lingua || 'pt').toLowerCase();
  return LINGUAS[l] ?? LINGUAS[l.slice(0, 2)] ?? EN;
}
