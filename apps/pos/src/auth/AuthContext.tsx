import { LOCK_KEY, sess } from './sessionStore';
import { disablePush } from '../pushClient';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api, ApiError, configureApi } from '../api/client';
import type { TenantLoginInput, TokenPair } from '../api/types';
import { decodeJwt, isExpired, type DecodedJwt } from './jwt';
import { setTheme } from '../theme';
import { publishCompany } from '../ads/customerBus';
import {
  clearPendingUpgrade, getPendingUpgrade, rememberOffline, setPendingUpgrade, vaultTokensRotated, verifyOffline,
} from '../offline/session';
import { syncAuth } from '../offline/syncIdentity';
import { isOfflineToken, syncCredentials } from '../offline/credentials';
import { registerDevice } from '../offline/device';
import { setCatalogStore } from '../offline/catalog';
import { companyScope } from '../offline/company';
import { offerSessionToHost, startCloudSession, stopCloudSession } from '../offline/localServer';

type AuthStatus = 'loading' | 'authed' | 'guest';

/**
 * Falhou por não haver SERVIDOR do outro lado? `status 0` é o fetch que nem
 * saiu; 408/502/503/504 são o intermediário a dizer que a API não respondeu.
 * Em nenhum destes casos alguém validou o PIN — e recusar aqui é o que deixava
 * a Caixa instalada inútil. Um 401 continua a ser um NÃO do servidor.
 */
function isNetworkFailure(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 0 || e.status === 408 || (e.status >= 502 && e.status <= 504));
}

/**
 * Na PROMOÇÃO da sessão offline (não no login): 429 (limite de tentativas) e
 * 5xx (API a acordar) são passageiros — a sessão fica de pé e tenta-se outra vez.
 * No login NÃO: aí um 429 nunca pode cair no login offline (contornava o bloqueio).
 */
function isTransientFailure(e: unknown): boolean {
  return isNetworkFailure(e) || (e instanceof ApiError && (e.status === 429 || e.status >= 500));
}

const LS_ACCESS = 'nexus.pos.access';
const LS_REFRESH = 'nexus.pos.refresh';
/** Quem já escolheu a loja nesta sessão (só quem trabalha em várias). */
export const LS_STORE_PICKED = 'nexus.pos.storePicked';
const LS_COMPANY = 'nexus.pos.company';

interface AuthContextValue {
  status: AuthStatus;
  user: DecodedJwt | null;
  companyCode: string | null;
  login(input: TenantLoginInput): Promise<void>;
  loginGoogle(idToken: string): Promise<void>;
  loginFacebook(accessToken: string): Promise<void>;
  /** Login do operador por nome (id) + PIN (estilo Vendus). */
  loginPin(companyCode: string, userId: string, pin: string): Promise<void>;
  /** Entrar com o pass (QR / código de barras). */
  loginPass(code: string): Promise<void>;
  loginStaff(email: string, pin: string): Promise<void>;
  logout(): Promise<void>;
  /** Multi-loja: troca a loja do funcionário (sessão nova com a loja escolhida). */
  switchStore(storeId: string, approvalPin?: string): Promise<{ storeName: string; approvedBy: string | null }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<DecodedJwt | null>(null);
  const [companyCode, setCompanyCode] = useState<string | null>(
    () => localStorage.getItem(LS_COMPANY),
  );

  const accessRef = useRef<string | null>(null);
  const refreshRef = useRef<string | null>(null);
  const companyRef = useRef<string | undefined>(localStorage.getItem(LS_COMPANY) ?? undefined);
  // Refresh ÚNICO em voo (single-flight): dedupe chamadas concorrentes. Sem isto, a
  // renovação proativa e o refresh disparado por um 401 corriam ao mesmo tempo,
  // reutilizavam o MESMO refresh token (a API revoga-o na rotação) e a 2ª recebia
  // 401 → logout — exatamente o que acontecia ao desbloquear o ecrã passados >15 min.
  const refreshInFlight = useRef<Promise<boolean> | null>(null);

  // `fromServer = false` só no login SEM REDE (tokens tirados do cofre): esses
  // não podem sobrepor a identidade de sincronização, que pode ser mais recente.
  const applyTokens = useCallback((tokens: TokenPair, fromServer = true) => {
    const anterior = refreshRef.current;
    if (fromServer && !isOfflineToken(tokens.accessToken)) {
      // Identidade de sincronização do aparelho + cofre offline em dia com a
      // rotação: a fila sobe mesmo depois de a app fechar sem ninguém entrar.
      void syncAuth.remember(companyRef.current, tokens);
      void vaultTokensRotated(anterior, tokens);
    }
    accessRef.current = tokens.accessToken;
    refreshRef.current = tokens.refreshToken;
    // Tokens em sessionStorage (por-aba): nova aba/ligação copiada NÃO herda a
    // sessão → exige novo login do operador (PIN). Mais seguro.
    sess.setItem(LS_ACCESS, tokens.accessToken);
    sess.setItem(LS_REFRESH, tokens.refreshToken);
    setUser(decodeJwt(tokens.accessToken));
    // Sessão válida (login, renovação ou promoção da sessão offline): o que
    // ficou por subir com a sessão antiga sobe AGORA, sem esperar pelo relógio.
    if (!isOfflineToken(tokens.accessToken)) window.dispatchEvent(new Event('ndombaxi:session-renewed'));
  }, []);

  const clearSession = useCallback(() => {
    accessRef.current = null;
    refreshRef.current = null;
    sess.removeItem(LS_ACCESS);
    sess.removeItem(LS_REFRESH);
    sess.removeItem(LS_STORE_PICKED); // quem entrar a seguir volta a escolher a loja
    setUser(null);
    setStatus('guest');
  }, []);

  // Renova o token UMA vez de cada vez (single-flight). Só termina a sessão quando
  // o refresh token é REJEITADO (401/403). Erros de rede (status 0) ou de servidor
  // (5xx — API a acordar) PRESERVAM a sessão — nunca há logout por inatividade/rede.
  const doRefresh = useCallback((): Promise<boolean> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const p = (async () => {
      const rt = refreshRef.current;
      // SESSÃO OFFLINE PROVISÓRIA: token cunhado no posto, que o servidor
      // recusa (e bem). Não se renova — promove-se, com o que o operador
      // escreveu ao entrar, sem lhe pedir o PIN outra vez.
      if (isOfflineToken(accessRef.current)) {
        const up = getPendingUpgrade();
        if (up) {
          try {
            const r = await api.staffLogin(up.email, up.pin);
            companyRef.current = r.companyCode;
            setCompanyCode(r.companyCode);
            localStorage.setItem(LS_COMPANY, r.companyCode);
            applyTokens(r);
            clearPendingUpgrade();
            void rememberOffline({
              companyCode: r.companyCode, email: up.email, pin: up.pin,
              accessToken: r.accessToken, refreshToken: r.refreshToken,
            });
            void syncCredentials(r.companyCode, true);
            return true;
          } catch (e) {
            if (isTransientFailure(e)) return false; // ainda sem rede / servidor a acordar — sessão de pé
          }
        }
        // Houve resposta do servidor (logo há rede) e não há como promover:
        // o caminho honesto é pedir o login outra vez.
        clearSession();
        return false;
      }
      if (!rt) { clearSession(); return false; }
      try { applyTokens(await api.refresh(rt)); return true; }
      catch (e) {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) clearSession();
        return false;
      }
    })().finally(() => { refreshInFlight.current = null; });
    refreshInFlight.current = p;
    return p;
  }, [applyTokens, clearSession]);

  // O motor da fila só usa a identidade do aparelho depois de a sessão viva decidir.
  useEffect(() => { syncAuth.setLive(status); }, [status]);

  // Liga os ganchos ao cliente HTTP.
  useEffect(() => {
    companyScope.setSource(() => companyRef.current); // a memória do aparelho segue a empresa desta sessão
    configureApi({
      getAccessToken: () => accessRef.current,
      getCompanyCode: () => companyRef.current,
      onAuthLost: () => clearSession(),
      refresh: () => doRefresh(),
    });
  }, [clearSession, doRefresh]);

  // O 2.º ecrã mostra a publicidade da empresa que ENTROU: avisa-o à entrada e à saída. No navegador,
  // outro separador ainda por entrar não apaga a publicidade do que está a trabalhar.
  const wasIn = useRef(false);
  useEffect(() => {
    if (status === 'authed') { wasIn.current = true; publishCompany(companyCode); }
    else if (status === 'guest' && (wasIn.current || window.location.protocol === 'ndombaxi:')) { wasIn.current = false; publishCompany(null); }
  }, [status, companyCode]);

  // CREDENCIAIS DA EMPRESA no posto + promoção da sessão offline.
  // Sessão provisória → tenta o login verdadeiro (assim que a rede voltar, a
  // sessão passa a real sem o operador dar por nada). Sessão real → mantém o
  // pacote de credenciais em dia (PIN trocado, colega novo, saída).
  // Relógio simples, NUNCA `navigator.onLine`: nas apps nativas esse valor mente.
  useEffect(() => {
    if (status !== 'authed' || !companyRef.current) return;
    const tick = () => {
      if (isOfflineToken(accessRef.current)) { void doRefresh(); return; }
      void syncCredentials(companyRef.current);
      // Oferece a sessão ao posto, tal como o Gestor faz. Em muitas lojas o
      // computador do balcão só abre a Caixa — sem isto, o posto que mais
      // precisa de trabalhar sem internet nunca receberia a cópia da empresa.
      // Quem decide (papel, disco, caixa ocupada) é o processo principal.
      const tok = accessRef.current;
      if (tok && user?.role) {
        void offerSessionToHost({
          accessToken: tok, companyCode: companyRef.current!, role: user.role,
        });
      }
    };
    const t = window.setInterval(tick, 60_000);
    // Sessão PROVISÓRIA (entrou sem rede): tenta promovê-la a cada poucos
    // segundos — sem isto as vendas offline esperavam até 1 min depois de a
    // rede voltar. Sem rede o pedido falha logo e não custa nada.
    const fast = window.setInterval(() => {
      if (isOfflineToken(accessRef.current)) void doRefresh();
    }, 3_000);
    // Uma primeira tentativa logo à entrada, sem esperar o minuto.
    tick();
    return () => { window.clearInterval(t); window.clearInterval(fast); };
  }, [status, doRefresh, user]);

  // Renovação PROATIVA do token de acesso: renova ~1 min ANTES de expirar para a
  // sessão nunca cair sozinha aos 15 min. A inatividade apenas BLOQUEIA o ecrã
  // (IdleLock, 5 min), preservando a venda em curso; nunca faz logout.
  useEffect(() => {
    if (status !== 'authed' || !user?.exp) return;
    const msLeft = user.exp * 1000 - Date.now() - 60_000; // 1 min de margem
    const delay = Math.min(Math.max(msLeft, 5_000), 12 * 60 * 1000);
    const t = window.setTimeout(() => { void doRefresh(); }, delay);
    return () => window.clearTimeout(t);
  }, [status, user, doRefresh]);

  // Restaura a sessão guardada.
  useEffect(() => {
    let alive = true;
    (async () => {
      const access = sess.getItem(LS_ACCESS);
      const refresh = sess.getItem(LS_REFRESH);
      if (!access || !refresh) {
        if (alive) setStatus('guest');
        return;
      }
      accessRef.current = access;
      refreshRef.current = refresh;
      if (!isExpired(access)) {
        if (!alive) return;
        setUser(decodeJwt(access));
        setStatus('authed');
        return;
      }
      try {
        const pair = await api.refresh(refresh);
        if (!alive) return;
        applyTokens(pair);
        setStatus('authed');
      } catch (e) {
        if (!alive) return;
        // App aberta SEM REDE com "Lembrar-me": a sessão fica de pé (a Caixa
        // trabalha da memória) e renova-se sozinha quando a rede voltar. Antes
        // terminava aqui e obrigava a entrar outra vez.
        if (isTransientFailure(e)) { setUser(decodeJwt(access)); setStatus('authed'); return; }
        clearSession();
      }
    })();
    return () => {
      alive = false;
    };
  }, [applyTokens, clearSession]);

  // Ecrã de entrada à vista: quem entrar agora acabou de provar quem é — o sinal «abrir bloqueada
  // depois da atualização» já não se aplica (antes, o bloqueio aparecia logo a seguir ao login).
  useEffect(() => {
    if (status === 'guest') { sess.removeItem(LOCK_KEY); try { localStorage.removeItem('lps.lockAfterUpdate'); } catch { /* sem armazenamento */ } }
  }, [status]);

  // Tema por perfil: ao autenticar, aplica o tema guardado na conta.
  useEffect(() => {
    if (status !== 'authed') return;
    let alive = true;
    void (async () => {
      try {
        const { theme } = await api.preferences.get();
        if (alive) setTheme(theme || '');
      } catch { /* mantém o tema local */ }
    })();
    return () => { alive = false; };
  }, [status, user]);

  const login = useCallback(
    async (input: TenantLoginInput) => {
      const tokens = await api.login(input);
      if (input.companyCode) {
        companyRef.current = input.companyCode;
        setCompanyCode(input.companyCode);
        localStorage.setItem(LS_COMPANY, input.companyCode);
      }
      applyTokens(tokens);
      setStatus('authed');
      // Servidor local em uso: sessão da nuvem em 2.º plano para a replicação.
      startCloudSession({ email: input.email, password: input.password, companyCode: input.companyCode });
    },
    [applyTokens],
  );

  const loginGoogle = useCallback(
    async (idToken: string, provider: 'google' | 'facebook' = 'google') => {
      // A empresa é encontrada pelo e-mail da conta Google/Facebook; a API devolve
      // o código resolvido (fica guardado para o PIN/troca de operador).
      const r = provider === 'facebook' ? await api.loginFacebook(idToken) : await api.loginGoogle(idToken);
      companyRef.current = r.companyCode;
      setCompanyCode(r.companyCode);
      localStorage.setItem(LS_COMPANY, r.companyCode);
      applyTokens(r);
      setStatus('authed');
    },
    [applyTokens],
  );

  const loginFacebook = useCallback((accessToken: string) => loginGoogle(accessToken, 'facebook'), [loginGoogle]);

  const loginPin = useCallback(
    async (code: string, userId: string, pin: string) => {
      const tokens = await api.loginPin({ companyCode: code, userId, pin });
      companyRef.current = code;
      setCompanyCode(code);
      localStorage.setItem(LS_COMPANY, code);
      applyTokens(tokens);
      setStatus('authed');
    },
    [applyTokens],
  );

  const loginPass = useCallback(
    async (code: string) => {
      const r = await api.loginPass(code);
      if (r.kind !== 'TENANT' || !r.companyCode) {
        throw new ApiError(403, 'Este pass é do Super Admin: use-o no painel de gestão. Na caixa entra o pass de um funcionário.');
      }
      companyRef.current = r.companyCode;
      setCompanyCode(r.companyCode);
      localStorage.setItem(LS_COMPANY, r.companyCode);
      applyTokens(r);
      setStatus('authed');
      void syncCredentials(r.companyCode, true);
      void registerDevice();
    },
    [applyTokens],
  );

  const loginStaff = useCallback(
    async (email: string, pin: string) => {
      const em = email.trim().toLowerCase();
      try {
        const r = await api.staffLogin(em, pin);
        companyRef.current = r.companyCode;
        setCompanyCode(r.companyCode);
        localStorage.setItem(LS_COMPANY, r.companyCode);
        applyTokens(r);
        setStatus('authed');
        // ADITIVO: memoriza a credencial para reabrir a Caixa OFFLINE com o mesmo
        // PIN. Best-effort — nunca deixa isto quebrar o login que acabou de dar.
        void rememberOffline({
          companyCode: r.companyCode, email: em, pin,
          accessToken: r.accessToken, refreshToken: r.refreshToken,
        });
        clearPendingUpgrade();
        // Servidor local em uso: sessão da nuvem em 2.º plano para a replicação.
        startCloudSession({ email: em, pin, companyCode: r.companyCode });
        // Traz as credenciais da EMPRESA INTEIRA para este posto: é o que
        // permite a qualquer colega abrir a Caixa aqui sem rede, mesmo que
        // nunca tenha escrito o PIN neste aparelho.
        void syncCredentials(r.companyCode, true);
        // Apresenta o posto e fixa a sua SÉRIE fiscal. Feito no login com rede
        // porque é a única altura garantida em que o servidor está ao alcance —
        // e sem série própria duas caixas partilham cadeia de hash.
        void registerDevice();
      } catch (e) {
        // SÓ falha de rede → tenta entrar OFFLINE com o mesmo PIN. Um erro do
        // servidor (PIN errado, 4xx) segue o caminho normal e é mostrado.
        if (isNetworkFailure(e)) {
          const off = await verifyOffline(em, pin, companyRef.current);
          if (off.ok && off.identity) {
            companyRef.current = off.identity.companyCode;
            setCompanyCode(off.identity.companyCode);
            localStorage.setItem(LS_COMPANY, off.identity.companyCode);
            if (off.provisional) setPendingUpgrade({ email: em, pin });
            else clearPendingUpgrade();
            applyTokens({
              accessToken: off.identity.accessToken,
              // Sem refresh do servidor guardamos o próprio token local, para a
              // sessão offline sobreviver a um recarregamento da janela.
              refreshToken: off.identity.refreshToken || off.identity.accessToken,
            }, false);
            setStatus('authed');
            return;
          }
          if (off.reason === 'wrong-pin') throw new ApiError(0, 'PIN incorreto (modo offline).');
          if (off.reason === 'expired') throw new ApiError(0, 'A sessão offline expirou. Ligue-se à internet uma vez para renovar.');
          throw new ApiError(0, 'Sem ligação e sem sessão offline neste aparelho. Entre uma vez com internet para poder usar offline.');
        }
        throw e;
      }
    },
    [applyTokens],
  );

  const logout = useCallback(async () => {
    void disablePush();
    stopCloudSession();
    const rt = refreshRef.current;
    if (rt) {
      try {
        await api.logout(rt);
      } catch {
        /* ignora falhas de rede no logout */
      }
    }
    clearSession();
  }, [clearSession]);

  // MULTI-LOJA: o servidor muda a loja do funcionário e devolve uma sessão NOVA
  // com essa loja — o caixa passa logo a mostrar só os dados dela.
  const switchStore = useCallback(async (storeId: string, approvalPin?: string) => {
    const r = await api.switchStore(storeId, approvalPin);
    applyTokens(r);
    return { storeName: r.storeName, approvedBy: r.approvedBy };
  }, [applyTokens]);

  // Catálogo offline por loja: síncrono (antes dos efeitos dos filhos, que já o usam).
  setCatalogStore(user?.storeId);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, companyCode, login, loginGoogle, loginFacebook, loginPin, loginPass, loginStaff, logout, switchStore }),
    [status, user, companyCode, login, loginGoogle, loginFacebook, loginPin, loginPass, loginStaff, logout, switchStore],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de <AuthProvider>');
  return ctx;
}
