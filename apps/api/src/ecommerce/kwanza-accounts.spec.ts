import { erasedFields, newCode, tempPassword } from './kwanza-accounts';

describe('contas dos associados', () => {
  it('eliminar apaga os dados pessoais e deixa a conta marcada', () => {
    const e = erasedFields('3f2a9c10-aaaa-bbbb-cccc-123456789abc');
    expect(e.status).toBe('DELETED');
    expect(e.name).toBe('Conta eliminada');
    expect(e.email).toBeNull(); expect(e.taxId).toBeNull(); expect(e.documentUrl).toBeNull(); expect(e.photoUrl).toBeNull();
    expect(e.phone).toMatch(/^eliminado-[0-9a-f]{12}$/);
    expect(e.favorites).toEqual([]); expect(e.interests).toEqual([]);
  });
  it('dois associados eliminados não chocam no telefone', () => {
    expect(erasedFields('11111111-0000-0000-0000-000000000000').phone).not.toBe(erasedFields('22222222-0000-0000-0000-000000000000').phone);
  });
  it('código de 6 e senha temporária de 8, sem caracteres ambíguos', () => {
    expect(newCode()).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(tempPassword()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
});
