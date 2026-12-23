/**
 * MODELOS GRATUITOS, do mais inteligente para o mais leve. O dono do sistema decidiu usar SÓ planos gratuitos: nenhum modelo
 * pago entra nestas listas. Cada modelo tem a sua quota na mesma chave: quando a de um acaba, passa-se ao seguinte sozinho.
 * Fontes (23/12/2026): aistudio.google.com/docs/models e /docs/pricing; console.groq.com/docs/models, /rate-limits e /deprecations;
 * integrate.api.nvidia.com/v1/models. NVIDIA: a chave gratuita é para experimentar (uso em produção pede licença): serve de reserva.
 * Ao sair um modelo novo: pô-lo no lugar certo, depois de confirmar que é grátis.
 */
export type FreeHost = 'gemini' | 'groq' | 'nvidia';
export const FREE_MODELS: Record<FreeHost, readonly string[]> = {
  gemini: ['gemini-helium', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  groq: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
  nvidia: ['nvidia/nemotron-3-ultra-550b-a55b', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'minimaxai/minimax-m3.1-flash', 'qwen/qwen4-35b-a3b'],
};
/** Respostas curtas e em grande número (WhatsApp, classificar pedidos): os leves primeiro, para poupar a quota dos melhores. */
export const FAST_MODELS: Record<FreeHost, readonly string[]> = {
  gemini: ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-helium'],
  groq: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b'],
  nvidia: ['z-ai/glm-5.3-flash', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b', 'minimaxai/minimax-m3.1-flash'],
};

/**
 * Modelos retirados ou que deixaram de ser gratuitos. A Google aceita alguns nomes antigos, mas manda-os em silêncio para o
 * modelo MAIS FRACO (gemini-2.5-flash → gemini-3.5-flash-lite); no Groq os Llama 3 passaram a ser só para empresas.
 */
const RETIRED: Record<FreeHost, RegExp> = {
  gemini: /^(models\/)?gemini-([12](\.\d+)?-|pro|flash|3-pro-preview|3-flash-preview|3\.5-flash$|4-argon)/i,
  groq: /^(llama|meta-llama\/|mixtral|gemma|deepseek|moonshotai\/|groq\/compound|qwen-|qwen\/qwen(3-|3\.6))/i,
  nvidia: /^(meta\/llama|mistralai\/|deepseek-ai\/deepseek-(r1|v3)|qwen\/qwen[23]|google\/gemma-2|nvidia\/(llama|nemotron-4|nemotron-mini))/i,
};

export function freeHost(p: { baseUrl: string }): FreeHost | null {
  let host = ''; try { host = new URL(p.baseUrl).host; } catch { return null; }
  return host === 'generativelanguage.googleapis.com' ? 'gemini' : host === 'api.groq.com' ? 'groq' : /(^|\.)api\.nvidia\.com$/.test(host) ? 'nvidia' : null;
}
export const isGemini = (p: { baseUrl: string }): boolean => freeHost(p) === 'gemini';
export const isGroq = (p: { baseUrl: string }): boolean => freeHost(p) === 'groq';

/** O modelo a usar de verdade: vazio ou retirado → o primeiro gratuito da lista; outro escolhido no painel respeita-se. */
export function currentModel(p: { baseUrl: string; model: string | null }, fast = false): string | null {
  const h = freeHost(p); if (!h) return p.model;
  const m = (p.model ?? '').trim().replace(/^models\//, '');
  return !m || RETIRED[h].test(m) ? (fast ? FAST_MODELS : FREE_MODELS)[h][0] : m;
}

/** Pensa antes de responder (não se consegue desligar): o pensamento gasta tokens da resposta. */
export const thinks = (model: string | null | undefined): boolean => /^gemini-(helium|neon|[3-9])/i.test(model ?? '');

/**
 * Tamanho máximo de um pedido, em letras (≈ 3,5 por token). O plano gratuito do Groq só aceita 8 mil tokens por MINUTO:
 * um pedido maior é sempre recusado, por isso para ele o agente manda uma versão compacta.
 */
export const maxRequestChars = (p: { baseUrl: string }): number | null => isGroq(p) ? 19_000 : null;
