/**
 * EMPRESA COM VÁRIAS LOJAS, no Chrome a sério. Painel (gestao): escolher as lojas de um produto e de vários, filtrar por loja, funcionário
 * sem loja avisado e resolvido, equipa de cada loja. Caixa: cada loja só mostra o que é seu, o código de um artigo de outra loja diz porquê,
 * e um artigo fora dos primeiros 300 do catálogo não sai do carrinho.
 * Uso: node qa/visual/lojas.mjs <gestao|caixa>   (só contra a cópia de testes, neste computador)
 */
import fs from 'node:fs'; import { call, ok, db, sleep, uuid } from '../lib.mjs'; import { abrirChrome } from './chrome.mjs';
const AREA = process.argv[2] ?? 'gestao'; const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8')), ST = S.stores;
const WEB = process.env.QA_WEB ?? 'http://localhost:5173', POS = process.env.QA_POS ?? 'http://localhost:5174';
let mal = 0, n = 0; const prova = (certo, t, ev = '') => { n++; if (!certo) mal++; console.log(`${certo ? 'PASS' : 'FALHOU'} lojas ${AREA}: ${t}${ev !== '' ? ` — ${ev}` : ''}`); };
fs.mkdirSync('qa/out/visual', { recursive: true }); const foto = (p, nome) => p.foto(`qa/out/visual/lojas-${AREA}-${nome}.jpg`);
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken }); const mail = (x) => `${x}@grupo-kwanza.qa.test`;
const dono = await ok('POST', '/auth/login', { body: { email: mail('admin'), password: S.pass } }), A = par(dono), cod = dono.companyCode ?? S.A.code; const bd = await db(S.A.schema);
/** O que sai do ecrã para o lado, ou fica por cima de outra coisa (botões e campos). */
const LARGO = `(()=>{const f=[],d=document.scrollingElement;if(d.scrollWidth>innerWidth+1)f.push('a página desliza para o lado: '+d.scrollWidth+'>'+innerWidth);for(const b of document.querySelectorAll('.vd-stores label,.emp-store,.toolbar-sticky input,.vd-bulk button,.modal button,.modal select')){const r=b.getBoundingClientRect();if(b.placeholder&&r.width<150)f.push('pesquisa apertada: '+Math.round(r.width)+' px');if(r.width&&(r.left<-1||r.right>innerWidth+1))f.push((b.className||b.tagName)+' '+b.textContent.trim().slice(0,20)+' fora')}return f.join('; ')})()`;
const c = await abrirChrome();
const clicar = (p, sel, texto) => p.ev(`(()=>{const b=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.getClientRects().length&&!x.disabled${texto ? `&&x.textContent.trim().startsWith(${JSON.stringify(texto)})` : ''});if(!b)return false;b.scrollIntoView({block:'center'});b.click();return true})()`);
const tamanhos = async (p, nome) => { for (const [w, h] of [[320, 640], [390, 844], [820, 1180], [1366, 768]]) { await p.tamanho(w, h, w < 700); await sleep(350); const m = await p.ev(LARGO); prova(m === '', `${nome}: cabe em ${w} px`, m); if (w !== 820) await foto(p, `${nome}-${w}`); } };

async function painel() {
  await bd.query('UPDATE products SET store_ids = NULL'); await bd.query('UPDATE users SET store_id = NULL WHERE email = ANY($1)', [[mail('caixa3'), mail('caixa4')]]);
  const p = await c.pagina({ w: 1366, h: 768, sessao: { 'ndombaxi.web.access': A.a, 'ndombaxi.web.refresh': A.r, 'ndombaxi.web.company': cod }, browserContextId: await c.contexto() });
  await p.ir(`${WEB}/`); if (await p.esperar(`document.querySelector('aside,nav')&&document.body.innerText.length>200`, 45_000) === null) throw new Error('o painel não abriu');
  // Repete o pedido: logo ao abrir, o painel ainda pode não o estar a ouvir.
  const ir = async (k, cond) => { for (let i = 0; i < 8; i++) { await p.ev(`window.dispatchEvent(new CustomEvent('nx:go',{detail:${JSON.stringify(k)}}))`); if (await p.esperar(cond, 3000) !== null) return; } await foto(p, `${k}-nao-abriu`); throw new Error(`a página ${k} não abriu`); };
  const clicarE = async (sel, texto, cond) => { await clicar(p, sel, texto); if (await p.esperar(cond, 10_000) === null) { await foto(p, 'parado'); throw new Error(`«${texto ?? sel}» não abriu ${cond.slice(0, 60)}`); } };
  await ir('products', `document.querySelector('.vd-table tbody tr')&&document.querySelector('[aria-label="Loja onde se vende"]')`);
  prova(await p.ev(`document.querySelectorAll('[aria-label="Loja onde se vende"] option').length`) >= 4, 'a lista de produtos filtra por loja');
  // Um produto: na ficha.
  await clicarE('.vd-table tbody .vd-name .vd-link', undefined, `document.querySelector('.vd-stores')`);
  const caixas = `[...document.querySelectorAll('.vd-stores input')]`;
  prova(await p.ev(`${caixas}.length>1&&${caixas}.every(i=>i.checked)`), 'produto antigo sem escolha: todas as lojas marcadas (nada mudou sozinho)');
  await p.ev(`document.querySelector('.vd-stores').scrollIntoView({block:'center'})`); await tamanhos(p, 'ficha');
  await p.ev(`(async()=>{for(let k=0;k<20;k++){const m=${caixas}.filter(i=>i.checked&&!i.disabled);if(m.length<2)break;m[m.length-1].click();await new Promise(r=>setTimeout(r,60))}})()`); await sleep(200);
  prova(await p.ev(`${caixas}.filter(i=>i.checked).length===1&&${caixas}.find(i=>i.checked).disabled`), 'fica sempre pelo menos uma loja');
  const nome = await p.ev(`${caixas}.find(i=>i.checked).closest('label').textContent.trim()`); await foto(p, 'ficha-uma');
  await clicar(p, 'button', 'Guardar alterações'); await p.esperar(`!document.querySelector('.vd-stores')&&document.querySelector('.vd-table tbody tr')`);
  prova(await p.esperar(`[...document.querySelectorAll('.vd-table .vd-tag')].some(t=>t.textContent===${JSON.stringify(nome)})`) !== null, 'a lista mostra a loja do produto', nome);
  // Vários de uma vez.
  await p.ev(`[...document.querySelectorAll('.vd-table tbody .chk input')].slice(1,4).forEach(i=>i.click())`); await p.esperar(`document.querySelector('.vd-bulk')`);
  await clicarE('.vd-bulk button', 'Lojas', `document.querySelector('.modal .vd-stores')`); await tamanhos(p, 'varios');
  await p.ev(`(async()=>{const i=${caixas};for(const x of i.slice(2)){if(x.checked&&!x.disabled)x.click();await new Promise(r=>setTimeout(r,60))}})()`); await clicar(p, '.modal button', 'Guardar');
  await p.esperar(`!document.querySelector('.modal')`); await sleep(800);
  prova((await bd.query('SELECT count(*)::int n FROM products WHERE cardinality(store_ids)=2')).rows[0].n === 3, 'três produtos passam a vender-se em duas lojas');
  await p.ev(`(()=>{const s=document.querySelector('[aria-label="Loja onde se vende"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,s.options[1].value);s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await sleep(1800);
  const vis = await p.ev(`document.querySelectorAll('.vd-table tbody tr').length`); prova(vis > 0 && vis <= 4, 'o filtro de uma loja mostra só os dela', vis); await foto(p, 'filtro');
  // Funcionários.
  await ir('employees', `[...document.querySelectorAll('.banner.warn')].some(b=>/não têm loja/.test(b.textContent))`);
  prova(await p.ev(`[...document.querySelectorAll('.vd-table .vd-tag')].filter(t=>t.textContent==='Falta a loja').length`) === 2, 'os dois funcionários antigos sem loja estão assinalados'); await tamanhos(p, 'equipa');
  prova(await p.ev(`!document.querySelector('.vd-table').classList.contains('is-stacked')`), 'no computador a lista de funcionários é uma tabela');
  await clicarE('.banner.warn button', 'Escolher a loja', `document.querySelector('#mover-loja')`); await foto(p, 'mudar-de-loja');
  await p.ev(`(()=>{const s=document.querySelector('#mover-loja');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,${JSON.stringify(ST.SUP3)});s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await sleep(150); await clicar(p, '.modal button', 'Transferir');
  prova(await p.esperar(`![...document.querySelectorAll('.vd-table .vd-tag')].some(t=>t.textContent==='Falta a loja')&&!document.querySelector('#mover-loja')`, 15_000) !== null, 'ficam com a loja e o aviso desaparece');
  prova((await bd.query('SELECT count(*)::int n FROM users WHERE store_id = $1 AND email = ANY($2)', [ST.SUP3, [mail('caixa3'), mail('caixa4')]])).rows[0].n === 2, 'gravado nas contas');
  // Transferir uma pessoa, a continuar também na loja antiga, com motivo e histórico.
  const linhaDe = (nick) => `[...document.querySelectorAll('.vd-table tbody tr')].find(t=>t.textContent.includes(${JSON.stringify(mail(nick))}))`, por = (id, v) => p.ev(`(()=>{const s=document.querySelector(${JSON.stringify(id)});Object.getOwnPropertyDescriptor(s.constructor.prototype,'value').set.call(s,${JSON.stringify(v)});s.dispatchEvent(new Event(s.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`);
  const transferir = async (nick) => { await p.ev(`${linhaDe(nick)}.querySelector('.vd-opts > button').click()`); await sleep(250); await clicarE('.vd-drop button', 'Transferir de loja', `document.querySelector('#mover-loja')`); };
  await transferir('caixa3'); await por('#mover-loja', ST.SUP1); await sleep(200); prova(await p.ev(`/Continua também em/.test(document.querySelector('.modal').textContent)`), 'ao transferir pergunta se continua também na loja antiga');
  await p.ev(`document.querySelector('.modal .staff-keep input').click()`); await por('#mover-motivo', 'reforço da equipa'); await tamanhos(p, 'transferir'); await clicar(p, '.modal button', 'Transferir'); await p.esperar(`!document.querySelector('#mover-loja')`);
  const c3 = (await bd.query('SELECT store_id::text s, store_ids::text[] l FROM users WHERE email = $1', [mail('caixa3')])).rows[0]; prova(c3.s === ST.SUP1 && c3.l?.length === 2, 'passa para a loja nova e fica com as duas', JSON.stringify(c3));
  prova(await p.esperar(`/ e também /.test(${linhaDe('caixa3')}?.textContent||'')`) !== null, 'a lista mostra as duas lojas'); await transferir('caixa3'); prova(await p.esperar(`/reforço da equipa/.test(document.querySelector('.staff-moves')?.textContent||'')`) !== null, 'e as mudanças de loja, com o motivo'); await p.ev(`document.querySelector('.staff-moves summary').click()`); await sleep(200); await foto(p, 'historico');
  await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(300);
  // Funcionário novo sem loja: explica-se antes de gravar.
  await clicarE('button', 'Adicionar Funcionário', `document.querySelector('#emp-loja')`);
  await p.ev(`(()=>{const set=(l,v)=>{const i=[...document.querySelectorAll('.modal .field')].find(f=>f.textContent.trim().startsWith(l)).querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,v);i.dispatchEvent(new Event('input',{bubbles:true}))};set('Nome completo','Pessoa de Teste');set('Função','Operador de caixa');set('Email','teste-${Date.now()}@qa.test');set('Senha','Qa-Teste-2026')})()`); await sleep(200);
  await clicar(p, '.modal button', 'Criar funcionário'); await sleep(500); prova(await p.ev(`/Escolha a loja/.test(document.querySelector('.modal .banner.danger')?.textContent||'')`), 'criar um operador de caixa sem loja: pede a loja');
  await por('#emp-loja', ST.SUP1); await sleep(200); prova(await p.ev(`document.querySelectorAll('.modal .staff-also input').length`) >= 2, 'e pode trabalhar também noutras');
  await p.ev(`document.querySelector('#emp-loja').scrollIntoView({block:'center'})`); await tamanhos(p, 'novo'); await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await ir('stores', `/Equipa:/.test(document.body.innerText)`); prova(await p.ev(`/Equipa: .*QA caixa/.test(document.body.innerText)`), 'cada loja mostra a sua equipa'); await foto(p, 'lojas');
  await p.ev(`[...document.querySelectorAll('.st-card')].find(x=>/QA caixa/.test(x.textContent)).querySelector('.vd-opts > button').click()`); await sleep(250); await clicarE('.vd-drop button', 'Transferir funcionários', `document.querySelector('.modal .staff-also')`); prova(await p.ev(`(()=>{const l=document.querySelector('.modal .staff-also label'),i=l.querySelector('input');return getComputedStyle(l).fontWeight==='400'&&i.offsetHeight<=20&&getComputedStyle(i).boxShadow==='none'})()`), 'quem muda de loja: nomes sem negrito e caixinhas sem riscos'); await foto(p, 'quem-transfere');
  await p.ev(`[...document.querySelectorAll('.modal .staff-also input')].filter(i=>!i.checked).slice(0,2).forEach(i=>i.click())`); await clicarE('.modal button', 'Continuar', `document.querySelector('#mover-loja')`); await foto(p, 'transferir-varios'); await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(300);
  // Gerente com duas lojas: o painel pergunta em qual vai trabalhar, e o menu da conta deixa trocar.
  await bd.query('UPDATE users SET store_ids = ARRAY[$1,$2]::uuid[], store_id = $1 WHERE email = $3', [ST.SUP1, ST.SUP2, mail('gerente-sup1')]); await bd.query(`UPDATE cash_sessions SET status = 'CLOSED', closed_at = now() WHERE status = 'OPEN' AND opened_by = (SELECT id FROM users WHERE email = $1)`, [mail('gerente-sup1')]); const gl = await ok('POST', '/auth/login', { body: { email: mail('gerente-sup1'), password: S.pass } }), G = par(gl);
  // A sessão entra só na primeira abertura: escolher a loja recarrega a página já com a sessão nova.
  const umaVez = `if(!sessionStorage.getItem('qa.posta')){sessionStorage.setItem('qa.posta','1');for(const [k,v] of Object.entries(${JSON.stringify({ 'ndombaxi.web.access': G.a, 'ndombaxi.web.refresh': G.r, 'ndombaxi.web.company': cod, 'lps.phoneLater': '1' })}))sessionStorage.setItem(k,v)}`;
  const pg = await c.pagina({ w: 390, h: 844, movel: true, inicio: umaVez, browserContextId: await c.contexto() }); await pg.ir(`${WEB}/`);
  prova(await pg.esperar(`document.querySelectorAll('.store-pick button').length===2`, 45_000) !== null, 'gerente com duas lojas: escolhe ao entrar no painel'); prova((await pg.ev(LARGO)) === '', 'a escolha cabe no telemóvel'); await foto(pg, 'escolher-loja');
  await pg.ev(`[...document.querySelectorAll('.store-pick button')].find(b=>!/Última vez/.test(b.textContent)).click()`); await sleep(1500);
  prova(await pg.esperar(`document.querySelector('aside,nav')&&!document.querySelector('.store-pick')&&JSON.parse(atob(sessionStorage.getItem('ndombaxi.web.access').split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).storeId===${JSON.stringify(ST.SUP2)}`, 30_000) !== null, 'fica na loja escolhida e não volta a perguntar'); prova((await bd.query('SELECT store_id::text s FROM users WHERE email = $1', [mail('gerente-sup1')])).rows[0].s === ST.SUP2, 'e a escolha fica gravada na conta'); await sleep(1500); await foto(pg, 'loja-escolhida');
  await pg.fechar(); await bd.query('UPDATE users SET store_ids = NULL, store_id = $1 WHERE email = $2', [ST.SUP1, mail('gerente-sup1')]); await bd.query('UPDATE users SET store_ids = NULL WHERE email = $1', [mail('caixa3')]);
  // Definições → Stock: vender sem stock, partilhar produtos e partilhar stock.
  await ir('settings', `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Stock')`); await clicarE('button', 'Stock', `document.querySelectorAll('.set-check input').length===3`);
  prova(await p.ev(`[...document.querySelectorAll('.set-check input')].map(i=>i.checked).join()`) === 'false,true,false', 'as três opções de stock mostram o que está gravado'); await tamanhos(p, 'partilha');
  await clicarE('.set-check input[type=checkbox]:checked', undefined, `/Separar os produtos/.test(document.body.innerText)`); await foto(p, 'separar'); await clicar(p, 'button', 'Separar'); await sleep(1200);
  prova((await bd.query('SELECT share_products AS s FROM site_settings LIMIT 1')).rows[0].s === false, 'separar os produtos fica gravado');
  await ir('products', `document.querySelector('.vd-table tbody tr')`); await clicarE('button', 'Adicionar produto', `document.querySelector('.vd-stores')`);
  prova(await p.ev(`${caixas}.filter(i=>i.checked).length`) === 1, 'produto novo sem partilha: só a loja principal marcada'); await p.ev(`document.querySelector('.vd-stores').scrollIntoView({block:'center'})`); await foto(p, 'novo-produto');
  await bd.query('UPDATE site_settings SET share_products = TRUE');
  prova(p.erros.length === 0, 'sem erros de JavaScript', p.erros.slice(0, 3).join(' | ')); await p.fechar();
}

async function caixa() {
  const pre = `ZL${Date.now().toString().slice(-6)}`; const novo = (k, over = {}) => ok('POST', '/pos/products', { token: A.a, body: { code: `${pre}${k}`, name: `${k === 'S2' ? '0' : 'Zz'} Loja ${pre} ${k}`, ivaCode: 'NOR', unitPrice: 1000, costPrice: 500, stockQty: 0, sharedStock: false, ...over } });
  const so2 = await novo('S2', { storeIds: [ST.SUP2], stockQty: 9 });
  // Catálogo maior do que a grelha (300): o último da lista não está carregado.
  for (let i = 0; i < 24; i++) await novo(`F${String(i).padStart(2, '0')}`); const longe = await novo('LONGE'); for (const s of [ST.SUP1, ST.SUP2]) await ok('POST', '/erp/stock/entry', { token: A.a, body: { productId: longe.id, warehouseId: s, quantity: 20, unitCost: 500 } });
  const abrir = async (nick) => {
    const s = par(await ok('POST', '/auth/login/staff', { body: { email: mail(nick), pin: S.users[mail(nick)].pin } }));
    if (!(await call('GET', '/cashbox/session/current', { token: s.a })).body?.id) await ok('POST', '/cashbox/session/open', { token: s.a, body: { openingFloat: 1000 } });
    const p = await c.pagina({ w: 1366, h: 768, sessao: { 'nexus.pos.access': s.a, 'nexus.pos.refresh': s.r, 'lps.phoneLater': '1' }, local: { 'nexus.pos.company': cod }, browserContextId: await c.contexto() });
    await p.ir(`${POS}/`); if (await p.esperar(`document.querySelector('.vtile')`, 45_000) === null) { await foto(p, `${nick}-nao-abriu`); throw new Error(`a caixa do ${nick} não abriu`); } p.token = s.a; return p;
  };
  const [um, dois] = await Promise.all([abrir('caixa1'), abrir('caixa2')]); const tem = (p, x) => p.ev(`[...document.querySelectorAll('.vtile .vt-name')].some(t=>t.textContent===${JSON.stringify(x.name)})`);
  prova(await tem(dois, so2), 'a caixa da SUP2 mostra o artigo da SUP2'); prova(!(await tem(um, so2)), 'a caixa da SUP1 não o mostra');
  const procurar = async (p, codigo) => { if (!(await p.ev(`!!document.querySelector('.vsearch input,.catalog input')`))) await clicar(p, 'button[aria-label="Pesquisar"]'); await p.esperar(`document.querySelector('.catalog input')`); await p.ev(`(()=>{const i=document.querySelector('.catalog input');i.focus();i.select()})()`); await p.s('Input.insertText', { text: codigo }); await sleep(1200); for (const type of ['keyDown', 'keyUp']) await p.s('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
  await procurar(um, so2.code); const aviso = await um.esperar(`/não se vende nesta loja/.test(document.body.innerText)`, 6000, 40); prova(aviso !== null, 'na SUP1, o código desse artigo explica que é de outra loja', aviso === null ? await um.ev(`document.querySelector('.banner.danger')?.textContent||'sem aviso'`) : ''); await foto(um, 'outra-loja');
  // Artigo fora da grelha.
  prova(!(await tem(dois, longe)), 'o catálogo é maior do que a grelha'); await procurar(dois, longe.code);
  const linha = `document.querySelectorAll('.cart-lines .vline-main').length`; prova(await dois.esperar(`${linha}===1`, 8000) !== null, 'o artigo fora da grelha entra no carrinho pelo código');
  await ok('PATCH', `/pos/products/${so2.id}`, { token: A.a, body: { unitPrice: 1100 } }); await dois.ev(`window.dispatchEvent(new Event('focus'))`); await sleep(3500);
  prova(await dois.ev(linha) === 1 && !(await dois.ev(`/retirado do carrinho/.test(document.body.innerText)`)), 'a lista atualiza-se e ele continua no carrinho'); await foto(dois, 'carrinho');
  // A direção tira-o da SUP2 a meio da venda: sai do carrinho com aviso, e a venda por um carrinho antigo é recusada.
  await ok('PATCH', `/pos/products/${longe.id}`, { token: A.a, body: { storeIds: [ST.SUP1] } }); await ok('PATCH', `/pos/products/${so2.id}`, { token: A.a, body: { unitPrice: 1200 } }); await dois.ev(`window.dispatchEvent(new Event('focus'))`);
  prova(await dois.esperar(`${linha}===0&&/à venda nesta loja/.test(document.body.innerText)`, 9000) !== null, 'deixou de se vender na loja: sai do carrinho, com aviso'); await foto(dois, 'retirado');
  const venda = await call('POST', '/pos/invoices', { token: dois.token, body: { lines: [{ productCode: longe.code, quantity: 1 }], paymentType: 'CASH', tendered: 1e6, clientOpId: uuid() } }); prova(venda.status === 400 && /nesta loja/.test(venda.body?.message ?? ''), 'e o servidor recusa vendê-lo', `${venda.status} ${venda.body?.message}`);
  // Anular uma venda: só quem gere a loja tem o botão; campos com acabamento e o botão separado do motivo.
  await ok('POST', '/pos/invoices', { token: um.token, body: { lines: [{ productCode: longe.code, quantity: 2 }], paymentType: 'CASH', tendered: 1e6, clientOpId: uuid() } });
  const ger = await abrir('gerente-sup1'); const docs = async (p) => { await clicar(p, 'button', 'Documentos'); await sleep(400); await clicar(p, '.vtop-drop button', 'Faturação'); await p.esperar(`document.querySelector('.sales-table tbody tr')`, 15_000); await sleep(400); };
  await docs(um); prova(await um.ev(`document.querySelectorAll('.sales-table tbody tr').length>0&&!document.querySelector('.sales-table button.btn.danger')`), 'o operador vê os documentos mas não anula');
  await docs(ger); await ger.esperar(`document.querySelector('.sales-table button.btn.danger')`, 15_000); await clicar(ger, '.sales-table button.btn.danger'); await ger.esperar(`document.querySelector('.sm-cancel input')&&document.querySelector('.scan-overlay .sm-list input[type=checkbox]')`); await ger.ev(`document.querySelector('.scan-overlay .sm-list input[type=checkbox]').click()`); await sleep(300);
  for (const [w, h] of [[390, 844], [1366, 768]]) { await ger.tamanho(w, h, w < 700); await sleep(400); prova(await ger.ev(`(()=>{const m=document.querySelector('.sm-cancel input').getBoundingClientRect(),b=document.querySelector('.sm-cancel .btn.danger').getBoundingClientRect();const j=document.querySelector('.scan-overlay > .sales-modal').getBoundingClientRect();return m.height>=38&&b.top-m.bottom>=8&&b.right<=j.right&&m.right<=j.right&&j.left>=8&&Math.abs(j.left-(innerWidth-j.right))<=2})()`), `cancelar artigos: campos e botão arrumados em ${w} px`); await foto(ger, `cancelar-${w}`); }
  for (const p of [um, dois, ger]) prova(p.erros.length === 0, 'sem erros de JavaScript', p.erros.slice(0, 3).join(' | '));
  await bd.query('UPDATE products SET is_active = FALSE WHERE code LIKE $1', [`${pre}%`]);
}
try { await (AREA === 'caixa' ? caixa() : painel()); } catch (e) { prova(false, 'percurso', String(e?.message ?? e)); }
await c.fechar(); await bd.end(); fs.appendFileSync(`qa/out/visual/${AREA}.md`, `\n**Várias lojas:** ${n - mal}/${n} provas\n`); console.log(`${n - mal}/${n}`); process.exit(mal ? 1 : 0);
