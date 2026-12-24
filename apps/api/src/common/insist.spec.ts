import { insist } from './insist';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('insist: trabalho que não pode perder-se', () => {
  it('à primeira, não repete', async () => {
    const w = jest.fn(async () => undefined); await insist('x', w, [1]); await pause(20); expect(w).toHaveBeenCalledTimes(1);
  });
  it('falha duas vezes e fica feito à terceira, sem dar erro a quem chamou', async () => {
    let n = 0; const w = jest.fn(async () => { if (++n < 3) throw new Error('sem ligação'); });
    await expect(insist('x', w, [1, 1, 1])).resolves.toBeUndefined(); await pause(60); expect(w).toHaveBeenCalledTimes(3);
  });
  it('desiste no fim das tentativas', async () => {
    const w = jest.fn(async () => { throw new Error('nunca'); }); await insist('x', w, [1, 1]); await pause(60); expect(w).toHaveBeenCalledTimes(3);
  });
});
