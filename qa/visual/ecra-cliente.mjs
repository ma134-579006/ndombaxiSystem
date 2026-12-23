/**
 * ECRÃ DO CLIENTE (caixa com dois ecrãs) — a caixa e o ecrã do cliente abertos ao mesmo tempo, como na
 * loja: publicidade da empresa que entrou, pedido em direto, total, troco, saída e troca de empresa,
 * publicidade que não carrega e internet em baixo. Fotografa em vários tamanhos de ecrã.
 *
 * Uso: node qa/visual/ecra-cliente.mjs   (depois de seed-empresa; QA_SITE = pasta do site da Caixa)
 */
import fs from 'node:fs';
import path from 'node:path';
import { API, call, db, ok, Report, sleep, uuid } from '../lib.mjs';
import { abrirChrome } from './chrome.mjs';

const OUT = path.resolve('qa/out/visual/cliente'); fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const POS = process.env.QA_POS ?? 'http://localhost:5174', SITE = process.env.QA_SITE;
const R = new Report('ecra-cliente');
const entrar = async (email) => { const r = await ok('POST', '/auth/login', { body: { email, password: S.pass } }); const t = r.tokens ?? r; return { a: t.accessToken, sessao: { 'nexus.pos.access': t.accessToken, 'nexus.pos.refresh': t.refreshToken, 'lps.phoneLater': '1' } }; };
const base = await db();
const empresa = async (schema) => (await base.query(`SELECT id, code FROM nexus_public.companies WHERE "schemaName" = $1`, [schema])).rows[0];
const [A, B] = await Promise.all([empresa(S.A.schema), empresa(S.B.schema)]);
const [ua, ub] = await Promise.all([entrar('gerente-sup1@grupo-kwanza.qa.test'), entrar('admin@kwanza-servicos.qa.test')]);
if (!(await call('GET', '/cashbox/session/current', { token: ua.a })).body?.id) await ok('POST', '/cashbox/session/open', { token: ua.a, body: { openingFloat: 10000 } });

const chrome = await abrirChrome();
/* Publicidade fictícia desenhada aqui: um cartaz e dois vídeos (ao alto, como no telemóvel, e deitado). */
const est = await chrome.pagina({ w: 800, h: 600 });
const cartaz = await est.ev(`(()=>{const c=document.createElement('canvas');c.width=1600;c.height=900;const x=c.getContext('2d');x.fillStyle='#0a7';x.fillRect(0,0,1600,900);x.fillStyle='#fff';x.font='bold 120px sans-serif';x.fillText('PUBLICIDADE A',250,480);return c.toDataURL('image/jpeg',.8).split(',')[1]})()`);
const filme = (w, h, cor) => est.ev(`(async()=>{const c=document.createElement('canvas');c.width=${w};c.height=${h};const x=c.getContext('2d');const r=new MediaRecorder(c.captureStream(25),{mimeType:'video/webm;codecs=vp8'});const p=[];r.ondataavailable=(e)=>p.push(e.data);const f=new Promise((k)=>r.onstop=k);r.start();const t=performance.now();while(performance.now()-t<3500){x.fillStyle='${cor}';x.fillRect(0,0,${w},${h});x.fillStyle='#fff';x.font='bold 60px sans-serif';x.fillText(((performance.now()-t)/1000).toFixed(1),40,${h}/2);await new Promise(requestAnimationFrame)}r.stop();await f;const b=new Uint8Array(await new Blob(p).arrayBuffer());let s='';for(const v of b)s+=String.fromCharCode(v);return btoa(s)})()`);
await est.ir(`${POS}/logo.png`); await sleep(500);
const videos = [await filme(360, 640, '#1a24c4'), await filme(1280, 720, '#b4236a')];
await est.fechar();
videos.forEach((v, i) => fs.writeFileSync(path.join(SITE, `qa-video-${i}.webm`), Buffer.from(v, 'base64')));
await base.query(`DELETE FROM nexus_public.kwanza_platform_ads WHERE title LIKE 'QA %'`);
const anuncio = (o) => base.query(`INSERT INTO nexus_public.kwanza_platform_ads (id, slot, title, subtitle, "imageMime", "imageData", "imageUrl", "videoUrl", "companyId", "sortOrder", active, "createdAt", "updatedAt") VALUES ($1,'VIDEO',$2,$3,$4,$5,$6,$7,$8,$9,true,now(),now())`,
  [uuid(), o.titulo, o.sub ?? '', o.imagem ? 'image/jpeg' : '', o.imagem ? Buffer.from(o.imagem, 'base64') : null, o.url ?? '', o.video ?? '', o.empresa, o.ordem ?? 0]);
await anuncio({ titulo: 'QA cartaz A', sub: 'Promoção fictícia', imagem: cartaz, empresa: A.id, ordem: 0 });
await anuncio({ titulo: 'QA vídeo ao alto A', video: `${POS}/qa-video-0.webm`, empresa: A.id, ordem: 1 });
await anuncio({ titulo: 'QA vídeo em falta A', video: `${POS}/qa-video-nao-existe.webm`, empresa: A.id, ordem: 2 });
await anuncio({ titulo: 'QA vídeo B', video: `${POS}/qa-video-1.webm`, empresa: B.id, ordem: 0 });

const ctx = await chrome.contexto();
const cli = await chrome.pagina({ w: 1920, h: 1080, calmo: false, browserContextId: ctx });
await cli.ir(`${POS}/#/ecra-cliente`);
const TAM = [[1024, 600], [1024, 768], [1280, 800], [1366, 768], [1920, 1080], [768, 1366], [1080, 1920], [3840, 2160]];
/** Nada fora do ecrã, nada cortado, e o total legível a quem está do outro lado do balcão. */
const MEDIR = `(()=>{const W=innerWidth,H=innerHeight,mal=[];const d=document.documentElement;if(d.scrollWidth>W+1||d.scrollHeight>H+1)mal.push('desloca '+d.scrollWidth+'x'+d.scrollHeight);
 for(const e of document.querySelectorAll('.cd-root *')){const r=e.getBoundingClientRect();if(!r.width||!r.height||e.closest('.cd-ads')||e.closest('svg'))continue;const t=[...e.childNodes].some(n=>n.nodeType===3&&n.nodeValue.trim());if(!t)continue;const n=e.tagName+'.'+e.className+' «'+e.textContent.slice(0,24)+'»';
  if(r.left<-1||r.right>W+1||r.top<-1||r.bottom>H+1)mal.push('fora do ecrã '+n);const c=getComputedStyle(e);if(e.scrollWidth>e.clientWidth+1&&c.display!=='inline'&&c.textOverflow!=='ellipsis')mal.push('cortado '+n);if(parseFloat(c.fontSize)<11)mal.push('letra '+c.fontSize+' '+n)}
 const l=document.querySelector('.cd-lines');if(l&&l.scrollHeight>l.clientHeight+1)mal.push('linhas cortadas '+l.scrollHeight+'/'+l.clientHeight);
 const a=document.querySelector('.cd-ads')?.getBoundingClientRect(),c=document.querySelector('.cd-cart')?.getBoundingClientRect();if(a&&c&&a.right>c.left+1&&a.bottom>c.top+1)mal.push('publicidade por baixo do pedido');
 return {mal:[...new Set(mal)].slice(0,4),total:parseFloat(getComputedStyle(document.querySelector('.cd-total strong')??document.body).fontSize)}})()`;
async function tamanhos(id, nome) {
  const mal = []; const letras = [];
  for (const [w, h] of TAM) { await cli.tamanho(w, h); await sleep(750); let m = await cli.ev(MEDIR);
    // Máquina lenta em 4K: o ecrã tem até 3 s para assentar; o que estiver mesmo cortado continua cortado.
    for (let k = 0; k < 9 && (!m || m.mal.length); k++) { await sleep(250); m = await cli.ev(MEDIR); }
    if (!m) { mal.push(`${w}×${h}: sem resposta`); continue; } letras.push(`${w}:${Math.round(m.total)}px`); m.mal.forEach((x) => mal.push(`${w}×${h}: ${x}`)); await cli.foto(path.join(OUT, `${nome}-${w}x${h}.jpg`)); }
  await cli.tamanho(1920, 1080);
  R.check(id, `${nome}: cabe em ${TAM.length} tamanhos de ecrã`, !mal.length, mal.slice(0, 4).join(' | ') || (nome.startsWith('pedido') ? `total ${letras.join(' ')}` : ''));
}
const titulo = `(document.querySelector('.cd-poster figcaption b')??document.querySelector('.adr-lower b'))?.textContent`;

/* 1 · Sem ninguém na caixa */
R.check('EC-1', 'sem sessão na caixa: boas-vindas', await cli.esperar(`/Bem-vindo/.test(document.body.innerText)`, 15_000) !== null);
await cli.foto(path.join(OUT, 'boas-vindas.jpg'));

/* 2 · Entra a empresa A */
const cx = await chrome.pagina({ w: 1366, h: 768, sessao: ua.sessao, local: { 'nexus.pos.company': A.code }, browserContextId: ctx });
const t0 = Date.now(); await cx.ir(`${POS}/`);
const arranque = await cx.esperar(`document.querySelectorAll('button.vtile').length>5`, 40_000);
R.check('EC-2', 'a caixa abre em menos de 10 s sem internet', arranque !== null && arranque < 10_000, `${arranque} ms`);
R.check('EC-3', 'a publicidade da empresa A aparece sozinha', await cli.esperar(`${titulo}==='QA cartaz A'`, 10_000) !== null, `${Date.now() - t0} ms depois de abrir a caixa`);
R.check('EC-4', 'o cartaz enche o ecrã e a imagem carregou', await cli.esperar(`(()=>{const i=document.querySelector('.cd-poster-img');if(!i||!i.naturalWidth)return 0;const r=i.getBoundingClientRect();return r.width>=innerWidth-1&&r.height>=innerHeight-1})()`, 5000) !== null);
await tamanhos('EC-5', 'cartaz');
R.check('EC-6', 'passa sozinha ao vídeo e o vídeo toca', await cli.esperar(`${titulo}==='QA vídeo ao alto A'&&document.querySelector('.adr-v.on')?.currentTime>.4`, 14_000) !== null);
await cli.foto(path.join(OUT, 'video-ao-alto.jpg'));
R.check('EC-6b', 'enquanto o vídeo em falta não passa, vê-se o logótipo e não um ecrã preto', await cli.esperar(`${titulo}==='QA vídeo em falta A'&&document.querySelector('.cd-wait img')?.naturalWidth>0`, 9000) !== null);
await cli.foto(path.join(OUT, 'video-em-falta.jpg'));
R.check('EC-7', 'um vídeo em falta é saltado (volta ao cartaz)', await cli.esperar(`${titulo}==='QA cartaz A'`, 16_000) !== null);

/* 3 · Venda em direto */
const soma = `document.querySelector('.vtotal b')?.textContent.replace(/\\D/g,'')`; const ver = `document.querySelector('.cd-total strong')?.textContent.replace(/\\D/g,'')`;
const produto = (n) => cx.ev(`(()=>{const b=[...document.querySelectorAll('button.vtile:not([disabled])')][${n}];b?.click();return !!b})()`);
const atrasos = [];
for (let i = 0; i < 3; i++) { await produto(i); await sleep(60); const t = await cx.ev(soma); atrasos.push(await cli.esperar(`${ver}===${JSON.stringify(t)}`, 3000, 15)); }
R.check('EC-8', 'cada produto aparece logo no ecrã do cliente, com o mesmo total', atrasos.every((x) => x !== null && x < 700), `atrasos ${atrasos.join(', ')} ms; total ${await cx.ev(soma)}`);
await sleep(700); await tamanhos('EC-9', 'pedido-3');
for (let i = 3; i < 16; i++) await produto(i);
await cx.ev(`document.querySelector('[aria-label="Mais"]')?.click()`); await sleep(900);
R.check('EC-10', '16 artigos: o total continua igual ao da caixa', await cx.ev(soma) === await cli.ev(ver), `${await cx.ev(soma)} / ${await cli.ev(ver)}`);
await tamanhos('EC-11', 'pedido-16');

/* 4 · Pagamento com troco */
await cx.ev(`document.querySelector('.vfinal')?.click()`); await cx.esperar(`document.querySelector('.vfin-emit')`, 5000);
const total = Number(await cli.ev(ver)); const entregue = Math.ceil(total / 5000) * 5000 + 5000;
await cx.ev(`(()=>{const i=document.querySelector('[aria-label="Valor entregue"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'${entregue}');i.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(200);
await cx.foto(path.join(OUT, 'caixa-a-pagar.jpg'));
await cx.ev(`document.querySelector('.vfin-emit')?.click()`);
const pago = await cli.esperar(`/Obrigado/.test(document.body.innerText)`, 15_000); await sleep(900);
const dd = await cli.ev(`[...document.querySelectorAll('.cd-paid dd')].map(e=>e.textContent)`);
const n = (s) => Number(String(s).replace(/[^\d,]/g, '').replace(',', '.'));
R.check('EC-12', 'venda paga: «Obrigado» com o total, o entregue e o troco certos', pago !== null && n(dd?.[1]) === entregue && Math.abs(n(dd?.[0]) + n(dd?.[2]) - entregue) < 0.01, `${(dd ?? []).join(' · ')}${pago === null ? ` | caixa: ${await cx.ev(`document.querySelector('.banner.danger')?.textContent`)}` : ''}`);
await cli.foto(path.join(OUT, 'obrigado.jpg')); await cli.tamanho(1024, 600); await sleep(400);
const mp = await cli.ev(MEDIR); R.check('EC-13', '«Obrigado» cabe no ecrã mais pequeno', !mp?.mal.length, (mp?.mal ?? []).join(' | ')); await cli.tamanho(1920, 1080);
R.check('EC-14', 'depois do «Obrigado» volta à publicidade', await cli.esperar(`!document.querySelector('.cd-paid')&&/^QA .* A$/.test(${titulo})`, 14_000) !== null);

/* 5 · Sai e entra outra empresa */
await cx.ev(`(document.querySelector('.modal-x-auto,[aria-label="Fechar"]'))?.click()`); await sleep(400);
await cx.ev(`document.querySelector('.acct2-btn,[aria-label^="Conta de"]')?.click()`); await sleep(400);
await cx.ev(`[...document.querySelectorAll('button')].find(b=>/Terminar sessão/.test(b.textContent))?.click()`);
R.check('EC-15', 'ao terminar a sessão a publicidade sai logo', await cli.esperar(`/Bem-vindo/.test(document.body.innerText)&&!${titulo}`, 4000) !== null);
await cx.fechar();
const cb = await chrome.pagina({ w: 1366, h: 768, sessao: ub.sessao, local: { 'nexus.pos.company': B.code }, browserContextId: ctx }); await cb.ir(`${POS}/`);
R.check('EC-16', 'entra a empresa B: só a publicidade dela', await cli.esperar(`${titulo}==='QA vídeo B'`, 15_000) !== null);
const vistos = new Set(); for (let i = 0; i < 12; i++) { vistos.add(await cli.ev(titulo)); await sleep(500); }
R.check('EC-17', 'a publicidade da empresa A nunca aparece na B', ![...vistos].some((x) => /A$/.test(x ?? '')), [...vistos].join(', '));

/* 6 · Publicidade que não carrega: nunca um ecrã preto */
await base.query(`UPDATE nexus_public.kwanza_platform_ads SET "videoUrl" = '', "imageUrl" = $2 WHERE "companyId" = $1`, [B.id, `${POS}/assets/nao-existe.jpg`]);
await cli.ir('about:blank'); await cli.ir(`${POS}/#/ecra-cliente`);
R.check('EC-18', 'imagem que não carrega: boas-vindas em vez de ecrã preto', await cli.esperar(`document.querySelector('.cd-idle img')?.naturalWidth>0`, 8000) !== null);
await cli.foto(path.join(OUT, 'imagem-em-falta.jpg'));
await cli.s('Network.setBlockedURLs', { urls: [`${API}/*`] }); await cli.ir('about:blank'); await cli.ir(`${POS}/#/ecra-cliente`);
R.check('EC-19', 'servidor em baixo: o ecrã do cliente abre na mesma', await cli.esperar(`document.querySelector('.cd-idle img,.cd-poster-img,.adr-v')`, 8000) !== null);
R.check('EC-20', 'sem erros de programa nos dois ecrãs', !cli.erros.length && !cb.erros.length, [...cli.erros, ...cb.erros].slice(0, 2).join(' | '));

await chrome.fechar(); await base.query(`DELETE FROM nexus_public.kwanza_platform_ads WHERE title LIKE 'QA %'`); await base.end();
const s = R.summary();
fs.writeFileSync('qa/out/visual/cliente.json', JSON.stringify(s, null, 1));
fs.writeFileSync('qa/out/visual/cliente.md', [`## Ecrã do cliente: ${s.passed}/${s.total} provas passaram`, '', ...s.rows.map((r) => `- ${r.pass ? '✅' : '❌'} ${r.id} ${r.desc}${r.evidence ? ` — ${r.evidence}` : ''}`)].join('\n'));
process.exit(s.failed ? 1 : 0);
