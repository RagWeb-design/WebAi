#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Capture de robots.txt et de la page d'accueil de RFC -> fichier JSON « rfc-snapshot-bundle/1 ».

Lance PAR L'UTILISATEUR sur son téléphone (Termux). Jamais exécuté par le projet. Bibliothèque standard Python uniquement.
- Deux requêtes seulement, robots.txt d'abord, 1,5 s de pause, sans cookie, sans proxy, uniquement https://www.ratomafriedchicken.com
- Une redirection vers un autre domaine est REFUSÉE. Les octets reçus sont conservés tels quels (SHA-256, gzip+base64).
- Ensuite : page locale http://127.0.0.1:8765/ (visible uniquement depuis ce téléphone) pour télécharger ou copier le JSON.
Options (tests) : --port N   --no-serve   --out DOSSIER
"""
import base64, datetime, gzip, hashlib, html, http.server, json, os, sys, threading, time, urllib.error, urllib.request

ORIGIN = "https://www.ratomafriedchicken.com"
PATHS = ["/robots.txt", "/"]
DELAY_S = 1.5
MAX_BYTES = 2500000
UA = "RFCSnapshotCapture/1 (script lance par l'utilisateur; Android Termux; python-urllib)"


def opt(name, default):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


class SameOriginOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith(ORIGIN + "/"):
            raise urllib.error.URLError("redirection vers un autre domaine REFUSEE : " + newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def grab(opener, url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    try:
        r = opener.open(req, timeout=25)
    except urllib.error.HTTPError as e:  # 404, 500... : réponse réelle, conservée
        r = e
    with r:
        if (r.headers.get("Content-Encoding") or "identity").lower() != "identity":
            raise ValueError("contenu encode (" + r.headers.get("Content-Encoding") + ") non pris en charge")
        body = r.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise ValueError("fichier trop gros (> %d octets)" % MAX_BYTES)
        final = r.geturl()
        return {
            "requestedUrl": url, "finalUrl": final, "redirected": final != url, "status": r.status if hasattr(r, "status") else r.getcode(),
            "contentType": r.headers.get("Content-Type"), "xRobotsTag": r.headers.get("X-Robots-Tag"),
            "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest(), "capturedAt": now_iso(), "userAgent": UA,
            "capturedBy": "user-device-script", "encoding": "gzip+base64", "data": base64.b64encode(gzip.compress(body, mtime=0)).decode("ascii"),
        }


PAGE = """<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Capture RFC</title><style>body{font-family:sans-serif;margin:14px;line-height:1.45}.b{display:block;box-sizing:border-box;width:100%;margin:10px 0;padding:16px;font-size:17px;text-align:center;border:2px solid #000;border-radius:10px;background:#fff;color:#000;text-decoration:none}
code{word-break:break-all;font-size:13px}.i{border-top:1px solid #ccc;padding:8px 0}textarea{width:100%;height:40vh}</style></head><body>
<h2>Capture RFC terminée</h2><p>@@N@@ fichier(s). Aucune importation n'a été faite.</p>@@ITEMS@@
<a class="b" href="/rfc-snapshot.json" download="@@NAME@@">Télécharger le fichier JSON</a>
<button class="b" id="c">Copier le fichier JSON</button><p id="m"></p>
<script>document.getElementById('c').onclick=async function(){var m=document.getElementById('m');var t=await (await fetch('/rfc-snapshot.json')).text();
try{await navigator.clipboard.writeText(t);m.textContent='Copié ('+t.length+' caractères). Collez-le dans la conversation.'}catch(e){var a=document.createElement('textarea');a.value=t;document.body.appendChild(a);a.focus();a.select();
m.textContent='Copie automatique impossible : appui long dans la zone, Tout sélectionner, Copier.'}}</script></body></html>"""


def serve(port, payload, name, items):
    rows = "".join(
        '<div class="i"><b>%s</b><br>HTTP %s · %d octets · %s<br>SHA-256 <code>%s</code></div>'
        % (html.escape(i["requestedUrl"]), i["status"], i["bytes"], html.escape(str(i["contentType"])), i["sha256"]) for i in items)
    page = PAGE.replace("@@N@@", str(len(items))).replace("@@ITEMS@@", rows).replace("@@NAME@@", name).encode("utf-8")

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/":
                self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); body = page
            elif self.path == "/rfc-snapshot.json":
                self.send_response(200); self.send_header("Content-Type", "application/json"); body = payload
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
            else:
                self.send_response(404); body = b""
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), H)  # boucle locale UNIQUEMENT : invisible depuis le réseau
    threading.Timer(1200, srv.shutdown).start()
    print("\nOuvrez dans Chrome : http://127.0.0.1:%d/   (Ctrl+C pour arrêter ; arrêt automatique dans 20 min)" % srv.server_address[1], flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


def main():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), SameOriginOnly())  # aucun proxy, aucun cookie
    items = []
    for n, p in enumerate(PATHS):
        url = ORIGIN + p
        try:
            it = grab(opener, url)
            items.append(it)
            print("OK    %s  HTTP %s  %d octets  SHA-256 %s" % (p, it["status"], it["bytes"], it["sha256"][:16]), flush=True)
        except Exception as e:
            print("ECHEC %s : %s" % (p, e), flush=True)
        if n < len(PATHS) - 1:
            time.sleep(DELAY_S)
    if not items:
        print("Rien n'a pu etre capture."); sys.exit(1)
    payload = json.dumps({"format": "rfc-snapshot-bundle/1", "origin": ORIGIN, "items": items}, separators=(",", ":")).encode("utf-8")
    name = "rfc-snapshot-%d.json" % int(time.time())
    out = os.path.join(opt("--out", "."), name)
    with open(out, "wb") as f:
        f.write(payload)
    print("Fichier ecrit : %s (%d caracteres)" % (out, len(payload)), flush=True)
    if "--no-serve" not in sys.argv:
        serve(int(opt("--port", "8765")), payload, name, items)


main()
