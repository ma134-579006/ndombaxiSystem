import { FAST_MODELS, FREE_MODELS, currentModel, freeHost, maxRequestChars, thinks } from './free-models';

const G = 'https://generativelanguage.googleapis.com/v1beta/openai', Q = 'https://api.groq.com/openai/v1';
describe('modelos gratuitos', () => {
  it('Gemini retirado passa ao melhor gratuito (a Google mandava-o para o mais fraco)', () => {
    for (const model of ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash-lite', 'gemini-1.5-pro-latest', 'models/gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-4-argon', '', null]) expect(currentModel({ baseUrl: G, model })).toBe('gemini-helium');
  });
  it('Groq: os Llama deixaram de ser gratuitos; entra o modelo grande e gratuito', () => {
    for (const model of ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'moonshotai/kimi-k2-instruct', 'qwen/qwen3-32b', 'qwen/qwen3.6-27b', 'groq/compound', '', null]) expect(currentModel({ baseUrl: Q, model })).toBe('openai/gpt-oss-120b');
  });
  it('NVIDIA (chave futura): sem modelo escolhido, ou com um já retirado, entra o mais forte da lista', () => {
    const N = 'https://integrate.api.nvidia.com/v1';
    expect(freeHost({ baseUrl: N })).toBe('nvidia');
    for (const model of ['', null, 'meta/llama-3.3-70b-instruct', 'qwen/qwen3-next-80b-a3b-thinking']) expect(currentModel({ baseUrl: N, model })).toBe(FREE_MODELS.nvidia[0]);
    for (const model of FREE_MODELS.nvidia) expect(currentModel({ baseUrl: N, model })).toBe(model);
  });
  it('o que está em vigor respeita-se, tal como a escolha feita no painel; outros fornecedores não se tocam', () => {
    for (const model of [...FREE_MODELS.gemini, 'gemini-4-carbon']) expect(currentModel({ baseUrl: G, model })).toBe(model);
    for (const model of FREE_MODELS.groq) expect(currentModel({ baseUrl: Q, model })).toBe(model);
    expect(currentModel({ baseUrl: 'https://api.openai.com/v1', model: null })).toBeNull();
    expect(freeHost({ baseUrl: 'isto não é um endereço' })).toBeNull();
  });
  it('as listas automáticas nunca têm modelos pagos', () => {
    for (const m of [...FREE_MODELS.gemini, ...FAST_MODELS.gemini]) expect(m).not.toMatch(/carbon|neon|pro/);
  });
  it('o Groq gratuito leva pedidos compactos; os que pensam são reconhecidos', () => {
    expect(maxRequestChars({ baseUrl: Q })).toBeLessThan(8000 * 3.5); expect(maxRequestChars({ baseUrl: G })).toBeNull();
    expect(thinks('gemini-helium')).toBe(true); expect(thinks('gemini-2.5-flash')).toBe(false);
  });
});
