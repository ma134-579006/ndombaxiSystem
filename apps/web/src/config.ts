/** API de produção — recurso de último recurso quando o build não injeta a URL. */
import { CLOUD_HOSTS, rememberedCloudApi, watchCloudApi } from './cloudApi';
/** API na NUVEM: escolhida automaticamente entre o Render e o Railway (ver cloudApi.ts). */
let PROD_API_URL = rememberedCloudApi();
/**
 * Endereços de API ANTIGOS (serviços do Render já apagados). O Cloudflare Pages
 * ainda pode injetar um destes em VITE_API_URL — por exemplo nos builds de
 * PREVIEW, cuja variável ficou com o serviço antigo quando a API mudou de
 * serviço no Render. Sem acesso ao painel do Cloudflare, é o código que se
 * adapta: um endereço retirado é trocado pela API atual.
 */
// Qualquer endereço da nuvem (atual ou antigo) segue a escolha automática.
const RETIRED_API_HOSTS = CLOUD_HOSTS;
function envApiUrl(): string | undefined {
  const v = import.meta.env.VITE_API_URL as string | undefined;
  if (!v) return undefined;
  return RETIRED_API_HOSTS.some((h) => v.includes(h)) ? PROD_API_URL : v;
}

// A URL da API é injetada no build (VITE_API_URL). Quando NÃO é injetada:
//   • no site (navegador)          → localhost:3000 (ambiente de desenvolvimento);
//   • numa app instalada (nativa)  → PRODUÇÃO, NUNCA localhost.
// CAUSA-RAIZ de "Sem ligação ao servidor": os bundles do desktop foram compilados
// sem VITE_API_URL e ficaram a apontar para `localhost:3000` — inalcançável na
// máquina do cliente, logo todos os pedidos falhavam. Uma app instalada nunca
// deve falar com localhost nesta fase (não há servidor local ainda), por isso a
// resolução cai na produção. Torna a app imune a um erro de build (defensivo).
// `||` (não `??`): trata env indefinido E vazio como "não injetado". Sem chamadas
// de método na esquerda, para o minificador poder dobrar a constante do build.
/**
 * SERVIDOR LOCAL primeiro, se existir.
 *
 * O Electron injeta aqui `http://127.0.0.1:<porta>` quando o LPS Vendas Local
 * Server está a correr — e é isso que permite trabalhar sem internet, porque a
 * escrita deixa de depender da nuvem. Quando não existe (site, Android, ou um
 * posto onde o servidor local não arrancou), fica tudo exatamente como antes.
 */
function hostApiUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { ndombaxi?: { apiUrl?: string | null } };
  return w.ndombaxi?.apiUrl ?? null;
}

/** A NUVEM (nunca o servidor local): destino da sincronização em segundo plano. */
// `import.meta.env.DEV` é CONSTANTE no build: o minificador elimina o ramo de
// desenvolvimento e o literal `localhost:3000` não chega ao bundle (a barreira
// dos builds das apps — prepare-web — procura-o e recusava o build).
export let CLOUD_API_URL = (envApiUrl()
  || (isNativeApp() ? PROD_API_URL : (import.meta.env.DEV ? 'http://localhost:3000' : PROD_API_URL))).replace(/\/$/, '');

export let API_URL = (hostApiUrl()
  || envApiUrl()
  || (isNativeApp() ? PROD_API_URL : (import.meta.env.DEV ? 'http://localhost:3000' : PROD_API_URL))).replace(/\/$/, '');

/** Base da loja online (apps/store). O link partilhável de cada empresa é
 *  `${STORE_URL}/${companyCode}`. Configurável no build via VITE_STORE_URL. */
export const STORE_URL = ((import.meta.env.VITE_STORE_URL as string | undefined) ?? 'https://loja.lpsvendas.com.de').replace(
  /\/$/,
  '',
);

/** Terminal de venda (Caixa / POS, apps/pos). Configurável no build via
 *  VITE_CAIXA_URL. Abre-se com `${CAIXA_URL}/?empresa=<codigo>`. */
export const CAIXA_URL = ((import.meta.env.VITE_CAIXA_URL as string | undefined) ?? 'https://caixa.lpsvendas.com.de').replace(
  /\/$/,
  '',
);

/** Google Sign-In Client ID (público). Configurável via VITE_GOOGLE_CLIENT_ID. */
export const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)
  ?? '522636462932-m67fvuutei11ug355aion1sh00h1k2br.apps.googleusercontent.com';

/** App instalada (Android/iOS via Capacitor OU desktop via Electron)? No site
 *  (navegador) devolve sempre false. Fonte única para não repetir a heurística. */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false; // fora do navegador (teste/SSR)
  const w = window as unknown as {
    ndombaxi?: unknown; __NDOMBAXI_NATIVE__?: boolean;
    Capacitor?: { isNativePlatform?: () => boolean; isNative?: boolean };
  };
  return window.location.protocol === 'ndombaxi:'
    || typeof w.ndombaxi !== 'undefined'
    || w.__NDOMBAXI_NATIVE__ === true
    || (!!w.Capacitor && (typeof w.Capacitor.isNativePlatform === 'function'
      ? w.Capacitor.isNativePlatform()
      : !!w.Capacitor.isNative));
}

/** True quando corre no DESKTOP (Electron), não no móvel (Capacitor). */
function isDesktopApp(): boolean {
  const w = window as unknown as { ndombaxi?: unknown };
  return window.location.protocol === 'ndombaxi:' || typeof w.ndombaxi !== 'undefined';
}

/**
 * Abre o terminal de venda (Caixa). No SITE abre `${CAIXA_URL}` num separador do
 * navegador (como sempre). Na APP a Caixa é OUTRO módulo desta mesma app — troca
 * de módulo em vez de mandar para o website, levando os mesmos parâmetros
 * (empresa/funcionário) para que só peça o PIN do operador.
 *  - Desktop (Electron): `ndombaxi://caixa/index.html?...`
 *  - Móvel (Capacitor):  `../caixa/index.html?...` (mesma origem, pasta ao lado)
 */
export function openCaixaTerminal(params: Record<string, string | undefined> = {}): void {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const query = qs.toString();
  if (isNativeApp()) {
    const base = isDesktopApp() ? 'ndombaxi://caixa/index.html' : '../caixa/index.html';
    window.location.assign(query ? `${base}?${query}` : base);
    return;
  }
  window.open(`${CAIXA_URL}/${query ? `?${query}` : ''}`, '_blank', 'noopener');
}

/* Troca automática Render ⇄ Railway: quem usa a nuvem passa para o servidor que responde. */
if (!import.meta.env.DEV) {
  watchCloudApi(() => PROD_API_URL, (next) => {
    const prev = PROD_API_URL;
    PROD_API_URL = next;
    if (CLOUD_API_URL === prev) CLOUD_API_URL = next;
    if (API_URL === prev) API_URL = next;
  });
}
