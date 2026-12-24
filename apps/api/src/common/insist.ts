import { Logger } from '@nestjs/common';

const log = new Logger('Repetir');

/**
 * Trabalho que não pode perder-se nem atrasar a resposta (ex.: a comissão de um associado depois da encomenda feita). A 1.ª vez é
 * já; se falhar, repete-se sozinho passados `waits` ms. Antes o erro era engolido e ninguém sabia. `work` tem de poder correr outra
 * vez sem contar a dobrar. Nunca atira erro.
 */
export async function insist(name: string, work: () => Promise<unknown>, waits: readonly number[] = [5_000, 30_000, 120_000]): Promise<void> {
  try { await work(); } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (!waits.length) { log.error(`${name}: não ficou feito — ${why}`); return; }
    log.warn(`${name}: falhou, repete daqui a ${Math.round(waits[0] / 1000)} s — ${why}`);
    setTimeout(() => void insist(name, work, waits.slice(1)), waits[0]).unref?.();
  }
}
