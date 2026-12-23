"""De onde tira o Safari do Mac o ícone de «Adicionar à Dock»? Serve páginas em que cada fonte tem a sua cor:
vermelho = <link apple-touch-icon>, verde = manifesto, azul = /apple-touch-icon.png da raiz, amarelo = favicon, roxo = SVG.
Cada variante tem a sua porta (o Safari guarda ícones por endereço). Uso: python3 icones.py <1.ª porta>"""
import http.server, json, struct, sys, threading, zlib
def png(cor, n):
    l = b"\0" + bytes(cor) * n; d = zlib.compress(l * n, 9); c = lambda t, b: struct.pack(">I", len(b)) + t + b + struct.pack(">I", zlib.crc32(t + b)); return b"\x89PNG\r\n\x1a\n" + c(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + c(b"IDAT", d) + c(b"IEND", b"")
COR = dict(touch=(220, 20, 30), man=(20, 160, 60), raiz=(20, 80, 230), fav=(250, 210, 0)); SVG = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="#90c" d="M0 0h9v9H0z"/></svg>'
S, P, T, M = '<link rel="icon" type="image/svg+xml" href="/i.svg">', '<link rel="icon" type="image/png" sizes="512x512" href="/fav-512.png">', '<link rel="apple-touch-icon" href="/touch-512.png">', '<link rel="manifest" href="/m.webmanifest">'
V = [("como-hoje", S + P + T + M, 1), ("sem-manifesto", S + P + T, 1), ("so-manifesto", M, 1), ("touch-180", S + P + '<link rel="apple-touch-icon" sizes="180x180" href="/touch-180.png">' + M, 1), ("sem-raiz", S + P + T + M, 0), ("so-touch", T + M, 1)]
def srv(porta, nome, head, raiz):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_GET(self):
            p = self.path.split("?")[0]; print(f"PEDIDO {nome} {p}", flush=True); t, b = "text/html; charset=utf-8", f'<!doctype html><html lang="pt"><head><title>{nome}</title><meta name="apple-mobile-web-app-title" content="{nome}">{head}</head><body style="font:40px sans-serif">Variante {nome}</body></html>'.encode()
            if p.endswith(".svg"): t, b = "image/svg+xml", SVG
            elif p.endswith(".png"):
                q = p.strip("/").split("-")[0]; q = "raiz" if q == "apple" else q
                if q == "raiz" and not raiz: self.send_response(404); self.end_headers(); return
                t, b = "image/png", png(COR.get(q, COR["raiz"]), 180 if "180" in p or q == "raiz" else 512)
            elif p.endswith(".ico"): self.send_response(404); self.end_headers(); return
            elif p.endswith("manifest"): t, b = "application/manifest+json", json.dumps(dict(name=nome, short_name=nome, start_url="/", display="standalone", icons=[dict(src="/man-512.png", sizes="512x512", type="image/png")])).encode()
            self.send_response(200); self.send_header("content-type", t); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    http.server.ThreadingHTTPServer(("127.0.0.1", porta), H).serve_forever()
for i, v in enumerate(V): threading.Thread(target=srv, args=(int(sys.argv[1]) + i, *v)).start()
print("VARIANTES", [f"{int(sys.argv[1]) + i}={v[0]}" for i, v in enumerate(V)], flush=True)
