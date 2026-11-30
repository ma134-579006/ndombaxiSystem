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
import { autoInstall, autoInstallSupported, formatMb, type InstallProgress, type OfficialRelease } from '@nexus/update-core';

type Fase = 'espera' | 'descarregar' | 'instalar' | 'erro';

export function AutoUpdatePanel({ release, onManual }: { release: OfficialRelease; onManual: () => void }) {
  const [fase, setFase] = useState<Fase>('espera');
  const [p, setP] = useState<InstallProgress>({ received: 0, total: release.fileSize ?? 0 });
  const [erro, setErro] = useState<string | null>(null);
  const aCorrer = useRef(false);
  const suportado = autoInstallSupported();

  const iniciar = useCallback(async () => {
    if (aCorrer.current || !suportado) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { setFase('espera'); return; }
    aCorrer.current = true;
    setErro(null);
    setFase('descarregar');
    const r = await autoInstall(release, (x) => setP({ received: x.received, total: x.total || release.fileSize || 0 }));
    aCorrer.current = false;
    if (r.ok) { setFase('instalar'); return; }
    setErro(r.error);
    setFase('erro');
  }, [release, suportado]);

  // Começa logo, e volta a tentar quando a rede volta ou a app regressa ao ecrã
  // (ex.: depois de dar a permissão de instalar no Android).
  useEffect(() => {
    if (!suportado) return;
    void iniciar();
    const tenta = () => { if (!aCorrer.current && document.visibilityState === 'visible') void iniciar(); };
    window.addEventListener('online', tenta);
    document.addEventListener('visibilitychange', tenta);
    return () => { window.removeEventListener('online', tenta); document.removeEventListener('visibilitychange', tenta); };
  }, [iniciar, suportado]);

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
    ? 'A instalar… a app vai fechar e reabrir sozinha'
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
          <button type="button" onClick={() => void iniciar()} style={{ ...btn, marginTop: 16 }}>Tentar de novo</button>
          <button type="button" onClick={onManual} style={link}>Descarregar manualmente</button>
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
