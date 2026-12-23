/**
 * ENTALHE DO iPHONE: na app instalada (iPhone 12 Pro: 47 px em cima, 34 px em baixo) nenhum botão pode ficar debaixo da
 * barra das horas nem da risca de baixo, em nenhuma janela, gaveta ou aviso. Abre as janelas verdadeiras que não precisam
 * de dados e monta as outras com as mesmas classes e o CSS publicado.
 * Uso: node qa/visual/entalhe.mjs [site]
 */
import fs from 'node:fs'; import { abrirChrome } from './chrome.mjs';
const SITE = (process.argv[2] ?? 'http://localhost:4173').replace(/\/$/, ''); const CIMA = 47, BAIXO = 34, W = 390, H = 844; let mal = 0; const prova = (ok, t) => { console.log(`${ok ? 'PASS' : 'FALHOU'} ${t}`); if (!ok) mal++; }; fs.mkdirSync('qa/out', { recursive: true });
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1'; const X = '<button aria-label="Fechar">×</button>', ALTO = '<p style="height:1400px">conteúdo comprido</p>';
// [nome, área, HTML com as mesmas classes da janela]
const JANELAS = [
  ['ver produto', 'kwanza', `<div class="kk-modal-bg"><div class="kk-qv"><button class="kk-x">×</button>${ALTO}</div></div>`], ['janela da montra', 'kwanza', `<div class="kw-modal-bg"><div class="kw-modal"><button class="kw-modal-x">×</button>${ALTO}</div></div>`],
  ['gaveta do menu', 'kwanza', `<div class="kk-drawer left"><div class="kk-drawer-h"><b>Menu</b><button class="kk-x" style="position:static">×</button></div>${ALTO.replace('1400', '300')}<button style="margin-top:auto">Sair</button></div>`], ['gaveta do carrinho', 'kwanza', `<aside class="kk-drawer right kk-cartdrawer"><div class="kk-drawer-h"><b>Carrinho</b><button class="kk-x" style="position:static">×</button></div><div style="flex:1"></div><button>Finalizar</button></aside>`],
  ['filtros', 'kwanza', `<div class="kw-filters open"><div class="kw-filters-head"><b>Filtros</b>${X}</div></div>`], ['menu do associado', 'kwanza', `<div class="kw-affdrawer"><div class="kw-affdrawer-h"><b>Menu</b>${X}</div></div>`], ['publicar', 'kwanza', `<div class="kw-post"><div class="kw-post-h"><b>Publicar</b>${X}</div>${ALTO}</div>`],
  ['notificações', 'kwanza', `<div style="position:relative"><div class="kw-nb-pop kw-pop">${X}</div></div>`], ['aviso', 'kwanza', `<div class="kw-toast"><span>Guardado</span>${X}</div>`], ['pesquisa por foto', 'kwanza', `<div class="kv-lens-busy"><div class="kv-lens-card">${X}</div></div>`], ['conversa', 'kwanza', `<section class="ch-win"><div class="ch-win-h"><button class="ch-icon">×</button></div></section>`],
  ['partilhar', 'kwanza', `<dialog class="kk-shdlg" data-abrir>${X}${ALTO}</dialog>`], ['janela da loja', 'loja', `<div class="modal-bg"><div class="modal"><div class="mh"><h2>Conta</h2>${X}</div>${ALTO}</div></div>`], ['carrinho da loja', 'loja', `<div class="drawer-bg"><div class="drawer"><div class="dh"><h2>Carrinho</h2>${X}</div><div style="flex:1"></div><button>Pagar</button></div></div>`],
  ['leitor de QR', 'loja', `<div class="scan-overlay"><div style="height:100%;display:flex;flex-direction:column;justify-content:space-between">${X}<button>Cancelar</button></div></div>`], ['atualização', 'loja', `<div class="mu-wrap"><div class="mu-card">${X}${ALTO}</div></div>`], ['mapa', 'loja', `<dialog class="pm-dlg" data-abrir>${X}</dialog>`],
];
const c = await abrirChrome();
const abre = async (area) => {
  const p = await c.pagina({ w: W, h: H, movel: true, inicio: `Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(UA)}});Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});` });
  const r = await p.s('Emulation.setSafeAreaInsetsOverride', { insets: { top: CIMA, bottom: BAIXO, topMax: CIMA, bottomMax: BAIXO } }); if (r.error) throw new Error(`este Chrome não imita o entalhe: ${r.error.message}`);
  await p.s('Network.setUserAgentOverride', { userAgent: UA, platform: 'iPhone', acceptLanguage: 'pt-PT' }); await p.ir(`${SITE}/${area === 'kwanza' ? 'kwanza' : ''}`);
  if (await p.esperar(area === 'kwanza' ? `document.querySelector('.kk-head')` : `document.querySelector('#root button')`, 25_000) === null) throw new Error(`${area} não abriu`); return p;
};
/** Botões que se veem e ficam (mesmo só em parte) por baixo das horas ou da risca. Os que desaparecem ao deslizar a janela não contam. */
const TAPADOS = (sel) => `(()=>{const c=document.querySelector(${JSON.stringify(sel)});if(!c)return 'não abriu';const m=[];for(const b of c.querySelectorAll('button,a[href],input,select')){const r=b.getBoundingClientRect(),s=getComputedStyle(b);if(!r.width||!r.height||s.visibility==='hidden')continue;let rola=false;for(let e=b.parentElement;e&&e!==c.parentElement;e=e.parentElement){if(/auto|scroll/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight+2){const k=e.getBoundingClientRect();if(r.top<k.top-1||r.bottom>k.bottom+1)rola=true}}if(rola)continue;if(r.top<${CIMA}-1)m.push((b.getAttribute('aria-label')||b.textContent.trim()).slice(0,24)+' a '+Math.round(r.top)+' px do topo');if(r.bottom>${H - BAIXO}+1&&r.top<${H})m.push((b.getAttribute('aria-label')||b.textContent.trim()).slice(0,24)+' a '+Math.round(${H}-r.bottom)+' px do fundo')}return m.join('; ')})()`;
for (const area of ['kwanza', 'loja']) {
  const p = await abre(area); prova(await p.ev(`getComputedStyle(document.documentElement).getPropertyValue('--sat')!==''`), `${area}: a folha do entalhe está carregada`);
  const barra = area === 'kwanza' ? '.kk-head' : null; if (barra) prova(await p.ev(TAPADOS(barra)) === '', `${area}: barra de cima livre ${await p.ev(TAPADOS(barra))}`);
  for (const [nome, a, html] of JANELAS.filter((j) => j[1] === area)) {
    await p.ev(`(()=>{const d=document.createElement('div');d.id='prova-janela';d.innerHTML=${JSON.stringify(html)};document.body.append(d);d.querySelector('[data-abrir]')?.showModal()})()`); await new Promise((r) => setTimeout(r, 420));
    const t = await p.ev(TAPADOS('#prova-janela')); prova(t === '', `${a}: ${nome}${t ? `: ${t}` : ''}`); if (t) await p.foto(`qa/out/entalhe-${a}-${nome.replace(/ /g, '-')}.jpg`); await p.ev(`document.getElementById('prova-janela').remove()`);
  }
  // Janelas verdadeiras
  if (area === 'kwanza') { await p.ev(`window.dispatchEvent(new CustomEvent('kwanza:help',{detail:''}))`); await p.esperar(`document.querySelector('.kh')`, 5000); await new Promise((r) => setTimeout(r, 700)); const t = await p.ev(TAPADOS('.kh')); prova(t === '', `kwanza: ASSISTENTE (o X e o campo de escrever)${t ? `: ${t}` : ''}`); await p.foto('qa/out/entalhe-assistente.jpg'); prova(await p.ev(`(()=>{const x=document.querySelector('.kh-x'),r=x.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.kh-x')===x&&r.width>=44&&r.height>=44})()`), 'kwanza: o X do assistente recebe o toque (44 px)'); await p.ev(`document.querySelector('.kh-x').click()`); prova(await p.esperar(`!document.querySelector('.kh')`, 3000) !== null, 'kwanza: e fecha o assistente'); }
  await p.ev(`[...document.querySelectorAll('button')].find(b=>/^(Instalar|Baixar)/.test(b.getAttribute('aria-label')||b.textContent.trim()))?.click()`);
  if (await p.esperar(`document.querySelector('.kap-point')`, 5000) !== null) { const t = await p.ev(TAPADOS('.kap-point')); prova(t === '', `${area}: passos de instalar${t ? `: ${t}` : ''}`); if (await p.ev(`!!document.querySelector('.kap-aula-b')`)) { await p.ev(`document.querySelector('.kap-aula-b').click()`); await p.esperar(`document.querySelector('dialog.kap-aula[open]')`, 3000); await new Promise((r) => setTimeout(r, 400)); const v = await p.ev(TAPADOS('dialog.kap-aula')); prova(v === '', `${area}: videoaula${v ? `: ${v}` : ''}`); await p.foto(`qa/out/entalhe-videoaula-${area}.jpg`); } } else prova(false, `${area}: os passos de instalar não abriram`);
  await p.fechar();
}
await c.fechar(); console.log(mal ? `${mal} FALHARAM` : 'TUDO CERTO'); process.exit(mal ? 1 : 0);
