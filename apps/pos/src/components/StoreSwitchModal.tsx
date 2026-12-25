import { VWindow } from './VWindow';
import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { KeyboardInput } from '../keyboard/KeyboardInput';

/**
 * TROCAR DE LOJA (multi-loja). O caixa passa a trabalhar na loja escolhida: só
 * vê e vende os produtos, o stock, as vendas e os turnos dessa loja.
 *  • Administrador da empresa e gestor regional: trocam directamente.
 *  • Entre as lojas que a direção lhe deu: troca directamente.
 *  • Restantes: o servidor pede o PIN de um gerente da loja de destino.
 *  • Com o turno aberto não se troca (o turno pertence à loja onde abriu).
 */
export function StoreSwitchModal({ onSwitch, onClose, pending = 0 }: {
  onSwitch(storeId: string, approvalPin?: string): Promise<{ storeName: string; approvedBy: string | null }>;
  onClose(): void;
  /** Vendas/operações feitas sem rede ainda por enviar (pertencem à loja actual). */
  pending?: number;
}) {
  const [stores, setStores] = useState<{ id: string; code: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [anyStore, setAnyStore] = useState(false);
  const [mine, setMine] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    api.myStores()
      .then((r) => { setStores(r.stores); setCurrent(r.current); setAnyStore(r.canSwitchFreely); setMine(r.mine ?? []); })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Sem ligação: trocar de loja precisa de rede.'));
  }, []);

  const free = anyStore || mine.includes(target);

  const confirm = async () => {
    setError(null);
    if (!target) { setError('Escolha a loja.'); return; }
    if (pending > 0) { setError(`Há ${pending} operação(ões) feitas sem rede por enviar desta loja. Espere que sejam enviadas e troque depois.`); return; }
    if (!free && pin.trim().length < 4) { setError('Peça a um gerente da loja de destino para escrever o PIN dele.'); return; }
    setBusy(true);
    try {
      const r = await onSwitch(target, free ? undefined : pin.trim());
      setOk(`Agora está na loja ${r.storeName}${r.approvedBy ? ` (aprovado por ${r.approvedBy})` : ''}. A carregar os dados da loja…`);
      // Recarrega o caixa: produtos, stock, turnos e catálogo offline passam TODOS a
      // ser os da loja nova (a sessão e o carrinho ficam guardados).
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Sem ligação: trocar de loja precisa de rede.');
    } finally { setBusy(false); }
  };

  const outras = stores.filter((s) => s.id !== current);
  const atual = stores.find((s) => s.id === current);

  return (
    <VWindow title="Trocar de loja" onClose={onClose} narrow>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Loja actual: <b>{atual?.name ?? (current ? '—' : 'todas (sem loja própria)')}</b>
      </p>
      {error ? <div className="banner danger" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}
      {ok ? <div className="banner success" role="status" style={{ marginBottom: 12 }}>{ok}</div> : null}
      <div role="radiogroup" aria-label="Loja de destino" style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
        {outras.length === 0 && !error ? <p className="muted">Não há outras lojas activas nesta empresa.</p> : null}
        {outras.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={target === s.id}
            className={`btn ${target === s.id ? '' : 'ghost'} lg`} style={{ justifyContent: 'flex-start', textAlign: 'left' }}
            onClick={() => setTarget(s.id)}>
            {s.name} <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>{s.code}</span>
          </button>
        ))}
      </div>
      {!free && target ? (
        <KeyboardInput label="PIN de um gerente da loja de destino" value={pin} onChange={setPin} type="password" numeric placeholder="••••" onSubmit={() => void confirm()} />
      ) : null}
      <p className="muted" style={{ fontSize: 12.5 }}>
        Depois de trocar, o caixa só mostra os dados da loja escolhida. O turno tem de estar fechado.
      </p>
      <button className="btn success lg block" style={{ marginTop: 6, width: '100%' }} onClick={() => void confirm()} disabled={busy || !target || !!ok}>
        {busy ? 'A trocar…' : 'Trocar de loja'}
      </button>
    </VWindow>
  );
}
