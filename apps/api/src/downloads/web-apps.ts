import type { Platform, PublicRelease } from './downloads.service';

/**
 * O LPS KWANZA PASSOU A INSTALAR-SE PELO NAVEGADOR (só ele: o LPS Vendas e a LPS Loja
 * continuam com os seus instaladores).
 *
 * Já não há APK nem EXE novos do Kwanza. As apps antigas perguntam aqui a versão e,
 * desde a primeira, fazem sempre o mesmo com a resposta: versão maior do que a delas →
 * bloqueiam; sem `sha256` nem `downloadUrl` → mostram só o botão «Atualizar Agora», que
 * abre `downloadPageUrl` no navegador do aparelho. Basta isso para TODAS passarem
 * obrigatoriamente para a instalação nova, sem descarregar mais nenhum ficheiro.
 */
export const WEB_APP_VERSION = '4.0.0'; // acima de qualquer APK/EXE publicado (3.5.x)
const SITE = 'https://loja.lpsvendas.com.de';

const PAGES: Partial<Record<Platform, string>> = {
  // Nunca `/kwanza` direto: no Android esse caminho está registado pela app antiga, que voltava a abrir-se.
  'android-kwanza': `${SITE}/?instalar=kwanza&antiga=1`,
  'windows-kwanza': `${SITE}/?instalar=kwanza&antiga=1`,
};

/** O que a app antiga recebe; `null` = continua a ter instalador próprio (LPS Vendas, LPS Loja). */
export function webAppRelease(platform: Platform): PublicRelease | null {
  const page = PAGES[platform];
  if (!page) return null;
  return {
    platform, version: WEB_APP_VERSION, minSupported: WEB_APP_VERSION,
    downloadPageUrl: page, downloadUrl: null, fileSize: null, sha256: null,
    notes: ['A app instala-se agora pelo navegador, com um toque, em qualquer aparelho.'], fixes: [],
    requirements: null, mandatory: true, releasedAt: '2026-12-22T00:00:00.000Z',
  };
}
