/**
 * QA — troca automática da API Render ⇄ Railway (cloudApi.ts em web, pos e store).
 * Simula os servidores (fetch falso) e o relógio, e verifica a escolha em cada cenário:
 *   TS-1  arranque com os dois ativos → Render (preferido)
 *   TS-2  Render suspenso (503 «Service Suspended») → passa para o Railway
 *   TS-3  Railway escolhido fica guardado no aparelho (próximo arranque começa nele)
 *   TS-4  Render volta → regressa ao Render sozinho
 *   TS-5  os dois em baixo → mantém o último (não salta para nada)
 *   TS-6  Render a responder mas sem JSON válido (página de erro 200) → não é aceite
 *   TS-7  Render lento (> 8 s) → conta como em baixo, passa ao Railway
 *   TS-8  os três ficheiros cloudApi.ts (web, pos, store) são iguais
 * Uso: node qa/troca-servidor.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.join(ROOT, 'qa', 'out', 'cloudApi.mjs');
fs.mkdirSync(path.dirname(out), { recursive: true });
const ts = createRequire(path.join(ROOT, 'apps/web/package.json'))('typescript');
fs.writeFileSync(out, ts.transpileModule(fs.readFileSync(path.join(ROOT, 'apps/web/src/cloudApi.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);

let pass = 0, fail = 0;
const check = (id, desc, ok, info = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}${info ? ' — ' + info : ''}`); };

// Ambiente de browser falso: localStorage, window (intervalo manual), fetch controlado.
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
let tick = null;
globalThis.window = { setInterval: (fn) => { tick = fn; return 1; }, addEventListener: () => {} };
const state = {}; // url → 'ok' | 'suspended' | 'down' | 'html' | 'slow'
globalThis.fetch = async (url, opts) => {
  const base = Object.keys(state).find((b) => url.startsWith(b));
  const s = state[base] ?? 'down';
  if (s === 'down') throw new TypeError('Failed to fetch');
  if (s === 'slow') return new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
  if (s === 'suspended') return new Response('<html>Service Suspended</html>', { status: 503 });
  if (s === 'html') return new Response('<html>ok</html>', { status: 200 });
  return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const settle = () => new Promise((r) => setTimeout(r, 50));

const m = await import(pathToFileURL(out).href + '?t=' + Date.now());
const [RENDER, RAILWAY] = m.CLOUD_APIS;

let current = m.rememberedCloudApi();
check('TS-0', 'sem nada guardado, arranca no Render', current === RENDER, current);
state[RENDER] = 'ok'; state[RAILWAY] = 'ok';
m.watchCloudApi(() => current, (next) => { current = next; });
await settle();
check('TS-1', 'os dois ativos → Render', current === RENDER, current);

state[RENDER] = 'suspended';
await tick(); await settle();
check('TS-2', 'Render suspenso (503) → Railway', current === RAILWAY, current);
check('TS-3', 'Railway fica guardado para o próximo arranque', m.rememberedCloudApi() === RAILWAY, store.get('lps.api.cloud'));

state[RENDER] = 'ok';
await tick(); await settle();
check('TS-4', 'Render volta → regressa ao Render', current === RENDER && m.rememberedCloudApi() === RENDER, current);

state[RENDER] = 'down'; state[RAILWAY] = 'down';
await tick(); await settle();
check('TS-5', 'os dois em baixo → mantém o último', current === RENDER, current);

state[RENDER] = 'html'; state[RAILWAY] = 'ok';
await tick(); await settle();
check('TS-6', 'Render com página de erro (200 sem JSON) → Railway', current === RAILWAY, current);

state[RENDER] = 'ok';
await tick(); await settle();
state[RENDER] = 'slow';
const t0 = Date.now();
tick();
await new Promise((r) => setTimeout(r, 9000)); // tempo-limite de 8 s por servidor
check('TS-7', 'Render lento (> 8 s) → Railway', current === RAILWAY, `${current} em ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const files = ['web', 'pos', 'store'].map((a) => fs.readFileSync(path.join(ROOT, `apps/${a}/src/cloudApi.ts`), 'utf8'));
check('TS-8', 'cloudApi.ts igual em web, pos e store', files.every((f) => f === files[0]));

console.log(`\n${pass}/${pass + fail} passaram; ${fail} falharam`);
process.exit(fail ? 1 : 0);
