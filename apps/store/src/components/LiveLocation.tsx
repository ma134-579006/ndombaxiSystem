import { useEffect, useRef } from 'react';
import { api } from '../api/client';
import { watchHighAccuracy, worthSending, type GeoFix } from '../store/geo';

/**
 * Transmite a localização GPS do cliente em TEMPO REAL para a loja, enquanto a
 * encomenda está ativa (página de confirmação/seguimento). Não desenha nada.
 * Envia no máximo a cada 4s (ou quando a posição muda significativamente).
 */
export function LiveLocation({ code, orderId, token }: { code: string; orderId: string; token?: string }) {
  const last = useRef<{ f: GeoFix; at: number } | null>(null);

  useEffect(() => {
    if (!code || !orderId || !token) return;
    const stop = watchHighAccuracy((fix) => {
      // Só leituras melhores ou deslocações reais (nunca piora o ponto que a loja vê).
      const prev = last.current;
      if (!worthSending(prev?.f ?? null, fix, prev ? Date.now() - prev.at : 0)) return;
      last.current = { f: fix, at: Date.now() };
      void api.updateLocation(code, orderId, token, { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy }).catch(() => undefined);
    });
    return stop;
  }, [code, orderId, token]);

  return null;
}
