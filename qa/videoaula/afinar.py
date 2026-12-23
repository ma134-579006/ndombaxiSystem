"""Acerta o sítio de cada toque lendo o texto na própria fotografia: na folha de partilha a Apple diz ao teste uma posição
que não é a que se vê. Uso: python afinar.py <pasta com cenas.json>"""
import sys, json, pathlib, re, unicodedata, subprocess, csv, io
P = pathlib.Path(sys.argv[1]); C = json.load(open(P / "cenas.json", encoding="utf-8"))
n = lambda t: re.sub(r"[^a-z]", "", unicodedata.normalize("NFD", t.lower()).encode("ascii", "ignore").decode())
def palavras(f, k):
    L = []
    for psm in ("11", "3"):
        t = subprocess.run(["tesseract", str(f), "-", "-l", "por", "--psm", psm, "tsv"], capture_output=True, text=True, encoding="utf-8").stdout
        for r in csv.DictReader(io.StringIO(t), delimiter="\t", quoting=csv.QUOTE_NONE):
            if r.get("text") and n(r["text"]) and float(r["conf"]) > 25: L.append((n(r["text"]), int(r["left"]) / k, int(r["top"]) / k, int(r["width"]) / k, int(r["height"]) / k))
    return L
def acha(L, frase):
    """Todas as vezes em que as palavras aparecem seguidas na mesma linha."""
    q = [n(x) for x in frase.split() if n(x)]; R = []
    for a in L:
        if a[0] != q[0]: continue
        g = [a]
        for w in q[1:]:
            u = g[-1]; s = [b for b in L if b[0] == w and abs((b[2] + b[4] / 2) - (u[2] + u[4] / 2)) < 8 and -2 < b[1] - (u[1] + u[3]) < 14]
            if not s: break
            g.append(min(s, key=lambda b: b[1]))
        if len(g) == len(q): x = min(b[1] for b in g); y = min(b[2] for b in g); R.append((x, y, max(b[1] + b[3] for b in g) - x, max(b[2] + b[4] for b in g) - y))
    return R
from struct import unpack
for c in C:
    if not c.get("alvo") or not c.get("texto") or c["nome"] in ("1-site", "6-ecra", "4-dock"): continue
    f = P / f"{c['nome']}.png"; larg = unpack(">I", f.read_bytes()[16:20])[0]; k = larg / c["ecra"][0]; R = acha(palavras(f, k), c["texto"]); x, y, w, h = c["alvo"]
    if not R: print(f"AVISO {c['nome']}: não li «{c['texto']}» na imagem; fica {c['alvo']}"); continue
    if c["nome"] == "3-folha": # botão redondo com o nome por baixo; há dois «Mais»: o que interessa é o da fila de baixo
        r = max(R, key=lambda r: r[1]); novo = [r[0] + r[2] / 2 - 40, r[1] - 68, 80, 68 + r[3] + 8]
    else:
        r = min(R, key=lambda r: abs(r[1] + r[3] / 2 - y - h / 2)); cy = r[1] + r[3] / 2
        novo = [x, cy - h / 2, w, h] if abs(cy - y - h / 2) > 6 else c["alvo"]
        if c["nome"] == "4-lista" and abs(r[0] - 48 - x) > 25: novo = [r[0] - 48, cy - h / 2, w, h] # iPad: a folha é uma janela pequena e a medida conta a partir dela
    if novo != c["alvo"]: print(f"ACERTO {c['nome']}: «{c['texto']}» {c['alvo']} → {[round(v, 1) for v in novo]}"); c["alvo"] = [round(v, 1) for v in novo]
    else: print(f"CERTO {c['nome']}: «{c['texto']}»")
json.dump(C, open(P / "cenas.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
