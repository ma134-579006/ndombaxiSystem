import { AiConfigService } from './ai-config.service';

/** Troca automática quando a quota acaba: outro modelo na mesma chave (Gemini). */
describe('AiConfigService — reserva de modelo quando a quota acaba', () => {
  const svc = Object.create(AiConfigService.prototype) as AiConfigService;
  const overrides = () => (svc as unknown as { modelOverride: Map<string, unknown> }).modelOverride;
  beforeEach(() => { (svc as unknown as { modelOverride: Map<string, unknown> }).modelOverride = new Map(); });
  (svc as unknown as { logger: { warn(): void } }).logger = { warn: () => undefined };
  const gemini = { id: 'g1', name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash' } as never;
  const groq = { id: 'q1', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama' } as never;

  it('reconhece erros de quota', () => {
    expect(AiConfigService.isQuotaError(new Error('Provedor de IA respondeu 429: RESOURCE_EXHAUSTED'))).toBe(true);
    expect(AiConfigService.isQuotaError(new Error('Provedor de IA respondeu 500: interno'))).toBe(false);
  });
  it('quota do modelo esgotada → usa o modelo de reserva na mesma chave', async () => {
    const used: string[] = [];
    const r = await svc.withModelFallback(gemini, 'k', async (p) => {
      used.push((p as { model: string }).model);
      if ((p as { model: string }).model === 'gemini-3.5-flash') throw new Error('Provedor de IA respondeu 429: quota');
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(used).toEqual(['gemini-3.5-flash', 'gemini-3.5-flash-lite']);
  });
  it('reserva também esgotada → volta primeiro ao modelo configurado', async () => {
    overrides().set('g1', { model: 'gemini-3.5-flash-lite', until: Date.now() + 60_000, orig: 'gemini-3.5-flash' });
    const used: string[] = [];
    const reserve = { ...(gemini as object), model: 'gemini-3.5-flash-lite' } as never;
    const r = await svc.withModelFallback(reserve, 'k', async (p) => {
      used.push((p as { model: string }).model);
      if ((p as { model: string }).model === 'gemini-3.5-flash-lite') throw new Error('Provedor de IA respondeu 429: quota');
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(used).toEqual(['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
    expect(overrides().has('g1')).toBe(false);
  });
  it('erro que não é de quota → não troca de modelo', async () => {
    await expect(svc.withModelFallback(gemini, 'k', async () => { throw new Error('Provedor de IA respondeu 401: chave'); })).rejects.toThrow('401');
  });
  it('provedor que não é Gemini → sem modelos de reserva (passa ao provedor seguinte)', async () => {
    await expect(svc.withModelFallback(groq, 'k', async () => { throw new Error('Provedor de IA respondeu 429'); })).rejects.toThrow('429');
  });
});
