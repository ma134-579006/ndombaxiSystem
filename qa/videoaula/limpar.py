"""Tira do ecrã principal a app de testes (não existe no telemóvel do cliente), repondo ali o fundo. Uso: python limpar.py <pasta com cenas.json>"""
import sys, json, pathlib, cv2, numpy as np
P = pathlib.Path(sys.argv[1])
for c in json.load(open(P / "cenas.json", encoding="utf-8")):
    if not c.get("apagar"): continue
    f = str(P / f"{c['nome']}.png"); im = cv2.imread(f); k = im.shape[1] / c["ecra"][0]; q = 6
    m = np.zeros(im.shape[:2], np.uint8)
    for x, y, w, h in c["apagar"]: cv2.rectangle(m, (int((x - 10) * k), int((y - 5) * k)), (int((x + w + 10) * k), int((y + h + 7) * k)), 255, -1)
    p = cv2.resize(im, None, fx=1 / q, fy=1 / q, interpolation=cv2.INTER_AREA); pm = (cv2.resize(m, (p.shape[1], p.shape[0])) > 0).astype(np.uint8) * 255
    novo = cv2.resize(cv2.GaussianBlur(cv2.inpaint(p, pm, 7, cv2.INPAINT_TELEA), (0, 0), 3), (im.shape[1], im.shape[0]), interpolation=cv2.INTER_CUBIC)
    a = cv2.GaussianBlur(m, (0, 0), 3 * k)[..., None] / 255.; a = np.maximum(a, 0); cv2.imwrite(f, (im * (1 - a) + novo * a).astype(np.uint8)); print("limpo", f, c["apagar"])
