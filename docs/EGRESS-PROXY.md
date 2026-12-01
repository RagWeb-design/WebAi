# Mode « sortie par proxy » de l'Auditor (optionnel, désactivé par défaut)

Dans l'environnement cloud de Claude Code, les noms de domaine sont résolus par un proxy de sortie (`HTTPS_PROXY`), pas localement. Le client réseau
de l'Auditor (`SafeFetcher`) résout lui-même les noms pour valider et ÉPINGLER les adresses IP (protection contre le DNS rebinding) : il ne peut donc
pas fonctionner ici. Ce mode permet d'y passer par le proxy, **sans** toucher au comportement normal.

## Ce que le proxy permet, constaté
- Proxy HTTP en `CONNECT` sur `127.0.0.1:<port>` (le port change à chaque session), sans identifiants. HTTPS seulement.
- TLS intercepté par une autorité du proxy (« CCR agent-proxy interception CA ») : nous vérifions le certificat du proxy et le nom d'hôte ; le certificat du site n'est pas observable.
- Politique par NOM D'HÔTE, appliquée avant toute résolution (un domaine inexistant reçoit aussi 403). Les services de DNS sur HTTPS sont refusés.
- La réponse au `CONNECT` ne contient aucune adresse IP.

## Conséquence : l'épinglage d'IP est impossible
Le proxy ne dit pas quelle adresse il contacte et on ne peut pas lui en imposer une (se connecter à une IP nue contournerait une politique par nom d'hôte :
non testé volontairement). Le mode proxy remplace donc l'épinglage par :
1. une liste FERMÉE de noms d'hôte EXACTS, vérifiée par le client AVANT tout contact avec le proxy et à chaque redirection (pas de sous-domaine implicite) ;
2. les contrôles de forme inchangés (schéma, port, identifiants, adresses IP littérales, noms internes) ; HTTPS et port 443 seulement ;
3. un proxy en boucle locale uniquement, sans identifiants : aucun proxy externe ;
4. TLS vérifié de bout en bout avec le nom d'hôte demandé (jamais désactivé) ;
5. aucune nouvelle tentative après un refus (403/407) ; erreurs classées (refus, indisponible, occupé, amont) ;
6. connexions simultanées plafonnées (4), délai global couvrant tunnel et réponse, tailles et décompression bornées, politesse conservée.

## Risque résiduel (documenté, non éliminable côté client)
Si le propriétaire d'un hôte de la liste faisait pointer son DNS vers une adresse interne, seul le filtrage du proxy de sortie protégerait. Il n'est
pas démontrable de l'extérieur : seuls les hôtes autorisés sont joignables et on ne contrôle pas leur DNS.

## Verrou d'activation
`scripts/real-test.ts -- egress-check` envoie des demandes `CONNECT` (aucune donnée) vers des destinations internes (127.0.0.1, 10/8, 172.16/12, 192.168/16,
169.254.169.254, CGNAT, ::1, fc00::/7, fe80::/10, formes décimale et hexadécimale, `localhost`, `*.internal`, `*.local`, métadonnées) et exige 403/407 pour toutes.
Il écrit `.data/real-test/egress-check.json`. Le champ `proven` vaut **faux tant que le blocage d'un nom résolu vers une adresse privée n'est pas démontré**, et
`--egress-proxy` est refusé tant que `proven` est faux. Aucun contournement n'existe dans le code.

## Activation (script de test uniquement)
`npm run real-test -- audit --confirm-network --egress-proxy` (idem `research`). La liste d'hôtes est dérivée de l'URL du prospect (nom + variante `www`), jamais écrite
dans le code. Les runners, l'interface et les agents ne peuvent pas l'activer (test de frontières). L'environnement doit aussi AUTORISER ces hôtes (réseau limité).

## Rapports honnêtes
- Refus du proxy : constat « Analyse impossible depuis cet environnement » (info), classification UNREACHABLE, priorité basse, aucune tâche de recherche.
- Proxy indisponible : erreur passagère (nouvelle tentative), jamais « domaine introuvable ».
- Réponses lues : limite explicite dans l'audit et la recherche (certificat non observable, IP non validées localement).
