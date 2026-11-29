/**
 * Lógica do lançador. Vive num ficheiro EXTERNO (não inline) de propósito: o
 * protocolo `ndombaxi://` injeta uma CSP com `script-src 'self'` em todas as
 * páginas, o que BLOQUEIA scripts inline. Um script inline aqui não corria e os
 * cartões ficavam sem ação — foi exatamente o bug em que os cliques em
 * "Painel de Gestão" e "Caixa" não abriam nada. Servido de 'self', é permitido.
 *
 * Também: atalhos 1 (Gestão) e 2 (Caixa), estado da ligação e versão instalada.
 */
(function () {
  function pick(moduleId) {
    // `window.ndombaxi` vem do preload (contextBridge). Se faltar, avisamos em
    // vez de falhar em silêncio — assim um problema de ponte fica visível.
    if (window.ndombaxi && window.ndombaxi.settings && typeof window.ndombaxi.settings.setModule === 'function') {
      window.ndombaxi.settings.setModule(moduleId);
    } else {
      document.body.setAttribute('data-bridge', 'missing');
      alert('Não foi possível abrir o módulo (ponte do sistema indisponível). Feche e volte a abrir a aplicação; se persistir, contacte o suporte.');
    }
  }

  function net() {
    var pill = document.getElementById('net'), t = document.getElementById('net-t');
    if (!pill || !t) return;
    var on = navigator.onLine !== false;
    pill.className = on ? 'pill' : 'pill off';
    t.textContent = on ? 'Ligado à internet' : 'Sem internet — pode vender na mesma';
  }

  function wire() {
    var cards = document.querySelectorAll('.card');
    for (var i = 0; i < cards.length; i++) {
      (function (card) {
        card.addEventListener('click', function () { pick(card.getAttribute('data-module')); });
      })(cards[i]);
    }
    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (document.getElementById('ndx-update')) return; // atualização obrigatória no ecrã
      if (e.key === '1') pick('gestao');
      else if (e.key === '2') pick('caixa');
    });
    net();
    window.addEventListener('online', net);
    window.addEventListener('offline', net);
    var v = document.getElementById('ver');
    if (v && window.ndombaxi && typeof window.ndombaxi.version === 'function') {
      window.ndombaxi.version().then(function (x) { if (x) v.textContent = 'Versão ' + x; }, function () {});
    }
    // Marcador: prova que ESTE script correu sob a CSP do protocolo. Se a CSP
    // o bloqueasse (o bug dos módulos que não abriam), o atributo não existiria.
    document.documentElement.setAttribute('data-launcher', 'ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
