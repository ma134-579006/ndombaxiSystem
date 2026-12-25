import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { LS_MANY_STORES, LS_STORE_PICKED, useAuth } from '../auth/AuthContext';
import { sess } from '../auth/sessionStore';
import { Modal } from './ui';

/** «Trocar de loja», no menu da conta, volta a abrir a escolha. */
export const PICK_STORE = 'lps:pick-store';
export const hasManyStores = () => sess.getItem(LS_MANY_STORES) === '1';

/**
 * EM QUE LOJA VAI TRABALHAR? No painel, aparece ao entrar a quem a direção autorizou em mais
 * do que uma loja (como na caixa). Fechar é ficar na loja da última vez.
 */
export function StorePick({ userId }: { userId: string }) {
  const { adoptSession, companyCode } = useAuth();
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.staff.myStores().then((r) => {
      if (!alive) return;
      const mine = r.stores.filter((s) => r.mine?.includes(s.id));
      setStores(mine); setCurrent(r.current);
      if (mine.length > 1) sess.setItem(LS_MANY_STORES, '1'); else sess.removeItem(LS_MANY_STORES);
      if (sess.getItem(LS_STORE_PICKED) !== userId) {
        if (mine.length > 1 && !r.openShift) setOpen(true); else sess.setItem(LS_STORE_PICKED, userId);
      }
    }).catch(() => undefined); // sem rede: fica na loja da última sessão
    const again = () => { setError(null); setOpen(true); };
    window.addEventListener(PICK_STORE, again);
    return () => { alive = false; window.removeEventListener(PICK_STORE, again); };
  }, [userId]);

  if (!open || stores.length < 2) return null;
  const stay = () => { sess.setItem(LS_STORE_PICKED, userId); setOpen(false); };
  const pick = async (id: string) => {
    if (id === current) { stay(); return; }
    setBusy(id); setError(null);
    try {
      const r = await api.staff.switchStore(id);
      adoptSession(r, companyCode ?? '');
      sess.setItem(LS_STORE_PICKED, userId);
      window.location.reload(); // stock, vendas e equipa passam todos a ser os da loja escolhida
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Sem ligação: escolher a loja precisa de rede.'); setBusy(null); }
  };
  return (
    <Modal title="Em que loja vai trabalhar?" onClose={stay}>
      {error ? <div className="banner danger" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}
      <div className="store-pick" style={{ display: 'grid', gap: 8 }}>
        {stores.map((s) => (
          <button key={s.id} type="button" className={`btn ${s.id === current ? '' : 'ghost'} lg`} disabled={!!busy}
            style={{ justifyContent: 'space-between', textAlign: 'left', width: '100%', gap: 12, whiteSpace: 'normal' }} onClick={() => void pick(s.id)}>
            <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{s.name}</span>
            {busy === s.id ? <span>A entrar…</span> : s.id === current ? <span style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>Última vez</span> : null}
          </button>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 12.5, marginBottom: 0 }}>O painel mostra o stock, as vendas e a equipa da loja escolhida.</p>
    </Modal>
  );
}
