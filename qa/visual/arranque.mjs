/**
 * ARRANQUE DO KWANZA E DA LOJA — nunca um ecrã branco: com a rede lenta aparece logo o ecrã de arranque;
 * com um ficheiro que a versão nova já apagou, a app recarrega-se sozinha; sem resposta, diz porquê. E no
 * iPhone, quem já adicionou o ícone é avisado antes de criar outro.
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
  const ip = await tel(`Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(IPH)}});`); await ip.s('Emulation.setUserAgentOverride', { userAgent: IPH, platform: 'iPhone' }); await ip.ir(SITE + u); await ip.esperar(aberta, 20_000);
  const botao = `[...document.querySelectorAll('button')].find((b)=>/instalar|baixar/i.test((b.getAttribute('aria-label')||'')+b.textContent)&&b.offsetParent&&!b.closest('dialog'))`;
  await ip.ev(`${botao}.click()`); await ip.esperar(`document.querySelector('.kap-point')`, 4000);
  await ip.ev(`(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'})})()`); await sleep(400);
  await ip.ev(`${botao}.click()`); prova(await ip.esperar(`/dois ícones/.test(document.querySelector('dialog.kap[open]')?.innerText??'')`, 4000) !== null, `${u}: iPhone que já adicionou, avisa antes de criar um 2.º ícone`); await ip.foto(`qa/out/icone${u === '/' ? '-loja' : '-kwanza'}.jpg`);
  await ip.ev(`[...document.querySelectorAll('dialog.kap[open] button')].find(b=>/Não vejo/.test(b.textContent)).click()`); prova(await ip.esperar(`document.querySelector('.kap-point')`, 3000) !== null, `${u}: «Não vejo o ícone» volta a mostrar os passos`); await ip.fechar();
}));
await c.fechar(); console.log(maus ? `${maus} falha(s)` : 'TUDO CERTO'); process.exit(maus ? 1 : 0);
