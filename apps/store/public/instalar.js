/*
 * INSTALAR COM UM TOQUE (Android, Windows, Mac com Chrome ou Edge). O navegador só autoriza a instalação depois de ler o
 * manifesto da app e de ter o ficheiro de serviço, e avisa UMA vez («beforeinstallprompt»). Pedir isso logo ao abrir a
 * página, antes da app, faz com que o toque em «Instalar» abra a janela do navegador na hora, em vez de mostrar passos.
 * Corre em todos os navegadores (ES5). Quem usa o aviso guardado é src/install/WebAppInstall.tsx.
 */
(function () {
  var W = window, D = document, N = navigator;
  if (!/^https?:$/.test(location.protocol) || W.Capacitor) return; // app antiga (APK): essa migra por outro caminho
  W.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); W.__lpsInstalar = e; });
  var kwanza = /^\/kwanza(\/|$)/.test(location.pathname) || /[?&]instalar=kwanza(&|$)/.test(location.search);
  if (!D.querySelector('link[rel="manifest"]')) {
    var l = D.createElement('link'); l.rel = 'manifest'; l.href = kwanza ? '/kwanza.webmanifest' : '/loja.webmanifest';
    D.getElementsByTagName('head')[0].appendChild(l);
  }
  if (N.serviceWorker) N.serviceWorker.register('/push-sw.js', { scope: '/' }).then(null, function () { /* sem ele, instala-se pelo menu */ });
})();
