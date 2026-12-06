import { VWindow } from './VWindow';
import React, { useState } from 'react';
import { api, ApiError } from '../api/client';
import { formatKz, parseKz } from '../format';
import { KeyboardInput } from '../keyboard/KeyboardInput';
import { IconClose } from './Icons';

/** Papéis que dão desconto manual sem pedir o PIN de outra pessoa. */
const SELF_APPROVE = new Set(['COMPANY_ADMIN', 'REGIONAL_MANAGER', 'STORE_MANAGER', 'SHIFT_SUPERVISOR']);

/**
 * Desconto manual num artigo do carrinho. Em percentagem ou em valor (Kz).
 * Um caixa precisa do PIN de um supervisor/gerente; a aprovação vale para o
 * resto desta venda e o servidor volta a confirmá-la ao emitir (e audita).
 */
export function DiscountModal({ name, lineGross, current, promoRate, role, approvedBy, approvedMax, onApply, onClose }: {
  name: string;
  /** Total da linha antes de descontos (com IVA). */
  lineGross: number;
  /** Desconto manual atual (fração). */
  current: number;
  /** Desconto da promoção já aplicado (fração) — o manual tem de o ultrapassar. */
  promoRate: number;
  role?: string | null;
  approvedBy: string | null;
  /** Desconto máximo já aprovado nesta venda (fração); acima disto volta a pedir o PIN. */
  approvedMax?: number | null;
  onApply(rate: number, approval?: { pin: string; name: string; token?: string; maxRate?: number }): void;
  onClose(): void;
}) {
  const [mode, setMode] = useState<'PCT' | 'KZ'>('PCT');
  const [value, setValue] = useState(current > 0 ? String(Math.round(current * 10000) / 100).replace('.', ',') : '');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = parseKz(value) || 0;
  const rate = mode === 'PCT' ? n / 100 : lineGross > 0 ? n / lineGross : 0;
  // A aprovação cobre até à taxa aprovada: um desconto MAIOR precisa de novo PIN.
  const covered = !!approvedBy && (approvedMax == null || rate <= approvedMax + 0.0001);
  const needPin = !SELF_APPROVE.has(role ?? '') && !covered;
  const after = Math.max(0, lineGross * (1 - rate));

  const apply = async () => {
    setError(null);
    if (rate <= 0) { onApply(0); return; }
    if (rate >= 1) { setError('O desconto não pode ser de 100 % ou mais.'); return; }
    if (rate <= promoRate + 0.005) { setError('A promoção deste artigo já dá esse desconto (ou mais).'); return; }
    if (!needPin) { onApply(Math.round(rate * 10000) / 10000); return; }
    if (pin.trim().length < 4) { setError('Peça ao supervisor ou gerente para escrever o PIN dele.'); return; }
    setBusy(true);
    try {
      const r4 = Math.round(rate * 10000) / 10000;
      // Aprova a taxa pedida (ou a já aprovada, se maior) — o token cobre todas as linhas desta venda até aí.
      const maxRate = Math.min(0.9999, Math.max(r4, approvedMax ?? 0));
      const r = await api.approveDiscount(pin.trim(), maxRate);
      onApply(r4, { pin: pin.trim(), name: r.approverName, token: r.approvalToken, maxRate });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Sem ligação: o desconto manual precisa de rede para ser aprovado.');
    } finally { setBusy(false); }
  };

  return (
    <VWindow title="Desconto no artigo" onClose={onClose} narrow>
        
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>{name} · {formatKz(lineGross)}</p>
        {error ? <div className="banner danger" style={{ marginBottom: 12 }}>{error}</div> : null}
        <div className="seg" role="tablist" style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <button className={`btn ${mode === 'PCT' ? '' : 'ghost'}`} style={{ flex: 1 }} onClick={() => setMode('PCT')}>Percentagem (%)</button>
          <button className={`btn ${mode === 'KZ' ? '' : 'ghost'}`} style={{ flex: 1 }} onClick={() => setMode('KZ')}>Valor (Kz)</button>
        </div>
        <KeyboardInput label={mode === 'PCT' ? 'Desconto (%)' : 'Desconto (Kz)'} value={value} onChange={setValue} numeric placeholder="0" onSubmit={apply} autoFocus />
        <div className="kv" style={{ marginTop: 8 }}>
          <span className="k">Fica a pagar</span>
          <span className="v" style={{ fontWeight: 800 }}>{formatKz(after)}{rate > 0 ? ` (−${(Math.round(rate * 1000) / 10).toLocaleString('pt-PT')} %)` : ''}</span>
        </div>
        {needPin ? (
          <KeyboardInput label="PIN do supervisor ou gerente" value={pin} onChange={setPin} type="password" numeric placeholder="••••" onSubmit={apply} />
        ) : approvedBy ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Aprovado por {approvedBy} para esta venda.</p>
        ) : null}
        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          {current > 0 ? <button className="btn ghost lg" style={{ flex: 1 }} onClick={() => onApply(0)}>Remover</button> : null}
          <button className="btn success lg" style={{ flex: 2 }} onClick={() => void apply()} disabled={busy}>
            {busy ? 'A confirmar…' : 'Aplicar desconto'}
          </button>
        </div>
      </VWindow>
  );
}
