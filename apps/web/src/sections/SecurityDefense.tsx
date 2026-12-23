import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { DefenseView, SecurityExamView } from '../api/types';
import { confirmDialog, toast } from '../components/feedback';
import { AttackActions, AttackFacts } from '../components/SecurityAgent';

const at = (iso: string) => new Date(iso).toLocaleString('pt-PT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Luanda' });
const LEVEL = ['', 'Rotina', 'Dirigido', 'Grave'];
const STATE: Record<string, string> = { ok: 'Bem', aviso: 'Aviso', falha: 'Falha' };

/** Super Admin → Segurança → Defesa: ataques, endereços travados, portas de entrada e exame do próprio sistema. */
export function SecurityDefense() {
  const [v, setV] = useState<DefenseView | null>(null);
  const [exam, setExam] = useState<SecurityExamView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [ip, setIp] = useState('');
  const [more, setMore] = useState(false);
  const load = useCallback(() => api.security.defense().then((r) => { setV(r); setExam(r.exam); setErr(null); }).catch((e) => setErr(e instanceof ApiError ? e.message : 'Falha ao carregar.')), []);
  useEffect(() => { void load(); const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30_000); return () => window.clearInterval(t); }, [load]);
  const run = async (fn: () => Promise<{ message: string }>) => { setBusy(true); try { toast.success((await fn()).message); await load(); } catch (e) { toast.error(e instanceof ApiError ? e.message : 'Não foi possível.'); } finally { setBusy(false); } };
  const examine = async () => { setTesting(true); try { setExam(await api.security.exam()); toast.success('Exame terminado'); } catch (e) { toast.error(e instanceof ApiError ? e.message : 'O exame não terminou.'); } finally { setTesting(false); } };
  const shut = async (id: string, label: string) => { if (await confirmDialog({ title: `Fechar «${label}»?`, message: 'Fica fechada 30 minutos e volta a abrir sozinha. Quem já entrou continua a trabalhar.', confirmLabel: 'Fechar a porta' })) await run(() => api.security.door(id, 30)); };
  if (!v) return err ? <div className="banner danger">{err}</div> : <div className="card">A carregar…</div>;
  const attacks = more ? v.attacks : v.attacks.slice(0, 5);
  return (
    <>
      {err ? <div className="banner danger">{err}</div> : null}
      <div className="sec-kpis">
        <div className="sec-kpi main"><span>Defesa</span><b>{v.on ? 'Ligada' : 'Desligada'}</b></div>
        <div className="sec-kpi"><span>Ataques em 24 horas</span><b>{v.today.attacks}</b></div>
        <div className="sec-kpi"><span>Pedidos suspeitos em 24 horas</span><b>{v.today.requests}</b></div>
        <div className="sec-kpi"><span>Endereços travados</span><b>{v.blocks.length}</b></div>
      </div>
      <div className="cols-2">
        <div className="card sec-card">
          <h3>Ataques detetados</h3>
          {attacks.length ? <ul className="sgp-list">{attacks.map((a) => (
            <li key={a.id}>
              <div className="sgp-top"><span className={`sgp-tag${a.severity >= 3 ? ' grave' : ''}`}>{LEVEL[a.severity]}</span><small>{at(a.lastAt)}</small></div>
              <AttackFacts a={a} />
              <AttackActions a={a} onDone={(m, bad) => { (bad ? toast.error : toast.success)(m); void load(); }} />
            </li>))}</ul> : <p className="sgp-empty">Nenhum ataque nos últimos 30 dias.</p>}
          {v.attacks.length > 5 ? <button type="button" className="btn ghost block" style={{ marginTop: 12 }} onClick={() => setMore(!more)}>{more ? 'Ver menos' : `Ver todos (${v.attacks.length})`}</button> : null}
        </div>
        <div className="sec-side">
          <div className="card sec-card">
            <div className="sgp-head"><h3>Exame do sistema</h3><button type="button" className="btn sm" disabled={testing} onClick={() => void examine()}>{testing ? 'A examinar…' : 'Examinar agora'}</button></div>
            {exam ? <>
              <p className="sgp-empty">{at(exam.at)} · {exam.ok} bem · {exam.warn} {exam.warn === 1 ? 'aviso' : 'avisos'} · {exam.fail} {exam.fail === 1 ? 'falha' : 'falhas'}</p>
              {exam.items.filter((i) => i.state !== 'ok').map((i) => <div key={i.id} className="sgp-row"><div><b>{i.title}</b><small>{i.detail}{i.fix ? ` ${i.fix}` : ''}</small></div><span className={`sgp-tag ${i.state}`}>{STATE[i.state]}</span></div>)}
              <details><summary>O que está bem ({exam.ok})</summary>{exam.items.filter((i) => i.state === 'ok').map((i) => <div key={i.id} className="sgp-row"><div><b>{i.title}</b><small>{i.detail}</small></div><span className="sgp-tag ok">{STATE.ok}</span></div>)}</details>
            </> : <p className="sgp-empty">O sistema examina-se sozinho todos os dias. Carregue em «Examinar agora» para o primeiro.</p>}
          </div>
          <div className="card sec-card">
            <h3>Portas de entrada</h3>
            {v.doors.map((d) => <div key={d.id} className="sgp-row"><div><b>{d.label}</b><small>{d.closedUntil ? `Fechada até ${at(d.closedUntil)}` : 'Aberta'}</small></div>{d.closedUntil ? <button type="button" className="btn sm" disabled={busy} onClick={() => void run(() => api.security.door(d.id, 0))}>Abrir</button> : <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void shut(d.id, d.label)}>Fechar</button>}</div>)}
          </div>
          <div className="card sec-card">
            <h3>Endereços travados</h3>
            {v.blocks.length ? v.blocks.map((b) => <div key={b.ip} className="sgp-row"><div><b>{b.ip}</b><small>{b.watch ? 'Sob vigilância' : 'Bloqueado'} até {at(b.until)} · {b.by === 'auto' ? 'pela defesa' : 'por si'}</small></div><button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run(() => api.security.unblock(b.ip))}>Desbloquear</button></div>) : <p className="sgp-empty">Nenhum.</p>}
            <form className="field" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void run(() => api.security.block(ip.trim(), 24)).then(() => setIp('')); }}>
              <label htmlFor="sgp-ip">Bloquear um endereço IP durante 24 horas</label><input id="sgp-ip" value={ip} onChange={(e) => setIp(e.target.value)} inputMode="text" autoComplete="off" />
              <button type="submit" className="btn block" style={{ marginTop: 10 }} disabled={busy || ip.trim().length < 7}>Bloquear</button>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}
