import React, { useCallback, useEffect, useRef, useState } from 'react';
import { UserAvatar, displayName } from './UserAvatar';
import { api, ApiError } from '../api/client';
import { LOGO_SRC, SYSTEM_NAME } from '../brand';
import { LS_PREV_ACCESS, LS_PREV_REFRESH, useAuth } from '../auth/AuthContext';
import { API_URL } from '../config';
import { verifyOffline } from '../offline/session';
import { PassButton, PassScanDialog } from '../pass/PassScanDialog';
import { usePassWedge } from '../pass/usePassWedge';
import { useLockFocus } from './useLockFocus';

const IDLE_MS = 5 * 60 * 1000; // 5 min sem atividade no painel de gestão (empresa e super admin) → ecrã de bloqueio
const LOCK_KEY = 'ndombaxi.admin.idle';
type LockState = { who: string; last: number; locked: boolean };
function readLockState(who: string): LockState | null {
  if (!who) return null;
  try {
    const v = JSON.parse(sessionStorage.getItem(LOCK_KEY) ?? 'null') as LockState | null;
    if (!v || v.who !== who || typeof v.last !== 'number') return null;
    // Login novo depois da última atividade gravada → começa desbloqueado.
    const start = Number(sessionStorage.getItem('ndombaxi.web.session_start') ?? 0);
    return start > v.last ? null : v;
  } catch { return null; }
}
function writeLockState(who: string, v: { last: number; locked: boolean }): void {
  if (!who) return;
  try { sessionStorage.setItem(LOCK_KEY, JSON.stringify({ who, ...v })); } catch { /* sem armazenamento */ }
}
function clearLockState(): void { try { sessionStorage.removeItem(LOCK_KEY); } catch { /* ignora */ } }
const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
/**
 * Em MODO SHADOW quem está ao teclado é o Super Admin (não sabe a senha do
 * gestor da empresa): valida a senha DELE com a sessão de plataforma guardada,
 * renovando-a se tiver expirado (as mesmas APIs de sempre).
 */
async function verifyPlatformPassword(password: string): Promise<boolean> {
  const call = (token: string) => fetch(`${API_URL}/auth/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ password }),
  });
  let res: Response | null = null;
  const access = sessionStorage.getItem(LS_PREV_ACCESS);
  if (access) res = await call(access);
  if (!res || res.status === 401) {
    const refresh = sessionStorage.getItem(LS_PREV_REFRESH);
    if (!refresh) return false;
    const pair = await api.refresh(refresh);
    sessionStorage.setItem(LS_PREV_ACCESS, pair.accessToken);
    sessionStorage.setItem(LS_PREV_REFRESH, pair.refreshToken);
    res = await call(pair.accessToken);
  }
  if (!res.ok) return false;
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
  return !!j.ok;
}

/** A app acabou de se atualizar (fechou e reabriu): abre no ecrã de bloqueio. */
function lockedAfterUpdate(): boolean {
  try {
    const t = Number(localStorage.getItem('lps.lockAfterUpdate') || 0);
    if (!t) return false;
    return Date.now() - t < 24 * 60 * 60 * 1000; // apagado só ao desbloquear
  } catch { return false; }
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/**
 * Bloqueio de ecrã do painel (estilo Windows 11, enterprise): após 5 min sem
 * rato/teclado (o timer reinicia a cada interação real), hiberna num ecrã com
 * o logo do sistema, data/hora em tempo real
 * e o perfil do gestor. Para voltar, pede a PALAVRA-PASSE do próprio utilizador
 * (re-verificada no servidor) — o estado do painel é preservado.
 */
export function IdleLock({ photo, name, role }: { photo: string | null; name: string; role: string }) {
  const { logout, shadow, user, companyCode } = useAuth();
  // Estado guardado no separador (sessionStorage): recarregar a página (F5) não
  // pode desbloquear sem senha, e uma página reaberta depois de 5 min parada
  // abre já bloqueada. Associado ao utilizador, para um login novo começar limpo.
  const who = user?.sub ?? user?.email ?? '';
  const saved = readLockState(who);
  const [locked, setLockedRaw] = useState(() => lockedAfterUpdate() || (!!saved && (saved.locked || Date.now() - saved.last >= IDLE_MS)));
  const [now, setNow] = useState(() => new Date());
  const [pw, setPw] = useState('');
  const [passOpen, setPassOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Hora da última interação real. O temporizador sozinho falha quando o
  // computador suspende ou o separador fica em segundo plano (os timers param
  // ou atrasam): por isso confere-se também a hora real, a cada 15 s e ao voltar.
  const lastActivity = useRef(saved && !locked ? saved.last : Date.now());
  const setLocked = useCallback((v: boolean) => {
    setLockedRaw(v);
    if (!v) lastActivity.current = Date.now();
    writeLockState(who, { last: lastActivity.current, locked: v });
  }, [who]);
  const lastWrite = useRef(0);
  const arm = useCallback(() => {
    const t = Date.now();
    lastActivity.current = t;
    // Grava no máximo 1x/5 s (mousemove dispara dezenas de vezes por segundo).
    if (t - lastWrite.current > 5000) { lastWrite.current = t; writeLockState(who, { last: t, locked: false }); }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLocked(true), IDLE_MS);
  }, [who, setLocked]);

  useEffect(() => {
    if (locked) return;
    arm();
    const reset = () => arm();
    const check = () => { if (Date.now() - lastActivity.current >= IDLE_MS) setLocked(true); };
    const onVisible = () => { if (!document.hidden) check(); };
    const evs: (keyof WindowEventMap)[] = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'];
    evs.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    const iv = window.setInterval(check, 15_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
      evs.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [locked, arm]);

  // Bloqueia ao MINIMIZAR a app (nunca faz logout; o painel fica preservado). Só
  // na APP instalada — no navegador, trocar de separador não deve bloquear. Ao
  // voltar, pede a palavra-passe.
  useEffect(() => {
    const nw = window as unknown as {
      ndombaxi?: unknown; __NDOMBAXI_NATIVE__?: boolean;
      Capacitor?: { isNativePlatform?: () => boolean };
    };
    const native = window.location.protocol === 'ndombaxi:'
      || typeof nw.ndombaxi !== 'undefined'
      || nw.__NDOMBAXI_NATIVE__ === true
      || !!nw.Capacitor?.isNativePlatform?.();
    if (!native) return;
    const onHide = () => { if (document.hidden) setLocked(true); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  useEffect(() => {
    if (!locked) return;
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, [locked]);

  useEffect(() => {
    if (locked) { setPw(''); setErr(null); setTimeout(() => inputRef.current?.focus(), 120); }
  }, [locked]);

  const unlock = async () => {
    if (busy) return;
    if (!pw) { setErr('Introduz a tua palavra-passe.'); return; }
    setBusy(true); setErr(null);
    try {
      let ok: boolean;
      try {
        ok = shadow ? await verifyPlatformPassword(pw) : (await api.verifyPassword(pw)).ok;
      } catch (e) {
        // SEM SERVIDOR (app instalada sem rede, nuvem a acordar): valida a senha no
        // cofre offline do aparelho — o mesmo do login offline. Só em falha de rede;
        // uma recusa do servidor nunca cai aqui.
        const semRede = e instanceof TypeError
          || (e instanceof ApiError && (e.status === 0 || e.status === 408 || (e.status >= 502 && e.status <= 504)));
        if (!semRede || shadow || !user?.email) throw e;
        const off = await verifyOffline(user.email, pw, companyCode);
        if (!off.ok && off.reason !== 'wrong-password') {
          throw new ApiError(0, 'Sem ligação ao servidor e sem credencial offline neste aparelho.');
        }
        ok = off.ok;
      }
      if (ok) { try { localStorage.removeItem('lps.lockAfterUpdate'); } catch { /* ignora */ } setLocked(false); setPw(''); }
      else { setErr('Senha incorreta. Tenta novamente.'); setPw(''); inputRef.current?.focus(); }
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível validar. Tenta de novo.');
    } finally { setBusy(false); }
  };

  const unlockWithPass = async (code: string): Promise<string | void> => {
    const r = await api.verifyPass(code).catch((e) => { throw new Error(e instanceof ApiError ? e.message : 'Sem ligação ao servidor.'); });
    if (!r.ok) return 'Este pass não é da conta com a sessão aberta.';
    window.setTimeout(() => { setPassOpen(false); try { localStorage.removeItem('lps.lockAfterUpdate'); } catch { /* ignora */ } setLocked(false); setPw(''); }, 450);
  };

  // Passar o pass no leitor USB desbloqueia logo (sem abrir a janela do pass).
  // O cursor fica sempre no campo do PIN/senha (o passe lido pelo leitor entra aí e o Enter dele desbloqueia).
  useLockFocus(locked && !passOpen && !busy, inputRef);
  // Avisa o resto do ecrã (ex.: o diálogo do telemóvel sai enquanto está bloqueado).
  useEffect(() => { window.dispatchEvent(new Event('lps:lock-change')); }, [locked]);
  usePassWedge(locked && !passOpen && !shadow, (code) => {
    setPw('');
    void unlockWithPass(code).then((m) => { if (m) setErr(m); }).catch((e) => setErr(e instanceof Error ? e.message : 'Não foi possível validar o pass.'));
  });

  if (!locked) return null;

  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
    const dateLabel = `${WEEKDAYS[now.getDay()]}, ${now.getDate()} de ${MONTHS[now.getMonth()]} de ${now.getFullYear()}`;

  return (
    <div className="lock-screen v3" role="dialog" aria-modal="true" aria-label="Ecrã bloqueado">
      <div className="lock-bg" aria-hidden="true" />
      <header className="lock-top">
        <span className="lock-brand"><img className="lock-logo" src={LOGO_SRC} alt="" /><span>{SYSTEM_NAME}</span></span>
        <span className="lock-state">
          <svg width="14" height="14" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M17 8h-1V6.11a4 4 0 1 0-8 0V8H7a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-8a3 3 0 0 0-3-3zm-7-1.89A2.06 2.06 0 0 1 12 4a2.06 2.06 0 0 1 2 2.11V8h-4zM18 19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1z" /><path d="M12 12a3 3 0 1 0 3 3 3 3 0 0 0-3-3zm0 4a1 1 0 1 1 1-1 1 1 0 0 1-1 1z" /></svg>
          Sessão bloqueada
        </span>
      </header>

      <div className="lock-clock" aria-live="off">
        <div className="lock-time">{hh}:{mm}</div>
        <div className="lock-date">{dateLabel}</div>
      </div>

      <div className="lock-card" onClick={(e) => e.stopPropagation()}>
        <UserAvatar photo={shadow ? null : photo} name={shadow ? 'Super Admin' : displayName(name)} size={72} className="lock-av" />
        <div className="lock-name">{shadow ? 'Super Admin' : displayName(name)}</div>
        <div className="lock-role">{shadow ? `Modo shadow · ${shadow}` : role}</div>

        <form className="lock-form" onSubmit={(e) => { e.preventDefault(); void unlock(); }}>
          <div className={`lock-field${err ? ' bad' : ''}`}>
            <input
              ref={inputRef}
              className="lock-pin"
              type="password"
              autoComplete="current-password"
              data-pass-wedge="1"
              placeholder={shadow ? 'Senha do Super Admin' : 'Senha'} aria-label={shadow ? 'Senha do Super Admin' : 'Senha'}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
            <button className="lock-go" type="submit" disabled={busy} aria-label="Desbloquear" title="Desbloquear">
              {busy
                ? <span className="lock-spin" aria-hidden="true" />
                : <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M5 13h11.86l-3.63 4.36a1 1 0 0 0 1.54 1.28l5-6a1.19 1.19 0 0 0 .09-.15c0-.05.05-.08.07-.13A1 1 0 0 0 20 12a1 1 0 0 0-.07-.36c0-.05-.05-.08-.07-.13a1.19 1.19 0 0 0-.09-.15l-5-6A1 1 0 0 0 14 5a1 1 0 0 0-.64.23 1 1 0 0 0-.13 1.41L16.86 11H5a1 1 0 0 0 0 2z" /></svg>}
            </button>
          </div>
        </form>
        {err ? <div className="lock-err" role="alert">{err}</div> : null}
        {!shadow ? <div className="lock-pass"><PassButton label="Desbloquear com o pass" onClick={() => setPassOpen(true)} disabled={busy} /></div> : null}
        <PassScanDialog open={passOpen} onClose={() => setPassOpen(false)} onCode={unlockWithPass} title="Desbloquear com o pass" />
        <button className="lock-other" type="button" onClick={() => { clearLockState(); setLockedRaw(false); logout(); }}>
          <svg width="15" height="15" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 6a1 1 0 0 0 0-2H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h2a1 1 0 0 0 0-2H6V6z" /><path d="M20.82 11.42l-2.82-4a1 1 0 0 0-1.39-.24 1 1 0 0 0-.24 1.4L18.09 11H10a1 1 0 0 0 0 2h8l-1.8 2.4a1 1 0 0 0 .2 1.4 1 1 0 0 0 .6.2 1 1 0 0 0 .8-.4l3-4a1 1 0 0 0 .02-1.18z" /></svg>
          Terminar sessão
        </button>
      </div>

      <div className="lock-hint">Bloqueado por inatividade · introduza a palavra-passe para continuar</div>
    </div>
  );
}
