import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { LS_STORE_PICKED } from '../auth/AuthContext';
import { sess } from '../auth/sessionStore';
import { VWindow } from './VWindow';

/**
 * EM QUE LOJA VAI TRABALHAR? Aparece ao entrar a quem a direção autorizou em mais do que
 * uma loja. Com o turno aberto não aparece: o turno pertence à loja onde abriu. Fechar a
 * janela é ficar na loja onde trabalhou da última vez.
 */
export function StorePickModal({ userId, pending, onSwitch }: {
  userId: string;
  /** Vendas feitas sem rede ainda por enviar (pertencem à loja atual). */
  pending: number;
  onSwitch(storeId: string): Promise<{ storeName: string }>;
}) {
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (sess.getItem(LS_STORE_PICKED) === userId) return;
    let alive = true;
    api.myStores().then((r) => {
      if (!alive) return;
      const mine = r.stores.filter((s) => r.mine?.includes(s.id));
      if (mine.length < 2 || r.openShift || pending > 0) { sess.setItem(LS_STORE_PICKED, userId); return; }
      setCurrent(r.current); setStores(mine);
    }).catch(() => undefined); // sem rede: fica na loja da última sessão
    return () => { alive = false; };
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!stores.length) return null;
  const stay = () => { sess.setItem(LS_STORE_PICKED, userId); setStores([]); };
  const pick = async (id: string) => {
    if (id === current) { stay(); return; }
    setBusy(id); setError(null);
    try {
      await onSwitch(id);
      sess.setItem(LS_STORE_PICKED, userId);
      // Produtos, stock, turnos e catálogo sem rede passam todos a ser os da loja escolhida.
      window.location.reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Sem ligação: escolher a loja precisa de rede.'); setBusy(null); }
  };
  return (
    <VWindow title="Em que loja vai trabalhar?" onClose={stay} narrow>
      {error ? <div className="banner danger" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}
      <div className="store-pick" style={{ display: 'grid', gap: 8 }}>
        {stores.map((s) => (
          <button key={s.id} type="button" className={`btn ${s.id === current ? '' : 'ghost'} lg`} disabled={!!busy}
            style={{ justifyContent: 'space-between', textAlign: 'left', width: '100%', gap: 12 }} onClick={() => void pick(s.id)}>
            <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{s.name}</span>
            {busy === s.id ? <span>A entrar…</span> : s.id === current ? <span style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>Última vez</span> : null}
          </button>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 12.5, marginBottom: 0 }}>A caixa mostra os produtos, o stock e as vendas da loja escolhida.</p>
    </VWindow>
  );
}
