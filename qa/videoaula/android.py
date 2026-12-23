"""FOTOGRAFIAS DA INSTALAÇÃO NO ANDROID: instala de verdade, no Chrome do emulador da Google e em português, e guarda cada passo com o
sítio do toque (cenas.json, o mesmo formato do iPhone). Uso: python qa/videoaula/android.py <pasta de saída> [kwanza,loja] [prova]
Com «prova» não fotografa a aula: abre a loja construída nesta corrida (porta 5175) e prova que UM toque em «Instalar» instala.
Precisa de um emulador ligado (videoaula-android.yml) e de `pip install websocket-client`."""
import json, pathlib, re, subprocess, sys, time, urllib.request, xml.etree.ElementTree as ET
import websocket
OUT = pathlib.Path(sys.argv[1]); QUAIS = (sys.argv[2] if len(sys.argv) > 2 else "kwanza,loja").split(",")
APPS = {"kwanza": ("https://loja.lpsvendas.com.de/kwanza", "LPS Kwanza"), "loja": ("https://loja.lpsvendas.com.de/", "LPS Loja")}
CH = "com.android.chrome"; PROVA = "prova" in sys.argv; ONDE = "localhost:5175" if PROVA else "lpsvendas"
if PROVA: APPS = {"kwanza": ("http://localhost:5175/kwanza", "LPS Kwanza"), "loja": ("http://localhost:5175/", "LPS Loja")}
def adb(*a, bin=False, t=90):
    try: r = subprocess.run(["adb", *a], capture_output=True, timeout=t)
    except subprocess.TimeoutExpired: print("AVISO demorou:", a); return b"" if bin else ""
    return r.stdout if bin else r.stdout.decode("utf-8", "replace").strip()
sh = lambda c, **k: adb("shell", c, **k)
API = int(sh("getprop ro.build.version.sdk") or 0); print("API", API, sh("getprop ro.build.version.release"), sh("wm size"), sh("wm density"))
def arvore():
    """O que está no ecrã: [(texto, descrição, id, classe, [x, y, largura, altura])]"""
    for _ in range(4):
        sh("rm -f /sdcard/u.xml; uiautomator dump /sdcard/u.xml >/dev/null 2>&1"); x = sh("cat /sdcard/u.xml")
        if "<hierarchy" in x:
            R = []
            for e in ET.fromstring(x[x.index("<?xml"):] if "<?xml" in x else x).iter("node"):
                a, b, c, d = map(int, re.findall(r"-?\d+", e.get("bounds"))); R.append((e.get("text") or "", e.get("content-desc") or "", e.get("resource-id") or "", e.get("class") or "", [a, b, c - a, d - b]))
            return R
        time.sleep(2)
    return []
def acha(nomes, espera=20, parte=False, so=None):
    fim = time.time() + espera; N = [n.lower() for n in nomes]
    while True:
        T = arvore()
        for n in N:
            for t in T:
                if so and not re.search(so, t[2]): continue
                if any((n in v.lower()) if parte else v.lower().strip() == n for v in t[:2]) and t[4][2] > 0 and t[4][3] > 0: return t
        if time.time() > fim: return None
        time.sleep(1.5)
def dizer(): print("ECRÃ", [(t[0] or t[1], t[2].split("/")[-1], t[4]) for t in arvore() if t[0] or t[1]][:60])
toca = lambda r: sh(f"input tap {int(r[0] + r[2] / 2)} {int(r[1] + r[3] / 2)}")
W, H = map(int, re.findall(r"(\d+)x(\d+)", sh("wm size"))[-1])
class Cenas:
    def __init__(s, app): s.p = OUT / app; s.p.mkdir(parents=True, exist_ok=True); s.c = []
    def foto(s, nome, alvo=None, texto=""):
        (s.p / f"{nome}.png").write_bytes(adb("exec-out", "screencap -p", bin=True) if API >= 21 else adb("shell", "screencap -p", bin=True).replace(b"\r\n", b"\n"))
        d = {"nome": nome, "ecra": [W, H]}
        if alvo: d["alvo"] = alvo; d["texto"] = texto
        s.c.append(d); print("CENA", d); json.dump(s.c, open(s.p / "cenas.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
class Pagina:
    """Fala com o Chrome do emulador (para saber quando a página acabou de chegar e onde está o botão)."""
    def __init__(s): s.n = 0; s.w = None
    def liga(s, parte):
        adb("forward", "tcp:9333", "localabstract:chrome_devtools_remote")
        for _ in range(30):
            try:
                L = json.load(urllib.request.urlopen("http://127.0.0.1:9333/json", timeout=5)); p = next((x for x in L if x.get("type") == "page" and parte in x.get("url", "")), None)
                if p: s.w = websocket.create_connection(p["webSocketDebuggerUrl"], timeout=30, suppress_origin=True); return True
            except Exception as e: s.erro = e
            time.sleep(2)
        print("AVISO sem ligação ao Chrome:", getattr(s, "erro", "")); return False
    def ev(s, js):
        s.n += 1; s.w.send(json.dumps({"id": s.n, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True, "awaitPromise": True}}))
        while True:
            m = json.loads(s.w.recv())
            if m.get("id") == s.n: return m.get("result", {}).get("result", {}).get("value")
def preparar():
    sh("settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; settings put system screen_off_timeout 1800000; svc power stayon true; input keyevent 82")
    sh("settings put global sysui_demo_allowed 1"); d = "am broadcast -a com.android.systemui.demo -e command "
    for x in ("enter", "clock -e hhmm 0941", "battery -e level 100 -e plugged false", "network -e wifi show -e level 4 -e fully true", "network -e mobile show -e level 4 -e datatype none", "notifications -e visible false"): sh(d + x)
    sh('echo "chrome --disable-fre --no-first-run --no-default-browser-check --disable-search-engine-choice-screen --force-prefers-reduced-motion" > /data/local/tmp/chrome-command-line; chmod 644 /data/local/tmp/chrome-command-line')
    sh(f"am set-debug-app --persistent {CH}; pm grant {CH} android.permission.POST_NOTIFICATIONS 2>/dev/null"); print("Chrome", sh(f"dumpsys package {CH} | grep versionName"), "| idioma", sh("getprop persist.sys.locale"))
def abrir(url):
    sh(f"am force-stop {CH}"); time.sleep(1); sh(f"am start -a android.intent.action.VIEW -d '{url}' -p {CH}")
    for _ in range(12): # perguntas da primeira vez
        time.sleep(3); t = acha(["Aceitar e continuar", "Accept & continue", "Não, obrigado", "No thanks", "Agora não", "Not now", "Usar sem uma conta", "Use without an account", "Fechar app", "Aguardar", "Wait", "OK", "Entendi", "Got it"], 0)
        if not t: break
        print("PERGUNTA", t[0]); toca(t[4])
def pagina(url, app):
    abrir(url); p = Pagina()
    if not p.liga(ONDE): dizer(); return None
    cheia = "document.querySelector('.kk-head')&&[...document.images].filter(i=>i.complete&&i.naturalWidth).length>3" if app == "kwanza" else "document.querySelector('#root button')"
    for _ in range(60):
        if p.ev(f"!!({cheia})"): break
        time.sleep(2)
    else: print("AVISO a página não acabou de chegar"); dizer()
    time.sleep(1 if PROVA else 12); return p
def botao(p):
    """O «Instalar» da página, em pontos do ecrã do telemóvel."""
    r = p.ev("""(()=>{const b=[...document.querySelectorAll('button,a')].filter(b=>/^Instalar/i.test((b.getAttribute('aria-label')||b.textContent).trim())).map(b=>b.getBoundingClientRect()).filter(r=>r.width>8&&r.top>=0&&r.bottom<innerHeight)[0];return b&&[b.x,b.y,b.width,b.height,devicePixelRatio*(window.visualViewport?visualViewport.scale:1)]})()""")
    if not r: print("AVISO sem botão Instalar na página"); return None
    web = next((t[4] for t in arvore() if t[3] == "android.webkit.WebView" or t[2].endswith("compositor_view_holder")), None); k = r[4]
    if not web: dizer(); return None
    topo = web[1] if web[1] > 0 else 0; bar = next((t[4] for t in arvore() if t[2].endswith("/toolbar") or t[2].endswith("/control_container")), None)
    if bar and topo < bar[1] + bar[3]: topo = bar[1] + bar[3]
    return [round(r[0] * k), round(r[1] * k + topo), round(r[2] * k), round(r[3] * k)]
INST = ["Instalar", "Install", "Adicionar", "Add", "Adicionar automaticamente", "Add automatically", "Adicionar ao ecrã principal", "Add to Home screen"]
def gravar(app):
    url, nome = APPS[app]; c = Cenas(app)
    # Caminho 2 (fotografa-se primeiro, sem instalar): menu ⋮ ▸ Adicionar ao ecrã principal
    p = pagina(url, app)
    if not p: return False
    m = acha(["Mais opções", "More options", "Personalizar e controlar o Google Chrome", "Atualização disponível. Mais opções"], 15) or acha([""], 0, so="menu_button$")
    if m:
        c.foto("m1-menu", m[4], m[1]); toca(m[4]); time.sleep(2); nomes = ["Instalar app", "Install app", "Adicionar ao ecrã principal", "Adicionar ao ecrã inicial", "Add to Home screen"]
        for _ in range(3):
            i = acha(nomes, 3, parte=True)
            if i: break
            sh(f"input swipe {W * 3 // 4} {H * 3 // 5} {W * 3 // 4} {H // 5} 500"); time.sleep(1.5)
        if i:
            r = i[4]; c.foto("m2-lista", [max(0, r[0] - 10), r[1], r[2], r[3]], i[0] or i[1]); toca(r); time.sleep(4); dizer(); j = acha(INST, 5)
            c.foto("m3-janela", j and j[4], j[0] if j else "")
        else: print("AVISO o menu não tem instalar"); dizer()
        sh("input keyevent 4"); time.sleep(1); sh("input keyevent 4")
    else: dizer()
    # Caminho 1: o botão «Instalar» do site abre a janela do Chrome
    p = pagina(url, app); b = botao(p); print("PEDIR", p.ev("'onbeforeinstallprompt' in window"), "| BOTÃO", b)
    if not b: c.foto("erro-site"); return False
    c.foto("1-site", b, "Instalar"); toca(b); time.sleep(4); j = acha(INST, 15); dizer(); c.foto("2-janela", j and j[4], j[0] if j else "")
    if not j: return False
    toca(j[4]); time.sleep(6); dizer()
    k = confirmar()
    if k: c.foto("3-confirmar", k[4], k[0]); toca(k[4]); time.sleep(3)
    ic = icone(nome)
    if not ic: dizer(); c.foto("erro-ecra"); return False
    time.sleep(2); c.foto("4-ecra", ic[4], nome); toca(ic[4]); time.sleep(25); c.foto("5-app"); sh("input keyevent 3"); return True
def confirmar():
    """Telefones sem a Play Store ligada: o ecrã principal pergunta se pode guardar o ícone. O botão é o que está mais abaixo (o título diz o mesmo)."""
    fim = time.time() + 9; N = ["adicionar automaticamente", "add automatically", "adicionar ao ecrã principal", "adicionar", "add", "add to home screen"]
    while time.time() < fim:
        for n in N:
            L = [t for t in arvore() if (t[0] or t[1]).lower().strip() == n and t[4][3] > 0]
            if L: return max(L, key=lambda t: t[4][1])
        time.sleep(1)
def icone(nome):
    ic = None
    for v in range(20):
        sh("input keyevent 3"); time.sleep(4); ic = acha([nome], 0) or acha([nome], 0, parte=True)
        if not ic:
            for _ in range(3):
                sh(f"input swipe {W * 4 // 5} {H // 2} {W // 5} {H // 2} 250"); time.sleep(1.5); ic = acha([nome], 0)
                if ic: break
        if ic: break
    return ic
NATIVO = "positive_button|button1$|button_primary|button_install" # botões da janela do PRÓPRIO Chrome (os da página não têm nome interno)
def provar(app):
    """Um toque em «Instalar» tem de abrir a janela de instalação do Chrome; depois o ícone aparece e a app abre sem barra do navegador."""
    url, nome = APPS[app]; c = Cenas(app); adb("reverse", "tcp:5175", "tcp:5175"); p = pagina(url, app)
    if not p: print("PROVA", app, "FALHOU: a página não abriu"); c.foto("erro-pagina"); return False
    b = botao(p); guardado = p.ev("!!window.__lpsInstalar")
    if not b: print("PROVA", app, "FALHOU: sem botão Instalar"); c.foto("erro-site"); return False
    c.foto("1-site", b); toca(b); toques = 1; t0 = time.time(); j = acha(INST, 9, so=NATIVO)
    if not j:
        print("DEPOIS DO TOQUE:", p.ev("(document.querySelector('dialog[open]')||document.body).innerText.replace(/\\s+/g,' ').slice(0,400)"), "| SW", p.ev("navigator.serviceWorker?navigator.serviceWorker.getRegistration().then(function(r){return r?(r.active?'ativo':'a chegar'):'nenhum'}):'não há'"), "| manifesto", p.ev("(document.querySelector('link[rel=manifest]')||{}).href"))
        c.foto("depois-do-toque"); fim = time.time() + 30
        while time.time() < fim and not j:
            r = p.ev("(function(){var b=document.querySelector('dialog[open] .kap-btn');return !!b&&/^Instalar/.test(b.textContent)&&b.tagName==='BUTTON'})()")
            if r:
                t = acha(["Instalar " + nome], 6, parte=True)
                if t: toca(t[4]); toques = 2; j = acha(INST, 9, so=NATIVO); break
            time.sleep(2)
    c.foto("2-janela", j and j[4])
    if not j: dizer(); print("PROVA", app, "FALHOU: o Chrome não abriu a instalação"); return False
    s = round(time.time() - t0); toca(j[4]); k = confirmar()
    if k: toca(k[4]); time.sleep(3)
    ic = icone(nome); c.foto("3-ecra", ic and ic[4]); print("PROVA", app, "OK" if toques == 1 and ic else "FALHOU", f": {toques} toque(s), janela do Chrome em ~{s} s, pronta antes do toque={guardado}, pergunta do ecrã principal={'sim' if k else 'não'}, ícone={'sim' if ic else 'NÃO'}")
    if not ic: dizer(); return False
    toca(ic[4]); time.sleep(12); c.foto("4-app"); q = Pagina(); modo = q.ev("matchMedia('(display-mode: standalone)').matches") if q.liga(ONDE) else None; print("APP aberta sem barra do navegador:", modo); return toques == 1
if PROVA: gravar = provar
preparar(); r = []
for a in QUAIS:
    try: r.append(gravar(a))
    except Exception as e: print("ERRO", a, repr(e)); r.append(False)
print("RESULTADO", dict(zip(QUAIS, r))); sys.exit(0 if all(r) else 1)
