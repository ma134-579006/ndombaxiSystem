import React, { useEffect, useRef, useState } from 'react';
import { IconBackspace, IconCheck, IconShift } from '../components/Icons';

export type KeyboardLayout = 'text' | 'numeric';

interface Props {
  layout: KeyboardLayout;
  submitLabel?: string;
  onInsert(ch: string): void;
  onBackspace(): void;
  onClear(): void;
  onSubmit(): void;
  onHide(): void;
}

const LETTER_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ç'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];
const SYMBOL_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['@', '#', '€', '_', '&', '-', '+', '(', ')', '/'],
  ['$', '%', '=', '*', '"', "'", ':', ';', '!', '?'],
];
const NUMERIC_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];

/**
 * Teclado no ecrã (QWERTY/símbolos ou numérico) para PCs/terminais táteis.
 * Componente controlado: comunica as teclas através das callbacks.
 * Nunca rouba o foco ao campo activo.
 */
export function VirtualKeyboard({
  layout,
  submitLabel = 'OK',
  onInsert,
  onBackspace,
  onClear,
  onSubmit,
  onHide,
}: Props) {
  const [mode, setMode] = useState<'letters' | 'symbols'>('letters');
  // Campo de números que também aceita letras (ex.: NIF com o número do BI).
  const [abc, setAbc] = useState(false);
  const [shift, setShift] = useState(false);

  // A tecla conta quando o dedo TOCA (não quando levanta): a escrever depressa, com dois dedos, nenhuma
  // se perde. O mousedown cancelado mantém o cursor no campo.
  const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault(), onContextMenu: (e: React.MouseEvent) => e.preventDefault() };
  const press = (fn: () => void) => ({ ...keep, onPointerDown: (e: React.PointerEvent) => { if (e.button === 0) fn(); } });
  // OK e Esconder mudam o ecrã: só ao levantar o dedo, senão o toque acabava no botão que fica por baixo.
  const tap = (fn: () => void) => ({ ...keep, onClick: fn });
  // Apagar: mantendo o dedo, continua a apagar.
  const hold = useRef(0);
  const release = () => { window.clearTimeout(hold.current); window.clearInterval(hold.current); };
  useEffect(() => release, []);
  const erase = {
    ...keep,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      release(); onBackspace();
      hold.current = window.setTimeout(() => { hold.current = window.setInterval(() => backRef.current(), 70); }, 450);
    },
    onPointerUp: release, onPointerLeave: release, onPointerCancel: release,
  };
  const backRef = useRef(onBackspace);
  backRef.current = onBackspace;

  const Bar = (
    <div className="kbd-bar">
      <span className="lbl">Teclado no ecrã</span>
      <div className="acts">
        <button type="button" {...press(onClear)}>
          Limpar
        </button>
        <button type="button" {...tap(onHide)}>
          Esconder ▾
        </button>
      </div>
    </div>
  );

  if (layout === 'numeric' && !abc) {
    return (
      <div className="kbd">
        {Bar}
        {NUMERIC_ROWS.map((row) => (
          <div className="kbd-row" key={row.join()}>
            {row.map((ch) => (
              <button type="button" className="key" key={ch} {...press(() => onInsert(ch))}>
                {ch}
              </button>
            ))}
          </div>
        ))}
        <div className="kbd-row">
          <button type="button" className="key" {...press(() => onInsert('.'))}>
            .
          </button>
          <button type="button" className="key" {...press(() => onInsert('0'))}>
            0
          </button>
          <button type="button" className="key action" {...erase}>
            <IconBackspace size={22} />
          </button>
        </div>
        <div className="kbd-row">
          <button type="button" className="key action" {...press(() => setAbc(true))}>ABC</button>
          <button type="button" className="key accent" {...tap(onSubmit)}>
            {submitLabel}
          </button>
        </div>
      </div>
    );
  }

  const rows = mode === 'letters' ? LETTER_ROWS : SYMBOL_ROWS;
  const disp = (ch: string) => (mode === 'letters' && shift ? ch.toUpperCase() : ch);

  return (
    <div className="kbd">
      {Bar}
      {mode === 'letters' ? (
        <div className="kbd-row">
          {SYMBOL_ROWS[0].map((ch) => (
            <button type="button" className="key" key={ch} {...press(() => onInsert(ch))}>{ch}</button>
          ))}
        </div>
      ) : null}
      <div className="kbd-row">
        {rows[0].map((ch) => (
          <button type="button" className="key" key={ch} {...press(() => onInsert(disp(ch)))}>
            {disp(ch)}
          </button>
        ))}
      </div>
      <div className="kbd-row">
        {rows[1].map((ch) => (
          <button type="button" className="key" key={ch} {...press(() => onInsert(disp(ch)))}>
            {disp(ch)}
          </button>
        ))}
      </div>
      <div className="kbd-row">
        {mode === 'letters' ? (
          <button
            type="button"
            className={`key wide-15 ${shift ? 'accent' : 'action'}`}
            {...press(() => setShift((s) => !s))}
          >
            <IconShift size={20} />
          </button>
        ) : (
          null
        )}
        {rows[2].map((ch) => (
          <button type="button" className="key" key={ch} {...press(() => onInsert(disp(ch)))}>
            {disp(ch)}
          </button>
        ))}
        <button type="button" className="key action wide-15" {...erase}>
          <IconBackspace size={22} />
        </button>
      </div>
      <div className="kbd-row">
        <button
          type="button"
          className="key action wide-16"
          {...press(() => setMode((m) => (m === 'letters' ? 'symbols' : 'letters')))}
        >
          {mode === 'letters' ? '?123' : 'ABC'}
        </button>
        <button type="button" className="key" {...press(() => onInsert(','))}>
          ,
        </button>
        <button type="button" className="key" {...press(() => onInsert('@'))}>@</button>
        <button type="button" className="key wide-4" {...press(() => onInsert(' '))}>
          espaço
        </button>
        <button type="button" className="key" {...press(() => onInsert('.'))}>
          .
        </button>
        <button type="button" className="key accent wide-16" {...tap(onSubmit)}>
          <IconCheck size={20} />
        </button>
      </div>
    </div>
  );
}
