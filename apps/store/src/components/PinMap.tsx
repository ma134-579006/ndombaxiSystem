import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './pinmap.css';

/**
 * CONFIRMAR O PONTO NO MAPA. Num computador ou telemóvel sem GPS preciso, a posição vem do
 * Wi-Fi/antenas (±100 m a vários km). O cliente arrasta o mapa até o alfinete (fixo no centro)
 * ficar no sítio exato da entrega e confirma.
 *
 * Mapa próprio, sem biblioteca: mosaicos do OpenStreetMap (ou satélite Esri) como imagens,
 * projeção Web Mercator. Arrastar com dedo/rato (Pointer Events), dois dedos ou roda para zoom,
 * setas do teclado para mover e +/− para zoom. Janela modal nativa (<dialog> + showModal):
 * foco, Esc/voltar e página inerte vêm do navegador.
 */

const TILE = 256;
const MIN_Z = 3;
const MAX_Z = 19;
/** Imagens de satélite (Esri) só existem com detalhe até ao 17 em muitas zonas de Angola. */
const SAT_MAX_Z = 17;
const STREETS = [
  (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  (z: number, x: number, y: number) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
];
const SATELLITE = [
  (z: number, x: number, y: number) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
];
const SAT_LABELS = (z: number, x: number, y: number) => `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;

function project(lat: number, lng: number, z: number) {
  const scale = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}
function unproject(x: number, y: number, z: number) {
  const scale = TILE * 2 ** z;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
}
const metersPerPixel = (lat: number, z: number) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
/** Zoom inicial: que o círculo de precisão caiba no ecrã (±50 m → 18; ±1 km → 14). */
const zoomFor = (acc: number) => Math.max(12, Math.min(18, Math.round(18 - Math.log2(Math.max(1, acc / 50)))));

function Tile({ z, x, y, left, top, layers }: { z: number; x: number; y: number; left: number; top: number; layers: typeof STREETS }) {
  const [i, setI] = useState(0);
  return (
    <img className="pm-tile" alt="" draggable={false} decoding="async" style={{ left, top }}
      src={layers[Math.min(i, layers.length - 1)](z, x, y)} onError={() => setI((n) => (n + 1 < layers.length ? n + 1 : n))} />
  );
}

export function PinMap({ lat, lng, accuracy, limitFrom, onConfirm, onClose }: {
  lat: number; lng: number; accuracy: number;
  /** Posição MEDIDA a partir da qual se limita o salto (por omissão, o ponto mostrado). */
  limitFrom?: { lat: number; lng: number; accuracy: number } | null;
  onConfirm(p: { lat: number; lng: number }): void;
  onClose(): void;
}) {
  const dlg = useRef<HTMLDialogElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 320, h: 320 });
  const [z, setZ] = useState(() => zoomFor(accuracy));
  const [c, setC] = useState({ lat, lng }); // centro do mapa = onde está o alfinete
  const [sat, setSat] = useState(false);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number } | null>(null);

  // `onClose` pode mudar a cada render: o ouvinte lê a versão atual por ref (regista-se uma vez).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const d = dlg.current;
    if (d && !d.open) { try { d.showModal(); } catch { d.setAttribute('open', ''); } }
    const onClose2 = () => closeRef.current();
    d?.addEventListener('close', onClose2);
    return () => d?.removeEventListener('close', onClose2);
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth || 320, h: el.clientHeight || 320 });
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const panBy = useCallback((dx: number, dy: number) => {
    setC((p) => { const w = project(p.lat, p.lng, z); return unproject(w.x - dx, w.y - dy, z); });
  }, [z]);
  const maxZ = sat ? SAT_MAX_Z : MAX_Z;
  const zoom = (d: number) => setZ((v) => Math.max(MIN_Z, Math.min(maxZ, v + d)));

  // Os botões (zoom, satélite, centrar) ficam fora do gesto: capturar o ponteiro engolia o clique.
  const onTool = (e: React.PointerEvent) => !!(e.target as HTMLElement).closest('.pm-tools');
  const down = (e: React.PointerEvent) => {
    if (onTool(e)) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 2) { const [a, b] = [...ptrs.current.values()]; pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) }; }
  };
  const move = (e: React.PointerEvent) => {
    const prev = ptrs.current.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    ptrs.current.set(e.pointerId, cur);
    if (ptrs.current.size >= 2 && pinch.current) {
      const [a, b] = [...ptrs.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d / pinch.current.d > 1.45) { zoom(1); pinch.current = { d }; }
      else if (d / pinch.current.d < 0.69) { zoom(-1); pinch.current = { d }; }
      return;
    }
    panBy(cur.x - prev.x, cur.y - prev.y);
  };
  const up = (e: React.PointerEvent) => { ptrs.current.delete(e.pointerId); if (ptrs.current.size < 2) pinch.current = null; };
  const wheel = (e: React.WheelEvent) => { if (Math.abs(e.deltaY) > 4) zoom(e.deltaY < 0 ? 1 : -1); };
  const key = (e: React.KeyboardEvent) => {
    const step = 60;
    const k = e.key;
    if (k === 'ArrowLeft') panBy(step, 0); else if (k === 'ArrowRight') panBy(-step, 0);
    else if (k === 'ArrowUp') panBy(0, step); else if (k === 'ArrowDown') panBy(0, -step);
    else if (k === '+' || k === '=') zoom(1); else if (k === '-' || k === '_') zoom(-1);
    else return;
    e.preventDefault();
  };

  // Mosaicos visíveis.
  const center = project(c.lat, c.lng, z);
  const left0 = center.x - size.w / 2;
  const top0 = center.y - size.h / 2;
  const n = 2 ** z;
  const tiles: { x: number; y: number; wx: number; left: number; top: number }[] = [];
  for (let ty = Math.floor(top0 / TILE); ty <= Math.floor((top0 + size.h) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left0 / TILE); tx <= Math.floor((left0 + size.w) / TILE); tx++) {
      tiles.push({ x: ((tx % n) + n) % n, y: ty, wx: tx, left: tx * TILE - left0, top: ty * TILE - top0 });
    }
  }
  // Círculo da precisão à volta da posição detetada (não do alfinete).
  const det = project(lat, lng, z);
  const rPx = Math.max(6, accuracy / metersPerPixel(lat, z));
  const moved = Math.round(Math.hypot(det.x - center.x, det.y - center.y) * metersPerPixel(c.lat, z));
  // Igual ao servidor (manualJumpLimit): o ponto não pode ir para longe da posição medida.
  const ref = limitFrom ?? { lat, lng, accuracy };
  const refPx = project(ref.lat, ref.lng, z);
  const fromRef = Math.hypot(refPx.x - center.x, refPx.y - center.y) * metersPerPixel(c.lat, z);
  const far = fromRef > Math.min(5000, Math.max(3000, 3 * ref.accuracy));

  const confirmPoint = () => { if (far) return; onConfirm(c); dlg.current?.close(); };
  // Portal na raiz da app: o mapa abre dentro do formulário do checkout e um <form> dentro de outro
  // fazia o «Confirmar ponto» falhar. Sem formulário: os botões são todos type="button".
  return createPortal(
    <dialog ref={dlg} className="pm-dlg" aria-labelledby="pm-title">
      <div className="pm-in">
        <header className="pm-h">
          <h1 id="pm-title">Confirmar o ponto de entrega</h1>
          <button type="button" className="pm-x" aria-label="Fechar" onClick={() => dlg.current?.close()}>×</button>
        </header>
        <div ref={box} className="pm-map" tabIndex={0} role="application" aria-roledescription="mapa"
          aria-label={`Mapa. Ponto a ${moved} m da posição detetada. Setas movem, + e − fazem zoom.`}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel} onKeyDown={key}>
          {tiles.map((t) => <Tile key={`${sat ? 's' : 'm'}${z}/${t.wx}/${t.y}`} z={z} x={t.x} y={t.y} left={t.left} top={t.top} layers={sat ? SATELLITE : STREETS} />)}
          {sat ? tiles.map((t) => <img key={`l${z}/${t.wx}/${t.y}`} className="pm-tile" alt="" draggable={false} src={SAT_LABELS(z, t.x, t.y)} style={{ left: t.left, top: t.top }} />) : null}
          <span className="pm-acc" aria-hidden="true" style={{ left: det.x - left0, top: det.y - top0, width: rPx * 2, height: rPx * 2 }} />
          <span className="pm-dot" aria-hidden="true" style={{ left: det.x - left0, top: det.y - top0 }} />
          <svg className="pm-pin" viewBox="0 0 24 34" aria-hidden="true"><path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.8 12 34 12 34s12-13.2 12-22.1C24 5.3 18.6 0 12 0Z" /><circle cx="12" cy="12" r="4.6" /></svg>
          <div className="pm-tools">
            <button type="button" aria-label="Aproximar" disabled={z >= maxZ} onClick={() => zoom(1)}>+</button>
            <button type="button" aria-label="Afastar" disabled={z <= MIN_Z} onClick={() => zoom(-1)}>−</button>
            <button type="button" aria-label="Voltar à posição detetada" onClick={() => setC({ lat, lng })}>⌖</button>
            <button type="button" aria-pressed={sat} aria-label="Satélite" onClick={() => { if (!sat) setZ((v) => Math.min(v, SAT_MAX_Z)); setSat((v) => !v); }}>{sat ? 'Mapa' : 'Satélite'}</button>
          </div>
          <small className="pm-attr">{sat ? '© Esri' : '© OpenStreetMap'}</small>
        </div>
        <footer className="pm-f">
          <span className={far ? 'pm-meta pm-far' : 'pm-meta'}>± {Math.round(accuracy)} m · {moved} m</span>
          <button type="button" className="kw-btn" onClick={() => dlg.current?.close()}>Cancelar</button>
          <button type="button" className="kw-btn kw-btn-primary" autoFocus disabled={far} onClick={confirmPoint}>Confirmar ponto</button>
        </footer>
      </div>
    </dialog>,
    // Raiz da app (onde estão as variáveis de cor --kw-*), fora de qualquer formulário.
    (document.querySelector('.kw-root:not(form .kw-root)') as HTMLElement | null) ?? document.body,
  );
}
