import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { CustomerRow } from '../api/types';
import { formatKz, localIso } from '../format';
import './payForm.css';

type Direct = 'CASH' | 'CARD' | 'TRANSFER' | 'EXPRESS' | 'REFERENCE';
/** Como se paga um ato dos módulos (mesa, estadia, ordem de serviço, consulta…). O servidor confere tudo outra vez. */
export interface PayInput { paymentType: Direct | 'CREDIT'; tendered?: number; customerId?: string; customerTaxId?: string; dueDate?: string; payments?: { type: Direct; amount: number }[] }
const DIRECT: [Direct, string][] = [['CASH', 'Numerário'], ['CARD', 'Multicaixa (TPA)'], ['TRANSFER', 'Transferência'], ['EXPRESS', 'Multicaixa Express'], ['REFERENCE', 'Referência']];
/** «12.500,50», «12 500» e «12500.5» são o mesmo valor. */
export const amount = (t: string): number => { const n = Number(t.replace(/\s|\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };

/**
 * PAGAMENTO DOS MÓDULOS: igual ao da caixa (troco, misto, crédito, cliente e NIF). Antes o painel faturava estadias, ordens de
 * serviço e consultas sempre como «dinheiro», mesmo quando o cliente pagava no TPA, e o fecho da caixa não batia.
 */
export function PayForm({ total, busy, onPay, label = 'Faturar', customer: initial = null }: { total: number; busy?: boolean; onPay(p: PayInput): void; label?: string; customer?: { id: string; name: string } | null }) {
  const [how, setHow] = useState<Direct | 'MIX' | 'CREDIT'>('CASH');
  const [given, setGiven] = useState(''); const [part, setPart] = useState(''); const [rest, setRest] = useState<Direct>('CARD');
  const [due, setDue] = useState(() => localIso(new Date(Date.now() + 30 * 86_400_000)));
  const [who, setWho] = useState<{ id: string; name: string } | null>(initial); const [q, setQ] = useState(''); const [found, setFound] = useState<CustomerRow[]>([]);
  const [nif, setNif] = useState(''); const [error, setError] = useState<string | null>(null);
  useEffect(() => { setWho(initial); }, [initial?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = q.trim(); if (t.length < 2) { setFound([]); return undefined; } let alive = true;
    const h = window.setTimeout(() => { api.customers.list({ q: t, limit: 6 }).then((r) => { if (alive) setFound(r.slice(0, 6)); }).catch(() => undefined); }, 250);
    return () => { alive = false; window.clearTimeout(h); };
  }, [q]);
  const cash = amount(given), first = amount(part), change = Math.max(0, cash - total), left = Math.round((total - first) * 100) / 100;

  const submit = (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    const people = who ? { customerId: who.id } : nif.trim() ? { customerTaxId: nif.trim().toUpperCase() } : {};
    if (how === 'CASH' && given && cash < total - 1) { setError(`O valor entregue não chega: faltam ${formatKz(total - cash)}.`); return; }
    if (how === 'MIX' && (first <= 0 || left <= 0)) { setError('Escreva a parte em numerário: tem de ser menor do que o total.'); return; }
    if (how === 'CREDIT' && !who) { setError('Para vender a crédito escolha o cliente: a dívida fica em nome dele.'); return; }
    setError(null);
    if (how === 'MIX') onPay({ ...people, paymentType: 'CASH', payments: [{ type: 'CASH', amount: first }, { type: rest, amount: left }] });
    else if (how === 'CREDIT') onPay({ ...people, paymentType: 'CREDIT', dueDate: due });
    else onPay({ ...people, paymentType: how, ...(how === 'CASH' && cash ? { tendered: cash } : {}) });
  };

  return (
    <form className="payf" onSubmit={submit} aria-label="Pagamento">
      <div className="payf-r">
        <label className="vd-f"><span>Como paga</span>
          <select name="metodo" value={how} onChange={(e) => { setHow(e.target.value as typeof how); setError(null); }}>
            {DIRECT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="MIX">Misto (numerário + outro)</option><option value="CREDIT">A crédito</option>
          </select></label>
        {how === 'CASH' ? <label className="vd-f"><span>Entregue pelo cliente</span><input name="entregue" inputMode="decimal" autoComplete="off" value={given} placeholder={formatKz(total).replace(/ ?Kz$/, '')} onChange={(e) => setGiven(e.target.value)} /></label> : null}
        {how === 'MIX' ? <><label className="vd-f"><span>Parte em numerário</span><input name="numerario" inputMode="decimal" autoComplete="off" value={part} onChange={(e) => setPart(e.target.value)} /></label>
          <label className="vd-f"><span>O resto por</span><select name="resto" value={rest} onChange={(e) => setRest(e.target.value as Direct)}>{DIRECT.slice(1).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></> : null}
        {how === 'CREDIT' ? <label className="vd-f"><span>Vence a</span><input name="vence" type="date" min={localIso()} value={due} onChange={(e) => setDue(e.target.value)} required /></label> : null}
      </div>
      {how === 'CASH' && cash > total ? <output className="payf-o">Troco <b>{formatKz(change)}</b></output> : null}
      {how === 'MIX' && first > 0 && left > 0 ? <output className="payf-o">{DIRECT.find(([k]) => k === rest)?.[1]} <b>{formatKz(left)}</b></output> : null}
      <div className="payf-r">
        {who ? <div className="vd-f"><span>Cliente</span><div className="payf-who"><strong>{who.name}</strong><button type="button" className="vd-clear" onClick={() => { setWho(null); setQ(''); }}>Trocar</button></div></div>
          : <label className="vd-f"><span>Cliente{how === 'CREDIT' ? '' : ' (opcional)'}</span><input name="cliente" type="search" autoComplete="off" spellCheck={false} value={q} placeholder="Nome, NIF ou telefone" onChange={(e) => setQ(e.target.value)} /></label>}
        {who || how === 'CREDIT' ? null : <label className="vd-f"><span>NIF na fatura (opcional)</span><input name="nif" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20} value={nif} onChange={(e) => setNif(e.target.value)} /></label>}
      </div>
      {!who && found.length ? <ul className="payf-l" aria-label="Clientes encontrados">{found.map((c) => <li key={c.id}><button type="button" onClick={() => { setWho({ id: c.id, name: c.name }); setFound([]); setError(null); }}><strong>{c.name}</strong><span>{c.tax_id || c.phone || ''}</span></button></li>)}</ul> : null}
      {error ? <p className="payf-e" role="alert">{error}</p> : null}
      <button type="submit" className="btn lg payf-b" disabled={busy || total <= 0}>{busy ? 'A faturar…' : `${label} ${formatKz(total)}`}</button>
    </form>
  );
}
