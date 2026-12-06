import { sameName } from './nif-reverify.service';

describe('sameName (confirmação automática do NIF)', () => {
  it('confirma quando as palavras do nome da conta estão no nome oficial (sem acentos/maiúsculas)', () => {
    expect(sameName('MANUEL MBALA TOMAS NDOMBAXI', 'Manuel Mbala Tomás Ndombaxi')).toBe(true);
    expect(sameName('MANUEL MBALA TOMAS NDOMBAXI', 'Manuel Tomás Ndombaxi')).toBe(true);
    expect(sameName('ANA SILVA', 'Ana Silva')).toBe(true);
  });
  it('não confirma NIF de outra pessoa nem nomes de uma só palavra', () => {
    expect(sameName('MANUEL MBALA TOMAS NDOMBAXI', 'João Pedro')).toBe(false);
    expect(sameName('MANUEL MBALA TOMAS NDOMBAXI', 'Manuel')).toBe(false);
    expect(sameName('MANUEL MBALA TOMAS NDOMBAXI', 'Manuel Mbala')).toBe(false);
  });
});
