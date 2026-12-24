import { FiscalEngineService, printableOutput } from './fiscal-engine.service';
import { VendusClient, type FetchLike } from './vendus.client';
import { webPaymentType } from '../ecommerce/orders.service';

describe('loja online / associados → forma de pagamento do motor Vendus', () => {
  it.each([
    ['CASH', 'CASH'],
    ['BANK_TRANSFER', 'TRANSFER'],
    ['MULTICAIXA_EXPRESS', 'EXPRESS'],
    ['REFERENCE', 'REFERENCE'],
    ['card', 'CARD'],
    [null, 'TRANSFER'],
    ['QUALQUER', 'TRANSFER'],
  ])('%s → %s', (inp, out) => expect(webPaymentType(inp)).toBe(out));
});

describe('talão imprimível devolvido pelo Vendus', () => {
  it('HTML directo em output_data', () => {
    expect(printableOutput({ output: 'html', output_data: '<html><body>FR 1</body></html>' }, 'html')).toContain('FR 1');
  });
  it('HTML em base64', () => {
    const b64 = Buffer.from('<html><body>FR 2</body></html>').toString('base64');
    expect(printableOutput({ output: 'html', output_data: b64 }, 'html')).toContain('FR 2');
  });
  it('ESC/POS em base64 mantém-se base64', () => {
    const b64 = Buffer.from('\x1b@FR 3\n\x1dVB\x00', 'binary').toString('base64');
    expect(Buffer.from(printableOutput({ output: 'escpos', output_data: b64 }, 'escpos')!, 'base64')[0]).toBe(0x1b);
  });
  it('ESC/POS em bruto → convertido para base64', () => {
    const out = printableOutput({ output: 'escpos', output_data: '\x1b@FR 4' }, 'escpos')!;
    expect(Buffer.from(out, 'base64').toString('binary')).toBe('\x1b@FR 4');
  });
  it('sem conteúdo → null (nunca um talão inventado)', () => {
    expect(printableOutput({ output: 'html' }, 'html')).toBeNull();
    expect(printableOutput({}, 'escpos')).toBeNull();
  });
});

describe('pedido do talão ao Vendus', () => {
  it('GET documents/{id}/ com output, output_version e register_id (chave só no cabeçalho)', async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push(url);
      expect((init as any)?.headers?.Authorization).toBe('Bearer k-1234567890');
      const body = JSON.stringify({ id: 7, output: 'html', output_data: '<p>x</p>' });
      return { status: 200, headers: { get: () => null }, text: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const api = new VendusClient({ baseUrl: 'https://www.vendus.co.ao/ws', version: '1.1', apiKey: 'k-1234567890', fetchImpl });
    const r = await api.documentOutput('7', { output: 'html', version: 'DUPLICATE', registerId: '9' });
    expect(r.ok).toBe(true);
    const u = new URL(calls[0]);
    expect(u.pathname).toBe('/ws/v1.1/documents/7/');
    expect(u.searchParams.get('output')).toBe('html');
    expect(u.searchParams.get('output_version')).toBe('SECOND');
    expect(u.searchParams.get('register_id')).toBe('9');
    expect(calls[0]).not.toContain('k-1234567890');
  });
});

describe('operador no talão', () => {
  it('vê e desliga a linha do Vendus, só nos modelos que a mostram', async () => {
    const modelos: Record<string, Record<string, unknown>> = { 21: { id: 21, title: 'Talão', show_operator: 'yes' }, 22: { id: 22, title: 'A4', show_operator: 'no' } }, mudou: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      const id = /receipts\/(\d+)/.exec(url)?.[1]; if (id && init.method === 'PATCH') { mudou.push(`${id} ${init.body}`); Object.assign(modelos[id], JSON.parse(init.body!)); }
      const corpo = id ? modelos[id] : Object.values(modelos).map((m) => ({ id: m.id, title: m.title }));
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(corpo), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const v = new VendusClient({ baseUrl: 'https://www.vendus.co.ao/ws', version: '1.1', apiKey: 'k'.repeat(20), fetchImpl });
    const s = Object.assign(Object.create(FiscalEngineService.prototype), { linked: async () => v, companyBySchema: async () => ({ id: 'e' }), audit: { record: async () => undefined } }) as FiscalEngineService;
    expect(await s.receiptOperator('t')).toEqual({ shown: true, models: [{ id: '21', title: 'Talão', shown: true }, { id: '22', title: 'A4', shown: false }] });
    expect((await s.setReceiptOperator('t', false, { id: 'u', name: 'Ana' })).shown).toBe(false);
    expect(mudou).toEqual(['21 {"show_operator":"no"}']);
  });
  it('na API 1.2 a opção vai dentro de «show», e um pedido que o Vendus ignora não passa por feito', async () => {
    const enviado: string[] = [];
    const ligado = (ignora: boolean) => {
      const modelo = { id: 5, title: 'Talão', show: { operator: 'yes' } };
      const fetchImpl: FetchLike = async (url, init) => {
        if (init.method === 'PATCH') { enviado.push(String(init.body)); if (!ignora) Object.assign(modelo, JSON.parse(init.body!)); }
        return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(/receipts\/\d/.test(url) ? modelo : [{ id: 5, title: 'Talão' }]), arrayBuffer: async () => new ArrayBuffer(0) };
      };
      const v = new VendusClient({ baseUrl: 'https://www.vendus.co.ao/ws', version: '1.2', apiKey: 'k'.repeat(20), fetchImpl });
      return Object.assign(Object.create(FiscalEngineService.prototype), { linked: async () => v, companyBySchema: async () => ({ id: 'e' }), audit: { record: async () => undefined } }) as FiscalEngineService;
    };
    expect((await ligado(false).setReceiptOperator('t', false, { id: 'u', name: 'Ana' })).shown).toBe(false);
    expect(enviado).toEqual(['{"show":{"operator":"no"}}']);
    await expect(ligado(true).setReceiptOperator('t', false, { id: 'u', name: 'Ana' })).rejects.toThrow('não mudou o modelo «Talão»');
  });
});
