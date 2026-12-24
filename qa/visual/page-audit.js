(() => {
  const W = innerWidth;
  const vis = (el) => { const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = (el) => { let s = el.tagName.toLowerCase(); if (el.id) s += '#' + el.id; const c = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2); if (c.length) s += '.' + c.join('.'); const t = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40); return t ? `${s} «${t}»` : s; };
  const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.getBoundingClientRect().right <= W + 1) return true; } return false; };
  const inScrollerY = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 4) return true; } return false; };
  const out = { title: document.title, scrollW: document.documentElement.scrollWidth, W };
  // 1. Scroll horizontal e culpados
  const all = [...document.body.querySelectorAll('*')];
  out.overflow = out.scrollW > W + 1;
  out.culprits = all.filter((el) => { if (!vis(el)) return false; const r = el.getBoundingClientRect(); return (r.right > W + 2 || r.left < -2) && getComputedStyle(el).position !== 'fixed' && !inScroller(el); }).slice(0, 8).map((el) => `${name(el)} [${Math.round(el.getBoundingClientRect().left)}→${Math.round(el.getBoundingClientRect().right)}]`);
  // 2. Imagens partidas / sem alt
  const imgs = [...document.images].filter((i) => i.getAttribute('src'));
  out.brokenImg = imgs.filter((i) => i.complete && i.naturalWidth === 0 && vis(i)).slice(0, 6).map((i) => i.src.slice(0, 120));
  out.noAlt = imgs.filter((i) => !i.hasAttribute('alt') && vis(i)).length;
  // 3. Elementos clicáveis sobrepostos (não aninhados)
  const inter = all.filter((el) => el.matches('a[href],button,input:not([type=hidden]),select,textarea,[role=button]') && vis(el)).slice(0, 500);
  // A parte que se vê: dentro de listas que deslizam, o resto está recortado e não tapa nada.
  const visto = (el) => { const r = el.getBoundingClientRect(); let { left, top, right, bottom } = r; for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { if (getComputedStyle(p).overflowY === 'visible') continue; const q = p.getBoundingClientRect(); left = Math.max(left, q.left); top = Math.max(top, q.top); right = Math.min(right, q.right); bottom = Math.min(bottom, q.bottom); } return { left, top, right, bottom, width: right - left, height: bottom - top }; };
  const rects = inter.map(visto);
  // Menus e janelas abrem por cima da página, e o ✕ de uma linha (ou a câmara de um campo) está dentro dela: é de propósito.
  const camada = (el) => el.closest('[role=menu],[role=dialog],dialog,[popover],.vopts');
  const dentro = (a, b, ea, eb) => { const [p, g, ep] = a.width * a.height < b.width * b.height ? [a, b, ea] : [b, a, eb]; return p.width * p.height < g.width * g.height * .4 && p.left >= g.left - 1 && p.right <= g.right + 1 && p.top >= g.top - 1 && p.bottom <= g.bottom + 1 && ep.parentElement.contains(ep === ea ? eb : ea); };
  // Elementos flutuantes (cabeçalho fixo, botão de mensagens…) passam por cima do conteúdo ao rolar: não contam.
  const floating = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p).position; if (s === 'fixed' || s === 'sticky') return true; } return false; };
  // Cartão todo clicável: um botão vazio cobre-o e os outros botões ficam por cima. Só passa se o de cima receber mesmo o toque.
  const manto = (g, p, ep) => { if (g.tagName !== 'BUTTON' || g.childElementCount || g.textContent.trim() || getComputedStyle(g).position !== 'absolute' || !g.parentElement.contains(ep)) return false; const t = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2); return !t || ep.contains(t) || t.contains(ep); };
  const over = [];
  for (let i = 0; i < inter.length && over.length < 8; i++) for (let j = i + 1; j < inter.length && over.length < 8; j++) {
    const a = rects[i], b = rects[j];
    if (inter[i].contains(inter[j]) || inter[j].contains(inter[i])) continue;
    if (floating(inter[i]) !== floating(inter[j]) || camada(inter[i]) !== camada(inter[j]) || dentro(a, b, inter[i], inter[j]) || manto(inter[i], b, inter[j]) || manto(inter[j], a, inter[i])) continue;
    const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (ix > 6 && iy > 6) {
      // só conta se o de cima tapa mesmo o outro no ponto central da interseção
      const cx = Math.max(a.left, b.left) + ix / 2, cy = Math.max(a.top, b.top) + iy / 2;
      if (cy < 0 || cy > innerHeight) continue;
      const top = document.elementFromPoint(cx, cy);
      // Só conta se os DOIS se veem de facto (cada um recebe o clique no seu próprio centro): menus fechados não contam.
      const hit = (el, r) => { const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (el.contains(t) || t.contains(el)); };
      if (top && (inter[i].contains(top) || inter[j].contains(top)) && hit(inter[i], a) && hit(inter[j], b)) over.push(`${name(inter[i])} × ${name(inter[j])}`);
    }
  }
  out.overlap = over;
  // 4. Alvos de toque pequenos (telemóvel)
  out.smallTargets = W < 768 ? inter.filter((el, k) => { const r = el.getBoundingClientRect(); if (el.closest('p,li') && el.tagName === 'A' && getComputedStyle(el).display === 'inline') return false; return r.height < 30 || r.width < 30; }).slice(0, 10).map((el) => `${name(el)} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`) : [];
  // 4b. Entalhe do iPhone: nada que se toca pode ficar debaixo das horas nem da risca de baixo
  const medida = (lado) => { const d = document.createElement('div'); d.style.cssText = `position:fixed;height:0;padding-top:env(safe-area-inset-${lado},0px)`; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; };
  const cima = medida('top'), baixo = medida('bottom');
  const fixo = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).position === 'fixed') return true; return false; };
  out.notch = cima ? inter.filter((el) => { const r = visto(el); if (r.width < 4 || r.height < 4) return false; if (r.top < cima - 1 && r.bottom > 0) return true; return fixo(el) && !inScrollerY(el) && r.bottom > innerHeight - baixo + 6 && r.top < innerHeight; }).slice(0, 6).map((el) => `${name(el)} (${Math.round(el.getBoundingClientRect().top)} px)`) : [];
  // 5. Texto minúsculo
  const textEls = all.filter((el) => el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1) && vis(el));
  out.tinyText = textEls.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 11).slice(0, 6).map((el) => `${name(el)} ${getComputedStyle(el).fontSize}`);
  // 6. Texto cortado sem reticências
  out.clipped = textEls.filter((el) => { const s = getComputedStyle(el); return el.scrollWidth > el.clientWidth + 2 && /(hidden|clip)/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && el.clientWidth > 1; }).slice(0, 6).map(name);
  // 7. Campos sem nome acessível
  out.unlabeled = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')].filter((el) => vis(el) && !el.labels?.length && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.getAttribute('title')).slice(0, 6).map(name);
  // 8. Botões sem texto nem nome
  out.unnamedBtn = [...document.querySelectorAll('button,[role=button],a[href]')].filter((el) => vis(el) && !(el.textContent || '').trim() && !el.getAttribute('aria-label') && !el.getAttribute('title') && !el.querySelector('img[alt]:not([alt=""]),svg title')).slice(0, 6).map(name);
  // 8b. Campos com a moldura cinzenta crua do navegador (esquecidos dos nossos estilos) ou onde não cabe um número
  const campos = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]),select,textarea')].filter(vis);
  out.crus = campos.filter((el) => { const s = getComputedStyle(el); return s.borderTopStyle !== 'none' && parseFloat(s.borderTopWidth) > 0 && s.borderTopColor === 'rgb(118, 118, 118)'; }).slice(0, 6).map(name);
  out.estreitos = campos.filter((el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return r.right > 0 && r.left < W && el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) < 26; }).slice(0, 6).map((el) => `${name(el)} ${el.clientWidth}px`);
  // 8b2. Campo esmagado na altura, ou caixa dentro de caixa (o campo e o que o envolve, ambos com moldura e do mesmo tamanho)
  out.esmagados = campos.filter((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < W && r.height < 26; }).slice(0, 6).map((el) => `${name(el)} ${Math.round(el.getBoundingClientRect().height)}px`);
  const moldura = (el) => { const s = getComputedStyle(el); return s.borderTopStyle !== 'none' && parseFloat(s.borderTopWidth) > 0 && !/, 0\)$|transparent/.test(s.borderTopColor); };
  out.caixaDupla = campos.filter((el) => { const p = el.parentElement; return p && moldura(el) && moldura(p) && p.getBoundingClientRect().height < el.getBoundingClientRect().height + 14; }).slice(0, 6).map(name);
  // 8b3. Desenho antigo que não volta: vidro desfocado, letras em degradê, degradês cónicos, manchas roxas de fundo, riscas laterais e faixas no topo dos cartões
  out.antigo = all.filter((el) => { if (!vis(el)) return false; const s = getComputedStyle(el), r = el.getBoundingClientRect(), f = s.backgroundImage; if (r.width < 60 || r.height < 20) return false;
    if (parseFloat(s.borderLeftWidth) >= 3 && parseFloat(s.borderRightWidth) <= 1 && !/, 0\)$|transparent/.test(s.borderLeftColor) && r.width > 120 && !el.closest('nav,aside,.sidebar,.inv-tabs,[role=tablist],blockquote')) return true; // risca lateral
    if (parseFloat(s.borderTopWidth) >= 3 && parseFloat(s.borderBottomWidth) <= 1 && !/, 0\)$|transparent/.test(s.borderTopColor) && r.width > 120 && r.height > 48 && !el.closest('nav,aside,.sidebar,.inv-tabs,.fx-tabs,[role=tablist],table,footer')) return true; // faixa no topo do cartão
    return (/blur/.test(s.backdropFilter || '') && !el.matches('dialog,[popover]')) || (s.webkitBackgroundClip === 'text') || /conic-gradient/.test(f) || (/radial-gradient/.test(f) && r.width * r.height > W * 200) || /rgb\((123, 92, 255|124, 58, 237|139, 92, 246|168, 85, 247)/.test(f); }).slice(0, 6).map(name);
  // 8b4. Faixa vazia por cima do conteúdo do painel
  const pa = document.querySelector('.admin .content > .page-anim');
  if (pa && W > 760) { const t = pa.getBoundingClientRect().top, p = Math.min(...[...pa.querySelectorAll('*')].filter((el) => vis(el) && !el.closest('.print-only') && (textEls.includes(el) || el.matches('input,button,img,.card,.fx-card,[class*=stat]') || (el.offsetWidth > 200 && el.offsetHeight > 24 && !/, 0\)$|transparent/.test(getComputedStyle(el).backgroundColor)))).map((el) => el.getBoundingClientRect().top)); out.faixa = pa.parentElement.scrollTop < 4 && Number.isFinite(p) && p - t > 50 ? Math.round(p - t) : 0; }
  // 8b5. Botões que existem na página mas que um estilo esconde (os leitos da clínica não tinham «Internar» nem «Alta» à vista)
  out.escondidos = [...document.querySelectorAll('.admin .content button, .modal button, .admin .content a[href]')].filter((el) => (el.textContent || '').trim() && el.getBoundingClientRect().width === 0 && !el.closest('[hidden],details:not([open]),dialog:not([open]),.print-only,.vd-crumbbar,.vd-filters,.doc-filters,.flt-toggle,[aria-hidden=true],[inert]')).slice(0, 8).map(name);
  // 8c. Botões e campos cortados pelo cartão onde estão (o cartão esconde o que sai e a página não desliza: ninguém dava por isso)
  out.cortados = inter.filter((el) => { const r = el.getBoundingClientRect(); for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX)) return false; if (/(hidden|clip)/.test(s.overflowX)) return r.right > p.getBoundingClientRect().right + 3 && r.left < p.getBoundingClientRect().right; } return false; }).slice(0, 6).map(name);
  // 9. Texto (palavras) para procurar erros de português / placeholders
  const txt = document.body.innerText || '';
  out.suspeitos = [...new Set([...(txt.match(/\b(undefined|null|NaN|lorem ipsum|Invalid Date)\b/gi) || []), ...(txt.match(/\bTODO\b|\[object Object\]/g) || [])])];
  out.english = [...new Set((txt.match(/\b(Loading|Submit|Cancel|Search|Sign in|Sign up|Error|Settings|Password|Welcome|Next|Back)\b/g) || []))];
  out.h1 = [...document.querySelectorAll('h1')].filter(vis).length;
  out.textLen = txt.length;
  return out;
})()
