/**
 * iPhone e iPad: a imagem que a Apple mostra ao abrir pelo ícone, enquanto a página ainda não chegou.
 * Sem ela a app abre num ecrã BRANCO, que com internet fraca dura vários segundos. A Apple exige o tamanho
 * exato de cada modelo; em vez de dezenas de ficheiros, desenha-se aqui para o ecrã deste aparelho. O iPhone
 * guarda-a no momento em que se toca em «Adicionar ao ecrã principal».
 * O logótipo fica no mesmo sítio e com o mesmo tamanho do ecrã de arranque (.arr no index.html): não salta.
 */
const LOGO = 80, RAIO = 20, ACIMA = 25;

export function appleSplash(icon: string, fundo: string, ipad: boolean): () => void {
  const links: HTMLLinkElement[] = []; let fora = false;
  const img = new Image();
  img.onload = () => {
    if (fora) return;
    const [a, b] = [Math.min(screen.width, screen.height), Math.max(screen.width, screen.height)];
    for (const [w, h, lado] of ipad ? [[a, b, 'portrait'], [b, a, 'landscape']] as const : [[a, b, 'portrait']] as const) {
      const href = desenhar(img, w, h, fundo); if (!href) return;
      const l = document.createElement('link'); l.rel = 'apple-touch-startup-image'; l.media = `(orientation: ${lado})`; l.href = href;
      document.head.appendChild(l); links.push(l);
    }
  };
  // Depois de a página estar pronta: nunca atrasa a abertura.
  const t = window.setTimeout(() => { img.src = icon; }, 1200);
  return () => { fora = true; window.clearTimeout(t); links.forEach((l) => l.remove()); };
}

function desenhar(img: HTMLImageElement, w: number, h: number, fundo: string): string | null {
  try {
    const k = window.devicePixelRatio || 1; const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d'); if (!g) return null;
    g.scale(k, k); g.fillStyle = fundo; g.fillRect(0, 0, w, h);
    const x = (w - LOGO) / 2, y = h / 2 - ACIMA - LOGO / 2, r = RAIO;
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + LOGO, y, x + LOGO, y + LOGO, r); g.arcTo(x + LOGO, y + LOGO, x, y + LOGO, r); g.arcTo(x, y + LOGO, x, y, r); g.arcTo(x, y, x + LOGO, y, r); g.closePath(); g.clip();
    g.imageSmoothingQuality = 'high'; g.drawImage(img, x, y, LOGO, LOGO);
    return c.toDataURL('image/png');
  } catch { return null; }
}
