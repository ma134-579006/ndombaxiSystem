/**
 * GPS na app Windows — pelo SERVIÇO DE LOCALIZAÇÃO DO PRÓPRIO WINDOWS.
 *
 * O Electron, no Windows, não usa a localização do sistema: o Chromium pede a posição a um
 * serviço da Google que exige uma chave de API, e sem ela `navigator.geolocation` falha sempre.
 * Aqui pede-se a posição ao Windows (System.Device.Location.GeoCoordinateWatcher do .NET, que
 * existe do Windows 7 ao 11 e usa GPS, Wi-Fi ou rede, conforme o aparelho), sem chaves.
 *
 * Um único processo PowerShell fica a vigiar a posição enquanto alguém a usa e escreve uma linha
 * JSON sempre que muda; a app responde logo com a última posição. Ao fim de 2 minutos sem pedidos
 * o processo termina (não gasta bateria nem CPU sem necessidade).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface GeoFix { lat: number; lon: number; acc: number; alt: number | null; ts: number }
export type GeoResult = { ok: true; fix: GeoFix } | { ok: false; code: 1 | 2 | 3; message: string };

// Script do vigia: escreve {permission,status,fix?} sempre que algo muda (no máximo 2x/s).
const SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Device
  $w = New-Object System.Device.Location.GeoCoordinateWatcher([System.Device.Location.GeoPositionAccuracy]::High)
  $w.MovementThreshold = 1
  $null = $w.TryStart($false, [TimeSpan]::FromMilliseconds(1500))
  $last = ''
  while ($true) {
    $p = $w.Position; $l = $p.Location
    $o = [ordered]@{ permission = "$($w.Permission)"; status = "$($w.Status)" }
    if (-not $l.IsUnknown) {
      $o.lat = $l.Latitude; $o.lon = $l.Longitude; $o.acc = $l.HorizontalAccuracy
      if (-not [double]::IsNaN($l.Altitude)) { $o.alt = $l.Altitude }
      $o.ts = [int64](($p.Timestamp.UtcDateTime - [datetime]'1970-01-01').TotalMilliseconds)
    }
    $j = $o | ConvertTo-Json -Compress
    if ($j -ne $last) { [Console]::Out.WriteLine($j); [Console]::Out.Flush(); $last = $j }
    Start-Sleep -Milliseconds 500
  }
} catch {
  [Console]::Out.WriteLine((@{ error = $_.Exception.Message } | ConvertTo-Json -Compress)); [Console]::Out.Flush()
}
`;

const IDLE_MS = 2 * 60_000;
const DENIED_MSG = 'A localização do Windows está desligada para esta app. Ative em Definições → Privacidade → Localização (incluindo «Permitir que as aplicações de ambiente de trabalho acedam à sua localização»).';

let proc: ChildProcessWithoutNullStreams | null = null;
let last: GeoFix | null = null;
let permission = 'Unknown';
let status = 'NoData';
let failure: string | null = null;
let lastUse = 0;
let idleTimer: NodeJS.Timeout | null = null;
const waiters = new Set<() => void>();

function stop(): void {
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  if (proc) { try { proc.kill(); } catch { /* */ } proc = null; }
}

function ensure(log: (m: string) => void): void {
  if (proc || process.platform !== 'win32') return;
  // Vigia novo = estado novo (ex.: a pessoa acabou de ligar a localização do Windows).
  failure = null;
  permission = 'Unknown';
  status = 'NoData';
  // -EncodedCommand (UTF-16LE em base64): sem problemas de aspas nem de política de scripts.
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  const p = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
  proc = p;
  createInterface({ input: p.stdout }).on('line', (line) => {
    try {
      const o = JSON.parse(line) as { permission?: string; status?: string; lat?: number; lon?: number; acc?: number; alt?: number; ts?: number; error?: string };
      if (o.error) { failure = o.error; log(`localização do Windows indisponível: ${o.error}`); }
      if (o.permission) permission = o.permission;
      if (o.status) status = o.status;
      if (typeof o.lat === 'number' && typeof o.lon === 'number') {
        last = { lat: o.lat, lon: o.lon, acc: Math.max(1, Number(o.acc) || 0), alt: typeof o.alt === 'number' ? o.alt : null, ts: Number(o.ts) || Date.now() };
      }
    } catch { /* linha incompleta */ }
    waiters.forEach((w) => w());
  });
  p.on('error', (e) => {
    failure = e.message;
    log(`localização do Windows: ${e.message}`);
    if (proc === p) proc = null; // o próximo pedido volta a tentar arrancar o vigia
    waiters.forEach((w) => w());
  });
  p.on('exit', () => { if (proc === p) proc = null; waiters.forEach((w) => w()); });
  if (!idleTimer) idleTimer = setInterval(() => { if (Date.now() - lastUse > IDLE_MS) stop(); }, 30_000);
}

/** Posição atual. `maxAgeMs` aceita uma leitura recente; `timeoutMs` é o tempo máximo de espera. */
export function getWindowsPosition(opts: { maxAgeMs?: number; timeoutMs?: number }, log: (m: string) => void): Promise<GeoResult> {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, code: 2, message: 'Localização indisponível neste sistema.' });
  lastUse = Date.now();
  ensure(log);
  const maxAge = Math.max(0, Math.min(Number(opts.maxAgeMs) || 0, 10 * 60_000));
  const timeout = Math.max(1000, Math.min(Number(opts.timeoutMs) || 20_000, 60_000));
  const started = Date.now();
  const answer = (): GeoResult | null => {
    if (permission === 'Denied') return { ok: false, code: 1, message: DENIED_MSG };
    // Com o vigia ligado e pronto, a última posição É a atual (parado, o Windows não muda a hora dela).
    if (last && proc && status === 'Ready') return { ok: true, fix: last };
    // Leitura recente (ou qualquer leitura já tida desde que o pedido começou).
    if (last && (Date.now() - last.ts <= Math.max(maxAge, 1500) || last.ts >= started - 1500)) return { ok: true, fix: last };
    if (failure && !proc) return { ok: false, code: 2, message: 'Não foi possível ler a localização do Windows.' };
    return null;
  };
  const now = answer();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (r: GeoResult) => { clearTimeout(t); waiters.delete(check); resolve(r); };
    const check = () => { const r = answer(); if (r) done(r); };
    // No fim do tempo só serve uma posição dentro da idade aceite (maximumAge).
    const t = setTimeout(() => done(last && maxAge > 0 && Date.now() - last.ts <= maxAge
      ? { ok: true, fix: last }
      : { ok: false, code: 3, message: status === 'Disabled' ? DENIED_MSG : 'O Windows ainda não tem a localização. Tente de novo.' }), timeout);
    waiters.add(check);
  });
}

export function stopWindowsPosition(): void { stop(); }

/** Windows 7/8: abre «Localização e outros sensores» no Painel de Controlo (não há ms-settings:). */
export function openWindows7LocationSettings(): void {
  try { spawn('control.exe', ['/name', 'Microsoft.LocationAndOtherSensors'], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); } catch { /* */ }
}
