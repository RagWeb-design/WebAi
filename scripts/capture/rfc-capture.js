/*
 * Capture de robots.txt et de la page d'accueil de RFC, depuis le NAVIGATEUR de l'utilisateur (Chrome Android, ordinateur…).
 * Produit un fichier JSON « rfc-snapshot-bundle/1 » (octets bruts compressés en gzip+base64, SHA-256, métadonnées).
 * Ce script ne s'exécute JAMAIS dans le projet : l'utilisateur le lance lui-même, sur la page du site. Il ne contacte que l'origine
 * ci-dessous, sans cookies, avec une pause entre les requêtes, et refuse de fonctionner sur toute autre origine.
 * Contraintes du format « bookmarklet » : une seule ligne après assemblage, aucun « % », « # » ni commentaire « // ».
 */
(async function () {
  var ORIGIN = "https://www.ratomafriedchicken.com";
  var PATHS = ["/robots.txt", "/"];
  var DELAY_MS = 1500;
  var ID = "rfc-capture-overlay";
  var old = document.getElementById(ID);
  if (old) old.remove();

  var box = document.createElement("div");
  box.id = ID;
  var st = { position: "fixed", top: "0", left: "0", right: "0", bottom: "0", zIndex: "2147483647", background: "white", color: "black", overflow: "auto", boxSizing: "border-box", padding: "14px", fontFamily: "sans-serif", fontSize: "16px", lineHeight: "1.45" };
  for (var k in st) box.style[k] = st[k];
  document.body.appendChild(box);

  function line(text, color) {
    var p = document.createElement("p");
    p.textContent = text;
    p.style.margin = "6px 0";
    if (color) p.style.color = color;
    box.appendChild(p);
    return p;
  }
  function button(label, onclick) {
    var b = document.createElement("button");
    b.textContent = label;
    var bs = { display: "block", width: "calc(100vw - 28px)", margin: "8px 0", padding: "14px", fontSize: "16px", border: "1px solid black", borderRadius: "8px", background: "white", color: "black" };
    for (var key in bs) b.style[key] = bs[key];
    b.onclick = onclick;
    box.appendChild(b);
    return b;
  }

  var title = document.createElement("h2");
  title.textContent = "Capture RFC (instantané local)";
  title.style.margin = "0 0 8px";
  box.appendChild(title);

  if (location.origin !== ORIGIN) {
    line("Mauvaise page : ouvrez exactement " + ORIGIN + "/ puis relancez. Aucune requête n'a été faite.", "darkred");
    button("Fermer", function () { box.remove(); });
    return;
  }
  if (!window.crypto || !crypto.subtle || typeof CompressionStream === "undefined") {
    line("Ce navigateur ne permet pas la capture (SHA-256 ou compression indisponibles). Utilisez Chrome à jour.", "darkred");
    button("Fermer", function () { box.remove(); });
    return;
  }

  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, "0"); }).join(""); }
  function b64(u8) { var s = ""; for (var i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); }
  async function gzip(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var items = [];
  for (var i = 0; i < PATHS.length; i++) {
    var url = new URL(PATHS[i], ORIGIN).href;
    var status = line("Lecture de " + url + " …");
    try {
      var r = await fetch(url, { credentials: "omit", cache: "no-store", redirect: "follow" });
      var raw = new Uint8Array(await r.arrayBuffer());
      var sha = hex(await crypto.subtle.digest("SHA-256", raw));
      items.push({
        requestedUrl: url, finalUrl: r.url, redirected: r.redirected, status: r.status,
        contentType: r.headers.get("content-type"), xRobotsTag: r.headers.get("x-robots-tag"),
        bytes: raw.length, sha256: sha, capturedAt: new Date().toISOString(), userAgent: navigator.userAgent,
        encoding: "gzip+base64", data: b64(await gzip(raw))
      });
      status.textContent = "OK " + PATHS[i] + " : HTTP " + r.status + ", " + raw.length + " octets, SHA-256 " + sha.slice(0, 12) + "…";
    } catch (e) {
      status.textContent = "ÉCHEC " + PATHS[i] + " : " + (e && e.message ? e.message : e);
      status.style.color = "darkred";
    }
    if (i < PATHS.length - 1) await sleep(DELAY_MS);
  }
  if (items.length === 0) {
    line("Rien n'a pu être capturé.", "darkred");
    button("Fermer", function () { box.remove(); });
    return;
  }

  function bundle(list) { return JSON.stringify({ format: "rfc-snapshot-bundle/1", origin: ORIGIN, items: list }); }
  var all = bundle(items);
  line("Fichier prêt : " + all.length + " caractères (" + items.length + " ressource(s)). Copiez-le, puis collez-le dans la conversation.");
  var msg = line("");

  async function copyText(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      msg.textContent = "Copié ✓ " + what + " (" + text.length + " caractères). Collez-le dans la conversation.";
      msg.style.color = "darkgreen";
    } catch (e) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.width = "calc(100vw - 28px)";
      ta.style.height = "40vh";
      box.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
      msg.textContent = ok ? "Copié ✓ " + what + " (" + text.length + " caractères)." : "Copie automatique impossible : touchez la zone ci-dessous, « Tout sélectionner », puis « Copier ».";
      msg.style.color = ok ? "darkgreen" : "darkred";
    }
  }
  button("Copier TOUT (robots.txt + accueil)", function () { copyText(all, "tout"); });
  for (var j = 0; j < items.length; j++) {
    (function (it) {
      button("Copier seulement " + new URL(it.requestedUrl).pathname, function () { copyText(bundle([it]), new URL(it.requestedUrl).pathname); });
    })(items[j]);
  }
  button("Télécharger un fichier .json", function () {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([all], { type: "application/json" }));
    a.download = "rfc-snapshot-" + Date.now() + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  button("Fermer", function () { box.remove(); });
})();
