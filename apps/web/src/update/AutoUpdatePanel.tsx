/**
 * ATUALIZAÇÃO AUTOMÁTICA — a barra 0–100 % (regra permanente do produto).
 *
 * Arranca SOZINHA assim que há internet: descarrega a versão nova mostrando os
 * MB reais, e no fim a app fecha e reabre já atualizada (Windows: instalador
 * silencioso; Android: o sistema pede um toque em «Instalar» e a app reabre).
 *
 * Apps antigas, sem esta capacidade, continuam com o botão para a página de
 * downloads (`onManual`). MESMO FICHEIRO em apps/web e apps/pos.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { autoInstall, autoInstallIsAndroid, autoInstallSupported, formatMb, type InstallProgress, type OfficialRelease } from '@nexus/update-core';

type Fase = 'espera' | 'descarregar' | 'instalar' | 'erro';

export function AutoUpdatePanel({ release, onManual }: { release: OfficialRelease; onManual: () => void }) {
  const [fase, setFase] = useState<Fase>('espera');
  const [p, setP] = useState<InstallProgress>({ received: 0, total: release.fileSize ?? 0 });
  const [erro, setErro] = useState<string | null>(null);
  // Sem botões: depois de uma falha volta a tentar SOZINHO (5 s, 10 s, 20 s… até 60 s).
  const [falhas, setFalhas] = useState(0);
  const [contagem, setContagem] = useState(0);
  const aCorrer = useRef(false);
  // Concluído = o instalador já foi lançado. A rede a oscilar ou a app a voltar
  // ao ecrã NÃO podem disparar outra descarga (nem um segundo instalador).
  const concluido = useRef(false);
  const esperaRede = useRef(false);
  // Android: foi pedida a permissão «Instalar apps desconhecidas» → ao voltar
  // à app, retoma sozinho (é o único caso em que voltar ao ecrã recomeça).
  const pedePermissao = useRef(false);
  const suportado = autoInstallSupported(release);
  const android = autoInstallIsAndroid();
  // A verificação devolve um objeto NOVO a cada 30 s com os mesmos dados: os
  // efeitos dependem da CHAVE (versão + ficheiro + hash), não do objeto — senão
  // repetiam a descarga (dezenas de MB) depois de um erro ou cancelamento.
  const relRef = useRef(release);
  relRef.current = release;
  const chave = `${release.version}|${release.downloadUrl ?? ''}|${release.sha256 ?? ''}`;

  const iniciar = useCallback(async () => {
    if (aCorrer.current || concluido.current || !suportado) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { esperaRede.current = true; setFase('espera'); return; }
    esperaRede.current = false;
    aCorrer.current = true;
    setErro(null);
    setFase('descarregar');
    const rel = relRef.current;
    const r = await autoInstall(rel, (x) => setP({ received: x.received, total: x.total || rel.fileSize || 0 }));
    aCorrer.current = false;
    if (r.ok) {
      concluido.current = true; setFalhas(0); setFase('instalar');
      // Ao reabrir na versão nova: ecrã de bloqueio (PIN/senha) e continua onde estava.
      try { localStorage.setItem('lps.lockAfterUpdate', String(Date.now())); } catch { /* ignora */ }
      return;
    }
    pedePermissao.current = r.needsPermission === true;
    setErro(r.error);
    setFalhas((n) => n + 1);
    setFase('erro');
  }, [suportado]);

  // Nova tentativa AUTOMÁTICA depois de um erro (com contagem decrescente visível).
  useEffect(() => {
    if (fase !== 'erro' || !suportado) return;
    // Falta a permissão «Instalar apps desconhecidas» (Android): não insiste de
    // segundos a segundos — retoma sozinho quando a pessoa volta à app.
    // Até 5 tentativas seguidas; depois para (dados móveis!) e só retoma quando
    // a pessoa volta à app — nunca um ciclo infinito de descargas.
    if (pedePermissao.current || falhas > 5) { pedePermissao.current = true; setContagem(0); return; }
    const espera = Math.min(60, 5 * 2 ** Math.max(0, falhas - 1));
    setContagem(espera);
    const fim = Date.now() + espera * 1000;
    const tic = window.setInterval(() => setContagem(Math.max(0, Math.ceil((fim - Date.now()) / 1000))), 1000);
    const t = window.setTimeout(() => { void iniciar(); }, espera * 1000);
    return () => { window.clearInterval(tic); window.clearTimeout(t); };
  }, [fase, falhas, iniciar, suportado]);

  // Começa logo. Retoma sozinho só quando a rede volta (se estava à espera dela)
  // ou quando a app regressa depois de dar a permissão de instalar (Android).
  useEffect(() => {
    if (!suportado) return;
    void iniciar();
    const tenta = () => {
      if (aCorrer.current || document.visibilityState !== 'visible') return;
      if (pedePermissao.current) { pedePermissao.current = false; void iniciar(); return; }
      // Android: a app voltou ao ecrã mas continua na versão antiga → o
      // instalador do sistema foi cancelado. Repete sozinho daqui a segundos.
      if (concluido.current && android) {
        concluido.current = false;
        // Cancelado de propósito: NÃO descarrega de novo sozinho; volta a tentar
        // na próxima vez que a pessoa regressar à app.
        pedePermissao.current = true;
        setErro('A instalação não foi concluída. Na próxima vez que voltar à app, toque em «Instalar».');
        setFalhas((n) => n + 1);
        setFase('erro');
      }
    };
    // A rede a voltar só retoma quando se estava à espera dela (não repete por cima de um erro).
    const online = () => { if (!aCorrer.current && !concluido.current && esperaRede.current) void iniciar(); };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', tenta);
    return () => { window.removeEventListener('online', online); document.removeEventListener('visibilitychange', tenta); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave representa a release
  }, [iniciar, suportado, chave]);

  if (!suportado) {
    return (
      <button type="button" autoFocus onClick={onManual} style={btn}>
        Atualizar Agora
      </button>
    );
  }

  const total = p.total || release.fileSize || 0;
  const pct = fase === 'instalar' ? 100 : total > 0 ? Math.min(100, Math.floor((p.received / total) * 100)) : 0;
  const titulo = fase === 'instalar'
    ? (android ? 'A instalar… a app vai reabrir sozinha (se o Android pedir, confirme)' : 'A instalar… a app fecha, aparece a barra da instalação e reabre sozinha (cerca de 1 minuto)')
    : fase === 'erro'
      ? 'Não foi possível concluir a atualização'
      : fase === 'espera'
        ? 'À espera de ligação à internet…'
        : `A descarregar a versão ${release.version}`;

  return (
    <div style={{ marginTop: 24 }} aria-live="polite">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, fontSize: 14, fontWeight: 600 }}>
        <span style={{ minWidth: 0 }}>{titulo}</span>
        <span style={{ fontSize: 22, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{pct}%</span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label="Progresso da atualização"
        style={{ marginTop: 10, height: 12, borderRadius: 999, background: 'rgba(255,255,255,.10)', overflow: 'hidden' }}
      >
        <div style={{
          width: `${pct}%`, height: '100%', borderRadius: 999,
          background: fase === 'erro' ? '#ef4444' : 'linear-gradient(90deg,#2430E8,#22d3ee)',
          transition: 'width .25s ease',
        }} />
      </div>
      <div style={{ marginTop: 8, fontSize: 13, opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>
        {total > 0 ? `${formatMb(fase === 'instalar' ? total : p.received)} de ${formatMb(total)}` : formatMb(p.received)}
      </div>
      {fase === 'erro' ? (
        <>
          <div style={{ marginTop: 12, fontSize: 14, color: '#fca5a5' }}>{erro}</div>
          <div style={{ marginTop: 8, fontSize: 13, opacity: 0.8 }}>{contagem > 0 ? `Nova tentativa automática em ${contagem} s…` : 'Volta a tentar sozinha quando regressar à app.'}</div>
          {/* Só depois de várias falhas seguidas: alternativa discreta (não é preciso tocar). */}
          {falhas >= 3 ? <button type="button" onClick={onManual} style={link}>Descarregar manualmente</button> : null}
        </>
      ) : null}
    </div>
  );
}

const btn: React.CSSProperties = {
  width: '100%', marginTop: 26, height: 52, borderRadius: 999, border: 0,
  background: '#2430E8', color: '#fff', fontSize: 16, fontWeight: 700, cursor: 'pointer',
};
const link: React.CSSProperties = {
  display: 'block', margin: '12px auto 0', background: 'transparent', border: 0,
  color: '#c7d2fe', fontSize: 14, textDecoration: 'underline', cursor: 'pointer',
};
