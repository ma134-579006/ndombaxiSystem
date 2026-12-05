import { LoginLock } from './kwanza-login-lock';

describe('LoginLock (bloqueio por conta no LPS Kwanza)', () => {
  it('8 senhas erradas bloqueiam a conta 15 min; depois volta a aceitar', () => {
    const l = new LoginLock(8, 15 * 60_000); const t0 = 1_000_000;
    for (let i = 0; i < 7; i++) l.fail('a@x.ao', t0);
    expect(() => l.check('a@x.ao', t0)).not.toThrow();
    l.fail('a@x.ao', t0);
    expect(() => l.check('a@x.ao', t0 + 1000)).toThrow(/Demasiadas tentativas/);
    expect(() => l.check('outro@x.ao', t0 + 1000)).not.toThrow();
    expect(() => l.check('a@x.ao', t0 + 15 * 60_000 + 1)).not.toThrow();
  });
  it('entrada certa limpa a contagem', () => {
    const l = new LoginLock(3); for (let i = 0; i < 2; i++) l.fail('b'); l.ok('b'); l.fail('b'); l.fail('b');
    expect(() => l.check('b')).not.toThrow();
  });
});
