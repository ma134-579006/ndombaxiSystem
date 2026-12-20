import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { encryptSms, smsNumber, SmsService, smsText } from './sms.service';
import type { IntegrationsService } from './integrations.service';

describe('SMS pelo telemóvel da empresa', () => {
  const calls: { auth: string; body: Record<string, unknown> }[] = [];
  const real = global.fetch;
  let status = 202;
  const make = (settings: Record<string, unknown> = {}, secret: string | null = 'senha') => new SmsService({
    getActive: async () => ({ key: 'SMS', environment: 'PRODUCTION', baseUrl: null, secret, settings: { username: 'utilizador', ...settings } }),
  } as unknown as IntegrationsService);
  beforeEach(() => {
    calls.length = 0; status = 202;
    global.fetch = (async (_u: string, i: { headers: Record<string, string>; body: string }) => {
      calls.push({ auth: i.headers.authorization, body: JSON.parse(i.body) });
      return new Response('{}', { status });
    }) as unknown as typeof fetch;
  });
  afterAll(() => { global.fetch = real; });

  it('número: telemóvel de Angola em +244; fixos e lixo não', () => {
    expect(smsNumber('923 456 789')).toBe('+244923456789');
    expect(smsNumber('00244923456789')).toBe('+244923456789');
    expect(smsNumber('222 123 456')).toBeNull();
    expect(smsNumber('12')).toBeNull();
    expect(smsNumber(null)).toBeNull();
  });

  it('texto sem acentos nem símbolos (cabe em menos SMS)', () => {
    expect(smsText('Açúcar «fino» — 1 200 Kz…')).toBe('Acucar "fino" - 1 200 Kz...');
    expect(smsText('x'.repeat(500)).length).toBe(300);
  });

  it('códigos têm prioridade máxima e vão para o número certo', async () => {
    expect(await make().send('923456789', 'Código 123456', 'code')).toBe(true);
    expect(calls[0].body).toMatchObject({ textMessage: { text: 'Codigo 123456' }, phoneNumbers: ['+244923456789'], priority: 110, isEncrypted: false });
    expect(calls[0].auth).toBe(`Basic ${Buffer.from('utilizador:senha').toString('base64')}`);
  });

  it('outros avisos: só quando o WhatsApp falhou, salvo «sim»/«não»', async () => {
    expect(await make().send('923456789', 'a', 'other', true)).toBe(false);
    expect(await make().send('923456789', 'a', 'other', false)).toBe(true);
    expect(await make({ others: 'sim' }).send('923456789', 'a', 'other', true)).toBe(true);
    expect(await make({ others: 'não' }).send('923456789', 'a', 'other', false)).toBe(false);
    expect(await make().send('923456789', 'a', 'order', true)).toBe(true);
  });

  it('limites: 6 códigos por hora por número; o máximo diário não trava os códigos', async () => {
    const s = make({ perDay: '2' });
    expect([await s.send('923000001', 'a', 'order'), await s.send('923000002', 'a', 'order'), await s.send('923000003', 'a', 'order')]).toEqual([true, true, false]);
    expect(await s.send('923000003', 'a', 'code')).toBe(true);
    const c = make();
    const r: boolean[] = [];
    for (let i = 0; i < 7; i++) r.push(await c.send('923456789', 'a', 'code'));
    expect(r).toEqual([true, true, true, true, true, true, false]);
  });

  it('senha errada ou sem configuração → não enviado', async () => {
    status = 401;
    expect(await make().send('923456789', 'a', 'code')).toBe(false);
    expect(await make({}, null).send('923456789', 'a', 'code')).toBe(false);
  });

  it('com frase secreta, texto e número seguem cifrados no formato da app', async () => {
    const open = (v: string) => {
      const [, alg, it, salt, data] = v.split('$');
      expect(alg).toBe('aes-256-cbc/pbkdf2-sha1');
      const iv = Buffer.from(salt, 'base64');
      const d = createDecipheriv('aes-256-cbc', pbkdf2Sync('frase secreta', iv, Number(it.slice(2)), 32, 'sha1'), iv);
      return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
    };
    expect(open(await encryptSms('ola', 'frase secreta'))).toBe('ola');
    await make({}, 'senha frase secreta').send('923456789', 'Código 1', 'code');
    const b = calls[0].body as { textMessage: { text: string }; phoneNumbers: string[]; isEncrypted: boolean };
    expect(b.isEncrypted).toBe(true);
    expect(open(b.textMessage.text)).toBe('Codigo 1');
    expect(open(b.phoneNumbers[0])).toBe('+244923456789');
    expect(calls[0].auth).toBe(`Basic ${Buffer.from('utilizador:senha').toString('base64')}`);
  });
});
