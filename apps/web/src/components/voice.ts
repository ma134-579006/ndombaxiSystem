/** Gravação do microfone (push-to-talk) e reprodução de áudio base64. */

/* ────────────────────────────────────────────────────────────────
   SAFARI / iOS: o som (Web Audio, <audio> e a voz do navegador) só pode
   arrancar dentro de um toque/clique do utilizador. Depois de esperar
   pelo servidor já não há «gesto» e o Safari bloqueia — a IA ficava muda
   e a escuta surda (AudioContext suspenso). `unlockAudio()` é chamado no
   próprio clique e deixa um AudioContext e um <audio> desbloqueados, que
   são reutilizados em todas as falas seguintes.
   ──────────────────────────────────────────────────────────────── */
let shared: AudioContext | null = null;
let primedEl: HTMLAudioElement | null = null;

function audioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (shared && shared.state !== 'closed') return shared;
  const C = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  try { shared = new C(); } catch { shared = null; }
  return shared;
}

/** WAV PCM 16-bit mono. */
function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}

function bytesToBase64(u: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}

/** decodeAudioData com callbacks (o Safari antigo não devolve Promise). */
function decode(ctx: AudioContext, ab: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    try {
      const p = ctx.decodeAudioData(ab, resolve, reject) as Promise<AudioBuffer> | undefined;
      p?.catch?.(reject);
    } catch (e) { reject(e); }
  });
}

let silentUri = '';
let speechPrimed = false;
/**
 * Chamar DENTRO do clique/toque (antes de qualquer `await`): desbloqueia o som no Safari/iOS
 * para o resto da conversa. Nos outros navegadores não faz mal nenhum.
 */
export function unlockAudio(): void {
  const ctx = audioCtx();
  if (ctx) {
    try { void ctx.resume(); } catch { /* */ }
    try {
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, 22050);
      s.connect(ctx.destination);
      s.start(0);
    } catch { /* */ }
  }
  try {
    if (!silentUri) silentUri = `data:audio/wav;base64,${bytesToBase64(encodeWav(new Float32Array(800), 8000))}`;
    if (!primedEl) primedEl = new Audio();
    if (primedEl !== current) { primedEl.src = silentUri; void primedEl.play().catch(() => { /* */ }); }
  } catch { /* */ }
  try {
    const ss = window.speechSynthesis;
    if (ss && !speechPrimed && !ss.speaking && !ss.pending) {
      speechPrimed = true;
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      ss.speak(u);
    }
  } catch { /* */ }
}

/**
 * O Safari grava em MP4/AAC, que nem todos os provedores de transcrição aceitam: converte para
 * WAV mono 16 kHz (aceite por todos). WebM/Ogg (Chrome, Firefox, Edge) segue sem mexer.
 */
async function toUpload(blob: Blob): Promise<{ base64: string; mimeType: string }> {
  const type = (blob.type || '').toLowerCase();
  if (!type || /webm|ogg|wav/.test(type)) return { base64: await blobToBase64(blob), mimeType: blob.type || 'audio/webm' };
  const ctx = audioCtx();
  if (ctx) {
    try {
      const buf = await decode(ctx, await blob.arrayBuffer());
      const ch = buf.numberOfChannels;
      const n = buf.length;
      const mono = new Float32Array(n);
      for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / ch; }
      const rate = 16000;
      const ratio = buf.sampleRate / rate;
      const len = Math.max(1, Math.floor(n / ratio));
      const out = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const a = Math.floor(i * ratio);
        const b = Math.min(n, Math.floor((i + 1) * ratio));
        let sum = 0; for (let k = a; k < b; k++) sum += mono[k];
        out[i] = b > a ? sum / (b - a) : mono[Math.min(a, n - 1)];
      }
      return { base64: bytesToBase64(encodeWav(out, rate)), mimeType: 'audio/wav' };
    } catch { /* envia o original */ }
  }
  return { base64: await blobToBase64(blob), mimeType: blob.type };
}

export interface Recorder {
  stop(): Promise<{ base64: string; mimeType: string }>;
  cancel(): void;
}

export function micSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window !== 'undefined' &&
    'MediaRecorder' in window
  );
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);
    };
    r.onerror = () => reject(new Error('read'));
    r.readAsDataURL(blob);
  });
}

/** Porque é que o microfone não ligou (para dizer à pessoa o que fazer). */
export type MicProblem = 'blocked' | 'missing' | 'busy' | 'failed';
export function micProblem(e: unknown): MicProblem {
  const n = (e as { name?: string } | null)?.name ?? '';
  if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'blocked';
  if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return 'missing';
  if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'busy';
  return 'failed';
}

/**
 * Avisa quando o navegador está à espera que a pessoa autorize o microfone. O getUserMedia fica
 * suspenso, sem erro, até alguém responder ao pedido (no Chrome pode ser só um ícone na barra do
 * endereço): sem este aviso parecia que o botão não fazia nada.
 */
async function askMic(audio: MediaTrackConstraints | true, onWaiting?: () => void): Promise<MediaStream> {
  const t = window.setTimeout(() => onWaiting?.(), 450);
  try { return await navigator.mediaDevices.getUserMedia({ audio }); } finally { window.clearTimeout(t); }
}

/** `onLevel` recebe o nível do som (0..1) 10 vezes por segundo, para mostrar que está mesmo a ouvir. */
export async function startRecording(o: { onWaiting?(): void; onLevel?(l: number): void } = {}): Promise<Recorder> {
  const stream = await askMic(true, o.onWaiting);
  let mr: MediaRecorder;
  try { mr = new MediaRecorder(stream); } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; }
  let meter = 0;
  let src: MediaStreamAudioSourceNode | null = null;
  const ctx = o.onLevel ? audioCtx() : null;
  if (ctx) {
    try {
      void ctx.resume();
      src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an); // NÃO liga ao destino → sem eco
      const buf = new Float32Array(an.fftSize);
      meter = window.setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let q = 0; for (let i = 0; i < buf.length; i++) q += buf[i] * buf[i];
        o.onLevel?.(Math.min(1, Math.sqrt(q / buf.length) * 8));
      }, 100);
    } catch { /* sem medidor: grava na mesma */ }
  }
  const chunks: BlobPart[] = [];
  mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  mr.start();
  const cleanup = () => { window.clearInterval(meter); try { src?.disconnect(); } catch { /* */ } stream.getTracks().forEach((t) => t.stop()); };
  return {
    stop: () =>
      new Promise((resolve, reject) => {
        const finish = async () => {
          cleanup();
          try { resolve(await toUpload(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }))); } catch (e) { reject(e); }
        };
        // Microfone desligado a meio: a gravação já parou sozinha — usa o que foi gravado.
        if (mr.state === 'inactive') { void finish(); return; }
        mr.onstop = () => void finish();
        try { mr.stop(); } catch (e) { cleanup(); reject(e); }
      }),
    cancel: () => { try { mr.stop(); } catch { /* ignore */ } cleanup(); },
  };
}

/* ────────────────────────────────────────────────────────────────
   CHAMADA AO VIVO (estilo ChatGPT): escuta contínua com deteção de
   fim de fala (VAD por energia/RMS). Envia automaticamente quando o
   utilizador pára de falar — sem clicar em nada. Supressão de eco e
   de ruído (filtra vozes/sons de fundo) via getUserMedia + um "portão"
   de energia acima do ruído ambiente. Enquanto o assistente fala, a
   escuta fica EM PAUSA (não se ouve a si próprio).
   ──────────────────────────────────────────────────────────────── */
export interface VoiceCall {
  /** Pausa/retoma a escuta (ex.: microfone desligado ou à espera da resposta). */
  setPaused(p: boolean): void;
  /**
   * Interromper enquanto o assistente fala: continua a ouvir com um limiar mais alto (o eco da
   * coluna não conta) e, se a pessoa falar, chama `onBargeIn` e grava o que disse.
   */
  setBargeIn(on: boolean): void;
  stop(): void;
}
export interface VoiceCallHandlers {
  /** Chamado quando o utilizador termina uma fala (áudio pronto a enviar). */
  onUtterance(audio: { base64: string; mimeType: string }): void;
  /** Estado da escuta: 'listening' (à espera) ou 'recording' (a captar fala). */
  onState?(s: 'listening' | 'recording'): void;
  /** Nível de áudio 0..1 (para o visualizador). */
  onLevel?(level: number): void;
  /** A pessoa começou a falar por cima do assistente (deve parar a voz dele). */
  onBargeIn?(): void;
  onError?(e: unknown): void;
  /** O navegador está à espera que a pessoa autorize o microfone. */
  onWaiting?(): void;
}

export async function startVoiceCall(h: VoiceCallHandlers): Promise<VoiceCall> {
  const stream = await askMic({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }, h.onWaiting);
  const ctx = audioCtx();
  if (!ctx) { stream.getTracks().forEach((t) => t.stop()); throw new Error('audio'); }
  try { await ctx.resume(); } catch { /* já ativo */ }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser); // NÃO liga ao destino → sem eco
  const buf = new Float32Array(analyser.fftSize);

  let paused = false;
  let barge = false;
  let state: 'listening' | 'recording' = 'listening';
  let noiseFloor = 0.01;
  let calib = 0;            // ticks de calibração do ruído ambiente
  let loudTicks = 0;        // ticks consecutivos com fala (p/ iniciar)
  let lastLoud = 0;         // último instante com fala (p/ detetar silêncio)
  let recStart = 0;
  let mr: MediaRecorder | null = null;
  let chunks: BlobPart[] = [];

  const TICK = 60;          // ms por amostra
  const START_TICKS = 3;    // ~180ms de fala sustentada p/ iniciar (ignora estalos/vozes curtas)
  const SILENCE_MS = 900;   // silêncio que marca o fim da fala
  const MIN_MS = 350;       // fala mínima válida (filtra ruído curto)
  const MAX_MS = 15000;     // teto por turno

  const rms = (): number => {
    analyser.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  };

  const startRec = () => {
    chunks = [];
    try {
      mr = new MediaRecorder(stream);
      mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      mr.start();
      state = 'recording'; recStart = Date.now(); lastLoud = Date.now();
      h.onState?.('recording');
    } catch (e) { h.onError?.(e); }
  };

  const finishRec = (discard = false) => {
    const dur = Date.now() - recStart;
    const rec = mr; mr = null;
    state = 'listening'; loudTicks = 0; h.onState?.('listening');
    if (!rec) return;
    rec.onstop = async () => {
      if (discard || dur < MIN_MS) return;
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      try { h.onUtterance(await toUpload(blob)); }
      catch (e) { h.onError?.(e); }
    };
    try { rec.stop(); } catch { /* ignore */ }
  };

  const timer = window.setInterval(() => {
    const level = rms();
    h.onLevel?.(Math.min(1, level * 8));
    if (paused) { if (state === 'recording') finishRec(true); return; }

    // calibração do ruído ambiente (primeiros ~12 ticks)
    if (calib < 12) { noiseFloor = noiseFloor * 0.7 + level * 0.3; calib++; return; }
    // A interromper: limiar mais alto e mais tempo de fala, para o eco da coluna não contar.
    const threshold = barge ? Math.max(noiseFloor * 5, 0.04) : Math.max(noiseFloor * 2.5, 0.015);

    if (state === 'listening') {
      if (level > threshold) {
        loudTicks++;
        if (loudTicks >= (barge ? START_TICKS + 3 : START_TICKS)) { if (barge) { barge = false; h.onBargeIn?.(); } startRec(); }
      }
      else { loudTicks = Math.max(0, loudTicks - 1); }
    } else {
      if (level > threshold) lastLoud = Date.now();
      if (Date.now() - lastLoud > SILENCE_MS || Date.now() - recStart > MAX_MS) finishRec(false);
    }
  }, TICK);

  return {
    setBargeIn: (on) => { barge = on; loudTicks = 0; if (on) paused = false; },
    setPaused: (p) => {
      paused = p;
      if (p && state === 'recording') finishRec(true);
      if (!p) { calib = Math.min(calib, 8); loudTicks = 0; } // recalibra um pouco ao retomar
    },
    stop: () => {
      window.clearInterval(timer);
      if (mr) { try { mr.stop(); } catch { /* ignore */ } mr = null; }
      stream.getTracks().forEach((t) => t.stop());
      // O contexto é partilhado (desbloqueado no clique): só se desliga a fonte do microfone.
      try { source.disconnect(); } catch { /* ignore */ }
    },
  };
}

let current: HTMLAudioElement | null = null;
let currentSrc: { stop(): void } | null = null;
/** Termina a fala do <audio> em curso (o elemento é reutilizado: o «pause» já não chega à fala antiga). */
let currentFinish: (() => void) | null = null;
let playSeq = 0;

/** Voz do próprio navegador em português (reserva quando a voz da IA não está disponível). */
function browserSpeak(text: string): Promise<void> {
  return new Promise((resolve) => {
    const ss = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
    if (!ss || !text.trim()) { resolve(); return; }
    // Safari: cancel() seguido de speak() no mesmo instante perde a fala — só cancela se houver algo.
    let cancelled = false;
    try { if (ss.speaking || ss.pending) { ss.cancel(); cancelled = true; } } catch { /* */ }
    const u = new SpeechSynthesisUtterance(text);
    const vs = ss.getVoices();
    u.voice = vs.find((v) => /^pt-(PT|AO)/i.test(v.lang)) ?? vs.find((v) => /^pt/i.test(v.lang)) ?? null;
    u.lang = u.voice?.lang ?? 'pt-PT';
    u.rate = 1.02;
    let over = false;
    const done = () => { if (over) return; over = true; window.clearTimeout(guard); resolve(); };
    u.onend = done; u.onerror = done;
    // Nunca fica preso: ao fim do tempo máximo CALA a voz (senão continuava a falar enquanto a app
    // já ouve — eco e falsas interrupções).
    const guard = window.setTimeout(() => { try { ss.cancel(); } catch { /* */ } done(); }, Math.min(60_000, 4000 + text.length * 90));
    // Depois de um cancel() o Safari precisa de um instante antes do speak() (ex.: a fala muda de desbloqueio).
    const seq = playSeq;
    if (cancelled) window.setTimeout(() => { if (over) return; if (seq !== playSeq) { done(); return; } ss.speak(u); }, 120);
    else ss.speak(u);
  });
}

/** Toca pelo AudioContext desbloqueado. Devolve false se não for possível (usa-se o <audio>). */
async function playViaContext(base64: string, my: number): Promise<boolean> {
  const ctx = shared && shared.state !== 'closed' ? shared : null;
  if (!ctx) return false;
  try { if (ctx.state !== 'running') await ctx.resume(); } catch { /* */ }
  if (ctx.state !== 'running') return false;
  let buf: AudioBuffer;
  try { buf = await decode(ctx, base64ToBuffer(base64)); } catch { return false; }
  if (my !== playSeq) return true;
  let started = false;
  await new Promise<void>((resolve) => {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    let over = false;
    const fin = () => { if (over) return; over = true; window.clearTimeout(guard); if (currentSrc === handle) currentSrc = null; resolve(); };
    const handle = { stop: () => { try { src.stop(); } catch { /* */ } fin(); } };
    currentSrc = handle;
    const guard = window.setTimeout(fin, buf.duration * 1000 + 3000);
    src.onended = fin;
    try { src.start(0); started = true; } catch { fin(); }
  });
  // Não arrancou: segue para o <audio> / voz do navegador em vez de ficar mudo.
  return started;
}

function playViaElement(audio: { base64: string; mimeType?: string | null }, text: string, my: number): Promise<void> {
  return new Promise((resolve) => {
    // Reutiliza o <audio> desbloqueado no clique (o Safari/iOS bloqueia um <audio> novo).
    const a = primedEl ?? new Audio();
    a.onloadedmetadata = null; a.onended = null; a.onerror = null; a.onpause = null;
    a.src = `data:${audio.mimeType || 'audio/mpeg'};base64,${audio.base64}`;
    current = a;
    let over = false;
    const finish = () => { if (over) return; over = true; window.clearTimeout(guard); if (current === a) current = null; if (currentFinish === finish) currentFinish = null; resolve(); };
    currentFinish = finish;
    const fallback = () => {
      if (currentFinish === finish) currentFinish = null;
      if (over) return; over = true; window.clearTimeout(guard); if (current === a) current = null;
      if (my !== playSeq) { resolve(); return; }
      void browserSpeak(text).then(resolve);
    };
    let guard = window.setTimeout(finish, 60_000);
    a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) { window.clearTimeout(guard); guard = window.setTimeout(finish, a.duration * 1000 + 3000); } };
    a.onended = finish;
    a.onerror = fallback;
    a.onpause = () => { if (a.ended || current !== a) finish(); };
    a.play().catch(fallback);
  });
}

/**
 * Fala a resposta e resolve QUANDO ACABA (ou falha/é interrompida) — nunca fica preso em «a falar».
 * Ordem: AudioContext desbloqueado (Safari/iOS) → <audio> → voz do navegador.
 */
export function speakReply(audio: { base64?: string | null; mimeType?: string | null } | null, text: string): Promise<void> {
  stopAudio();
  const my = playSeq;
  if (!audio?.base64) return browserSpeak(text);
  const b64 = audio.base64;
  return (async () => {
    if (await playViaContext(b64, my)) return;
    if (my !== playSeq) return;
    await playViaElement({ base64: b64, mimeType: audio.mimeType }, text, my);
  })();
}

export function playBase64Audio(base64: string, mimeType = 'audio/mpeg'): HTMLAudioElement {
  stopAudio();
  const audio = primedEl ?? new Audio();
  audio.onloadedmetadata = null; audio.onended = null; audio.onerror = null; audio.onpause = null;
  audio.src = `data:${mimeType};base64,${base64}`;
  current = audio;
  void audio.play().catch(() => { /* autoplay bloqueado */ });
  return audio;
}

export function stopAudio(): void {
  playSeq++;
  if (currentSrc) { const s = currentSrc; currentSrc = null; s.stop(); }
  if (current) { const a = current; current = null; try { a.pause(); } catch { /* ignore */ } }
  if (currentFinish) { const f = currentFinish; currentFinish = null; f(); }
  // Safari: cancel() logo seguido de speak() perde a fala — só cancela quando há fala.
  try { const ss = window.speechSynthesis; if (ss && (ss.speaking || ss.pending)) ss.cancel(); } catch { /* sem voz do navegador */ }
}
