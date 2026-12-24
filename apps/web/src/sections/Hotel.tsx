import React, { useCallback, useEffect, useState } from 'react';
import { InvoiceShareModal, type IssuedInvoice } from '../components/InvoiceShare';
import { api, ApiError } from '../api/client';
import type { HotelHousekeepingRow, HotelMaintenanceRow, HotelReservationDetail, HotelReservationRow, HotelRoomMapRow, ManagerProduct } from '../api/types';
import { confirmDialog, readFileProgress, shrinkImage, toast } from '../components/feedback';
import { amount, PayForm, type PayInput } from '../components/PayForm';
import { IconPlus, IconSearch, IconTrash } from '../components/Icons';
import { Modal } from '../components/ui';
import { formatKz, localIso } from '../format';
import { UiIcon } from '../components/UiIcon';

const KZ = (n: string | number) => formatKz(Number(n) || 0);
/** Data de estadia (vem como AAAA-MM-DD ou ISO) → DD/MM/AAAA. */
const ymd = (s?: string | null) => (s ? String(s).slice(0, 10) : '');
const fd = (s?: string | null) => { const v = ymd(s); return v ? v.split('-').reverse().join('/') : '—'; };
const STATUS: { id: string; label: string }[] = [
  { id: 'BOOKED', label: 'Reservada' }, { id: 'CHECKED_IN', label: 'Hospedado' },
  { id: 'CHECKED_OUT', label: 'Saiu' }, { id: 'CANCELLED', label: 'Cancelada' }, { id: 'NO_SHOW', label: 'Não apareceu' },
];
const SL = (s: string) => STATUS.find((x) => x.id === s)?.label ?? s;
// Estado físico do quarto → rótulo + cor + emoji.
const ROOM_STATE: Record<string, { label: string; color: string; dot: string }> = {
  AVAILABLE: { label: 'Livre', color: '#16a34a', dot: '🟢' },
  RESERVED: { label: 'Reservado', color: '#2563eb', dot: '🔵' },
  OCCUPIED: { label: 'Ocupado', color: '#e0a800', dot: '🟠' },
  CLEANING: { label: 'Limpeza', color: '#7c3aed', dot: '🟣' },
  MAINTENANCE: { label: 'Manutenção', color: '#dc2626', dot: '🔧' },
  BLOCKED: { label: 'Bloqueado', color: '#6b7280', dot: '⛔' },
};
const TASK_L: Record<string, string> = { CLEAN: 'Limpar', CHANGE_LINEN: 'Trocar roupa', INSPECT: 'Inspecionar' };
const MT_L: Record<string, string> = { OPEN: 'Aberto', IN_REPAIR: 'Em reparação', DONE: 'Concluído' };
const today = () => localIso();
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return localIso(x); };
/** Noites entre duas datas AAAA-MM-DD (0 se faltar uma ou se a saída não for depois da entrada). */
const nightsOf = (a: string, b: string) => { const n = Math.round((Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000); return Number.isFinite(n) && n > 0 ? n : 0; };
const noites = (n: number) => `${n} noite${n === 1 ? '' : 's'}`;
const why = (e: unknown, fallback = 'Falha.') => toast.error(e instanceof ApiError ? e.message : fallback);
/** IVA da estadia e dos extras: hotelaria pode ter a taxa reduzida; confirme com o contabilista. */
const IVA: [string, string][] = [['NOR', '14 % (normal)'], ['INT', '7 %'], ['RED', '5 %'], ['ISE', 'Isento']];
const IVA_PCT: Record<string, number> = { NOR: 14, INT: 7, RED: 5 };
/** Gerente de loja ou acima: preços dos quartos e anular uma estadia em curso. */
const MANAGERS = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'REGIONAL_MANAGER', 'STORE_MANAGER'];

/** Hotelaria — mapa de quartos, reservas e conta do hóspede (folio). */
export function Hotel({ role }: { role?: string }) {
  const manager = MANAGERS.includes(role ?? '');
  const [tab, setTab] = useState<'rooms' | 'reservations' | 'housekeeping' | 'maintenance'>('rooms');
  // Deep-link do Centro de Comando: abre no separador pedido (num efeito, não no
  // inicializador do useState — StrictMode invoca-o 2× e consumia o valor).
  useEffect(() => {
    try {
      const t = sessionStorage.getItem('ndx_hotel_tab');
      if (t === 'rooms' || t === 'reservations' || t === 'housekeeping' || t === 'maintenance') {
        setTab(t); sessionStorage.removeItem('ndx_hotel_tab');
      }
    } catch { /* sessionStorage indisponível */ }
  }, []);
  const [rooms, setRooms] = useState<HotelRoomMapRow[]>([]);
  const [reservations, setReservations] = useState<HotelReservationRow[]>([]);
  const [hk, setHk] = useState<HotelHousekeepingRow[]>([]);
  const [mt, setMt] = useState<HotelMaintenanceRow[]>([]);
  const [filter, setFilter] = useState('');
  const [find, setFind] = useState('');
  const [newRoom, setNewRoom] = useState(false);
  /** Reserva nova: com o quarto já escolhido (toque no mapa) ou só com as datas («Nova Reserva»). */
  const [booking, setBooking] = useState<{ room: HotelRoomMapRow | null } | null>(null);
  const [issued, setIssued] = useState<{ inv: IssuedInvoice; phone: string | null } | null>(null);
  const [roomMenu, setRoomMenu] = useState<HotelRoomMapRow | null>(null);
  const [detail, setDetail] = useState<HotelReservationDetail | null>(null);

  const loadRooms = useCallback(async () => { try { setRooms(await api.hotel.roomMap()); } catch (e) { why(e, 'Não foi possível carregar os quartos.'); } }, []);
  const loadRes = useCallback(async () => { try { setReservations(await api.hotel.reservations(filter || undefined)); } catch (e) { why(e, 'Não foi possível carregar as reservas.'); } }, [filter]);
  const loadHk = useCallback(async () => { try { setHk(await api.hotel.housekeeping()); } catch (e) { why(e, 'Não foi possível carregar a limpeza.'); } }, []);
  const loadMt = useCallback(async () => { try { setMt(await api.hotel.maintenance()); } catch (e) { why(e, 'Não foi possível carregar a manutenção.'); } }, []);
  useEffect(() => { void loadRooms(); }, [loadRooms]);
  useEffect(() => { if (tab === 'reservations') void loadRes(); if (tab === 'housekeeping') void loadHk(); if (tab === 'maintenance') void loadMt(); }, [tab, loadRes, loadHk, loadMt]);

  const openRes = async (id: string) => { try { setDetail(await api.hotel.reservation(id)); } catch (e) { why(e); } };
  const refresh = async () => { await loadRooms(); if (tab === 'reservations') await loadRes(); if (tab === 'housekeeping') await loadHk(); if (tab === 'maintenance') await loadMt(); };
  const pendHk = hk.filter((h) => h.status === 'PENDING').length;
  const openMt = mt.filter((m) => m.status !== 'DONE').length;
  const toConfirm = reservations.filter((r) => r.to_confirm).length;
  const term = find.trim().toLowerCase();
  const shown = term ? reservations.filter((r) => `${r.number} ${r.guest_name ?? ''} ${r.guest_phone ?? ''} ${r.room_name ?? ''}`.toLowerCase().includes(term)) : reservations;

  return (
    <div className="vd-home">
      <div className="content-head">
        <h2>Hotelaria</h2>
        <span className="spacer" />
        {tab === 'rooms'
          ? (manager ? <button className="btn ghost" onClick={() => setNewRoom(true)}><IconPlus size={17} /> Quarto</button> : null)
          : tab === 'reservations'
            ? <button className="btn" onClick={() => setBooking({ room: null })}><IconPlus size={17} /> Nova Reserva</button>
            : null}
      </div>

      <div className="fx-tabs inv-tabs">
        <button className={tab === 'rooms' ? 'on' : ''} onClick={() => setTab('rooms')}>Quartos</button>
        <button className={tab === 'reservations' ? 'on' : ''} onClick={() => setTab('reservations')}>Reservas{toConfirm ? ` (${toConfirm})` : ''}</button>
        <button className={tab === 'housekeeping' ? 'on' : ''} onClick={() => setTab('housekeeping')}>Limpeza{pendHk ? ` (${pendHk})` : ''}</button>
        <button className={tab === 'maintenance' ? 'on' : ''} onClick={() => setTab('maintenance')}>Manutenção{openMt ? ` (${openMt})` : ''}</button>
      </div>

      {tab === 'rooms' ? (
        <>
          {rooms.length > 0 ? (
            <div className="rt-summary">
              {Object.entries(ROOM_STATE).map(([k, v]) => {
                const n = rooms.filter((r) => r.status === k).length;
                return n ? <span key={k} className="rt-chip"><i style={{ background: v.color }} /> {v.label} <b>{n}</b></span> : null;
              })}
            </div>
          ) : null}
          <div className="rt-grid hotel-grid">
            {rooms.length === 0 ? <div className="empty" style={{ padding: 26, gridColumn: '1/-1' }}><p>{manager ? 'Sem quartos. Crie o primeiro com “Quarto”.' : 'Sem quartos. Peça à gerência para os criar.'}</p></div>
              : rooms.map((r) => {
                const occupied = !!r.reservation_id;
                const st = ROOM_STATE[r.status] ?? ROOM_STATE.AVAILABLE;
                return (
                  <div key={r.id} role="button" tabIndex={0} className="rt-table hotel-room" style={{ ['--rc' as string]: st.color }}
                    onClick={() => { if (occupied) void openRes(r.reservation_id!); else if (r.status === 'RESERVED' && r.next_id) void openRes(r.next_id); else if (r.status === 'AVAILABLE') setBooking({ room: r }); else setRoomMenu(r); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}>
                    <div className="rt-top">
                      <span className="rt-num">{r.code || r.name}</span>
                      <span className="rt-state">{st.label}</span>
                    </div>
                    <div className="rt-name">{r.category || r.room_type || 'Quarto'}{r.floor ? ` · ${r.floor}º andar` : ''}</div>
                    <div className="rt-meta"><UiIcon e="👥" size={14} /> {r.capacity} pessoa{r.capacity === 1 ? '' : 's'}</div>
                    {occupied ? <div className="rt-meta rt-area"><UiIcon e="🛏️" size={14} /> <span className="rt-txt">{r.guest_name || 'Hóspede'}</span><span>· {r.overdue ? 'devia ter saído a' : 'saída'} {fd(r.check_out)}</span></div> : null}
                    {!occupied && r.next_id ? <div className="rt-meta rt-area"><UiIcon e="📅" size={14} /> <span className="rt-txt">{r.next_guest || 'Hóspede'}</span><span>· entrada {fd(r.next_check_in)}</span></div> : null}
                    <div className="rt-foot">
                      <span className="rt-total">{KZ(r.rate)}<small>/noite</small></span>
                      <button className="btn sm ghost" onClick={(e) => { e.stopPropagation(); setRoomMenu(r); }}>Estado</button>
                    </div>
                  </div>
                );
              })}
          </div>
        </>
      ) : tab === 'housekeeping' ? (
        <HousekeepingTab rows={hk} rooms={rooms} onChanged={refresh} />
      ) : tab === 'maintenance' ? (
        <MaintenanceTab rows={mt} rooms={rooms} onChanged={refresh} />
      ) : (
        <>
          <div className="card toolbar-sticky" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '8px 10px', top: 52 }}>
            <button className={`chip${filter === '' ? ' active' : ''}`} onClick={() => setFilter('')}>Todas</button>
            {STATUS.map((s) => <button key={s.id} className={`chip${filter === s.id ? ' active' : ''}`} onClick={() => setFilter(s.id)}>{s.label}</button>)}
            <input type="search" aria-label="Procurar reserva" placeholder="Hóspede, telefone, quarto ou número" value={find} onChange={(e) => setFind(e.target.value)} style={{ flex: '1 1 200px', minWidth: 0 }} />
          </div>
          {shown.length === 0 ? <div className="card empty" style={{ padding: 26 }}><p>{term ? 'Nenhuma reserva com esse nome, telefone ou número.' : 'Sem reservas.'}</p></div> : (
            <div className="rc-list">
              {shown.map((r) => (
                <button key={r.id} className={`rc-row st-${r.status}`} onClick={() => void openRes(r.id)}>
                  <span className="rc-ic"><UiIcon e="🛏️" size={20} /></span>
                  <div className="rc-main">
                    <strong>{r.number} · {r.guest_name || 'Hóspede'}{r.source === 'ONLINE' && r.status === 'BOOKED' ? <span className="rc-tag">{r.to_confirm ? 'Online · por confirmar' : 'Online'}</span> : null}</strong>
                    <div className="muted">{r.room_name || '—'} · {fd(r.check_in)} → {fd(r.check_out)} ({noites(Number(r.nights))})</div>
                  </div>
                  <span className="rc-amt">{KZ(r.total)}</span>
                  <span className="rc-state">{SL(r.status)}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {newRoom ? <NewRoom onClose={() => setNewRoom(false)} onCreated={async () => { setNewRoom(false); await loadRooms(); }} /> : null}
      {booking ? <BookRoom room={booking.room} onClose={() => setBooking(null)} onCreated={async (id) => { setBooking(null); await refresh(); await openRes(id); }} /> : null}
      {roomMenu ? <RoomMenuModal room={roomMenu} manager={manager} onClose={() => setRoomMenu(null)} onChanged={async () => { setRoomMenu(null); await refresh(); }} /> : null}
      {detail ? <ResDetail detail={detail} manager={manager} onClose={() => setDetail(null)} onChanged={async () => { setDetail(await api.hotel.reservation(detail.reservation.id)); await refresh(); }}
        onInvoiced={async (inv, phone) => { setDetail(null); await refresh(); setIssued({ inv, phone }); }} /> : null}
      {issued ? <InvoiceShareModal inv={issued.inv} phone={issued.phone} onClose={() => setIssued(null)} /> : null}
    </div>
  );
}

/** Quarto novo ou, com `room`, a alteração dos dados e do preço (as reservas já feitas mantêm o preço combinado). */
function NewRoom({ room, onClose, onCreated }: { room?: HotelRoomMapRow; onClose(): void; onCreated(): void }) {
  const [f, setF] = useState({ code: room?.code ?? '', name: room?.name ?? '', roomType: room?.room_type || 'Duplo', category: room?.category || 'Standard', floor: room?.floor ?? '', capacity: String(room?.capacity ?? 2), rate: room ? String(Number(room.rate)) : '', ivaCode: room?.iva_code ?? 'NOR' });
  const [photo, setPhoto] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const onPhoto = (file?: File) => {
    if (!file) return;
    void readFileProgress(file).then((data) => shrinkImage(data)).then((data) => {
      if (data.length > 2_700_000) { toast.warning('Foto demasiado grande (máx. ~2 MB).'); return; }
      setPhoto(data);
    }).catch(() => toast.error('Não foi possível ler a foto.'));
  };
  const save = async () => {
    if (!f.name.trim()) { toast.warning('Indique o nome do quarto.'); return; }
    setBusy(true);
    const dto = { name: f.name.trim(), roomType: f.roomType.trim(), category: f.category.trim(), floor: f.floor.trim() || (room ? null : undefined), capacity: Number(f.capacity) || 2, rate: amount(f.rate), ivaCode: f.ivaCode, photoUrl: photo || undefined };
    try {
      if (room) await api.hotel.updateRoom(room.id, dto); else await api.hotel.createRoom({ ...dto, code: f.code.trim() || undefined });
      toast.success(room ? 'Quarto atualizado.' : 'Quarto criado.'); onCreated();
    } catch (e) { why(e); } finally { setBusy(false); }
  };
  const CAT = ['Standard', 'Executivo', 'Luxo', 'Suite', 'VIP'], TYPE = ['Individual', 'Duplo', 'Twin', 'Suite', 'Família'];
  const opts = (list: string[], cur: string) => (list.includes(cur) ? list : [cur, ...list]).map((o) => <option key={o}>{o}</option>);
  return (
    <Modal title={room ? `Alterar ${room.name}` : 'Novo quarto'} onClose={onClose}>
      <div className="grid-2">
        <div className="field"><label htmlFor="hq-code">Nº / Código</label><input id="hq-code" value={f.code} disabled={!!room} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="101" /></div>
        <div className="field"><label htmlFor="hq-floor">Andar</label><input id="hq-floor" value={f.floor} onChange={(e) => setF({ ...f, floor: e.target.value })} placeholder="1" /></div>
      </div>
      <div className="grid-2">
        <div className="field"><label htmlFor="hq-cat">Categoria</label>
          <select id="hq-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{opts(CAT, f.category)}</select></div>
        <div className="field"><label htmlFor="hq-type">Tipo</label>
          <select id="hq-type" value={f.roomType} onChange={(e) => setF({ ...f, roomType: e.target.value })}>{opts(TYPE, f.roomType)}</select></div>
      </div>
      <div className="grid-2">
        <div className="field"><label htmlFor="hq-name">Nome</label><input id="hq-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Quarto 101" /></div>
        <div className="field"><label htmlFor="hq-cap">Capacidade</label><input id="hq-cap" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value.replace(/\D/g, '') })} inputMode="numeric" /></div>
      </div>
      <div className="grid-2">
        <div className="field"><label htmlFor="hq-rate">Preço / noite (Kz, com IVA)</label><input id="hq-rate" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value.replace(/[^\d.,\s]/g, '') })} inputMode="decimal" placeholder="0" /></div>
        <div className="field"><label htmlFor="hq-iva">IVA da estadia</label>
          <select id="hq-iva" value={f.ivaCode} onChange={(e) => setF({ ...f, ivaCode: e.target.value })}>{IVA.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      <div className="row" style={{ gap: 12, alignItems: 'center', marginBottom: 10 }}>
        <div style={{ width: 64, height: 48, borderRadius: 8, border: '1px solid var(--border)', overflow: 'hidden', display: 'grid', placeItems: 'center', background: 'var(--surface-2)' }}>
          {photo ? <img src={photo} alt="quarto" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <UiIcon e="bed" size={22} />}
        </div>
        <label className="btn ghost sm">{photo || room ? 'Trocar foto' : 'Carregar foto (loja)'}<input type="file" accept="image/*" hidden onChange={(e) => onPhoto(e.target.files?.[0])} /></label>
      </div>
      <button className="btn lg block" onClick={() => void save()} disabled={busy}>{busy ? 'A guardar…' : room ? 'Guardar' : 'Criar quarto'}</button>
    </Modal>
  );
}

/** Gestão do estado físico do quarto + abrir manutenção rápida. */
function RoomMenuModal({ room, manager, onClose, onChanged }: { room: HotelRoomMapRow; manager: boolean; onClose(): void; onChanged(): void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [edit, setEdit] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); toast.success(ok); onChanged(); } catch (e) { why(e); setBusy(false); } };
  const setStatus = (s: string) => run(() => api.hotel.roomStatus(room.id, s), 'Estado atualizado.');
  const openMaint = () => {
    if (problem.trim().length < 2) { toast.warning('Descreva o problema.'); return; }
    void run(() => api.hotel.createMaintenance({ roomId: room.id, problem: problem.trim() }), 'Manutenção aberta.');
  };
  const remove = async () => {
    if (await confirmDialog({ title: `Remover ${room.name}?`, message: 'O quarto deixa de aparecer no mapa e na loja online. As faturas e as reservas antigas ficam guardadas.', confirmLabel: 'Remover quarto', danger: true })) await run(() => api.hotel.removeRoom(room.id), 'Quarto removido.');
  };
  const st = ROOM_STATE[room.status] ?? ROOM_STATE.AVAILABLE; const inside = !!room.reservation_id;
  if (edit) return <NewRoom room={room} onClose={() => setEdit(false)} onCreated={onChanged} />;
  return (
    <Modal title={`${room.name} — ${st.label}`} onClose={onClose}>
      {inside ? <p className="muted" style={{ marginTop: 0 }}>Com um hóspede no quarto, o estado muda no check-out ou ao mudá-lo de quarto.</p> : (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className="btn sm" disabled={busy || room.status === 'AVAILABLE'} onClick={() => void setStatus('AVAILABLE')}>Livre</button>
          <button className="btn sm ghost" disabled={busy || room.status === 'CLEANING'} onClick={() => void setStatus('CLEANING')}>Limpeza</button>
          <button className="btn sm ghost" disabled={busy || room.status === 'BLOCKED'} onClick={() => void setStatus('BLOCKED')}>Bloquear</button>
        </div>
      )}
      {manager ? (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className="btn sm ghost" disabled={busy} onClick={() => setEdit(true)}>Alterar dados e preço</button>
          {inside ? null : <button className="btn sm ghost" disabled={busy} onClick={() => void remove()}>Remover quarto</button>}
        </div>
      ) : null}
      <div className="field"><label htmlFor="hm-prob">Abrir manutenção (avaria)</label>
        <input id="hm-prob" value={problem} maxLength={200} onChange={(e) => setProblem(e.target.value)} placeholder="ex.: Ar condicionado avariado" /></div>
      <button className="btn lg block" disabled={busy} onClick={openMaint}>Abrir manutenção</button>
    </Modal>
  );
}

/** Lista de limpeza (housekeeping): tarefas pendentes/feitas + criar + concluir. */
function HousekeepingTab({ rows, rooms, onChanged }: { rows: HotelHousekeepingRow[]; rooms: HotelRoomMapRow[]; onChanged(): void }) {
  const [roomId, setRoomId] = useState('');
  const [task, setTask] = useState('CLEAN');
  const add = async () => {
    if (!roomId) { toast.warning('Escolha um quarto.'); return; }
    try { await api.hotel.createHousekeeping({ roomId, task }); toast.success('Tarefa criada.'); onChanged(); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : 'Falha.'); }
  };
  const done = async (id: string) => { try { await api.hotel.doneHousekeeping(id); } catch (e) { why(e); } onChanged(); };
  return (
    <>
      <div className="card" style={{ display: 'flex', gap: 8, padding: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1, margin: 0, minWidth: 140 }}><label>Quarto</label>
          <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            <option value="">—</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></div>
        <div className="field" style={{ width: 150, margin: 0 }}><label>Tarefa</label>
          <select value={task} onChange={(e) => setTask(e.target.value)}>
            <option value="CLEAN">Limpar</option><option value="CHANGE_LINEN">Trocar roupa</option><option value="INSPECT">Inspecionar</option>
          </select></div>
        <button className="btn" onClick={() => void add()}>Adicionar</button>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? <div className="empty" style={{ padding: 24 }}><p>Sem tarefas de limpeza.</p></div>
          : rows.map((h) => (
            <div key={h.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>{h.room_name || 'Quarto'} · {TASK_L[h.task] ?? h.task}</strong>
                {h.assigned_to ? <div className="muted" style={{ fontSize: 12 }}>{h.assigned_to}</div> : null}
              </div>
              {h.status === 'PENDING'
                ? <button className="btn sm success" onClick={() => void done(h.id)}>Concluir</button>
                : <span className="pill on">Feito</span>}
            </div>
          ))}
      </div>
    </>
  );
}

/** Lista de manutenção: avarias por quarto + estado (aberto/em reparação/concluído). */
function MaintenanceTab({ rows, rooms, onChanged }: { rows: HotelMaintenanceRow[]; rooms: HotelRoomMapRow[]; onChanged(): void }) {
  const [roomId, setRoomId] = useState('');
  const [problem, setProblem] = useState('');
  const add = async () => {
    if (!roomId || !problem.trim()) { toast.warning('Escolha o quarto e descreva o problema.'); return; }
    try { await api.hotel.createMaintenance({ roomId, problem: problem.trim() }); toast.success('Manutenção aberta.'); setProblem(''); onChanged(); }
    catch (e) { toast.error(e instanceof ApiError ? e.message : 'Falha.'); }
  };
  const setStatus = async (id: string, s: string) => { try { await api.hotel.maintenanceStatus(id, s); } catch (e) { why(e); } onChanged(); };
  return (
    <>
      <div className="card" style={{ display: 'flex', gap: 8, padding: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="field" style={{ width: 150, margin: 0 }}><label>Quarto</label>
          <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            <option value="">—</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></div>
        <div className="field" style={{ flex: 1, margin: 0, minWidth: 160 }}><label>Problema</label>
          <input value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="ex.: TV não liga" /></div>
        <button className="btn" onClick={() => void add()}>Abrir</button>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? <div className="empty" style={{ padding: 24 }}><p>Sem manutenções.</p></div>
          : rows.map((m) => (
            <div key={m.id} className="list-row" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>{m.room_name || 'Quarto'}</strong>
                <div className="muted" style={{ fontSize: 12 }}>{m.problem}</div>
              </div>
              <select aria-label={`Estado da avaria de ${m.room_name || 'quarto'}`} value={m.status} onChange={(e) => void setStatus(m.id, e.target.value)} style={{ fontSize: 12.5 }}>
                <option value="OPEN">{MT_L.OPEN}</option><option value="IN_REPAIR">{MT_L.IN_REPAIR}</option><option value="DONE">{MT_L.DONE}</option>
              </select>
            </div>
          ))}
      </div>
    </>
  );
}

/** Quartos livres entre duas datas: a lista antiga fica à vista enquanto chega a nova (sem piscar). */
function useFreeRooms(from: string, to: string, except?: string): { free: HotelRoomMapRow[]; ready: boolean } {
  const [state, setState] = useState<{ key: string; free: HotelRoomMapRow[] }>({ key: '', free: [] }); const key = `${from}|${to}`;
  useEffect(() => {
    if (!nightsOf(from, to)) return undefined; let alive = true;
    api.hotel.available(from, to, except).then((free) => { if (alive) setState({ key, free }); }).catch((e) => { if (alive) why(e, 'Não foi possível ver os quartos livres.'); });
    return () => { alive = false; };
  }, [from, to, except, key]);
  return { free: state.free, ready: state.key === key };
}

/** Reserva: primeiro as datas, depois os quartos livres nessas datas (antes só deixava reservar os que estavam livres hoje). */
function BookRoom({ room, onClose, onCreated }: { room: HotelRoomMapRow | null; onClose(): void; onCreated(id: string): void }) {
  const ci = today();
  const [f, setF] = useState({ roomId: room?.id ?? '', guestName: '', guestPhone: '', guestEmail: '', notes: '', checkIn: ci, checkOut: addDays(ci, 1), guests: '1' });
  const [busy, setBusy] = useState(false);
  const nights = nightsOf(f.checkIn, f.checkOut); const { free, ready } = useFreeRooms(f.checkIn, f.checkOut);
  const people = Math.max(1, Number(f.guests) || 1); const fits = free.filter((r) => Number(r.capacity) >= people);
  const chosen = free.find((r) => r.id === f.roomId) ?? null; const taken = ready && nights > 0 && !!f.roomId && !chosen;
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!nights) { toast.warning('A saída deve ser depois da entrada.'); return; }
    if (!chosen) { toast.warning(taken ? 'Esse quarto já está ocupado nestas datas. Escolha outro.' : 'Escolha o quarto.'); return; }
    if (people > Number(chosen.capacity)) { toast.warning(`O ${chosen.name} leva ${chosen.capacity} pessoa${Number(chosen.capacity) === 1 ? '' : 's'}.`); return; }
    setBusy(true);
    try {
      const r = await api.hotel.createReservation({ roomId: chosen.id, guestName: f.guestName.trim() || undefined, guestPhone: f.guestPhone.trim() || undefined, guestEmail: f.guestEmail.trim() || undefined, notes: f.notes.trim() || undefined, checkIn: f.checkIn, checkOut: f.checkOut, guests: people });
      toast.success('Reserva criada.'); onCreated(r.id);
    } catch (e2) { why(e2, 'Falha ao reservar.'); } finally { setBusy(false); }
  };
  return (
    <Modal title={room ? `Reservar — ${room.name}` : 'Nova reserva'} onClose={onClose}>
      <form id="hr-form" onSubmit={(e) => void save(e)}>
        <div className="grid-2">
          <div className="field"><label htmlFor="hr-in">Entrada</label><input id="hr-in" name="entrada" type="date" required min={addDays(ci, -1)} value={f.checkIn}
            onChange={(e) => { const v = e.target.value; setF({ ...f, checkIn: v, checkOut: v && f.checkOut <= v ? addDays(v, Math.max(1, nights)) : f.checkOut }); }} /></div>
          <div className="field"><label htmlFor="hr-out">Saída</label><input id="hr-out" name="saida" type="date" required min={f.checkIn ? addDays(f.checkIn, 1) : undefined} value={f.checkOut} onChange={(e) => setF({ ...f, checkOut: e.target.value })} /></div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="hr-n">Nº de hóspedes</label><input id="hr-n" name="hospedes" value={f.guests} onChange={(e) => setF({ ...f, guests: e.target.value.replace(/\D/g, '').slice(0, 3) })} inputMode="numeric" autoComplete="off" /></div>
          <div className="field"><label htmlFor="hr-q">Quarto livre nestas datas</label>
            <select id="hr-q" name="quarto" value={chosen ? f.roomId : ''} onChange={(e) => setF({ ...f, roomId: e.target.value })}>
              <option value="">{!nights ? 'Escolha as datas' : !ready ? 'A procurar…' : fits.length ? 'Escolher…' : 'Nenhum quarto livre'}</option>
              {(chosen && !fits.includes(chosen) ? [chosen, ...fits] : fits).map((r) => <option key={r.id} value={r.id}>{r.name}{r.category ? ` · ${r.category}` : ''} · {r.capacity}p · {KZ(r.rate)}</option>)}
            </select></div>
        </div>
        {taken ? <p className="payf-e" role="alert" style={{ marginBottom: 10 }}>O {room && room.id === f.roomId ? room.name : 'quarto'} já está ocupado nestas datas. Mude as datas ou escolha outro.</p> : null}
        <div className="grid-2">
          <div className="field"><label htmlFor="hr-g">Hóspede</label><input id="hr-g" name="hospede" value={f.guestName} maxLength={120} autoComplete="off" onChange={(e) => setF({ ...f, guestName: e.target.value })} placeholder="Nome" /></div>
          <div className="field"><label htmlFor="hr-t">Telefone</label><input id="hr-t" name="telefone" type="tel" value={f.guestPhone} maxLength={40} autoComplete="off" onChange={(e) => setF({ ...f, guestPhone: e.target.value })} /></div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="hr-e">E-mail (opcional)</label><input id="hr-e" name="email" type="email" value={f.guestEmail} autoComplete="off" onChange={(e) => setF({ ...f, guestEmail: e.target.value })} /></div>
          <div className="field"><label htmlFor="hr-o">Notas (opcional)</label><input id="hr-o" name="notas" value={f.notes} maxLength={500} autoComplete="off" onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="ex.: chega às 22h" /></div>
        </div>
        <div className="row" style={{ alignItems: 'center', margin: '6px 0 12px' }}>
          <span className="muted">{chosen ? `${noites(nights)} × ${KZ(chosen.rate)}` : nights ? noites(nights) : ''}</span><span className="spacer" style={{ flex: 1 }} />
          <strong style={{ fontSize: 18 }}>{chosen ? KZ(nights * Number(chosen.rate)) : '—'}</strong>
        </div>
      </form>
      <button type="submit" form="hr-form" className="btn lg block" disabled={busy}>{busy ? 'A reservar…' : 'Confirmar reserva'}</button>
    </Modal>
  );
}

type Panel = 'pay' | 'edit' | 'room' | 'void' | null;
function ResDetail({ detail, manager, onClose, onChanged, onInvoiced }: { detail: HotelReservationDetail; manager: boolean; onClose(): void; onChanged(): void; onInvoiced(inv: IssuedInvoice, phone: string | null): void }) {
  const r = detail.reservation; const live = r.status === 'BOOKED' || r.status === 'CHECKED_IN'; const inside = r.status === 'CHECKED_IN';
  const [products, setProducts] = useState<ManagerProduct[]>([]);
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState({ description: '', price: '', iva: 'NOR' });
  const [panel, setPanel] = useState<Panel>(null); const [busy, setBusy] = useState(false);
  const booked = Number(r.nights), stayed = Number(r.stayed ?? r.nights), top = Math.max(booked, stayed);
  const [nights, setNights] = useState(String(top)); const [reason, setReason] = useState('');
  useEffect(() => { setNights(String(top)); }, [top]);
  // Catálogos com milhares de produtos: procura no servidor em vez de carregar tudo.
  useEffect(() => {
    if (!live) return undefined; let alive = true;
    const h = window.setTimeout(() => { api.products.list({ q: q.trim() || undefined, limit: 12 }).then((p) => { if (alive) setProducts(p.slice(0, 12)); }).catch(() => undefined); }, q ? 250 : 0);
    return () => { alive = false; window.clearTimeout(h); };
  }, [q, live]);

  /** Faz, mostra o erro se houver e atualiza a conta. Um toque de cada vez: dois toques seguidos não lançam o consumo a dobrar. */
  const act = async (fn: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    if (busy) return false; setBusy(true);
    try { await fn(); if (ok) toast.success(ok); setPanel(null); onChanged(); return true; } catch (e) { why(e); onChanged(); return false; } finally { setBusy(false); }
  };
  const addProduct = (code: string) => act(() => api.hotel.addFolio(r.id, { productCode: code, quantity: 1 }));
  const addExtra = async (e: React.FormEvent) => {
    e.preventDefault(); const unitPrice = amount(extra.price);
    if (!extra.description.trim()) { toast.warning('Descreva o consumo.'); return; }
    if (!unitPrice) { toast.warning('Indique o preço do consumo.'); return; }
    if (await act(() => api.hotel.addFolio(r.id, { description: extra.description.trim(), unitPrice, quantity: 1, ivaCode: extra.iva }))) setExtra({ ...extra, description: '', price: '' });
  };
  const cancel = async () => {
    if (await confirmDialog({ title: `Cancelar ${r.number}?`, message: `A reserva de ${r.guest_name || 'hóspede'} fica cancelada e o ${r.room_name ?? 'quarto'} volta a poder ser reservado.`, confirmLabel: 'Cancelar reserva', cancelLabel: 'Voltar', danger: true })) await act(() => api.hotel.status(r.id, 'CANCELLED'), 'Reserva cancelada.');
  };
  const folioTotal = detail.folio.reduce((a, it) => a + Math.round(Number(it.unit_price) * Number(it.quantity) * 100) / 100, 0);
  const charged = Math.min(top, Math.max(1, Number(nights) || top)); const total = Math.round((charged * Number(r.rate) + folioTotal) * 100) / 100;
  const invoice = async (pay: PayInput) => {
    if (busy) return; setBusy(true);
    try {
      const inv = await api.hotel.invoice(r.id, { ...pay, nights: charged });
      toast.success(`Fatura ${inv.invoiceNumber} emitida. Check-out feito.`);
      onInvoiced({ id: inv.invoiceId, number: inv.invoiceNumber, total: Number(inv.grossTotal) || total }, r.guest_phone ?? null);
    } catch (e) { why(e, 'Falha ao faturar.'); } finally { setBusy(false); }
  };
  const day = today(); const late = r.status === 'BOOKED' && ymd(r.check_in) < day;

  return (
    <Modal title={`${r.number} — ${SL(r.status)}`} onClose={onClose}>
      <div className="card" style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 13.5 }}><strong>{r.guest_name || 'Hóspede'}</strong>{r.guest_phone ? ` · ${r.guest_phone}` : ''}</div>
        <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{r.room_name || '—'} · {fd(r.check_in)} → {fd(r.check_out)} · {noites(booked)} · {r.guests}p</div>
        {r.guest_email ? <div className="muted" style={{ fontSize: 12.5, marginTop: 2, overflowWrap: 'anywhere' }}>{r.guest_email}</div> : null}
        {r.notes ? <div className="muted" style={{ fontSize: 12.5, marginTop: 2, overflowWrap: 'anywhere' }}>{r.notes}</div> : null}
        {inside && ymd(r.check_out) < day ? <div style={{ fontSize: 13, marginTop: 6, fontWeight: 600, color: 'var(--danger)' }}>Devia ter saído a {fd(r.check_out)}: já ficou {noites(stayed)}.</div> : null}
        {late ? <div style={{ fontSize: 13, marginTop: 6, fontWeight: 600, color: 'var(--danger)' }}>Devia ter chegado a {fd(r.check_in)}.</div> : null}
        {r.cancel_reason ? <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>Motivo: {r.cancel_reason}</div> : null}
      </div>

      {panel === null ? (
        <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
          {r.to_confirm ? <button className="btn success" disabled={busy} onClick={() => void act(() => api.hotel.confirm(r.id), 'Reserva confirmada.')}>Confirmar reserva online</button> : null}
          {r.status === 'BOOKED' ? <button className="btn" disabled={busy} onClick={() => void act(() => api.hotel.status(r.id, 'CHECKED_IN'), 'Check-in feito.')}>Check-in</button> : null}
          {inside ? <button className="btn success" onClick={() => setPanel('pay')} disabled={busy}>Faturar (AGT) e check-out</button> : null}
          {live ? <button className="btn ghost" disabled={busy} onClick={() => setPanel('edit')}>{inside ? 'Estender ou corrigir' : 'Alterar reserva'}</button> : null}
          {live ? <button className="btn ghost" disabled={busy} onClick={() => setPanel('room')}>Mudar de quarto</button> : null}
          {late ? <button className="btn ghost" disabled={busy} onClick={() => void act(() => api.hotel.status(r.id, 'NO_SHOW'), 'Marcada como não apareceu. O quarto está livre.')}>Não apareceu</button> : null}
          {r.status === 'BOOKED' ? <button className="btn ghost" disabled={busy} onClick={() => void cancel()}>Cancelar</button> : null}
          {inside && manager ? <button className="btn ghost" disabled={busy} onClick={() => setPanel('void')}>Anular estadia</button> : null}
          {(r.status === 'CANCELLED' || r.status === 'NO_SHOW') && ymd(r.check_out) > day ? <button className="btn ghost" disabled={busy} onClick={() => void act(() => api.hotel.status(r.id, 'BOOKED'), 'Reserva reativada.')}>Reativar reserva</button> : null}
          {r.status === 'CHECKED_OUT' ? <div className="banner success" style={{ width: '100%' }}>Reserva concluída.</div> : null}
        </div>
      ) : null}
      {panel === 'edit' ? <EditStay detail={detail} busy={busy} onBack={() => setPanel(null)} onSave={(dto) => void act(() => api.hotel.update(r.id, dto), 'Reserva atualizada.')} /> : null}
      {panel === 'room' ? <ChangeRoom detail={detail} busy={busy} onBack={() => setPanel(null)} onSave={(roomId, useRate) => void act(() => api.hotel.changeRoom(r.id, roomId, useRate), 'Quarto mudado.')} /> : null}
      {panel === 'void' ? (
        <form className="card" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); if (reason.trim().length < 3) { toast.warning('Escreva o motivo.'); return; } void act(() => api.hotel.status(r.id, 'CANCELLED', reason.trim()), 'Estadia anulada.'); }}>
          <p style={{ margin: '0 0 8px' }}>A conta de <b>{KZ(r.total)}</b> não será cobrada e o quarto vai para limpeza. Fica registado quem anulou e porquê.</p>
          <div className="field"><label htmlFor="hv-r">Motivo</label><input id="hv-r" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="ex.: entrada feita na reserva errada" /></div>
          <div className="row" style={{ gap: 8 }}><button type="submit" className="btn danger" disabled={busy}>Anular estadia</button><button type="button" className="btn ghost" onClick={() => setPanel(null)}>Voltar</button></div>
        </form>
      ) : null}
      {panel === 'pay' ? (
        <div className="card" style={{ marginBottom: 12 }}>
          {top > 1 ? (
            <div className="field"><label htmlFor="hp-n">Noites a cobrar</label>
              <input id="hp-n" type="number" min={1} max={top} step={1} value={nights} onChange={(e) => setNights(e.target.value)} aria-describedby="hp-h" />
              <small id="hp-h" className="muted">Reservou {noites(booked)} e ficou {noites(stayed)}.{stayed < booked ? ' Se sair antes, pode cobrar só as que ficou.' : ''}</small></div>
          ) : null}
          <PayForm total={total} busy={busy} onPay={(p) => void invoice(p)} customer={r.customer_id && r.customer_name ? { id: r.customer_id, name: r.customer_name } : null} />
          <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => setPanel(null)}>Voltar</button>
        </div>
      ) : null}

      {live && panel !== 'pay' ? (
        <>
          {/* Consumos do stock */}
          <label className="auth-label" htmlFor="hf-q" style={{ color: 'var(--muted)', fontSize: 13, fontWeight: 600, margin: '6px 0' }}>Adicionar consumo (stock)</label>
          <div className="card" style={{ padding: '2px 12px', marginBottom: 8 }}>
            <div className="row"><IconSearch size={18} /><input id="hf-q" type="search" style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none', padding: '10px 0', color: 'var(--text)' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Procurar produto…" /></div>
          </div>
          <div className="pgrid" style={{ maxHeight: 'calc(16vh / var(--uz, 1))', overflowY: 'auto', marginBottom: 10 }}>
            {products.map((p) => (
              <button key={p.id} className="pcard" disabled={busy} onClick={() => void addProduct(p.code)} style={{ cursor: 'pointer', textAlign: 'left' }}>
                <div className="pinfo"><div className="pname" style={{ fontSize: 13 }}>{p.name}</div><div className="pcode">{KZ(Number(p.unit_price) * (1 + (IVA_PCT[p.iva_code] ?? 0) / 100))}</div></div>
              </button>
            ))}
          </div>

          {/* Extra manual */}
          <form className="row" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end', flexWrap: 'wrap' }} onSubmit={(e) => void addExtra(e)}>
            <div className="field" style={{ flex: '1 1 150px', margin: 0 }}><label htmlFor="hx-d">Extra / serviço</label><input id="hx-d" value={extra.description} maxLength={200} onChange={(e) => setExtra({ ...extra, description: e.target.value })} placeholder="ex.: Lavandaria" /></div>
            <div className="field" style={{ flex: '0 1 110px', margin: 0 }}><label htmlFor="hx-p">Preço</label><input id="hx-p" value={extra.price} onChange={(e) => setExtra({ ...extra, price: e.target.value.replace(/[^\d.,\s]/g, '') })} inputMode="decimal" placeholder="0" /></div>
            <div className="field" style={{ flex: '0 1 120px', margin: 0 }}><label htmlFor="hx-i">IVA</label><select id="hx-i" value={extra.iva} onChange={(e) => setExtra({ ...extra, iva: e.target.value })}>{IVA.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <button type="submit" className="btn" disabled={busy}>Adicionar</button>
          </form>
        </>
      ) : null}

      <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 12 }}>
        <div className="list-row" style={{ padding: '10px 14px' }}>
          <div style={{ flex: 1, minWidth: 0 }}><strong style={{ fontSize: 13.5 }}>Estadia · {panel === 'pay' ? charged : booked}× {KZ(r.rate)}</strong></div>
          <span style={{ fontWeight: 700 }}>{KZ((panel === 'pay' ? charged : booked) * Number(r.rate))}</span>
        </div>
        {detail.folio.map((it) => (
          <div key={it.id} className="list-row" style={{ padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ fontSize: 13.5 }}>{Number(it.quantity)}× {it.description}</strong>
              <div className="muted" style={{ fontSize: 12 }}>{KZ(it.unit_price)}</div>
            </div>
            <span style={{ fontWeight: 700, marginRight: 8 }}>{KZ(Number(it.unit_price) * Number(it.quantity))}</span>
            {live ? <button className="btn sm ghost" disabled={busy} aria-label={`Retirar ${it.description}`} onClick={() => void act(() => api.hotel.removeFolio(it.id))}><IconTrash size={14} /></button> : null}
          </div>
        ))}
      </div>

      <div className="row" style={{ alignItems: 'center' }}>
        <strong style={{ fontSize: 16 }}>Total da conta</strong><span className="spacer" style={{ flex: 1 }} />
        <strong style={{ fontSize: 20 }}>{KZ(panel === 'pay' ? total : r.total)}</strong>
      </div>
    </Modal>
  );
}

/** Corrigir hóspede, contacto e datas. Com o hóspede já dentro só muda a saída (estender ou encurtar). */
function EditStay({ detail, busy, onBack, onSave }: { detail: HotelReservationDetail; busy: boolean; onBack(): void; onSave(dto: Record<string, unknown>): void }) {
  const r = detail.reservation; const inside = r.status === 'CHECKED_IN';
  const [f, setF] = useState({ guestName: r.guest_name ?? '', guestPhone: r.guest_phone ?? '', guestEmail: r.guest_email ?? '', notes: r.notes ?? '', checkIn: ymd(r.check_in), checkOut: ymd(r.check_out), guests: String(r.guests) });
  const nights = nightsOf(f.checkIn, f.checkOut);
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); if (!nights) { toast.warning('A saída deve ser depois da entrada.'); return; }
    onSave({ guestName: f.guestName.trim() || null, guestPhone: f.guestPhone.trim() || null, guestEmail: f.guestEmail.trim() || null, notes: f.notes.trim() || null, guests: Number(f.guests) || undefined, checkIn: f.checkIn, checkOut: f.checkOut });
  };
  return (
    <form className="card" style={{ marginBottom: 12 }} onSubmit={submit}>
      <div className="grid-2">
        <div className="field"><label htmlFor="he-in">Entrada</label><input id="he-in" type="date" required disabled={inside} value={f.checkIn} onChange={(e) => setF({ ...f, checkIn: e.target.value })} /></div>
        <div className="field"><label htmlFor="he-out">Saída</label><input id="he-out" type="date" required min={inside ? today() : f.checkIn ? addDays(f.checkIn, 1) : undefined} value={f.checkOut} onChange={(e) => setF({ ...f, checkOut: e.target.value })} /></div>
      </div>
      <div className="grid-2">
        <div className="field"><label htmlFor="he-g">Hóspede</label><input id="he-g" value={f.guestName} maxLength={120} autoComplete="off" onChange={(e) => setF({ ...f, guestName: e.target.value })} /></div>
        <div className="field"><label htmlFor="he-t">Telefone</label><input id="he-t" type="tel" value={f.guestPhone} maxLength={40} autoComplete="off" onChange={(e) => setF({ ...f, guestPhone: e.target.value })} /></div>
      </div>
      <div className="grid-2">
        <div className="field"><label htmlFor="he-e">E-mail</label><input id="he-e" type="email" value={f.guestEmail} autoComplete="off" onChange={(e) => setF({ ...f, guestEmail: e.target.value })} /></div>
        <div className="field"><label htmlFor="he-n">Nº de hóspedes</label><input id="he-n" value={f.guests} inputMode="numeric" autoComplete="off" onChange={(e) => setF({ ...f, guests: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></div>
      </div>
      <div className="field"><label htmlFor="he-o">Notas</label><input id="he-o" value={f.notes} maxLength={500} autoComplete="off" onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn" disabled={busy}>Guardar</button><button type="button" className="btn ghost" onClick={onBack}>Voltar</button>
        <span className="muted" style={{ marginLeft: 'auto' }}>{nights ? `${noites(nights)} · ${KZ(nights * Number(r.rate))}` : ''}</span>
      </div>
    </form>
  );
}

/** Mudar de quarto (avaria ou pedido do hóspede): a conta segue com ele. */
function ChangeRoom({ detail, busy, onBack, onSave }: { detail: HotelReservationDetail; busy: boolean; onBack(): void; onSave(roomId: string, useRate: boolean): void }) {
  const r = detail.reservation; const day = today(); const from = r.status === 'CHECKED_IN' && ymd(r.check_in) < day ? day : ymd(r.check_in); const to = ymd(r.check_out) > from ? ymd(r.check_out) : addDays(from, 1);
  const { free, ready } = useFreeRooms(from, to, r.id); const list = free.filter((x) => x.id !== r.room_id && Number(x.capacity) >= Number(r.guests));
  const [roomId, setRoomId] = useState(''); const [useRate, setUseRate] = useState(false); const chosen = list.find((x) => x.id === roomId);
  return (
    <form className="card" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); if (!chosen) { toast.warning('Escolha o quarto novo.'); return; } onSave(chosen.id, useRate); }}>
      <div className="field"><label htmlFor="hc-q">Quarto novo</label>
        <select id="hc-q" value={chosen ? roomId : ''} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">{!ready ? 'A procurar…' : list.length ? 'Escolher…' : 'Nenhum quarto livre nestas datas'}</option>
          {list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.category ? ` · ${x.category}` : ''} · {KZ(x.rate)}</option>)}
        </select></div>
      {chosen && Number(chosen.rate) !== Number(r.rate) ? <label className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 12 }}><input type="checkbox" checked={useRate} onChange={(e) => setUseRate(e.target.checked)} /> Cobrar {KZ(chosen.rate)} por noite (agora paga {KZ(r.rate)})</label> : null}
      <div className="row" style={{ gap: 8 }}><button type="submit" className="btn" disabled={busy}>Mudar de quarto</button><button type="button" className="btn ghost" onClick={onBack}>Voltar</button></div>
    </form>
  );
}
