import { LangChoice, IconGlobe } from '../components/LangPicker';
import type { CompanyProfile } from '../api/types';
import { confirmDialog, toast, readFileProgress } from '../components/feedback';
import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import { STAFF_ROLE_LABELS, type ManagerStaff, type SiteSettings } from '../api/types';
import { Modal } from '../components/ui';
import { UserAvatar } from '../components/UserAvatar';
import { IconBuilding, IconImage, IconReceipt } from '../components/Icons';
import { ShopServerCard } from './ShopServerCard';
import { PriceGroupsCard } from './PriceGroups';
import { TwoFactorCard } from '../components/TwoFactorCard';
import { useAuth } from '../auth/AuthContext';

/**
 * Configurações da empresa (admin): branding (logo/nome), dados e dizeres dos
 * recibos, reposição de senhas/PIN dos funcionários, plano e impressora.
 */
type SettingsTab = 'brand' | 'modules' | 'stock' | 'prices' | 'passwords' | 'security' | 'printer' | 'loja' | 'lang';
/** Separador pedido pelo painel CONFIG («Modelos» = impressão dos recibos). */
function pickTab(t: string | null | undefined): SettingsTab | null {
  if (t === 'receipts') return 'printer';
  return t === 'brand' || t === 'modules' || t === 'stock' || t === 'prices' ? t : null;
}

export function Settings() {
  const { user } = useAuth();
  type Tab = SettingsTab;
  // O painel CONFIG (menu lateral) escolhe o separador: "Dados da Empresa" ou "Definições".
  const [tab, setTab] = useState<Tab>(() => {
    try { const t = pickTab(sessionStorage.getItem('lps.settings.tab')); if (t) return t; } catch { /* */ }
    return 'brand';
  });
  useEffect(() => {
    const on = (e: Event) => { const t = pickTab((e as CustomEvent<string>).detail); if (t) setTab(t); };
    // Consumido DEPOIS de montar (a inicialização pode correr 2× em desenvolvimento).
    try { sessionStorage.removeItem('lps.settings.tab'); } catch { /* */ }
    window.addEventListener('lps:settings-tab', on);
    return () => window.removeEventListener('lps:settings-tab', on);
  }, []);
  return (
    <>
      <div className="content-head">
        <h2>Configurações</h2>
      </div>
      <div className="fx-tabs inv-tabs">
        <button className={tab === 'brand' ? 'on' : ''} onClick={() => setTab('brand')}>Empresa & Recibos</button>
        <button className={tab === 'modules' ? 'on' : ''} onClick={() => setTab('modules')}>Módulos</button>
        <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>Stock</button>
        <button className={tab === 'prices' ? 'on' : ''} onClick={() => setTab('prices')}>Grupos de Preço</button>
        <button className={tab === 'passwords' ? 'on' : ''} onClick={() => setTab('passwords')}>Senhas dos funcionários</button>
        <button className={tab === 'security' ? 'on' : ''} onClick={() => setTab('security')}>Verificação em 2 passos</button>
        <button className={tab === 'printer' ? 'on' : ''} onClick={() => setTab('printer')}>Impressora & Plano</button>
        <button className={tab === 'loja' ? 'on' : ''} onClick={() => setTab('loja')}>Servidor da loja</button>
        <button className={tab === 'lang' ? 'on' : ''} onClick={() => setTab('lang')}>Idioma</button>
      </div>
      {tab === 'brand' ? <BrandingCard /> : null}
      {tab === 'modules' ? <ModulesCard /> : null}
      {tab === 'stock' ? <StockCard /> : null}
      {tab === 'prices' ? <PriceGroupsCard /> : null}
      {tab === 'passwords' ? <PasswordsCard /> : null}
      {tab === 'security' ? <TwoFactorCard email={user?.email} /> : null}
      {tab === 'printer' ? <PrinterCard /> : null}
      {tab === 'loja' ? <ShopServerCard /> : null}
      {tab === 'lang' ? <div className="card acc-lang"><h3 className="acc-h"><IconGlobe size={18} /> Idioma</h3><LangChoice /></div> : null}
    </>
  );
}

/**
 * Stock (como no Vendus: Configuração → Definições → Stock). "Permitir vender
 * produtos sem stock" é OPCIONAL e fica desligado por omissão: quando ligado,
 * a Caixa, o painel, a loja online e o LPS Kwanza vendem produtos com stock
 * nulo ou negativo (o saldo fica negativo até dar entrada de stock).
 */
function StockCard() {
  const [on, setOn] = useState<boolean | null>(null);
  // Partilha entre lojas: só faz sentido (e só aparece) com mais de uma.
  const { user } = useAuth();
  const [stores, setStores] = useState(0);
  const [share, setShare] = useState({ products: false, stock: false });
  useEffect(() => { api.inventory.warehouses().then((w) => setStores(w.length)).catch(() => undefined); }, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.site.get().then((x) => { setOn(x.allow_sell_without_stock === true); setShare({ products: x.share_products === true, stock: x.share_stock === true }); })
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.'));
  }, []);
  const save = async (next: boolean) => {
    if (next && !(await confirmDialog({ title: 'Permitir vender sem stock?', message: 'A Caixa, o painel e as lojas online passam a vender produtos com stock nulo ou negativo. O stock fica negativo até dar entrada de mercadoria.', confirmLabel: 'Ativar' }))) return;
    setBusy(true); setErr(null);
    const prev = on; setOn(next);
    try {
      await api.site.update({ allowSellWithoutStock: next });
      toast.success(next ? 'Venda sem stock ativada em todo o sistema.' : 'Venda sem stock desativada — produtos sem stock voltam a ficar bloqueados.');
    } catch (e) { setOn(prev); setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.'); }
    finally { setBusy(false); }
  };
  const saveShare = async (what: 'products' | 'stock', next: boolean) => {
    const ask = what === 'products'
      ? (next
        ? { title: 'Partilhar produtos entre as lojas?', message: 'Os produtos sem loja escolhida passam a vender-se em todas. Os que têm loja escolhida ficam só nas suas.', confirmLabel: 'Partilhar' }
        : { title: 'Separar os produtos por loja?', message: 'Os produtos sem loja escolhida passam a vender-se só nas lojas onde já tiveram stock. Os novos ficam na loja de quem os criar.', confirmLabel: 'Separar' })
      : (next
        ? { title: 'Partilhar o stock entre as lojas?', message: 'Todas as lojas passam a vender do mesmo stock (a soma das lojas). As quantidades não se alteram e pode voltar atrás.', confirmLabel: 'Partilhar' }
        : { title: 'Separar o stock por loja?', message: 'Cada loja volta a vender só do seu stock. O que se vendeu com o stock partilhado saiu da loja principal: confirme as quantidades com uma contagem.', confirmLabel: 'Separar' });
    if (!(await confirmDialog(ask))) return;
    setBusy(true); setErr(null);
    const prev = share; setShare({ ...share, [what]: next });
    try {
      await api.site.update(what === 'products' ? { shareProducts: next } : { shareStock: next });
      toast.success(what === 'products' ? (next ? 'Produtos partilhados entre as lojas.' : 'Cada loja vende os seus produtos.') : (next ? 'Stock partilhado entre as lojas.' : 'Cada loja tem o seu stock.'));
    } catch (e) { setShare(prev); setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.'); }
    finally { setBusy(false); }
  };
  if (on === null && !err) return <div className="card"><div className="loading">A carregar…</div></div>;
  return (
    <div className="card set-stock">
      <h3><IconBuilding size={18} /> Stock</h3>
      {err ? <div className="banner danger">{err}</div> : null}
      <label className="set-check">
        <input type="checkbox" checked={!!on} disabled={busy || on === null} onChange={(e) => void save(e.target.checked)} />
        <span>
          <b>Permitir vender produtos sem stock</b>
          <small>Se pretende que seja possível vender produtos cujo stock seja nulo ou negativo. Aplica-se à Caixa, ao painel e às duas lojas online.</small>
        </span>
      </label>
      {stores > 1 && !(user?.role === 'STORE_MANAGER' && user?.storeId) ? (
        <>
          <label className="set-check">
            <input type="checkbox" checked={share.products} disabled={busy || on === null} onChange={(e) => void saveShare('products', e.target.checked)} />
            <span>
              <b>Partilhar produtos entre as lojas</b>
              <small>Os produtos sem loja escolhida vendem-se em todas as lojas. Desligado, cada produto fica na loja de quem o criou.</small>
            </span>
          </label>
          <label className="set-check">
            <input type="checkbox" checked={share.stock} disabled={busy || on === null} onChange={(e) => void saveShare('stock', e.target.checked)} />
            <span>
              <b>Partilhar stock entre as lojas</b>
              <small>Todas as lojas vendem do mesmo stock. Desligado, cada loja tem o seu.</small>
            </span>
          </label>
        </>
      ) : null}
    </div>
  );
}

/** Módulos ativáveis por empresa. Hoje: Loja Online (portal público). */
function ModulesCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.site.get().then((x) => setEnabled(x.online_store_enabled !== false))
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.'));
  }, []);

  const toggle = async (next: boolean) => {
    setBusy(true); setErr(null);
    const prev = enabled;
    setEnabled(next); // otimista
    try {
      await api.site.update({ onlineStoreEnabled: next });
      toast.success(next ? 'Loja Online ativada.' : 'Loja Online desativada — o portal público fica indisponível.');
    } catch (e) {
      setEnabled(prev);
      setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.');
    } finally { setBusy(false); }
  };

  if (enabled === null) return <div className="card"><div className="loading">A carregar…</div></div>;
  return (
    <div className="card">
      <h3><IconBuilding size={18} /> Módulos</h3>
      {err ? <div className="banner danger">{err}</div> : null}
      <div className="switch-row" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700 }}>Loja Online</div>
          <p className="muted" style={{ margin: '3px 0 0', fontSize: 13 }}>
            Portal público de vendas/reservas/pedidos, adaptado ao seu ramo. Quando <strong>desligado</strong>,
            o portal fica indisponível e os menus da loja (Loja & Marca, Encomendas) desaparecem do painel.
            O resto do ERP funciona normalmente.
          </p>
        </div>
        <label className="switch" aria-label="Loja Online">
          <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
          <span className="tk" /><span className="th" />
        </label>
      </div>
    </div>
  );
}

function BrandingCard() {
  const [s, setS] = useState<SiteSettings | null>(null);
  const [brandName, setBrandName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [address, setAddress] = useState('');
  const [receiptMessage, setReceiptMessage] = useState('');
  const [defaultIva, setDefaultIva] = useState('NOR');
  const [clinicalIva, setClinicalIva] = useState('NOR');
  const [slogan, setSlogan] = useState('');
  const [profile, setProfile] = useState<CompanyProfile>({});
  const [legal, setLegal] = useState<{ nif: string; companyName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.site.get().then((x) => {
      setS(x); setBrandName(x.brand_name ?? ''); setLogoUrl(x.logo_url ?? '');
      setContactPhone(x.contact_phone ?? ''); setContactEmail(x.contact_email ?? '');
      setAddress(x.address ?? ''); setReceiptMessage(x.receipt_message ?? '');
      setDefaultIva(x.default_iva_code || 'NOR');
      setClinicalIva(x.clinical_iva_code || 'NOR');
      setSlogan(x.tagline ?? ''); setProfile(x.company_profile ?? {});
    }).catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.'));
    api.branding().then((b) => setLegal({ nif: b.nif, companyName: b.companyName })).catch(() => undefined);
  }, []);

  const onLogo = (file?: File) => {
    if (!file) return;
    if (file.size > 1_500_000) { setErr('Logótipo demasiado grande (máx. ~1,5 MB).'); return; }
    void readFileProgress(file).then((data) => setLogoUrl(data));
  };

  const save = async () => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      await api.site.update({ brandName: brandName.trim() || undefined, logoUrl: logoUrl || undefined, contactPhone, contactEmail, address, receiptMessage, defaultIvaCode: defaultIva, clinicalIvaCode: clinicalIva, tagline: slogan, companyProfile: profile });
      setMsg('Guardado.');
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao guardar.'); }
    finally { setBusy(false); }
  };

  if (!s) return <div className="card"><div className="loading">A carregar…</div></div>;
  const P = (k: keyof CompanyProfile) => ({ value: profile[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement>) => setProfile({ ...profile, [k]: e.target.value }) });
  // Modelo "Definições da Conta" do backoffice de referência: rótulo à esquerda,
  // campo à direita, linhas com traço; Contribuinte e Empresa vêm do registo legal.
  return (
    <div className="vd-card vd-formpage">
      <p className="vd-sect">Definições da Conta</p>
      {err ? <div className="vd-err" role="alert">{err}</div> : null}
      {msg ? <div className="banner success">{msg}</div> : null}
      <div className="field"><label>Logótipo</label>
        <div className="row" style={{ gap: 12, alignItems: 'center' }}>
          <div style={{ width: 64, height: 64, borderRadius: 4, border: '1px solid var(--border)', display: 'grid', placeItems: 'center', overflow: 'hidden', background: 'var(--surface-2)' }}>
            {logoUrl ? <img src={logoUrl} alt="logo" style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <IconImage size={26} />}
          </div>
          <label className="vd-btn outline">
            {logoUrl ? 'Trocar logótipo' : 'Carregar logótipo'}
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onLogo(e.target.files?.[0])} />
          </label>
          {logoUrl ? <button className="vd-btn plain" onClick={() => setLogoUrl('')}>Remover</button> : null}
        </div></div>
      <div className="field"><label>Contribuinte</label><input value={legal?.nif ?? ''} readOnly disabled /></div>
      <div className="field"><label>Empresa</label><input value={legal?.companyName ?? ''} readOnly disabled /></div>
      <div className="field"><label>Nome Comercial</label><input value={brandName} onChange={(e) => setBrandName(e.target.value)} maxLength={120} /></div>
      <div className="field"><label>Slogan</label><input value={slogan} onChange={(e) => setSlogan(e.target.value)} maxLength={160} /></div>
      <div className="field"><label>Capital Social</label><input {...P('shareCapital')} maxLength={60} /></div>
      <div className="field"><label>Conservatória</label><input {...P('registry')} maxLength={120} /></div>
      <div className="field"><label>Morada</label><input value={address} onChange={(e) => setAddress(e.target.value)} /></div>
      <div className="field"><label>Código Postal</label><input {...P('postalCode')} maxLength={20} /></div>
      <div className="field"><label>Cidade</label><input {...P('city')} maxLength={80} /></div>
      <div className="field"><label>Região</label><input {...P('region')} maxLength={80} /></div>
      <div className="field"><label>Telefone/Telemóvel</label><input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} /></div>
      <div className="field"><label>E-mail</label><input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} /></div>
      <div className="field"><label>Website</label><input {...P('website')} maxLength={160} /></div>
      <div className="field"><label>Moeda</label><input value="Kwanza (AOA)" readOnly disabled /></div>
      <div className="field"><label>Taxa de IVA Predefinida</label>
        <select value={defaultIva} onChange={(e) => setDefaultIva(e.target.value)}>
          <option value="NOR">NOR (14%)</option>
          <option value="INT">INT (7%)</option>
          <option value="RED">RED (5%)</option>
          <option value="ISE">ISE (0% — isento)</option>
          <option value="OUT">OUT (0% — não sujeito)</option>
        </select></div>
      <div className="field"><label htmlFor="clinical-iva">IVA dos atos de saúde</label>
        <select id="clinical-iva" value={clinicalIva} onChange={(e) => setClinicalIva(e.target.value)}>
          <option value="NOR">NOR (14%)</option>
          <option value="ISE">ISE (isento)</option>
        </select></div>
      <div className="field"><label>CAE</label><input {...P('cae')} maxLength={40} /></div>
      <div className="field"><label>IBAN</label><input {...P('iban')} placeholder="AO06 …" maxLength={50} /></div>
      <div className="field"><label>Dizeres do recibo</label><textarea value={receiptMessage} onChange={(e) => setReceiptMessage(e.target.value)} rows={2} maxLength={500} /></div>
      <div className="vd-formpage-acts"><button className="vd-btn big" onClick={save} disabled={busy}>{busy ? 'A guardar…' : 'Guardar'}</button></div>
    </div>
  );
}

function PasswordsCard() {
  const [users, setUsers] = useState<ManagerStaff[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => { api.staff.listUsers().then(setUsers).catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.')); }, []);

  const reset = async (u: ManagerStaff) => {
    if (!(await confirmDialog({ message: `Repor a senha de ${u.name}? Será gerada uma senha temporária.` }))) return;
    setBusyId(u.id); setResult(null); setErr(null);
    try {
      const r = await api.staff.resetPassword(u.id);
      setResult(r.temporaryPassword ? `Senha temporária de ${u.name}: ${r.temporaryPassword}` : `Senha de ${u.name} reposta.`);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao repor.'); }
    finally { setBusyId(null); }
  };

  const [pinFor, setPinFor] = useState<ManagerStaff | null>(null);
  const [pinVal, setPinVal] = useState('');
  const savePin = async () => {
    const u = pinFor; if (!u) return;
    // O PIN é SEMPRE de 6 dígitos (regra única em todo o sistema — a API rejeita outros tamanhos).
    if (!/^\d{6}$/.test(pinVal)) { setErr('PIN inválido — tem de ter exatamente 6 dígitos.'); return; }
    setBusyId(u.id); setResult(null); setErr(null);
    try { await api.staff.setPin(u.id, pinVal); setResult(`PIN de ${u.name} actualizado.`); setPinFor(null); setPinVal(''); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Falha ao definir PIN.'); }
    finally { setBusyId(null); }
  };

  return (
    <div className="card">
      <h3><IconBuilding size={18} /> Senhas e PIN dos funcionários</h3>
      <p className="muted">Reponha a senha (login) ou o PIN (caixa) de qualquer funcionário, incluindo administradores.</p>
      {err ? <div className="banner danger">{err}</div> : null}
      {result ? <div className="banner success">{result}</div> : null}
      <div className="rc-list">
        {users.map((u) => (
          <div key={u.id} className="rc-row rc-static st-READY pw-row">
            <UserAvatar name={u.name} email={u.email} size={42} />
            <div className="rc-main">
              <strong>{u.name}</strong>
              <div className="muted">{u.email}</div>
            </div>
            <span className="rc-state">{(STAFF_ROLE_LABELS as Record<string, string>)[u.role] ?? u.role}</span>
            <div className="lv-act">
              <button className="btn sm ghost" onClick={() => reset(u)} disabled={busyId === u.id}>Repor senha</button>
              <button className="btn sm ghost" onClick={() => { setPinFor(u); setPinVal(''); setErr(null); }} disabled={busyId === u.id}>Definir PIN</button>
            </div>
          </div>
        ))}
      </div>
      {pinFor ? (
        <Modal title={`PIN da caixa — ${pinFor.name}`} onClose={() => setPinFor(null)}>
          <p className="muted" style={{ marginTop: 0 }}>Defina um PIN de <strong>6 dígitos</strong> para {pinFor.name} entrar na caixa.</p>
          <div className="field"><label>Novo PIN</label>
            <input inputMode="numeric" autoFocus value={pinVal} maxLength={6} placeholder="••••••"
              onChange={(e) => setPinVal(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={(e) => { if (e.key === 'Enter') void savePin(); }} /></div>
          <button className="btn lg block" onClick={() => void savePin()} disabled={pinVal.length !== 6 || busyId === pinFor.id}>Guardar PIN</button>
        </Modal>
      ) : null}
    </div>
  );
}

function PrinterCard() {
  const testPrint = () => {
    const w = window.open('', '_blank', 'width=420,height=600');
    if (!w) { toast.error('Permita popups para imprimir a página de teste.'); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Teste de impressão</title>
      <style>@page{size:80mm auto;margin:0} body{font-family:Arial,sans-serif;width:80mm;margin:0;padding:8px;text-align:center}
      h2{margin:6px 0} .l{border-top:1px dashed #000;margin:8px 0} small{color:#333}</style></head><body>
      <h2>Página de teste</h2><div class="l"></div>
      <p>Se está a ler isto, a impressora está a funcionar.</p>
      <p>80 mm · ${new Date().toLocaleString('pt-PT')}</p>
      <div class="l"></div><small>LPS Vendas</small>
      <script>window.onload=function(){window.print()}<\/script></body></html>`);
    w.document.close();
  };
  return (
    <div className="card">
      <h3><IconReceipt size={18} /> Impressora &amp; Plano</h3>
      <p className="muted"><strong>Impressora térmica (80/58 mm):</strong> o tamanho do papel escolhe-se no <strong>caixa</strong>, no recibo (botão de tamanho de papel) e fica memorizado nesse dispositivo.</p>
      <div className="pr-steps">
        <div className="pr-step"><i>1</i><div><b>Ligue a impressora</b><span>WiFi/rede: adicione-a uma vez como impressora do sistema (Definições → Impressoras → Adicionar → WiFi/IP).</span></div></div>
        <div className="pr-step"><i>2</i><div><b>Escolha-a ao imprimir</b><span>No caixa ou nos relatórios, toque em Imprimir e escolha essa impressora — fica como predefinida.</span></div></div>
        <div className="pr-step"><i>3</i><div><b>Confirme com um teste</b><span>Imprima a página de teste para validar o tamanho do papel e a ligação.</span></div></div>
      </div>
      <button className="btn" onClick={testPrint}>Imprimir página de teste</button>
      <div className="pr-plan"><b>Plano e pagamentos</b><span>Faça a gestão do plano e do comprovativo na secção <strong>Subscrição &amp; Plano</strong>.</span></div>
    </div>
  );
}
