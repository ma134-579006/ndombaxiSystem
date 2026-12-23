"""FOTOGRAFIAS DA INSTALAÇÃO NO WINDOWS: instala de verdade no Chrome ou no Edge, em português, e guarda cada passo com o sítio do clique.
Uso: python qa/videoaula/windows.py <pasta de saída> <chrome|edge> <navegador.exe> [kwanza,loja]   (pip install uiautomation pillow websocket-client)"""
import ctypes, json, os, pathlib, re, subprocess, sys, time, urllib.request
import uiautomation as ui, websocket
from PIL import ImageGrab
ctypes.windll.shcore.SetProcessDpiAwareness(2)
OUT = pathlib.Path(sys.argv[1]); NAV = sys.argv[2]; EXE = sys.argv[3]; QUAIS = (sys.argv[4] if len(sys.argv) > 4 else "kwanza,loja").split(",")
APPS = {"kwanza": ("https://loja.lpsvendas.com.de/kwanza", "LPS Kwanza"), "loja": ("https://loja.lpsvendas.com.de/", "LPS Loja")}
PERFIL = pathlib.Path(os.environ["TEMP"]) / f"perfil-{NAV}"
class DM(ctypes.Structure):
    _fields_ = [("n", ctypes.c_wchar * 32), ("sv", ctypes.c_ushort), ("dv", ctypes.c_ushort), ("size", ctypes.c_ushort), ("de", ctypes.c_ushort), ("fields", ctypes.c_ulong), ("u", ctypes.c_byte * 16), ("c", ctypes.c_short), ("d", ctypes.c_short), ("y", ctypes.c_short), ("t", ctypes.c_short), ("cl", ctypes.c_short), ("f", ctypes.c_wchar * 32), ("lp", ctypes.c_ushort), ("bpp", ctypes.c_ulong), ("w", ctypes.c_ulong), ("h", ctypes.c_ulong), ("fl", ctypes.c_ulong), ("fr", ctypes.c_ulong), ("x", ctypes.c_byte * 32)]
def resolucao():
    for w, h in ((1280, 800), (1280, 720), (1366, 768)):
        d = DM(); d.size = ctypes.sizeof(DM); d.w, d.h, d.fields = w, h, 0x80000 | 0x100000
        if ctypes.windll.user32.ChangeDisplaySettingsW(ctypes.byref(d), 0) == 0: break
    time.sleep(3); print("ECRÃ", ImageGrab.grab().size)
W = H = 0
class Cenas:
    def __init__(s, app): s.p = OUT / app; s.p.mkdir(parents=True, exist_ok=True); s.c = []
    def foto(s, nome, alvo=None, texto=""):
        im = ImageGrab.grab(); im.save(s.p / f"{nome}.png"); d = {"nome": nome, "ecra": list(im.size)}
        if alvo: d["alvo"] = alvo; d["texto"] = texto
        s.c.append(d); print("CENA", d, flush=True); json.dump(s.c, open(s.p / "cenas.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
ret = lambda c: (lambda r: [r.left, r.top, r.width(), r.height()])(c.BoundingRectangle)
def rato(x, y, clique=True):
    ctypes.windll.user32.SetCursorPos(int(x), int(y)); time.sleep(.4)
    if clique: ctypes.windll.user32.mouse_event(2, 0, 0, 0, 0); time.sleep(.08); ctypes.windll.user32.mouse_event(4, 0, 0, 0, 0)
clica = lambda r: rato(r[0] + r[2] / 2, r[1] + r[3] / 2)
longe = lambda: rato(5, 400, False)
def janelas(): return [w for w in ui.GetRootControl().GetChildren() if w.ClassName.startswith("Chrome_WidgetWin")]
def acha(rx, tipos=("ButtonControl",), espera=15, fundo=30, fora=None):
    """Procura nas janelas do navegador (e nas bolhas dele) um comando cujo nome cumpra a expressão."""
    fim = time.time() + espera
    while True:
        for w in janelas():
            for c, _ in ui.WalkControl(w, maxDepth=fundo):
                try:
                    if c.ControlTypeName == "DocumentControl": continue
                    if c.ControlTypeName in tipos and re.search(rx, c.Name or "", re.I) and not (fora and re.search(fora, c.Name, re.I)):
                        r = ret(c)
                        if r[2] > 4 and r[3] > 4: return c, r
                except Exception: pass
        if time.time() > fim: return None, None
        time.sleep(1)
def dizer():
    L = []
    for w in janelas():
        for c, _ in ui.WalkControl(w, maxDepth=14):
            if c.ControlTypeName in ("ButtonControl", "CheckBoxControl", "TextControl", "MenuItemControl") and c.Name: L.append((c.ControlTypeName[:-7], c.Name[:50], ret(c)))
    print("COMANDOS", L[:90], flush=True)
class Pagina:
    def __init__(s): s.n = 0
    def liga(s, parte):
        for _ in range(30):
            try:
                p = next((x for x in json.load(urllib.request.urlopen("http://127.0.0.1:9444/json", timeout=5)) if x.get("type") == "page" and parte in x.get("url", "")), None)
                if p: s.w = websocket.create_connection(p["webSocketDebuggerUrl"], timeout=30, suppress_origin=True); return True
            except Exception as e: s.e = e
            time.sleep(2)
        print("AVISO sem ligação:", getattr(s, "e", "")); return False
    def ev(s, js):
        s.n += 1; s.w.send(json.dumps({"id": s.n, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True, "awaitPromise": True}}))
        while True:
            m = json.loads(s.w.recv())
            if m.get("id") == s.n: return m.get("result", {}).get("result", {}).get("value")
def abrir(url):
    subprocess.run(["taskkill", "/f", "/im", os.path.basename(EXE)], capture_output=True); time.sleep(2)
    subprocess.Popen([EXE, f"--user-data-dir={PERFIL}", "--remote-debugging-port=9444", "--lang=pt-PT", "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble", "--disable-search-engine-choice-screen", "--force-prefers-reduced-motion", "--disable-features=msEdgeFirstRunExperience,SigninInterceptBubble", "--start-maximized", url])
def pagina(url, app):
    abrir(url); p = Pagina()
    if not p.liga("lpsvendas"): dizer(); return None
    cheia = "document.querySelector('.kk-head')&&[...document.images].filter(i=>i.complete&&i.naturalWidth).length>3" if app == "kwanza" else "document.querySelector('#root button')"
    for _ in range(45):
        if p.ev(f"!!({cheia})"): break
        time.sleep(2)
    time.sleep(10)
    for rx in ("^(Agora não|Não, obrigado|Fechar|Entendi|Talvez mais tarde)$",): # avisos do próprio navegador
        c, r = acha(rx, espera=1, fundo=10, fora="separador|janela")
        if c and r[1] > 60: print("AVISO DO NAVEGADOR", c.Name); clica(r); time.sleep(1)
    return p
def botao(p):
    r = p.ev("""(()=>{const b=[...document.querySelectorAll('button,a')].filter(b=>/^(Instalar|Baixar)/i.test((b.getAttribute('aria-label')||b.textContent).trim())).map(b=>b.getBoundingClientRect()).filter(r=>r.width>8&&r.top>=0&&r.bottom<innerHeight)[0];return b&&[b.x,b.y,b.width,b.height,devicePixelRatio,innerWidth,innerHeight]})()""")
    if not r: print("AVISO sem botão Instalar na página"); return None
    doc = None
    for w in janelas():
        for c, _ in ui.WalkControl(w, maxDepth=20):
            if c.ControlTypeName == "DocumentControl": q = ret(c); doc = q if q[2] > 600 and (not doc or q[2] * q[3] > doc[2] * doc[3]) else doc
    k = r[4]
    if not doc: o = p.ev("[screenX,screenY,outerWidth,outerHeight]"); doc = [o[0] + (o[2] - r[5]) / 2, o[1] + o[3] - r[6], 0, 0]; print("AVISO sem documento; pela janela", doc)
    return [round(r[0] * k + doc[0]), round(r[1] * k + doc[1]), round(r[2] * k), round(r[3] * k)]
def atalho():
    """Marca «criar atalho no ambiente de trabalho» (o ícone fica logo à vista). Devolve o sítio da caixa."""
    k, r = acha("ambiente de trabalho|desktop", ("CheckBoxControl",), 3)
    if not k: print("AVISO sem a caixa do atalho"); return None
    try: ligado = k.GetTogglePattern().ToggleState == 1
    except Exception: ligado = False
    print("ATALHO", k.Name, r, "já marcado" if ligado else "marco")
    if not ligado: rato(r[0] + min(12, r[2] / 2), r[1] + r[3] / 2); time.sleep(1); longe()
    return r
def gravar(app):
    url, nome = APPS[app]; c = Cenas(app); p = pagina(url, app)
    if not p: c.foto("erro-site"); return False
    # Caminho 2: o ícone de instalar na barra do endereço (só a fotografia do sítio)
    i, r = acha("instalar|install|aplicação disponível|app available", ("ButtonControl", "MenuItemControl"), 6)
    if i and r[1] < 110: c.foto("m1-barra", r, i.Name)
    else: print("AVISO sem ícone na barra"); dizer()
    b = botao(p); print("PEDIR", p.ev("'onbeforeinstallprompt' in window"), "BOTÃO", b, flush=True)
    if not b: c.foto("erro-site"); return False
    longe(); time.sleep(1); c.foto("1-site", b, "Instalar"); clica(b); time.sleep(3); longe(); j, r = acha("^(Seguinte|Next|Instalar|Install)$", espera=12); dizer()
    if not j: c.foto("erro-janela"); return False
    if re.search("Seguinte|Next", j.Name): # Chrome novo: primeiro «Seguinte», depois «Instalar»
        c.foto("2-seguinte", r, j.Name); clica(r); time.sleep(2); longe(); atalho(); j, r = acha("^(Instalar|Install)$", espera=8); dizer()
        if not j: c.foto("erro-janela"); return False
    c.foto("2-janela", r, j.Name); clica(r); time.sleep(9); longe(); dizer()
    k, r = acha("^(Permitir|Allow)$", espera=3) # Edge: pergunta se quer o atalho no ambiente de trabalho
    if k:
        q = atalho(); c.foto("3-atalho", q, "Criar atalho"); longe(); time.sleep(1); k, r = acha("^(Permitir|Allow)$", espera=3); c.foto("3-permitir", r, k.Name); clica(r); time.sleep(3); longe()
    time.sleep(12); c.foto("5-app")
    ctypes.windll.user32.keybd_event(0x5B, 0, 0, 0); ctypes.windll.user32.keybd_event(0x44, 0, 0, 0); ctypes.windll.user32.keybd_event(0x44, 0, 2, 0); ctypes.windll.user32.keybd_event(0x5B, 0, 2, 0); time.sleep(3) # mostrar o ambiente de trabalho
    d = pathlib.Path(os.environ["USERPROFILE"]) / "Desktop"; print("ATALHOS", [x.name for x in d.glob("*.lnk")], [str(x) for x in pathlib.Path(os.environ["APPDATA"], r"Microsoft\Windows\Start Menu\Programs").rglob("*LPS*")])
    it = ui.ListItemControl(searchDepth=8, Name=nome); al = ret(it) if it.Exists(5) else None; c.foto("4-ecra", al, nome); return bool(al)
resolucao(); W, H = ImageGrab.grab().size; r = []
for w in ui.GetRootControl().GetChildren(): # janelas do próprio servidor (consola, Server Manager) fora da fotografia
    if w.ClassName in ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS") or "Server Manager" in w.Name: 
        try: w.GetWindowPattern().SetWindowVisualState(2)
        except Exception as e: print("AVISO", w.Name, e)
for a in QUAIS:
    try: r.append(gravar(a))
    except Exception as e: print("ERRO", a, repr(e), flush=True); r.append(False)
print("RESULTADO", dict(zip(QUAIS, r))); subprocess.run(["taskkill", "/f", "/im", os.path.basename(EXE)], capture_output=True); sys.exit(0 if all(r) else 1)
