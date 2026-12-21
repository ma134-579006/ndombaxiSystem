/**
 * Atualização obrigatória NO LANÇADOR (o primeiro ecrã: escolher Gestão ou Caixa).
 *
 * ATUALIZAÇÃO AUTOMÁTICA (regra permanente do produto): quando há versão nova,
 * o ecrã mostra uma barra 0–100 % com os MB reais e descarrega-a SOZINHO; no
 * fim a app fecha e reabre já na versão nova.
 *   • Windows (Electron): o processo principal descarrega o instalador oficial
 *     (`ndombaxi.update.install`), corre-o em silêncio e reabre a app;
 *   • Android (Capacitor): o plugin nativo `LpsUpdater` descarrega o APK oficial
 *     e abre o instalador do sistema (o Android exige um toque em «Instalar»);
 *     depois a app reabre sozinha.
 * Apps sem esta capacidade mantêm o botão para a página oficial de downloads.
 *
 * Histórico (2026-11-27): a verificação só corria dentro da Gestão e da Caixa —
 * quem ficava no lançador nunca via a atualização. O mesmo ficheiro serve o
 * Windows e o Android (copiado para o desktop por prepare-resources.mjs).
 *
 * Regras (iguais a @nexus/update-core): sem resposta do servidor não se tranca;
 * só uma versão MAIOR do canal de produção tranca; só se instala de releases
 * oficiais do GitHub do projeto. ES5 de propósito: corre em WebViews antigas.
 */
(function () {
  var OFFICIAL_PAGE = 'https://lpsvendas.com.de/baixar';
  var OFFICIAL_RELEASES = 'https://github.com/ma134-579006/ndombaxiSystem/releases/download/';
  var EVERY_MS = 30 * 1000; // tempo real
  var shown = false;

  function cmp(a, b) {
    var pa = String(a).split('.'), pb = String(b).split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
      if (d !== 0) return d < 0 ? -1 : 1;
    }
    return 0;
  }
  var VER = /^\d+(\.\d+)*$/;

  function mb(bytes) {
    var v = Math.max(0, bytes) / (1024 * 1024);
    return v.toFixed(v >= 100 ? 0 : 1).replace('.', ',') + ' MB';
  }

  /**
   * opts: { installed, version, total, android, install(onProgress, done), manual() }
   * `install` ausente → app antiga: só o botão para a página de downloads.
   */
  function show(opts) {
    if (shown) return;
    shown = true;
    function el(tag, css, text) { var e = document.createElement(tag); e.style.cssText = css; if (text) e.textContent = text; return e; }
    var wrap = el('div', 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;'
      + 'padding:20px;background:rgba(6,10,21,.94);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;');
    wrap.setAttribute('role', 'alertdialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Atualização obrigatória');
    wrap.id = 'ndx-update';
    var card = el('div', 'width:100%;max-width:420px;max-height:100%;overflow:auto;background:#0f1630;border:1px solid rgba(255,255,255,.12);'
      + 'border-radius:18px;padding:24px;color:#e2e8f0;box-shadow:0 20px 60px rgba(0,0,0,.5);text-align:center;');
    card.appendChild(el('div', 'font-size:13px;font-weight:700;letter-spacing:.04em;color:#94a3b8;text-transform:uppercase;', 'LPS Vendas'));
    card.appendChild(el('h1', 'font-size:22px;font-weight:700;color:#fff;margin:8px 0 10px;', 'Nova versão disponível'));
    card.appendChild(el('p', 'font-size:15px;line-height:1.5;color:#cbd5e1;margin:0 0 18px;',
      !opts.install ? 'Para continuar é obrigatório atualizar.'
        : opts.android ? 'A atualizar automaticamente. No fim, toque em «Instalar».'
          : 'A atualizar automaticamente. A app vai fechar e reabrir sozinha.'));
    var vers = el('div', 'display:flex;gap:10px;margin-bottom:20px;');
    function box(label, value, hi) {
      var b = el('div', 'flex:1;min-width:0;padding:10px;border-radius:12px;background:' + (hi ? 'rgba(67,83,255,.22)' : 'rgba(255,255,255,.06)') + ';');
      b.appendChild(el('div', 'font-size:12px;color:#94a3b8;', label));
      b.appendChild(el('div', 'font-size:17px;font-weight:700;color:#fff;overflow-wrap:anywhere;', value));
      return b;
    }
    vers.appendChild(box('Versão instalada', opts.installed, false));
    vers.appendChild(box('Nova versão', opts.version, true));
    card.appendChild(vers);
    var btnCss = 'width:100%;padding:14px;border:0;border-radius:12px;background:#2430e8;color:#fff;font-size:16px;font-weight:700;cursor:pointer;';

    if (!opts.install) {
      var btn = el('button', btnCss, 'Atualizar Agora');
      btn.type = 'button';
      btn.addEventListener('click', function () { btn.disabled = true; opts.manual(); });
      card.appendChild(btn);
    } else {
      // ── Barra 0–100 % ────────────────────────────────────────────────
      var head = el('div', 'display:flex;justify-content:space-between;align-items:baseline;gap:10px;font-size:14px;font-weight:600;text-align:left;');
      var label = el('span', 'min-width:0;', 'A descarregar…');
      var pctEl = el('span', 'font-size:22px;font-weight:800;color:#fff;', '0%');
      head.appendChild(label); head.appendChild(pctEl);
      var track = el('div', 'margin-top:10px;height:12px;border-radius:999px;background:rgba(255,255,255,.10);overflow:hidden;');
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-label', 'Progresso da atualização');
      var bar = el('div', 'width:0;height:100%;border-radius:999px;background:linear-gradient(90deg,#2430E8,#22d3ee);transition:width .25s ease;');
      track.appendChild(bar);
      var sizeEl = el('div', 'margin-top:8px;font-size:13px;color:#94a3b8;text-align:left;', opts.total ? '0 MB de ' + mb(opts.total) : '');
      var errEl = el('div', 'margin-top:12px;font-size:14px;color:#fca5a5;display:none;');
      var retry = el('div', 'margin-top:8px;font-size:13px;color:#cbd5e1;text-align:left;display:none;', '');
      var manualBtn = el('button', 'display:none;margin:12px auto 0;background:transparent;border:0;color:#c7d2fe;font-size:14px;text-decoration:underline;cursor:pointer;', 'Descarregar manualmente');
      manualBtn.type = 'button';
      manualBtn.addEventListener('click', function () { opts.manual(); });
      card.appendChild(head); card.appendChild(track); card.appendChild(sizeEl);
      card.appendChild(errEl); card.appendChild(retry); card.appendChild(manualBtn);

      var running = false;
      var finished = false; // instalador lançado: não volta a descarregar
      var waitingNet = false; // só a falta de rede faz retomar sozinho quando ela volta
      var askedPermission = false; // Android: ao voltar da definição de permissão, retoma
      var lastTotal = opts.total || 0;
      // Sem botões: depois de uma falha volta a tentar SOZINHO (5 s, 10 s, 20 s… até 60 s).
      var fails = 0;
      var retryTimer = null;
      var scheduleRetry = function () {
        fails++;
        if (fails > 5) askedPermission = true; // 5 tentativas seguidas: depois só ao voltar à app
        if (askedPermission) {
          // Falta a permissão (Android): retoma sozinho ao voltar à app, sem insistir.
          retry.textContent = 'Volta a tentar sozinha quando regressar à app.';
          retry.style.display = 'block';
          return;
        }
        var left = Math.min(60, 5 * Math.pow(2, fails - 1));
        if (retryTimer) clearInterval(retryTimer);
        retry.textContent = 'Nova tentativa automática em ' + left + ' s…';
        retry.style.display = 'block';
        if (fails >= 3) manualBtn.style.display = 'block';
        retryTimer = setInterval(function () {
          left--;
          if (left <= 0) { clearInterval(retryTimer); retryTimer = null; askedPermission = false; start(); return; }
          retry.textContent = 'Nova tentativa automática em ' + left + ' s…';
        }, 1000);
      };
      var setPct = function (received, total) {
        var t = total || lastTotal;
        if (t) lastTotal = t;
        var pct = t > 0 ? Math.min(100, Math.floor(received / t * 100)) : 0;
        bar.style.width = pct + '%';
        pctEl.textContent = pct + '%';
        track.setAttribute('aria-valuenow', String(pct));
        sizeEl.textContent = t > 0 ? mb(received) + ' de ' + mb(t) : mb(received);
      };
      var start = function () {
        if (running || finished) return;
        if (navigator.onLine === false) { waitingNet = true; label.textContent = 'À espera de ligação à internet…'; return; }
        waitingNet = false;
        running = true;
        if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
        errEl.style.display = 'none'; retry.style.display = 'none'; manualBtn.style.display = 'none';
        bar.style.background = 'linear-gradient(90deg,#2430E8,#22d3ee)';
        label.textContent = 'A descarregar a versão ' + opts.version;
        opts.install(setPct, function (err) {
          running = false;
          if (!err) {
            finished = true;
            setPct(lastTotal || 1, lastTotal || 1);
            label.textContent = opts.android
              ? 'A instalar… a app vai reabrir sozinha (se o Android pedir, confirme)'
              : 'A instalar… a app vai fechar e reabrir sozinha';
            return;
          }
          askedPermission = /Instalar apps desconhecidas/.test(err);
          label.textContent = 'Não foi possível concluir a atualização';
          bar.style.background = '#ef4444';
          errEl.textContent = err;
          errEl.style.display = 'block';
          scheduleRetry();
        });
      };
      window.addEventListener('online', function () { if (waitingNet) start(); });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible' || running) return;
        if (askedPermission) { askedPermission = false; if (retryTimer) { clearInterval(retryTimer); retryTimer = null; } start(); return; }
        if (finished && opts.android) {
          // Voltou à app ainda na versão antiga → o instalador do sistema foi cancelado.
          finished = false;
          label.textContent = 'A instalação não foi concluída';
          errEl.textContent = 'Na próxima vez que voltar à app, toque em «Instalar».';
          askedPermission = true; // cancelado de propósito: não descarrega de novo sozinho
          errEl.style.display = 'block';
          scheduleRetry();
          return;
        }
      });
      setTimeout(start, 300);
    }
    wrap.appendChild(card);
    document.body.appendChild(wrap);
    document.documentElement.setAttribute('data-update', 'mandatory');
  }

  // ── Windows (Electron): o processo principal pergunta, descarrega e instala.
  function desktopCheck(u) {
    u.check().then(function (d) {
      if (!d || d.state !== 'mandatory' || !d.release) return;
      // Falha FECHADA: só instala sozinho com instalador oficial E SHA-256 publicado.
      var canInstall = typeof u.install === 'function' && typeof d.release.downloadUrl === 'string'
        && typeof d.release.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(d.release.sha256);
      show({
        installed: d.current || '',
        version: d.release.version,
        total: d.release.fileSize || 0,
        manual: function () { u.openDownloadPage(); },
        install: canInstall ? function (onProgress, done) {
          var off = typeof u.onProgress === 'function' ? u.onProgress(function (p) { onProgress(p.received, p.total); }) : null;
          u.install().then(function (r) {
            if (off) off();
            done(r && r.ok ? null : ((r && r.error) || 'Falha ao atualizar'));
          }, function () { if (off) off(); done('Falha ao atualizar'); });
        } : null,
      });
    }, function () { /* sem resposta: não se tranca */ });
  }

  // ── Android (Capacitor).
  function androidInstaller(url, size, sha256) {
    var cap = window.Capacitor, plugin = cap && cap.Plugins && cap.Plugins.LpsUpdater;
    if (!plugin || typeof url !== 'string' || url.indexOf(OFFICIAL_RELEASES) !== 0 || !/\.apk$/i.test(url)) return null;
    if (!/^[0-9a-f]{64}$/i.test(sha256 || '')) return null; // sem SHA-256 publicado → botão manual
    return function (onProgress, done) {
      plugin.canInstall().then(function (r) {
        if (r && r.allowed === false) {
          plugin.openInstallPermission();
          done('Permita «Instalar apps desconhecidas» para o LPS e volte à app.');
          return;
        }
        var sub = plugin.addListener('progress', function (p) { onProgress(p.received, p.total || size); });
        // O nativo obtém a versão, o endereço e o SHA-256 da API oficial.
        plugin.install().then(function () {
          Promise.resolve(sub).then(function (s) { if (s && s.remove) s.remove(); });
          done(null);
        }, function (e) {
          Promise.resolve(sub).then(function (s) { if (s && s.remove) s.remove(); });
          done((e && e.message) || 'Falha ao descarregar');
        });
      }, function () { done('Falha ao preparar a atualização'); });
    };
  }

  function mobileCheck() {
    var installed = window.__NDOMBAXI_APP_VERSION__, api = window.__NDOMBAXI_API_URL__;
    var platform = window.__NDOMBAXI_APP_PLATFORM__ || 'android';
    if (typeof installed !== 'string' || !VER.test(installed)) return;
    // O do build, o Render, o Railway (reserva) e, por fim, a ponte do site (Android antigo sem o certificado ISRG).
    var bases = [api, 'https://ndombaxi-api-bwwr.onrender.com', 'https://api-production-eb240263.up.railway.app', 'https://admin.lpsvendas.com.de/papi']
      .filter(function (b, i, all) { return typeof b === 'string' && /^https:\/\//.test(b) && all.indexOf(b) === i; });
    tryBase(0);
    function tryBase(i) {
      if (i >= bases.length) return;
      var xhr = new XMLHttpRequest();
      xhr.open('GET', bases[i].replace(/\/$/, '') + '/downloads/latest?chave=1&platform=' + encodeURIComponent(platform) + '&_=' + Date.now());
      xhr.timeout = 10000;
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.onerror = xhr.ontimeout = function () { tryBase(i + 1); };
      xhr.onload = function () {
        if (xhr.status !== 200) { tryBase(i + 1); return; }
        var r; try { r = JSON.parse(xhr.responseText); } catch (e) { return; }
        if (!r || r.platform !== platform || typeof r.version !== 'string' || !VER.test(r.version)) return;
        if (r.channel && r.channel !== 'production') return;
        if (cmp(installed, r.version) >= 0) return;
        var page = typeof r.downloadPageUrl === 'string' && /^https:\/\/\S+$/i.test(r.downloadPageUrl) ? r.downloadPageUrl : OFFICIAL_PAGE;
        var size = typeof r.fileSize === 'number' && r.fileSize > 0 ? r.fileSize : 0;
        var sha = typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? r.sha256.toLowerCase() : '';
        show({
          installed: installed,
          version: r.version,
          total: size,
          android: true,
          install: androidInstaller(r.downloadUrl, size, sha),
          manual: function () {
            window.open(page, '_blank');
            var cap = window.Capacitor, exit = cap && cap.Plugins && cap.Plugins.App && cap.Plugins.App.exitApp;
            if (exit) setTimeout(function () { exit(); }, 1200);
          },
        });
      };
      xhr.send();
    }
  }

  function run() {
    if (shown) return;
    var u = window.ndombaxi && window.ndombaxi.update;
    if (u && typeof u.check === 'function') desktopCheck(u); else mobileCheck();
  }

  function start() {
    setTimeout(run, 800);
    setInterval(function () { if (document.visibilityState !== 'hidden') run(); }, EVERY_MS + Math.floor(Math.random() * 10000));
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') run(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
