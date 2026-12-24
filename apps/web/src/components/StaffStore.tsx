import React, { useState } from 'react';
import { api, ApiError } from '../api/client';
import { STORE_ROLES, type ManagerStaff, type ManagerStore, type StaffRoleName } from '../api/types';
import { Modal } from './ui';
import { runBulk } from './feedback';

/**
 * LOJA DE CADA FUNCIONÁRIO. Com várias lojas, quem atende ou gere uma loja tem de ter a
 * sua: é ela que decide os produtos, o stock e as vendas que a caixa dele mostra. A
 * direção (administrador e gerente regional) pode ficar com todas. O servidor exige o mesmo.
 */
export function needsStore(role: string | null | undefined, stores: ManagerStore[]): boolean {
  return stores.filter((s) => s.is_active).length > 1 && STORE_ROLES.includes(role as StaffRoleName);
}

/** Falta a loja (ou é uma loja que entretanto foi desativada). */
export function storeMissing(role: string | null | undefined, storeId: string | null | undefined, stores: ManagerStore[]): boolean {
  return needsStore(role, stores) && !stores.some((s) => s.is_active && s.id === storeId);
}

export const CHOOSE_STORE = 'Escolha a loja onde este funcionário trabalha. Quem trabalha em todas é «Gerente regional».';

/** Nome da loja para as listas: a da pessoa, «Todas as lojas» para a direção, ou o aviso de que falta. */
export function StoreName({ role, storeId, stores }: { role: string | null | undefined; storeId: string | null | undefined; stores: ManagerStore[] }) {
  if (storeMissing(role, storeId, stores)) return <span className="vd-tag warn">Falta a loja</span>;
  return <>{stores.find((s) => s.id === storeId)?.name ?? 'Todas as lojas'}</>;
}

export function StoreField({ id, role, stores, value, onChange }: {
  id: string; role: StaffRoleName; stores: ManagerStore[]; value: string; onChange(id: string): void;
}) {
  const must = needsStore(role, stores);
  const active = stores.filter((s) => s.is_active);
  return (
    <div className="field"><label htmlFor={id}>Loja{must ? ' *' : ''}</label>
      <select id={id} value={active.some((s) => s.id === value) ? value : ''} required={must} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled={must}>{must ? 'Escolha a loja' : 'Todas as lojas'}</option>
        {active.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></div>
  );
}

/** Põe um ou vários funcionários numa loja. */
export function MoveStoreModal({ people, stores, onClose, onDone }: {
  people: ManagerStaff[]; stores: ManagerStore[]; onClose(): void; onDone(message: string, failure: string | null): void;
}) {
  const [storeId, setStoreId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const active = stores.filter((s) => s.is_active);
  const one = people.length === 1 ? people[0] : null;
  const save = async () => {
    if (!storeId) { setErr('Escolha a loja.'); return; }
    setBusy(true); setErr(null);
    const where = active.find((s) => s.id === storeId)?.name ?? '';
    try {
      if (one) { await api.staff.updateUser(one.id, { storeId }); onDone(`${one.name} passa a trabalhar em ${where}.`, null); return; }
      const r = await runBulk({ title: 'A mudar de loja', items: people, run: async ([u]) => { await api.staff.updateUser(u.id, { storeId }); } });
      onDone(`${people.length - r.failed} funcionário(s) passam a trabalhar em ${where}.`, r.failed ? `${r.failed} não mudaram de loja (${r.firstError}).` : null);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível mudar a loja.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={one ? `Loja — ${one.name}` : 'Mudar de loja'} onClose={onClose}>
      {err ? <div className="banner danger" role="alert" style={{ marginBottom: 12 }}>{err}</div> : null}
      <p>{one ? 'A caixa desta pessoa' : `A caixa destes ${people.length} funcionários`} passa a mostrar os produtos, o stock e as vendas da loja escolhida.</p>
      <div className="field"><label htmlFor="mover-loja">Loja</label>
        <select id="mover-loja" value={storeId} onChange={(e) => { setStoreId(e.target.value); setErr(null); }}>
          <option value="" disabled>Escolha a loja</option>
          {active.map((s) => <option key={s.id} value={s.id}>{s.name}{one?.store_id === s.id ? ' (atual)' : ''}</option>)}
        </select></div>
      <button className="btn block" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : 'Guardar'}</button>
    </Modal>
  );
}
