# Mode instantané local (test d'une entreprise réelle sans aucune connexion réseau)

Le code du projet ne se connecte **jamais** au site de l'entreprise. L'utilisateur capture lui-même, dans son navigateur, les fichiers
(`robots.txt`, pages HTML, éventuellement `sitemap.xml`) ; ils sont importés, vérifiés par SHA-256, puis relus par l'Auditor et Business
Research au travers d'un client « sans réseau » (`SnapshotFetcher`, même interface `FetcherLike` que le client sécurisé).

## Arborescence (`.data/real-test/rfc-snapshot/`, ignorée par git)

```
manifest.json     un enregistrement par fichier : URL demandée/finale, statut, content-type, x-robots-tag, octets, SHA-256,
                  date de capture, agent utilisateur, date d'import, fichier d'import d'origine
raw/              octets exacts reçus par le navigateur (robots.txt, home.html, <slug>.html, sitemap.xml) ; raw/history/ : versions remplacées
bundles/          fichiers JSON d'import, conservés tels quels (preuve d'origine)
db/               base PGlite dédiée (jamais .data/real-test/db, jamais .data/dev-db)
demos/ builder-shots/    sorties du Builder (locales)
network-proof.json run-summary.json report.md       preuve d'absence de réseau, résumé d'exécution, rapport final
```

## Garanties

| Exigence | Mécanisme |
|---|---|
| Aucune requête réseau | `snapshot.ts` n'importe aucun module réseau (test de frontière) ; garde-fou `installNetworkGuard` (connexion, DNS, fetch, UDP : refus + consignation, échec fermé) ; exécution dans un espace réseau vide (`unshare -rn`, `scripts/netns-run.py`) |
| Preuve avant exécution | `proveNetworkIsolation()` : lecture de `/proc/net` (seule l'interface `lo`, aucune route) puis deux échecs locaux (connexion `192.0.2.1`, DNS `proof.invalid`). Hors espace isolé : rien n'est tenté et le pipeline refuse de démarrer |
| SHA-256 | recalculé à l'import (contenu décodé), au `verify`, et à chaque ouverture du client ; toute divergence refuse tout le fichier d'import |
| Domaine | origine exacte `https://www.ratomafriedchicken.com` (hôte, schéma, pas d'identifiants, pas de paramètres) pour l'URL demandée **et** l'URL finale |
| Pas d'invention | une ressource non importée est `not_imported` : **inconnue**, jamais 404, absente, cassée ou injoignable |
| Pas de faux réseau | HTTPS, TLS, délais, redirections, `content-encoding`, poids, liens, rendu : nuls ou « unknown » ; seuls `content-type` et `x-robots-tag` sont conservés |
| Provenance | chaque page lue cite fichier brut + SHA-256 + date de capture (audit : `technical.snapshot.files` ; recherche : source `note` + `contentSha256` ; rapport : correspondance vérifiée) |
| Verdict positif | non attribué (HTTPS, performance, mobile, disponibilité non vérifiables) ; la confiance ne dépasse pas « medium » |
| Données existantes | `.data/dev-db`, `.data/demos`, `.data/builder-shots`, `.data/screenshots`, `.data/real-test/db` : jamais ouverts ; `fingerprint` le prouve |
| Verrous | `ssrf.ts`, `egress-proxy.ts` inchangés (empreintes testées) ; `egress-check.json` reste `proven:false` ; mode proxy non réactivé |

## Commandes

```
npm run rfc-snapshot -- import --file capture.json     # importe un fichier produit par le navigateur
npm run rfc-snapshot -- verify                         # revérifie SHA-256, tailles, domaine
npm run rfc-snapshot:isolated -- prove-network         # preuve seule
npm run rfc-snapshot:isolated -- run [--force]         # preuve, puis Prospector → Auditor → Research → Builder
npm run rfc-snapshot -- report                         # observations réelles / éléments non vérifiables
npm run rfc-snapshot -- fingerprint --out f.json       # puis --check f.json : données hors rfc-snapshot inchangées
```

## Limites

Aucun contrôle de disponibilité, DNS, SSL/TLS, redirections, performance, compression, cache, poids, liens cassés, rendu, mobile ni
JavaScript n'est possible dans ce mode ; le rapport final les liste explicitement. Un HTML rendu par JavaScript apparaît (presque) vide :
le script de capture lit le HTML brut du serveur, avant exécution du JavaScript.

## Capture depuis un téléphone Android (Termux, gratuit)

Le bookmarklet Chrome a été abandonné (Chrome Android encode et tronque les longs `javascript:`). `scripts/capture/rfc-capture.py` (Python standard,
lancé par l'utilisateur dans Termux, jamais par le projet) lit `robots.txt` puis l'accueil : deux requêtes, 1,5 s de pause, sans cookie, sans proxy,
uniquement `https://www.ratomafriedchicken.com` (toute redirection vers un autre domaine est refusée). Il écrit un fichier `rfc-snapshot-bundle/1`
(octets bruts, SHA-256, statut, content-type, x-robots-tag, URL finale, redirection, date, agent) puis sert, sur la boucle locale uniquement,
`http://127.0.0.1:8765/` : résumé (statuts, tailles, SHA-256), « Télécharger le fichier JSON » et « Copier le fichier JSON ».

Le champ facultatif `capturedBy` (`user-browser` par défaut, `user-device-script`) enregistre qui a capturé : le format 1 reste compatible.
Testé (`tests/snapshot-device-capture.test.ts`) contre un faux site HTTPS local : fichier accepté par l'import, octets bruts (CRLF, accents, emoji)
et SHA-256 identiques, robots.txt avant la page, aucun cookie, proxy hostile ignoré, redirection tierce refusée, 404 conservé, page locale ouverte dans
Chromium émulé Pixel 7 (téléchargement et copie) ; 5 mutations détectées. Non testé ici : Termux et Chrome sur un vrai Android.
