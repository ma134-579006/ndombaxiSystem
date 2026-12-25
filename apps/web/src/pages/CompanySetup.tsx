import React, { useEffect, useState } from 'react';
import { readFileProgress, toast } from '../components/feedback';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { NifFields } from '../components/NifFields';
import { cleanNif, nifKindOf, nifProblem, type NifKind } from '../nif';
import type { BankAccount, PublicPlan } from '../api/types';
import { IconImage, IconLogout, IconCheck } from '../components/Icons';
import { lookVars, useAuthPublic, useFitHeight } from './vendusAuth';
import { KeyboardToggle } from '../keyboard/AutoKeyboard';
import { LOGO_WIDE } from '../brand';
import { formatInt } from '../format';

/** Cargos e objectivos do assistente (iguais aos do Vendus). */
const ROLES: { id: string; label: string }[] = [
  { id: 'OWNER', label: 'Proprietário' },
  { id: 'MANAGER', label: 'Gerente' },
  { id: 'IT', label: 'Técnico de Informática' },
  { id: 'ACCOUNTANT', label: 'Contabilista' },
  { id: 'OTHER', label: 'Outro' },
];
const USAGES: { id: string; label: string }[] = [
  { id: 'INVOICING', label: 'Faturação' },
  { id: 'POS', label: 'POS' },
  { id: 'RESTAURANT', label: 'Restauração' },
  { id: 'ECOMMERCE', label: 'Comércio Eletrónico ou API' },
];
type StepId = 'welcome' | 'pay' | 'company' | 'user' | 'goal';
const STEP_LABEL: Record<StepId, string> = {
  welcome: 'Bem-Vindo!', pay: 'Pagamento', company: 'Dados da Empresa', user: 'Dados do Utilizador', goal: 'Objectivo do LPS Vendas',
};
const HELP_URL = '/guides/criar-conta.png';

/**
 * Assistente de BOAS-VINDAS depois de criar a conta — igual ao do Vendus:
 * coluna de passos à esquerda (Bem-Vindo, Dados da Empresa, Dados do
 * Utilizador, Objectivo) e "Preencher Mais Tarde"; à direita o passo actual com
 * etiquetas flutuantes, "Validar NIF", Anterior/Continuar e "Terminar".
 * Sem teste grátis activo, o Pagamento entra como passo 2.
 */
export function CompanySetup({ onDone }: { onDone(): void }) {
  const { logout } = useAuth();
  const pub = useAuthPublic();
  const fitRef = useFitHeight<HTMLDivElement>(0, true);
  const [trial, setTrial] = useState(false);
  const [checked, setChecked] = useState(false);
  const [step, setStep] = useState<StepId>('welcome');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Dados
  const [nif, setNif] = useState('');
  const [nifKind, setNifKind] = useState<NifKind>('COMPANY');
  const [nifMsg, setNifMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [person, setPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState('');
  const [usage, setUsage] = useState('');
  const [mobileSteps, setMobileSteps] = useState(false);

  useEffect(() => {
    let alive = true;
    api.subscription.mine()
      .then((subs) => {
        const active = subs.some((s) => s.status === 'ACTIVE' && (!s.expiresAt || new Date(s.expiresAt) > new Date()));
        if (alive) setTrial(active);
      })
      .catch(() => undefined)
      .finally(() => { if (alive) setChecked(true); });
    api.onboarding.setupStatus().then((s) => { if (alive && s.nif) { setNif((v) => v || s.nif!); const k = nifKindOf(s.nif); if (k) setNifKind(k); } }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const steps: StepId[] = trial ? ['welcome', 'company', 'user', 'goal'] : ['welcome', 'pay', 'company', 'user', 'goal'];
  const idx = steps.indexOf(step);
  const go = (s: StepId) => { setErr(null); setStep(s); setMobileSteps(false); };
  const next = () => go(steps[Math.min(steps.length - 1, idx + 1)]);
  const prev = () => go(steps[Math.max(0, idx - 1)]);

  const nifNorm = cleanNif(nif);

  const validateNif = async () => {
    setNifMsg(null);
    const bad = nifProblem(nif, nifKind);
    if (bad) { setNifMsg({ ok: false, text: bad }); return; }
    try {
      const r = await api.onboarding.validateNif(nifNorm);
      setNifMsg(r.valid ? { ok: true, text: 'NIF válido.' } : { ok: false, text: r.reason ?? 'NIF inválido.' });
    } catch (e) { setNifMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Não foi possível validar o NIF.' }); }
  };

  const companyNext = () => {
    const badNif = nifProblem(nif, nifKind);
    if (badNif) { setErr(badNif); return; }
    if (name.trim().length < 2) { setErr('Indique o nome da empresa.'); return; }
    if (!address.trim()) { setErr('Indique a morada.'); return; }
    if (!city.trim()) { setErr('Indique a localidade.'); return; }
    next();
  };
  const userNext = () => {
    if (person.trim().split(/\s+/).length < 2) { setErr('Indique o primeiro e o último nome.'); return; }
    if (!/^[+\d\s()-]{9,30}$/.test(phone.trim())) { setErr('Indique um telefone válido.'); return; }
    if (!role) { setErr('Selecione o cargo na empresa.'); return; }
    next();
  };
  const finish = async () => {
    if (!usage) { setErr('Selecione como pretende utilizar o LPS Vendas.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.onboarding.completeSetup({
        name: name.trim(), nif: nifNorm, logoUrl: logoUrl || undefined, address: address.trim(), city: city.trim(),
        responsibleName: person.trim(), responsiblePhone: phone.trim(), responsibleRole: role, usage,
      });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível concluir.');
    } finally { setBusy(false); }
  };
  const later = async () => {
    setErr(null);
    try { await api.onboarding.skipSetup(); onDone(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Não foi possível continuar mais tarde.'); go('company'); }
  };
  const onLogo = (file?: File) => {
    if (!file) return;
    if (file.size > 1_500_000) { setErr('Logótipo demasiado grande (máx. ~1,5 MB).'); return; }
    void readFileProgress(file).then((data) => setLogoUrl(data));
  };

  const Help = () => <a className="vw-help" href={HELP_URL} target="_blank" rel="noreferrer"><span aria-hidden>?</span>Ajuda</a>;
  const Req = () => <span className="vw-req">*</span>;

  const stepList = (
    <ol className="vw-steps">
      {steps.map((s, i) => (
        <li key={s} className={i < idx ? 'done' : i === idx ? 'on' : ''}>
          <button type="button" onClick={() => (i <= idx ? go(s) : undefined)} disabled={i > idx}>
            <span className="vw-num">{i + 1}</span><span>{STEP_LABEL[s]}</span>
          </button>
        </li>
      ))}
    </ol>
  );

  return (
    <div className="va vw" style={lookVars(pub?.look)}>
      <KeyboardToggle className="va-kbd-float" />
      <aside className="vw-side">
        <img className="vw-logo" src={LOGO_WIDE} alt="LPS Vendas" />
        {stepList}
        <div className="vw-side-foot">
          <a onClick={() => void later()}><span aria-hidden>↗</span> Preencher Mais Tarde</a>
          <a onClick={() => void logout()}><IconLogout size={14} /> Terminar sessão</a>
        </div>
      </aside>

      <header className="vw-mhead">
        <img src={LOGO_WIDE} alt="LPS Vendas" />
        <button type="button" onClick={() => setMobileSteps((v) => !v)}>Etapas</button>
      </header>
      {mobileSteps ? <div className="vw-mpanel">{stepList}<a onClick={() => void later()}>↗ Preencher Mais Tarde</a></div> : null}

      <main className="vw-main">
        <div className="vw-body" ref={fitRef}>
          {!checked ? <div className="vw-loading">A preparar…</div> : step === 'welcome' ? (
            <section className="vw-welcome">
              <h2>Bem-Vindo ao LPS Vendas</h2>
              <p>Fature em segundos e acompanhe as suas vendas no computador, telemóvel ou tablet, de forma simples e prática!</p>
              <button type="button" className="vw-btn" onClick={next}>Continuar →</button>
              <a className="vw-needhelp" href={HELP_URL} target="_blank" rel="noreferrer">Precisa de ajuda?</a>
              <img className="vw-hero" src="/landing/painel.webp" alt="" />
              <div className="vw-promo">
                {trial
                  ? <><b>Teste grátis de {pub?.trialDays ?? 14} dias ativo</b> — preencha os dados do seu negócio para começar a faturar.</>
                  : <><b>Ative o seu plano</b> e preencha os dados do seu negócio para começar a faturar.</>}
              </div>
            </section>
          ) : step === 'pay' ? (
            <section>
              <div className="vw-head"><h4>Pagamento</h4><Help /></div>
              <PayStep onNext={next} />
              <div className="vw-actions"><button type="button" className="vw-btn ghost" onClick={prev}>Anterior</button></div>
            </section>
          ) : step === 'company' ? (
            <section>
              <div className="vw-head"><h4>Dados da Empresa</h4><Help /></div>
              {err ? <div className="vw-err" role="alert">{err}</div> : null}
              <NifFields id="vw-nif" wrap="vw-fl" group="vw-group" kind={nifKind} value={nif} required={<Req />}
                onKind={(k) => { setNifKind(k); setNifMsg(null); }} onValue={(v) => { setNif(v); setNifMsg(null); }}
                after={<button type="button" className="vw-append" onClick={() => void validateNif()}>Validar NIF</button>} />
              {nifMsg ? <div className={`vw-hint ${nifMsg.ok ? 'ok' : 'bad'}`}>{nifMsg.text}</div> : null}
              <div className="vw-fl"><input id="vw-name" placeholder="Nome da Empresa" value={name} onChange={(e) => setName(e.target.value)} /><label htmlFor="vw-name">Nome da Empresa <Req /></label></div>
              <div className="vw-fl"><input id="vw-addr" placeholder="Morada" value={address} onChange={(e) => setAddress(e.target.value)} /><label htmlFor="vw-addr">Morada <Req /></label></div>
              <div className="vw-fl"><input id="vw-city" placeholder="Localidade" value={city} onChange={(e) => setCity(e.target.value)} /><label htmlFor="vw-city">Localidade <Req /></label></div>
              <label className="vw-logo-up">
                <span className="vw-logo-box">{logoUrl ? <img src={logoUrl} alt="" /> : <IconImage size={18} />}</span>
                <span>{logoUrl ? 'Trocar logótipo' : 'Logótipo (opcional)'}</span>
                <input type="file" accept="image/*" hidden onChange={(e) => onLogo(e.target.files?.[0])} />
              </label>
              <div className="vw-actions">
                <button type="button" className="vw-btn ghost" onClick={prev}>Anterior</button>
                <button type="button" className="vw-btn" onClick={companyNext}>Continuar →</button>
              </div>
              <p className="vw-reqnote"><Req /> Campos de preenchimento obrigatório</p>
            </section>
          ) : step === 'user' ? (
            <section>
              <div className="vw-head"><h4>Dados Utilizador</h4><Help /></div>
              {err ? <div className="vw-err" role="alert">{err}</div> : null}
              <div className="vw-fl"><input id="vw-person" placeholder="Nome Completo" value={person} onChange={(e) => setPerson(e.target.value)} autoComplete="name" /><label htmlFor="vw-person">Primeiro e Último Nome <Req /></label></div>
              <div className="vw-fl"><input id="vw-phone" type="tel" placeholder="Telefone" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /><label htmlFor="vw-phone">Telefone <Req /></label></div>
              <div className="vw-fl">
                <select id="vw-role" value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="">Selecione uma opção</option>
                  {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
                <label htmlFor="vw-role">Cargo na Empresa <Req /></label>
              </div>
              <div className="vw-actions">
                <button type="button" className="vw-btn ghost" onClick={prev}>Anterior</button>
                <button type="button" className="vw-btn" onClick={userNext}>Continuar →</button>
              </div>
              <p className="vw-reqnote"><Req /> Campos de preenchimento obrigatório</p>
            </section>
          ) : (
            <section>
              <div className="vw-head"><h4>Como pretende utilizar o LPS Vendas? <Req /></h4><Help /></div>
              {err ? <div className="vw-err" role="alert">{err}</div> : null}
              {USAGES.map((u) => (
                <label key={u.id} className={`vw-radio${usage === u.id ? ' on' : ''}`}>
                  <input type="radio" name="vw-usage" value={u.id} checked={usage === u.id} onChange={() => setUsage(u.id)} />
                  <span>{u.label}</span>
                </label>
              ))}
              <div className="vw-actions">
                <button type="button" className="vw-btn ghost" onClick={prev} disabled={busy}>Anterior</button>
                <button type="button" className="vw-btn" onClick={() => void finish()} disabled={busy}>{busy ? 'A concluir…' : 'Terminar'}</button>
              </div>
              <p className="vw-reqnote"><Req /> Campos de preenchimento obrigatório</p>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

/** «15.000», «15 000,50» ou «15000.5» → número (com `Number` «15.000» virava 15 Kz). Vazio → undefined; ilegível → null. */
export function kzFrom(v: string): number | undefined | null {
  const t = v.replace(/kz|\s/gi, '');
  if (!t) return undefined;
  const n = Number(/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Pagar o plano (ao criar a conta ou ao renovar): plano, contas para a transferência e comprovativo. */
export function PayStep({ onNext, allowPlanChoice = false }: { onNext(): void; allowPlanChoice?: boolean }) {
  const [banks, setBanks] = useState<BankAccount[] | null>(null);
  const [plan, setPlan] = useState<{ planId: string; planName: string; priceKz: number; tier?: string } | null>(null);
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const [chosenPlanId, setChosenPlanId] = useState<string>('');
  const [file, setFile] = useState<{ name: string; type: string; data: string } | null>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.banks().then(setBanks).catch(() => setErr('Sem ligação ao servidor. Verifique a internet e tente de novo.'));
    api.onboarding.myPlan().then((p) => { setPlan(p); if (p) setChosenPlanId((v) => v || p.planId); }).catch(() => undefined);
    if (allowPlanChoice) api.plans().then(setPlans).catch(() => setErr('Não foi possível mostrar os outros planos. Pode renovar o plano atual, ou atualizar a página para escolher outro.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // O plano que a empresa já tem aparece sempre, mesmo que já não esteja à venda.
  const options = allowPlanChoice && plan && !plans.some((p) => p.id === plan.planId)
    ? [{ id: plan.planId, name: plan.planName, priceKz: plan.priceKz, tier: plan.tier }, ...plans] : plans;
  const chosen = (allowPlanChoice ? options.find((p) => p.id === chosenPlanId) : null) ?? (plan ? { id: plan.planId, name: plan.planName, priceKz: plan.priceKz, tier: plan.tier } : null);
  // Plano GRATUITO: ativação imediata — sem transferência nem comprovativo.
  const isFree = chosen?.tier === 'FREE';
  const onRequest = !!chosen && !isFree && chosen.priceKz <= 0; // preço combinado com a equipa
  const noBanks = banks !== null && banks.length === 0;

  const activateFree = async () => {
    setErr(null); setBusy(true);
    try {
      if (!chosen) { setErr('Plano não encontrado. Fale com o suporte.'); return; }
      await api.subscription.create({ planId: chosen.id, method: 'IBAN' });
      onNext();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível ativar o plano gratuito.');
    } finally { setBusy(false); }
  };

  const onFile = (f?: File) => {
    if (!f) return;
    if (f.size > 4_000_000) { setErr('O ficheiro é demasiado grande (máximo 4 MB).'); return; }
    setErr(null);
    void readFileProgress(f).then((data) => setFile({ name: f.name, type: f.type, data }));
  };

  const submit = async () => {
    setErr(null);
    const paid = kzFrom(amount);
    if (paid === null) { setErr('Escreva o valor pago só com números, por exemplo 15 000.'); return; }
    if (!file) { setErr('Junte o comprovativo da transferência (foto ou PDF).'); return; }
    setBusy(true);
    try {
      // Reaproveita uma subscrição PENDENTE; se só existir ACTIVE/EXPIRED/REJEITADA
      // (ex.: renovação), cria uma NOVA para o super admin aprovar.
      const subs = await api.subscription.mine().catch(() => []);
      let sub = subs.find((s) => s.status === 'PENDING_PAYMENT' || s.status === 'IN_REVIEW');
      // Renovação com escolha de plano: força uma nova subscrição com o plano escolhido.
      if (allowPlanChoice && chosen && sub && sub.planId !== chosen.id) sub = undefined;
      if (!sub) {
        if (!chosen) { setErr('Plano não encontrado. Fale com o suporte.'); return; }
        sub = await api.subscription.create({ planId: chosen.id, method: 'IBAN', bankAccountId: banks?.[0]?.id });
      }
      await api.subscription.submitProof(sub.id, { fileName: file.name, fileType: file.type, fileData: file.data, amountKz: paid === undefined ? undefined : Math.floor(paid),
        // O registo guarda kwanzas inteiros: com cêntimos, quem confere a transferência vê o valor exato na nota.
        note: paid !== undefined && !Number.isInteger(paid) ? `Valor escrito pelo cliente: ${paid.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kz` : undefined });
      onNext();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível enviar o comprovativo.');
    } finally { setBusy(false); }
  };

  const price = (kz: number, tier?: string) => (kz > 0 ? `${formatInt(kz)} Kz` : tier === 'FREE' ? 'Grátis' : 'Preço a combinar');
  const copy = (v: string) => { void navigator.clipboard?.writeText(v).then(() => toast.success('IBAN copiado.')).catch(() => undefined); };
  const support = <button type="button" className="va-btn" onClick={() => window.dispatchEvent(new Event('nx:suporte'))}>Falar com o suporte</button>;

  return (
    <form className="va-pay" noValidate onSubmit={(e) => { e.preventDefault(); void (isFree ? activateFree() : submit()); }}>
      {options.length > 1 && allowPlanChoice ? (
        <fieldset className="va-plans">
          <legend>Escolha o plano</legend>
          {options.map((p) => (
            <label key={p.id}>
              <input type="radio" name="plano" value={p.id} checked={chosen?.id === p.id} onChange={() => setChosenPlanId(p.id)} />
              <span>{p.name}</span><b>{price(p.priceKz, p.tier)}</b>
            </label>
          ))}
        </fieldset>
      ) : chosen ? <p className="va-info">Plano <b>{chosen.name}</b> · {price(chosen.priceKz, chosen.tier)}</p> : null}

      {isFree ? (
        <>
          <p className="va-info">Este plano é grátis: abre logo, sem pagamento nem aprovação.</p>
          {err ? <div className="va-error" role="alert">{err}</div> : null}
          <button type="submit" className="va-btn" disabled={busy}>{busy ? 'A ativar…' : 'Ativar o plano grátis'}</button>
        </>
      ) : onRequest || noBanks ? (
        <>
          <p className="va-info">{onRequest ? 'O preço deste plano é combinado com a nossa equipa.' : 'Os dados para a transferência são dados pelo suporte, que também confirma o pagamento.'}</p>
          {err ? <div className="va-error" role="alert">{err}</div> : null}
          {support}
        </>
      ) : (
        <>
          {banks ? (
            <div className="va-banks">
              <p className="va-label">Transfira para uma destas contas:</p>
              {banks.map((b) => (
                <div key={b.id} className="va-bank">
                  <span><b>{b.bankName}</b> · {b.accountHolder}<small>{b.iban}</small></span>
                  <button type="button" className="va-linkbtn" onClick={() => copy(b.iban)} aria-label={`Copiar o IBAN do ${b.bankName}`}>Copiar</button>
                </div>
              ))}
            </div>
          ) : null}
          <label className="va-label va-mt" htmlFor="va-paid">Valor pago em Kz (opcional)</label>
          <input id="va-paid" className="va-input" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" placeholder={chosen && chosen.priceKz > 0 ? formatInt(chosen.priceKz) : '15 000'} />
          <label className={`va-file${file ? ' has' : ''}`}>
            {file ? <IconCheck size={16} /> : <IconImage size={16} />}
            <span>{file ? file.name : 'Juntar o comprovativo (foto ou PDF)'}</span>
            <input type="file" accept="image/*,application/pdf" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {err ? <div className="va-error va-mt" role="alert">{err}</div> : null}
          <button type="submit" className="va-btn" disabled={busy || !banks}>{busy ? 'A enviar…' : 'Enviar comprovativo'}</button>
        </>
      )}
    </form>
  );
}
