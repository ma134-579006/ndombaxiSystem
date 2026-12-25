import React, { useCallback, useEffect, useRef, useState } from 'react';
import './pass.css';
import { passFromScan } from './passCode';
import { makePassReader, readPassFile } from './readPass';
import { usePassWedge } from './usePassWedge';

/**
 * «Entrar com o pass»: lê o QR code OU o código de barras do cartão.
 *   • A câmara abre logo e tenta de várias maneiras (ver readPass.ts), com conselhos se demorar.
 *   • O leitor USB ou Bluetooth funciona ao mesmo tempo, esteja o cursor onde estiver.
 *   • Também se lê de uma fotografia do pass.
 * Ao ler um código válido chama `onCode`; se devolver uma mensagem, mostra o erro e
 * volta a ler.
 */

/** Luz e zoom da câmara: só alguns telemóveis os têm. */
type Extras = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[]; zoom?: { min: number; max: number } };
const tune = (t: MediaStreamTrack, c: Record<string, unknown>) => t.applyConstraints({ advanced: [c as MediaTrackConstraintSet] }).catch(() => undefined);

/** O que dizer a quem está há algum tempo a tentar (um conselho de cada vez). */
const TIPS = [
  'Aproxime ou afaste um pouco o pass e segure firme.',
  'Mostre só o código de barras, a encher a moldura de lado a lado.',
  'Incline um pouco o cartão para fugir ao reflexo. Se o pass está num telemóvel, aumente o brilho.',
];

const isTouch = () => { try { return window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1; } catch { return false; } };

export function PassScanDialog({ open, onClose, onCode, title = 'Entrar com o pass', hint }: {
  open: boolean;
  onClose(): void;
  /** Devolve uma mensagem de erro para continuar a ler, ou nada quando correu bem. */
  onCode(code: string): Promise<string | void>;
  title?: string;
  hint?: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  // Último código recusado: a câmara não o reenvia em cada fotograma (poupa o limite de tentativas).
  const rejectedRef = useRef<{ code: string; at: number } | null>(null);
  const [cam, setCam] = useState(false);
  /** Mais de uma câmara (telemóvel frente/trás): mostra o ícone «trocar câmara» sobre a imagem. */
  const [multiCam, setMultiCam] = useState(false);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  /** Luz da câmara: null = não tem. */
  const [torch, setTorch] = useState<boolean | null>(null);
  const [reading, setReading] = useState(false);

  /** Cada pedido à câmara tem um número: um pedido antigo (diálogo já fechado / câmara trocada) é descartado. */
  const camReq = useRef(0);
  const stopCam = useCallback(() => {
    camReq.current += 1;
    if (loopRef.current) cancelAnimationFrame(loopRef.current);
    loopRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCam(false); setTip(null); setTorch(null);
  }, []);

  const submit = useCallback(async (raw: string) => {
    if (busyRef.current) return;
    const code = passFromScan(raw);
    if (!code) { setErr('Este código não é um pass do LPS Vendas.'); return; }
    // O mesmo cartão recusado há instantes (câmara e leitor ao mesmo tempo): não se repete o pedido.
    const r = rejectedRef.current;
    if (r && r.code === code && Date.now() - r.at < 1200) return;
    busyRef.current = true; setBusy(true); setErr(null);
    try {
      const msg = await onCode(code);
      if (msg) { setErr(msg); setTyped(''); rejectedRef.current = { code, at: Date.now() }; }
      else { setOk(true); navigator.vibrate?.(60); }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não foi possível entrar com o pass.');
      rejectedRef.current = { code, at: Date.now() };
    } finally {
      busyRef.current = false; setBusy(false);
      // O campo esteve desativado enquanto verificava: devolve-lhe o cursor para o leitor
      // USB poder ler outra vez sem ninguém clicar (só se a câmara não estiver aberta).
      window.setTimeout(() => { if (!streamRef.current || !isTouch()) inputRef.current?.focus(); }, 0);
    }
  }, [onCode]);

  /** Câmaras do aparelho (para «trocar câmara» por deviceId) e estado que o vigia de câmaras consulta. */
  const camsRef = useRef<string[]>([]);
  const camIdxRef = useRef(0);
  const blockedRef = useRef(false); // permissão recusada: não insistir sozinho
  const okRef = useRef(false);
  const startingRef = useRef(false); // getUserMedia em curso: o vigia de câmaras não lança outro
  const camCountRef = useRef(0);
  okRef.current = ok;

  const startCam = useCallback(async (mode: 'environment' | 'user', deviceId?: string) => {
    setErr(null);
    stopCam();
    const req = camReq.current;
    startingRef.current = true;
    try {
      const read = await makePassReader();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: mode } }), width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      // Entretanto o diálogo fechou ou pediu-se outra câmara: desliga já (LED apagado, sem ciclo de leitura).
      if (req !== camReq.current || !ref.current?.open) { stream.getTracks().forEach((t) => t.stop()); return; }
      // Com a permissão dada, a lista de câmaras já traz os deviceId (antes vinham vazios).
      try {
        const ids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId).filter(Boolean);
        if (ids.length) { camsRef.current = ids; camCountRef.current = Math.max(camCountRef.current, ids.length); setMultiCam(ids.length > 1); }
      } catch { /* sem enumerateDevices */ }
      if (req !== camReq.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      streamRef.current = stream;
      // Webcam desligada com a imagem aberta: fecha (o vigia de câmaras reabre outra se aparecer).
      stream.getVideoTracks().forEach((t) => { t.onended = () => { if (streamRef.current === stream) { stopCam(); setErr('A câmara foi interrompida. Toque na imagem para a abrir de novo, ou use o leitor.'); } }; });
      // Índice da câmara realmente aberta (para «trocar câmara» passar mesmo à outra).
      try { const did = stream.getVideoTracks()[0]?.getSettings().deviceId; const i = did ? camsRef.current.indexOf(did) : -1; if (i >= 0) camIdxRef.current = i; } catch { /* sem getSettings */ }
      setCam(true);
      // O <video> só existe depois de o React mostrar o modo câmara: espera por ele (até ~2 s).
      // Antes esperava-se 1 quadro só — às vezes o vídeo ainda não existia e a imagem ficava preta.
      let v: HTMLVideoElement | null = null;
      for (let i = 0; i < 120 && !v; i++) {
        await new Promise((r) => window.setTimeout(r, 16)); // setTimeout: continua mesmo em 2.º plano
        if (req !== camReq.current) return;
        v = videoRef.current;
      }
      if (!v) { stopCam(); setErr('A câmara não respondeu. Feche e volte a abrir esta janela, ou use o leitor de código de barras.'); return; }
      v.srcObject = stream;
      await v.play().catch(() => undefined);
      // Foca sempre sozinha; com zoom, aproxima um pouco para o cartão não ter de estar em cima da lente (aí desfoca).
      const track = stream.getVideoTracks()[0];
      const can: Extras = (() => { try { return (track?.getCapabilities?.() ?? {}) as Extras; } catch { return {}; } })();
      if (track && can.focusMode?.includes('continuous')) void tune(track, { focusMode: 'continuous' });
      if (track && mode === 'environment' && isTouch() && can.zoom && can.zoom.max >= 1.5) void tune(track, { zoom: Math.max(can.zoom.min, 1.5) });
      if (can.torch) setTorch(false);
      let since = Date.now(), dark = 0, step = -1, lit = false;
      const tick = async () => {
        if (!streamRef.current) return;
        if (!busyRef.current) {
          const { code, other, light } = await read(v);
          if (!streamRef.current) return;
          const r = rejectedRef.current, now = Date.now();
          if (code && !(r && r.code === code && now - r.at < 4000)) { setTip(null); await submit(code); since = Date.now(); step = -1; if (!streamRef.current) return; }
          else if (!code) {
            if (light !== null) dark = light < 45 ? dark + 1 : 0;
            // Às escuras não há leitura possível: acende a luz sozinha, uma vez (pode-se apagar no botão).
            if (dark > 12 && can.torch && !lit && track) { lit = true; void tune(track, { torch: true }).then(() => setTorch(true)); }
            const n = Math.floor((now - since) / 5000) - 1;
            if (other) setTip('Isso é outro código. Mostre o QR code ou o código de barras do pass.');
            else if (dark > 12) setTip(can.torch ? null : 'Está muito escuro. Procure um sítio com mais luz.');
            else if (n >= 0 && n !== step) { step = n; setTip(TIPS[n % TIPS.length]); }
          }
        }
        // Uma pausa curta entre leituras: a imagem não prende, mesmo num computador lento.
        window.setTimeout(() => { if (streamRef.current) loopRef.current = requestAnimationFrame(() => void tick()); }, 25);
      };
      void tick();
    } catch (e) {
      if (req !== camReq.current) return;
      const name = (e as { name?: string } | null)?.name;
      // Câmara escolhida já não existe (webcam desligada): tenta com qualquer outra.
      if (deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError')) { startingRef.current = false; void startCam(mode); return; }
      const noCam = name === 'NotFoundError' || name === 'OverconstrainedError';
      if (name === 'NotAllowedError' || name === 'SecurityError') blockedRef.current = true;
      // PC sem câmara (caixa com leitor USB): sem aviso — o campo do leitor fica pronto.
      if (!(noCam && !isTouch())) {
        setErr(noCam
          ? 'Sem câmara neste aparelho — passe o pass no leitor de código de barras.'
          : 'Não foi possível abrir a câmara. Autorize o acesso e toque na imagem para tentar de novo, ou use o leitor de código de barras.');
      }
      stopCam();
      if (!isTouch()) requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      // Só o pedido mais recente liberta a marca (um pedido substituído não a apaga ao novo).
      if (req === camReq.current) startingRef.current = false;
    }
  }, [stopCam, submit]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setErr(null); setTyped(''); setOk(false); blockedRef.current = false; startingRef.current = false;
      d.showModal();
      // Abre logo a câmara (telemóvel, tablet ou PC). O leitor USB continua a funcionar ao mesmo tempo:
      // num PC o foco fica no campo do leitor.
      void startCam(facing);
      if (!isTouch()) requestAnimationFrame(() => inputRef.current?.focus());
    }
    if (!open && d.open) { stopCam(); d.close(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Enquanto o leitor está aberto: se ligarem uma câmara (ex.: webcam USB), abre-a sozinha — sem botões.
  useEffect(() => {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!open || !md?.enumerateDevices) return;
    let alive = true;
    const count = async (): Promise<number> => {
      try {
        const ids = (await md.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId);
        const live = streamRef.current?.getVideoTracks()[0]?.getSettings().deviceId;
        camsRef.current = ids.filter(Boolean);
        const at = live ? camsRef.current.indexOf(live) : -1;
        camIdxRef.current = at >= 0 ? at : 0;
        if (alive) setMultiCam(ids.length > 1);
        const prev = camCountRef.current;
        camCountRef.current = ids.length;
        return ids.length > prev ? ids.length : 0; // só reage quando aparece uma câmara nova
      }
      catch { return 0; }
    };
    camCountRef.current = 0;
    void count();
    const onChange = () => { void count().then((n) => { if (alive && n > 0 && ref.current?.open && !streamRef.current && !busyRef.current && !okRef.current && !blockedRef.current && !startingRef.current) void startCam('environment'); }); };
    md.addEventListener?.('devicechange', onChange);
    return () => { alive = false; md.removeEventListener?.('devicechange', onChange); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Leitor USB/Bluetooth: apanhado na janela toda (num PC tátil o cursor não está no campo).
  usePassWedge(open && !ok && !reading, (code) => { setTyped(''); void submit(code); });
  // Código colado ou escrito por inteiro: entra sem ser preciso carregar em «Entrar».
  useEffect(() => {
    if (!open || ok || !passFromScan(typed)) return;
    const t = window.setTimeout(() => void submit(typed), 250);
    return () => window.clearTimeout(t);
  }, [typed, open, ok, submit]);

  const fromPhoto = async (file: File | undefined) => {
    if (!file) return;
    setErr(null); setReading(true);
    await new Promise((r) => window.setTimeout(r, 30)); // deixa aparecer «A ler…»
    try {
      const code = await readPassFile(file);
      if (code) await submit(code);
      else setErr('Não se encontrou um pass nessa imagem. Tire outra mais perto, com o cartão direito e sem reflexo.');
    } catch { setErr('Não foi possível abrir essa imagem.'); }
    finally { setReading(false); }
  };

  useEffect(() => () => stopCam(), [stopCam]);
  useEffect(() => { if (ok) stopCam(); }, [ok, stopCam]);

  return (
    <dialog ref={ref} className="pass-dlg" aria-labelledby="pass-dlg-title" onClose={() => { stopCam(); onClose(); }}>
      <header className="pass-dlg-h">
        <span className="pass-dlg-ic" aria-hidden><PassGlyph /></span>
        <div>
          <h1 id="pass-dlg-title">{title}</h1>
          <p>{hint ?? 'Aponte o QR code ou o código de barras do seu pass para a câmara, ou passe-o no leitor.'}</p>
        </div>
        <button type="button" className="pass-dlg-x" aria-label="Fechar" onClick={() => ref.current?.close()}>×</button>
      </header>

      <div className={`pass-stage${cam ? ' live' : ''}${ok ? ' ok' : ''}`}
        {...(!cam && !ok && err ? {
          role: 'button', tabIndex: 0, 'aria-label': 'Tentar abrir a câmara de novo',
          onClick: () => { if (!busyRef.current) { blockedRef.current = false; void startCam(facing); } },
          onKeyDown: (e: React.KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && !busyRef.current) { e.preventDefault(); blockedRef.current = false; void startCam(facing); } },
        } : {})}>
        {cam ? (
          <>
            <video ref={videoRef} playsInline muted className={facing === 'user' ? 'mirror' : undefined} />
            <div className="pass-frame" aria-hidden><i /><i /><i /><i /><span className="pass-laser" /></div>
            {multiCam && !ok ? (
              <button type="button" className="pass-flip" aria-label="Trocar câmara" title="Trocar câmara"
                onClick={() => {
                  const n = facing === 'user' ? 'environment' : 'user';
                  setFacing(n);
                  // Com a lista de câmaras: passa à seguinte (PC com 2 webcams); senão alterna frente/trás.
                  const ids = camsRef.current;
                  if (ids.length > 1) { camIdxRef.current = (camIdxRef.current + 1) % ids.length; void startCam(n, ids[camIdxRef.current]); }
                  else void startCam(n);
                }}>
                <FlipGlyph />
              </button>
            ) : null}
            {torch !== null && !ok ? (
              <button type="button" className={`pass-flip pass-torch${torch ? ' on' : ''}`} aria-label="Luz da câmara" aria-pressed={torch} title="Luz da câmara"
                onClick={() => { const t = streamRef.current?.getVideoTracks()[0]; if (t) void tune(t, { torch: !torch }).then(() => setTorch(!torch)); }}>
                <TorchGlyph />
              </button>
            ) : null}
            <p className="pass-tip" role="status">{ok || busy ? '' : tip}</p>
          </>
        ) : (
          <div className="pass-idle" aria-hidden>
            <svg viewBox="0 0 120 80" width="150"><rect x="6" y="6" width="108" height="68" rx="10" fill="none" stroke="currentColor" strokeWidth="3" /><rect x="18" y="18" width="26" height="26" rx="3" fill="currentColor" opacity=".9" /><g fill="currentColor">{[54, 58, 60, 65, 67, 70, 75, 77, 81, 84, 86, 90, 93, 97, 99].map((x, i) => <rect key={x} x={x} y="20" width={i % 3 ? 1.6 : 3} height="22" />)}</g><rect x="18" y="52" width="60" height="5" rx="2" fill="currentColor" opacity=".45" /><rect x="18" y="61" width="40" height="4" rx="2" fill="currentColor" opacity=".3" /></svg>
          </div>
        )}
        {ok ? <div className="pass-ok" role="status"><span>✓</span>Pass aceite</div> : null}
        {(busy || reading) && !ok ? <div className="pass-busy" role="status">{reading ? 'A ler a imagem…' : 'A verificar…'}</div> : null}
      </div>

      {err ? <div className="pass-err" role="alert">{err}</div> : null}

      <form className="pass-manual" onSubmit={(e) => { e.preventDefault(); void submit(typed); }}>
        <label htmlFor="pass-dlg-input">Leitor de código de barras / código do pass</label>
        <div className="pass-manual-row">
          <input id="pass-dlg-input" ref={inputRef} value={typed} onChange={(e) => setTyped(e.target.value)}
            placeholder="Passe o pass no leitor…" autoComplete="off" autoCapitalize="characters" spellCheck={false} inputMode="text" disabled={busy || ok} />
          <button type="submit" className="pass-btn-sm" disabled={busy || ok || !typed.trim()}>Entrar</button>
        </div>
        <label className="pass-photo">
          <input type="file" accept="image/*" disabled={busy || ok || reading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void fromPhoto(f); }} />
          Ler de uma fotografia do pass
        </label>
      </form>

    </dialog>
  );
}

/** Botão «Entrar com o pass» (o mesmo nos logins e nos ecrãs de bloqueio). */
export function PassButton({ onClick, label = 'Entrar com o pass', disabled }: { onClick(): void; label?: string; disabled?: boolean }) {
  return (
    <div className="pass-alt">
      <div className="pass-or" aria-hidden><span>ou</span></div>
      <button type="button" className="pass-cta" onClick={onClick} disabled={disabled} title="Ler o QR code ou o código de barras do pass">
        <PassGlyph />
        <span>{label}</span>
      </button>
    </div>
  );
}

export function PassGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7.5V6a3 3 0 0 1 3-3h1.5M16.5 3H18a3 3 0 0 1 3 3v1.5M21 16.5V18a3 3 0 0 1-3 3h-1.5M7.5 21H6a3 3 0 0 1-3-3v-1.5" />
      <path d="M7.5 8v8M10.5 8v8M13 8v8M16.5 8v8" />
    </svg>
  );
}
function TorchGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 3 5 13.5h6L10 21l8-10.5h-6L13 3Z" />
    </svg>
  );
}
function FlipGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 7h-3.2l-1.6-2H8.8L7.2 7H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1Z" />
      <path d="M9 13a3 3 0 0 1 5.2-2M15 13a3 3 0 0 1-5.2 2M14.6 9.2v1.9h-1.9M9.4 16.8v-1.9h1.9" />
    </svg>
  );
}
