import type { Platform, PublicRelease } from './downloads.service';

/**
 * O LPS KWANZA E A LPS LOJA PASSARAM A INSTALAR-SE PELO NAVEGADOR (só estas duas: o LPS
 * Vendas continua com os seus instaladores).
 *
 * Já não há APK nem EXE novos delas. As apps antigas perguntam aqui a versão e,
 * desde a primeira, fazem sempre o mesmo com a resposta: versão maior do que a delas →
 * bloqueiam; sem `sha256` nem `downloadUrl` → mostram só o botão «Atualizar Agora», que
 * abre `downloadPageUrl` no navegador do aparelho. Basta isso para TODAS passarem
 * obrigatoriamente para a instalação nova, sem descarregar mais nenhum ficheiro.
 */
export const WEB_APP_VERSION = '4.0.0'; // acima de qualquer APK/EXE publicado (3.5.x)
const SITE = 'https://loja.lpsvendas.com.de';

const PAGES: Partial<Record<Platform, string>> = {
  'android-loja': `${SITE}/?instalar=1&antiga=1`,
  // Nunca `/kwanza` direto: no Android esse caminho está registado pela app antiga, que voltava a abrir-se.
  'android-kwanza': `${SITE}/?instalar=kwanza&antiga=1`,
  'windows-kwanza': `${SITE}/?instalar=kwanza&antiga=1`,
};

/**
 * Android até ao 11: a app antiga da Loja está registada para QUALQUER endereço da loja, e o telemóvel
 * podia voltar a abri-la em vez do navegador (bloqueada, em ciclo). Esta página é de outro endereço e o
 * botão dela abre a loja diretamente no Chrome. Do 12 em diante o Android já manda para o navegador.
 */
const LOJA_SAFE_PAGE = 'https://lpsvendas.com.de/instalar-loja';
const androidMajor = (userAgent?: string): number => Number(/Android (\d+)/.exec(userAgent ?? '')?.[1] ?? 0);

/** O que a app antiga recebe; `null` = continua a ter instalador próprio (LPS Vendas). */
export function webAppRelease(platform: Platform, userAgent?: string): PublicRelease | null {
  const android = androidMajor(userAgent);
  const page = platform === 'android-loja' && android > 0 && android < 12 ? LOJA_SAFE_PAGE : PAGES[platform];
  if (!page) return null;
  return {
    platform, version: WEB_APP_VERSION, minSupported: WEB_APP_VERSION,
    downloadPageUrl: page, downloadUrl: null, fileSize: null, sha256: null,
    notes: ['A app instala-se agora pelo navegador, com um toque, em qualquer aparelho.'], fixes: [],
    requirements: null, mandatory: true, releasedAt: '2026-12-22T00:00:00.000Z',
  };
}
