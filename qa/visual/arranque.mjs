/**
 * ARRANQUE DO KWANZA E DA LOJA — nunca um ecrã branco: com a rede lenta aparece logo o ecrã de arranque;
 * com um ficheiro que a versão nova já apagou, a app recarrega-se sozinha; sem resposta, diz porquê. E no
 * iPhone, o botão «Instalar» mostra sempre os passos.
 * Uso: node qa/visual/arranque.mjs [site]
 */
import { sleep } from '../lib.mjs';
import { abrirChrome } from './chrome.mjs';
const SITE = process.argv[2] ?? 'http://localhost:5175'; let maus = 0; const c = await abrirChrome();
const prova = (ok, t, x = '') => { if (!ok) maus++; console.log(`${ok ? 'PASS ' : 'FAIL '} ${t}${x !== '' ? ` — ${x}` : ''}`); };
const IPH = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const tel = async (inicio = '') => c.pagina({ w: 390, h: 844, movel: true, inicio, browserContextId: await c.contexto() });
const aberta = `!document.querySelector('[data-arranque]')&&document.querySelector('#root')?.innerText.trim().length>40`;
await Promise.all(['/kwanza', '/'].map(async (u) => {
  const lenta = await tel(); await lenta.s('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 400 * 128, uploadThroughput: 200 * 128 });
  await lenta.ir(SITE + u); const t = await lenta.esperar(`/A abrir/.test(document.body?.innerText??'')&&getComputedStyle(document.querySelector('.arr')).position==='fixed'`, 15_000);
  prova(t !== null && t < 3500, `${u}: rede 3G lenta, aparece logo o ecrã de arranque`, `${t} ms`); prova(await lenta.esperar(aberta, 40_000) !== null, `${u}: e depois abre`); await lenta.fechar();
  const velha = await tel(); let falhas = 0; await velha.s('Fetch.enable', { patterns: [{ urlPattern: '*/assets/index-*.js' }] });
  velha.quando('Fetch.requestPaused', (e) => { const mau = falhas++ < 1; void velha.s(mau ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', mau ? { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }], body: Buffer.from('<!doctype html>').toString('base64') } : { requestId: e.requestId }); });
  await velha.ir(SITE + u); prova(await velha.esperar(aberta, 20_000) !== null && falhas >= 2, `${u}: ficheiro da versão antiga já apagado, recupera sozinha`, `${falhas} tentativas`);
  await sleep(1200); prova(!/_r=/.test(await velha.ev('location.search')), `${u}: o endereço fica limpo`); await velha.fechar();
  const morta = await tel(); await morta.s('Network.setBlockedURLs', { urls: ['*/assets/index-*.js'] }); await morta.ir(SITE + u);
  prova(await morta.esperar(`/Não foi possível abrir/.test(document.body?.innerText??'')&&!!document.querySelector('[data-arranque] button')`, 20_000) !== null, `${u}: sem resposta, explica e dá um botão`);
  await morta.foto(`qa/out/arranque${u === '/' ? '-loja' : '-kwanza'}.jpg`); await morta.fechar();
  // Rede que cai logo a seguir à página: nem o arranque.js chega. O aviso e o botão são só CSS.
  const nua = await tel(); await nua.s('Network.setBlockedURLs', { urls: ['*/arranque.js', '*/assets/*', '*.png*', '*/fonts/*'] }); await nua.ir(SITE + u); await sleep(500);
  prova(await nua.ev(`getComputedStyle(document.querySelector('.arr-l')).visibility`) === 'hidden', `${u}: o aviso não aparece logo`);
  prova(await nua.esperar(`(()=>{const l=document.querySelector('.arr-l'),b=l.querySelector('a').getBoundingClientRect(),r=document.querySelector('.arr-r').getBoundingClientRect();return getComputedStyle(l).visibility==='visible'&&b.height>=44&&b.bottom<innerHeight&&l.getBoundingClientRect().top>=r.bottom-1})()`, 34_000) !== null, `${u}: sem nenhum ficheiro, o botão aparece na mesma`);
  await nua.foto(`qa/out/sem-ficheiros${u === '/' ? '-loja' : '-kwanza'}.jpg`); await nua.s('Network.setBlockedURLs', { urls: [] }); await nua.ev(`document.querySelector('.arr-l a').click()`);
  prova(await nua.esperar(aberta, 25_000) !== null, `${u}: e o botão abre a app quando a rede volta`); await nua.fechar();
  const ip = await tel(`Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(IPH)}});`); await ip.s('Emulation.setUserAgentOverride', { userAgent: IPH, platform: 'iPhone', acceptLanguage: u === '/' ? 'en-GB' : 'pt-PT' }); await ip.ir(SITE + u); await ip.esperar(aberta, 20_000);
  const botao = `[...document.querySelectorAll('button')].find((b)=>/instalar|baixar/i.test((b.getAttribute('aria-label')||'')+b.textContent)&&b.offsetParent&&!b.closest('dialog'))`;
  const abre = await ip.esperar(`(()=>{const l=document.querySelector('link[rel="apple-touch-startup-image"]');if(!l)return 0;const i=window.__i||(window.__i=Object.assign(new Image(),{src:l.href}));return i.naturalWidth===Math.round(screen.width*devicePixelRatio)&&i.naturalHeight===Math.round(screen.height*devicePixelRatio)})()`, 8000);
  prova(abre !== null, `${u}: iPhone, a imagem de abertura tem o tamanho exato do ecrã`);
  await ip.ev(`${botao}.click()`); await ip.esperar(`document.querySelector('.kap-point')`, 4000);
  const passos = await ip.ev(`document.querySelector('.kap-point')?.innerText??''`); const nomes = u === '/' ? ['Share', 'More', 'View More', 'Add to Home Screen', 'Open as Web App'] : ['Partilhar', 'Mais', 'Ver mais', 'Adicionar ao ecrã principal', 'Abrir como aplicação web'];
  prova(nomes.every((n) => passos.includes(n)), `${u}: iPhone em ${u === '/' ? 'inglês' : 'português'}, o guia usa os nomes que lá aparecem`, nomes.filter((n) => !passos.includes(n)).join(', ')); await ip.foto(`qa/out/guia${u === '/' ? '-loja-en' : '-kwanza-pt'}.jpg`);
  await ip.ev(`(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'})})()`); await sleep(400);
  // Saiu da página com os passos à vista e voltou: os passos continuam lá e, ao tocar outra vez, aparecem SEMPRE.
  prova(await ip.ev(`!!document.querySelector('.kap-point')`), `${u}: ao voltar à página os passos continuam à vista`);
  await ip.ev(`document.querySelector('.kap-point-card').click()`); prova(await ip.ev(`!!document.querySelector('.kap-point')`), `${u}: tocar no cartão não o fecha`);
  await ip.ev(`document.querySelector('.kap-point-x').click()`); await sleep(200); prova(!(await ip.ev(`!!document.querySelector('.kap-point')`)), `${u}: «Fechar» fecha`);
  await ip.ev(`localStorage.setItem('lps.icone.kwanza','1');localStorage.setItem('lps.icone.loja','1')`); await ip.ev(`${botao}.click()`);
  prova(await ip.esperar(`document.querySelector('.kap-point')`, 4000) !== null && !(await ip.ev(`!!document.querySelector('dialog.kap[open]')`)), `${u}: tocar outra vez em Instalar mostra sempre os passos`); await ip.fechar();
}));
/* iOS 27: o «···» deixou de existir; o Partilhar está no menu da página, à ESQUERDA do endereço (support.apple.com, 27.0). */
{ const UA27 = IPH.replace('Version/26.0', 'Version/27.1'); const p = await tel(`Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(UA27)}});`); await p.s('Emulation.setUserAgentOverride', { userAgent: UA27, platform: 'iPhone', acceptLanguage: 'pt-PT' }); await p.ir(SITE + '/kwanza'); await p.esperar(aberta, 20_000);
  await p.ev(`[...document.querySelectorAll('button')].find((b)=>/instalar/i.test((b.getAttribute('aria-label')||'')+b.textContent)&&b.offsetParent&&!b.closest('dialog')).click()`); await p.esperar(`document.querySelector('.kap-point')`, 4000);
  const r = await p.ev(`(()=>{const a=document.querySelector('.kap-point-arrow').getBoundingClientRect();return {t:document.querySelector('.kap-point-card').innerText,x:(a.left+a.width/2)/innerWidth}})()`);
  prova(/esquerda do endereço/.test(r.t) && /Menu Página/.test(r.t) && !/último botão/.test(r.t), 'iOS 27: o guia manda para o menu da página'); prova(Math.abs(r.x - 0.29) < 0.02, 'iOS 27: a seta aponta à esquerda do endereço', `${Math.round(r.x * 100)} % da largura`); await p.foto('qa/out/guia-ios27.jpg'); await p.fechar(); }
await c.fechar(); console.log(maus ? `${maus} falha(s)` : 'TUDO CERTO'); process.exit(maus ? 1 : 0);
