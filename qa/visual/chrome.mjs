/** Chrome sem janela para os testes visuais: várias páginas ao mesmo tempo, cada uma a trabalhar como se estivesse à frente. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // sem lib.mjs: quem só precisa do Chrome (videoaula) não instala a base de dados

export async function abrirChrome() {
  const exe = process.env.CHROME ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
  // Máquina ocupada ou porta já usada: tenta até 3 vezes, sempre com outra porta e outro perfil.
  let ws, proc, perfil;
  for (let vez = 1; vez <= 3 && !ws; vez++) {
    const porta = 9300 + Math.floor(Math.random() * 4000); perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-')); let caiu = false;
    proc = spawn(exe, ['--headless=new', '--no-sandbox', `--remote-debugging-port=${porta}`, `--user-data-dir=${perfil}`, '--no-first-run', '--disable-extensions', '--lang=pt-PT', '--hide-scrollbars',
      // Computador com rato: sem isto o Chrome sem janela diz que não há rato e o menu lateral nunca aparecia nas fotografias. O modo telemóvel volta a pôr o toque.
      '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', 'about:blank'], { stdio: 'ignore' });
    proc.once('exit', () => { caiu = true; }); proc.once('error', () => { caiu = true; });
    for (let i = 0; i < 100 && !ws && !caiu; i++) { try { ws = (await (await fetch(`http://127.0.0.1:${porta}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(200); } }
    if (!ws) { console.log(`o Chrome não abriu à ${vez}.ª (${caiu ? 'fechou-se' : 'não respondeu em 20 s'})`); proc.kill(); }
  }
  if (!ws) throw new Error('O Chrome não abriu.');
  const so = new WebSocket(ws); await new Promise((r) => so.addEventListener('open', r, { once: true }));
  let id = 0; const pend = new Map(); const ouvir = new Set();
  so.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else for (const h of ouvir) h(m); });
  const mandar = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pend.set(i, r); so.send(JSON.stringify({ id: i, method, params, sessionId })); });

  /** Contexto separado (como uma janela anónima): memória e sessão próprias. */
  const contexto = async () => (await mandar('Target.createBrowserContext')).result.browserContextId;

  /** Página nova. `sessao`/`local`: memória posta antes de a página arrancar. */
  async function pagina({ w, h, movel = false, escuro = false, calmo = true, sessao = {}, local = {}, inicio = '', browserContextId }) {
    const { result: { targetId } } = await mandar('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
    const { result: { sessionId } } = await mandar('Target.attachToTarget', { targetId, flatten: true });
    const erros = [], rede = [];
    const escuta = (m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') erros.push((m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? '').split('\n')[0]);
      if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) rede.push(`${m.params.response.status} ${m.params.response.url.replace(/^https?:\/\/[^/]+/, '')}`.slice(0, 140));
    };
    ouvir.add(escuta);
    const s = (method, params) => mandar(method, params, sessionId);
    await Promise.all(['Runtime', 'Network', 'Page'].map((d) => s(`${d}.enable`, {})));
    await s('Emulation.setFocusEmulationEnabled', { enabled: true });
    const tamanho = (nw, nh, mobile = false) => s('Emulation.setDeviceMetricsOverride', { width: nw, height: nh, deviceScaleFactor: 1, mobile });
    await tamanho(w, h, movel);
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: escuro ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: calmo ? 'reduce' : 'no-preference' }] });
    if (movel) await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const por = (onde, o) => Object.entries(o).map(([k, v]) => `${onde}.setItem(${JSON.stringify(k)},${JSON.stringify(v)});`).join('');
    await s('Page.addScriptToEvaluateOnNewDocument', { source: `try{${por('sessionStorage', sessao)}${por('localStorage', local)}}catch(e){}${inicio}` });
    const ev = async (expression) => { const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); return r.result?.exceptionDetails ? undefined : r.result?.result?.value; };
    return {
      s, ev, tamanho, erros, rede,
      /** Avisa quando o navegador emite este acontecimento nesta página. */
      quando: (metodo, fn) => { const h2 = (m) => { if (m.sessionId === sessionId && m.method === metodo) fn(m.params); }; ouvir.add(h2); return () => ouvir.delete(h2); },
      ir: (url) => s('Page.navigate', { url }),
      /** Espera até a condição ser verdade; devolve os ms que levou, ou null se nunca foi. */
      esperar: async (cond, ms = 10_000, passo = 60) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(`!!(${cond})`)) return Date.now() - t; await sleep(passo); } return null; },
      foto: async (ficheiro) => { const f = await s('Page.captureScreenshot', { format: 'jpeg', quality: 60 }); if (f.result?.data) fs.writeFileSync(ficheiro, Buffer.from(f.result.data, 'base64')); },
      fechar: async () => { ouvir.delete(escuta); await mandar('Target.closeTarget', { targetId }); },
    };
  }
  const fechar = async () => { so.close(); proc.kill(); await sleep(400); try { fs.rmSync(perfil, { recursive: true, force: true }); } catch { /* temporário */ } };
  return { mandar, contexto, pagina, fechar };
}
