import { useEffect, useRef } from 'react';
import { api } from '../api/client';
import { watchHighAccuracy, worthSending, type GeoFix } from '../store/geo';

/**
 * Transmite a localização GPS do cliente em TEMPO REAL para a loja, enquanto a
 * encomenda está ativa (página de confirmação/seguimento). Não desenha nada.
 * Envia leituras melhores e deslocações reais; parado, repete o melhor ponto a cada
 * minuto (sinal de vida: a loja vê «atualizado agora» e não um cliente desligado).
 */
const HEARTBEAT_MS = 60_000;
export function LiveLocation({ code, orderId, token }: { code: string; orderId: string; token?: string }) {
  const last = useRef<{ f: GeoFix; at: number } | null>(null);

  useEffect(() => {
    if (!code || !orderId || !token) return;
    let beatAt = 0; // último envio (inclui o sinal de vida); `last.at` é a última leitura NOVA
    const send = (f: GeoFix, beat = false) => {
      if (!beat) last.current = { f, at: Date.now() };
      beatAt = Date.now();
      void api.updateLocation(code, orderId, token, { lat: f.lat, lng: f.lng, accuracy: f.accuracy }).catch(() => undefined);
    };
    const stop = watchHighAccuracy((fix) => {
      // Só leituras melhores ou deslocações reais (nunca piora o ponto que a loja vê).
      const prev = last.current;
      if (worthSending(prev?.f ?? null, fix, prev ? Date.now() - prev.at : 0)) send(fix);
    });
    // Sinal de vida: o mesmo ponto (mesma precisão → o servidor aceita e atualiza a hora).
    const beat = window.setInterval(() => {
      const prev = last.current;
      if (prev && !document.hidden && Date.now() - beatAt >= HEARTBEAT_MS) send(prev.f, true);
    }, 15_000);
    return () => { stop(); window.clearInterval(beat); };
  }, [code, orderId, token]);

  return null;
}
