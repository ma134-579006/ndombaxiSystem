"""Tira do ecrã principal a app de testes (não existe no telemóvel do cliente), repondo ali o fundo. Uso: python limpar.py <pasta com cenas.json>"""
import sys, json, pathlib, cv2, numpy as np
P = pathlib.Path(sys.argv[1]); C = json.load(open(P / "cenas.json", encoding="utf-8"))
for c in C: # última cena ainda em branco (simulador lento): fica marcada e desenha-se a partir da própria app
    if c["nome"].endswith("-app"):
        m = cv2.resize(cv2.imread(str(P / f"{c['nome']}.png")), (24, 48), interpolation=cv2.INTER_AREA)[5:] >> 3; n = len({tuple(x) for x in m.reshape(-1, 3)}); c["vazia"] = n < (12 if P.name in ("vendas", "caixa") else 40); # o ecrã de entrada tem poucas cores
        print("app aberta:", n, "cores", "(vazia)" if c["vazia"] else "")
json.dump(C, open(P / "cenas.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for c in C:
    if not c.get("apagar"): continue
    f = str(P / f"{c['nome']}.png"); im = cv2.imread(f); k = im.shape[1] / c["ecra"][0]; q = 6
    m = np.zeros(im.shape[:2], np.uint8)
    ret = lambda a, b, c2, d: cv2.rectangle(m, (int(a * k), int(b * k)), (int(c2 * k), int(d * k)), 255, -1)
    for x, y, w, h in c["apagar"]: # só o ícone (quadrado, ao meio) e o nome por baixo: os vizinhos não se tocam
        meio = x + w / 2; lado = h - 20; ret(meio - lado / 2 - 3, y - 4, meio + lado / 2 + 3, y + lado + 4); ret(x - 1, y + lado, x + w + 1, y + h + 3)
    p = cv2.resize(im, None, fx=1 / q, fy=1 / q, interpolation=cv2.INTER_AREA); pm = (cv2.resize(m, (p.shape[1], p.shape[0])) > 0).astype(np.uint8) * 255
    novo = cv2.resize(cv2.GaussianBlur(cv2.inpaint(p, pm, 7, cv2.INPAINT_TELEA), (0, 0), 3), (im.shape[1], im.shape[0]), interpolation=cv2.INTER_CUBIC)
    a = cv2.GaussianBlur(cv2.dilate(m, np.ones((int(2 * k) | 1,) * 2, np.uint8)), (0, 0), .7 * k)[..., None] / 255.; cv2.imwrite(f, (im * (1 - a) + novo * a).astype(np.uint8)); print("limpo", f, c["apagar"])
