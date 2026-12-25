import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role } from '../rbac/roles.enum';
import { TENANT_ASSIGNABLE_ROLES, assertAssignableRole, isAssignableTenantRole, resolveStaffStore, resolveStaffStores } from './staff.roles';

describe('loja do funcionário', () => {
  const uma = [{ id: 'a' }], duas = [{ id: 'a' }, { id: 'b' }];

  it('com várias lojas, quem atende ou gere uma loja tem de ter a sua', () => {
    for (const r of [Role.STORE_MANAGER, Role.SHIFT_SUPERVISOR, Role.CASHIER, Role.ATTENDANT]) {
      expect(() => resolveStaffStore(r, undefined, duas)).toThrow('Escolha a loja');
      expect(resolveStaffStore(r, 'b', duas)).toBe('b');
    }
  });

  it('a direção pode ficar com todas; com uma só loja nada muda', () => {
    expect(resolveStaffStore(Role.COMPANY_ADMIN, null, duas)).toBeNull();
    expect(resolveStaffStore(Role.REGIONAL_MANAGER, '', duas)).toBeNull();
    expect(resolveStaffStore(Role.CASHIER, undefined, uma)).toBeNull();
  });

  it('loja desativada ou inventada é recusada', () => {
    expect(() => resolveStaffStore(Role.CASHIER, 'z', duas)).toThrow('não existe');
  });
});

describe('funcionário em várias lojas', () => {
  const lojas = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const c = Role.CASHIER;

  it('trabalha em várias: fica a loja de base e a lista de todas', () => {
    expect(resolveStaffStores(c, { storeId: 'a', storeIds: ['b', 'a', 'b'] }, { store_id: null }, lojas)).toEqual({ storeId: 'a', storeIds: ['a', 'b'] });
    expect(resolveStaffStores(c, { storeIds: ['c', 'b'] }, { store_id: 'a' }, lojas)).toEqual({ storeId: 'c', storeIds: ['c', 'b'] });
    expect(resolveStaffStores(c, { storeId: 'a', storeIds: [] }, { store_id: 'a', store_ids: ['a', 'b'] }, lojas)).toEqual({ storeId: 'a', storeIds: null });
  });

  it('transferir para uma loja nova tira-o das antigas; entre as suas, mantém-nas', () => {
    expect(resolveStaffStores(c, { storeId: 'c' }, { store_id: 'a', store_ids: ['a', 'b'] }, lojas)).toEqual({ storeId: 'c', storeIds: null });
    expect(resolveStaffStores(c, { storeId: 'b' }, { store_id: 'a', store_ids: ['a', 'b'] }, lojas)).toEqual({ storeId: 'b', storeIds: ['b', 'a'] });
    expect(resolveStaffStores(c, { storeId: 'c', storeIds: ['c', 'a'] }, { store_id: 'a' }, lojas)).toEqual({ storeId: 'c', storeIds: ['c', 'a'] });
  });

  it('a direção não tem lista; uma loja desativada sai da lista e não se aceita', () => {
    expect(resolveStaffStores(Role.REGIONAL_MANAGER, { storeId: 'a', storeIds: ['a', 'b'] }, { store_id: null }, lojas)).toEqual({ storeId: 'a', storeIds: null });
    expect(resolveStaffStores(Role.SHIFT_SUPERVISOR, {}, { store_id: 'a', store_ids: ['a', 'z', 'b'] }, lojas)).toEqual({ storeId: 'a', storeIds: ['a', 'b'] });
    expect(() => resolveStaffStores(c, { storeId: 'a', storeIds: ['a', 'z'] }, { store_id: 'a' }, lojas)).toThrow('desativada');
    expect(() => resolveStaffStores(c, { storeId: null }, { store_id: 'a' }, lojas)).toThrow('Escolha a loja');
  });
});

describe('staff.roles', () => {
  it('os papéis atribuíveis não incluem SUPER_ADMIN', () => {
    expect(TENANT_ASSIGNABLE_ROLES).not.toContain(Role.SUPER_ADMIN);
    expect(TENANT_ASSIGNABLE_ROLES).toContain(Role.COMPANY_ADMIN);
    expect(TENANT_ASSIGNABLE_ROLES).toContain(Role.ATTENDANT);
  });

  it('isAssignableTenantRole valida papéis de empresa', () => {
    expect(isAssignableTenantRole('CASHIER')).toBe(true);
    expect(isAssignableTenantRole('SUPER_ADMIN')).toBe(false);
    expect(isAssignableTenantRole('NAO_EXISTE')).toBe(false);
  });

  it('COMPANY_ADMIN pode atribuir qualquer papel de empresa', () => {
    expect(assertAssignableRole(Role.COMPANY_ADMIN, Role.CASHIER)).toBe(Role.CASHIER);
    expect(assertAssignableRole(Role.COMPANY_ADMIN, Role.COMPANY_ADMIN)).toBe(Role.COMPANY_ADMIN);
  });

  it('rejeita atribuir SUPER_ADMIN (BadRequest)', () => {
    expect(() => assertAssignableRole(Role.COMPANY_ADMIN, 'SUPER_ADMIN')).toThrow(BadRequestException);
  });

  it('impede escalada de privilégios (Forbidden)', () => {
    // STORE_MANAGER (nível 3) não pode criar um COMPANY_ADMIN (nível 1)
    expect(() => assertAssignableRole(Role.STORE_MANAGER, Role.COMPANY_ADMIN)).toThrow(
      ForbiddenException,
    );
    // mas pode criar papéis de nível igual ou inferior
    expect(assertAssignableRole(Role.STORE_MANAGER, Role.CASHIER)).toBe(Role.CASHIER);
    expect(assertAssignableRole(Role.STORE_MANAGER, Role.STORE_MANAGER)).toBe(Role.STORE_MANAGER);
  });

  it('rejeita papel desconhecido (BadRequest)', () => {
    expect(() => assertAssignableRole(Role.COMPANY_ADMIN, 'XPTO')).toThrow(BadRequestException);
  });
});
