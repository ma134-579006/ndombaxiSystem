/*
 * ARRANQUE SEM ECRÃ BRANCO. Corre em todos os navegadores (ES5) e antes da app.
 *  - Um telemóvel com a página antiga em memória pede um ficheiro que a versão nova já apagou: a app não
 *    arrancava e ficava em branco. Aqui recarrega-se sozinha (no máximo 2 vezes).
 *  - Internet muito lenta ou sem resposta: diz o que se passa e dá um botão, em vez de não mostrar nada.
 * O ecrã de arranque está no index.html, marcado com data-arranque; a app substitui-o quando abre.
 * Ficheiro à parte por causa da CSP. Mantenha IGUAL em apps/store, apps/pos e apps/web.
 */
(function () {
  var W = window, D = document, K = 'lps.arranque';
  function ecra() { return D.querySelector('#root [data-arranque]'); }
  function vezes(n) { try { if (n === undefined) return Number(sessionStorage.getItem(K) || 0); sessionStorage.setItem(K, String(n)); return n; } catch (e) { return 9; } }
  function limpo() { return location.pathname + location.search.replace(/([?&])_r=\d+(&|$)/, function (_, a, b) { return b ? a : ''; }); }
  function deNovo() { var u = limpo(); location.replace(u + (u.indexOf('?') < 0 ? '?' : '&') + '_r=' + new Date().getTime() + location.hash); }
  function aviso(texto) {
    var e = ecra(); if (!e || e.getAttribute('data-aviso')) return;
    e.setAttribute('data-aviso', '1');
    var s = e.querySelector('span'); if (s) s.textContent = texto;
    var b = D.createElement('button'); b.type = 'button'; b.textContent = 'Tentar de novo';
    b.style.cssText = 'min-height:46px;padding:0 24px;border:0;border-radius:12px;background:#f0a500;color:#1b1403;font:700 16px system-ui,sans-serif';
    b.onclick = function () { vezes(0); deNovo(); };
    (s ? s.parentNode : e).appendChild(b);
  }
  W.addEventListener('error', function (ev) {
    var t = ev.target;
    if (!t || t === W || !/^(SCRIPT|LINK)$/.test(t.tagName || '') || !/\/assets\/index-/.test(t.src || t.href || '')) return;
    var n = vezes();
    if (n < 2) { vezes(n + 1); deNovo(); } else aviso('Não foi possível abrir. Verifique a internet.');
  }, true);
  setTimeout(function () { aviso('A internet está lenta. Ainda estamos a abrir…'); }, 25000);
  // Abriu: esquece as tentativas e limpa o endereço.
  var t = setInterval(function () {
    if (ecra() || !D.getElementById('root')) return;
    clearInterval(t); vezes(0);
    if (/[?&]_r=\d+/.test(location.search)) try { history.replaceState(history.state, '', limpo() + location.hash); } catch (e) { /* navegador antigo */ }
  }, 500);
})();
