"""Novo logótipo LPS Vendas: símbolo geométrico + wordmark em Plus Jakarta Sans (OFL) convertida em contornos."""
import sys, io
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

FONT, OUT = sys.argv[1], sys.argv[2]

NAVY = '#0A1F5C'
BLUE = '#1D4ED8'


def inst(w):
    f = TTFont(FONT)
    return instantiateVariableFont(f, {'wght': w})


def word(font, text, size, x0, y0, track=0.0):
    """Devolve (path d, largura) do texto com base em y0 (linha de base)."""
    gs = font.getGlyphSet(); cmap = font.getBestCmap(); upm = font['head'].unitsPerEm
    sc = size / upm
    kern = {}
    d = []
    x = x0
    names = [cmap[ord(c)] for c in text]
    for i, n in enumerate(names):
        pen = SVGPathPen(gs)
        tp = TransformPen(pen, (sc, 0, 0, -sc, x, y0))
        gs[n].draw(tp)
        d.append(pen.getCommands())
        x += gs[n].width * sc + track * size
    return ' '.join(d), x - x0 - track * size


# Símbolo (64×64): quadrado arredondado azul-escuro→azul com um «L» de barras a subir
# (vendas a crescer) e um ponto de destaque — limpo, legível a 16 px.
def mark(x=0, y=0, s=64, gid='g'):
    k = s / 64
    def R(a, b, w, h, r, fill, op=1):
        return f'<rect x="{x+a*k:.2f}" y="{y+b*k:.2f}" width="{w*k:.2f}" height="{h*k:.2f}" rx="{r*k:.2f}" fill="{fill}" opacity="{op}"/>'
    return (
        f'<defs><linearGradient id="{gid}" x1="0" y1="0" x2="1" y2="1">'
        f'<stop offset="0" stop-color="#2F5BFF"/><stop offset="1" stop-color="{NAVY}"/></linearGradient></defs>'
        f'<rect x="{x}" y="{y}" width="{s}" height="{s}" rx="{15*k:.2f}" fill="url(#{gid})"/>'
        # «L» (haste + base) e duas barras a subir apoiadas na base: L + vendas a crescer.
        + f'<path d="M{x+14*k:.2f} {y+17*k:.2f}a{3*k:.2f} {3*k:.2f} 0 0 1 {3*k:.2f}-{3*k:.2f}h{3.5*k:.2f}a{3*k:.2f} {3*k:.2f} 0 0 1 {3*k:.2f} {3*k:.2f}v{22*k:.2f}h{22.5*k:.2f}a{3*k:.2f} {3*k:.2f} 0 0 1 {3*k:.2f} {3*k:.2f}v{3.5*k:.2f}a{3*k:.2f} {3*k:.2f} 0 0 1 -{3*k:.2f} {3*k:.2f}h-{28*k:.2f}a{3*k:.2f} {3*k:.2f} 0 0 1 -{3*k:.2f}-{3*k:.2f}z" fill="#fff"/>'
        + R(27.5, 27, 7.5, 11, 2.3, '#fff', .62)
        + R(38, 17, 7.5, 21, 2.3, '#FFB020', 1)
    )


bold, semi = inst(800), inst(600)

# Horizontal: símbolo + «LPS Vendas»
H = 64
lps, wl = word(bold, 'LPS', 34, 78, 45, -0.01)
ven, wv = word(semi, 'Vendas', 34, 78 + wl + 10, 45, -0.02)
W = round(78 + wl + 10 + wv + 2)
horiz = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W*4}" height="{H*4}"><title>LPS Vendas</title>{mark(0,0,64,"gh")}<path d="{lps}" fill="{NAVY}"/><path d="{ven}" fill="{BLUE}"/></svg>'
horiz_w = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W*4}" height="{H*4}"><title>LPS Vendas</title>{mark(0,0,64,"gw")}<path d="{lps}" fill="#fff"/><path d="{ven}" fill="#AFC3FF"/></svg>'

# Empilhado (quadrado 512): símbolo em cima, nome por baixo
lps2, wl2 = word(bold, 'LPS', 92, 0, 0, -0.01)
ven2, wv2 = word(semi, 'Vendas', 92, 0, 0, -0.02)
tw = wl2 + 26 + wv2
sx = (512 - tw) / 2
lps2, _ = word(bold, 'LPS', 92, sx, 400, -0.01)
ven2, _ = word(semi, 'Vendas', 92, sx + wl2 + 26, 400, -0.02)
stack = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512"><title>LPS Vendas</title>{mark(166,60,180,"gs")}<path d="{lps2}" fill="{NAVY}"/><path d="{ven2}" fill="{BLUE}"/></svg>'

icon = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="512" height="512"><title>LPS Vendas</title>{mark(0,0,64,"gi")}</svg>'

for name, svg in [('logo-horizontal.svg', horiz), ('logo-horizontal-white.svg', horiz_w), ('logo.svg', stack), ('logo-mark.svg', icon)]:
    open(f'{OUT}/{name}', 'w', encoding='utf8').write(svg)
print('ok', W)
