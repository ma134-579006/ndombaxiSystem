/**
 * PERCURSO VISUAL — abre no Chrome TODAS as páginas de uma área, em telemóvel, tablet e
 * computador, tira a fotografia de cada uma e assinala o que está mal: deslocamento horizontal,
 * botões tapados, texto cortado, imagens partidas, erros da consola e da rede, páginas vazias,
 * palavras em inglês e falhas de acessibilidade (axe). Só contra a cópia de testes (localhost).
 *
 * Uso: node qa/visual/percorrer.mjs <gestao|escuro|superadmin|caixa|loja>   (depois de seed-empresa)
 *      node qa/visual/percorrer.mjs modulos <RESTAURANT|HOSPITALITY|SERVICES|CLINIC|PHARMACY>   (depois de semear-modulos)
 * Saída: qa/out/visual/<área>/*.png, <área>.json e <área>.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { associado, call, ok, sleep } from '../lib.mjs';
import { abrirChrome } from './chrome.mjs';

const AREA = process.argv[2], RAMO = process.argv[3]; const OUT = path.resolve('qa/out/visual', AREA, RAMO ?? ''); fs.mkdirSync(OUT, { recursive: true });
const S = JSON.parse(fs.readFileSync(process.env.QA_STATE ?? 'qa/.state.json', 'utf8'));
const WEB = process.env.QA_WEB ?? 'http://localhost:5173', POS = process.env.QA_POS ?? 'http://localhost:5174', LOJA = process.env.QA_LOJA ?? 'http://localhost:5175';
const par = (r) => ({ a: r.tokens?.accessToken ?? r.accessToken, r: r.tokens?.refreshToken ?? r.refreshToken });
/** Código ATUAL da empresa (muda ao concluir a configuração inicial). */
const CODIGO = (await ok('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: S.pass } })).companyCode ?? S.A.code;
const app = fs.readFileSync('apps/web/src/App.tsx', 'utf8');
const menu = (de, ate) => [...new Set([...app.slice(app.indexOf(de), ate ? app.indexOf(ate, app.indexOf(de)) : undefined).matchAll(/key: '([a-z0-9-]+)'/g)].map((m) => m[1]))].filter((k) => !k.endsWith('-group'));

/** Caixa: o que carregar para chegar a cada janela. Em ecrãs pequenos os três menus são um só. */
const MENU = (nome) => `[aria-label="Menu da caixa"]|${nome}`;
const PASSOS = {
  venda: ['*6'], opcoes: ['.vopt-btn'], finalizar: ['.vopt-btn', '.vfinal'], metodo: ['[aria-label="Escolher método de pagamento"]'],
  turno: ['x', MENU('Caixa'), 'Fechar Caixa'], 'entrada-saida': ['x', MENU('Caixa'), 'Entrada / Saída'], ponto: ['x', MENU('Caixa'), 'Ponto de Caixa'],
  faturacao: ['x', MENU('Documentos'), 'Faturação'], autoconsumo: ['x', MENU('Autoconsumo'), 'Registar|Autoconsumo'], conta: ['x', '.acct2-btn'],
};
/** Módulos: o separador e o botão que se tocam para chegar a cada ecrã, por ramo («página>botão>botão»). */
const MODULOS = {
  RESTAURANT: ['service-hub', 'restaurant', 'restaurant>12Ocupada', 'restaurant>12Ocupada>Faturar e fechar', 'restaurant>12Ocupada>Dividir conta', 'restaurant>Adicionar Mesa', 'restaurant>Cozinha', 'restaurant>Receitas', 'restaurant>Produção', 'restaurant>Zonas', 'restaurant>Relatórios', 'restaurant-kds'],
  HOSPITALITY: ['service-hub', 'hotel', 'hotel>.rt-hit', 'hotel>Reservas', 'hotel>Reservas>Nova Reserva', 'hotel>Reservas>.rc-row.st-CHECKED_IN', 'hotel>Reservas>.rc-row.st-CHECKED_IN>Faturar (AGT)', 'hotel>Reservas>.rc-row.st-BOOKED>Alterar reserva', 'hotel>Limpeza', 'hotel>Manutenção'],
  SERVICES: ['service-hub', 'service-orders', 'service-orders>Nova OS', 'service-orders>.rc-row.st-IN_PROGRESS', 'service-orders>.rc-row.st-IN_PROGRESS>Faturar (AGT)', 'service-orders>.rc-row.st-QUOTED', 'service-orders>Agenda', 'service-orders>Equipamentos'],
  CLINIC: ['service-hub', 'clinic', 'clinic>Agenda>Marcação', 'clinic>Emergência', 'clinic>Emergência>Nova chegada', 'clinic>Internação', 'clinic>Internação>Novo leito', 'clinic>Internação>Internar', 'clinic>Internação>Mudar de leito', 'clinic>Pacientes', 'clinic>Pacientes>.rc-open', 'clinic>Pacientes>Prontuário', 'clinic>Receitas', 'clinic>Receitas>Nova receita', 'clinic>Exames', 'clinic>Convénios', 'clinic>Profissionais'],
  PHARMACY: ['service-hub', 'pharmacy', 'pharmacy>30 dias', 'pharmacy>Abater'],
};
const FECHAR = '[aria-label="Fechar"],.vfin-x,.vw-x,.vopts-x,.modal-x-auto';
/** Carrega num botão à vista: por seletor (começa por . ou [) ou pelo texto com que começa. */
const carregar = (alvos) => `(()=>{const v=(e)=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'};
  for(const a of ${JSON.stringify(alvos.split('|'))}){const e=/^[.[]/.test(a)?[...document.querySelectorAll(a)].find(v):[...document.querySelectorAll('button')].filter(v).reverse().find((b)=>b.textContent.trim().startsWith(a));if(e){e.click();return true}}return false})()`;

async function plano() {
  if (AREA === 'gestao' || AREA === 'escuro') {
    const t = par(await ok('POST', '/auth/login', { body: { email: 'admin@grupo-kwanza.qa.test', password: S.pass } }));
    // O tema vive no perfil e no aparelho: «Meia-noite» é o escuro.
    if (AREA === 'escuro') await call('PATCH', '/auth/me/preferences', { token: t.a, body: { theme: 'meianoite' } });
    return { url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r, 'ndombaxi.web.company': CODIGO }, paginas: menu('export const TENANT_NAV', 'function '), larguras: AREA === 'escuro' ? [390, 1366] : [360, 768, 1366], escuro: AREA === 'escuro', local: { 'ndombaxi.theme.v2': AREA === 'escuro' ? 'meianoite' : 'claro' } };
  }
  if (AREA === 'modulos') {
    const m = JSON.parse(fs.readFileSync('qa/.modulos.json', 'utf8'))[RAMO], r = await ok('POST', '/auth/login', { body: { email: m.email, password: m.senha } }), t = par(r), escuro = process.env.ESCURO === '1';
    if (escuro) await call('PATCH', '/auth/me/preferences', { token: t.a, body: { theme: 'meianoite' } });
    return { url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r, 'ndombaxi.web.company': r.companyCode }, paginas: MODULOS[RAMO], larguras: escuro ? [390] : [360, 768, 1366], escuro, local: { 'ndombaxi.theme.v2': escuro ? 'meianoite' : 'claro' } };
  }
  if (AREA === 'superadmin') {
    const t = par(await ok('POST', '/auth/super-admin/login', { body: { email: process.env.QA_SUPER_EMAIL, password: process.env.QA_SUPER_PASS } }));
    return { url: `${WEB}/`, sessao: { 'ndombaxi.web.access': t.a, 'ndombaxi.web.refresh': t.r }, paginas: menu('const PLATFORM_NAV', 'export const TENANT_NAV'), larguras: [360, 768, 1366] };
  }
  if (AREA === 'caixa') {
    const t = par(await ok('POST', '/auth/login', { body: { email: 'gerente-sup1@grupo-kwanza.qa.test', password: S.pass } }));
    if (!(await call('GET', '/cashbox/session/current', { token: t.a })).body?.id) await ok('POST', '/cashbox/session/open', { token: t.a, body: { openingFloat: 10000 } });
    return { url: `${POS}/`, sessao: { 'nexus.pos.access': t.a, 'nexus.pos.refresh': t.r, 'lps.phoneLater': '1' }, local: { 'nexus.pos.company': CODIGO }, paginas: Object.keys(PASSOS), larguras: [360, 390, 768, 1024, 1366, 1920] };
  }
  const reg = await ok('POST', '/kwanza/auth/register', { body: associado({ name: 'Associada Visual', phone: `94${String(Date.now()).slice(-7)}`, email: `visual${Date.now()}@qa.test`, password: 'Segredo-2026' }) });
  const slug = CODIGO;
  return { url: `${LOJA}/kwanza`, hash: true, local: { 'ndombaxi.kwanza.session': JSON.stringify(reg) }, larguras: [360, 768, 1366],
    paginas: ['#/', '#/busca?q=artigo', '#/painel', '#/vendas', '#/mercado', '#/mercado/meus', '#/afiliacoes', '#/saques', '#/contas', '#/perfil', '#/preferencias', '#/mensagens', '#/compras', '#/guardados', '#/carrinho', '#/reclamacoes', `@${LOJA}/`, `@${LOJA}/${slug}`] };
}
const P = await plano();
const chrome = await abrirChrome();
const REGRAS = fs.readFileSync(new URL('./page-audit.js', import.meta.url), 'utf8');
const AXE = process.env.AXE && fs.existsSync(process.env.AXE) ? fs.readFileSync(process.env.AXE, 'utf8') : null;
const res = [];

/** Cada largura é um aparelho à parte (memória própria) e todas andam ao mesmo tempo. */
async function percorrer(w) {
  const movel = w < 768; const alt = movel ? 800 : w === 768 ? 1024 : w >= 1900 ? 1080 : 800; let n = 0;
  const pag = await chrome.pagina({ w, h: alt, movel, escuro: P.escuro, sessao: P.sessao, local: P.local, browserContextId: await chrome.contexto() }); const { ev } = pag;
  // Telemóvel com entalhe, como o iPhone 12 Pro com a app instalada (47 px em cima, 34 px em baixo)
  if (movel) await pag.s('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, topMax: 47, bottomMax: 34 } });
  await pag.ir(P.url); await sleep(3000);
  /** Espera até a página parar de mudar: texto e elementos iguais em 3 leituras (o arranque pode levar 25 s). */
  const assentar = async () => {
    let ant = '', iguais = 0; const t = Date.now();
    while (iguais < 3) {
      await sleep(300);
      const a = await ev(`(()=>{const t=document.body.innerText.trim();return {k:t.length+'|'+document.querySelectorAll('*').length,arranque:t.length<60&&/A carregar|^$/.test(t),ocupado:!!document.querySelector('[class*=skel],[aria-busy=true]')}})()`) ?? { k: 'x', arranque: true };
      const passou = Date.now() - t; if (passou > (a.arranque ? 25000 : 9000)) break;
      iguais = a.k === ant && !a.arranque && !a.ocupado ? iguais + 1 : 0; ant = a.k;
    }
    return Date.now() - t;
  };
  for (const pg of P.paginas) {
    pag.erros.length = 0; pag.rede.length = 0;
    if (pg.startsWith('@')) { await pag.ir(pg.slice(1)); await sleep(1500); }
    else if (P.hash) await ev(`scrollTo(0,0); location.hash=${JSON.stringify(pg)}`);
    else if (AREA === 'caixa') {
      let falhou = null;
      for (const p of PASSOS[pg]) {
        if (p === 'x') { await ev(`(()=>{const v=(e)=>e.getBoundingClientRect().width>0;const f=[...document.querySelectorAll(${JSON.stringify(FECHAR)})].filter(v).pop();f?.click()})()`); await sleep(350); continue; }
        if (p === '*6') { const t = await pag.esperar(`document.querySelectorAll('button.vtile').length>5`, 30_000); if (t === null) falhou = 'os produtos não apareceram'; await ev(`[...document.querySelectorAll('button.vtile:not([disabled])')].slice(0,6).forEach((b)=>b.click())`); await sleep(400); continue; }
        if (!(await ev(carregar(p)))) falhou = `não há «${p}»`;
        await sleep(450);
      }
      pag.falhou = falhou;
    } else {
      const [secao, ...toques] = pg.split('>'); pag.falhou = null;
      for (let k = 0; AREA === 'modulos' && k < 3; k++) if (await ev(`(()=>{const f=[...document.querySelectorAll(${JSON.stringify(FECHAR)})].filter((e)=>e.getBoundingClientRect().width>0).pop();f?.click();return !!f})()`)) await sleep(250); else break;
      await ev(`scrollTo(0,0); window.dispatchEvent(new CustomEvent('nx:go',{detail:${JSON.stringify(secao)}}))`);
      for (const t of toques) { let foi = false; for (let k = 0; k < 20 && !foi; k++) { await sleep(300); foi = await ev(carregar(t)); } if (!foi) pag.falhou = `não há «${t}»`; }
    }
    await pag.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(w * 0.45) + (n++ % 20), y: 5 }); // sem isto o painel bloqueia por inatividade; longe do menu, que ao abrir empurra a página
    const ms = await assentar(); const r = (await ev(REGRAS)) ?? { erro: 'a página não respondeu' };
    if (pag.falhou) r.erro = pag.falhou;
    r.titulo = await ev(`(document.querySelector('main h1, main h2, .pg-title, h1')?.innerText||'').slice(0,60)`);
    r.bloqueado = await ev(`/Sessão bloqueada/.test(document.body.innerText)`);
    if (AXE) { await ev(`${AXE};1`); r.axe = await ev(`axe.run(document,{resultTypes:['violations'],runOnly:['wcag2a','wcag2aa'],rules:{'meta-viewport':{enabled:false}}}).then(x=>x.violations.filter(v=>/serious|critical/.test(v.impact)).map(v=>v.id+' ('+v.nodes.length+') '+(v.nodes[0]?.target?.[0]??'')).map(s=>String(s).slice(0,120)))`); }
    const nome = `${pg.replace(/^@https?:\/\/[^/]+/, 'loja').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'inicio'}${P.escuro && RAMO ? '-escuro' : ''}-${w}`;
    await pag.foto(path.join(OUT, `${nome}.jpg`));
    res.push({ pagina: pg, w, ms, consola: [...new Set(pag.erros)].slice(0, 6), rede: [...new Set(pag.rede)].slice(0, 6), ...r }); process.stdout.write(`${w} ${pg} ${ms} ms\n`);
  }
  await pag.fechar();
}
await Promise.all(P.larguras.map(percorrer)); await chrome.fechar();
res.sort((a, b) => P.paginas.indexOf(a.pagina) - P.paginas.indexOf(b.pagina) || a.w - b.w);

/* ── relatório: GRAVE trava a alteração; AVISO fica registado para melhorar ── */
const grave = (r) => [r.erro, r.esmagados?.length && `campo esmagado: ${r.esmagados.slice(0, 2).join(' | ')}`, r.caixaDupla?.length && `caixa dentro de caixa: ${r.caixaDupla.slice(0, 2).join(' | ')}`, r.faixa && `faixa vazia de ${r.faixa} px no topo`, r.overflow && `deslocamento horizontal ${r.scrollW}/${r.W}: ${(r.culprits ?? []).slice(0, 2).join('; ')}`, r.overlap?.length && `tapados: ${r.overlap.slice(0, 2).join(' | ')}`, r.notch?.length && `debaixo das horas ou da risca: ${r.notch.slice(0, 3).join(' | ')}`, r.crus?.length && `campo sem estilo: ${r.crus.slice(0, 3).join(' | ')}`, AREA === 'modulos' && r.estreitos?.length && `campo onde não cabe nada: ${r.estreitos.slice(0, 3).join(' | ')}`, AREA === 'modulos' && r.cortados?.length && `cortado pelo cartão: ${r.cortados.slice(0, 3).join(' | ')}`, AREA === 'modulos' && r.axe?.length && `não se lê ou não se usa: ${r.axe.slice(0, 3).join(' | ')}`, AREA === 'modulos' && r.unlabeled?.length && `campo sem nome: ${r.unlabeled.slice(0, 2).join(' | ')}`, r.consola.length && `consola: ${r.consola[0]}`, r.suspeitos?.length && `texto estragado: ${r.suspeitos}`, r.textLen < 40 && 'página vazia', r.rede.some((x) => x.startsWith('5')) && `servidor: ${r.rede.find((x) => x.startsWith('5'))}`, r.bloqueado && 'ficou bloqueada'].filter(Boolean);
const aviso = (r) => [r.escondidos?.length && `botão escondido por um estilo: ${r.escondidos.slice(0, 4).join(' | ')}`, r.antigo?.length && `desenho antigo: ${r.antigo.slice(0, 3).join(' | ')}`, AREA !== 'modulos' && r.estreitos?.length && `campo estreito: ${r.estreitos.slice(0, 2).join(' | ')}`, AREA !== 'modulos' && r.cortados?.length && `cortado pelo cartão: ${r.cortados.slice(0, 2).join(' | ')}`, r.clipped?.length && `texto cortado: ${r.clipped.slice(0, 2).join(' | ')}`, r.brokenImg?.length && `imagem partida`, r.unlabeled?.length && `campo sem nome: ${r.unlabeled.slice(0, 2).join(' | ')}`, r.unnamedBtn?.length && `botão sem nome: ${r.unnamedBtn.slice(0, 2).join(' | ')}`, r.tinyText?.length && `letra < 11 px: ${r.tinyText[0]}`, r.smallTargets?.length && `toque pequeno (${r.smallTargets.length}): ${r.smallTargets[0]}`, r.english?.length && `inglês: ${r.english}`, r.axe?.length && `acessibilidade: ${r.axe.slice(0, 3).join(' | ')}`, r.rede.length && `rede: ${r.rede[0]}`, r.ms > 5000 && `lenta: ${r.ms} ms`].filter(Boolean);
const FICHA = path.resolve('qa/out/visual', RAMO ? `${AREA}-${RAMO}${P.escuro ? '-escuro' : ''}` : AREA);
fs.writeFileSync(`${FICHA}.json`, JSON.stringify(res, null, 1));
const L = (t) => String(t).replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 260);
const g = res.filter((r) => grave(r).length), a = res.filter((r) => aviso(r).length);
const md = [`## Percurso visual · ${AREA}${RAMO ? ` ${RAMO}` : ''}${P.escuro && RAMO ? ' (escuro)' : ''}: ${res.length} páginas, ${g.length} com falhas graves, ${a.length} com avisos`, '', '| | Página | Largura | O que está mal |', '|---|---|---|---|', ...res.flatMap((r) => [...grave(r).map((x) => `| ❌ | ${r.pagina} | ${r.w} | ${L(x)} |`), ...aviso(r).map((x) => `| ⚠️ | ${r.pagina} | ${r.w} | ${L(x)} |`)])].join('\n');
fs.writeFileSync(`${FICHA}.md`, md); console.log(md.split('\n').filter((l) => l.includes('❌')).join('\n')); console.log(md.split('\n')[0]);
process.exit(g.length ? 1 : 0);
