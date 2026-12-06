import { StorefrontController, PRIVATE_ORDER_FIELDS } from './storefront.controller';

/** AUD-004: o acompanhamento PÚBLICO da encomenda não expõe dados pessoais nem campos internos. */
describe('StorefrontController.track — dados pessoais', () => {
  it('remove email, telefone, NIF, GPS e campos internos; mantém o que o ecrã usa', async () => {
    const order = {
      id: 'o1', order_number: 'WEB/2026/0001', customer_name: 'Ana', status: 'PENDING', gross_total: '10.00', items: [],
      customer_id: 'c1', customer_email: 'ana@x.ao', customer_phone: '923000000', customer_tax_id: '5000000000',
      geo_lat: -8.8, geo_lng: 13.2, geo_accuracy: 5, geo_updated_at: 'x', geo_consent: true,
      admin_seen_at: 'x', admin_hidden_at: null, affiliate_customer_id: 'a', affiliate_code: 'AF1',
      shipping_address: 'Rua X', internal_note: 'nota interna', coluna_futura: 'segredo',
    };
    const ctrl = Object.assign(Object.create(StorefrontController.prototype), {
      resolver: { resolveByCode: async () => ({ schema: 't' }) },
      orders: { get: async () => ({ ...order }) },
    }) as StorefrontController;
    const out = (await ctrl.track('loja', 'o1')) as Record<string, unknown>;
    for (const k of PRIVATE_ORDER_FIELDS) expect(out).not.toHaveProperty(k);
    // Lista de permissão: morada e colunas desconhecidas/futuras também não saem.
    for (const k of ['shipping_address', 'internal_note', 'coluna_futura']) expect(out).not.toHaveProperty(k);
    expect(out).toMatchObject({ order_number: 'WEB/2026/0001', customer_name: 'Ana', status: 'PENDING', gross_total: '10.00' });
  });
});
