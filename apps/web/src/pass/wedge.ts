import { passFromScan } from './passCode';

/**
 * TECLAS DE UM LEITOR USB OU BLUETOOTH → pass. Não depende da velocidade, do Enter no fim nem do
 * idioma do teclado: o pass reconhece-se pela sua forma (77 + 26 algarismos, ou LPS + 17), que
 * ninguém escreve por acaso. Guarda-se o que cada tecla escreve e também a tecla física, porque
 * um leitor configurado para outro idioma troca letras e algarismos (ex.: «&é"» em vez de «123»).
 */
export interface Stroke { key: string; code: string; at: number }
/** Pausa a partir da qual é outra leitura (há leitores Bluetooth muito lentos). */
export const PAUSE = 1200;

const physical = (code: string) => /^Key([A-Z])$/.exec(code)?.[1] ?? /^(?:Digit|Numpad)(\d)$/.exec(code)?.[1] ?? '';
const TAIL = [/77\d{26}$/, /LPS[A-Z2-9]{17}$/];

export function createWedge() {
  let typed = '', keys = '', last = 0;
  return {
    reset() { typed = ''; keys = ''; },
    /** Junta uma tecla; devolve o pass se acabou de ficar completo. */
    push(s: Stroke): string | null {
      if (s.at - last > PAUSE) { typed = ''; keys = ''; }
      last = s.at;
      if (s.key.length === 1) typed = (typed + s.key.toUpperCase()).slice(-80);
      keys = (keys + physical(s.code)).slice(-80);
      for (const text of [typed.replace(/[^A-Z0-9]/g, ''), keys]) {
        for (const re of TAIL) { const m = re.exec(text); const code = m ? passFromScan(m[0]) : null; if (code) return code; }
      }
      return null;
    },
  };
}
