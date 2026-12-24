"""A página abre mesmo no Safari do Mac? Abre o site pelo safaridriver, lê o que lá está e fotografa o ecrã verdadeiro."""
import json, subprocess, sys, time, urllib.request, base64, pathlib
O = pathlib.Path(sys.argv[1]); O.mkdir(parents=True, exist_ok=True); P = 4477; d = subprocess.Popen(["safaridriver", "-p", str(P)]); time.sleep(3)
def w(m, u, b=None):
    r = urllib.request.Request(f"http://127.0.0.1:{P}{u}", method=m, data=None if b is None else json.dumps(b).encode(), headers={"content-type": "application/json"}); return json.load(urllib.request.urlopen(r, timeout=90))["value"]
s = "/session/" + w("POST", "/session", {"capabilities": {"alwaysMatch": {"browserName": "safari"}}})["sessionId"]
JS = """const q=(s)=>document.querySelector(s),c=(e)=>{if(!e)return null;const x=getComputedStyle(e),r=e.getBoundingClientRect();return [e.tagName+'.'+String(e.className).slice(0,40),x.opacity,x.visibility,x.display,Math.round(r.width)+'x'+Math.round(r.height)+'@'+Math.round(r.top),x.animationName]};
const cadeia=[];for(let e=document.elementFromPoint(innerWidth/2,200);e;e=e.parentElement)cadeia.push(c(e));
return {ua:navigator.userAgent,textos:document.body.innerText.length,inicio:document.body.innerText.slice(0,160),janela:innerWidth+'x'+innerHeight,visivel:document.visibilityState,calmo:matchMedia('(prefers-reduced-motion: reduce)').matches,html:document.documentElement.className,cadeia,icones:[...document.querySelectorAll('link[rel*=icon],link[rel=manifest]')].map(e=>e.outerHTML)}"""
for nome, u in (("exemplo", "https://example.com/"), ("wikipedia", "https://pt.wikipedia.org/wiki/Luanda"), ("apple", "https://www.apple.com/"), ("loja", "https://loja.lpsvendas.com.de/"), ("kwanza", "https://loja.lpsvendas.com.de/kwanza")):
    try:
        w("POST", s + "/url", {"url": u}); time.sleep(14); print("PAGINA", nome, json.dumps(w("POST", s + "/execute/sync", {"script": JS, "args": []}), ensure_ascii=False)[:2600], flush=True)
        print("CORES", nome, len(set(subprocess.run("sips -s format bmp -z 60 90 %s --out /tmp/c.bmp >/dev/null; xxd -p -c3 -s 54 /tmp/c.bmp" % (O / f"{nome}-ecra.png"), shell=True, capture_output=True, text=True).stdout.split())) if (subprocess.run(["screencapture", "-x", str(O / f"{nome}-ecra.png")]).returncode == 0) else "sem ecrã", flush=True)
        (O / f"{nome}-safari.png").write_bytes(base64.b64decode(w("GET", s + "/screenshot"))); subprocess.run(["screencapture", "-x", str(O / f"{nome}-ecra.png")])
    except Exception as e: print("PAGINA", nome, "ERRO", repr(e)[:300], getattr(e, "read", lambda: b"")()[:300], flush=True)
try: w("DELETE", s)
except Exception: pass
d.kill()
