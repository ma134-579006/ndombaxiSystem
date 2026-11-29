/**
 * Lógica do lançador móvel. Externo (não inline) por consistência com o
 * lançador do desktop: se um dia a WebView aplicar uma CSP `script-src 'self'`
 * (ou o Capacitor a apertar), um script inline deixaria de correr e os cartões
 * ficariam sem ação — o mesmo bug que os módulos que não abriam no Windows.
 *
 * O LANÇADOR é sempre o primeiro ecrã (escolher Gestão ou Caixa). Não há
 * auto-redirect: de dentro de cada módulo a seta de voltar regressa aqui.
 * NOTA (bug corrigido): os `data-go` apontam para `.../index.html` de propósito
 * (o html5mode do Capacitor reescreve `./gestao/` para o lançador).
 * Também: atalhos 1/2 (teclado físico), estado da ligação e versão instalada.
 */
(function () {
  function go(card) { if (card) location.href = card.getAttribute('data-go'); }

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
      cards[i].addEventListener('click', function () { go(this); });
    }
    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.altKey || e.metaKey || document.getElementById('ndx-update')) return;
      if (e.key === '1' || e.key === '2') go(document.querySelector('.card[data-key="' + e.key + '"]'));
    });
    net();
    window.addEventListener('online', net);
    window.addEventListener('offline', net);
    var v = document.getElementById('ver'), x = window.__NDOMBAXI_APP_VERSION__;
    if (v && typeof x === 'string' && x) v.textContent = 'Versão ' + x;
    document.documentElement.setAttribute('data-launcher', 'ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
