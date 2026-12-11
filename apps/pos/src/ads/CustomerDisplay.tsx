import React, { useEffect, useState } from 'react';
import { API_URL } from '../config';
import { LOGO_WIDE } from '../brand';
import { AdReel, type ReelItem } from './AdReel';

/**
 * ECRÃ DO CLIENTE (PC tátil com 2 ecrãs: lado da caixa + lado do cliente).
 * Passa, em ecrã inteiro e em ciclo, a publicidade em vídeo publicada pelo Super Admin
 * (a mesma da loja dos associados). Não precisa de sessão: lê a publicidade pública.
 * Abre-se com `#/ecra-cliente` (a caixa abre-o sozinha no 2.º ecrã quando o operador
 * liga «Ativar publicidade» no seu perfil).
 */
interface PublicAd { id: string; slot: string; title: string; subtitle: string; image: string | null; video?: string | null }

export const isCustomerDisplay = () => /^#\/ecra-cliente\b/.test(window.location.hash);

const abs = (u: string | null) => (!u ? null : /^https?:|^data:/.test(u) ? u : `${API_URL}${u.startsWith('/') ? '' : '/'}${u}`);

export function CustomerDisplay() {
  const [items, setItems] = useState<ReelItem[] | null>(null);
  const [needTap, setNeedTap] = useState(false);

  useEffect(() => {
    document.title = 'LPS Vendas — Ecrã do cliente';
    document.documentElement.classList.add('ecra-cliente');
    let live = true;
    const load = async () => {
      try {
        const r = await fetch(`${API_URL}/kwanza/ads`, { cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const ads = (await r.json()) as PublicAd[];
        const vids = ads.filter((a) => a.slot === 'VIDEO' && a.video).map((a) => ({ id: a.id, video: abs(a.video ?? null) as string, poster: abs(a.image), title: a.title, subtitle: a.subtitle }));
        if (live) setItems((old) => (old && old.map((o) => o.video).join('|') === vids.map((o) => o.video).join('|') ? old : vids));
      } catch { if (live) setItems((old) => old ?? []); }
    };
    void load();
    const t = window.setInterval(() => void load(), 5 * 60_000); // novos vídeos entram sozinhos
    return () => { live = false; window.clearInterval(t); };
  }, []);

  // Ecrã inteiro e ecrã sempre ligado (onde o navegador deixar).
  useEffect(() => {
    const full = async () => {
      if (document.fullscreenElement) return;
      try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); setNeedTap(false); }
      catch { setNeedTap(true); }
    };
    void full();
    let lock: { release(): Promise<void> } | null = null;
    const wake = async () => { try { lock = await (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { /* sem suporte */ } };
    void wake();
    const onVis = () => { if (!document.hidden) void wake(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); void lock?.release().catch(() => undefined); };
  }, []);

  const tapFull = () => { void document.documentElement.requestFullscreen().then(() => setNeedTap(false)).catch(() => setNeedTap(false)); };

  return (
    <main className="cd-root" onPointerDown={needTap ? tapFull : undefined}>
      {items && items.length ? <AdReel items={items} variant="screen" eyebrow="Publicidade" /> : (
        <div className="cd-idle">
          <img src={LOGO_WIDE} alt="LPS Vendas" />
          <p>{items === null ? 'A carregar a publicidade…' : 'Bem-vindo(a)'}</p>
        </div>
      )}
      {needTap ? <div className="cd-tap" aria-hidden="true">Toque no ecrã para ecrã inteiro</div> : null}
    </main>
  );
}
