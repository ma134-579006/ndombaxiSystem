import { PermissionsTable, type PermArea } from '../components/PermissionsTable';
import { UserAvatar } from '../components/UserAvatar';
import { confirmDialog, runBulk, readFileProgress, shrinkImage } from '../components/feedback';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import {
  STAFF_ROLES, STAFF_ROLE_LABELS,
  type CreateEmployeeInput, type EmployeeConsumption, type ManagerEmployee, type ManagerStaff, type ManagerStore, type StaffRoleName,
} from '../api/types';
import { IconBadge, IconCheck, IconChevronDown, IconEdit, IconMail, IconImage, IconPlus, IconSearch, IconShield, IconStore, IconUser, IconUsers, IconWallet } from '../components/Icons';
import { Modal } from '../components/ui';
import { AlsoStores, CHOOSE_STORE, MoveStoreModal, StoreField, StoreName, storeList, storeMissing, storesOf } from '../components/StaffStore';
import { PassPanel } from '../pass/PassCardView';
import { PassGlyph } from '../pass/PassScanDialog';
import { formatDate, formatKz } from '../format';

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

interface FormState {
  employeeNumber: string; fullName: string; position: string; department: string;
  baseSalary: string; iban: string; taxId: string; inssNumber: string; photoUrl: string;
  bonus: string; absenceDays: string;
  /** Acesso ao sistema (só na criação — obrigatório: email + senha). */
  email: string; password: string; role: StaffRoleName | ''; storeId: string; also: string[]; pin: string;
}
const EMPTY: FormState = {
  employeeNumber: '', fullName: '', position: '', department: '',
  baseSalary: '', iban: '', taxId: '', inssNumber: '', photoUrl: '',
  bonus: '', absenceDays: '',
  email: '', password: '', role: '', storeId: '', also: [], pin: '',
};
/** Papel sugerido pela função escrita (o administrador pode mudar). */
const roleFor = (position: string): StaffRoleName =>
  /caixa|operador/i.test(position) ? 'CASHIER' : /gerente|gestor|manager/i.test(position) ? 'STORE_MANAGER' : 'ATTENDANT';

/** Funcionários (RH): ficha com foto (qualquer formato), criar/editar; a foto
 *  aparece no cartão. Criar/editar exige COMPANY_ADMIN (a API valida). */
export function Employees() {
  // Tabela de Permissões: áreas e níveis lidos do próprio menu (import dinâmico
  // para não criar dependência circular com o App).
  const [perms, setPerms] = useState<PermArea[] | null>(null);
  const openPerms = async () => {
    const { TENANT_NAV } = await import('../App');
    const out: PermArea[] = [];
    for (const n of TENANT_NAV) {
      if (n.children?.length) for (const c of n.children) out.push({ label: c.label, group: n.label, min: c.min ?? n.min });
      else out.push({ label: n.label, min: n.min });
    }
    setPerms(out);
  };
  const [items, setItems] = useState<ManagerEmployee[]>([]);
  const [users, setUsers] = useState<ManagerStaff[]>([]);
  const [stores, setStores] = useState<ManagerStore[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [editing, setEditing] = useState<ManagerEmployee | null>(null);
  const [creating, setCreating] = useState(false);
  const [accessFor, setAccessFor] = useState<ManagerEmployee | null>(null);
  const [passFor, setPassFor] = useState<{ id: string; name: string } | null>(null);
  const [manageFor, setManageFor] = useState<{ user: ManagerStaff; name: string } | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showPwd, setShowPwd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Várias lojas: filtro da lista ('' = todas; 'NONE' = falta a loja) e mudança de loja.
  const [fStore, setFStore] = useState('');
  const [moving, setMoving] = useState<ManagerStaff[] | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const toggleSel = (id: string) => setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const bulkDeactivate = async () => {
    setBulkBusy(true); setError(null);
    try { for (const id of selected) await api.hr.terminateEmployee(id); setSelected(new Set()); await load(); }
    catch (er) { setError(er instanceof ApiError ? er.message : 'Falha ao cessar.'); } finally { setBulkBusy(false); }
  };
  const bulkActivate = async () => {
    setBulkBusy(true); setError(null);
    try { for (const id of selected) await api.hr.reactivateEmployee(id); setSelected(new Set()); await load(); setInfo('Acesso restabelecido (funcionário ativo).'); }
    catch (er) { setError(er instanceof ApiError ? er.message : 'Falha ao ativar.'); } finally { setBulkBusy(false); }
  };
  const bulkDelete = async () => {
    if (!(await confirmDialog({ message: `Eliminar ${selected.size} funcionário(s)? Os que têm histórico de folha são apenas cessados.`, danger: true }))) return;
    setBulkBusy(true); setError(null);
    let del = 0, deact = 0;
    try {
      const r = await runBulk({ title: 'A eliminar funcionários', items: [...selected], run: async ([id]) => { const x = await api.hr.removeEmployee(id); if (x.deleted) del++; else deact++; } });
      setSelected(new Set()); await load();
      if (deact > 0) setInfo(`${del} eliminado(s); ${deact} com histórico foram cessados.`);
      if (r.failed) setError(`${r.failed} não puderam ser eliminados (${r.firstError}).`);
    } catch (er) { setError(er instanceof ApiError ? er.message : 'Falha ao eliminar.'); } finally { setBulkBusy(false); }
  };

  // Opções por linha (como na listagem de Utilizadores do backoffice de referência).
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  useEffect(() => {
    if (!rowMenu) return;
    const close = (ev: MouseEvent) => { if (!(ev.target as HTMLElement).closest?.('.vd-opts')) setRowMenu(null); };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setRowMenu(null); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [rowMenu]);
  const rowStatus = async (id: string, activate: boolean) => {
    setBulkBusy(true); setError(null);
    try {
      if (activate) { await api.hr.reactivateEmployee(id); setInfo('Acesso restabelecido (funcionário ativo).'); }
      else await api.hr.terminateEmployee(id);
      await load();
    } catch (er) { setError(er instanceof ApiError ? er.message : 'Não foi possível alterar o estado.'); } finally { setBulkBusy(false); }
  };
  const rowRemove = async (e: ManagerEmployee) => {
    if (!(await confirmDialog({ message: `Remover ${e.full_name}? Com histórico de folha, fica apenas cessado.`, danger: true }))) return;
    setBulkBusy(true); setError(null);
    try { const x = await api.hr.removeEmployee(e.id); if (!x.deleted) setInfo(`${e.full_name} tem histórico: foi cessado.`); await load(); }
    catch (er) { setError(er instanceof ApiError ? er.message : 'Não foi possível remover.'); } finally { setBulkBusy(false); }
  };

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [emps, us, st] = await Promise.all([
        api.hr.employees(true),
        api.staff.listUsers().catch(() => [] as ManagerStaff[]),
        api.staff.listStores().catch(() => [] as ManagerStore[]),
      ]);
      setItems(emps); setUsers(us); setStores(st);
    }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Falha ao carregar funcionários.'); }
    finally { setLoading(false); }
  }, []);

  const usersByName = useMemo(() => {
    const m = new Map<string, ManagerStaff>();
    for (const u of users) m.set(norm(u.name), u);
    return m;
  }, [users]);
  const accessOf = (e: ManagerEmployee) => usersByName.get(norm(e.full_name)) ?? null;

  useEffect(() => { void load(); }, [load]);

  const openCreate = () => { setForm(EMPTY); setFormError(null); setCreating(true); };
  const openEdit = (e: ManagerEmployee) => {
    // pct guardada → dias de falta (pct = dias/30×100); arredonda a 0,5 dia.
    const pct = Number(e.absence_discount_pct ?? 0);
    const days = pct > 0 ? Math.round((pct / 100) * 30 * 2) / 2 : 0;
    setForm({
      employeeNumber: e.employee_number, fullName: e.full_name, position: e.position ?? '',
      department: e.department ?? '', baseSalary: e.base_salary, iban: e.iban ?? '',
      taxId: e.tax_id ?? '', inssNumber: e.inss_number ?? '', photoUrl: e.photo_url ?? '',
      bonus: Number(e.bonus ?? 0) > 0 ? String(Number(e.bonus)) : '',
      absenceDays: days > 0 ? String(days) : '',
      email: '', password: '', role: '', storeId: '', also: [], pin: '',
    });
    setFormError(null); setEditing(e);
  };
  const close = () => { setEditing(null); setCreating(false); };

  const onPickPhoto = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_800_000) { setFormError('Foto demasiado grande (máx. ~1,8 MB).'); return; }
    void readFileProgress(file).then((data) => shrinkImage(data, 400)).then((data) => setForm((f) => ({ ...f, photoUrl: data })));
  };

  const save = async () => {
    setFormError(null);
    if (!form.fullName.trim()) { setFormError('Indique o nome.'); return; }
    // Validação local de NIF/IBAN (mensagens claras antes de ir à API).
    const taxId = form.taxId.trim().toUpperCase();
    if (taxId && !(/^\d{9,10}$/.test(taxId) || /^\d{9}[A-Z]{2}\d{3}$/.test(taxId))) {
      setFormError('NIF inválido — 9–10 dígitos (empresa) ou 9 dígitos + 2 letras + 3 dígitos (pessoa singular).');
      return;
    }
    const iban = form.iban.replace(/\s+/g, '').toUpperCase();
    if (iban && !/^AO\d{23}$/.test(iban)) {
      setFormError('IBAN inválido — formato angolano: AO06 seguido de 21 dígitos (25 caracteres no total).');
      return;
    }
    const salary = Number(form.baseSalary) || 0;
    if (!editing) {
      if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) { setFormError('Indique o email do funcionário — é o login dele no sistema.'); return; }
      if (form.password.length < 8) { setFormError('Defina a senha do funcionário (mínimo 8 caracteres).'); return; }
      if (storeMissing(form.role || roleFor(form.position), form.storeId, stores)) { setFormError(CHOOSE_STORE); return; }
      if (form.pin && !/^\d{6}$/.test(form.pin)) { setFormError('O PIN da caixa tem de ter 6 dígitos (ou deixe vazio).'); return; }
    }
    setSaving(true);
    try {
      if (editing) {
        await api.hr.updateEmployee(editing.id, {
          employeeNumber: form.employeeNumber.trim() || undefined,
          fullName: form.fullName.trim(), position: form.position.trim() || undefined,
          department: form.department.trim() || undefined, baseSalary: salary,
          iban: iban || undefined, photoUrl: form.photoUrl || undefined,
          taxId: taxId || undefined,
          inssNumber: form.inssNumber.trim() || undefined,
        });
      } else {
        const payload: CreateEmployeeInput = {
          fullName: form.fullName.trim(),
          position: form.position.trim() || undefined, department: form.department.trim() || undefined,
          baseSalary: salary, iban: iban || undefined,
          taxId: taxId || undefined, inssNumber: form.inssNumber.trim() || undefined,
          photoUrl: form.photoUrl || undefined,
          email: form.email.trim().toLowerCase(), password: form.password,
          role: form.role || roleFor(form.position), storeId: form.storeId || undefined, storeIds: storeList(form.role || roleFor(form.position), form.storeId, form.also), pin: form.pin || undefined,
        };
        await api.hr.createEmployee(payload);
        setInfo(`Funcionário criado. Entra no sistema com ${payload.email} e a senha definida${payload.pin ? ' (e na caixa com o PIN)' : ''}.`);
      }
      close(); await load();
    } catch (e) {
      setFormError(e instanceof ApiError ? e.message : 'Não foi possível guardar (precisa de ser administrador).');
    } finally { setSaving(false); }
  };

  const q = search.trim().toLowerCase();
  // Conta ligada à ficha (user_id); fichas antigas: pelo nome.
  const accountOf = (e: ManagerEmployee) => (e.user_id ? users.find((x) => x.id === e.user_id) : undefined) ?? accessOf(e);
  const varias = stores.filter((s) => s.is_active).length > 1;
  const semLoja = (e: ManagerEmployee) => { const u = accountOf(e); return !!u?.is_active && storeMissing(u.role, u.store_id, stores); };
  const faltaLoja = varias ? items.filter(semLoja) : [];
  const filtered = items.filter((e) => (!q || e.full_name.toLowerCase().includes(q) || e.employee_number.toLowerCase().includes(q))
    && (!varias || !fStore || (fStore === 'NONE' ? semLoja(e) : storesOf(accountOf(e)).includes(fStore))));
  const contasDe = (ids: Set<string>) => items.filter((e) => ids.has(e.id)).map(accountOf).filter((u): u is ManagerStaff => !!u);
  const allSel = filtered.length > 0 && filtered.every((e) => selected.has(e.id));
  const toggleAll = () => setSelected(allSel ? new Set() : new Set(filtered.map((e) => e.id)));

  const activeEmps = items.filter((e) => e.status === 'ACTIVE');
  const payroll = activeEmps.reduce((s, e) => s + (Number(e.base_salary) || 0), 0);
  const withAccess = items.filter((e) => !!accessOf(e)).length;

  return (
    <div className="fx-wide">
      {perms ? <PermissionsTable areas={perms} onClose={() => setPerms(null)} /> : null}
      <div className="sticky-top">
        <div className="vd-head" style={{ marginBottom: 16 }}>
          <p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>Funcionários</span><span className="sep">/</span><span>Listagem</span></p>
          <span className="spacer" />
          <button className="vd-btn outline" onClick={() => void openPerms()}>Tabela de Permissões</button>
          <button className="vd-btn" onClick={openCreate}><IconPlus size={16} /> Adicionar Funcionário</button>
        </div>

        <div className="fx-stats" style={{ marginBottom: 0 }}>
          <div className="fx-stat"><span className="ic"><IconUsers size={20} /></span><div><div className="lb">Funcionários</div><div className="vl">{items.length}</div><div className="sb">{items.length - activeEmps.length} inactivo(s)</div></div></div>
          <div className="fx-stat"><span className="ic"><IconCheck size={20} /></span><div><div className="lb">Activos</div><div className="vl"><span className="fx-dot ok" />{activeEmps.length}</div><div className="sb">em funções</div></div></div>
          <div className="fx-stat"><span className="ic"><IconShield size={20} /></span><div><div className="lb">Com acesso ao sistema</div><div className="vl">{withAccess}</div><div className="sb">login ou PIN da Caixa</div></div></div>
          <div className="fx-stat"><span className="ic"><IconWallet size={20} /></span><div><div className="lb">Salários base</div><div className="vl">{formatKz(payroll)}</div><div className="sb">soma dos activos</div></div></div>
        </div>

        <div className="card toolbar-sticky" style={{ padding: '2px 14px' }}>
          <div className="row">
            <IconSearch size={18} />
            <input style={{ flex: 1, background: 'transparent', border: 'none', outline: 'none', padding: '13px 0', color: 'var(--text)' }}
              value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Procurar por nome ou nº…" aria-label="Procurar funcionário por nome ou nº" />
            {varias ? (
              <select className="emp-store" value={fStore} onChange={(e) => setFStore(e.target.value)} aria-label="Loja">
                <option value="">Todas as lojas</option>
                {stores.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                {faltaLoja.length || fStore === 'NONE' ? <option value="NONE">Falta a loja ({faltaLoja.length})</option> : null}
              </select>
            ) : null}
            {filtered.length > 0 ? (
              <label className="row" style={{ gap: 6, fontSize: 12.5, whiteSpace: 'nowrap', cursor: 'pointer' }}>
                <input type="checkbox" checked={allSel} onChange={toggleAll} aria-label="Selecionar todos" /> Todos
              </label>
            ) : null}
          </div>
        </div>

        {selected.size > 0 ? (() => {
          // Se TODOS os selecionados já estão inativos → oferece "Ativar" (repõe acesso).
          const selRows = items.filter((e) => selected.has(e.id));
          const allInactive = selRows.length > 0 && selRows.every((e) => e.status !== 'ACTIVE');
          return (
            <div className="card" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px' }}>
              <strong>{selected.size} selecionado(s)</strong>
              <span className="spacer" />
              {varias ? <button className="btn sm ghost" onClick={() => setMoving(contasDe(selected))} disabled={bulkBusy || contasDe(selected).length === 0}>Transferir de loja</button> : null}
              {allInactive
                ? <button className="btn sm success" onClick={bulkActivate} disabled={bulkBusy}>Ativar</button>
                : <button className="btn sm warn" onClick={bulkDeactivate} disabled={bulkBusy}>Desativar</button>}
              <button className="btn sm danger" onClick={bulkDelete} disabled={bulkBusy}>Eliminar</button>
            </div>
          );
        })() : null}
      </div>

      {faltaLoja.length && !loading ? (
        <div className="banner warn" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 260px' }}>{faltaLoja.length === 1 ? `${faltaLoja[0].full_name} ainda não tem loja.` : `${faltaLoja.length} funcionários ainda não têm loja.`} Até escolher, a caixa mostra a loja principal.</span>
          <button className="btn sm" onClick={() => { setFStore('NONE'); setSearch(''); setSelected(new Set(faltaLoja.map((e) => e.id))); setMoving(contasDe(new Set(faltaLoja.map((e) => e.id)))); }}>Escolher a loja</button>
        </div>
      ) : null}
      {info ? <div className="banner success">{info}</div> : null}
      {error ? <div className="banner danger">{error}</div> : null}

      {loading ? <div className="card"><div className="loading">A carregar…</div></div>
        : filtered.length === 0 ? (
          <div className="card"><div className="empty"><IconBadge size={40} /><p>Sem funcionários. Crie o primeiro.</p></div></div>
        ) : (
          <div className="vd-card vd-tablecard">
            <div className="vd-tablewrap">
              <table className="vd-table">
                <thead>
                  <tr>
                    <th className="chk"><input type="checkbox" checked={allSel} onChange={toggleAll} aria-label="Selecionar todos" /></th>
                    <th>Nome</th>
                    <th>Email</th>
                    <th>{varias ? 'Perfil e loja' : 'Perfil'}</th>
                    <th className="num">Salário base</th>
                    <th>Estado</th>
                    <th aria-label="Opções" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((e, i) => {
                    const u = accountOf(e);
                    const email = e.user_email ?? u?.email ?? null;
                    const roleKey = e.user_role ?? u?.role ?? null;
                    const hasPin = e.user_has_pin ?? u?.has_pin ?? false;
                    const active = e.status === 'ACTIVE';
                    return (
                      <tr key={e.id} className={`${selected.has(e.id) ? 'sel' : ''}${active ? '' : ' off'}`} style={{ animationDelay: `${Math.min(i, 12) * 18}ms` }}>
                        <td className="chk"><input type="checkbox" checked={selected.has(e.id)} onChange={() => toggleSel(e.id)} aria-label={`Selecionar ${e.full_name}`} /></td>
                        <td>
                          <div className="vd-name">
                            <UserAvatar photo={e.photo_url} name={e.full_name} size={34} />
                            <div>
                              <button className="vd-link" onClick={() => openEdit(e)}>{e.full_name}</button>
                              <span className="sub">{e.employee_number}{e.position ? ` · ${e.position}` : ''}</span>
                            </div>
                          </div>
                        </td>
                        <td>{email ? <a className="vd-link" href={`mailto:${email}`}>{email}</a> : <span className="sub">Sem acesso ao sistema</span>}
                          {u ? <button type="button" className="emp-pass-btn" onClick={() => setPassFor({ id: u.id, name: e.full_name })} title={`Pass de ${e.full_name}`}><PassGlyph /> Pass</button> : null}</td>
                        <td>{roleKey ? <>{STAFF_ROLE_LABELS[roleKey as StaffRoleName] ?? roleKey}{u && varias ? <span className="sub"><StoreName role={u.role} storeId={u.store_id} storeIds={u.store_ids} stores={stores} /></span> : null}{hasPin ? <span className="sub">com PIN da Caixa</span> : null}</> : '—'}</td>
                        <td className="num">{formatKz(Number(e.base_salary))}</td>
                        <td><span className={`vd-tag ${active ? 'ok' : e.status === 'TERMINATED' ? 'bad' : 'warn'}`}>{active ? 'Ativo' : e.status === 'TERMINATED' ? 'Cessado' : 'Suspenso'}</span></td>
                        <td className="num">
                          <div className="vd-opts">
                            <button className="vd-btn plain" aria-expanded={rowMenu === e.id} onClick={() => setRowMenu((m) => (m === e.id ? null : e.id))}>Opções <IconChevronDown size={13} /></button>
                            {rowMenu === e.id ? (
                              <div className="vd-drop" role="menu">
                                <button role="menuitem" onClick={() => { setRowMenu(null); openEdit(e); }}><IconEdit size={15} /> Editar</button>
                                {u ? <button role="menuitem" onClick={() => { setRowMenu(null); setPassFor({ id: u.id, name: e.full_name }); }}><PassGlyph /> Pass (ver / PDF)</button> : null}
                                {u ? <button role="menuitem" onClick={() => { setRowMenu(null); setManageFor({ user: u, name: e.full_name }); }}><IconShield size={15} /> Alterar PIN/Password</button>
                                  : active ? <button role="menuitem" onClick={() => { setRowMenu(null); setAccessFor(e); }}><IconShield size={15} /> Dar acesso ao sistema</button> : null}
                                {u && varias ? <button role="menuitem" onClick={() => { setRowMenu(null); setMoving([u]); }}><IconStore size={15} /> Transferir de loja</button> : null}
                                {active
                                  ? <button role="menuitem" onClick={() => { setRowMenu(null); void rowStatus(e.id, false); }} disabled={bulkBusy}>Desativar funcionário</button>
                                  : <button role="menuitem" onClick={() => { setRowMenu(null); void rowStatus(e.id, true); }} disabled={bulkBusy}>Ativar funcionário</button>}
                                <hr />
                                <button role="menuitem" className="danger" onClick={() => { setRowMenu(null); void rowRemove(e); }} disabled={bulkBusy}>Remover funcionário</button>
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

      <ConsumptionsPanel />

      {creating || editing ? (
        <Modal title={editing ? 'Editar funcionário' : 'Novo funcionário'} onClose={close}>
          {formError ? <div className="banner danger" style={{ marginBottom: 12 }}>{formError}</div> : null}
          <div className="emp-form">
            <div className="emp-photo">
              <UserAvatar photo={form.photoUrl} name={form.fullName || 'Novo funcionário'} size={76} />
              <div>
                <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
                  <IconImage size={15} /> {form.photoUrl ? 'Trocar foto' : 'Carregar foto'}
                  <input type="file" accept="image/*" hidden onChange={(ev) => onPickPhoto(ev.target.files?.[0])} />
                </label>
                <p className="muted">Opcional. Sem foto, mostram-se as iniciais do nome.</p>
              </div>
            </div>

            <div className="emp-sec">Dados pessoais</div>
            <div className="field"><label>Nome completo</label>
              <input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} autoFocus /></div>
            {editing ? (
              <div className="field"><label>Nº de funcionário</label>
                <input value={form.employeeNumber} onChange={(e) => setForm({ ...form, employeeNumber: e.target.value })} placeholder="ex.: F-001" /></div>
            ) : (
              <p className="muted emp-note">O <strong>nº de funcionário</strong> é atribuído automaticamente.</p>
            )}

            <div className="emp-sec">Função e remuneração</div>
            <div className="grid-2">
              <div className="field"><label>Função</label>
                <input value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} placeholder="ex.: Operador de caixa" /></div>
              <div className="field"><label>Departamento</label>
                <input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} placeholder="ex.: Vendas" /></div>
            </div>
            <div className="grid-2">
              <div className="field"><label>Salário base (Kz)</label>
                <input value={form.baseSalary} onChange={(e) => setForm({ ...form, baseSalary: e.target.value })} inputMode="decimal" placeholder="0" /></div>
              <div className="field"><label>IBAN</label>
                <input value={form.iban} onChange={(e) => setForm({ ...form, iban: e.target.value })} placeholder="AO06…" /></div>
            </div>

            {!editing ? (
              <>
                <div className="emp-sec">Acesso ao sistema <span className="emp-req">obrigatório</span></div>
                <div className="grid-2">
                  <div className="field"><label>Email (login) *</label>
                    <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="nome@empresa.ao" inputMode="email" autoComplete="off" /></div>
                  <div className="field"><label>Senha * <span className="muted">(mín. 8)</span></label>
                    <div className="emp-pwd">
                      <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} type={showPwd ? 'text' : 'password'} autoComplete="new-password" placeholder="••••••••" />
                      <button type="button" onClick={() => setShowPwd((v) => !v)} aria-label={showPwd ? 'Esconder senha' : 'Mostrar senha'}>{showPwd ? 'Esconder' : 'Mostrar'}</button>
                    </div></div>
                </div>
                <div className="grid-2">
                  <div className="field"><label>Papel (permissões)</label>
                    <select value={form.role || roleFor(form.position)} onChange={(e) => setForm({ ...form, role: e.target.value as StaffRoleName })}>
                      {STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
                    </select></div>
                  <StoreField id="emp-loja" role={form.role || roleFor(form.position)} stores={stores} value={form.storeId} onChange={(id) => setForm({ ...form, storeId: id })} />
                </div>
                <AlsoStores role={form.role || roleFor(form.position)} stores={stores} main={form.storeId} value={form.also} onChange={(also) => setForm({ ...form, also })} />
                <div className="field"><label>PIN da caixa <span className="muted">(opcional — 6 dígitos, para entrar na Caixa)</span></label>
                  <input value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} inputMode="numeric" placeholder="ex.: 482915" /></div>
              </>
            ) : null}

            <div className="emp-sec">Identificação fiscal e social</div>
            <div className="grid-2">
              <div className="field"><label>NIF</label>
                <input value={form.taxId} onChange={(e) => setForm({ ...form, taxId: e.target.value })} /></div>
              <div className="field"><label>Nº Segurança Social</label>
                <input value={form.inssNumber} onChange={(e) => setForm({ ...form, inssNumber: e.target.value })} /></div>
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 4px' }}>
            O <strong>bónus</strong> e as <strong>faltas</strong> definem-se ao <strong>processar a folha salarial</strong> (no pagamento), não aqui.
          </p>

          <button className="btn lg block" style={{ marginTop: 14 }} onClick={save} disabled={saving}>
            {saving ? 'A guardar…' : editing ? 'Guardar alterações' : 'Criar funcionário'}
          </button>
        </Modal>
      ) : null}

      {accessFor ? (
        <AccessModal
          employee={accessFor}
          stores={stores}
          onClose={() => setAccessFor(null)}
          onCreated={(temp) => {
            setAccessFor(null);
            if (temp) setInfo(`Acesso criado. Senha temporária: ${temp} — entrega ao funcionário (só aparece agora).`);
            else setInfo('Acesso criado.');
            void load();
          }}
        />
      ) : null}

      {moving ? (
        <MoveStoreModal people={moving} stores={stores} onClose={() => setMoving(null)}
          onDone={(m, falha) => { setMoving(null); setSelected(new Set()); setFStore(''); setInfo(m); void load().then(() => { if (falha) setError(falha); }); }} />
      ) : null}
      {passFor ? (
        <Modal title={`Pass — ${passFor.name}`} onClose={() => setPassFor(null)}>
          <PassPanel load={() => api.passes.staff(passFor.id)} regenerate={() => api.passes.regenerateStaff(passFor.id)}
            confirm={(m) => confirmDialog({ title: 'Gerar novo pass', message: m, confirmLabel: 'Gerar novo', danger: true })} />
        </Modal>
      ) : null}
      {manageFor ? (
        <ManageAccessModal
          user={manageFor.user}
          name={manageFor.name}
          stores={stores}
          onClose={() => setManageFor(null)}
          onInfo={(m) => setInfo(m)}
          onChanged={() => { setManageFor(null); void load(); }}
        />
      ) : null}
    </div>
  );
}

/** Gere o acesso de quem JÁ tem conta: repor senha (admin), definir/alterar PIN
 *  (caixa) e mudar papel/loja. O gerente regional e o gerente de loja usam isto
 *  para entrar tanto no painel como na caixa. */
function ManageAccessModal({
  user, name, stores, onClose, onInfo, onChanged,
}: {
  user: ManagerStaff;
  name: string;
  stores: ManagerStore[];
  onClose(): void;
  onInfo(m: string): void;
  onChanged(): void;
}) {
  const [role, setRole] = useState<StaffRoleName>(user.role as StaffRoleName);
  const [storeId, setStoreId] = useState(user.store_id ?? '');
  const [also, setAlso] = useState<string[]>(storesOf(user));
  const [pin, setPin] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const resetPwd = async () => {
    setErr(null);
    if (newPwd && newPwd.length < 6) { setErr('A senha tem de ter pelo menos 6 caracteres (ou deixa vazio para gerar automática).'); return; }
    setBusy('pwd');
    try {
      const r = await api.staff.resetPassword(user.id, newPwd || undefined);
      onInfo(newPwd
        ? `Senha de ${name} definida. Entra no painel com o email + a senha que escolheste.`
        : r.temporaryPassword
          ? `Nova senha de ${name}: ${r.temporaryPassword} — entrega-a (só aparece agora). Entra no painel com o email + esta senha.`
          : 'Senha reposta.');
      onClose();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falhou.'); }
    finally { setBusy(null); }
  };

  const savePin = async () => {
    setErr(null);
    if (!/^\d{6}$/.test(pin)) { setErr('O PIN da caixa tem de ter 6 dígitos.'); return; }
    setBusy('pin');
    try { await api.staff.setPin(user.id, pin); onInfo(`PIN da caixa de ${name} atualizado.`); onChanged(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falhou.'); }
    finally { setBusy(null); }
  };

  const saveRole = async () => {
    if (storeMissing(role, storeId, stores)) { setErr(CHOOSE_STORE); return; }
    setErr(null); setBusy('role');
    try { await api.staff.updateUser(user.id, { role, storeId: storeId || null, storeIds: storeList(role, storeId, also) ?? [] }); onInfo(`Permissões de ${name} atualizadas.`); onChanged(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falhou.'); }
    finally { setBusy(null); }
  };

  const isLocked = !!user.locked_until && new Date(user.locked_until) > new Date();
  const unlock = async () => {
    setErr(null); setBusy('unlock');
    try { await api.staff.unlock(user.id); onInfo(`Acesso de ${name} desbloqueado.`); onChanged(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falhou.'); }
    finally { setBusy(null); }
  };

  return (
    <Modal title={`Gerir acesso — ${name}`} onClose={onClose}>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}
      {isLocked ? (
        <div className="banner warn" style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>Acesso bloqueado temporariamente (tentativas falhadas).</span>
          <button className="btn sm" onClick={unlock} disabled={busy !== null}>{busy === 'unlock' ? 'A desbloquear…' : 'Desbloquear agora'}</button>
        </div>
      ) : (
        <button className="btn ghost block" style={{ marginBottom: 16 }} onClick={unlock} disabled={busy !== null}>
          {busy === 'unlock' ? 'A desbloquear…' : 'Desbloquear acesso (se bloqueado)'}
        </button>
      )}
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        Este utilizador entra no <strong>painel</strong> com o email + senha e na <strong>caixa</strong> com o nome + PIN.
        Aqui podes repor a senha, alterar o PIN e mudar o papel/loja.
      </p>

      <div className="field"><label>Papel (permissão)</label>
        <select value={role} onChange={(e) => setRole(e.target.value as StaffRoleName)}>
          {STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
        </select></div>
      <StoreField id="ger-loja" role={role} stores={stores} value={storeId} onChange={setStoreId} />
      <AlsoStores role={role} stores={stores} main={storeId} value={also} onChange={setAlso} />
      <button className="btn ghost block" style={{ marginBottom: 16 }} onClick={saveRole} disabled={busy !== null}>
        {busy === 'role' ? 'A guardar…' : 'Guardar papel/loja'}
      </button>

      <div className="field"><label>Novo PIN da caixa (6 dígitos)</label>
        <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" placeholder="ex.: 123456" /></div>
      <button className="btn ghost block" style={{ marginBottom: 16 }} onClick={savePin} disabled={busy !== null}>
        {busy === 'pin' ? 'A guardar…' : 'Definir/alterar PIN da caixa'}
      </button>

      <div className="field"><label>Nova senha do painel (deixa vazio para gerar automática)</label>
        <input value={newPwd} onChange={(e) => setNewPwd(e.target.value)} type="text" placeholder="define uma senha ou deixa vazio" autoComplete="new-password" /></div>
      <button className="btn block" onClick={resetPwd} disabled={busy !== null}>
        {busy === 'pwd' ? 'A guardar…' : newPwd ? 'Definir esta senha' : 'Repor senha (gera nova)'}
      </button>
    </Modal>
  );
}

/** Cria um utilizador (acesso ao sistema) ligado a um funcionário (mesmo nome). */
function AccessModal({
  employee, stores, onClose, onCreated,
}: {
  employee: ManagerEmployee;
  stores: ManagerStore[];
  onClose(): void;
  onCreated(temp?: string): void;
}) {
  const guessRole = (): StaffRoleName =>
    /caixa|operador/i.test(employee.position ?? '') ? 'CASHIER'
      : /gerente|gestor|manager/i.test(employee.position ?? '') ? 'STORE_MANAGER'
      : 'ATTENDANT';
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRoleName>(guessRole());
  const [storeId, setStoreId] = useState('');
  const [also, setAlso] = useState<string[]>([]);
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setErr(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setErr('Indique um email válido.'); return; }
    if (!/^\d{6}$/.test(pin)) { setErr('Defina o PIN de 6 dígitos — é necessário para o funcionário aparecer e entrar na caixa.'); return; }
    if (storeMissing(role, storeId, stores)) { setErr(CHOOSE_STORE); return; }
    if (password && password.length < 8) { setErr('A senha do painel tem de ter pelo menos 8 caracteres (ou deixa vazio para gerar automática).'); return; }
    setBusy(true);
    try {
      const r = await api.staff.createUser({
        name: employee.full_name,
        email: email.trim().toLowerCase(),
        role,
        storeId: storeId || undefined,
        storeIds: storeList(role, storeId, also),
        pin: pin || undefined,
        password: password || undefined,
      });
      onCreated(r.temporaryPassword);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível criar o acesso (precisa de ser administrador).'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title={`Dar acesso — ${employee.full_name}`} onClose={onClose}>
      {err ? <div className="banner danger" style={{ marginBottom: 12 }}>{err}</div> : null}
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        Cria a conta de acesso deste funcionário. O <strong>papel</strong> define as permissões. Na <strong>caixa</strong>, o operador entra escolhendo o <strong>nome</strong> e digitando o <strong>PIN</strong> — por isso defina um PIN abaixo.
      </p>
      <div className="field"><label>Email (login)</label>
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nome@empresa.ao" inputMode="email" /></div>
      <div className="grid-2">
        <div className="field"><label>Papel (permissão)</label>
          <select value={role} onChange={(e) => setRole(e.target.value as StaffRoleName)}>
            {STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
          </select></div>
        <StoreField id="acc-loja" role={role} stores={stores} value={storeId} onChange={setStoreId} />
      </div>
      <AlsoStores role={role} stores={stores} main={storeId} value={also} onChange={setAlso} />
      <div className="field"><label>PIN da caixa (6 dígitos — necessário para entrar na caixa)</label>
        <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" placeholder="ex.: 123456" /></div>
      <div className="field"><label>Senha do painel (opcional — vazio gera automática)</label>
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="text" placeholder="define uma senha ou deixa vazio" autoComplete="new-password" /></div>
      <button className="btn lg block" style={{ marginTop: 8 }} onClick={submit} disabled={busy}>
        {busy ? 'A criar…' : 'Criar acesso'}
      </button>
    </Modal>
  );
}

/**
 * Consumo próprio dos funcionários (em especial o caixa): lançamentos
 * registados no terminal que são descontados no salário (motivo: consumo
 * próprio). Mostra o que está por descontar e o histórico já processado.
 */
export function SelfConsumption() {
  return (
    <div className="vd-page">
      <div className="vd-head"><p className="vd-crumb"><span style={{ color: 'var(--primary-text, var(--primary))' }}>Configuração</span><span className="sep">/</span><span>Autoconsumo</span></p></div>
      <p className="muted" style={{ margin: '0 0 12px' }}>Produtos consumidos pelos funcionários (registados no terminal como consumo próprio) e descontados no salário.</p>
      <ConsumptionsPanel page />
    </div>
  );
}

function ConsumptionsPanel({ page = false }: { page?: boolean } = {}) {
  const [rows, setRows] = useState<EmployeeConsumption[] | null>(null);
  const [open, setOpen] = useState(page);
  useEffect(() => { api.hr.consumptions().then(setRows).catch(() => setRows([])); }, []);
  if (rows == null) return null;
  const pending = rows.filter((r) => r.status === 'PENDING');
  const pendingTotal = pending.reduce((s, r) => s + Number(r.total), 0);
  if (rows.length === 0) return page ? <div className="vd-card"><div className="vd-empty">Ainda não há consumos próprios registados.</div></div> : null;
  return (
    <div className="card" style={{ marginTop: page ? 0 : 16 }}>
      <div className="row" style={{ alignItems: 'center', cursor: 'pointer' }} onClick={() => setOpen((v) => !v)}>
        <h3 style={{ margin: 0 }}>Consumo próprio</h3>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>
          {pending.length} por descontar · <strong>{formatKz(pendingTotal)}</strong>
        </span>
        <span style={{ marginLeft: 10 }}>{open ? '▾' : '▸'}</span>
      </div>
      {open ? (
        <div style={{ marginTop: 12 }}>
          <table className="ptable stack" style={{ width: '100%' }}>
            <thead><tr>
              <th style={{ textAlign: 'left' }}>Funcionário</th>
              <th style={{ textAlign: 'left' }}>Produto</th>
              <th style={{ textAlign: 'right' }}>Qtd</th>
              <th style={{ textAlign: 'right' }}>Total</th>
              <th style={{ textAlign: 'left' }}>Motivo</th>
              <th style={{ textAlign: 'left' }}>Estado</th>
              <th style={{ textAlign: 'left' }}>Data</th>
            </tr></thead>
            <tbody>
              {rows.slice(0, 100).map((r) => (
                <tr key={r.id}>
                  <td data-label="Funcionário">{r.staff_name}</td>
                  <td data-label="Produto">{r.description}</td>
                  <td data-label="Qtd" style={{ textAlign: 'right' }}>{Number(r.quantity)}</td>
                  <td data-label="Total" style={{ textAlign: 'right' }}>{formatKz(r.total)}</td>
                  <td data-label="Motivo">Consumo próprio</td>
                  <td data-label="Estado">{r.status === 'DEDUCTED' ? 'Descontado' : 'Pendente'}</td>
                  <td data-label="Data">{formatDate(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
