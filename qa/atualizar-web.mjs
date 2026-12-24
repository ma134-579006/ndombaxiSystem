/**
 * AS APPS DO NAVEGADOR ATUALIZAM-SE SOZINHAS — LPS Kwanza e Loja online, em motores verdadeiros antigos e atuais, na janela de
 * aplicação do Chrome (`--app`) e na app mesmo INSTALADA pelo Chrome. Publica-se uma versão nova com a app aberta e confirma-se:
 * a ser usada não pisca · minimizada ou parada fica na versão nova sem ninguém tocar · quem está a escrever não perde nada ·
 * sem internet não fica em branco · um servidor avariado não a põe a recarregar em ciclo · ao abrir vem logo a nova.
 * O relógio da página anda 30 vezes mais depressa (10 minutos parados = 20 s).
 *
 * Uso: node qa/atualizar-web.mjs <pasta do site> <cdp|app|instalada|webkit|firefox> [executável] [rótulo] [pasta do playwright-core]
 */
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import { createRequire } from 'node:module'; import os from 'node:os'; import path from 'node:path';
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const K = 30, NOVA = 'NovaVers4o', SEM = process.env.SEM ?? ''; // SEM: ver safari-antigo/provar.mjs

/** O servidor: a mesma loja em duas versões. `s.versao`: 'A', 'B', 'ciclo' (anuncia sempre outra e nunca a entrega) ou 'fora' (sem rede). */
export async function servidor(pasta, porta = 5176) {
  const s = { versao: 'A', abertas: 0, porta }; const html = fs.readFileSync(path.join(pasta, 'index.html'), 'utf8'); const velha = /assets\/index-([\w-]+)\.js/.exec(html)[1]; let n = 0;
  const TIPO = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
  // O relógio acelerado e o botão de «esconder a app» entram antes de tudo, em todos os motores (os antigos não deixam injetar código).
  const antes = (v) => `<script>window.__real=${s.real ? 1 : 0};window.__versao=${JSON.stringify(v)};(function(){var K=${K},D=Date.now,t0=D(),T=window.setTimeout,I=window.setInterval;Date.now=function(){return t0+(D()-t0)*K};window.setTimeout=function(f,m){return T(f,(m||0)/K)};window.setInterval=function(f,m){return I(f,Math.max(20,(m||0)/K))};
    var o=sessionStorage.getItem('__o')==='1';if(!window.__real){Object.defineProperty(document,'visibilityState',{configurable:true,get:function(){return o?'hidden':'visible'}});Object.defineProperty(document,'hidden',{configurable:true,get:function(){return o}})}
    window.__esconder=function(v){o=v;document.dispatchEvent(new Event('visibilitychange'))}})()</script>`;
  const troca = (t) => (s.versao === 'B' ? t.split(velha).join(NOVA) : s.versao === 'ciclo' ? t.replace(new RegExp(`assets/index-${velha}\\.js`), `assets/index-ciclo${++n}.js`) : t);
  const srv = http.createServer((q, r) => {
    if (s.versao === 'fora') { q.socket.destroy(); return; }
    if (SEM && new RegExp(`\\.(${SEM})$`).test(q.url.split('?')[0])) { r.writeHead(404); r.end(); return; }
    let u = decodeURIComponent(new URL(q.url, 'http://x').pathname); const real = q.headers['sec-fetch-dest'] === 'document' || /text\/html/.test(q.headers.accept ?? '');
    if (/^\/assets\/index-/.test(u) && u.endsWith('.js')) { const pedida = /index-([\w-]+)\.js/.exec(u)[1]; if (pedida !== velha && pedida !== NOVA && !/^ciclo/.test(pedida)) { /* outro ficheiro index-… da própria loja */ } else if ((s.versao === 'A' && pedida !== velha) || (s.versao === 'B' && pedida !== NOVA)) { r.writeHead(404, { 'content-type': 'text/html' }); r.end('não existe'); return; } else u = `/assets/index-${velha}.js`; }
    let f = path.join(pasta, u); if (!f.startsWith(path.resolve(pasta)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = [`${f}.html`, path.join(f, 'index.html')].find((x) => fs.existsSync(x) && fs.statSync(x).isFile()) ?? path.join(pasta, 'index.html');
    const e = path.extname(f), h = { 'content-type': TIPO[e] ?? 'application/octet-stream', 'cache-control': u.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate' };
    if (q.method === 'HEAD') { r.writeHead(200, h); r.end(); return; }
    if (e === '.html' || e === '.js' || e === '.css') { let t = troca(fs.readFileSync(f, 'utf8')); if (e === '.html') { if (real && !/[?&]_v=/.test(q.url)) s.abertas++; t = t.replace(/<meta[^>]+Content-Security-Policy[^>]*>/i, '').replace(/<head[^>]*>/i, (m) => m + antes(s.versao === 'B' ? 'B' : 'A')); } r.writeHead(200, h); r.end(t); return; }
    r.writeHead(200, h); fs.createReadStream(f).pipe(r);
  });
  await new Promise((ok) => srv.listen(porta, '127.0.0.1', ok)); s.url = `http://localhost:${porta}`; s.fechar = () => srv.close(); return s;
}

/** As provas, iguais para todos os motores. `p`: { ir(url), ev(js), esconder(sim), mostrar() } */
export async function provas(p, s, caminho, prova, { real = false } = {}) {
  const v = () => p.ev('window.__versao||""').catch(() => ''); const ate = async (x, seg) => { for (const f = Date.now() + seg * 1000; Date.now() < f;) { if (await v() === x) return true; await wait(150); } return false; };
  const pronta = async () => { for (let i = 0; i < 100; i++) { if (await p.ev('document.readyState==="complete"&&document.body&&document.body.innerText.length>40').catch(() => false)) return true; await wait(200); } return false; };
  const esconder = p.esconder ?? (() => p.ev('window.__esconder(true);0').catch(() => undefined)); const mostrar = p.mostrar ?? (() => p.ev('window.__esconder(false);0').catch(() => undefined));
  s.versao = 'A'; await p.ir(s.url + caminho); prova(await pronta() && await v() === 'A', 'abre na versão publicada');
  s.versao = 'B'; const ab = s.abertas; for (let i = 0; i < 12; i++) { await p.ev('window.dispatchEvent(new Event("pointerdown"));0').catch(() => undefined); await wait(300); }
  prova(await v() === 'A' && s.abertas === ab, 'saiu versão nova com a app a ser usada: não pisca nem interrompe');
  await esconder(); prova(await ate('B', 12), 'sai-se da app (minimizada ou outra à frente): fica logo na versão nova, sozinha'); await mostrar(); prova(await pronta(), 'e ao voltar está tudo no ecrã');
  if (real) return;
  // Parada, à vista: 10 minutos sem ninguém mexer.
  s.versao = 'A'; await p.ir(s.url + caminho); await pronta(); s.versao = 'B'; const t0 = Date.now(); const ok = await ate('B', 40); const min = ((Date.now() - t0) * K) / 60_000; prova(ok && min > 9, `ligada e parada à vista: atualiza-se sozinha ao fim de ${min.toFixed(0)} minutos sem uso`);
  // A escrever.
  s.versao = 'A'; await p.ir(s.url + caminho); await pronta();
  await p.ev('(function(){var i=document.createElement("input");i.id="__c";document.body.appendChild(i);i.focus();i.value="REF 923 000";return 0})()'); s.versao = 'B'; await wait(2500); await esconder(); await wait(2500);
  prova(await v() === 'A' && await p.ev('document.getElementById("__c")&&document.getElementById("__c").value') === 'REF 923 000', 'a meio de escrever, foi a outra app copiar um número: não perde o que escreveu');
  await mostrar(); await p.ev('document.getElementById("__c").value="";document.getElementById("__c").blur();0'); await esconder(); prova(await ate('B', 12), 'acabou de escrever: na próxima vez que sai, atualiza');
  // Sem internet.
  s.versao = 'A'; await p.ir(s.url + caminho); await pronta(); s.versao = 'B'; await wait(2500); s.versao = 'fora'; await esconder(); await wait(3000); await mostrar();
  prova(await v() === 'A' && await p.ev('document.body.innerText.length>40'), 'a internet caiu nesse momento: a app continua no ecrã'); s.versao = 'B'; await wait(2500); await esconder(); prova(await ate('B', 12), 'a internet voltou: atualiza-se');
  // Servidor avariado: anuncia sempre outra versão e nunca a entrega.
  s.versao = 'A'; await p.ir(s.url + caminho); await pronta(); s.versao = 'ciclo'; await p.ev('sessionStorage.setItem("__o","1");0'); s.abertas = 0; await esconder(); await wait(8000);
  prova(s.abertas <= 14, `servidor avariado: não recarrega em ciclo (${s.abertas} vezes em 4 minutos)`); await p.ev('sessionStorage.removeItem("__o");0').catch(() => undefined);
  s.versao = 'B'; await p.ir(s.url + caminho); prova(await ate('B', 15) && await pronta(), 'fechar e abrir a app: vem logo a versão nova');
}

/** Chrome/Chromium de qualquer idade pelo protocolo de depuração: página normal, janela de aplicação ou app instalada. */
async function cdp(exe, modo, url) {
  const porta = 9400 + Math.floor(Math.random() * 3000), perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'atual-'));
  const c = spawn(exe, [...(modo === 'cdp' ? ['--headless', '--disable-gpu'] : []), '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--window-size=900,900', `--remote-debugging-port=${porta}`, '--remote-allow-origins=*', '--enable-features=WebAppInstallation', '--enable-devtools-pwa-handler', `--user-data-dir=${perfil}`, ...(modo === 'app' ? [`--app=${url}`] : ['about:blank'])], { stdio: 'ignore' });
  const json = async (x) => (await fetch(`http://127.0.0.1:${porta}/json${x}`)).json(); let lista = [];
  for (let i = 0; i < 120 && !lista.some?.((x) => x.type === 'page'); i++) { await wait(250); lista = await json('').catch(() => []); }
  const liga = async (ws) => { const so = new WebSocket(ws); await new Promise((r, j) => { so.onopen = r; so.onerror = () => j(new Error('sem ligação ao navegador')); }); let id = 0; const pend = new Map(); so.onmessage = (m) => { const d = JSON.parse(m.data); pend.get(d.id)?.(d); pend.delete(d.id); }; return (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); so.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) r({ error: { message: 'tempo' } }); }, 15_000); }); };
  const nav = await json('/version'); let pagina = lista.find((x) => x.type === 'page'), extra = '';
  if (modo === 'instalada') {
    const b = await liga(nav.webSocketDebuggerUrl); const g = await liga(pagina.webSocketDebuggerUrl); await g('Page.navigate', { url }); await wait(5000);
    const man = (await g('Page.getAppManifest')).result; const manifestId = (await g('Page.getAppId')).result?.appId ?? new URL(JSON.parse(man.data).id ?? '/', url).href;
    const i = await b('PWA.install', { manifestId, installUrlOrBundleUrl: url }); if (i.error) throw new Error(`não instalou: ${i.error.message}`);
    // Como quem escolhe «Instalar»: abre em janela própria. O alvo que o Chrome devolve é o separador; a página é a que apareceu agora.
    await b('PWA.changeAppUserSettings', { manifestId, displayMode: 'standalone' }); const havia = new Set((await json('')).map((x) => x.id));
    const l = await b('PWA.launch', { manifestId }); if (l.error) throw new Error(`não abriu: ${l.error.message}`); let nova;
    for (let i = 0; i < 40 && !nova; i++) { await wait(250); nova = (await json('')).find((x) => x.type === 'page' && !havia.has(x.id) && x.url.startsWith(new URL(url).origin)); }
    if (!nova) throw new Error('a app instalada não abriu'); await wait(2000); await g('Page.close').catch(() => undefined); pagina = nova; extra = `${manifestId}`;
  }
  const m = await liga(pagina.webSocketDebuggerUrl); await m('Page.enable');
  const ev = async (js) => { const r = await m('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true }); if (r.error || r.result?.exceptionDetails) throw new Error(r.error?.message ?? 'erro na página'); return r.result.result.value; };
  const janela = async (windowState) => { const w = await m('Browser.getWindowForTarget'); await m('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { windowState } }); };
  return { ir: async (u) => { await m('Page.navigate', { url: u }); await wait(400); }, ev, versao: nav.Browser, extra, fechar: () => c.kill(), ...(modo === 'cdp' ? {} : { janela }) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))) {
  const [PASTA, MODO = 'cdp', EXE = '', ROTULO = MODO, PW = ''] = process.argv.slice(2); let maus = 0; const linhas = [];
  const prova = (t0) => (ok, t) => { if (!ok) maus++; const l = `${ok ? 'OK  ' : 'ERRO'} ${ROTULO} · ${t0}: ${t}`; linhas.push(l); console.log(l); };
  const apps = [['Kwanza', '/kwanza', 5176], ['Loja', '/', 5177]];
  try {
    if (['webkit', 'firefox'].includes(MODO)) {
      const pw = createRequire(path.join(PW, 'package.json'))('playwright-core'); const b = await pw[MODO].launch(EXE ? { executablePath: EXE } : {});
      await Promise.all(apps.map(async ([n, c, porta]) => { const s = await servidor(path.resolve(PASTA), porta); const x = await b.newContext({ viewport: { width: 390, height: 800 } }); await x.route(/onrender\.com|railway\.app|lpsvendas\.com|googleapis|gstatic|:3901/, (r) => r.abort()); const g = await x.newPage();
        await provas({ ir: (u) => g.goto(u, { waitUntil: 'load' }).catch(() => undefined), ev: (js) => g.evaluate(js) }, s, c, prova(n)); s.fechar(); }));
      await b.close();
    } else for (const [n, c, porta] of apps) {
      const s = await servidor(path.resolve(PASTA), porta); s.real = MODO !== 'cdp'; const g = await cdp(EXE, MODO, s.url + c); console.log(`     ${g.versao} ${g.extra}`);
      if (MODO === 'cdp') await provas(g, s, c, prova(n));
      else {
        const modo = await g.ev(`['fullscreen','standalone','minimal-ui','browser'].find(function(m){return matchMedia('(display-mode: '+m+')').matches})`);
        prova(n)(MODO === 'app' || modo !== 'browser', `abre como aplicação, sem barra do navegador (${modo})`);
        // Janela verdadeira: minimiza-se mesmo; a página é que diz se ficou escondida.
        await provas({ ...g, ir: async (u) => { if ((await g.ev('location.href')) !== u) await g.ir(u); else await g.ev('location.reload();0').catch(() => undefined); await wait(1500); }, esconder: () => g.janela('minimized'), mostrar: () => g.janela('normal') }, s, c, prova(n), { real: true });
      }
      g.fechar(); s.fechar(); await wait(800);
    }
  } catch (e) { maus++; linhas.push(`ERRO ${ROTULO} · ${String(e?.stack || e).slice(0, 400)}`); console.log(linhas[linhas.length - 1]); }
  fs.mkdirSync('qa/out/atualizar', { recursive: true }); linhas.push(maus ? `${maus} falha(s) de ${linhas.length}` : `TUDO CERTO (${linhas.length})`); console.log(linhas[linhas.length - 1]);
  fs.writeFileSync(`qa/out/atualizar/${ROTULO.replace(/\s+/g, '_')}.txt`, linhas.join('\n')); process.exit(maus ? 1 : 0);
}
