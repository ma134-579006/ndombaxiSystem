import type { AiProvider } from '@prisma/client';
import { encryptSecret } from '../common/crypto/secret-box';
import { AiConfigService } from './ai-config.service';

const KEY = 'chave-de-teste-com-mais-de-32-caracteres-xx';
const p = (over: Partial<AiProvider>): AiProvider => ({
  id: 'p', name: 'P', adapter: 'openai', capabilities: ['CHAT'], baseUrl: 'https://x', model: null, voice: null,
  apiKeyEnc: null, headers: null, settings: null, isActive: true, isDefault: false, priority: 100,
  createdAt: new Date(), updatedAt: new Date(), ...over,
} as AiProvider);
const svc = (rows: AiProvider[]) => new AiConfigService({ aiProvider: { findMany: async () => rows } } as never, { get: () => KEY } as never);

/** Quota do chat esgotada → troca sozinho para as chaves Gemini configuradas para voz/imagem. */
describe('AiConfigService — chaves Gemini de voz/imagem como reserva do chat', () => {
  const groq = p({ id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', apiKeyEnc: encryptSecret('gsk', KEY) });
  const tts = p({ id: 'tts', name: 'Gemini voz', capabilities: ['TTS', 'STT'], baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKeyEnc: encryptSecret('AIza-voz', KEY) });
  const other = p({ id: 'img', name: 'Imagem', capabilities: ['IMAGE'], baseUrl: 'https://api.openai.com/v1', apiKeyEnc: encryptSecret('sk-img', KEY) });

  it('acrescenta a chave Gemini de voz no FIM da fila do chat, com id próprio e modelo de texto', async () => {
    const out = await svc([groq, tts, other]).resolveAllForCapability('CHAT');
    expect(out.map((r) => r.provider.id)).toEqual(['groq', 'tts:chat']);
    expect(out[1].provider.baseUrl).toBe(AiConfigService.GEMINI_OPENAI);
    expect(out[1].provider.model).toBe('gemini-2.5-flash');
    expect(out[1].apiKey).toBe('AIza-voz');
  });
  it('não repete uma chave que já serve o chat', async () => {
    const gchat = p({ id: 'gchat', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKeyEnc: encryptSecret('AIza-voz', KEY) });
    const out = await svc([gchat, tts]).resolveAllForCapability('CHAT');
    expect(out.map((r) => r.provider.id)).toEqual(['gchat']);
  });
  it('as outras capacidades não mudam', async () => {
    const out = await svc([groq, tts]).resolveAllForCapability('TTS');
    expect(out.map((r) => r.provider.id)).toEqual(['tts']);
  });
});
