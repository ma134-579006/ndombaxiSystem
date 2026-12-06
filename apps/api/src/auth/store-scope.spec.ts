import { ForbiddenException } from '@nestjs/common';
import { assertOwnStore } from './store-scope';

/** AUD-003: gerente de UMA loja não movimenta stock de outra (quebras, contagens, transferências). */
describe('assertOwnStore', () => {
  const gerente = { sub: 'g', role: 'STORE_MANAGER', storeId: 'loja-1' } as never;
  it('aceita a própria loja', () => expect(() => assertOwnStore(gerente, 'loja-1')).not.toThrow());
  it('recusa outra loja', () => expect(() => assertOwnStore(gerente, 'loja-2')).toThrow(ForbiddenException));
  it('direção (sem loja própria) e regional não ficam restritos', () => {
    expect(() => assertOwnStore({ sub: 'a', role: 'COMPANY_ADMIN', storeId: null } as never, 'loja-2')).not.toThrow();
    expect(() => assertOwnStore({ sub: 'r', role: 'REGIONAL_MANAGER', storeId: 'loja-1' } as never, 'loja-2')).not.toThrow();
  });
});
