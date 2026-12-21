import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useKeyboard } from './KeyboardProvider';

interface Props {
  value: string;
  onChange(value: string): void;
  type?: 'text' | 'password' | 'tel';
  placeholder?: string;
  label?: string;
  icon?: React.ReactNode;
  /** Layout numérico no ecrã + inputMode decimal no físico. */
  numeric?: boolean;
  maxLength?: number;
  onSubmit?(): void;
  submitLabel?: string;
  autoFocus?: boolean;
}

/**
 * Campo de texto que respeita o "Teclado no ecrã". Quando activo, o campo não
 * abre o teclado do sistema (`inputMode="none"`), mostra o cursor a piscar e
 * recebe as teclas do teclado virtual; o teclado físico continua a funcionar.
 */
export function KeyboardInput({
  value,
  onChange,
  type = 'text',
  placeholder,
  label,
  icon,
  numeric,
  maxLength,
  onSubmit,
  submitLabel,
  autoFocus,
}: Props) {
  const kbd = useKeyboard();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);

  const valueRef = useRef(value);
  valueRef.current = value;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const maxRef = useRef(maxLength);
  maxRef.current = maxLength;
  const kbdRef = useRef(kbd);
  kbdRef.current = kbd;

  // As teclas do teclado virtual escrevem/apagam ONDE ESTÁ O CURSOR (que agora
  // se vê a piscar) e o cursor avança/recua com elas.
  const sel = () => {
    const el = inputRef.current, v = valueRef.current;
    const a = el?.selectionStart ?? v.length, b = el?.selectionEnd ?? v.length;
    return [Math.min(a, v.length), Math.min(b, v.length)] as const;
  };
  const caret = (pos: number) => {
    requestAnimationFrame(() => { const el = inputRef.current; if (el && document.activeElement === el) el.setSelectionRange(pos, pos); });
  };
  const insert = useCallback((ch: string) => {
    const max = maxRef.current;
    const v = valueRef.current;
    const [a, b] = sel();
    if (max != null && v.length - (b - a) >= max) return;
    changeRef.current(v.slice(0, a) + ch + v.slice(b));
    caret(a + ch.length);
  }, []);
  const backspace = useCallback(() => {
    const v = valueRef.current;
    const [a, b] = sel();
    if (a !== b) { changeRef.current(v.slice(0, a) + v.slice(b)); caret(a); return; }
    if (a === 0) return;
    changeRef.current(v.slice(0, a - 1) + v.slice(a));
    caret(a - 1);
  }, []);
  const clear = useCallback(() => changeRef.current(''), []);
  const submit = useCallback(() => {
    submitRef.current?.();
    inputRef.current?.blur();
  }, []);

  const layout = numeric ? 'numeric' : 'text';

  const handleFocus = useCallback(() => {
    setFocused(true);
    if (kbdRef.current.enabled) {
      kbdRef.current.open({ id, layout, submitLabel, insert, backspace, clear, submit });
    }
  }, [id, layout, submitLabel, insert, backspace, clear, submit]);

  const handleBlur = useCallback(() => {
    setFocused(false);
    if (kbdRef.current.enabled) kbdRef.current.scheduleClose();
  }, []);

  useEffect(
    () => () => {
      if (kbdRef.current.activeId === id) kbdRef.current.close();
    },
    [id],
  );

  const active = focused || kbd.activeId === id;

  return (
    <div className="field">
      {label ? <label>{label}</label> : null}
      <div className={`input-wrap${active ? ' active' : ''}`}>
        {icon}
        <input
          ref={inputRef}
          data-kbi="1"
          type={type}
          value={value}
          placeholder={placeholder}
          maxLength={maxLength}
          autoFocus={autoFocus}
          // NÃO readOnly: um campo só de leitura esconde o cursor (a linha que pisca).
          // `inputMode="none"` impede o teclado do sistema e mantém o cursor visível.
          inputMode={kbd.enabled ? 'none' : numeric ? 'decimal' : undefined}
          onChange={(e) => onChange(e.target.value)}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && submitRef.current) {
              e.preventDefault();
              submitRef.current();
            }
          }}
        />
      </div>
    </div>
  );
}
