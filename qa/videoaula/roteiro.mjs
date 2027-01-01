/**
 * ROTEIRO DA VIDEOAULA: o que se vê (legenda) e o que se ouve (fala) em cada passo, para cada ecrã da Apple.
 * As cenas vêm das fotografias verdadeiras (qa/iphone/Testes/VideoTests.swift → cenas.json); se amanhã a Apple mudar
 * outra vez os botões, fotografa-se a versão nova e acrescenta-se aqui a frase do passo 1.
 */
/** `site`: a página que se fotografa; `pronto`: como se sabe que já abriu; `publico`: a app (apps/…/public) que tem o ícone. */
export const APPS = {
  kwanza: { nome: 'LPS Kwanza', publico: 'store', site: 'https://loja.lpsvendas.com.de/kwanza', pronto: `document.querySelector('.kk-head')&&[...document.images].filter(i=>i.complete&&i.naturalWidth).length>3`, dito: 'éle pê ésse Cuanza', icone: 'kwanza-icon-512.png', fim: ['Toque no ícone e boas compras!', 'A partir de agora, é só tocar no ícone para abrir. Boas compras!'] },
  loja: { nome: 'LPS Loja', publico: 'store', site: 'https://loja.lpsvendas.com.de/', pronto: `document.querySelector('.sp-hero,#root button')`, dito: 'éle pê ésse Loja', icone: 'loja-icon-512.png', fim: ['Toque no ícone para abrir a sua loja', 'A partir de agora, é só tocar no ícone para abrir a sua loja. Até já!'] },
  vendas: { nome: 'LPS Vendas', publico: 'web', site: 'https://admin.lpsvendas.com.de/?entrar=1', pronto: `document.querySelector('.va-card')&&document.querySelector('.va-logo')?.naturalWidth`, dito: 'éle pê ésse Vendas', icone: 'apple-icon-512.png', fim: ['Toque no ícone e entre na sua conta', 'A partir de agora, é só tocar no ícone e entrar na sua conta. Bom trabalho!'] },
  caixa: { nome: 'LPS Caixa', publico: 'pos', site: 'https://caixa.lpsvendas.com.de/?entrar=1', pronto: `document.querySelector('.va-card')&&document.querySelector('.va-logo')?.naturalWidth`, dito: 'éle pê ésse Caixa', icone: 'apple-icon-512.png', fim: ['Toque no ícone e comece a vender', 'A partir de agora, é só tocar no ícone para abrir a sua caixa. Boas vendas!'] },
};
const PRIMEIRO = {
  'iphone-antigo': [ // até ao iOS 18 o «Partilhar» está sempre à vista
   'Toque em Partilhar, em baixo ao centro', 'Com o site aberto no Safari, toque no botão Partilhar, em baixo, ao centro. É o quadrado com uma seta para cima.'],
  'iphone-26-safari': ['Toque nos três pontos, em baixo à direita', 'Com o site aberto no Safari, toque nos três pontinhos, em baixo, à direita.'],
  'iphone-27-safari': ['Toque nas três linhas, à esquerda do endereço', 'Com o site aberto no Safari, toque no botão com três linhas, em baixo, à esquerda do endereço.'],
  ipad: ['Toque em Partilhar, em cima à direita', 'Com o site aberto no Safari, toque no botão Partilhar, em cima, à direita. É o quadrado com uma seta para cima.'],
  chrome: ['Toque em Partilhar, na barra do endereço', 'Com o site aberto no Chrome, toque no botão Partilhar, em cima, à direita, dentro da barra do endereço.'],
  mac: ['Clique em Partilhar, em cima à direita', 'Com o site aberto no Safari, clique no botão Partilhar, em cima, à direita. É o quadrado com uma seta para cima.'],
};
const APARELHO = { iphone: 'iPhone', ipad: 'iPad', mac: 'Mac' };
/** `id`: iphone-27-safari… · `tem`: nomes das cenas fotografadas. Devolve os passos por ordem. */
export function roteiro(app, id, tem) {
  const a = APPS[app]; const [ap, v, nav] = id.split('-'); const no = APARELHO[ap]; const um = PRIMEIRO[nav === 'chrome' ? 'chrome' : ap === 'iphone' && Number(v) < 26 ? 'iphone-antigo' : id] ?? PRIMEIRO[ap];
  const P = [{ cena: 'capa', txt: `Pôr o ${a.nome} no seu ${no}`, fala: `Olá! Vou mostrar-lhe como pôr o ${a.dito} no seu ${no}. É rápido, e só precisa de o fazer uma vez.` }, { cena: '1-site', txt: um[0], fala: um[1] }];
  if (ap === 'mac') P.push({ cena: '2-folha', txt: 'Clique em Adicionar à Dock', fala: 'Na lista que abriu, clique em Adicionar à Dock.' }, { cena: '3-nome', txt: 'Clique em Adicionar', fala: 'Agora, clique em Adicionar.' }, { cena: '4-dock', txt: `O ${a.nome} já está na Dock`, fala: `Pronto! O ${a.dito} já está na Dock, em baixo no ecrã.` }, { cena: '5-app', txt: a.fim[0].replace('Toque', 'Clique'), fala: a.fim[1].replace('tocar', 'clicar'), fim: true });
  else {
    if (tem.includes('2-menu')) P.push({ cena: '2-menu', txt: 'Toque em Partilhar', fala: 'No menu que abriu, toque em Partilhar.' });
    // Até ao iOS 18 a folha abre a meio e a lista sobe com o dedo; do iOS 26 em diante há o botão «Ver mais».
    if (tem.includes('3-folha') && Number(v) < 13) P.push({ cena: '3-folha', txt: 'Deslize a fila de baixo para o lado', fala: 'Agora, na fila de baixo, deslize para o lado, para ver todas as opções.', gesto: 'lado' }); // até ao iOS 12 são ícones em fila
    else if (tem.includes('3-folha') && Number(v) < 26) P.push({ cena: '3-folha', txt: 'Deslize a lista para cima', fala: 'Agora, deslize a lista para cima, para ver todas as opções.', gesto: 'cima' });
    else if (tem.includes('3-folha')) P.push({ cena: '3-folha', txt: 'Toque no último botão da fila de baixo', fala: 'Agora, na fila de baixo, toque no último botão, para ver a lista toda.' });
    P.push({ cena: '4-lista', txt: 'Toque em Adicionar ao ecrã principal', fala: Number(v) < 13 ? 'Toque em Adicionar ao ecrã principal.' : tem.includes('3-folha') ? 'Procure Adicionar ao ecrã principal, e toque nessa linha.' : 'Desça a lista até encontrar Adicionar ao ecrã principal, e toque nessa linha.' },
      { cena: '5-nome', txt: 'Toque em Adicionar, em cima à direita', fala: Number(v) >= 26 ? 'Deixe ligado Abrir como aplicação web, e toque em Adicionar, em cima, à direita.' : 'Por fim, toque em Adicionar, em cima, à direita.' },
      { cena: '6-ecra', txt: `O ${a.nome} já está no ecrã principal`, fala: `Pronto! O ${a.dito} já está no seu ecrã principal. Se ele não aparecer logo, passe para a página ao lado.` },
      { cena: '7-app', txt: a.fim[0], fala: a.fim[1], fim: true });
  }
  return P.filter((p) => p.cena === 'capa' || tem.includes(p.cena));
}
