import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { STORE_ROLES, type ManagerStaff, type ManagerStore, type StaffRoleName, type StaffStoreMove } from '../api/types';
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

/** Lojas onde a pessoa pode trabalhar (a sua e as outras autorizadas pela direção). */
export function storesOf(u: Pick<ManagerStaff, 'store_id' | 'store_ids'> | null | undefined): string[] {
  return u?.store_ids?.length ? u.store_ids : u?.store_id ? [u.store_id] : [];
}

/** O que se envia ao servidor: a loja de base e as outras, ou nada quando é só uma. */
export function storeList(role: string, main: string, also: string[]): string[] | undefined {
  const rest = also.filter((id) => id && id !== main);
  return main && rest.length && STORE_ROLES.includes(role as StaffRoleName) ? [main, ...rest] : undefined;
}

/** Nome da loja para as listas: a da pessoa (ou as dela, se trabalha em várias), «Todas as lojas» para a direção, ou o aviso de que falta. */
export function StoreName({ role, storeId, storeIds, stores }: { role: string | null | undefined; storeId: string | null | undefined; storeIds?: string[] | null; stores: ManagerStore[] }) {
  if (storeMissing(role, storeId, stores)) return <span className="vd-tag warn">Falta a loja</span>;
  const others = (storeIds ?? []).filter((id) => id !== storeId).map((id) => stores.find((s) => s.id === id)?.name).filter(Boolean);
  return <>{stores.find((s) => s.id === storeId)?.name ?? 'Todas as lojas'}{others.length ? <> e também {others.join(', ')}</> : null}</>;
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

/** Outras lojas onde a mesma pessoa também trabalha: escolhe a loja sempre que entra. */
export function AlsoStores({ role, stores, main, value, onChange }: {
  role: StaffRoleName; stores: ManagerStore[]; main: string; value: string[]; onChange(ids: string[]): void;
}) {
  const rest = stores.filter((s) => s.is_active && s.id !== main);
  if (!main || !rest.length || !STORE_ROLES.includes(role)) return null;
  return (
    <fieldset className="field staff-also">
      <legend>Também trabalha em</legend>
      {rest.map((s) => (
        <label key={s.id}>
          <input type="checkbox" checked={value.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
          <span>{s.name}</span>
        </label>
      ))}
      <p className="muted">Com mais de uma loja, escolhe em qual vai trabalhar sempre que entra (com senha, PIN ou pass).</p>
    </fieldset>
  );
}

/** Transfere um ou vários funcionários para outra loja da mesma empresa. */
export function MoveStoreModal({ people, stores, onClose, onDone }: {
  people: ManagerStaff[]; stores: ManagerStore[]; onClose(): void; onDone(message: string, failure: string | null): void;
}) {
  const one = people.length === 1 ? people[0] : null;
  const active = stores.filter((s) => s.is_active);
  const nameOf = (id: string | null | undefined) => stores.find((s) => s.id === id)?.name ?? '';
  const now = (u: ManagerStaff) => storesOf(u).filter((id) => active.some((s) => s.id === id));
  const [storeId, setStoreId] = useState('');
  // Quem já trabalhava em várias continua nelas, salvo se desmarcar.
  const [keep, setKeep] = useState(!!one && now(one).length > 1);
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<StaffStoreMove[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const oneId = one?.id;
  useEffect(() => { if (oneId) api.staff.storeHistory(oneId).then(setHistory).catch(() => undefined); }, [oneId]);
  const others = (one ? now(one) : [...new Set(people.flatMap(now))]).filter((id) => id !== storeId);
  const canKeep = !!storeId && others.length > 0 && people.some((u) => STORE_ROLES.includes(u.role));
  const save = async () => {
    if (!storeId) { setErr('Escolha a loja para onde vai.'); return; }
    setBusy(true); setErr(null);
    const move = (u: ManagerStaff) => api.staff.updateUser(u.id, {
      storeId, storeIds: keep && STORE_ROLES.includes(u.role) ? [storeId, ...now(u).filter((id) => id !== storeId)] : [], reason: reason.trim() || undefined,
    });
    try {
      if (one) { await move(one); onDone(`${one.name} passa a trabalhar em ${nameOf(storeId)}.`, null); return; }
      const r = await runBulk({ title: 'A transferir', items: people, run: async ([u]) => { await move(u); } });
      onDone(`${people.length - r.failed} funcionário(s) passam a trabalhar em ${nameOf(storeId)}.`, r.failed ? `${r.failed} não mudaram de loja (${r.firstError}).` : null);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível transferir.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={one ? `Transferir — ${one.name}` : `Transferir ${people.length} funcionários`} onClose={onClose}>
      {err ? <div className="banner danger" role="alert" style={{ marginBottom: 12 }}>{err}</div> : null}
      {one ? <p>Trabalha em <strong>{now(one).map(nameOf).join(', ') || (one.store_id ? nameOf(one.store_id) : 'nenhuma loja definida')}</strong>.</p>
        : <p>{people.map((u) => u.name).join(', ')}.</p>}
      <div className="field"><label htmlFor="mover-loja">Para a loja</label>
        <select id="mover-loja" value={storeId} onChange={(e) => { setStoreId(e.target.value); setErr(null); }}>
          <option value="" disabled>Escolha a loja</option>
          {active.map((s) => <option key={s.id} value={s.id}>{s.name}{one?.store_id === s.id ? ' (atual)' : ''}</option>)}
        </select></div>
      {canKeep ? (
        <label className="staff-keep"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          <span>{one ? `Continua também em ${others.map(nameOf).join(', ')}` : 'Continuam também na loja onde estão'} e escolhe{one ? '' : 'm'} a loja ao entrar</span></label>
      ) : null}
      <div className="field"><label htmlFor="mover-motivo">Motivo (opcional)</label>
        <input id="mover-motivo" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="ex.: reforço da equipa" /></div>
      <p className="muted" style={{ fontSize: 12.5 }}>A caixa passa a mostrar os produtos, o stock e as vendas da loja nova. As vendas já feitas continuam na loja onde foram feitas.</p>
      <button className="btn block" onClick={() => void save()} disabled={busy}>{busy ? 'A transferir…' : 'Transferir'}</button>
      {history.length ? (
        <section className="staff-moves" aria-label="Mudanças de loja">
          <h3>Mudanças de loja</h3>
          <ul>
            {history.map((h, i) => (
              <li key={`${h.at}-${i}`}>
                <span>{h.details?.from === h.details?.to ? (h.details?.stores?.length ? `Trabalha em ${h.details.stores.join(', ')}` : `Só em ${h.details?.to}`) : `${h.details?.from} → ${h.details?.to}`}</span>
                <small>{new Date(h.at).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}{h.by ? ` · ${h.by}` : ''}{h.details?.reason ? ` · ${h.details.reason}` : ''}</small>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Modal>
  );
}

/** Quem sai desta loja: escolhe-se a pessoa (ou várias) antes de dizer para onde vai. */
export function TeamPickModal({ store, people, onClose, onPick }: {
  store: ManagerStore; people: ManagerStaff[]; onClose(): void; onPick(people: ManagerStaff[]): void;
}) {
  const [sel, setSel] = useState<string[]>(people.length === 1 ? [people[0].id] : []);
  return (
    <Modal title={`Transferir funcionários — ${store.name}`} onClose={onClose}>
      <fieldset className="field staff-also">
        <legend>Quem vai mudar de loja?</legend>
        {people.map((u) => (
          <label key={u.id}><input type="checkbox" checked={sel.includes(u.id)} onChange={(e) => setSel(e.target.checked ? [...sel, u.id] : sel.filter((x) => x !== u.id))} /><span>{u.name}</span></label>
        ))}
      </fieldset>
      <button className="btn block" disabled={!sel.length} onClick={() => onPick(people.filter((u) => sel.includes(u.id)))}>Continuar</button>
    </Modal>
  );
}
